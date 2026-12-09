import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { makeApp } from './helpers.js';

it('docs/openapi.json matches the API (run `npm run openapi` after changing routes)', async () => {
  const app = await makeApp();
  await app.ready();
  const committed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../docs/openapi.json'), 'utf8'));
  expect(JSON.parse(JSON.stringify(app.swagger()))).toEqual(committed);
  await app.close();
});
