import type { MediaType } from '../api/client';

export const MEDIA_TYPES: { id: MediaType; label: string }[] = [
  { id: 'movie', label: 'Movie' },
  { id: 'tv', label: 'TV' },
  { id: 'music', label: 'Music' },
  { id: 'book', label: 'Book' },
  { id: 'manga', label: 'Manga' },
  { id: 'comic', label: 'Comic' },
  { id: 'game', label: 'Game' },
  { id: 'hardware', label: 'Console / accessory' },
  { id: 'toys', label: 'Toys-to-life' },
  { id: 'cards', label: 'Cards' },
  { id: 'other', label: 'Other' },
];

const FORMAT_LABELS: Record<string, string> = {
  '4k_uhd': '4K UHD',
  bluray: 'Blu-ray',
  bluray_3d: '3D Blu-ray',
  dvd: 'DVD',
  hd_dvd: 'HD DVD',
  vhs: 'VHS',
  laserdisc: 'LaserDisc',
  umd: 'UMD',
  vinyl_lp: 'Vinyl LP',
  vinyl_ep: 'Vinyl EP',
  vinyl_7: 'Vinyl 7"',
  vinyl_10: 'Vinyl 10"',
  vinyl_12: 'Vinyl 12"',
  cd: 'CD',
  cassette: 'Cassette',
  minidisc: 'MiniDisc',
  hardcover: 'Hardcover',
  paperback: 'Paperback',
  mass_market: 'Mass market',
  tankobon: 'Tankōbon',
  omnibus: 'Omnibus',
  box_set: 'Box set',
  single_issue: 'Single issue',
  trade_paperback: 'Trade paperback',
  cartridge: 'Cartridge',
  disc: 'Disc',
  card: 'Game card',
  digital_code: 'Digital code',
  floppy: 'Floppy',
  console: 'Console',
  handheld: 'Handheld',
  controller: 'Controller',
  accessory: 'Accessory',
  figure: 'Figure',
  nfc_card: 'Card',
  starter_pack: 'Starter pack',
  playset: 'Playset / pack',
  single: 'Single card',
  graded: 'Graded card',
  sealed: 'Sealed product',
  lot: 'Lot',
  other: 'Other',
};

/** A field of an edition's type-specific details, edited as text. */
export interface DetailField {
  key: string;
  label: string;
  hint?: string;
  /** Comma-separated list stored as an array. */
  list?: boolean;
  /** Only shown when this returns true for the edition's format and current details. */
  when?: (format: string, d: Record<string, string>) => boolean;
}

const SPORTS = /baseball|basketball|football|hockey|soccer|golf|racing|wrestling|ufc|tennis|sport/i;

/** Type-specific edition fields for the newer types; the older types have their own inputs. */
export const DETAIL_FIELDS: Partial<Record<MediaType, DetailField[]>> = {
  hardware: [
    { key: 'platform', label: 'Platform', hint: 'e.g. Nintendo Switch, PlayStation 2' },
    { key: 'model', label: 'Model', hint: 'e.g. HAC-001(-01), SCPH-39001' },
    { key: 'color', label: 'Color' },
    { key: 'storage', label: 'Storage', hint: 'e.g. 1 TB' },
    { key: 'includes', label: 'Includes', hint: 'Comma-separated, e.g. 2 controllers, HDMI cable', list: true },
  ],
  toys: [
    { key: 'line', label: 'Line', hint: 'amiibo, Skylanders, Disney Infinity, Lego Dimensions…' },
    { key: 'series', label: 'Series', hint: 'e.g. Super Smash Bros., Skylanders Giants' },
    { key: 'character', label: 'Character' },
    { key: 'variant', label: 'Variant', hint: 'e.g. Gold, Light-up, Chase' },
    { key: 'platform', label: 'Works with', hint: 'Platform, for starter packs' },
  ],
  cards: [
    { key: 'game', label: 'Game', hint: 'Pokémon, Magic: The Gathering, Yu-Gi-Oh!, Baseball…' },
    { key: 'sealedType', label: 'Product', hint: 'Booster box, booster pack, elite trainer box, deck…', when: (f) => f === 'sealed' },
    { key: 'set', label: 'Set' },
    { key: 'number', label: 'Card number', when: (f) => f !== 'sealed' },
    { key: 'rarity', label: 'Rarity', when: (f) => f !== 'sealed' },
    { key: 'variant', label: 'Variant', hint: 'Holo, reverse holo, foil, 1st edition, parallel…', when: (f) => f !== 'sealed' },
    { key: 'player', label: 'Player', when: (_, d) => SPORTS.test(d.game ?? '') },
    { key: 'team', label: 'Team', when: (_, d) => SPORTS.test(d.game ?? '') },
    { key: 'manufacturer', label: 'Brand', hint: 'Topps, Panini, Upper Deck…', when: (_, d) => SPORTS.test(d.game ?? '') },
    { key: 'grader', label: 'Grader', hint: 'PSA, BGS, CGC, SGC', when: (f) => f === 'graded' },
    { key: 'grade', label: 'Grade', hint: 'e.g. 10, 9.5', when: (f) => f === 'graded' },
    { key: 'certNumber', label: 'Cert number', when: (f) => f === 'graded' },
    { key: 'language', label: 'Language' },
  ],
};

