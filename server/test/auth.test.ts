import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { makeApp, makeClient } from './helpers.js';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('first-boot setup', () => {
  it('requires setup on an empty database and allows it once', async () => {
    app = await makeApp();
    expect((await app.inject('/api/v1/setup')).json()).toEqual({ needsSetup: true });

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: { username: 'breezy', password: 'password123' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ username: 'breezy', isAdmin: true });
    expect(res.cookies.find((c) => c.name === 'hardcopy_session')?.httpOnly).toBe(true);

    expect((await app.inject('/api/v1/setup')).json()).toEqual({ needsSetup: false });
    const again = await app.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: { username: 'other', password: 'password123' },
    });
    expect(again.statusCode).toBe(409);
  });

  it('rejects short passwords', async () => {
    app = await makeApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: { username: 'breezy', password: 'short' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('validation_error');
  });
});

describe('sessions and tokens', () => {
  it('logs in with a cookie and logs out', async () => {
    const c = await makeClient();
    app = c.app;
    const bad = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'wrong password' },
    });
    expect(bad.statusCode).toBe(401);

    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'correct horse battery' },
    });
    expect(login.statusCode).toBe(200);
    const cookie = login.cookies.find((x) => x.name === 'hardcopy_session')!;
    const cookies = { hardcopy_session: cookie.value };

    const me = await app.inject({ url: '/api/v1/auth/me', cookies });
    expect(me.json()).toMatchObject({ username: 'admin' });

    // Body-less POST with a JSON content type, as browser/Android HTTP clients send it.
    const out = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      cookies,
      headers: { 'content-type': 'application/json' },
    });
    expect(out.statusCode).toBe(204);
    expect((await app.inject({ url: '/api/v1/auth/me', cookies })).statusCode).toBe(401);
  });

  it('still rejects malformed JSON bodies', async () => {
    const c = await makeClient();
    app = c.app;
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: '{"username":',
      headers: { 'content-type': 'application/json' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects a tampered session cookie', async () => {
    const c = await makeClient();
    app = c.app;
    const res = await app.inject({ url: '/api/v1/auth/me', cookies: { hardcopy_session: 'forged.value' } });
    expect(res.statusCode).toBe(401);
  });

  it('creates, lists and revokes API tokens', async () => {
    const c = await makeClient();
    app = c.app;
    const created = await c.req('POST', '/tokens', { name: 'android' });
    expect(created.statusCode).toBe(201);
    const { id, token } = created.json();
    expect(token).toMatch(/^hc_/);

    expect((await c.req('GET', '/auth/me', undefined, token)).statusCode).toBe(200);
    const list = (await c.req('GET', '/tokens')).json();
    expect(list.map((t: { name: string }) => t.name)).toContain('android');
    expect(JSON.stringify(list)).not.toContain(token);

    expect((await c.req('DELETE', `/tokens/${id}`)).statusCode).toBe(204);
    expect((await c.req('GET', '/auth/me', undefined, token)).statusCode).toBe(401);
  });

  it('requires auth for data endpoints', async () => {
    const c = await makeClient();
    app = c.app;
    expect((await c.req('GET', '/works', undefined, null)).statusCode).toBe(401);
    expect((await c.req('GET', '/works', undefined, 'hc_bogus')).statusCode).toBe(401);
  });
});

describe('users', () => {
  it('admin manages users; non-admins are refused', async () => {
    const c = await makeClient();
    app = c.app;
    const created = await c.req('POST', '/users', { username: 'partner', password: 'password456' });
    expect(created.statusCode).toBe(201);

    const tok = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/token',
      payload: { username: 'partner', password: 'password456', name: 'p' },
    });
    const partnerToken = tok.json().token;
    expect((await c.req('GET', '/users', undefined, partnerToken)).statusCode).toBe(403);
    expect((await c.req('GET', '/works', undefined, partnerToken)).statusCode).toBe(200);

    const me = (await c.req('GET', '/auth/me')).json();
    expect((await c.req('DELETE', `/users/${me.id}`)).statusCode).toBe(409);
    expect((await c.req('DELETE', `/users/${created.json().id}`)).statusCode).toBe(204);
  });
});
