import type { Candidate, MetadataProvider, ProviderContext } from './types.js';
import { isoDate, yearOf } from './types.js';

const API = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/w500';

interface TmdbItem {
  id: number;
  media_type?: string;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  overview?: string;
  original_language?: string;
  credits?: { crew?: { job?: string; name: string }[] };
  created_by?: { name: string }[];
  genres?: { name: string }[];
  runtime?: number;
  number_of_seasons?: number;
  external_ids?: { imdb_id?: string | null };
  imdb_id?: string | null;
}

function auth(ctx: ProviderContext, params: URLSearchParams): Record<string, string> {
  const key = ctx.settings.tmdbApiKey ?? '';
  // v4 read access tokens are long JWTs sent as Bearer; v3 keys go in the query.
  if (key.length > 40) return { Authorization: `Bearer ${key}` };
  params.set('api_key', key);
  return {};
}

async function get<T>(ctx: ProviderContext, path: string, query: Record<string, string> = {}) {
  const params = new URLSearchParams({ language: ctx.settings.language ?? 'en-US', ...query });
  const headers = auth(ctx, params);
  // The cache key excludes the API key.
  const publicParams = new URLSearchParams(params);
  publicParams.delete('api_key');
  return ctx.http.json<T>('tmdb', `${API}${path}?${params}`, {
    headers,
    cacheKey: publicParams.toString(),
  });
}

function toCandidate(item: TmdbItem, kind: 'movie' | 'tv'): Candidate {
  const date = kind === 'movie' ? item.release_date : item.first_air_date;
  const creators =
    kind === 'movie'
      ? (item.credits?.crew ?? []).filter((c) => c.job === 'Director').map((c) => c.name)
      : (item.created_by ?? []).map((c) => c.name);
  const imdb = item.imdb_id ?? item.external_ids?.imdb_id;
  return {
    source: 'tmdb',
    sourceId: `${kind}/${item.id}`,
    url: `https://www.themoviedb.org/${kind}/${item.id}`,
    work: {
      type: kind,
      title: (kind === 'movie' ? item.title : item.name) ?? item.title ?? item.name ?? '',
      year: yearOf(date),
      creators,
      coverUrl: item.poster_path ? IMG + item.poster_path : null,
      externalIds: { tmdb: `${kind}/${item.id}`, ...(imdb ? { imdb } : {}) },
      metadata: {
        overview: item.overview ?? null,
        releaseDate: isoDate(date),
        genres: item.genres?.map((g) => g.name),
        runtime: item.runtime,
        numberOfSeasons: item.number_of_seasons,
        originalLanguage: item.original_language,
      },
    },
    edition: null,
  };
}

export const tmdb: MetadataProvider = {
  id: 'tmdb',
  name: 'TMDB',
  mediaTypes: ['movie', 'tv'],
  isEnabled: (s) => !!s.tmdbApiKey,

  async search(ctx, query, opts) {
    const limit = opts.limit ?? 10;
    if (opts.type === 'movie' || opts.type === 'tv') {
      const q: Record<string, string> = { query, include_adult: 'false' };
      if (opts.year) q[opts.type === 'movie' ? 'year' : 'first_air_date_year'] = String(opts.year);
      const res = await get<{ results: TmdbItem[] }>(ctx, `/search/${opts.type}`, q);
      return (res?.results ?? []).slice(0, limit).map((r) => toCandidate(r, opts.type as 'movie' | 'tv'));
    }
    const res = await get<{ results: TmdbItem[] }>(ctx, '/search/multi', { query, include_adult: 'false' });
    return (res?.results ?? [])
      .filter((r) => r.media_type === 'movie' || r.media_type === 'tv')
      .slice(0, limit)
      .map((r) => toCandidate(r, r.media_type as 'movie' | 'tv'));
  },

  async getById(ctx, id) {
    const m = id.match(/^(movie|tv)\/(\d+)$/);
    if (!m) return null;
    const kind = m[1] as 'movie' | 'tv';
    const item = await get<TmdbItem>(ctx, `/${kind}/${m[2]}`, {
      append_to_response: kind === 'movie' ? 'credits' : 'external_ids',
    });
    return item ? toCandidate(item, kind) : null;
  },
};
