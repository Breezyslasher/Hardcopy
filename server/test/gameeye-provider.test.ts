import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetIgdbTokens } from '../src/providers/igdb.js';
import type { FetchLike } from '../src/providers/http.js';
import { extractZipEntry } from '../src/providers/unofficial/gameeye/unzip.js';
import { fakeEncyclopedia as fakeDb, gameEyeFetch as fakeFetchFor, zip } from './gameeye-fake.js';
import { type Client, makeClient } from './helpers.js';

/**
 * The GameEye provider reads a local copy of the database the GameEye app downloads.
 * Tests build a tiny fake one with the same tables (all data made up) and serve it
 * zipped, the way GameEye's CDN does.
 */

let dir: string;
let c: Client;
const calls: string[] = [];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'hardcopy-gameeye-'));
});
afterEach(async () => {
  await c?.app.close();
  rmSync(dir, { recursive: true, force: true });
});

const fakeEncyclopedia = (opts: { withoutUpcs?: boolean } = {}) => fakeDb(dir, opts);
const gameEyeFetch = (opts: Parameters<typeof fakeFetchFor>[2] = {}) => fakeFetchFor(dir, calls, opts);

async function start(fetch: FetchLike, settings: Record<string, unknown> = { gameeyeEnabled: true }) {
  calls.length = 0;
  c = await makeClient({ fetch, dataDir: dir });
  const res = await c.req('PATCH', '/settings', settings);
  expect(res.statusCode, res.body).toBe(200);
}

async function download(force = false) {
  const res = await c.req('POST', '/providers/gameeye/update', force ? { force } : {});
  expect(res.statusCode, res.body).toBe(202);
  // The update runs in the background; wait for it.
  const status = await c.app.gameeye.update();
  return status;
}

