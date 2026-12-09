import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { copies, editions, pricePoints, works } from '../db/schema.js';
import type { CONDITIONS, MediaType } from '../domain/media.js';

type Condition = (typeof CONDITIONS)[number];
import { getAllSettings } from '../domain/settings.js';
import { type PricePoint, toPricePoint } from '../domain/values.js';
import type { HttpClient } from '../providers/http.js';
import type { ProviderContext } from '../providers/types.js';
import { discogsPricing } from './discogs.js';
import { ebayPricing } from './ebay.js';
import type { PricingInput, PricingProvider } from './types.js';

export const PRICING_PROVIDERS: PricingProvider[] = [discogsPricing, ebayPricing];

export interface RefreshResult {
  source: string;
  status: 'recorded' | 'no_data' | 'error';
  message?: string;
  pricePoint?: PricePoint;
}

/** Sealed copies are valued as mint; ungraded copies as near mint. */
function valuationCondition(copy: { conditionMedia: string | null; completeness: string | null }): Condition {
  if (copy.completeness === 'sealed') return 'mint';
  return (copy.conditionMedia as Condition | null) ?? 'near_mint';
}

type Row = { copy: typeof copies.$inferSelect; edition: typeof editions.$inferSelect; work: typeof works.$inferSelect };

function selectRows(db: Db) {
  return db
    .select({ copy: copies, edition: editions, work: works })
    .from(copies)
    .innerJoin(editions, eq(editions.id, copies.editionId))
    .innerJoin(works, eq(works.id, editions.workId));
}

function toInput(row: Row, currency: string): PricingInput {
  return {
    type: row.work.type as MediaType,
    title: row.work.title,
    year: row.work.year ?? null,
    format: row.edition.format,
    editionName: row.edition.editionName ?? null,
    barcode: row.edition.barcode ?? null,
    details: (row.edition.details ?? {}) as Record<string, unknown>,
    externalIds: (row.edition.externalIds ?? {}) as Record<string, string>,
    condition: valuationCondition(row.copy),
    currency,
  };
}

/** Asks every enabled, applicable pricing source for a copy's value and appends what it returns. */
export async function refreshCopyValue(
  db: Db,
  ctx: ProviderContext,
  copyId: number,
  only?: PricingProvider,
): Promise<RefreshResult[] | null> {
  const row = selectRows(db).where(eq(copies.id, copyId)).get();
  if (!row) return null;
  const input = toInput(row, ctx.settings.currency ?? 'USD');
  const results: RefreshResult[] = [];
  for (const p of only ? [only] : PRICING_PROVIDERS) {
    if (!p.isEnabled(ctx.settings) || !p.applies(input)) continue;
    try {
      const quote = await p.getValue(ctx, input);
      if (!quote) {
        results.push({ source: p.id, status: 'no_data' });
        continue;
      }
      const point = db
        .insert(pricePoints)
        .values({
          copyId,
          source: p.id,
          valueCents: quote.valueCents,
          currency: quote.currency,
          conditionBasis: quote.conditionBasis,
          recordedAt: new Date().toISOString(),
        })
        .returning()
        .get();
      results.push({ source: p.id, status: 'recorded', message: quote.basis, pricePoint: toPricePoint(point) });
    } catch (err) {
      results.push({ source: p.id, status: 'error', message: (err as Error).message });
    }
  }
  return results;
}

/** Copy ids a source should price: it applies to them and has no value newer than `cutoff`. Oldest first. */
function dueCopies(db: Db, p: PricingProvider, cutoff: string, currency: string): number[] {
  const last = new Map(
    db
      .all<{ id: number; at: string }>(
        sql`SELECT copy_id AS id, max(recorded_at) AS at FROM price_points WHERE source = ${p.id} AND copy_id IS NOT NULL GROUP BY copy_id`,
      )
      .map((r) => [r.id, r.at]),
  );
  return selectRows(db)
    .all()
    .map((row) => ({ id: row.copy.id, at: last.get(row.copy.id) ?? '', row }))
    .filter((x) => x.at < cutoff && p.applies(toInput(x.row, currency)))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id - b.id))
    .map((x) => x.id);
}

// Copies tried without a result, so an unpriceable copy is not retried every run.
const attempted = new Map<string, number>();

/**
 * One scheduled pass: refreshes up to `limit` copies whose automatic value is
 * older than the refresh interval. Requests go through the shared HTTP client,
 * so they are queued within each source's rate limit.
 */
export async function refreshDueValues(db: Db, http: HttpClient, limit = 30, now = Date.now()) {
  const settings = getAllSettings(db);
  const ctx: ProviderContext = { settings, http };
  const intervalMs = (settings.priceRefreshDays ?? 7) * 86_400_000;
  const cutoff = new Date(now - intervalMs).toISOString();
  const summary = { checked: 0, recorded: 0, errors: 0 };
  for (const p of PRICING_PROVIDERS) {
    if (!p.isEnabled(settings)) continue;
    const ids = dueCopies(db, p, cutoff, settings.currency ?? 'USD').filter(
      (id) => (attempted.get(`${p.id}:${id}`) ?? 0) < now - intervalMs,
    );
    for (const id of ids.slice(0, limit)) {
      attempted.set(`${p.id}:${id}`, now);
      const results = (await refreshCopyValue(db, ctx, id, p)) ?? [];
      summary.checked++;
      for (const r of results) {
        if (r.status === 'recorded') summary.recorded++;
        if (r.status === 'error') summary.errors++;
      }
    }
  }
  return summary;
}

/** Test hook. */
export function resetPricingAttempts() {
  attempted.clear();
}

/** Runs refreshDueValues shortly after start, then every hour. Returns a stop function. */
export function startPriceRefresh(
  db: Db,
  http: HttpClient,
  log: { info: (o: object, msg: string) => void; warn: (o: object, msg: string) => void },
): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const run = async () => {
    try {
      const s = await refreshDueValues(db, http);
      if (s.checked) log.info(s, 'price refresh');
    } catch (err) {
      log.warn({ err: (err as Error).message }, 'price refresh failed');
    }
    if (!stopped) timer = setTimeout(run, 60 * 60 * 1000).unref();
  };
  timer = setTimeout(run, 2 * 60 * 1000).unref();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

// Background valuations started by adding a copy; awaited on shutdown.
const pending = new Set<Promise<unknown>>();

/**
 * Values a newly added copy without making the caller wait: asks every enabled
 * source that applies, once. Errors are logged, never thrown.
 */
export function valueNewCopy(db: Db, http: HttpClient, copyId: number, log: { warn: (o: object, msg: string) => void }) {
  const ctx: ProviderContext = { settings: getAllSettings(db), http };
  const p = refreshCopyValue(db, ctx, copyId)
    .then((results) => {
      for (const r of results ?? []) if (r.status === 'error') log.warn({ source: r.source, err: r.message }, 'automatic value failed');
    })
    .catch((err) => log.warn({ err: (err as Error).message }, 'automatic value failed'))
    .finally(() => pending.delete(p));
  pending.add(p);
  return p;
}

/** Waits for background valuations (tests, shutdown). */
export async function settlePricing() {
  await Promise.all([...pending]);
}
