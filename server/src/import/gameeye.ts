import { normalizeTitle } from '../barcode/similarity.js';
import { gameFormatForPlatform } from '../barcode/title-parser.js';
import type { MediaType } from '../domain/media.js';
import { csvRecords } from './csv.js';

/** Columns a GameEye collection export has; used to recognise one. */
export const GAMEEYE_COLUMNS = ['Platform', 'Category', 'Title', 'Ownership', 'PriceLoose', 'PriceCIB', 'PriceNew', 'YourPrice'];

export interface PlannedCopy {
  /** CSV line number (header is line 1). */
  line: number;
  completeness: 'sealed' | 'complete' | 'loose' | 'incomplete';
  missingItems: string[];
  purchasePriceCents: number | null;
  notes: string | null;
  tags: string[];
  /** When it was added in GameEye (ISO), kept as the copy's added date. */
  addedAt: string | null;
  /** GameEye's value for the copy as owned, in cents. */
  valueCents: number | null;
  conditionBasis: string | null;
}

export interface PlannedItem {
  /** Same platform, category and title: one edition, one copy per row. */
  key: string;
  type: MediaType;
  title: string;
  /** Title to search IGDB with (games only). */
  searchTitle: string | null;
  platform: string | null;
  format: string;
  editionName: string | null;
  region: string | null;
  publisher: string | null;
  creators: string[];
  genres: string[];
  details: Record<string, unknown>;
  /** The row's own title, platform and country, to find the item in GameEye's database. */
  source: { title: string; platform: string; country: string | null };
  copies: PlannedCopy[];
}

export interface SkippedRow {
  line: number;
  title: string;
  platform: string;
  reason: string;
}

export interface GameEyePlan {
  rows: number;
  items: PlannedItem[];
  skipped: SkippedRow[];
}

/** GameEye platform names -> the names Hardcopy uses (as in the title parser and IGDB). */
const PLATFORM_NAMES: Record<string, string> = {
  'sony playstation': 'PlayStation',
  'sony ps vita': 'PlayStation Vita',
  'sony psp': 'PSP',
  'microsoft xbox': 'Xbox',
  'microsoft xbox one': 'Xbox One',
  'nintendo wii': 'Wii',
  'nintendo wii u': 'Wii U',
  'nintendo gamecube': 'GameCube',
  'nintendo game boy': 'Game Boy',
  'nintendo game boy color': 'Game Boy Color',
  'nintendo game boy advance': 'Game Boy Advance',
  'nintendo nes': 'NES',
  'nintendo snes': 'Super Nintendo',
  'super nintendo': 'Super Nintendo',
  'nes/famicom': 'NES',
  'snes/super famicom': 'Super Nintendo',
  'sega genesis/mega drive': 'Sega Genesis',
  'oculus quest': 'Meta Quest',
  'sega genesis': 'Sega Genesis',
  'sega dreamcast': 'Dreamcast',
};

/**
 * Names added after the first imports went out. The row key that recognizes an earlier import
 * keeps the old name for these platforms, so re-importing a file does not add its rows again.
 */
const KEY_NAMES = new Set(['nes/famicom', 'snes/super famicom', 'sega genesis/mega drive']);

export function platformName(raw: string): string | null {
  const s = raw.trim();
  if (!s || isMissing(s)) return null;
  const known = PLATFORM_NAMES[s.toLowerCase()];
  if (known) return known;
  return s.replace(/^(sony|microsoft)\s+/i, '');
}

