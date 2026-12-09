import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { makeClient } from './helpers.js';

let app: FastifyInstance | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  await app?.close();
});

describe('settings', () => {
  it('has defaults and never returns secret values', async () => {
    const c = await makeClient();
    app = c.app;
    const s = (await c.req('GET', '/settings')).json();
    expect(s.values).toMatchObject({ currency: 'USD', ebayMarketplace: 'EBAY_US', language: 'en-US' });
    expect(s.secrets.tmdbApiKey).toBe(false);

    const patched = await c.req('PATCH', '/settings', { currency: 'EUR', tmdbApiKey: 'not-a-real-key' });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().values.currency).toBe('EUR');
    expect(patched.json().secrets.tmdbApiKey).toBe(true);
    expect(patched.body).not.toContain('not-a-real-key');

    const reset = await c.req('PATCH', '/settings', { currency: null, tmdbApiKey: null });
    expect(reset.json().values.currency).toBe('USD');
    expect(reset.json().secrets.tmdbApiKey).toBe(false);
  });

  it('validates values and rejects unknown keys', async () => {
    const c = await makeClient();
    app = c.app;
    expect((await c.req('PATCH', '/settings', { currency: 'dollars' })).statusCode).toBe(400);
    expect((await c.req('PATCH', '/settings', { nope: 1 })).statusCode).toBe(400);
  });

  it('environment variables override stored values and are read-only', async () => {
    vi.stubEnv('HARDCOPY_CURRENCY', 'GBP');
    const c = await makeClient();
    app = c.app;
    const s = (await c.req('GET', '/settings')).json();
    expect(s.values.currency).toBe('GBP');
    expect(s.envOverrides).toContain('currency');
    expect((await c.req('PATCH', '/settings', { currency: 'EUR' })).statusCode).toBe(409);
  });
});
