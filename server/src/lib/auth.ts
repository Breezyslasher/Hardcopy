import { and, eq, gt, lt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/index.js';
import { apiTokens, sessions, users } from '../db/schema.js';
import { randomToken, sha256 } from './crypto.js';
import { forbidden, unauthorized } from './errors.js';

export const SESSION_COOKIE = 'hardcopy_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const API_TOKEN_PREFIX = 'hc_';

export interface AuthUser {
  id: number;
  username: string;
  isAdmin: boolean;
  via: 'session' | 'token';
}

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null;
  }
}

export function createSession(db: Db, userId: number): { token: string; expiresAt: Date } {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  db.insert(sessions)
    .values({ tokenHash: sha256(token), userId, expiresAt: expiresAt.toISOString() })
    .run();
  // Opportunistic cleanup of expired sessions.
  db.delete(sessions).where(lt(sessions.expiresAt, new Date().toISOString())).run();
  return { token, expiresAt };
}

export function deleteSession(db: Db, token: string): void {
  db.delete(sessions).where(eq(sessions.tokenHash, sha256(token))).run();
}

export function createApiToken(db: Db, userId: number, name: string) {
  const token = API_TOKEN_PREFIX + randomToken();
  const row = db
    .insert(apiTokens)
    .values({ userId, name, tokenHash: sha256(token), prefix: token.slice(0, 10) })
    .returning()
    .get();
  return { token, row };
}

function userFromSession(db: Db, token: string): AuthUser | null {
  const row = db
    .select({ id: users.id, username: users.username, isAdmin: users.isAdmin })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date().toISOString())))
    .get();
  return row ? { ...row, via: 'session' } : null;
}

function userFromApiToken(db: Db, token: string): AuthUser | null {
  const hash = sha256(token);
  const row = db
    .select({ id: users.id, username: users.username, isAdmin: users.isAdmin, tokenId: apiTokens.id })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(eq(apiTokens.tokenHash, hash))
    .get();
  if (!row) return null;
  db.update(apiTokens)
    .set({ lastUsedAt: new Date().toISOString() })
    .where(eq(apiTokens.id, row.tokenId))
    .run();
  return { id: row.id, username: row.username, isAdmin: row.isAdmin, via: 'token' };
}

/** Resolves the caller from a Bearer token or the signed session cookie. */
export function authenticate(db: Db, request: FastifyRequest): AuthUser | null {
  const header = request.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    return userFromApiToken(db, header.slice('Bearer '.length).trim());
  }
  const raw = request.cookies[SESSION_COOKIE];
  if (!raw) return null;
  const unsigned = request.unsignCookie(raw);
  if (!unsigned.valid || !unsigned.value) return null;
  return userFromSession(db, unsigned.value);
}

export async function requireUser(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (!request.user) throw unauthorized();
}

export async function requireAdmin(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (!request.user) throw unauthorized();
  if (!request.user.isAdmin) throw forbidden();
}