const isMissing = (s: string) => !s || s === '?' || /^missing field$/i.test(s);
const text = (s: string | undefined) => (s && !isMissing(s.trim()) ? s.trim() : null);
const list = (s: string | undefined) =>
  (text(s) ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** A GameEye price ("10.49", "-1.0", "?", "Digital") in cents, or null. */
export function cents(s: string | undefined): number | null {
  const v = text(s);
  if (!v || !/^-?\d+(\.\d+)?$/.test(v)) return null;
  const n = Math.round(Number(v) * 100);
  return n > 0 ? n : null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "Aug 26, 2024" -> "2024-08-26T12:00:00.000Z". */
export function gameEyeDate(s: string | undefined): string | null {
  const m = /^([A-Za-z]{3})[a-z]*\s+(\d{1,2}),\s*(\d{4})$/.exec((s ?? '').trim());
  if (!m) return null;
  const month = MONTHS.indexOf(m[1]!.toLowerCase());
  if (month < 0) return null;
  return new Date(Date.UTC(Number(m[3]), month, Number(m[2]), 12)).toISOString();
}

const REGIONS: Record<string, string> = {
  'united states of america': 'NTSC-U',
  'united states': 'NTSC-U',
  canada: 'NTSC-U',
  japan: 'NTSC-J',
  'united kingdom': 'PAL',
  europe: 'PAL',
  australia: 'PAL',
};

/** Ownership -> completeness, what is missing, and which GameEye price column it is valued by. */
function ownership(raw: string): Pick<PlannedCopy, 'completeness' | 'missingItems' | 'conditionBasis'> & { column: string; note: string | null } {
  switch (raw.trim().toLowerCase()) {
    case 'new':
    case 'sealed':
      return { completeness: 'sealed', missingItems: [], conditionBasis: 'sealed', column: 'PriceNew', note: null };
    case 'cib':
      return { completeness: 'complete', missingItems: [], conditionBasis: 'complete', column: 'PriceCIB', note: null };
    case 'boxed':
      return { completeness: 'incomplete', missingItems: ['manual'], conditionBasis: null, column: 'PriceCIB', note: null };
    case 'loose':
      return { completeness: 'loose', missingItems: [], conditionBasis: 'loose', column: 'PriceLoose', note: null };
    case 'loose+':
      return { completeness: 'loose', missingItems: [], conditionBasis: 'loose', column: 'PriceLoose', note: 'GameEye ownership: Loose+' };
    default:
      return { completeness: 'incomplete', missingItems: [], conditionBasis: null, column: 'YourPrice', note: `GameEye ownership: ${raw.trim()}` };
  }
}

/** Bracketed parts of a title: "Fallout 3 [Game of the Year Edition] [Greatest Hits]". */
export function brackets(title: string): { base: string; parts: string[] } {
  const parts = [...title.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]!.trim()).filter(Boolean);
  return { base: title.replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/\s+/g, ' ').trim(), parts };
}

const HANDHELD = /\b(ds|dsi|3ds|2ds|psp|vita|game\s*boy|switch\s*lite|game\s*gear|steam\s*deck)\b/i;
const STORAGE = /^\d+\s*(gb|tb|mb)$/i;
const COLOR =
  /\b(black|white|red|blue|green|gray|grey|silver|gold|pink|purple|orange|yellow|cobalt|pearl|flame|magma|metallic|camo|clear|crystal)\b/i;

export function hardwareParts(title: string, category: string, platform: string | null) {
  const { base, parts } = brackets(title);
  const details: Record<string, unknown> = {};
  if (platform) details.platform = platform;
  const rest: string[] = [];
  for (const p of parts) {
    if (STORAGE.test(p) && !details.storage) details.storage = p.replace(/\s+/g, '');
    else if (COLOR.test(p) && !details.color) details.color = p;
    else rest.push(p);
  }
  const storage = /\b(\d+\s*(?:gb|tb))\b/i.exec(base);
  if (storage && !details.storage) details.storage = storage[1]!.replace(/\s+/g, '');
  const cat = category.toLowerCase();
  const format = cat.startsWith('controller')
    ? 'controller'
    : cat.startsWith('system') || cat.startsWith('console')
      ? HANDHELD.test(`${base} ${platform ?? ''}`) && !/\bconsole\b/i.test(base)
        ? 'handheld'
        : 'console'
      : 'accessory';
  return { title: base, format, details, editionName: rest.join(', ') || null };
}

