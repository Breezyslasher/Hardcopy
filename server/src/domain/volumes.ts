import { and, eq, or, sql } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { works } from '../db/schema.js';

/** Volume number in a title ("Vol. 2", "Volume 3", "Book 1", "#4"), or null. */
export function volumeOf(title: string): string | null {
  const m = /(?:\bvol(?:ume)?\.?|\bbook|\bpart|#)\s*(\d+)\b/i.exec(title);
  return m ? String(Number(m[1])) : null;
}

/**
 * Finds a work of the same type sharing any external ID. Some sources (Open
 * Library) group every volume of a series under one work id, so a work whose
 * title names a different volume is not a match.
 */
export function findWorkByExternalIds(db: Db, type: string, ids: Record<string, string>, title: string) {
  const pairs = Object.entries(ids);
  if (!pairs.length) return undefined;
  const any = pairs.map(
    ([k, v]) => sql`EXISTS (SELECT 1 FROM json_each(${works.externalIds}) WHERE key = ${k} AND value = ${v})`,
  );
  const vol = volumeOf(title);
  return db
    .select()
    .from(works)
    .where(and(eq(works.type, type), or(...any)))
    .all()
    .find((w) => volumeOf(w.title) === vol);
}

