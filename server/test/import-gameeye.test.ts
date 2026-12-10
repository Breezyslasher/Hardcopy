import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseCsv } from '../src/import/csv.js';
import { cents, gameEyeDate, planGameEye } from '../src/import/gameeye.js';
import { resetIgdbTokens } from '../src/providers/igdb.js';
import { fakeFetch, type Call } from './fake-fetch.js';
import { type Client, makeClient } from './helpers.js';

const CSV = readFileSync(path.join(import.meta.dirname, 'fixtures', 'gameeye-export.csv'), 'utf8');

let c: Client;
let calls: Call[];
afterEach(async () => {
  await c?.app.close();
  resetIgdbTokens();
});

const IGDB_RACER = [
  {
    id: 500002,
    name: 'Test Racer',
    first_release_date: 1262304000,
    cover: { id: 2, image_id: 'fakecover2' },
    platforms: [{ id: 9, name: 'PlayStation 3' }],
    involved_companies: [{ id: 1, company: { id: 1, name: 'Fake Dev Studio' }, developer: true, publisher: false }],
  },
];

async function start(igdbOn: boolean) {
  const fake = fakeFetch([
    { match: ['id.twitch.tv/oauth2/token'], fixture: 'twitch-token.json' },
    { match: ['api.igdb.com/v4/games', 'search "Test Racer"'], body: IGDB_RACER },
    { match: ['api.igdb.com/v4/games'], body: [] },
  ]);
  calls = fake.calls;
  c = await makeClient({ fetch: fake.fetch });
  if (igdbOn) await c.req('PATCH', '/settings', { igdbClientId: 'fake-client-id', igdbClientSecret: 'fake-client-secret' });
}

