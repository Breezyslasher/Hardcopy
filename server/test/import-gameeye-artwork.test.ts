import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeEncyclopedia, gameEyeFetch } from './gameeye-fake.js';
import { type Client, makeClient } from './helpers.js';

/** GameEye collection imports matched in a (fake) downloaded GameEye database. */

let dir: string;
let c: Client;
const calls: string[] = [];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'hardcopy-gameeye-import-'));
  calls.length = 0;
});
afterEach(async () => {
  await c?.app.close();
  rmSync(dir, { recursive: true, force: true });
});

// Covers for the fake items that have none in the shared fixture.
const EXTRA = `INSERT INTO images_items VALUES
  (4, 'art_front/46/fake-pad.webp', 1, 1, 0, 'x'),
  (5, 'art_front/118/fake-toy.webp', 1, 1, 0, 'x'),
  (7, 'art_front/97/fake-twin-uk.webp', 1, 1, 0, 'x'),
  (8, 'art_front/97/fake-twin-jp.webp', 1, 1, 0, 'x');`;

const HEADER =
  'Platform,Category,UserRecordType,Title,Country,ReleaseType,Publisher,Developer,Genre,CreatedAt,Ownership,PriceLoose,PriceCIB,PriceNew,YourPrice,PricePaid,PriceSold,ItemCondition,BoxCondition,ManualCondition,OtherCondition,Notes,Tags,metacritic';
const row = (platform: string, category: string, title: string, country: string) =>
  `"${platform}","${category}","Owned","${title}","${country}","Official","Missing Field","Missing Field","Missing Field","Aug 26, 2024","CIB","1","2","3","2","0.0","0.0",?,?,?,?,"","","Missing Field",`;
const CSV = [
  HEADER,
  row('Nintendo Switch', 'Games', 'Quest of the Test [Deluxe Edition]', 'United States of America'),
  row('Sony PlayStation 4', 'Controllers', 'Example Wireless Controller [Black]', 'United States of America'),
  row('amiibo', 'Toys To Life', 'Testy - Fake Series', 'United States of America'),
  row('Nintendo Switch', 'Games', 'Twin Release', 'Japan'),
  row('Nintendo Switch', 'Games', 'Not In The Database', 'United States of America'),
].join('\n');

async function start(gameeyeOn: boolean) {
  c = await makeClient({ fetch: gameEyeFetch(dir, calls, { db: fakeEncyclopedia(dir, { extraSql: EXTRA }) }), dataDir: dir });
  if (gameeyeOn) await enableGameEye();
}

async function enableGameEye() {
  expect((await c.req('PATCH', '/settings', { gameeyeEnabled: true })).statusCode).toBe(200);
  expect((await c.req('POST', '/providers/gameeye/update', {})).statusCode).toBe(202);
  expect((await c.app.gameeye.update()).state).toBe('ready');
}

async function runImport() {
  const res = await c.req('POST', '/import/gameeye', { csv: CSV });
  expect(res.statusCode, res.body).toBe(202);
  const id = res.json().id as string;
  for (let i = 0; i < 200; i++) {
    const job = (await c.req('GET', `/import/jobs/${id}`)).json();
    if (job.status !== 'running') return job;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('import did not finish');
}

const editionsByTitle = async () => {
  const items = (await c.req('GET', '/copies?pageSize=50')).json().items as {
    work: { title: string; coverUrl: string | null };
    edition: { coverUrl: string | null; barcode: string | null; releaseDate: string | null; catalogNumber: string | null; externalIds: Record<string, string> };
  }[];
  return Object.fromEntries(items.map((x) => [x.work.title, x]));
};

describe('GameEye import with the GameEye database', () => {
  it('gives every matched row its cover, barcode and release date', async () => {
    await start(true);
    const preview = (await c.req('POST', '/import/gameeye/preview', { csv: CSV })).json();
    expect(preview).toMatchObject({ gameeye: true });
    const job = await runImport();
    expect(job.failed, JSON.stringify(job)).toEqual([]);
    expect(job).toMatchObject({ status: 'done', createdCopies: 5, matchedGameEye: 4, failed: [] });
    expect(job.unmatched).toEqual(['Not In The Database (Nintendo Switch)']);

    const by = await editionsByTitle();
    expect(by['Quest of the Test']!.edition).toMatchObject({
      coverUrl: 'https://dt.gameye.app/data/streaming/images/items/v1/art_front/97/fake-front.webp',
      barcode: '000000000017',
      catalogNumber: 'HAC-P-TEST1-USA',
      releaseDate: '2017-03-03',
      externalIds: { gameeye_id: '1', pricecharting: '101' },
    });
    expect(by['Quest of the Test']!.work.coverUrl).toContain('fake-front.webp');
    expect(by['Example Wireless Controller']!.edition.coverUrl).toContain('fake-pad.webp');
    expect(by['Testy']!.edition.coverUrl).toContain('fake-toy.webp');
    // The row's country picks the Japanese release of a title sold in two countries.
    expect(by['Twin Release']!.edition.coverUrl).toContain('fake-twin-jp.webp');
    expect(by['Not In The Database']!.edition.coverUrl).toBeNull();

    // The barcode now finds the imported copy without any lookup.
    const scan = (await c.req('GET', '/barcode/000000000017?type=game')).json();
    expect(scan.matches[0]).toMatchObject({ source: 'local' });
  });

  it('fills in covers and barcodes for items imported before, without adding copies', async () => {
    await start(false);
    const first = await runImport();
    expect(first).toMatchObject({ createdCopies: 5, matchedGameEye: 0 });
    expect((await editionsByTitle())['Quest of the Test']!.edition.coverUrl).toBeNull();

    await enableGameEye();
    const preview = (await c.req('POST', '/import/gameeye/preview', { csv: CSV })).json();
    expect(preview).toMatchObject({ gameeye: true, alreadyImported: 5, copies: 0 });
    const again = await runImport();
    expect(again).toMatchObject({ status: 'done', createdCopies: 0, alreadyImported: 5, updated: 4 });

    const by = await editionsByTitle();
    expect(Object.keys(by)).toHaveLength(5);
    expect(by['Quest of the Test']!.edition).toMatchObject({ barcode: '000000000017', externalIds: { gameeye_id: '1' } });
    expect(by['Quest of the Test']!.edition.coverUrl).toContain('fake-front.webp');
    expect(by['Quest of the Test']!.work.coverUrl).toContain('fake-front.webp');
    expect(by['Testy']!.edition.coverUrl).toContain('fake-toy.webp');

    // Running it a third time changes nothing more.
    expect(await runImport()).toMatchObject({ createdCopies: 0, updated: 0 });
  });
});
