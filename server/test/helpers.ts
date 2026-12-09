import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../src/app.js';
import type { ServerConfig } from '../src/config.js';
import { openDb, runMigrations } from '../src/db/index.js';
import { type FetchLike, RATE_LIMITS } from '../src/providers/http.js';

export const NO_RATE_LIMITS = Object.fromEntries(Object.keys(RATE_LIMITS).map((k) => [k, 0]));

export interface AppTestOptions {
  fetch?: FetchLike;
  /** Data volume for tests that write files (e.g. cached covers). */
  dataDir?: string;
}

export const config: ServerConfig = {
  host: '127.0.0.1',
  port: 0,
  dataDir: '/nonexistent',
  logLevel: 'silent',
  webDir: null,
  secureCookies: false,
};

export async function makeApp(opts: AppTestOptions = {}): Promise<FastifyInstance> {
  const db = openDb(':memory:');
  runMigrations(db);
  return buildApp({
    db,
    config: opts.dataDir ? { ...config, dataDir: opts.dataDir } : config,
    sessionSecret: 'test-secret-'.padEnd(48, 'x'),
    // Tests never reach the network: an unexpected request fails loudly.
    fetch: opts.fetch ?? (async (url) => { throw new Error(`unexpected network call: ${url}`); }),
    rateLimits: NO_RATE_LIMITS,
    retryDelayMs: 0,
  });
}

export interface Client {
  app: FastifyInstance;
  token: string;
  req(method: string, url: string, body?: unknown, token?: string | null): Promise<LightMyRequestResponse>;
}

/** App with an admin set up and an API token for requests. */
export async function makeClient(opts: AppTestOptions = {}): Promise<Client> {
  const app = await makeApp(opts);
  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/setup',
    payload: { username: 'admin', password: 'correct horse battery' },
  });
  if (setup.statusCode !== 201) throw new Error(setup.body);
  const tok = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/token',
    payload: { username: 'admin', password: 'correct horse battery', name: 'tests' },
  });
  const token = tok.json().token as string;
  return {
    app,
    token,
    req: (method, url, body, t = token) =>
      app.inject({
        method: method as 'GET',
        url: '/api/v1' + url,
        ...(body !== undefined ? { payload: body as object } : {}),
        headers: t ? { authorization: `Bearer ${t}` } : {},
      }),
  };
}
