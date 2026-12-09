import type { Candidate, MetadataProvider } from './types.js';
import { compact, isoDate, yearOf } from './types.js';

const API = 'https://musicbrainz.org/ws/2';
const COVERS = 'https://coverartarchive.org/release';

interface MbRelease {
  id: string;
  title: string;
  date?: string;
  country?: string;
  barcode?: string | null;
  disambiguation?: string;
  'artist-credit'?: { name: string; artist?: { name: string } }[];
  'label-info'?: { 'catalog-number'?: string | null; label?: { name: string } | null }[];
  media?: {
    format?: string | null;
    'track-count'?: number;
    tracks?: { number: string; title: string; length?: number | null }[];
  }[];
  'release-group'?: { id: string; 'primary-type'?: string; 'first-release-date'?: string };
  'cover-art-archive'?: { front?: boolean };
}

/** Maps MusicBrainz medium formats onto Hardcopy music formats. */
export function mbFormat(formats: (string | null | undefined)[]): string | null {
  const f = formats.filter(Boolean).map((s) => s!.toLowerCase());
  if (f.some((s) => s.includes('cd'))) return 'cd';
  if (f.some((s) => s.includes('cassette'))) return 'cassette';
  if (f.some((s) => s.includes('minidisc'))) return 'minidisc';
  if (f.some((s) => s.startsWith('7"'))) return 'vinyl_7';
  if (f.some((s) => s.startsWith('10"'))) return 'vinyl_10';
  if (f.some((s) => s.startsWith('12"'))) return 'vinyl_12';
  if (f.some((s) => s.includes('vinyl'))) return 'vinyl_lp';
  if (f.some((s) => s.includes('blu-ray'))) return 'bluray';
  if (f.some((s) => s.startsWith('dvd'))) return 'dvd';
  return null;
}

const duration = (ms?: number | null) => {
  if (!ms) return undefined;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function toCandidate(r: MbRelease): Candidate {
  const credits = r['artist-credit'] ?? [];
  const label = r['label-info']?.[0];
  // Cover Art Archive redirects to the image; only link it when MB says a front cover exists.
  const hasCover = r['cover-art-archive']?.front !== false;
  const cover = hasCover ? `${COVERS}/${r.id}/front-500` : null;
  const media = r.media ?? [];
  const tracks = media.flatMap((m, i) =>
    (m.tracks ?? []).map((t) =>
      compact({
        position: media.length > 1 ? `${i + 1}-${t.number}` : t.number,
        title: t.title,
        duration: duration(t.length),
      }),
    ),
  );
  const rg = r['release-group'];
  return {
    source: 'musicbrainz',
    sourceId: r.id,
    url: `https://musicbrainz.org/release/${r.id}`,
    work: {
      type: 'music',
      title: r.title,
      year: yearOf(rg?.['first-release-date']) ?? yearOf(r.date),
      creators: credits.map((c) => c.artist?.name ?? c.name),
      coverUrl: cover,
      externalIds: rg ? { musicbrainz_release_group: rg.id } : {},
    },
    edition: compact({
      format: mbFormat(media.map((m) => m.format)),
      barcode: r.barcode || null,
      catalogNumber: label?.['catalog-number'] ?? null,
      publisher: label?.label?.name ?? null,
      releaseDate: isoDate(r.date),
      discCount: media.length || null,
      coverUrl: cover,
      editionName: r.disambiguation || null,
      externalIds: { musicbrainz_release: r.id },
      details: compact({ country: r.country, tracks: tracks.length ? tracks : undefined }),
    }),
  };
}

/** MusicBrainz + Cover Art Archive. No key needed; strict 1 request/second. */
export const musicbrainz: MetadataProvider = {
  id: 'musicbrainz',
  name: 'MusicBrainz',
  mediaTypes: ['music'],
  isEnabled: () => true,

  async search(ctx, query, opts) {
    const lucene = query.replace(/([+\-&|!(){}[\]^"~*?:\\/])/g, '\\$1');
    const params = new URLSearchParams({
      query: opts.year ? `${lucene} AND date:${opts.year}*` : lucene,
      limit: String(opts.limit ?? 10),
      fmt: 'json',
    });
    const res = await ctx.http.json<{ releases: MbRelease[] }>('musicbrainz', `${API}/release?${params}`);
    return (res?.releases ?? []).map(toCandidate);
  },

  async lookupBarcode(ctx, code) {
    const params = new URLSearchParams({ query: `barcode:${code}`, limit: '25', fmt: 'json' });
    const res = await ctx.http.json<{ releases: MbRelease[] }>('musicbrainz', `${API}/release?${params}`);
    // UPC-A and EAN-13 differ only by a leading zero; MB stores whichever was printed.
    const strip = (b: string) => b.replace(/^0+/, '');
    return (res?.releases ?? []).filter((r) => r.barcode && strip(r.barcode) === strip(code)).map(toCandidate);
  },

  async getById(ctx, id) {
    if (!/^[0-9a-f-]{36}$/.test(id)) return null;
    const params = new URLSearchParams({ inc: 'artist-credits labels recordings release-groups', fmt: 'json' });
    const r = await ctx.http.json<MbRelease>('musicbrainz', `${API}/release/${id}?${params}`);
    return r ? toCandidate(r) : null;
  },
};
