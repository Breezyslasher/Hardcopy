import { and, asc, count, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { editions, works } from '../db/schema.js';
import { convertEdition, convertPrintEdition, isPrintType, MediaType } from '../domain/media.js';
import { requireUser } from '../lib/auth.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { resolveBarcode } from '../barcode/resolver.js';
import type { Db } from '../db/index.js';
import { findWorkByExternalIds, volumeOf } from '../domain/volumes.js';
import { getAllSettings } from '../domain/settings.js';
import type { Candidate } from '../providers/types.js';
import {
  csv,
  ErrorResponse,
  ExternalIds,
  IdParam,
  likePattern,
  paginated,
  PaginationQuery,
  Timestamp,
} from '../lib/schemas.js';

export const Work = z
  .object({
    id: z.number().int(),
    type: MediaType,
    title: z.string(),
    year: z.number().int().nullable(),
    creators: z.array(z.string()),
    coverUrl: z.string().nullable(),
    externalIds: ExternalIds,
    metadata: z.record(z.string(), z.unknown()).nullable(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .meta({ id: 'Work' });

export const WorkInput = z.object({
  type: MediaType,
  title: z.string().trim().min(1).max(500),
  year: z.number().int().min(1800).max(2200).nullable().optional(),
  creators: z.array(z.string().trim().min(1)).max(50).optional(),
  coverUrl: z.string().url().nullable().optional(),
  externalIds: ExternalIds.optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
});

const SORTS = {
  title: works.title,
  year: works.year,
  createdAt: works.createdAt,
  updatedAt: works.updatedAt,
} as const;

export const toWork = (w: typeof works.$inferSelect) => ({
  ...w,
  type: w.type as MediaType,
});

export const workRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireUser);

  app.get(
    '/works',
    {
      schema: {
        tags: ['works'],
        summary: 'List works',
        querystring: z.object({
          ...PaginationQuery,
          sort: z.enum(Object.keys(SORTS) as [keyof typeof SORTS]).default('title'),
          type: csv(MediaType).describe('Filter by media type(s), comma-separated'),
          q: z.string().trim().min(1).optional().describe('Title contains'),
          year: z.coerce.number().int().optional(),
        }),
        response: { 200: paginated(Work) },
      },
    },
    async (request) => {
      const { page, pageSize, sort, order, type, q, year } = request.query;
      const where: SQL[] = [];
      if (type?.length) where.push(inArray(works.type, type));
      if (q) where.push(sql`${works.title} LIKE ${likePattern(q)} ESCAPE '\\'`);
      if (year !== undefined) where.push(eq(works.year, year));
      const cond = where.length ? and(...where) : undefined;
      const dir = order === 'desc' ? desc : asc;
      const items = db
        .select()
        .from(works)
        .where(cond)
        .orderBy(dir(SORTS[sort]), asc(works.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize)
        .all();
      const total = db.select({ n: count() }).from(works).where(cond).get()?.n ?? 0;
      return { items: items.map(toWork), total, page, pageSize };
    },
  );

  app.post(
    '/works',
    {
      schema: { tags: ['works'], summary: 'Create a work', body: WorkInput, response: { 201: Work } },
    },
    async (request, reply) => {
      const row = db.insert(works).values(request.body).returning().get();
      return reply.code(201).send(toWork(row));
    },
  );

  app.get(
    '/works/:id',
    {
      schema: {
        tags: ['works'],
        summary: 'Get a work',
        params: IdParam,
        response: { 200: Work, 404: ErrorResponse },
      },
    },
    async (request) => {
      const row = db.select().from(works).where(eq(works.id, request.params.id)).get();
      if (!row) throw notFound('Work');
      return toWork(row);
    },
  );

  app.patch(
    '/works/:id',
    {
      schema: {
        tags: ['works'],
        summary: 'Update a work',
        description:
          'Changing the type converts every edition of the work. Between book, comic and manga formats are mapped ' +
          '(e.g. paperback to trade paperback). Otherwise an edition keeps its format when the new type allows it ' +
          '(a DVD filed as a movie that is a concert film becomes a music DVD), else takes `editionFormat`; the change is ' +
          'refused (409) when an edition would have no allowed format. Details fields the new type lacks are dropped.',
        params: IdParam,
        body: WorkInput.partial().extend({
          editionFormat: z
            .string()
            .min(1)
            .optional()
            .describe("With a type change: the format for editions whose format the new type does not allow"),
        }),
        response: { 200: Work, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (request) => {
      const { id } = request.params;
      const existing = db.select().from(works).where(eq(works.id, id)).get();
      if (!existing) throw notFound('Work');
      const { editionFormat, ...body } = request.body;
      const to = body.type;
      const changing = to !== undefined && to !== existing.type;
      const eds = changing ? db.select().from(editions).where(eq(editions.workId, id)).all() : [];
      // Every edition is converted along with the work.
      const converted = eds.map((ed) => {
        const details = (ed.details ?? {}) as Record<string, unknown>;
        const conv =
          isPrintType(existing.type) && isPrintType(to!) ? convertPrintEdition(to, ed.format, details) : convertEdition(to!, ed.format, details, editionFormat);
        if (!conv) throw conflict(`Edition ${ed.id} has format "${ed.format}", which ${to} does not allow: send editionFormat with the new format`);
        return { id: ed.id, ...conv };
      });
      const now = new Date().toISOString();
      const row = db.transaction((tx) => {
        for (const ed of converted) {
          tx.update(editions).set({ format: ed.format, details: ed.details, updatedAt: now }).where(eq(editions.id, ed.id)).run();
        }
        return tx.update(works).set({ ...body, updatedAt: now }).where(eq(works.id, id)).returning().get()!;
      });
      return toWork(row);
    },
  );

  app.post(
    '/works/:id/split-volumes',
    {
      schema: {
        tags: ['works'],
        summary: 'Move editions of other volumes to titles of their own',
        description:
          'For a book, manga or comic title holding several editions: looks each edition barcode up in the remote ' +
          'sources and moves editions whose title names a different volume to the title for that volume (an existing ' +
          'one with the same external id and volume, or a new one). Repairs volumes filed together because a source ' +
          'gives a whole series one work id. Copies, values and barcode matches move with their editions.',
        params: IdParam,
        response: {
          200: z.object({
            work: Work,
            moved: z.array(z.object({ editionId: z.number().int(), workId: z.number().int(), title: z.string() })),
          }),
          400: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request) => {
      const { id } = request.params;
      const work = db.select().from(works).where(eq(works.id, id)).get();
      if (!work) throw notFound('Work');
      if (!isPrintType(work.type)) throw badRequest('Only books, manga and comics have volumes to split');
      const deps = { db, ctx: { settings: getAllSettings(db), http: app.http }, log: (msg: string) => request.log.warn(msg) };

      // What each edition's barcode says it is.
      const found: { edition: typeof editions.$inferSelect; title: string; candidate: Candidate }[] = [];
      for (const e of db.select().from(editions).where(eq(editions.workId, id)).all()) {
        if (!e.barcode) continue;
        const res = await resolveBarcode(deps, e.barcode, { type: work.type as MediaType, remoteOnly: true });
        const candidate = res.matches[0]?.candidate;
        if (candidate?.work.title) found.push({ edition: e, title: candidate.work.title, candidate });
      }

      const now = new Date().toISOString();
      const moved: { editionId: number; workId: number; title: string }[] = [];
      const result = db.transaction((tx) => {
        let current = work;
        // When no edition is the volume the title names (e.g. it was renamed), the title takes the first edition's.
        if (found.length && !found.some((f) => volumeOf(f.title) === volumeOf(current.title))) {
          const first = found[0]!;
          current = tx.update(works).set({ title: first.title, updatedAt: now }).where(eq(works.id, id)).returning().get()!;
        }
        for (const f of found) {
          if (volumeOf(f.title) === volumeOf(current.title)) continue;
          const ids = { ...(work.externalIds as Record<string, string>), ...(f.candidate.work.externalIds ?? {}) };
          const target =
            findWorkByExternalIds(tx as unknown as Db, work.type, ids, f.title) ??
            tx
              .insert(works)
              .values({
                type: work.type,
                title: f.title,
                year: f.candidate.work.year ?? work.year,
                creators: f.candidate.work.creators?.length ? f.candidate.work.creators : work.creators,
                coverUrl: f.candidate.edition?.coverUrl ?? f.candidate.work.coverUrl ?? null,
                externalIds: ids,
              })
              .returning()
              .get();
          if (target.id === id) continue;
          const cover = f.edition.coverUrl ?? f.candidate.edition?.coverUrl ?? f.candidate.work.coverUrl ?? null;
          tx.update(editions).set({ workId: target.id, coverUrl: cover, updatedAt: now }).where(eq(editions.id, f.edition.id)).run();
          moved.push({ editionId: f.edition.id, workId: target.id, title: target.title });
        }
        return current;
      });
      return { work: toWork(result), moved };
    },
  );

  app.delete(
    '/works/:id',
    {
      schema: {
        tags: ['works'],
        summary: 'Delete a work. Refused while it has editions.',
        params: IdParam,
        response: { 204: z.null(), 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const existing = db.select().from(works).where(eq(works.id, id)).get();
      if (!existing) throw notFound('Work');
      const n = db.select({ n: count() }).from(editions).where(eq(editions.workId, id)).get()?.n ?? 0;
      if (n > 0) throw conflict('Work has editions; delete them first', { editions: n });
      db.delete(works).where(eq(works.id, id)).run();
      return reply.code(204).send(null);
    },
  );
};
