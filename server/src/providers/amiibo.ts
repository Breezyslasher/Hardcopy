import type { Candidate, MetadataProvider, ProviderContext } from './types.js';
import { compact, yearOf } from './types.js';

const API = 'https://www.amiiboapi.com/api/amiibo/';

interface Amiibo {
  amiiboSeries?: string;
  character?: string;
  gameSeries?: string;
  head?: string;
  tail?: string;
  image?: string;
  name?: string;
  release?: Record<string, string | null>;
  /** "Figure", "Card", "Yarn", "Band". */
  type?: string;
}

const FORMAT: Record<string, string> = { Figure: 'figure', Card: 'nfc_card', Yarn: 'figure', Band: 'other' };

async function list(ctx: ProviderContext, params: Record<string, string>): Promise<Amiibo[]> {
  // Not found is a 404, which the HTTP client turns into null.
  const res = await ctx.http.json<{ amiibo?: Amiibo | Amiibo[] }>('amiibo', `${API}?${new URLSearchParams(params)}`);
  const a = res?.amiibo;
  return Array.isArray(a) ? a : a ? [a] : [];
}

function toCandidate(a: Amiibo): Candidate | null {
  const id = `${a.head ?? ''}${a.tail ?? ''}`;
  if (!a.name || !/^[0-9a-f]{16}$/i.test(id)) return null;
  const release = a.release?.na ?? a.release?.eu ?? a.release?.jp ?? a.release?.au ?? null;
  const series = a.amiiboSeries ?? undefined;
  return {
    source: 'amiibo',
    sourceId: id,
    url: null,
    work: {
      type: 'toys',
      title: a.name,
      year: yearOf(release),
      creators: ['Nintendo'],
      coverUrl: a.image ?? null,
      externalIds: { amiibo: id },
      metadata: compact({ gameSeries: a.gameSeries, amiiboSeries: a.amiiboSeries, type: a.type }),
    },
    edition: {
      format: FORMAT[a.type ?? ''] ?? 'figure',
      publisher: 'Nintendo',
      releaseDate: release,
      region: a.release?.na ? 'NA' : null,
      editionName: series ? `${series} series` : null,
      coverUrl: a.image ?? null,
      externalIds: { amiibo: id },
      details: compact({ line: 'amiibo', series, character: a.character, amiiboId: id }),
    },
  };
}

/** AmiiboAPI (amiiboapi.com): every amiibo figure and card, free and without a key. */
export const amiibo: MetadataProvider = {
  id: 'amiibo',
  name: 'AmiiboAPI',
  mediaTypes: ['toys'],
  note: 'Free, no key needed',
  isEnabled: () => true,

  async search(ctx, query, opts) {
    const q = query.replace(/\bamiibo\b/gi, ' ').replace(/\s+/g, ' ').trim();
    if (!q) return [];
    // The name first ("Link"), then the character ("Mario" finds every Mario).
    let found = await list(ctx, { name: q });
    if (!found.length) found = await list(ctx, { character: q });
    return found
      .map(toCandidate)
      .filter((c): c is Candidate => !!c)
      .slice(0, opts.limit ?? 20);
  },

  async getById(ctx, id) {
    if (!/^[0-9a-f]{16}$/i.test(id)) return null;
    const [a] = await list(ctx, { id });
    return a ? toCandidate(a) : null;
  },
};
