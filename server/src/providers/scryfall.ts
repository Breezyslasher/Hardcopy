import type { Candidate, MetadataProvider, ProviderContext } from './types.js';
import { compact, yearOf } from './types.js';

const API = 'https://api.scryfall.com';

interface Card {
  id: string;
  name: string;
  set?: string;
  set_name?: string;
  collector_number?: string;
  rarity?: string;
  released_at?: string;
  lang?: string;
  artist?: string;
  scryfall_uri?: string;
  finishes?: string[];
  image_uris?: { normal?: string; large?: string };
  card_faces?: { image_uris?: { normal?: string; large?: string } }[];
}

const LANGS: Record<string, string> = { en: 'English', ja: 'Japanese', de: 'German', fr: 'French', it: 'Italian', es: 'Spanish', pt: 'Portuguese', ko: 'Korean', ru: 'Russian', zhs: 'Chinese (Simplified)', zht: 'Chinese (Traditional)' };
const cap = (s?: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : undefined);

function toCandidate(c: Card): Candidate {
  const image = c.image_uris?.large ?? c.image_uris?.normal ?? c.card_faces?.[0]?.image_uris?.large ?? c.card_faces?.[0]?.image_uris?.normal ?? null;
  const url = c.scryfall_uri?.replace(/\?utm_source=api$/, '') ?? null;
  return {
    source: 'scryfall',
    sourceId: c.id,
    url,
    work: {
      type: 'cards',
      title: c.name,
      year: yearOf(c.released_at),
      creators: c.artist ? [c.artist] : [],
      coverUrl: image,
      externalIds: { scryfall: c.id },
      metadata: compact({ url, finishes: c.finishes }),
    },
    edition: {
      format: 'single',
      publisher: 'Wizards of the Coast',
      releaseDate: c.released_at ?? null,
      editionName: c.set_name ? `${c.set_name} #${c.collector_number ?? '?'}` : null,
      coverUrl: image,
      externalIds: { scryfall: c.id },
      details: compact({
        game: 'Magic: The Gathering',
        set: c.set_name,
        setCode: c.set?.toUpperCase(),
        number: c.collector_number,
        rarity: cap(c.rarity),
        language: LANGS[c.lang ?? ''] ?? c.lang,
      }),
    },
  };
}

/**
 * Scryfall: every Magic: The Gathering printing. A search returns each printing separately
 * (set and collector number), so the pick is the exact card. Free, no key.
 */
export const scryfall: MetadataProvider = {
  id: 'scryfall',
  name: 'Scryfall',
  mediaTypes: ['cards'],
  note: 'Magic: The Gathering. Free, no key needed',
  isEnabled: () => true,

  async search(ctx: ProviderContext, query, opts) {
    const params = new URLSearchParams({ q: query, unique: 'prints', order: 'released' });
    const res = await ctx.http.json<{ data?: Card[] }>('scryfall', `${API}/cards/search?${params}`);
    return (res?.data ?? []).slice(0, opts.limit ?? 20).map(toCandidate);
  },

  async getById(ctx, id) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const c = await ctx.http.json<Card>('scryfall', `${API}/cards/${id}`);
    return c?.id ? toCandidate(c) : null;
  },
};
