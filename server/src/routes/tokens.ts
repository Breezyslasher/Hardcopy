import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { apiTokens } from '../db/schema.js';
import { createApiToken, requireUser } from '../lib/auth.js';
import { notFound } from '../lib/errors.js';
import { ErrorResponse, IdParam, Timestamp } from '../lib/schemas.js';

export const ApiToken = z
  .object({
    id: z.number().int(),
    name: z.string(),
    prefix: z.string().describe('First characters of the token, for identification'),
    createdAt: Timestamp,
    lastUsedAt: Timestamp.nullable(),
  })
  .meta({ id: 'ApiToken' });

export const NewApiToken = ApiToken.extend({
  token: z.string().describe('The full token. Shown only once; send as `Authorization: Bearer <token>`'),
}).meta({ id: 'NewApiToken' });

const toToken = (t: typeof apiTokens.$inferSelect) => ({
  id: t.id,
  name: t.name,
  prefix: t.prefix,
  createdAt: t.createdAt,
  lastUsedAt: t.lastUsedAt,
});

/** Personal API tokens of the authenticated user. */
export const tokenRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  app.get(
    '/tokens',
    {
      onRequest: requireUser,
      schema: { tags: ['tokens'], summary: 'List your API tokens', response: { 200: z.array(ApiToken) } },
    },
    async (request) =>
      db
        .select()
        .from(apiTokens)
        .where(eq(apiTokens.userId, request.user!.id))
        .orderBy(desc(apiTokens.id))
        .all()
        .map(toToken),
  );

  app.post(
    '/tokens',
    {
      onRequest: requireUser,
      schema: {
        tags: ['tokens'],
        summary: 'Create an API token',
        body: z.object({ name: z.string().trim().min(1).max(100) }),
        response: { 201: NewApiToken },
      },
    },
    async (request, reply) => {
      const { token, row } = createApiToken(db, request.user!.id, request.body.name);
      return reply.code(201).send({ ...toToken(row), token });
    },
  );

  app.delete(
    '/tokens/:id',
    {
      onRequest: requireUser,
      schema: {
        tags: ['tokens'],
        summary: 'Revoke an API token',
        params: IdParam,
        response: { 204: z.null(), 404: ErrorResponse },
      },
    },
    async (request, reply) => {
      const res = db
        .delete(apiTokens)
        .where(and(eq(apiTokens.id, request.params.id), eq(apiTokens.userId, request.user!.id)))
        .run();
      if (res.changes === 0) throw notFound('Token');
      return reply.code(204).send(null);
    },
  );
};
