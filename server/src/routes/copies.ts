import { and, asc, count, desc, eq, exists, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { collectionCopies, collections, copies, editions, wishlistItems, works } from '../db/schema.js';
import { Completeness, Condition, MediaType } from '../domain/media.js';
import { requireUser } from '../lib/auth.js';
import { notFound } from '../lib/errors.js';
import {
  csv,
  CurrencyCode,
  DateString,
  ErrorResponse,
  IdParam,
  likePattern,
  paginated,
  PaginationQuery,
  Timestamp,
} from '../lib/schemas.js';
import { Edition } from './editions.js';
import { currentValues, PricePoint } from '../domain/values.js';
import { toWork, Work } from './works.js';

export const CopyFields = z.object({
  conditionMedia: Condition.nullable().optional(),
  conditionPackaging: Condition.nullable().optional(),
  completeness: Completeness.nullable().optional(),
  missingItems: z
    .array(z.string().trim().min(1).max(100))
    .max(50)
    .optional()
    .describe('What is missing, e.g. ["manual", "slipcover"]'),
  purchasePriceCents: z.number().int().nonnegative().nullable().optional(),
  purchaseCurrency: CurrencyCode.nullable().optional(),
  purchaseDate: DateString.nullable().optional(),
  purchaseLocation: z.string().trim().max(200).nullable().optional(),
  storageLocation: z.string().trim().max(200).nullable().optional(),
  notes: z.string().max(10000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(50).optional(),
  collectionIds: z.array(z.number().int().positive()).optional(),
});

export const Copy = z
  .object({
    id: z.number().int(),
    editionId: z.number().int(),
    conditionMedia: Condition.nullable(),
    conditionPackaging: Condition.nullable(),
    completeness: Completeness.nullable(),
    missingItems: z.array(z.string()),
    purchasePriceCents: z.number().int().nullable(),
    purchaseCurrency: z.string().nullable(),
    purchaseDate: z.string().nullable(),
    purchaseLocation: z.string().nullable(),
    storageLocation: z.string().nullable(),
    notes: z.string().nullable(),
    tags: z.array(z.string()),
    collectionIds: z.array(z.number().int()),
    currentValue: PricePoint.nullable().describe('Latest value for this copy, or else for its edition'),
    edition: Edition,
    work: Work,
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .meta({ id: 'Copy' });

const SORTS = {
  title: works.title,
  createdAt: copies.createdAt,
  updatedAt: copies.updatedAt,
  purchaseDate: copies.purchaseDate,
  purchasePrice: copies.purchasePriceCents,
  year: works.year,
  // Current value: the copy's latest price point, else its edition's. Sorted specially below.
  value: sql<number | null>`COALESCE(
    (SELECT value_cents FROM price_points WHERE copy_id = ${copies.id} ORDER BY recorded_at DESC, id DESC LIMIT 1),
    (SELECT value_cents FROM price_points WHERE edition_id = ${copies.editionId} AND copy_id IS NULL ORDER BY recorded_at DESC, id DESC LIMIT 1)
  )`,
} as const;

const ValueTotal = z
  .object({
    currency: z.string(),
    valueCents: z.number().int(),
    count: z.number().int().describe('Copies with a value in this currency'),
  })
  .meta({ id: 'ValueTotal' });

type CopyRow = { copy: typeof copies.$inferSelect; edition: typeof editions.$inferSelect; work: typeof works.$inferSelect };

function hydrate(db: Db, rows: CopyRow[]) {
  const ids = rows.map((r) => r.copy.id);
  const memberships = ids.length
    ? db.select().from(collectionCopies).where(inArray(collectionCopies.copyId, ids)).all()
    : [];
  const byCopy = new Map<number, number[]>();
  for (const m of memberships) byCopy.set(m.copyId, [...(byCopy.get(m.copyId) ?? []), m.collectionId]);
  const values = currentValues(db, ids);
  return rows.map(({ copy, edition, work }) => ({
    ...copy,
    conditionMedia: copy.conditionMedia as z.infer<typeof Condition> | null,
    conditionPackaging: copy.conditionPackaging as z.infer<typeof Condition> | null,
    completeness: copy.completeness as z.infer<typeof Completeness> | null,
    collectionIds: (byCopy.get(copy.id) ?? []).sort((a, b) => a - b),
    currentValue: values.get(copy.id) ?? null,
    edition,
    work: toWork(work),
  }));
}

function selectCopies(db: Db) {
  return db
    .select({ copy: copies, edition: editions, work: works })
    .from(copies)
    .innerJoin(editions, eq(editions.id, copies.editionId))
    .innerJoin(works, eq(works.id, editions.workId));
}

export function getCopy(db: Db, id: number) {
  const row = selectCopies(db).where(eq(copies.id, id)).get();
  return row ? hydrate(db, [row])[0]! : null;
}

function setCollections(db: Db, copyId: number, collectionIds: number[]) {
  const unique = [...new Set(collectionIds)];
  if (unique.length) {
    const found = db.select({ id: collections.id }).from(collections).where(inArray(collections.id, unique)).all();
    if (found.length !== unique.length) throw notFound('Collection');
  }
  db.delete(collectionCopies).where(eq(collectionCopies.copyId, copyId)).run();
  for (const collectionId of unique) db.insert(collectionCopies).values({ collectionId, copyId }).run();
}

/** Inserts a copy and its collection memberships. Call inside a transaction. */
export function createCopy(db: Db, editionId: number, body: z.infer<typeof CopyFields>): number {
  const { collectionIds, ...fields } = body;
  const row = db.insert(copies).values({ ...fields, editionId }).returning().get();
  if (collectionIds) setCollections(db, row.id, collectionIds);
  return row.id;
}

export const copyRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireUser);

  app.get(
    '/copies',
    {
      schema: {
        tags: ['copies'],
        summary: 'List owned copies (with their edition and work)',
        querystring: z.object({
          ...PaginationQuery,
          sort: z.enum(Object.keys(SORTS) as [keyof typeof SORTS]).default('title'),
          type: csv(MediaType),
          format: csv(z.string()),
          editionId: z.coerce.number().int().optional(),
          workId: z.coerce.number().int().optional(),
          collectionId: z.coerce.number().int().optional(),
          tag: z.string().optional(),
          condition: csv(Condition).describe('Media condition'),
          completeness: csv(Completeness),
          storageLocation: z.string().optional(),
          q: z.string().trim().min(1).optional().describe('Title, edition name, barcode or notes contains'),
        }),
        response: {
          200: paginated(Copy).extend({
            valueTotals: z
              .array(ValueTotal)
              .describe('Sum of current values over every copy matching the filters (all pages), per currency'),
          }),
        },
      },
    },
    async (request) => {
      const qy = request.query;
      const where: SQL[] = [];
      if (qy.type?.length) where.push(inArray(works.type, qy.type));
      if (qy.format?.length) where.push(inArray(editions.format, qy.format));
      if (qy.editionId !== undefined) where.push(eq(copies.editionId, qy.editionId));
      if (qy.workId !== undefined) where.push(eq(editions.workId, qy.workId));
      if (qy.condition?.length) where.push(inArray(copies.conditionMedia, qy.condition));
      if (qy.completeness?.length) where.push(inArray(copies.completeness, qy.completeness));
      if (qy.storageLocation) where.push(eq(copies.storageLocation, qy.storageLocation));
      if (qy.tag) where.push(sql`EXISTS (SELECT 1 FROM json_each(${copies.tags}) WHERE value = ${qy.tag})`);
      if (qy.collectionId !== undefined) {
        where.push(
          exists(
            db
              .select({ one: sql`1` })
              .from(collectionCopies)
              .where(
                and(eq(collectionCopies.copyId, copies.id), eq(collectionCopies.collectionId, qy.collectionId)),
              ),
          ),
        );
      }
      if (qy.q) {
        const p = likePattern(qy.q);
        where.push(
          or(
            sql`${works.title} LIKE ${p} ESCAPE '\\'`,
            sql`${editions.editionName} LIKE ${p} ESCAPE '\\'`,
            sql`${editions.barcode} LIKE ${p} ESCAPE '\\'`,
            sql`${copies.notes} LIKE ${p} ESCAPE '\\'`,
          )!,
        );
      }
      const cond = where.length ? and(...where) : undefined;
      const dir = qy.order === 'desc' ? desc : asc;
      const rows = selectCopies(db)
        .where(cond)
        // Copies without a value sort last in either direction.
        .orderBy(
          ...(qy.sort === 'value' ? [sql`${SORTS.value} IS NULL`] : []),
          dir(SORTS[qy.sort]),
          asc(copies.id),
        )
        .limit(qy.pageSize)
        .offset((qy.page - 1) * qy.pageSize)
        .all();
      const total =
        db
          .select({ n: count() })
          .from(copies)
          .innerJoin(editions, eq(editions.id, copies.editionId))
          .innerJoin(works, eq(works.id, editions.workId))
          .where(cond)
          .get()?.n ?? 0;
      const matching = new Set(
        db
          .select({ id: copies.id })
          .from(copies)
          .innerJoin(editions, eq(editions.id, copies.editionId))
          .innerJoin(works, eq(works.id, editions.workId))
          .where(cond)
          .all()
          .map((r) => r.id),
      );
      const sums = new Map<string, { valueCents: number; count: number }>();
      for (const [id, v] of currentValues(db)) {
        if (!matching.has(id)) continue;
        const t = sums.get(v.currency) ?? { valueCents: 0, count: 0 };
        sums.set(v.currency, { valueCents: t.valueCents + v.valueCents, count: t.count + 1 });
      }
      const valueTotals = [...sums].map(([currency, t]) => ({ currency, ...t })).sort((a, b) => b.count - a.count);
      return { items: hydrate(db, rows), total, page: qy.page, pageSize: qy.pageSize, valueTotals };
    },
  );

  app.post(
    '/copies',
    {
      schema: {
        tags: ['copies'],
        summary: 'Add a copy you own',
        body: CopyFields.extend({ editionId: z.number().int().positive() }),
        response: { 201: Copy, 404: ErrorResponse },
      },
    },
    async (request, reply) => {
      const { editionId, ...fields } = request.body;
      const edition = db.select().from(editions).where(eq(editions.id, editionId)).get();
      if (!edition) throw notFound('Edition');
      const id = db.transaction((tx) => createCopy(tx as unknown as Db, editionId, fields));
      return reply.code(201).send(getCopy(db, id)!);
    },
  );

  app.get(
    '/copies/:id',
    {
      schema: {
        tags: ['copies'],
        summary: 'Get a copy with its edition and work',
        params: IdParam,
        response: { 200: Copy, 404: ErrorResponse },
      },
    },
    async (request) => {
      const copy = getCopy(db, request.params.id);
      if (!copy) throw notFound('Copy');
      return copy;
    },
  );

  app.patch(
    '/copies/:id',
    {
      schema: {
        tags: ['copies'],
        summary: 'Update a copy. `collectionIds`, when given, replaces its collection memberships.',
        params: IdParam,
        body: CopyFields.extend({ editionId: z.number().int().positive().optional() }),
        response: { 200: Copy, 404: ErrorResponse },
      },
    },
    async (request) => {
      const { id } = request.params;
      const { collectionIds, ...fields } = request.body;
      const existing = db.select().from(copies).where(eq(copies.id, id)).get();
      if (!existing) throw notFound('Copy');
      if (fields.editionId !== undefined) {
        const ed = db.select().from(editions).where(eq(editions.id, fields.editionId)).get();
        if (!ed) throw notFound('Edition');
      }
      db.transaction((tx) => {
        tx.update(copies)
          .set({ ...fields, updatedAt: new Date().toISOString() })
          .where(eq(copies.id, id))
          .run();
        if (collectionIds) setCollections(tx as unknown as Db, id, collectionIds);
      });
      return getCopy(db, id)!;
    },
  );

  app.delete(
    '/copies/:id',
    {
      schema: {
        tags: ['copies'],
        summary: 'Delete a copy (and its price history)',
        description:
          'When this was the last copy of its edition, the edition is removed too, with its barcode matches, so a ' +
          'later scan of that barcode is looked up afresh; then the work, if it has no editions left. Editions and ' +
          'works on the wishlist are kept. `keepEdition=true` keeps the edition and its barcode matches.',
        params: IdParam,
        querystring: z.object({ keepEdition: z.enum(['true', 'false']).default('false').transform((v) => v === 'true') }),
        response: { 204: z.null(), 404: ErrorResponse },
      },
    },
    async (request, reply) => {
      const copy = db.select().from(copies).where(eq(copies.id, request.params.id)).get();
      if (!copy) throw notFound('Copy');
      db.transaction((tx) => {
        tx.delete(copies).where(eq(copies.id, copy.id)).run();
        if (request.query.keepEdition) return;
        const editionId = copy.editionId;
        const others = tx.select({ n: count() }).from(copies).where(eq(copies.editionId, editionId)).get()?.n ?? 0;
        const wished = tx.select({ n: count() }).from(wishlistItems).where(eq(wishlistItems.editionId, editionId)).get()?.n ?? 0;
        if (others > 0 || wished > 0) return;
        const edition = tx.select().from(editions).where(eq(editions.id, editionId)).get();
        if (!edition) return;
        // Barcode matches and edition price points go with the edition (cascade).
        tx.delete(editions).where(eq(editions.id, editionId)).run();
        const editionsLeft = tx.select({ n: count() }).from(editions).where(eq(editions.workId, edition.workId)).get()?.n ?? 0;
        const workWished = tx.select({ n: count() }).from(wishlistItems).where(eq(wishlistItems.workId, edition.workId)).get()?.n ?? 0;
        if (editionsLeft === 0 && workWished === 0) tx.delete(works).where(eq(works.id, edition.workId)).run();
      });
      return reply.code(204).send(null);
    },
  );
};
