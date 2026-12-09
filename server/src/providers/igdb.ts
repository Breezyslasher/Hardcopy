import type { Candidate, MetadataProvider, ProviderContext } from './types.js';
import { compact } from './types.js';
import { ProviderError } from './http.js';

const API = 'https://api.igdb.com/v4';
const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';

interface Game {
  id: number;
  name: string;
  first_release_date?: number; // unix seconds
  summary?: string;
  url?: string;
  cover?: { image_id: string };
  platforms?: { name: string }[];
  genres?: { name: string }[];
  involved_companies?: { company: { name: string }; developer?: boolean; publisher?: boolean }[];
}

const FIELDS =
  'fields name,first_release_date,summary,url,cover.image_id,platforms.name,genres.name,' +
  'involved_companies.company.name,involved_companies.developer,involved_companies.publisher;';

const tokens = new Map<string, { token: string; expires: number }>();

async function token(ctx: ProviderContext): Promise<string> {
  const id = ctx.settings.igdbClientId!;
  const cached = tokens.get(id);
  if (cached && cached.expires > Date.now()) return cached.token;
  const params = new URLSearchParams({
    client_id: id,
    client_secret: ctx.settings.igdbClientSecret!,
    grant_type: 'client_credentials',
  });
  const res = await ctx.http.json<{ access_token: string; expires_in: number }>('twitch', `${TOKEN_URL}?${params}`, {
    method: 'POST',
    cacheTtl: 0,
  });
  if (!res?.access_token) throw new ProviderError('igdb', 'could not get a Twitch access token');
  tokens.set(id, { token: res.access_token, expires: Date.now() + (res.expires_in - 300) * 1000 });
  return res.access_token;
}

async function games(ctx: ProviderContext, body: string): Promise<Game[]> {
  const res = await ctx.http.json<Game[]>('igdb', `${API}/games`, {
    method: 'POST',
    body,
    cacheKey: body,
    headers: {
      'Client-ID': ctx.settings.igdbClientId!,
      Authorization: `Bearer ${await token(ctx)}`,
      'Content-Type': 'text/plain',
    },
  });
  return res ?? [];
}

function toCandidate(g: Game, platform?: string): Candidate {
  const companies = g.involved_companies ?? [];
  const devs = companies.filter((c) => c.developer).map((c) => c.company.name);
  const pub = companies.find((c) => c.publisher)?.company.name;
  const cover = g.cover ? `https://images.igdb.com/igdb/image/upload/t_cover_big/${g.cover.image_id}.jpg` : null;
  const date = g.first_release_date ? new Date(g.first_release_date * 1000) : null;
  return {
    source: 'igdb',
    sourceId: String(g.id),
    url: g.url ?? null,
    work: {
      type: 'game',
      title: g.name,
      year: date ? date.getUTCFullYear() : null,
      creators: devs,
      coverUrl: cover,
      externalIds: { igdb: String(g.id) },
      metadata: {
        summary: g.summary ?? null,
        platforms: g.platforms?.map((p) => p.name) ?? [],
        genres: g.genres?.map((x) => x.name) ?? [],
      },
    },
    edition: platform ? compact({ publisher: pub, details: { platform } }) : null,
  };
}

const escape = (s: string) => s.replace(/["\\]/g, '');

/** IGDB, authenticated with the user's Twitch client credentials. */
export const igdb: MetadataProvider = {
  id: 'igdb',
  name: 'IGDB',
  mediaTypes: ['game'],
  isEnabled: (s) => !!s.igdbClientId && !!s.igdbClientSecret,

  async search(ctx, query, opts) {
    const body = `${FIELDS} search "${escape(query)}"; limit ${opts.limit ?? 10};`;
    return (await games(ctx, body)).map((g) => toCandidate(g, opts.platform));
  },

  async getById(ctx, id) {
    if (!/^\d+$/.test(id)) return null;
    const [g] = await games(ctx, `${FIELDS} where id = ${id};`);
    return g ? toCandidate(g) : null;
  },
};

/** For tests. */
export function resetIgdbTokens() {
  tokens.clear();
}
