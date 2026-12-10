import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import Database from 'better-sqlite3';
import type { FetchLike } from '../src/providers/http.js';

/**
 * A fake GameEye database for tests: the same table layout as GameEye's
 * encyclopedia.db, with made-up items only, served zipped like GameEye's CDN.
 */

/** A minimal zip with one deflated entry (local header, data, central directory, end record). */
export function zip(name: string, data: Buffer): Buffer {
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
export function fakeEncyclopedia(dir: string, opts: { withoutUpcs?: boolean; extraSql?: string } = {}): Buffer {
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
    ${opts.extraSql ?? ''}
  `);
  db.close();
  const buf = readFileSync(file);
  rmSync(file);
  return buf;
}

export function gameEyeFetch(
  dir: string,
  calls: string[],
  opts: { version?: number; db?: Buffer; manifestStatus?: number } = {},
): FetchLike {
  const archive = zip('encyclopedia.db', opts.db ?? fakeEncyclopedia(dir));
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

