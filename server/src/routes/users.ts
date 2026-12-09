import { and, count, eq, ne } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { users } from '../db/schema.js';
import { requireAdmin } from '../lib/auth.js';
import { hashPassword } from '../lib/crypto.js';
import { conflict, notFound } from '../lib/errors.js';
import { ErrorResponse, IdParam } from '../lib/schemas.js';
import { Password, User, Username } from './auth.js';

const toUser = (u: typeof users.$inferSelect) => ({ id: u.id, username: u.username, isAdmin: u.isAdmin });

/** Household user management (admin only). */
export const userRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  // Encapsulated plugin: this hook applies only to the routes below.
  app.addHook('onRequest', requireAdmin);

  app.get(
    '/users',
    { schema: { tags: ['users'], summary: 'List users (admin)', response: { 200: z.array(User) } } },
    async () => db.select().from(users).orderBy(users.id).all().map(toUser),
  );

  app.post(
    '/users',
    {
      schema: {
        tags: ['users'],
        summary: 'Create a user (admin)',
        body: z.object({ username: Username, password: Password, isAdmin: z.boolean().default(false) }),
        response: { 201: User, 409: ErrorResponse },
      },
    },
    async (request, reply) => {
      const exists = db.select().from(users).where(eq(users.username, request.body.username)).get();
      if (exists) throw conflict('Username already taken');
      const row = db
        .insert(users)
        .values({
          username: request.body.username,
          passwordHash: await hashPassword(request.body.password),
          isAdmin: request.body.isAdmin,
        })
        .returning()
        .get();
      return reply.code(201).send(toUser(row));
    },
  );

  app.patch(
    '/users/:id',
    {
      schema: {
        tags: ['users'],
        summary: 'Update a user: reset password or change admin flag (admin)',
        params: IdParam,
        body: z.object({ password: Password.optional(), isAdmin: z.boolean().optional() }),
        response: { 200: User, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (request) => {
      const { id } = request.params;
      const user = db.select().from(users).where(eq(users.id, id)).get();
      if (!user) throw notFound('User');
      if (request.body.isAdmin === false && user.isAdmin) assertAnotherAdmin(id);
      const set: Partial<typeof users.$inferInsert> = { updatedAt: new Date().toISOString() };
      if (request.body.password) set.passwordHash = await hashPassword(request.body.password);
      if (request.body.isAdmin !== undefined) set.isAdmin = request.body.isAdmin;
      return toUser(db.update(users).set(set).where(eq(users.id, id)).returning().get()!);
    },
  );

  app.delete(
    '/users/:id',
    {
      schema: {
        tags: ['users'],
        summary: 'Delete a user (admin)',
        params: IdParam,
        response: { 204: z.null(), 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      const user = db.select().from(users).where(eq(users.id, id)).get();
      if (!user) throw notFound('User');
      if (user.isAdmin) assertAnotherAdmin(id);
      db.delete(users).where(eq(users.id, id)).run();
      return reply.code(204).send(null);
    },
  );

  function assertAnotherAdmin(exceptId: number) {
    const row = db
      .select({ n: count() })
      .from(users)
      .where(and(eq(users.isAdmin, true), ne(users.id, exceptId)))
      .get();
    if ((row?.n ?? 0) === 0) throw conflict('At least one admin must remain');
  }
};