const TOY_VARIANT = /^(crystal|legendary|dark|light|series\s*\d+|variant|chase|special edition)$/i;
/** Skylanders adventure packs, sold as a location piece plus items. */
const ADVENTURE_PACKS =
  /^(pirate seas|dragon'?s peak|empire of ice|darklight crypt|sheep wreck island|tower of time|mirror of mystery|nightmare express|sunscraper spire|midnight museum|lost imaginite mines)$/i;

export function toyParts(title: string, line: string) {
  const { base, parts } = brackets(title);
  const details: Record<string, unknown> = { line };
  let format = 'figure';
  if (/\bportal\b|\bbase\b|\bpad\b/i.test(base)) format = 'other';
  else if (/\bplay\s*set\b|\bplayset\b/i.test(base) || ADVENTURE_PACKS.test(base)) format = 'playset';
  else if (/\bstarter\s*(pack|set|kit)\b/i.test(base)) format = 'starter_pack';
  else if (parts.some((p) => /^(power\s*)?disc$/i.test(p))) format = 'nfc_card';
  let name = base;
  const dash = /^(.+?)\s+-\s+(.+)$/.exec(base);
  if (dash) {
    name = dash[1]!.trim();
    for (const piece of dash[2]!.split(',').map((x) => x.trim()).filter(Boolean)) {
      if (/^\d+\.0$/.test(piece)) details.series = `${line} ${piece}`;
      else if (TOY_VARIANT.test(piece) || details.series) details.variant = details.variant ? `${details.variant}, ${piece}` : piece;
      else details.series = piece;
    }
  }
  if (format === 'figure') details.character = name;
  const editionName = parts.filter((p) => !/^(power\s*)?disc$/i.test(p)).join(', ') || null;
  return { title: name, format, details, editionName };
}

/** Game format for a platform; GameEye covers a few the title parser does not. */
export function gameFormat(platform: string | null): string {
  if (platform && /atari|colecovision|intellivision/i.test(platform)) return 'cartridge';
  if (platform && /quest|oculus/i.test(platform)) return 'other';
  return gameFormatForPlatform(platform) ?? 'other';
}

/** Reads a GameEye collection export into items to import. Digital items are skipped. */
export function planGameEye(csv: string): GameEyePlan {
  const { header, records } = csvRecords(csv);
  const missing = GAMEEYE_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length) throw new Error(`Not a GameEye export: missing column${missing.length > 1 ? 's' : ''} ${missing.join(', ')}`);

  const items = new Map<string, PlannedItem>();
  const skipped: SkippedRow[] = [];
  records.forEach((r, k) => {
    const line = k + 2;
    const rawTitle = text(r.Title);
    const rawPlatform = r.Platform ?? '';
    if (!rawTitle) {
      skipped.push({ line, title: '', platform: rawPlatform, reason: 'No title' });
      return;
    }
    if (r.UserRecordType && !/^owned$/i.test(r.UserRecordType)) {
      skipped.push({ line, title: rawTitle, platform: rawPlatform, reason: `Not owned (${r.UserRecordType})` });
      return;
    }
    if (/^digital$/i.test(r.Ownership ?? '') || /^digital$/i.test(r.ReleaseType ?? '')) {
      skipped.push({ line, title: rawTitle, platform: rawPlatform, reason: 'Digital' });
      return;
    }

    const category = (r.Category ?? '').trim();
    const cat = category.toLowerCase();
    const platform = platformName(rawPlatform);
    let item: Omit<PlannedItem, 'key' | 'copies' | 'region' | 'publisher' | 'creators' | 'genres' | 'source'>;
    if (cat === 'toys to life' || cat.startsWith('toy')) {
      const line_ = text(rawPlatform) ?? 'Toys-to-life';
      const t = toyParts(rawTitle, line_);
      item = { type: 'toys', title: t.title, searchTitle: null, platform: null, format: t.format, editionName: t.editionName, details: t.details };
    } else if (cat.startsWith('system') || cat.startsWith('console') || cat.startsWith('controller') || cat.startsWith('accessor')) {
      const h = hardwareParts(rawTitle, category, platform);
      item = { type: 'hardware', title: h.title, searchTitle: null, platform, format: h.format, editionName: h.editionName, details: h.details };
    } else {
      const { base, parts } = brackets(rawTitle);
      const demo = /^demo$/i.test(r.ReleaseType ?? '');
      const editionName = [...parts, ...(demo ? ['Demo'] : [])].join(', ') || null;
      item = {
        type: 'game',
        title: base,
        searchTitle: base,
        platform,
        format: gameFormat(platform),
        editionName,
        details: { platform: platform ?? 'Unknown' },
      };
    }

    const keyPlatform = KEY_NAMES.has(rawPlatform.trim().toLowerCase()) ? rawPlatform.trim() : (platform ?? rawPlatform);
    const key = [item.type, keyPlatform, normalizeTitle(rawTitle), (r.ReleaseType ?? '').toLowerCase()].join('|');
    let planned = items.get(key);
    if (!planned) {
      planned = {
        ...item,
        key,
        region: REGIONS[(r.Country ?? '').trim().toLowerCase()] ?? null,
        publisher: text(r.Publisher),
        creators: list(r.Developer),
        genres: list(r.Genre),
        source: { title: rawTitle, platform: rawPlatform.trim(), country: text(r.Country) },
        copies: [],
      };
      items.set(key, planned);
    }

    const own = ownership(r.Ownership ?? '');
    const notes = [text(r.Notes), own.note].filter(Boolean).join('\n') || null;
    planned.copies.push({
      line,
      completeness: own.completeness,
      missingItems: own.missingItems,
      purchasePriceCents: cents(r.PricePaid),
      notes,
      tags: list(r.Tags),
      addedAt: gameEyeDate(r.CreatedAt),
      valueCents: cents(r.YourPrice) ?? cents(r[own.column]),
      conditionBasis: own.conditionBasis,
    });
  });
  return { rows: records.length, items: [...items.values()], skipped };
}
