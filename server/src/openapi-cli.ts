/** Writes the OpenAPI document to docs/openapi.json (used by the web client and API clients). */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildApp } from './app.js';
import { openDb, runMigrations } from './db/index.js';

const db = openDb(':memory:');
runMigrations(db);
const app = await buildApp({
  db,
  sessionSecret: 'openapi-dump'.padEnd(48, 'x'),
  config: { host: '127.0.0.1', port: 0, dataDir: '/nonexistent', logLevel: 'silent', webDir: null, secureCookies: false },
});
await app.ready();
const out = path.resolve(import.meta.dirname, '../../docs/openapi.json');
writeFileSync(out, JSON.stringify(app.swagger(), null, 2) + '\n');
await app.close();
console.log(`Wrote ${out}`);
