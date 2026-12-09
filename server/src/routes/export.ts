import { asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  barcodeMatches,
  collectionCopies,
  collections,
  copies,
  editions,
  pricePoints,
  wishlistItems,
  works,
} from '../db/schema.js';
import { currentValues } from '../domain/values.js';
import { requireUser } from '../lib/auth.js';

export const EXPORT_FORMAT = 'hardcopy-export';
export const EXPORT_VERSION = 1;

const stamp = () => new Date().toISOString().slice(0, 10);

/** Quotes a CSV cell; cells starting with = + - @ are prefixed with ' so spreadsheets do not run them as formulas. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = Array.isArray(value) ? value.join('; ') : String(value);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const CSV_COLUMNS = [
  'copy_id',
  'type',
  'title',
  'year',
  'creators',
  'format',
  'edition_name',
  'platform',
  'seasons',
  'region',
  'publisher',
  'release_date',
  'catalog_number',
  'disc_count',
  'barcode',
  'condition_media',
  'condition_packaging',
  'completeness',
  'missing_items',
  'purchase_price',
  'purchase_currency',
  'purchase_date',
  'purchase_location',
  'storage_location',
  'collections',
  'tags',
  'notes',
  'current_value',
  'value_currency',
  'value_source',
  'value_date',
  'added_at',
  'work_id',
  'edition_id',
] as const;

const money = (cents: number | null | undefined) => (cents === null || cents === undefined ? null : (cents / 100).toFixed(2));

export const exportRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireUser);

  app.get(
    '/export/json',
    {
      schema: {
        tags: ['export'],
        summary: 'Full lossless export of the catalog as JSON',
        description:
          'Works, editions, copies, collections, value history, wishlist and the local barcode cache. ' +
          'Users, API tokens and settings (which hold API keys) are not included.',
        response: {
          200: z
            .object({
              format: z.literal(EXPORT_FORMAT),
              version: z.number().int(),
              exportedAt: z.string(),
              works: z.array(z.record(z.string(), z.unknown())),
              editions: z.array(z.record(z.string(), z.unknown())),
              copies: z.array(z.record(z.string(), z.unknown())),
              collections: z.array(z.record(z.string(), z.unknown())),
              collectionCopies: z.array(z.record(z.string(), z.unknown())),
              pricePoints: z.array(z.record(z.string(), z.unknown())),
              wishlistItems: z.array(z.record(z.string(), z.unknown())),
              barcodeMatches: z.array(z.record(z.string(), z.unknown())),
            })
            .meta({ id: 'JsonExport' }),
        },
      },
    },
    async (_request, reply) => {
      reply.header('content-disposition', `attachment; filename="hardcopy-${stamp()}.json"`);
      return {
        format: EXPORT_FORMAT,
        version: EXPORT_VERSION,
        exportedAt: new Date().toISOString(),
        works: db.select().from(works).orderBy(asc(works.id)).all(),
        editions: db.select().from(editions).orderBy(asc(editions.id)).all(),
        copies: db.select().from(copies).orderBy(asc(copies.id)).all(),
        collections: db.select().from(collections).orderBy(asc(collections.id)).all(),
        collectionCopies: db.select().from(collectionCopies).all(),
        pricePoints: db.select().from(pricePoints).orderBy(asc(pricePoints.id)).all(),
        wishlistItems: db.select().from(wishlistItems).orderBy(asc(wishlistItems.id)).all(),
        barcodeMatches: db.select().from(barcodeMatches).orderBy(asc(barcodeMatches.id)).all(),
      } as const;
    },
  );

  app.get(
    '/export/csv',
    {
      schema: {
        tags: ['export'],
        summary: 'Flat CSV export: one row per copy, with its edition, work and current value',
        produces: ['text/csv'],
        response: { 200: z.string().describe('CSV with a header row') },
      },
    },
    async (_request, reply) => {
      const rows = db
        .select({ copy: copies, edition: editions, work: works })
        .from(copies)
        .innerJoin(editions, eq(editions.id, copies.editionId))
        .innerJoin(works, eq(works.id, editions.workId))
        .orderBy(asc(works.title), asc(copies.id))
        .all();
      const names = new Map(db.select().from(collections).all().map((c) => [c.id, c.name]));
      const memberships = new Map<number, string[]>();
      for (const m of db.select().from(collectionCopies).all()) {
        memberships.set(m.copyId, [...(memberships.get(m.copyId) ?? []), names.get(m.collectionId) ?? String(m.collectionId)]);
      }
      const values = currentValues(db);

      const lines = [CSV_COLUMNS.join(',')];
      for (const { copy: c, edition: e, work: w } of rows) {
        const d = e.details as Record<string, unknown>;
        const v = values.get(c.id);
        const record: Record<(typeof CSV_COLUMNS)[number], unknown> = {
          copy_id: c.id,
          type: w.type,
          title: w.title,
          year: w.year,
          creators: w.creators,
          format: e.format,
          edition_name: e.editionName,
          platform: d.platform,
          seasons: Array.isArray(d.seasons) ? d.seasons : null,
          region: e.region,
          publisher: e.publisher,
          release_date: e.releaseDate,
          catalog_number: e.catalogNumber,
          disc_count: e.discCount,
          barcode: e.barcode,
          condition_media: c.conditionMedia,
          condition_packaging: c.conditionPackaging,
          completeness: c.completeness,
          missing_items: c.missingItems,
          purchase_price: money(c.purchasePriceCents),
          purchase_currency: c.purchaseCurrency,
          purchase_date: c.purchaseDate,
          purchase_location: c.purchaseLocation,
          storage_location: c.storageLocation,
          collections: memberships.get(c.id) ?? [],
          tags: c.tags,
          notes: c.notes,
          current_value: money(v?.valueCents),
          value_currency: v?.currency,
          value_source: v?.source,
          value_date: v?.recordedAt,
          added_at: c.createdAt,
          work_id: w.id,
          edition_id: e.id,
        };
        lines.push(CSV_COLUMNS.map((k) => csvCell(record[k])).join(','));
      }
      reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="hardcopy-${stamp()}.csv"`);
      // BOM so Excel opens UTF-8 correctly.
      return '﻿' + lines.join('\r\n') + '\r\n';
    },
  );
};