const resolve = async (code: string, type?: string) => {
  const res = await c.req('GET', `/barcode/${code}${type ? `?type=${type}` : ''}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};

describe('GameEye provider (unofficial)', () => {
  it('is off by default, advertises itself as unofficial and makes no requests', async () => {
    await start(gameEyeFetch(), {});
    const p = (await c.req('GET', '/lookup/providers')).json().find((x: { id: string }) => x.id === 'gameeye');
    expect(p).toMatchObject({ enabled: false, unofficial: true });
    expect(p.note).toMatch(/Unofficial/);
    expect((await c.req('GET', '/providers/gameeye')).json()).toMatchObject({ enabled: false, state: 'missing' });
    // Downloading needs the setting.
    expect((await c.req('POST', '/providers/gameeye/update', {})).statusCode).toBe(400);
    await resolve('000000000017', 'game');
    expect(calls.some((u) => u.includes('gameeye'))).toBe(false);
  });

  it('stays disabled until the database is downloaded', async () => {
    await start(gameEyeFetch());
    const p = (await c.req('GET', '/lookup/providers')).json().find((x: { id: string }) => x.id === 'gameeye');
    expect(p.enabled).toBe(false);
  });

  it('downloads the database once per version', async () => {
    await start(gameEyeFetch({ version: 201 }));
    const st = await download();
    expect(st).toMatchObject({ state: 'ready', version: 201, items: 8, barcodes: 8, error: null });
    expect(calls.filter((u) => u.endsWith('encyclopedia.db.zip'))).toEqual([
      'https://dt.gameye.app/updates/mobile/data/encyclopedia/v1/db201/encyclopedia.db.zip',
    ]);
    // The archive and the unpacked temporary file are cleaned up.
    expect(readFileSync(path.join(dir, 'gameeye', 'meta.json'), 'utf8')).toContain('"version":201');

    calls.length = 0;
    await download();
    expect(calls).toEqual(['https://dt.gameye.app/updates/mobile/data/manifest/v2/manifest.json']);
    const p = (await c.req('GET', '/lookup/providers')).json().find((x: { id: string }) => x.id === 'gameeye');
    expect(p.enabled).toBe(true);
  });

  it('rejects a download whose tables have changed, keeping the provider off', async () => {
    await start(gameEyeFetch({ db: fakeEncyclopedia({ withoutUpcs: true }) }));
    const st = await download();
    expect(st.state).toBe('error');
    expect(st.error).toMatch(/missing upcs/);
    const p = (await c.req('GET', '/lookup/providers')).json().find((x: { id: string }) => x.id === 'gameeye');
    expect(p.enabled).toBe(false);
  });

  it('fails soft when GameEye is unreachable', async () => {
    await start(gameEyeFetch({ manifestStatus: 503 }));
    const st = await download();
    expect(st).toMatchObject({ state: 'error' });
    expect(st.error).toMatch(/503/);
    const r = await resolve('000000000017', 'game');
    expect(r.matches.every((m: { source: string }) => m.source !== 'gameeye')).toBe(true);
  });

  it('game barcode: the exact release, locally, with one-tap save', async () => {
    await start(gameEyeFetch());
    await download();
    calls.length = 0;
    const r = await resolve('000000000017', 'game');
    expect(calls).toEqual([]); // no request at all
    expect(r.status).toBe('confident');
    const m = r.matches[0];
    expect(m).toMatchObject({ source: 'gameeye', confidence: 0.95 });
    expect(m.candidate).toMatchObject({
      source: 'gameeye',
      sourceId: '1',
      url: 'https://www.gameye.app/encyclopedia/1',
      work: {
        type: 'game',
        title: 'Quest of the Test',
        year: 2017,
        creators: ['Pretend Studio'],
        coverUrl: 'https://dt.gameye.app/data/streaming/images/items/v1/art_front/97/fake-front.webp',
        metadata: { genres: ['Action', 'Puzzle'], platforms: ['Nintendo Switch'] },
      },
      edition: {
        format: 'card',
        barcode: '000000000017',
        catalogNumber: 'HAC-P-TEST1-USA',
        region: 'NTSC-U',
        publisher: 'Fakeworks',
        releaseDate: '2017-03-03',
        editionName: 'Deluxe Edition',
        externalIds: { gameeye: '1', pricecharting: '101', thegamesdb: '201' },
        details: { platform: 'Nintendo Switch' },
      },
    });

    // Saving it stores the barcode match; the next scan is answered from the catalog.
    const saved = await c.req('POST', '/catalog/add', {
      work: m.candidate.work,
      edition: m.candidate.edition,
      barcode: '000000000017',
      source: 'gameeye',
      copy: { completeness: 'complete' },
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const again = await resolve('000000000017', 'game');
    expect(again.matches[0]).toMatchObject({ source: 'local', confidence: 1 });
  });

  it('takes the work from IGDB when it has the same title, keeping the GameEye release', async () => {
    resetIgdbTokens();
    const base = gameEyeFetch();
    await start(
      async (url, init) => {
        if (url.includes('id.twitch.tv')) {
          calls.push(url);
          return new Response(JSON.stringify({ access_token: 'fake-access-token', expires_in: 5000000, token_type: 'bearer' }));
        }
        if (url.includes('api.igdb.com/v4/games')) {
          calls.push(url);
          const game = {
            id: 900001,
            name: 'Quest of the Test',
            first_release_date: 1488499200,
            summary: 'A made-up adventure.',
            url: 'https://www.igdb.com/games/quest-of-the-test',
            cover: { id: 1, image_id: 'fakecover9' },
            platforms: [{ id: 130, name: 'Nintendo Switch' }],
            genres: [{ id: 31, name: 'Adventure' }],
            involved_companies: [{ id: 1, company: { id: 1, name: 'Pretend Studio' }, developer: true, publisher: false }],
          };
          return new Response(JSON.stringify([game]));
        }
        return base(url, init);
      },
      { gameeyeEnabled: true, igdbClientId: 'fake-id', igdbClientSecret: 'fake-secret' },
    );
    await download();
    const r = await resolve('000000000017', 'game');
    expect(r.matches[0]).toMatchObject({
      source: 'gameeye',
      confidence: 0.95,
      candidate: {
        work: { title: 'Quest of the Test', externalIds: { igdb: '900001', gameeye_title: 'quest of the test' }, metadata: { summary: 'A made-up adventure.' } },
        edition: { externalIds: { gameeye: '1' }, editionName: 'Deluxe Edition', details: { platform: 'Nintendo Switch' } },
      },
    });
  });

  it('answers an unknown-type scan before any remote source', async () => {
    await start(gameEyeFetch());
    await download();
    calls.length = 0;
    const r = await resolve('000000000017');
    expect(calls).toEqual([]);
    expect(r.matches[0]).toMatchObject({ source: 'gameeye', candidate: { work: { type: 'game' } } });
  });

  it('a barcode shared by two countries opens the home-region release', async () => {
    await start(gameEyeFetch());
    await download();
    const r = await resolve('000000000024', 'game');
    expect(r.status).toBe('confident');
    expect(r.matches.map((m: { confidence: number; candidate: { edition: { region: string } } }) => [m.candidate.edition.region, m.confidence])).toEqual([
      ['NTSC-U', 0.9],
      ['PAL', 0.7],
    ]);
  });

  it('keeps the pick list when no release is from the home region', async () => {
    await start(gameEyeFetch());
    await download();
    const r = await resolve('000000000079', 'game');
    expect(r.status).toBe('ambiguous');
    expect(r.matches.map((m: { candidate: { edition: { region: string } } }) => m.candidate.edition.region).sort()).toEqual(['NTSC-J', 'PAL']);
  });

  it('maps controllers, amiibo and guides; finds a 13-digit code by its 12-digit UPC', async () => {
    await start(gameEyeFetch());
    await download();
    const ctl = await resolve('000000000031', 'hardware');
    expect(ctl.matches[0].candidate).toMatchObject({
      work: { type: 'hardware', title: 'Example Wireless Controller' },
      edition: { format: 'controller', publisher: 'Sample Hardware Co', details: { platform: 'PlayStation 4', color: 'Black' } },
    });
    const toy = await resolve('000000000055', 'toys');
    expect(toy.matches[0].candidate).toMatchObject({
      work: { type: 'toys', title: 'Testy' },
      edition: { format: 'figure', details: { line: 'amiibo', series: 'Fake Series', character: 'Testy' } },
    });
    const guide = await resolve('000000000062', 'other');
    expect(guide.matches[0].candidate).toMatchObject({ work: { type: 'other' }, edition: { format: 'Strategy guide' } });
    // A type that does not fit the item: GameEye stays out.
    const wrong = await resolve('000000000055', 'game');
    expect(wrong.matches.every((m: { source: string }) => m.source !== 'gameeye')).toBe(true);
  });

  it('offers a barcode GameEye knows only by name as a starting point', async () => {
    await start(gameEyeFetch());
    await download();
    const r = await resolve('000000000086', 'game');
    expect(r.status).toBe('ambiguous');
    expect(r.matches[0]).toMatchObject({
      source: 'gameeye',
      confidence: 0.7,
      candidate: { work: { title: 'Unlinked Racer (Platinum)' }, edition: { region: 'NTSC-U', details: { platform: 'PlayStation 2' } } },
    });
  });

  it('searches by name and alternate title, and fetches by id', async () => {
    await start(gameEyeFetch());
    await download();
    const s = await c.req('GET', '/lookup/search?q=quest%20of%20the%20test&type=game&source=gameeye');
    expect(s.statusCode, s.body).toBe(200);
    const body = s.json();
    const results = (body.results ?? body.items ?? body) as { sourceId: string }[];
    expect(JSON.stringify(results)).toContain('"sourceId":"1"');
    const byId = await c.req('GET', '/lookup/gameeye/4');
    expect(byId.statusCode, byId.body).toBe(200);
    expect(byId.json()).toMatchObject({ work: { title: 'Example Wireless Controller' } });
  });

  it('deletes the local copy', async () => {
    await start(gameEyeFetch());
    await download();
    const res = await c.req('DELETE', '/providers/gameeye');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ state: 'missing', version: null });
  });
});

describe('zip extraction', () => {
  it('extracts a deflated entry', async () => {
    const data = Buffer.from('hello hardcopy '.repeat(1000));
    const zipPath = path.join(dir, 'a.zip');
    writeFileSync(zipPath, zip('encyclopedia.db', data));
    await extractZipEntry(zipPath, 'encyclopedia.db', path.join(dir, 'out'));
    expect(readFileSync(path.join(dir, 'out')).equals(data)).toBe(true);
    await expect(extractZipEntry(zipPath, 'other.db', path.join(dir, 'out2'))).rejects.toThrow(/not found/);
  });
});
