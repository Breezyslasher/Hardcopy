import type { Candidate, MetadataProvider, ProviderContext } from './types.js';
import { compact, yearOf } from './types.js';

const API = 'https://api.pokemontcg.io/v2';

interface Card {
  id: string;
  name: string;
  number?: string;
  rarity?: string;
  artist?: string;
  set?: { id?: string; name?: string; series?: string; ptcgoCode?: string; releaseDate?: string; printedTotal?: number };
  images?: { small?: string; large?: string };
  tcgplayer?: { url?: string };
}

const headers = (ctx: ProviderContext): Record<string, string> =>
  ctx.settings.pokemonTcgApiKey ? { 'X-Api-Key': ctx.settings.pokemonTcgApiKey } : {};

function toCandidate(c: Card): Candidate {
  const release = c.set?.releaseDate?.replace(/\//g, '-') ?? null;
  const image = c.images?.large ?? c.images?.small ?? null;
  const number = c.number && c.set?.printedTotal ? `${c.number}/${c.set.printedTotal}` : c.number;
  return {
    source: 'pokemontcg',
    sourceId: c.id,
    url: c.tcgplayer?.url ?? null,
    work: {
      type: 'cards',
      title: c.name,
      year: yearOf(release),
      creators: c.artist ? [c.artist] : [],
      coverUrl: image,
      externalIds: { pokemontcg: c.id },
      metadata: compact({ series: c.set?.series, url: c.tcgplayer?.url }),
    },
    edition: {
      format: 'single',
      publisher: 'The Pokémon Company',
      releaseDate: release,
      editionName: c.set?.name ? `${c.set.name} ${number ?? ''}`.trim() : null,
      coverUrl: image,
      externalIds: { pokemontcg: c.id },
      details: compact({
        game: 'Pokémon',
        set: c.set?.name,
        setCode: c.set?.ptcgoCode ?? c.set?.id,
        number,
        rarity: c.rarity,
      }),
    },
  };
}

/** Lucene-style query: a trailing card number ("Charizard 4" or "Charizard 4/102") narrows it. */
export function pokemonQuery(query: string): string {
  const m = /^(.*?)\s*#?\s*(\d+)(?:\s*\/\s*\d+)?\s*$/.exec(query.trim());
  const name = (m && m[1] ? m[1] : query).replace(/["\\]/g, ' ').trim();
  const nameQ = /\s/.test(name) ? `name:"${name}"` : `name:${name}`;
  return m && m[1] ? `${nameQ} number:${m[2]}` : nameQ;
}

/** Pokémon TCG API (pokemontcg.io): every printed card with its set and number. Key optional. */
export const pokemontcg: MetadataProvider = {
  id: 'pokemontcg',
  name: 'Pokémon TCG API',
  mediaTypes: ['cards'],
  note: 'Pokémon cards. Works without a key; a free key from pokemontcg.io raises the daily limit',
  isEnabled: () => true,

  async search(ctx, query, opts) {
    const params = new URLSearchParams({ q: pokemonQuery(query), orderBy: '-set.releaseDate', pageSize: String(opts.limit ?? 20) });
    const res = await ctx.http.json<{ data?: Card[] }>('pokemontcg', `${API}/cards?${params}`, { headers: headers(ctx), retryServerErrors: true });
    return (res?.data ?? []).map(toCandidate);
  },

  async getById(ctx, id) {
    if (!/^[\w.-]+$/.test(id)) return null;
    const res = await ctx.http.json<{ data?: Card }>('pokemontcg', `${API}/cards/${id}`, { headers: headers(ctx), retryServerErrors: true });
    return res?.data?.id ? toCandidate(res.data) : null;
  },
};
