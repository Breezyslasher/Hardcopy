import type { Candidate, CandidateEdition, MetadataProvider, ProviderContext } from './types.js';
import { compact, isoDate, yearOf } from './types.js';

const API = 'https://api.discogs.com';

interface SearchResult {
  id: number;
  type: string;
  title: string; // "Artist - Title"
  year?: string;
  country?: string;
  format?: string[];
  label?: string[];
  catno?: string;
  barcode?: string[];
  cover_image?: string;
  master_id?: number;
}

interface Release {
  id: number;
  title: string;
  artists?: { name: string }[];
  year?: number;
  released?: string;
  country?: string;
  labels?: { name: string; catno?: string }[];
  formats?: { name: string; qty?: string; descriptions?: string[]; text?: string }[];
  identifiers?: { type: string; value: string }[];
  tracklist?: { position: string; title: string; duration?: string; type_?: string }[];
  images?: { type: string; uri: string }[];
  genres?: string[];
  styles?: string[];
  master_id?: number;
  uri?: string;
}

const headers = (ctx: ProviderContext) => ({ Authorization: `Discogs token=${ctx.settings.discogsToken}` });

/** "Artist (2) - Title" -> ["Artist", "Title"]; strips Discogs disambiguation numbers. */
function splitTitle(t: string): [string | null, string] {
  const i = t.indexOf(' - ');
  if (i < 0) return [null, t];
  return [cleanArtist(t.slice(0, i)), t.slice(i + 3)];
}
const cleanArtist = (a: string) => a.replace(/\s*\(\d+\)$/, '').replace(/\*$/, '').trim();

/** Maps Discogs format names/descriptions onto Hardcopy music formats. */
export function discogsFormat(names: string[], descriptions: string[]): string | null {
  const all = [...names, ...descriptions].map((s) => s.toLowerCase());
  if (all.includes('cd')) return 'cd';
  if (all.includes('cassette')) return 'cassette';
  if (all.includes('minidisc')) return 'minidisc';
  if (all.includes('vinyl')) {
    if (all.includes('7"')) return 'vinyl_7';
    if (all.includes('10"')) return 'vinyl_10';
    if (all.includes('ep')) return 'vinyl_ep';
    if (all.includes('lp')) return 'vinyl_lp';
    if (all.includes('12"')) return 'vinyl_12';
    return 'vinyl_lp';
  }
  // Concert films and music videos. A CD with a bonus DVD is a CD (matched above).
  if (all.includes('blu-ray')) return 'bluray';
  if (all.includes('dvd') || all.includes('dvd-video')) return 'dvd';
  return null;
}

/** Discogs country names that count as "home" for a region code from the language setting. */
const HOME_COUNTRIES: Record<string, string[]> = {
  US: ['US', 'USA & Canada', 'North America (inc Mexico)'],
  CA: ['Canada', 'USA & Canada', 'North America (inc Mexico)'],
  GB: ['UK', 'UK & Ireland', 'UK & Europe', 'UK, Europe & US'],
  IE: ['Ireland', 'UK & Ireland', 'UK & Europe'],
  AU: ['Australia', 'Australia & New Zealand', 'Australasia'],
  NZ: ['New Zealand', 'Australia & New Zealand', 'Australasia'],
  DE: ['Germany', 'Europe', 'Germany, Austria, & Switzerland'],
  FR: ['France', 'Europe'],
  IT: ['Italy', 'Europe'],
  ES: ['Spain', 'Europe'],
  NL: ['Netherlands', 'Europe', 'Benelux'],
  JP: ['Japan'],
};

/** Region code from the language setting ("en-US" -> "US"), else the eBay marketplace ("EBAY_GB" -> "GB"). */
export function homeRegion(settings: { language?: string | null; ebayMarketplace?: string | null }): string {
  const fromLang = /[-_]([A-Za-z]{2})$/.exec(settings.language ?? '')?.[1];
  const fromEbay = /^EBAY_([A-Z]{2})$/.exec(settings.ebayMarketplace ?? '')?.[1];
  return (fromLang ?? fromEbay ?? 'US').toUpperCase();
}

/** Whether a Discogs country counts as the user's own region. */
export function isHomeCountry(country: string | undefined | null, region: string): boolean {
  return !!country && (HOME_COUNTRIES[region] ?? [region]).includes(country);
}

/** Next-best region for each home region: a US buyer is more likely to own a Canadian pressing than a Malaysian one. */
const NEIGHBOR_REGION: Record<string, string> = { US: 'CA', CA: 'US', GB: 'IE', IE: 'GB', AU: 'NZ', NZ: 'AU' };

/**
 * Orders pressings that share a barcode: releases from the user's region
 * first, then a neighboring region, unofficial releases (bootlegs) last;
 * otherwise Discogs' order.
 */
