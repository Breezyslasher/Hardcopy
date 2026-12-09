import type { CONDITIONS } from '../domain/media.js';

type Condition = (typeof CONDITIONS)[number];
import { homeRegion, rankPressings } from '../providers/discogs.js';
import type { ProviderContext } from '../providers/types.js';
import type { PriceQuote, PricingInput, PricingProvider } from './types.js';

const API = 'https://api.discogs.com';
/** Prices change; cache briefly so a burst of refreshes does not repeat requests. */
const CACHE_TTL = 12 * 60 * 60;

/** Discogs grading labels, as keys of the price suggestions response. */
export const DISCOGS_GRADES: Record<Condition, string> = {
  mint: 'Mint (M)',
  near_mint: 'Near Mint (NM or M-)',
  very_good_plus: 'Very Good Plus (VG+)',
  very_good: 'Very Good (VG)',
  good_plus: 'Good Plus (G+)',
  good: 'Good (G)',
  fair: 'Fair (F)',
  poor: 'Poor (P)',
};

interface Money {
  currency?: string;
  value?: number;
}
type Suggestions = Record<string, Money>;
interface Stats {
  lowest_price?: Money | null;
  num_for_sale?: number;
  blocked_from_sale?: boolean;
}

/**
 * The Discogs release for a barcode, for editions added from another source (MusicBrainz,
 * a product lookup) that carry no Discogs id. Pressings sharing a barcode are ranked like a
 * scan: the user's country first, unofficial releases last.
 */
async function releaseByBarcode(ctx: ProviderContext, barcode: string): Promise<string | null> {
  const params = new URLSearchParams({ barcode, type: 'release', per_page: '25' });
  const res = await ctx.http.json<{ results?: { id: number; country?: string; format?: string[] }[] }>(
    'discogs',
    `${API}/database/search?${params}`,
    { headers: headers(ctx), cacheTtl: CACHE_TTL },
  );
  const best = rankPressings(res?.results ?? [], homeRegion(ctx.settings))[0];
  return best ? String(best.id) : null;
}

const headers = (ctx: ProviderContext) => ({ Authorization: `Discogs token=${ctx.settings.discogsToken}` });
const cents = (m: Money | null | undefined) =>
  m && typeof m.value === 'number' && Number.isFinite(m.value) && m.value > 0 && m.currency
    ? { valueCents: Math.round(m.value * 100), currency: m.currency }
    : null;

export const discogsPricing: PricingProvider = {
  id: 'discogs',
  name: 'Discogs',
  isEnabled: (s) => !!s.discogsToken,
  // Music without a Discogs id is matched to a release by its barcode.
  applies: (input) => !!input.externalIds.discogs_release || (input.type === 'music' && !!input.barcode),

  async getValue(ctx, input): Promise<PriceQuote | null> {
    const known = input.externalIds.discogs_release;
    const found = known ?? (input.barcode ? await releaseByBarcode(ctx, input.barcode) : null);
    if (!found) return null;
    const id = encodeURIComponent(found);
    const via = known ? '' : ' (release matched by barcode)';

    // 1. Price suggestion for the copy's grade. Discogs only answers this for
    // accounts with seller settings filled in; any failure falls back to stats.
    try {
      const s = await ctx.http.json<Suggestions>('discogs', `${API}/marketplace/price_suggestions/${id}`, {
        headers: headers(ctx),
        cacheTtl: CACHE_TTL,
      });
      const hit = cents(s?.[DISCOGS_GRADES[input.condition]]);
      if (hit) return { ...hit, conditionBasis: input.condition, basis: `price suggestion${via}` };
    } catch {
      // fall through
    }

    // 2. Lowest current listing, any condition.
    const stats = await ctx.http.json<Stats>(
      'discogs',
      `${API}/marketplace/stats/${id}?curr_abbr=${encodeURIComponent(input.currency)}`,
      { headers: headers(ctx), cacheTtl: CACHE_TTL },
    );
    const low = cents(stats?.lowest_price);
    return low ? { ...low, conditionBasis: null, basis: `lowest listing${via}` } : null;
  },
};
