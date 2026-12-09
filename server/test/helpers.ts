import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../src/app.js';
import type { ServerConfig } from '../src/config.js';
import { openDb, runMigrations } from '../src/db/index.js';

export const config: ServerConfig = {
  host: '127.0.0.1',
  port: 0,
  dataDir: '/nonexistent',
  logLevel: 'silent',
  webDir: null,
  secureCookies: false,
};

export async function makeApp(): Promise<FastifyInstance> {
  const db = openDb(':memory:');
  runMigrations(db);
  return buildApp({ db, config, sessionSecret: 'test-secret-'.padEnd(48, 'x') });
}

export interface Client {
  app: FastifyInstance;
  token: string;
  req(method: string, url: string, body?: unknown, token?: string | null): Promise<LightMyRequestResponse>;
}

/** App with an admin set up and an API token for requests. */
export async function makeClient(): Promise<Client> {
  const app = await makeApp();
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