export function rankPressings<T extends { country?: string; format?: string[] }>(results: T[], region: string): T[] {
  const neighbor = NEIGHBOR_REGION[region];
  const score = (r: T) =>
    (isHomeCountry(r.country, region) ? 2 : neighbor && isHomeCountry(r.country, neighbor) ? 1 : 0) -
    ((r.format ?? []).some((f) => /unofficial/i.test(f)) ? 3 : 0);
  return results
    .map((r, i) => ({ r, i, s: score(r) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.r);
}

function fromSearch(r: SearchResult): Candidate {
  const [artist, title] = splitTitle(r.title);
  const formats = r.format ?? [];
  const edition: CandidateEdition = compact({
    format: discogsFormat(formats, formats),
    catalogNumber: r.catno && r.catno !== 'none' ? r.catno : null,
    publisher: r.label?.[0] ?? null,
    releaseDate: r.year ?? null,
    coverUrl: r.cover_image ?? null,
    barcode: r.barcode?.[0]?.replace(/\D/g, '') || null,
    externalIds: { discogs_release: String(r.id) },
    details: compact({ country: r.country }),
    editionName: formats.filter((f) => !/^(vinyl|cd|cassette|lp|album)$/i.test(f)).join(', ') || null,
  });
  return {
    source: 'discogs',
    sourceId: String(r.id),
    url: `https://www.discogs.com/release/${r.id}`,
    work: {
      type: 'music',
      title,
      year: yearOf(r.year),
      creators: artist ? [artist] : [],
      coverUrl: r.cover_image ?? null,
      externalIds: r.master_id ? { discogs_master: String(r.master_id) } : {},
    },
    edition,
  };
}

function fromRelease(r: Release): Candidate {
  const fmt = r.formats ?? [];
  const names = fmt.map((f) => f.name);
  const descriptions = fmt.flatMap((f) => [...(f.descriptions ?? []), ...(f.text ? [f.text] : [])]);
  const barcode = r.identifiers?.find((i) => i.type === 'Barcode')?.value.replace(/\D/g, '') || null;
  const cover = r.images?.find((i) => i.type === 'primary')?.uri ?? r.images?.[0]?.uri ?? null;
  const discCount = fmt.reduce((n, f) => n + (Number(f.qty) || 0), 0) || null;
  const color = fmt.map((f) => f.text).find((t) => t && /vinyl|colou?r|splatter|marble/i.test(t));
  return {
    source: 'discogs',
    sourceId: String(r.id),
    url: r.uri ?? `https://www.discogs.com/release/${r.id}`,
    work: {
      type: 'music',
      title: r.title,
      year: r.year || yearOf(r.released),
      creators: (r.artists ?? []).map((a) => cleanArtist(a.name)),
      coverUrl: cover,
      externalIds: r.master_id ? { discogs_master: String(r.master_id) } : {},
      metadata: { genres: r.genres, styles: r.styles },
    },
    edition: compact({
      format: discogsFormat(names, descriptions),
      barcode,
      catalogNumber: r.labels?.[0]?.catno && r.labels[0].catno !== 'none' ? r.labels[0].catno : null,
      publisher: r.labels?.[0]?.name ?? null,
      releaseDate: isoDate(r.released) ?? (r.year ? String(r.year) : null),
      discCount,
      coverUrl: cover,
      editionName: descriptions.filter((d) => !/^(lp|album|ep|7"|10"|12"|single)$/i.test(d)).join(', ') || null,
      externalIds: { discogs_release: String(r.id) },
      details: compact({
        country: r.country,
        color,
        tracks: r.tracklist
          ?.filter((t) => !t.type_ || t.type_ === 'track')
          .map((t) => compact({ position: t.position, title: t.title, duration: t.duration || undefined })),
      }),
    }),
  };
}

export const discogs: MetadataProvider = {
  id: 'discogs',
  name: 'Discogs',
  mediaTypes: ['music'],
  isEnabled: (s) => !!s.discogsToken,

  async search(ctx, query, opts) {
    const params = new URLSearchParams({ q: query, type: 'release', per_page: String(opts.limit ?? 10) });
    if (opts.year) params.set('year', String(opts.year));
    const res = await ctx.http.json<{ results: SearchResult[] }>('discogs', `${API}/database/search?${params}`, {
      headers: headers(ctx),
    });
    return rankPressings(res?.results ?? [], homeRegion(ctx.settings)).map(fromSearch);
  },

  async lookupBarcode(ctx, code) {
    const params = new URLSearchParams({ barcode: code, type: 'release', per_page: '25' });
    const res = await ctx.http.json<{ results: SearchResult[] }>('discogs', `${API}/database/search?${params}`, {
      headers: headers(ctx),
    });
    return rankPressings(res?.results ?? [], homeRegion(ctx.settings)).map(fromSearch);
  },

  async getById(ctx, id) {
    if (!/^\d+$/.test(id)) return null;
    const r = await ctx.http.json<Release>('discogs', `${API}/releases/${id}`, { headers: headers(ctx) });
    return r ? fromRelease(r) : null;
  },
};
