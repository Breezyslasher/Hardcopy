import type { Candidate, MetadataProvider, ProviderContext } from './types.js';
import { compact } from './types.js';

const API = 'https://db.ygoprodeck.com/api/v7/cardinfo.php';

interface CardSet {
  set_name?: string;
  set_code?: string;
  set_rarity?: string;
}
interface Card {
  id: number;
  name: string;
  ygoprodeck_url?: string;
  card_sets?: CardSet[];
  card_images?: { image_url?: string }[];
}

async function cards(ctx: ProviderContext, params: Record<string, string>): Promise<Card[]> {
  try {
    const res = await ctx.http.json<{ data?: Card[] }>('ygoprodeck', `${API}?${new URLSearchParams(params)}`);
    return res?.data ?? [];
  } catch (err) {
    // No match is a 400 with an error message, not an empty list.
    if ((err as { status?: number }).status === 400) return [];
    throw err;
  }
}

/** One candidate per printing: the set code ("LOB-EN005") is what tells copies of a card apart. */
function toCandidates(c: Card): Candidate[] {
  const image = c.card_images?.[0]?.image_url ?? null;
  const base = (set: CardSet | null): Candidate => ({
    source: 'ygoprodeck',
    sourceId: set?.set_code ? `${c.id}/${set.set_code}` : String(c.id),
    url: c.ygoprodeck_url ?? null,
    work: {
      type: 'cards',
      title: c.name,
      year: null,
      creators: [],
      coverUrl: image,
      externalIds: { ygoprodeck: String(c.id) },
      metadata: compact({ url: c.ygoprodeck_url }),
    },
    edition: {
      format: 'single',
      publisher: 'Konami',
      editionName: set?.set_name ? `${set.set_name} ${set.set_code ?? ''}`.trim() : null,
      catalogNumber: set?.set_code ?? null,
      coverUrl: image,
      externalIds: { ygoprodeck: String(c.id) },
      details: compact({ game: 'Yu-Gi-Oh!', set: set?.set_name, setCode: set?.set_code, number: set?.set_code?.split('-')[1], rarity: set?.set_rarity }),
    },
  });
  return c.card_sets?.length ? c.card_sets.map(base) : [base(null)];
}

/** YGOPRODeck: every Yu-Gi-Oh! card and the sets it was printed in. Free, no key. */
export const ygoprodeck: MetadataProvider = {
  id: 'ygoprodeck',
  name: 'YGOPRODeck',
  mediaTypes: ['cards'],
  note: 'Yu-Gi-Oh! cards. Free, no key needed',
  isEnabled: () => true,

  async search(ctx, query, opts) {
    const found = await cards(ctx, { fname: query.trim(), num: '10', offset: '0' });
    return found.flatMap(toCandidates).slice(0, opts.limit ?? 20);
  },

  // Id is "<card id>" or "<card id>/<set code>" for one printing.
  async getById(ctx, id) {
    const m = /^(\d+)(?:\/([\w-]+))?$/.exec(id);
    if (!m) return null;
    const [card] = await cards(ctx, { id: m[1]! });
    if (!card) return null;
    const all = toCandidates(card);
    return all.find((c) => c.sourceId === id) ?? all[0] ?? null;
  },
};