/** Details as form text: lists joined with commas. */
export function detailText(type: MediaType, details: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of DETAIL_FIELDS[type] ?? []) {
    const v = details[f.key];
    out[f.key] = Array.isArray(v) ? v.join(', ') : v === undefined || v === null ? '' : String(v);
  }
  return out;
}

/** Applies form text to details: empty fields and fields hidden for the format are removed. */
export function applyDetailText(type: MediaType, format: string, details: Record<string, unknown>, text: Record<string, string>) {
  const out = { ...details };
  for (const f of DETAIL_FIELDS[type] ?? []) {
    const v = (text[f.key] ?? '').trim();
    const shown = !f.when || f.when(format, text);
    if (!v || !shown) delete out[f.key];
    else out[f.key] = f.list ? v.split(',').map((x) => x.trim()).filter(Boolean) : v;
  }
  return out;
}

export const formatLabel = (f: string | null | undefined) => (f ? (FORMAT_LABELS[f] ?? f) : '');

export const CONDITIONS = [
  ['mint', 'Mint'],
  ['near_mint', 'Near mint'],
  ['very_good_plus', 'Very good +'],
  ['very_good', 'Very good'],
  ['good_plus', 'Good +'],
  ['good', 'Good'],
  ['fair', 'Fair'],
  ['poor', 'Poor'],
] as const;
export type Condition = (typeof CONDITIONS)[number][0];
export const conditionLabel = (c: string | null | undefined) => CONDITIONS.find(([id]) => id === c)?.[1] ?? '';

export const COMPLETENESS = [
  ['sealed', 'Sealed'],
  ['complete', 'Complete'],
  ['loose', 'Loose'],
  ['incomplete', 'Incomplete'],
] as const;
export type Completeness = (typeof COMPLETENESS)[number][0];
export const completenessLabel = (c: string | null | undefined) => COMPLETENESS.find(([id]) => id === c)?.[1] ?? '';

export const typeLabel = (t: string) => MEDIA_TYPES.find((m) => m.id === t)?.label ?? t;

export const SOURCE_LABELS: Record<string, string> = {
  local: 'Your catalog',
  tmdb: 'TMDB',
  discogs: 'Discogs',
  musicbrainz: 'MusicBrainz',
  openlibrary: 'Open Library',
  metron: 'Metron',
  googlebooks: 'Google Books',
  igdb: 'IGDB',
  upcitemdb: 'UPC lookup',
  bluray_com: 'Blu-ray.com',
  manual: 'Manual',
  ebay: 'eBay',
  amiibo: 'AmiiboAPI',
  scryfall: 'Scryfall',
  pokemontcg: 'Pokémon TCG',
  ygoprodeck: 'YGOPRODeck',
  gameeye: 'GameEye import',
};
export const sourceLabel = (s: string) => SOURCE_LABELS[s] ?? s;

export function money(cents: number | null | undefined, currency: string | null | undefined) {
  if (cents === null || cents === undefined) return '';
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'USD' }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency ?? ''}`;
  }
}
