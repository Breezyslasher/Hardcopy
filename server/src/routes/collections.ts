import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { collectionCopies, collections, copies } from '../db/schema.js';
import { requireUser } from '../lib/auth.js';
import { conflict, notFound } from '../lib/errors.js';
import { ErrorResponse, IdParam, likePattern, paginated, PaginationQuery, Timestamp } from '../lib/schemas.js';

export const Collection = z
  .object({
    id: z.number().int(),
    name: z.string(),
    description: z.string().nullable(),
    copyCount: z.number().int(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .meta({ id: 'Collection' });

const CollectionInput = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000).nullable().optional(),
});

const copyCount = sql<number>`(SELECT COUNT(*) FROM ${collectionCopies} WHERE ${collectionCopies.collectionId} = ${collections.id})`;

const SORTS = { name: collections.name, createdAt: collections.createdAt, copyCount } as const;

/** User-defined groupings / shelves, e.g. "4K shelf" or "Box 3 in closet". */
export const collectionRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireUser);

  const get = (id: number) =>
    db
      .select({
        id: collections.id,
        name: collections.name,
        description: collections.description,
        createdAt: collections.createdAt,
        updatedAt: collections.updatedAt,
        copyCount,
      })
      .from(collections)
      .where(eq(collections.id, id))
      .get();

  const assertNameFree = (name: string, exceptId?: number) => {
    const row = db.select().from(collections).where(eq(collections.name, name)).get();
    if (row && row.id !== exceptId) throw conflict('A collection with that name exists');
  };

  app.get(
    '/collections',
    {
      schema: {
        tags: ['collections'],
        summary: 'List collections',
        querystring: z.object({
          ...PaginationQuery,
          sort: z.enum(Object.keys(SORTS) as [keyof typeof SORTS]).default('name'),
          q: z.string().trim().min(1).optional(),
        }),
        response: { 200: paginated(Collection) },
      },
    },
    async (request) => {
      const { page, pageSize, sort, order, q } = request.query;
      const cond = q ? sql`${collections.name} LIKE ${likePattern(q)} ESCAPE '\\'` : undefined;
      const dir = order === 'desc' ? desc : asc;
      const items = db
        .select({
          id: collections.id,
          name: collections.name,
          description: collections.description,
          createdAt: collections.createdAt,
          updatedAt: collections.updatedAt,
          copyCount,
        })
        .from(collections)
        .where(cond)
        .orderBy(dir(SORTS[sort]), asc(collections.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize)
        .all();
      const total = db.select({ n: count() }).from(collections).where(cond).get()?.n ?? 0;
      return { items, total, page, pageSize };
    },
  );

  app.post(
    '/collections',
    {
      schema: {
        tags: ['collections'],
        summary: 'Create a collection',
        body: CollectionInput,
        response: { 201: Collection, 409: ErrorResponse },
      },
    },
    async (request, reply) => {
      assertNameFree(request.body.name);
      const row = db.insert(collections).values(request.body).returning().get();
      return reply.code(201).send(get(row.id)!);
    },
  );

  app.get(
    '/collections/:id',
    {
      schema: {
        tags: ['collections'],
        summary: 'Get a collection. List its copies with GET /copies?collectionId=…',
        params: IdParam,
        response: { 200: Collection, 404: ErrorResponse },
      },
    },
    async (request) => {
      const row = get(request.params.id);
      if (!row) throw notFound('Collection');
      return row;
    },
  );

  app.patch(
    '/collections/:id',
    {
      schema: {
        tags: ['collections'],
        summary: 'Update a collection',
        params: IdParam,
        body: CollectionInput.partial(),
        response: { 200: Collection, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (request) => {
      const { id } = request.params;
      if (!get(id)) throw notFound('Collection');
      if (request.body.name) assertNameFree(request.body.name, id);
      db.update(collections)
        .set({ ...request.body, updatedAt: new Date().toISOString() })
        .where(eq(collections.id, id))
        .run();
      return get(id)!;
    },
  );

  app.delete(
    '/collections/:id',
    {
      schema: {
        tags: ['collections'],
        summary: 'Delete a collection (its copies are kept)',
        params: IdParam,
        response: { 204: z.null(), 404: ErrorResponse },
      },
    },
    async (request, reply) => {
      const res = db.delete(collections).where(eq(collections.id, request.params.id)).run();
      if (res.changes === 0) throw notFound('Collection');
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/collections/:id/copies',
    {
      schema: {
        tags: ['collections'],
        summary: 'Add copies to a collection',
        params: IdParam,
        body: z.object({ copyIds: z.array(z.number().int().positive()).min(1).max(1000) }),
        response: { 200: Collection, 404: ErrorResponse },
      },
    },
    async (request) => {
      const { id } = request.params;
      if (!get(id)) throw notFound('Collection');
      const ids = [...new Set(request.body.copyIds)];
      const found = db.select({ id: copies.id }).from(copies).where(inArray(copies.id, ids)).all();
      if (found.length !== ids.length) throw notFound('Copy');
      db.transaction((tx) => {
        for (const copyId of ids) {
          tx.insert(collectionCopies).values({ collectionId: id, copyId }).onConflictDoNothing().run();
        }
      });
      return get(id)!;
    },
  );

  app.delete(
    '/collections/:id/copies/:copyId',
    {
      schema: {
        tags: ['collections'],
        summary: 'Remove a copy from a collection',
        params: IdParam.extend({ copyId: z.coerce.number().int().positive() }),
        response: { 204: z.null(), 404: ErrorResponse },
      },
    },
    async (request, reply) => {
      const res = db
        .delete(collectionCopies)
        .where(
          and(
            eq(collectionCopies.collectionId, request.params.id),
            eq(collectionCopies.copyId, request.params.copyId),
          ),
        )
        .run();
      if (res.changes === 0) throw notFound('Collection membership');
      return reply.code(204).send(null);
    },
  );
};
