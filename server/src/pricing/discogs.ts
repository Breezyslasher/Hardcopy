import type { CONDITIONS } from '../domain/media.js';

type Condition = (typeof CONDITIONS)[number];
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

const headers = (ctx: ProviderContext) => ({ Authorization: `Discogs token=${ctx.settings.discogsToken}` });
const cents = (m: Money | null | undefined) =>
  m && typeof m.value === 'number' && Number.isFinite(m.value) && m.value > 0 && m.currency
    ? { valueCents: Math.round(m.value * 100), currency: m.currency }
    : null;

export const discogsPricing: PricingProvider = {
  id: 'discogs',
  name: 'Discogs',
  isEnabled: (s) => !!s.discogsToken,
  applies: (input) => !!input.externalIds.discogs_release,

  async getValue(ctx, input): Promise<PriceQuote | null> {
    const id = encodeURIComponent(input.externalIds.discogs_release ?? '');
    if (!id) return null;

    // 1. Price suggestion for the copy's grade. Discogs only answers this for
    // accounts with seller settings filled in; any failure falls back to stats.
    try {
      const s = await ctx.http.json<Suggestions>('discogs', `${API}/marketplace/price_suggestions/${id}`, {
        headers: headers(ctx),
        cacheTtl: CACHE_TTL,
      });
      const hit = cents(s?.[DISCOGS_GRADES[input.condition]]);
      if (hit) return { ...hit, conditionBasis: input.condition, basis: 'price suggestion' };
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
    return low ? { ...low, conditionBasis: null, basis: 'lowest listing' } : null;
  },
};