async function waitFor(id: string) {
  for (let i = 0; i < 200; i++) {
    const job = (await c.req('GET', `/import/jobs/${id}`)).json();
    if (job.status !== 'running') return job;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('import did not finish');
}

describe('csv', () => {
  it('reads quoted fields, doubled quotes, newlines and a space before a quote', () => {
    // A last row ending in a comma without a newline is kept.
    expect(parseCsv('a,b\n1,2,')).toEqual([['a', 'b'], ['1', '2', '']]);
    expect(parseCsv('a,"b, c", "d""e",f\r\n"g\nh",?,\n')).toEqual([
      ['a', 'b, c', 'd"e', 'f'],
      ['g\nh', '?', ''],
    ]);
  });
});

describe('gameeye plan', () => {
  it('maps rows to games, hardware and toys, and skips digital', () => {
    const p = planGameEye(CSV);
    expect(p.rows).toBe(10);
    expect(p.skipped).toEqual([expect.objectContaining({ title: 'Fake Digital Game', reason: 'Digital' })]);
    const racer = p.items.find((i) => i.title === 'Test Racer')!;
    expect(racer).toMatchObject({ type: 'game', platform: 'PlayStation 3', format: 'disc', editionName: 'Greatest Hits', region: 'NTSC-U' });
    expect(racer.copies.map((x) => [x.completeness, x.valueCents, x.purchasePriceCents])).toEqual([
      ['complete', 776, 500],
      ['loose', 442, null],
    ]);
    // "-1.0" means no value; a Boxed copy is valued at the CIB price and misses its manual.
    expect(p.items.find((i) => i.title === 'Unknown Fake Quest')!.copies[0]).toMatchObject({
      completeness: 'incomplete', missingItems: ['manual'], valueCents: 950,
    });
    expect(p.items.find((i) => i.title === 'PlayStation DualShock 4 Wireless Controller')).toMatchObject({
      type: 'hardware', format: 'controller', details: { platform: 'PlayStation 4', color: 'Magma Red' },
    });
    expect(p.items.find((i) => i.title === 'PlayStation Vita Wi-Fi System')).toMatchObject({ format: 'handheld' });
    expect(p.items.find((i) => i.title === 'PlayStation Vita Wi-Fi System')!.copies[0]).toMatchObject({
      completeness: 'loose', tags: ['BROKEN'], notes: 'Does not read games\nGameEye ownership: Loose+',
    });
    expect(p.items.find((i) => i.title === 'Xbox 360 Hard Drive')).toMatchObject({ format: 'accessory', details: { storage: '60GB' } });
    expect(p.items.find((i) => i.title === 'Fake Flame')).toMatchObject({
      type: 'toys', format: 'figure', details: { line: 'Skylanders', series: 'Swap Force', variant: 'Legendary', character: 'Fake Flame' },
    });
    expect(p.items.find((i) => i.title === 'Fake Hero')!.details).toMatchObject({ series: 'Disney Infinity 2.0' });
    expect(p.items.find((i) => i.title === 'Fake Gadget')).toMatchObject({ format: 'nfc_card', editionName: null });
  });

  it('reads prices and dates', () => {
    expect([cents('10.49'), cents('-1.0'), cents('?'), cents('Digital'), cents('0.0')]).toEqual([1049, null, null, null, null]);
    expect(gameEyeDate('Aug 26, 2024')).toBe('2024-08-26T12:00:00.000Z');
  });

  it('refuses a file that is not a GameEye export', () => {
    expect(() => planGameEye('Title,Artist\nA,B\n')).toThrow(/Not a GameEye export/);
    // Rows imported before NES / SNES / Genesis names were mapped keep their key, so a re-import
    // recognizes them (the platform shown is the mapped one).
    const header = CSV.split('\n')[0];
    const nes = planGameEye(`${header}\n"NES/Famicom","Games","Owned","Fake Plumber","United States of America","Official",?,?,?,"Aug 26, 2024","CIB","1","2","3","2","0.0","0.0",?,?,?,?,"","",?,\n`);
    expect(nes.items[0]).toMatchObject({ platform: 'NES', key: 'game|NES/Famicom|fake plumber|official' });
  });
});

describe('gameeye import', () => {
  it('previews without saving, then imports with IGDB matches, values and added dates', async () => {
    await start(true);
    const preview = await c.req('POST', '/import/gameeye/preview', { csv: CSV });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json()).toMatchObject({ rows: 10, copies: 9, igdb: true, alreadyImported: 0, byType: { game: 3, hardware: 3, toys: 3 } });
    expect((await c.req('GET', '/copies')).json().total).toBe(0);

    const res = await c.req('POST', '/import/gameeye', { csv: CSV });
    expect(res.statusCode, res.body).toBe(202);
    const job = await waitFor(res.json().id);
    expect(job).toMatchObject({ status: 'done', createdCopies: 9, matched: 1, failed: [] });
    expect(job.unmatched).toEqual(['Unknown Fake Quest (PlayStation Vita)']);
    // One IGDB search per distinct game title.
    expect(calls.filter((x) => x.url.includes('api.igdb.com')).length).toBe(2);

    const games = (await c.req('GET', '/copies?type=game&pageSize=50')).json().items;
    const racer = games.filter((x: { work: { title: string } }) => x.work.title === 'Test Racer');
    expect(racer).toHaveLength(2);
    expect(racer[0].work).toMatchObject({ year: 2010, externalIds: { igdb: '500002' } });
    expect(racer[0].work.coverUrl).toContain('fakecover2');
    expect(racer[0].edition).toMatchObject({ editionName: 'Greatest Hits', details: { platform: 'PlayStation 3' } });
    expect(racer[0].editionId).toBe(racer[1].editionId);
    const cib = racer.find((x: { completeness: string }) => x.completeness === 'complete');
    expect(cib).toMatchObject({ purchasePriceCents: 500, createdAt: '2024-08-26T12:00:00.000Z' });
    const values = (await c.req('GET', `/copies/${cib.id}/values`)).json();
    expect(values.current).toMatchObject({ source: 'gameeye', valueCents: 776, conditionBasis: 'complete' });

    // Importing the same file again adds nothing.
    const again = await waitFor((await c.req('POST', '/import/gameeye', { csv: CSV })).json().id);
    expect(again).toMatchObject({ createdCopies: 0, alreadyImported: 8 });
    expect((await c.req('POST', '/import/gameeye/preview', { csv: CSV })).json()).toMatchObject({ copies: 0, alreadyImported: 8 });
  });

  it('imports without IGDB when it is not set up', async () => {
    await start(false);
    const job = await waitFor((await c.req('POST', '/import/gameeye', { csv: CSV })).json().id);
    expect(job).toMatchObject({ status: 'done', createdCopies: 9, matched: 0 });
    expect(calls).toHaveLength(0);
    const w = (await c.req('GET', '/works?q=Test%20Racer')).json().items[0];
    expect(w).toMatchObject({ type: 'game', title: 'Test Racer', creators: ['Fake Dev Studio'] });
  });

  it('answers 400 for a file that is not a GameEye export', async () => {
    await start(false);
    expect((await c.req('POST', '/import/gameeye/preview', { csv: 'a,b\n1,2\n' })).statusCode).toBe(400);
  });
});
