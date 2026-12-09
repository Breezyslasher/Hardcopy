import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import type { pricePoints } from '../db/schema.js';

export const PricePoint = z
  .object({
    id: z.number().int(),
    copyId: z.number().int().nullable(),
    editionId: z.number().int().nullable(),
    source: z.string().describe('manual, ebay, discogs, pricecharting, bluray_com…'),
    valueCents: z.number().int(),
    currency: z.string(),
    conditionBasis: z.string().nullable().describe('Condition the value assumes, when known'),
    recordedAt: z.string(),
  })
  .meta({ id: 'PricePoint' });
export type PricePoint = z.infer<typeof PricePoint>;

type Row = typeof pricePoints.$inferSelect;

interface RawRow {
  copy_id_key: number;
  id: number;
  copy_id: number | null;
  edition_id: number | null;
  source: string;
  value_cents: number;
  currency: string;
  condition_basis: string | null;
  recorded_at: string;
}

const fromRaw = (r: RawRow): PricePoint => ({
  id: r.id,
  copyId: r.copy_id,
  editionId: r.edition_id,
  source: r.source,
  valueCents: r.value_cents,
  currency: r.currency,
  conditionBasis: r.condition_basis,
  recordedAt: r.recorded_at,
});

export const toPricePoint = (r: Row): PricePoint => ({ ...r });

/**
 * The current value of each copy: its latest copy-level price point, or else
 * the latest edition-level one. Pass ids to limit the query; omit for all copies.
 */
export function currentValues(db: Db, copyIds?: number[]): Map<number, PricePoint> {
  if (copyIds && copyIds.length === 0) return new Map();
  const filter = copyIds ? sql`WHERE c.id IN (${sql.join(copyIds.map((id) => sql`${id}`), sql`, `)})` : sql``;
  const rows = db.all<RawRow>(sql`
    SELECT c.id AS copy_id_key, p.*
    FROM copies c
    JOIN price_points p ON p.id = COALESCE(
      (SELECT id FROM price_points WHERE copy_id = c.id ORDER BY recorded_at DESC, id DESC LIMIT 1),
      (SELECT id FROM price_points WHERE edition_id = c.edition_id AND copy_id IS NULL ORDER BY recorded_at DESC, id DESC LIMIT 1)
    )
    ${filter}
  `);
  return new Map(rows.map((r) => [r.copy_id_key, fromRaw(r)]));
}
