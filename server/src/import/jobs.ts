import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { copies, editions, pricePoints, works } from '../db/schema.js';
import { normalizeTitle, titleSimilarity } from '../barcode/similarity.js';
import { checkForType } from '../routes/editions.js';
import { findWorkByExternalIds } from '../domain/volumes.js';
import { igdb } from '../providers/igdb.js';
import type { Candidate, ProviderContext } from '../providers/types.js';
import { gameeye } from '../providers/unofficial/gameeye/index.js';
import { findExportItem, firstBarcode, itemCandidate } from '../providers/unofficial/gameeye/map.js';
import { gameEyeStore } from '../providers/unofficial/gameeye/store.js';
import type { GameEyePlan, PlannedItem } from './gameeye.js';

export interface ImportJob {
  id: string;
  source: 'gameeye';
  status: 'running' | 'done' | 'failed';
  total: number;
  done: number;
  createdWorks: number;
  createdEditions: number;
  createdCopies: number;
  matched: number;
  /** Items found in the local GameEye database (cover, barcode, catalog number, release date). */
  matchedGameEye: number;
  /** Items imported before that got a missing cover or barcode from GameEye on this run. */
  updated: number;
  /** Items saved with the export's details only (no GameEye or IGDB match). */
  unmatched: string[];
  /** Items that could not be saved, with the reason. */
  failed: { title: string; error: string }[];
  /** Items left out because they were imported before. */
  alreadyImported: number;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

const jobs = new Map<string, ImportJob>();

export const getJob = (id: string) => jobs.get(id) ?? null;

/** Edition external id that marks an item as coming from this GameEye row group. */
const sourceKey = (item: PlannedItem) => item.key;

/** Editions already imported for each item, with how many copies they hold. */
export function importedCopies(db: Db, items: PlannedItem[]): Map<string, number> {
  const out = new Map<string, number>();
  const rows = db
    .select({ key: sql<string>`json_extract(${editions.externalIds}, '$.gameeye')`, id: editions.id })
    .from(editions)
    .where(sql`json_extract(${editions.externalIds}, '$.gameeye') IS NOT NULL`)
    .all();
  const wanted = new Set(items.map(sourceKey));
  for (const r of rows) {
    if (!wanted.has(r.key)) continue;
    const n = db.select({ n: sql<number>`count(*)` }).from(copies).where(eq(copies.editionId, r.id)).get()?.n ?? 0;
    out.set(r.key, (out.get(r.key) ?? 0) + n);
  }
  return out;
}

/** Platform names compared loosely: "PSP" and "PlayStation Portable", "PC" and "PC (Microsoft Windows)". */
const PLATFORM_ALIASES: Record<string, string> = {
  psp: 'playstation portable',
  'playstation vita': 'playstation vita',
  gamecube: 'nintendo gamecube',
  pc: 'pc microsoft windows',
  wii: 'wii',
  nes: 'nintendo entertainment system',
  'super nintendo': 'super nintendo entertainment system',
  'sega genesis': 'sega mega drive genesis',
  'meta quest': 'meta quest',
};
function samePlatform(ours: string, theirs: string): boolean {
  const a = normalizeTitle(PLATFORM_ALIASES[ours.toLowerCase()] ?? ours);
  const b = normalizeTitle(theirs);
  return a === b || b.startsWith(`${a} `);
}

/** Best IGDB game for a title on a platform: close title, on that platform when IGDB lists it. */
export function pickIgdb(title: string, platform: string | null, results: Candidate[]): Candidate | null {
  const scored = results
    .map((c) => {
      const sim = titleSimilarity(title, c.work.title);
      const platforms = ((c.work.metadata as { platforms?: string[] } | undefined)?.platforms ?? []) as string[];
      const on = !!platform && platforms.some((p) => samePlatform(platform, p));
      return { c, sim, score: sim + (on ? 0.15 : 0) };
    })
    .filter((x) => x.sim >= 0.8)
    .sort((a, b) => b.score - a.score);
  return scored[0]?.c ?? null;
}

function findWork(db: Db, item: PlannedItem, match: Candidate | null) {
  if (match) {
    const w = findWorkByExternalIds(db, 'game', match.work.externalIds ?? {}, match.work.title);
    if (w) return w;
  }
  const title = normalizeTitle(match?.work.title ?? item.title);
  return db
    .select()
    .from(works)
    .where(eq(works.type, item.type))
    .all()
    .find((w) => normalizeTitle(w.title) === title && (!match || !(w.externalIds as Record<string, string>).igdb));
}

/** What a GameEye database match adds to an imported edition. */
function gameEyeEdition(ge: Candidate | null) {
  const e = ge?.edition;
  if (!e) return null;
  const ids = e.externalIds ?? {};
  return {
    coverUrl: e.coverUrl ?? null,
    barcode: e.barcode ?? null,
    catalogNumber: e.catalogNumber ?? null,
    releaseDate: e.releaseDate ?? null,
    publisher: e.publisher ?? null,
    // `gameeye` on an imported edition is the export row key; the database item id goes beside it.
    externalIds: Object.fromEntries(
      Object.entries({ gameeye_id: ids.gameeye, pricecharting: ids.pricecharting, thegamesdb: ids.thegamesdb }).filter(([, v]) => !!v),
    ) as Record<string, string>,
  };
}

/**
 * Fills what an edition imported earlier is missing (cover, barcode, catalog number, release
 * date) from its GameEye match, and the work's cover. Never overwrites a value. True when
 * anything changed.
 */
function backfill(db: Db, item: PlannedItem, ge: Candidate): boolean {
  const g = gameEyeEdition(ge);
  if (!g) return false;
  let changed = false;
  db.transaction((txRaw) => {
    const tx = txRaw as unknown as Db;
    const rows = tx
      .select()
      .from(editions)
      .where(sql`json_extract(${editions.externalIds}, '$.gameeye') = ${sourceKey(item)}`)
      .all();
    for (const e of rows) {
      const set: Partial<typeof editions.$inferInsert> = {};
      if (!e.coverUrl && g.coverUrl) set.coverUrl = g.coverUrl;
      if (!e.barcode && g.barcode) set.barcode = g.barcode;
      if (!e.catalogNumber && g.catalogNumber) set.catalogNumber = g.catalogNumber;
      if (!e.releaseDate && g.releaseDate) set.releaseDate = g.releaseDate;
      const ids = e.externalIds as Record<string, string>;
      if (Object.entries(g.externalIds).some(([k]) => !ids[k])) set.externalIds = { ...g.externalIds, ...ids };
      if (Object.keys(set).length) {
        tx.update(editions).set(set).where(eq(editions.id, e.id)).run();
        changed = true;
      }
      const w = tx.select().from(works).where(eq(works.id, e.workId)).get();
      if (w && !w.coverUrl && ge.work.coverUrl) {
        tx.update(works).set({ coverUrl: ge.work.coverUrl }).where(eq(works.id, w.id)).run();
        changed = true;
      }
    }
  });
  return changed;
}

function saveItem(
  db: Db,
  job: ImportJob,
  item: PlannedItem,
  match: Candidate | null,
  ge: Candidate | null,
  currency: string,
  skipCopies: number,
) {
  const g = gameEyeEdition(ge);
  db.transaction((txRaw) => {
    const tx = txRaw as unknown as Db;
    let work = findWork(tx, item, match);
    if (!work) {
      const m = match?.work;
      work = tx
        .insert(works)
        .values({
          type: item.type,
          title: m?.title ?? item.title,
          year: m?.year ?? ge?.work.year ?? null,
          creators: item.creators.length ? item.creators : (m?.creators ?? ge?.work.creators ?? []),
          coverUrl: m?.coverUrl ?? ge?.work.coverUrl ?? null,
          externalIds: m?.externalIds ?? {},
          metadata: { ...(m?.metadata ?? {}), genres: item.genres.length ? item.genres : ((m?.metadata as { genres?: string[] })?.genres ?? []) },
        })
        .returning()
        .get();
      job.createdWorks++;
    } else if (!work.coverUrl && (match?.work.coverUrl || ge?.work.coverUrl)) {
      tx.update(works)
        .set({ coverUrl: match?.work.coverUrl ?? ge!.work.coverUrl })
        .where(eq(works.id, work.id))
        .run();
    }

    let edition = tx
      .select()
      .from(editions)
      .where(and(eq(editions.workId, work.id), sql`json_extract(${editions.externalIds}, '$.gameeye') = ${sourceKey(item)}`))
      .get();
    if (!edition) {
      const details = checkForType(item.type, item.format, item.details);
      edition = tx
        .insert(editions)
        .values({
          workId: work.id,
          format: item.format,
          region: item.region,
          publisher: item.publisher ?? g?.publisher ?? null,
          editionName: item.editionName,
          barcode: g?.barcode ?? null,
          catalogNumber: g?.catalogNumber ?? null,
          releaseDate: g?.releaseDate ?? null,
          coverUrl: g?.coverUrl ?? null,
          externalIds: { ...(g?.externalIds ?? {}), gameeye: sourceKey(item) },
          details,
        })
        .returning()
        .get();
      job.createdEditions++;
    }

    const now = new Date().toISOString();
    for (const c of item.copies.slice(skipCopies)) {
      const copy = tx
        .insert(copies)
        .values({
          editionId: edition.id,
          completeness: c.completeness,
          missingItems: c.missingItems,
          purchasePriceCents: c.purchasePriceCents,
          purchaseCurrency: c.purchasePriceCents ? currency : null,
          notes: c.notes,
          tags: c.tags,
          ...(c.addedAt ? { createdAt: c.addedAt, updatedAt: c.addedAt } : {}),
        })
        .returning({ id: copies.id })
        .get();
      if (c.valueCents) {
        tx.insert(pricePoints)
          .values({ copyId: copy.id, source: 'gameeye', valueCents: c.valueCents, currency, conditionBasis: c.conditionBasis, recordedAt: now })
          .run();
      }
      job.createdCopies++;
    }
  });
}

/**
 * Starts importing a GameEye plan in the background and returns the job. Games are matched
 * on IGDB when it is set up: one search per distinct title, inside IGDB's rate limit.
 * Items imported before (same GameEye row group) only get the copies they are missing.
 */
export function startGameEyeImport(db: Db, ctx: ProviderContext, plan: GameEyePlan, log: (msg: string) => void): ImportJob {
  const job: ImportJob = {
    id: randomUUID(),
    source: 'gameeye',
    status: 'running',
    total: plan.items.length,
    done: 0,
    createdWorks: 0,
    createdEditions: 0,
    createdCopies: 0,
    matched: 0,
    matchedGameEye: 0,
    updated: 0,
    unmatched: [],
    failed: [],
    alreadyImported: 0,
    error: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };
  jobs.set(job.id, job);
  const currency = String(ctx.settings.currency ?? 'USD');

  void (async () => {
    try {
      const existing = importedCopies(db, plan.items);
      let useIgdb = igdb.isEnabled(ctx.settings);
      // GameEye's database, when downloaded: the export names its items exactly.
      const geDb = gameeye.isEnabled(ctx.settings) ? (gameEyeStore()?.db() ?? null) : null;
      const searches = new Map<string, Candidate[]>();
      for (const item of plan.items) {
        const have = existing.get(sourceKey(item)) ?? 0;
        let ge: Candidate | null = null;
        if (geDb) {
          try {
            const row = findExportItem(geDb, item.source.title, item.source.platform, item.source.country);
            if (row) ge = itemCandidate(geDb, { ...row, upc: firstBarcode(geDb, row.id) });
          } catch (e) {
            log(`gameeye: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        if (have >= item.copies.length) {
          job.alreadyImported++;
          // Imported before: fill in the cover and barcode it may be missing.
          if (ge && backfill(db, item, ge)) job.updated++;
          job.done++;
          continue;
        }
        if (ge) job.matchedGameEye++;
        let match: Candidate | null = null;
        if (item.type === 'game' && useIgdb && item.searchTitle) {
          const q = item.searchTitle;
          let results = searches.get(q);
          if (!results) {
            try {
              results = await igdb.search!(ctx, q, { type: 'game', limit: 10 });
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e);
              log(`igdb: ${msg}; importing the rest without matching`);
              useIgdb = false;
              results = [];
            }
            searches.set(q, results);
          }
          match = pickIgdb(q, item.platform, results);
          if (match) job.matched++;
        }
        if (!match && !ge && (geDb || (useIgdb && item.type === 'game'))) job.unmatched.push(`${item.title} (${item.platform ?? item.source.platform ?? 'unknown platform'})`);
        try {
          if (ge && have) backfill(db, item, ge);
          saveItem(db, job, item, match, ge, currency, have);
        } catch (e) {
          job.failed.push({ title: item.title, error: e instanceof Error ? e.message : String(e) });
        }
        job.done++;
      }
      job.status = 'done';
    } catch (e) {
      job.status = 'failed';
      job.error = e instanceof Error ? e.message : String(e);
      log(`import failed: ${job.error}`);
    } finally {
      job.finishedAt = new Date().toISOString();
    }
  })();
  return job;
}
