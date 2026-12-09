import type { MediaType } from '../api/client';

export const MEDIA_TYPES: { id: MediaType; label: string }[] = [
  { id: 'movie', label: 'Movie' },
  { id: 'tv', label: 'TV' },
  { id: 'music', label: 'Music' },
  { id: 'book', label: 'Book' },
  { id: 'manga', label: 'Manga' },
  { id: 'comic', label: 'Comic' },
  { id: 'game', label: 'Game' },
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
  other: 'Other',
};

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
