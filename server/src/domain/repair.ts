import { count, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { copies, editions, wishlistItems, works } from '../db/schema.js';
import { normalizeTitle, titleSimilarity } from '../barcode/similarity.js';
import { MOVIE_SET, parseProductTitle } from '../barcode/title-parser.js';
import { tmdb } from '../providers/tmdb.js';
import type { Candidate, ProviderContext } from '../providers/types.js';
import { convertEdition, type MediaType } from './media.js';

/** A work filed under the wrong type, and how it would be fixed. */
export interface TypeRepair {
  workId: number;
  title: string;
  from: MediaType;
  to: MediaType;
  /** The work's title after the fix (a season set takes the show's name). */
  newTitle: string;
  /** Edition name taken from the old title ("Set 17", "The Complete First Season"), when the edition has none. */
  editionName: string | null;
  seasons: number[];
  completeSeries: boolean;
  reason: string;
  editions: number;
  copies: number;
  /** An existing work it joins (same type, same title), if any. */
  joinsWorkId: number | null;
}

type WorkRow = typeof works.$inferSelect;

/** What a work's title says its type should be, or null when it looks right. */
function diagnose(w: WorkRow): Omit<TypeRepair, 'editions' | 'copies' | 'joinsWorkId'> | null {
  if (w.type === 'movie') {
    const p = parseProductTitle(w.title);
    if (p.type !== 'tv' || !p.title) return null;
    const rest = w.title.indexOf(p.title) === 0 ? w.title.slice(p.title.length).replace(/^[\s:\-–|]+/, '').trim() : '';
    const reason = p.seasons.length
      ? `Title names season ${p.seasons.join(', ')}`
      : p.completeSeries
        ? 'Title names a complete series'
        : rest
          ? 'Title names a TV set'
          : 'Title names a TV series';
    return {
      workId: w.id,
      title: w.title,
      from: 'movie',
      to: 'tv',
      newTitle: p.title,
      editionName: rest || null,
      seasons: p.seasons,
      completeSeries: p.completeSeries,
      reason,
    };
  }
  if (w.type === 'tv' && MOVIE_SET.test(w.title)) {
    return {
      workId: w.id,
      title: w.title,
      from: 'tv',
      to: 'movie',
      newTitle: w.title,
      editionName: null,
      seasons: [],
      completeSeries: false,
      reason: 'Title names a set of films',
    };
  }
  return null;
}

/**
 * Finds movies and TV shows filed under the wrong type: season sets and numbered anime sets
 * saved as movies, and multi-film sets saved as TV. Reads the local catalog only.
 * Items that would end up with the same show name are grouped onto one work.
 */
export function findTypeRepairs(db: Db): TypeRepair[] {
  const all = db.select().from(works).where(inArray(works.type, ['movie', 'tv'])).all();
  const found = all.map(diagnose).filter((r): r is NonNullable<typeof r> => !!r);
  const fixing = new Set(found.map((r) => r.workId));
  // Where each (type, title) will live after the fix: an existing work first, else the first fixed one.
  const home = new Map<string, number>();
  for (const w of all) if (!fixing.has(w.id)) home.set(`${w.type}|${normalizeTitle(w.title)}`, w.id);
  return found.map((r) => {
    const key = `${r.to}|${normalizeTitle(r.newTitle)}`;
    const joins = home.get(key) ?? null;
    if (joins === null) home.set(key, r.workId);
    const ids = db.select({ id: editions.id }).from(editions).where(eq(editions.workId, r.workId)).all().map((e) => e.id);
    const n = ids.length ? (db.select({ n: count() }).from(copies).where(inArray(copies.editionId, ids)).get()?.n ?? 0) : 0;
    return { ...r, editions: ids.length, copies: n, joinsWorkId: joins };
  });
}

/** The TMDB work for a fixed title, when TMDB is set up and one result matches closely. */
async function tmdbWork(ctx: ProviderContext, type: MediaType, title: string): Promise<Candidate['work'] | null> {
  if (!tmdb.isEnabled(ctx.settings)) return null;
  try {
    const results = await tmdb.search!(ctx, title, { type, limit: 3 });
    const best = results
      .map((c) => ({ c, sim: titleSimilarity(title, c.work.title) }))
      .sort((a, b) => b.sim - a.sim)[0];
    return best && best.sim >= 0.85 ? best.c.work : null;
  } catch {
    return null;
  }
}

/**
 * Applies the repairs for the given works: changes the type, renames a season set to the show,
 * moves its editions (with their copies, values and barcode matches) onto the show's work when
 * one exists, and keeps the set's own cover on its edition. With TMDB set up, the show or film is
 * matched there once per title. Works not in the current list of repairs are ignored.
 */
export async function applyTypeRepairs(db: Db, ctx: ProviderContext, workIds: number[]) {
  const wanted = new Set(workIds);
  const repairs = findTypeRepairs(db).filter((r) => wanted.has(r.workId));
  const remote = new Map<string, Candidate['work'] | null>();
  for (const r of repairs) {
    const key = `${r.to}|${normalizeTitle(r.newTitle)}`;
    if (!remote.has(key)) remote.set(key, await tmdbWork(ctx, r.to, r.newTitle));
  }

  const now = new Date().toISOString();
  const fixed: { workId: number; targetWorkId: number; title: string; type: MediaType }[] = [];
  db.transaction((txRaw) => {
    const tx = txRaw as unknown as Db;
    // A title fixed earlier in this run is where later items with the same title go.
    const placed = new Map<string, number>();
    for (const r of repairs) {
      const work = tx.select().from(works).where(eq(works.id, r.workId)).get();
      if (!work) continue;
      const key = `${r.to}|${normalizeTitle(r.newTitle)}`;
      const found = remote.get(key) ?? null;
      const tmdbId = found?.externalIds?.tmdb;
      const byTmdb = tmdbId
        ? tx
            .select()
            .from(works)
            .where(eq(works.type, r.to))
            .all()
            .find((w) => w.id !== work.id && (w.externalIds as Record<string, string>).tmdb === tmdbId)
        : undefined;
      const joinId = byTmdb?.id ?? placed.get(key) ?? (r.joinsWorkId !== work.id ? r.joinsWorkId : null);
      let target: WorkRow;
      if (joinId) {
        target = tx.select().from(works).where(eq(works.id, joinId)).get()!;
      } else {
        target = tx
          .update(works)
          .set({
            type: r.to,
            title: found?.title ?? r.newTitle,
            year: found?.year ?? work.year,
            creators: found?.creators?.length ? found.creators : work.creators,
            coverUrl: found?.coverUrl ?? work.coverUrl,
            externalIds: { ...(work.externalIds as Record<string, string>), ...(found?.externalIds ?? {}) },
            updatedAt: now,
          })
          .where(eq(works.id, work.id))
          .returning()
          .get()!;
      }
      placed.set(key, target.id);

      for (const e of tx.select().from(editions).where(eq(editions.workId, work.id)).all()) {
        const details: Record<string, unknown> = { ...(e.details as Record<string, unknown>) };
        if (r.to === 'tv') {
          if (r.seasons.length && !details.seasons) details.seasons = r.seasons;
          if (r.completeSeries) details.completeSeries = true;
        }
        const conv = convertEdition(r.to, e.format, details) ?? { format: e.format, details };
        tx.update(editions)
          .set({
            workId: target.id,
            format: conv.format,
            details: conv.details,
            editionName: e.editionName ?? r.editionName,
            // The set's own cover stays with the set when the work takes the show's poster.
            coverUrl: e.coverUrl ?? (target.coverUrl !== work.coverUrl ? work.coverUrl : null),
            updatedAt: now,
          })
          .where(eq(editions.id, e.id))
          .run();
      }
      if (target.id !== work.id) {
        tx.update(wishlistItems).set({ workId: target.id }).where(eq(wishlistItems.workId, work.id)).run();
        tx.delete(works).where(eq(works.id, work.id)).run();
      }
      fixed.push({ workId: work.id, targetWorkId: target.id, title: target.title, type: r.to });
    }
  });
  return fixed;
}
