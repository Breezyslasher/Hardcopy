import { count, eq } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { users } from '../db/schema.js';
import {
  createApiToken,
  createSession,
  deleteSession,
  requireUser,
  SESSION_COOKIE,
} from '../lib/auth.js';
import { hashPassword, verifyPassword } from '../lib/crypto.js';
import { HttpError, unauthorized } from '../lib/errors.js';
import { ErrorResponse } from '../lib/schemas.js';
import { NewApiToken } from './tokens.js';

export const Username = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_.-]+$/, 'Letters, digits, ".", "_" and "-" only');
export const Password = z.string().min(8, 'At least 8 characters').max(256);

export const User = z
  .object({
    id: z.number().int(),
    username: z.string(),
    isAdmin: z.boolean(),
  })
  .meta({ id: 'User' });

const Credentials = z.object({ username: Username, password: Password });
const LoginBody = z.object({ username: z.string(), password: z.string() });

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, config } = app;

  function setSessionCookie(reply: FastifyReply, userId: number) {
    const { token, expiresAt } = createSession(db, userId);
    reply.setCookie(SESSION_COOKIE, token, {
      signed: true,
      httpOnly: true,
      sameSite: 'lax',
      secure: config.secureCookies,
      path: '/',
      expires: expiresAt,
    });
  }

  async function checkCredentials(username: string, password: string) {
    const user = db.select().from(users).where(eq(users.username, username)).get();
    // Hash anyway on unknown users to keep timing similar.
    const ok = await verifyPassword(
      password,
      user?.passwordHash ?? 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAA',
    );
    if (!user || !ok) throw new HttpError(401, 'invalid_credentials', 'Invalid username or password');
    return user;
  }

  app.get(
    '/setup',
    {
      schema: {
        tags: ['auth'],
        summary: 'Whether first-boot setup (creating the admin account) is still needed',
        security: [],
        response: { 200: z.object({ needsSetup: z.boolean() }) },
      },
    },
    async () => {
      const row = db.select({ n: count() }).from(users).get();
      return { needsSetup: (row?.n ?? 0) === 0 };
    },
  );

  app.post(
    '/setup',
    {
      schema: {
        tags: ['auth'],
        summary: 'Create the first admin account (only allowed while no users exist)',
        security: [],
        body: Credentials,
        response: { 201: User, 409: ErrorResponse },
      },
    },
    async (request, reply) => {
      const passwordHash = await hashPassword(request.body.password);
      const user = db.transaction((tx) => {
        const row = tx.select({ n: count() }).from(users).get();
        if ((row?.n ?? 0) > 0) return null;
        return tx
          .insert(users)
          .values({ username: request.body.username, passwordHash, isAdmin: true })
          .returning()
          .get();
      });
      if (!user) throw new HttpError(409, 'already_set_up', 'Setup has already been completed');
      setSessionCookie(reply, user.id);
      return reply.code(201).send({ id: user.id, username: user.username, isAdmin: user.isAdmin });
    },
  );

  app.post(
    '/auth/login',
    {
      schema: {
        tags: ['auth'],
        summary: 'Log in and receive a session cookie',
        security: [],
        body: LoginBody,
        response: { 200: User, 401: ErrorResponse },
      },
    },
    async (request, reply) => {
      const user = await checkCredentials(request.body.username, request.body.password);
      setSessionCookie(reply, user.id);
      return { id: user.id, username: user.username, isAdmin: user.isAdmin };
    },
  );

  app.post(
    '/auth/token',
    {
      schema: {
        tags: ['auth'],
        summary: 'Exchange username and password for a new personal API token (for API clients)',
        security: [],
        body: LoginBody.extend({ name: z.string().trim().min(1).max(100) }),
        response: { 201: NewApiToken, 401: ErrorResponse },
      },
    },
    async (request, reply) => {
      const user = await checkCredentials(request.body.username, request.body.password);
      const { token, row } = createApiToken(db, user.id, request.body.name);
      return reply.code(201).send({
        id: row.id,
        name: row.name,
        prefix: row.prefix,
        createdAt: row.createdAt,
        lastUsedAt: row.lastUsedAt,
        token,
      });
    },
  );

  app.post(
    '/auth/logout',
    {
      schema: {
        tags: ['auth'],
        summary: 'End the current session',
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      const raw = request.cookies[SESSION_COOKIE];
      if (raw) {
        const unsigned = request.unsignCookie(raw);
        if (unsigned.valid && unsigned.value) deleteSession(db, unsigned.value);
      }
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/auth/me',
    {
      onRequest: requireUser,
      schema: {
        tags: ['auth'],
        summary: 'The authenticated user',
        response: { 200: User, 401: ErrorResponse },
      },
    },
    async (request) => {
      const u = request.user;
      if (!u) throw unauthorized();
      return { id: u.id, username: u.username, isAdmin: u.isAdmin };
    },
  );

  app.post(
    '/auth/password',
    {
      onRequest: requireUser,
      schema: {
        tags: ['auth'],
        summary: 'Change your own password',
        body: z.object({ currentPassword: z.string(), newPassword: Password }),
        response: { 204: z.null(), 401: ErrorResponse },
      },
    },
    async (request, reply) => {
      const me = request.user!;
      await checkCredentials(me.username, request.body.currentPassword);
      const passwordHash = await hashPassword(request.body.newPassword);
      db.update(users)
        .set({ passwordHash, updatedAt: new Date().toISOString() })
        .where(eq(users.id, me.id))
        .run();
      return reply.code(204).send(null);
    },
  );
};
