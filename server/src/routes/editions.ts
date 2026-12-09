import { and, asc, count, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { barcodeMatches, copies, editions, works } from '../db/schema.js';
import { MediaType, validateEditionForType } from '../domain/media.js';
import { requireUser } from '../lib/auth.js';
import { normalizeBarcode } from '../lib/barcode.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { resolveBarcode } from '../barcode/resolver.js';
import { getAllSettings } from '../domain/settings.js';
import {
  csv,
  DateString,
  ErrorResponse,
  ExternalIds,
  IdParam,
  likePattern,
  paginated,
  PaginationQuery,
  Timestamp,
} from '../lib/schemas.js';

export const Edition = z
  .object({
    id: z.number().int(),
    workId: z.number().int(),
    format: z.string(),
    barcode: z.string().nullable(),
    catalogNumber: z.string().nullable(),
    region: z.string().nullable(),
    publisher: z.string().nullable().describe('Publisher, label or studio'),
    releaseDate: z.string().nullable(),
    editionName: z.string().nullable().describe('e.g. "Criterion", "Steelbook", "1st pressing"'),
    discCount: z.number().int().nullable().describe('Disc or volume count'),
    packagingNotes: z.string().nullable(),
    coverUrl: z.string().nullable(),
    externalIds: ExternalIds,
    details: z
      .record(z.string(), z.unknown())
      .describe('Media-type specific fields, validated against the work type'),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .meta({ id: 'Edition' });

const optStr = (max = 500) => z.string().trim().min(1).max(max).nullable().optional();

export const EditionFields = z.object({
  format: z.string().trim().min(1).max(50),
  barcode: optStr(32),
  catalogNumber: optStr(100),
  region: optStr(50),
  publisher: optStr(),
  releaseDate: DateString.nullable().optional(),
  editionName: optStr(),
  discCount: z.number().int().min(1).max(1000).nullable().optional(),
  packagingNotes: optStr(5000),
  coverUrl: z.string().url().nullable().optional(),
  externalIds: ExternalIds.optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

const EditionCreate = EditionFields.extend({ workId: z.number().int().positive() });

const SORTS = {
  createdAt: editions.createdAt,
  updatedAt: editions.updatedAt,
  releaseDate: editions.releaseDate,
  title: works.title,
  format: editions.format,
} as const;

/** Records a user-confirmed barcode -> edition match (the local barcode cache). */
export function rememberBarcode(db: Db, barcode: string, editionId: number, source: string) {
  db.insert(barcodeMatches)
    .values({ barcode, editionId, confirmedByUser: true, source })
    .onConflictDoUpdate({
      target: [barcodeMatches.barcode, barcodeMatches.editionId],
      set: { confirmedByUser: true },
    })
    .run();
}

export function checkForType(type: string, format: string, details: unknown) {
  const res = validateEditionForType(type as MediaType, format, details);
  if ('errors' in res) throw badRequest('Edition does not match its work type', res.errors);
  return res.details;
}

/**
 * Inserts an edition after validating it against its work's type. A barcode is
 * normalized and recorded as a confirmed match in the local barcode cache.
 * Call inside a transaction when combined with other writes.
 */
export function createEdition(
  db: Db,
  work: typeof works.$inferSelect,
  body: z.infer<typeof EditionFields>,
  source = 'manual',
) {
  const details = checkForType(work.type, body.format, body.details);
  const barcode = body.barcode ? normalizeBarcode(body.barcode) || null : body.barcode;
  const e = db.insert(editions).values({ ...body, workId: work.id, barcode, details }).returning().get();
  if (barcode) rememberBarcode(db, barcode, e.id, source);
  return e;
}

export const editionRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireUser);

  app.get(
    '/editions',
    {
      schema: {
        tags: ['editions'],
        summary: 'List editions',
        querystring: z.object({
          ...PaginationQuery,
          sort: z.enum(Object.keys(SORTS) as [keyof typeof SORTS]).default('title'),
          workId: z.coerce.number().int().optional(),
          type: csv(MediaType),
          format: csv(z.string()),
          barcode: z.string().optional().describe('Exact barcode (normalized)'),
          q: z.string().trim().min(1).optional().describe('Work title or edition name contains'),
        }),
        response: { 200: paginated(Edition) },
      },
    },
    async (request) => {
      const { page, pageSize, sort, order, workId, type, format, barcode, q } = request.query;
      const where: SQL[] = [];
      if (workId !== undefined) where.push(eq(editions.workId, workId));
      if (type?.length) where.push(inArray(works.type, type));
      if (format?.length) where.push(inArray(editions.format, format));
      if (barcode) where.push(eq(editions.barcode, normalizeBarcode(barcode)));
      if (q) {
        const p = likePattern(q);
        where.push(
          or(
            sql`${works.title} LIKE ${p} ESCAPE '\\'`,
            sql`${editions.editionName} LIKE ${p} ESCAPE '\\'`,
          )!,
        );
      }
      const cond = where.length ? and(...where) : undefined;
      const dir = order === 'desc' ? desc : asc;
      const items = db
        .select({ edition: editions })
        .from(editions)
        .innerJoin(works, eq(works.id, editions.workId))
        .where(cond)
        .orderBy(dir(SORTS[sort]), asc(editions.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize)
        .all()
        .map((r) => r.edition);
      const total =
        db
          .select({ n: count() })
          .from(editions)
          .innerJoin(works, eq(works.id, editions.workId))
          .where(cond)
          .get()?.n ?? 0;
      return { items, total, page, pageSize };
    },
  );

  app.post(
    '/editions',
    {
      schema: {
        tags: ['editions'],
        summary: 'Create an edition. A barcode is remembered in the local barcode cache.',
        body: EditionCreate,
        response: { 201: Edition, 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const work = db.select().from(works).where(eq(works.id, body.workId)).get();
      if (!work) throw notFound('Work');
      const { workId: _w, ...fields } = body;
      const row = db.transaction((tx) => createEdition(tx as unknown as Db, work, fields));
      return reply.code(201).send(row);
    },
  );

  app.get(
    '/editions/:id',
    {
      schema: {
        tags: ['editions'],
        summary: 'Get an edition',
        params: IdParam,
        response: { 200: Edition, 404: ErrorResponse },
      },
    },
    async (request) => {
      const row = db.select().from(editions).where(eq(editions.id, request.params.id)).get();
      if (!row) throw notFound('Edition');
      return row;
    },
  );

  app.patch(
    '/editions/:id',
    {
      schema: {
        tags: ['editions'],
        summary: 'Update an edition',
        params: IdParam,
        body: EditionFields.partial().extend({ workId: z.number().int().positive().optional() }),
        response: { 200: Edition, 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (request) => {
      const { id } = request.params;
      const existing = db.select().from(editions).where(eq(editions.id, id)).get();
      if (!existing) throw notFound('Edition');
      const workId = request.body.workId ?? existing.workId;
      const work = db.select().from(works).where(eq(works.id, workId)).get();
      if (!work) throw notFound('Work');
      const details = checkForType(
        work.type,
        request.body.format ?? existing.format,
        request.body.details ?? existing.details,
      );
      const patch = { ...request.body, details, updatedAt: new Date().toISOString() };
      if (request.body.barcode !== undefined) {
        patch.barcode = request.body.barcode ? normalizeBarcode(request.body.barcode) || null : null;
      }
      return db.transaction((tx) => {
        const row = tx.update(editions).set(patch).where(eq(editions.id, id)).returning().get()!;
        if (patch.barcode !== undefined && patch.barcode !== existing.barcode) {
          if (existing.barcode) {
            tx.delete(barcodeMatches)
              .where(and(eq(barcodeMatches.editionId, id), eq(barcodeMatches.barcode, existing.barcode)))
              .run();
          }
          if (patch.barcode) rememberBarcode(tx as unknown as Db, patch.barcode, id, 'manual');
        }
        return row;
      });
    },
  );

  app.post(
    '/editions/:id/cover/find',
    {
      schema: {
        tags: ['editions'],
        summary: "Find a missing cover by the edition's barcode",
        description:
          'Looks the edition barcode up in the remote metadata sources (skipping the local barcode cache) and ' +
          "stores the first edition cover found (for movies and TV, the case art) on the edition, and on the work when it has none. " +
          'A work-level image such as a film poster is only used when the work has no cover. Returns the edition and whether a cover was found.',
        params: IdParam,
        response: { 200: z.object({ found: z.boolean(), edition: Edition }), 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (request) => {
      const { id } = request.params;
      const existing = db.select().from(editions).where(eq(editions.id, id)).get();
      if (!existing) throw notFound('Edition');
      const work = db.select().from(works).where(eq(works.id, existing.workId)).get()!;
      if (!existing.barcode) throw badRequest('This edition has no barcode to look up');
      const res = await resolveBarcode(
        { db, ctx: { settings: getAllSettings(db), http: app.http }, log: (msg) => request.log.warn(msg) },
        existing.barcode,
        { type: work.type as MediaType, remoteOnly: true },
      );
      // Prefer the edition's own art (a disc case, a book cover); a work-level image (a film
      // poster) only fills in when the work has no cover at all.
      const editionCover = res.matches.map((m) => m.candidate.edition?.coverUrl).find((u): u is string => !!u);
      const workCover = work.coverUrl ? undefined : res.matches.map((m) => m.candidate.work.coverUrl).find((u): u is string => !!u);
      const cover = editionCover ?? workCover;
      if (!cover) return { found: false, edition: existing };
      const now = new Date().toISOString();
      const row = db.transaction((tx) => {
        if (!work.coverUrl) tx.update(works).set({ coverUrl: cover, updatedAt: now }).where(eq(works.id, work.id)).run();
        return tx.update(editions).set({ coverUrl: cover, updatedAt: now }).where(eq(editions.id, id)).returning().get()!;
      });
      return { found: true, edition: row };
    },
  );

  app.delete(
    '/editions/:id',
    {
      schema: {
        tags: ['editions'],
        summary: 'Delete an edition. Refused while copies of it exist.',
        params: IdParam,
        response: { 204: z.null(), 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const existing = db.select().from(editions).where(eq(editions.id, id)).get();
      if (!existing) throw notFound('Edition');
      const n = db.select({ n: count() }).from(copies).where(eq(copies.editionId, id)).get()?.n ?? 0;
      if (n > 0) throw conflict('Edition has copies; delete them first', { copies: n });
      db.delete(editions).where(eq(editions.id, id)).run();
      return reply.code(204).send(null);
    },
  );
};
