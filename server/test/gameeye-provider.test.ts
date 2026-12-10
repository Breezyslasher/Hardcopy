import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetIgdbTokens } from '../src/providers/igdb.js';
import type { FetchLike } from '../src/providers/http.js';
import { extractZipEntry } from '../src/providers/unofficial/gameeye/unzip.js';
import { type Client, makeClient } from './helpers.js';

/**
 * The GameEye provider reads a local copy of the database the GameEye app downloads.
 * Tests build a tiny fake one with the same tables (all data made up) and serve it
 * zipped, the way GameEye's CDN does.
 */

let dir: string;
let c: Client;
let calls: string[];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'hardcopy-gameeye-'));
});
afterEach(async () => {
  await c?.app.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A minimal zip with one deflated entry (local header, data, central directory, end record). */
function zip(name: string, data: Buffer): Buffer {
  const comp = deflateRawSync(data);
  const n = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(comp.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(comp.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(n.length, 28);
  central.writeUInt32LE(0, 42);
  const cdOffset = local.length + n.length + comp.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + n.length, 12);
  end.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, n, comp, central, n, end]);
}

/** A fake encyclopedia.db with GameEye's table layout and made-up items. */
function fakeEncyclopedia(opts: { withoutUpcs?: boolean } = {}): Buffer {
  const file = path.join(dir, `fake-${Math.random()}.db`);
  const db = new Database(file);
  db.exec(`
    CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL, name_normalized TEXT NOT NULL, category_id INT NOT NULL,
      release_date BIGINT, platform_id INT NOT NULL, country_id INT, vgpc_id INT, tgdb_id INT, release_type_id SMALLINT NOT NULL,
      product_code_media TEXT, product_code_box TEXT);
    CREATE TABLE items_titles (item_id INT, name TEXT NOT NULL, search_string TEXT NOT NULL, type SMALLINT NOT NULL);
    CREATE TABLE platforms (id INTEGER PRIMARY KEY, name TEXT NOT NULL, short_name TEXT NOT NULL, abbr_name TEXT NOT NULL);
    CREATE TABLE countries (id INTEGER PRIMARY KEY, name TEXT NOT NULL, abbr TEXT NOT NULL, iso_code CHAR(2));
    CREATE TABLE release_types (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE companies (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE genres (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE item_publishers (item_id INT, publisher_id INT NOT NULL);
    CREATE TABLE item_developers (item_id INT, developer_id INT NOT NULL);
    CREATE TABLE item_genres (item_id INT, genre_id INT NOT NULL);
    CREATE TABLE images_items (item_id INT, filename TEXT NOT NULL, width INT NOT NULL, height INT NOT NULL, type INT NOT NULL, blur_hash TEXT NOT NULL);
    ${opts.withoutUpcs ? '' : 'CREATE TABLE upcs (item_id INTEGER, upc TEXT NOT NULL);'}
    CREATE TABLE upcs_unmatched (upc TEXT PRIMARY KEY, name TEXT NOT NULL, platform_id INTEGER NOT NULL, category_id INTEGER NOT NULL, country_id INTEGER NOT NULL);

    INSERT INTO platforms VALUES (97, 'Nintendo Switch', 'Switch', 'Switch'), (11, 'Sony PlayStation 2', 'PS2', 'PS2'),
      (46, 'Sony PlayStation 4', 'PS4', 'PS4'), (118, 'amiibo', 'amiibo', 'amiibo'), (123, 'Strategy Guide', 'Guide', 'Guide');
    INSERT INTO countries VALUES (1, 'United States of America', 'USA', 'US'), (3, 'Japan', 'JPN', 'JP'),
      (15, 'United Kingdom', 'UK', 'GB'), (18, 'United Arab Emirates', 'UAE', 'AE');
    INSERT INTO release_types VALUES (0, 'Official'), (1, 'Not For Resale');
    INSERT INTO companies VALUES (1, 'Fakeworks'), (2, 'Pretend Studio'), (3, 'Sample Hardware Co');
    INSERT INTO genres VALUES (1, 'Action'), (2, 'Puzzle');

    INSERT INTO items VALUES
      (1, 'Quest of the Test [Deluxe Edition]', 'quest of the test [deluxe edition]', 0, 1488499200, 97, 1, 101, 201, 0, 'LA-H-TEST1', 'HAC-P-TEST1-USA'),
      (2, 'Shared Code Adventure', 'shared code adventure', 0, 1300000000, 11, 1, NULL, NULL, 0, NULL, NULL),
      (3, 'Shared Code Adventure', 'shared code adventure', 0, 1300000000, 11, 18, NULL, NULL, 0, NULL, NULL),
      (4, 'Example Wireless Controller [Black]', 'example wireless controller [black]', 2, 1380000000, 46, 1, 104, NULL, 0, NULL, NULL),
      (5, 'Testy - Fake Series', 'testy - fake series', 3, 1500000000, 118, 1, NULL, NULL, 0, NULL, NULL),
      (6, 'Quest of the Test Official Guide', 'quest of the test official guide', 4, 1488499200, 123, 1, NULL, NULL, 0, NULL, NULL),
      (7, 'Twin Release', 'twin release', 0, 1200000000, 97, 15, NULL, NULL, 0, NULL, NULL),
      (8, 'Twin Release', 'twin release', 0, 1200000000, 97, 3, NULL, NULL, 0, NULL, NULL);
    INSERT INTO items_titles VALUES (1, 'Quest of the Test', 'questofthetest', 0), (1, 'Tesuto no Kuesuto', 'tesutonokuesuto', 1);
    INSERT INTO item_publishers VALUES (1, 1), (4, 3);
    INSERT INTO item_developers VALUES (1, 2);
    INSERT INTO item_genres VALUES (1, 1), (1, 2);
    INSERT INTO images_items VALUES (1, 'art_front/97/fake-front.webp', 640, 1040, 0, 'x'), (1, 'art_back/97/fake-back.webp', 640, 1040, 1, 'x');
    ${
      opts.withoutUpcs
        ? ''
        : `INSERT INTO upcs VALUES (1, '000000000017'), (2, '000000000024'), (3, '000000000024'), (4, '0000000000031'),
             (5, '000000000055'), (6, '000000000062'), (7, '000000000079'), (8, '000000000079');`
    }
    INSERT INTO upcs_unmatched VALUES ('000000000086', 'Unlinked Racer (Platinum)', 11, 0, 1);
  `);
  db.close();
  const buf = readFileSync(file);
  rmSync(file);
  return buf;
}

function gameEyeFetch(opts: { version?: number; db?: Buffer; manifestStatus?: number } = {}): FetchLike {
  const archive = zip('encyclopedia.db', opts.db ?? fakeEncyclopedia());
  return async (url) => {
    calls.push(url);
    if (url.endsWith('/manifest/v2/manifest.json')) {
      return new Response(JSON.stringify({ price_db_version: 1, encyclopedia_db_version: opts.version ?? 201, matchers_version: 1 }), {
        status: opts.manifestStatus ?? 200,
      });
    }
    if (url.includes('/encyclopedia/v1/db') && url.endsWith('/encyclopedia.db.zip')) {
      return new Response(archive, { headers: { 'content-length': String(archive.length) } });
    }
    return new Response('{"message":"not found"}', { status: 404 });
  };
}

async function start(fetch: FetchLike, settings: Record<string, unknown> = { gameeyeEnabled: true }) {
  calls = [];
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

    calls = [];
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
    calls = [];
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
    calls = [];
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
