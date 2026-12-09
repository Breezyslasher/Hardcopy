import { and, asc, count, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { editions, works } from '../db/schema.js';
import { convertPrintEdition, isPrintType, MediaType } from '../domain/media.js';
import { requireUser } from '../lib/auth.js';
import { conflict, notFound } from '../lib/errors.js';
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
          'Changing the type is refused while editions exist, except between book, comic and manga: then every edition is converted ' +
          '(e.g. paperback to trade paperback; details fields the new type lacks are dropped).',
        params: IdParam,
        body: WorkInput.partial(),
        response: { 200: Work, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (request) => {
      const { id } = request.params;
      const existing = db.select().from(works).where(eq(works.id, id)).get();
      if (!existing) throw notFound('Work');
      const to = request.body.type;
      const changing = to !== undefined && to !== existing.type;
      const eds = changing ? db.select().from(editions).where(eq(editions.workId, id)).all() : [];
      // Book, comic and manga editions are converted along with the work; other types keep the old rule.
      if (eds.length && !(isPrintType(existing.type) && isPrintType(to!))) {
        throw conflict('Cannot change the type of a work that has editions (only between book, comic and manga)');
      }
      const now = new Date().toISOString();
      const row = db.transaction((tx) => {
        for (const ed of eds) {
          const conv = convertPrintEdition(to as 'book', ed.format, (ed.details ?? {}) as Record<string, unknown>);
          tx.update(editions).set({ format: conv.format, details: conv.details, updatedAt: now }).where(eq(editions.id, ed.id)).run();
        }
        return tx.update(works).set({ ...request.body, updatedAt: now }).where(eq(works.id, id)).returning().get()!;
      });
      return toWork(row);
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
