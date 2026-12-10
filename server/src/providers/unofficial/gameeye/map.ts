import type Database from 'better-sqlite3';
import { normalizeTitle } from '../../../barcode/similarity.js';
import type { MediaType } from '../../../domain/media.js';
import { brackets, gameFormat, hardwareParts, platformName, toyParts } from '../../../import/gameeye.js';
import { type Candidate, compact, ids } from '../../types.js';

export const IMAGE_BASE = 'https://dt.gameye.app/data/streaming/images/items/v1/';
export const itemUrl = (id: number) => `https://www.gameye.app/encyclopedia/${id}`;

/** items.category_id, as observed (see README.md). */
export const CATEGORY = { game: 0, system: 1, controller: 2, toysToLife: 3, printMedia: 4, accessory: 5 } as const;

export interface ItemRow {
  id: number;
  name: string;
  category_id: number;
  release_date: number | null;
  platform: string;
  country: string | null;
  iso: string | null;
  vgpc_id: number | null;
  tgdb_id: number | null;
  release_type_id: number;
  release_type: string | null;
  product_code_box: string | null;
  product_code_media: string | null;
  upc?: string | null;
}

const SELECT = `
  SELECT i.id, i.name, i.category_id, i.release_date, p.name AS platform, c.name AS country, c.iso_code AS iso,
         i.vgpc_id, i.tgdb_id, i.release_type_id, rt.name AS release_type, i.product_code_box, i.product_code_media
  FROM items i
  JOIN platforms p ON p.id = i.platform_id
  LEFT JOIN countries c ON c.id = i.country_id
  LEFT JOIN release_types rt ON rt.id = i.release_type_id`;

/** Categories that fit a Hardcopy media type; no type means all. */
export function categoriesFor(type: MediaType | undefined): number[] | null {
  switch (type) {
    case undefined:
      return null;
    case 'game':
      return [CATEGORY.game];
    case 'hardware':
      return [CATEGORY.system, CATEGORY.controller, CATEGORY.accessory];
    case 'toys':
      return [CATEGORY.toysToLife];
    case 'book':
    case 'other':
      return [CATEGORY.printMedia];
    default:
      return [];
  }
}

const inCats = (cats: number[] | null) => (cats ? ` AND i.category_id IN (${cats.map(Number).join(',')})` : '');

/** Items carrying any of the barcode's spellings (12-digit UPC-A, 13-digit EAN). */
export function itemsByBarcode(db: Database.Database, codes: string[], cats: number[] | null): ItemRow[] {
  if (!codes.length) return [];
  const marks = codes.map(() => '?').join(',');
  return db
    .prepare(`${SELECT} JOIN upcs u ON u.item_id = i.id WHERE u.upc IN (${marks})${inCats(cats)} GROUP BY i.id ORDER BY i.id LIMIT 50`)
    .all(...codes)
    .map((r) => ({ ...(r as ItemRow), upc: codes[0] }));
}

export interface UnmatchedRow {
  upc: string;
  name: string;
  platform: string;
  category_id: number;
  country: string | null;
  iso: string | null;
}

/** Barcodes GameEye knows a name for but has not tied to an item yet. */
export function unmatchedByBarcode(db: Database.Database, codes: string[]): UnmatchedRow | null {
  if (!codes.length) return null;
  const marks = codes.map(() => '?').join(',');
  const row = db
    .prepare(
      `SELECT u.upc, u.name, p.name AS platform, u.category_id, c.name AS country, c.iso_code AS iso
       FROM upcs_unmatched u JOIN platforms p ON p.id = u.platform_id LEFT JOIN countries c ON c.id = u.country_id
       WHERE u.upc IN (${marks}) LIMIT 1`,
    )
    .get(...codes);
  return (row as UnmatchedRow | undefined) ?? null;
}

export function itemById(db: Database.Database, id: number): ItemRow | null {
  return ((db.prepare(`${SELECT} WHERE i.id = ?`).get(id) as ItemRow | undefined) ?? null);
}

