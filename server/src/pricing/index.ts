import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { copies, editions, pricePoints } from '../db/schema.js';
import type { CONDITIONS } from '../domain/media.js';

type Condition = (typeof CONDITIONS)[number];
import { getAllSettings } from '../domain/settings.js';
import { type PricePoint, toPricePoint } from '../domain/values.js';
import type { HttpClient } from '../providers/http.js';
import type { ProviderContext } from '../providers/types.js';
import { discogsPricing } from './discogs.js';
import type { PricingInput, PricingProvider } from './types.js';

export const PRICING_PROVIDERS: PricingProvider[] = [discogsPricing];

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

/** Asks every enabled, applicable pricing source for a copy's value and appends what it returns. */
export async function refreshCopyValue(db: Db, ctx: ProviderContext, copyId: number): Promise<RefreshResult[] | null> {
  const row = db
    .select({ copy: copies, edition: editions })
    .from(copies)
    .innerJoin(editions, eq(editions.id, copies.editionId))
    .where(eq(copies.id, copyId))
    .get();
  if (!row) return null;
  const input: PricingInput = {
    externalIds: (row.edition.externalIds ?? {}) as Record<string, string>,
    condition: valuationCondition(row.copy),
    currency: ctx.settings.currency ?? 'USD',
  };
  const results: RefreshResult[] = [];
  for (const p of PRICING_PROVIDERS) {
    if (!p.isEnabled(ctx.settings) || !input.externalIds[p.externalIdKey]) continue;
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

/** Copy ids a source should price: has the source's id and no value from it newer than `cutoff`. */
function dueCopies(db: Db, p: PricingProvider, cutoff: string, limit: number): number[] {
  const rows = db.all<{ id: number }>(sql`
    SELECT c.id AS id FROM copies c JOIN editions e ON e.id = c.edition_id
    WHERE json_extract(e.external_ids, ${'$.' + p.externalIdKey}) IS NOT NULL
      AND COALESCE((SELECT max(recorded_at) FROM price_points pp WHERE pp.copy_id = c.id AND pp.source = ${p.id}), '') < ${cutoff}
    ORDER BY COALESCE((SELECT max(recorded_at) FROM price_points pp WHERE pp.copy_id = c.id AND pp.source = ${p.id}), ''), c.id
    LIMIT ${limit}`);
  return rows.map((r) => r.id);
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
    const ids = dueCopies(db, p, cutoff, limit * 3).filter((id) => (attempted.get(`${p.id}:${id}`) ?? 0) < now - intervalMs);
    for (const id of ids.slice(0, limit)) {
      attempted.set(`${p.id}:${id}`, now);
      const results = (await refreshCopyValue(db, ctx, id)) ?? [];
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