/** GameEye's search key: lower case, letters and digits only. */
export const searchKey = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/** Title search over names and alternate titles, best matches first. */
export function searchItems(
  db: Database.Database,
  query: string,
  opts: { cats: number[] | null; platform?: string; limit: number; homeIso?: string },
): ItemRow[] {
  const key = searchKey(query);
  if (key.length < 2) return [];
  const like = `%${key.replace(/[%_]/g, '')}%`;
  const rows = db
    .prepare(
      `${SELECT}
       WHERE i.id IN (SELECT item_id FROM items_titles WHERE search_string LIKE ?)${inCats(opts.cats)}
       LIMIT 400`,
    )
    .all(like) as ItemRow[];
  const plat = opts.platform ? normalizeTitle(opts.platform) : null;
  const scored = rows.map((r) => {
    const k = searchKey(brackets(r.name).base);
    // Names first, then alternate titles (a Japanese release found by its English title).
    let score = k === key ? 3 : k.startsWith(key) ? 2 : k.includes(key) ? 1.5 : 1;
    if (opts.homeIso && r.iso === opts.homeIso) score += 0.3;
    if (r.release_type_id === 0) score += 0.5;
    if (!/\[/.test(r.name)) score += 0.25;
    if (plat && normalizeTitle(platformName(r.platform) ?? r.platform).includes(plat)) score += 1;
    return { r, score };
  });
  return scored
    .sort((a, b) => b.score - a.score || a.r.name.length - b.r.name.length)
    .slice(0, opts.limit)
    .map((x) => x.r);
}

export interface Extras {
  cover: string | null;
  publishers: string[];
  developers: string[];
  genres: string[];
}
const NO_EXTRAS: Extras = { cover: null, publishers: [], developers: [], genres: [] };

function extras(db: Database.Database, id: number): Extras {
  const names = (sql: string) => (db.prepare(sql).all(id) as { name: string }[]).map((r) => r.name);
  const front = db
    .prepare('SELECT filename FROM images_items WHERE item_id = ? AND type = 0 ORDER BY rowid LIMIT 1')
    .get(id) as { filename: string } | undefined;
  return {
    cover: front ? IMAGE_BASE + front.filename : null,
    publishers: names('SELECT co.name FROM item_publishers x JOIN companies co ON co.id = x.publisher_id WHERE x.item_id = ?'),
    developers: names('SELECT co.name FROM item_developers x JOIN companies co ON co.id = x.developer_id WHERE x.item_id = ?'),
    genres: names('SELECT g.name FROM item_genres x JOIN genres g ON g.id = x.genre_id WHERE x.item_id = ?'),
  };
}

/** GameEye country (ISO code) -> the region Hardcopy uses for games, else the country's name. */
export function regionOf(iso: string | null, country: string | null): string | null {
  if (!iso || iso === 'WW') return null;
  if (['US', 'CA', 'MX', 'BR'].includes(iso)) return 'NTSC-U';
  if (iso === 'JP') return 'NTSC-J';
  const PAL = ['GB', 'IE', 'ES', 'PT', 'FR', 'DE', 'IT', 'NL', 'BE', 'BX', 'AT', 'CH', 'SE', 'NO', 'DK', 'FI', 'ND', 'PL', 'GR', 'AU', 'NZ', 'ZA', 'AE', 'SA', 'EG', 'IN', 'RU'];
  if (PAL.includes(iso)) return 'PAL';
  return country;
}

const isoDay = (epochSeconds: number | null) =>
  epochSeconds && epochSeconds > 0 ? new Date(epochSeconds * 1000).toISOString().slice(0, 10) : null;

/** Toy lines by GameEye platform name. */
const TOY_LINES: Record<string, string> = { 'amiibo cards': 'amiibo' };

function printFormat(platform: string, name: string) {
  if (/^strategy guide$/i.test(platform) || /\bguide\b|\bcompanion\b/i.test(name)) return 'Strategy guide';
  if (/^art books?$/i.test(platform)) return 'Art book';
  return 'Magazine';
}

/** One GameEye item (a specific release of a game, system, accessory or toy) as a candidate. */
export function itemCandidate(db: Database.Database, row: ItemRow): Candidate {
  return toCandidate(row, extras(db, row.id));
}

export function toCandidate(row: ItemRow, x: Extras): Candidate {
  const platform = platformName(row.platform);
  const { base, parts } = brackets(row.name);
  const releaseType = row.release_type_id !== 0 && row.release_type ? row.release_type : null;
  let type: MediaType;
  let title = base;
  let format: string;
  let editionName: string | null;
  let details: Record<string, unknown>;

  switch (row.category_id) {
    case CATEGORY.system:
    case CATEGORY.controller:
    case CATEGORY.accessory: {
      const label = row.category_id === CATEGORY.system ? 'system' : row.category_id === CATEGORY.controller ? 'controller' : 'accessory';
      const h = hardwareParts(row.name, label, platform);
      type = 'hardware';
      title = h.title;
      format = h.format;
      editionName = h.editionName;
      details = h.details;
      break;
    }
    case CATEGORY.toysToLife: {
      const line = TOY_LINES[row.platform.toLowerCase()] ?? row.platform;
      const t = toyParts(row.name, line);
      type = 'toys';
      title = t.title;
      format = row.platform.toLowerCase() === 'amiibo cards' ? 'nfc_card' : t.format;
      editionName = t.editionName;
      details = t.details;
      break;
    }
    case CATEGORY.printMedia:
      type = 'other';
      format = printFormat(row.platform, row.name);
      editionName = parts.join(', ') || null;
      // A guide filed under its game's platform keeps it; magazines and the "Strategy Guide"
      // and "Art Books" pseudo-platforms do not.
      details = format === 'Strategy guide' && platform && !/^(strategy guide|art books?)$/i.test(row.platform) ? { platform } : {};
      break;
    default:
      type = 'game';
      format = gameFormat(platform);
      editionName = parts.join(', ') || null;
      details = { platform: platform ?? row.platform };
  }
  if (releaseType) editionName = editionName ? `${editionName}, ${releaseType}` : releaseType;

  const releaseDate = isoDay(row.release_date);
  return {
    source: 'gameeye',
    sourceId: String(row.id),
    url: itemUrl(row.id),
    work: {
      type,
      title,
      year: releaseDate ? Number(releaseDate.slice(0, 4)) : null,
      creators: type === 'game' ? x.developers : [],
      coverUrl: x.cover,
      // Every release of a title (each region, platform and edition is its own GameEye item)
      // shares one work.
      externalIds: { gameeye_title: normalizeTitle(title) },
      metadata: compact({
        genres: x.genres.length ? x.genres : undefined,
        platforms: platform ? [platform] : undefined,
        url: itemUrl(row.id),
      }),
    },
    edition: compact({
      format,
      barcode: row.upc ?? null,
      catalogNumber: row.product_code_box ?? row.product_code_media,
      region: regionOf(row.iso, row.country),
      publisher: x.publishers[0] ?? null,
      releaseDate,
      editionName,
      coverUrl: x.cover,
      externalIds: ids({
        gameeye: String(row.id),
        pricecharting: row.vgpc_id ? String(row.vgpc_id) : null,
        thegamesdb: row.tgdb_id ? String(row.tgdb_id) : null,
      }),
      details,
    }),
  };
}

/** A barcode GameEye has a name and platform for, without an item. */
export function unmatchedToCandidate(row: UnmatchedRow): Candidate {
  const item: ItemRow = {
    id: 0,
    name: row.name,
    category_id: row.category_id,
    release_date: null,
    platform: row.platform,
    country: row.country,
    iso: row.iso,
    vgpc_id: null,
    tgdb_id: null,
    release_type_id: 0,
    release_type: null,
    product_code_box: null,
    product_code_media: null,
    upc: row.upc,
  };
  const c = toCandidate(item, NO_EXTRAS);
  return {
    ...c,
    sourceId: `upc:${row.upc}`,
    url: null,
    work: { ...c.work, metadata: { ...(c.work.metadata ?? {}), url: undefined } },
    edition: c.edition && { ...c.edition, externalIds: {} },
  };
}

/**
 * The item a GameEye collection export row names. Exports use the database's own title and
 * platform name, so an exact match is tried first, then the title without its bracketed
 * edition. Several regional releases can share both: the row's country picks one.
 */
export function findExportItem(db: Database.Database, title: string, platform: string, country: string | null): ItemRow | null {
  const exact = db.prepare(`${SELECT} WHERE p.name = ? COLLATE NOCASE AND i.name = ? COLLATE NOCASE LIMIT 20`).all(platform, title) as ItemRow[];
  let rows = exact;
  if (!rows.length) {
    const key = searchKey(brackets(title).base);
    if (key.length < 2) return null;
    rows = db
      .prepare(`${SELECT} WHERE p.name = ? COLLATE NOCASE AND i.id IN (SELECT item_id FROM items_titles WHERE search_string = ?) LIMIT 20`)
      .all(platform, key) as ItemRow[];
    // Without the exact name, only take a release whose bracketed edition also fits.
    const parts = brackets(title).parts.map((p) => p.toLowerCase());
    rows = rows.filter((r) => {
      const theirs = brackets(r.name).parts.map((p) => p.toLowerCase());
      return theirs.length === parts.length && theirs.every((p) => parts.includes(p));
    });
  }
  if (!rows.length) return null;
  const c = (country ?? '').trim().toLowerCase();
  const rank = (r: ItemRow) => (c && r.country?.toLowerCase() === c ? 2 : 0) + (r.release_type_id === 0 ? 1 : 0);
  return [...rows].sort((a, b) => rank(b) - rank(a) || a.id - b.id)[0]!;
}

/** The item's barcode: a 12-digit UPC-A when it has one. */
export function firstBarcode(db: Database.Database, itemId: number): string | null {
  const row = db.prepare('SELECT upc FROM upcs WHERE item_id = ? ORDER BY length(upc), upc LIMIT 1').get(itemId) as { upc: string } | undefined;
  return row?.upc ?? null;
}
