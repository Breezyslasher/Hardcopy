import type { MediaType } from '../domain/media.js';
import { ProviderError } from '../providers/http.js';
import type { ProviderContext } from '../providers/types.js';
import type { PriceQuote, PricingInput, PricingProvider } from './types.js';

const TOKEN_URL = 'https://api.ebay.com/identity/v1/oauth2/token';
const SEARCH_URL = 'https://api.ebay.com/buy/browse/v1/item_summary/search';
const SCOPE = 'https://api.ebay.com/oauth/api_scope';
/** Listings change; cache briefly so a burst of refreshes does not repeat searches. */
const CACHE_TTL = 12 * 60 * 60;
/** A title search needs this many matching listings before its median means anything. */
const MIN_TITLE_MATCHES = 3;

/** eBay top-level categories used to keep title searches on topic. */
const CATEGORIES: Partial<Record<MediaType, string>> = {
  movie: '11232', // DVDs & Movies
  tv: '11232',
  music: '11233', // Music
  book: '267', // Books & Magazines
  manga: '267',
  comic: '63', // Comic Books & Memorabilia
  game: '1249', // Video Games & Consoles
  hardware: '1249',
  // Trading cards: collectible card games; sports cards use their own category (see categoryFor).
  cards: '2536', // Collectible Card Games
};

const SPORTS = /baseball|basketball|football|hockey|soccer|golf|racing|wrestling|ufc|tennis|sports?/i;

function categoryFor(input: PricingInput): string | undefined {
  if (input.type === 'cards' && typeof input.details.game === 'string' && SPORTS.test(input.details.game)) return '212'; // Sports Trading Cards
  return CATEGORIES[input.type];
}

/** Words added to a title search so it finds the same kind of item. */
const FORMAT_WORDS: Record<string, string> = {
  '4k_uhd': '4K',
  bluray: 'Blu-ray',
  bluray_3d: '3D Blu-ray',
  dvd: 'DVD',
  hd_dvd: 'HD DVD',
  vhs: 'VHS',
  laserdisc: 'LaserDisc',
  umd: 'UMD',
  vinyl_lp: 'vinyl',
  vinyl_ep: 'vinyl',
  vinyl_7: '7" vinyl',
  vinyl_10: '10" vinyl',
  vinyl_12: '12" vinyl',
  cd: 'CD',
  cassette: 'cassette',
  minidisc: 'MiniDisc',
  hardcover: 'hardcover',
  paperback: 'paperback',
  mass_market: 'paperback',
  trade_paperback: 'TPB',
  omnibus: 'omnibus',
  box_set: 'box set',
};

interface Money {
  value?: string;
  currency?: string;
}
interface ItemSummary {
  title?: string;
  price?: Money;
}
interface SearchResult {
  total?: number;
  itemSummaries?: ItemSummary[];
}

const tokens = new Map<string, { token: string; expires: number }>();

/** Application access token (client credentials grant), reused until shortly before it expires. */
async function token(ctx: ProviderContext): Promise<string> {
  const id = ctx.settings.ebayClientId ?? '';
  const cached = tokens.get(id);
  if (cached && cached.expires > Date.now()) return cached.token;
  const basic = Buffer.from(`${id}:${ctx.settings.ebayClientSecret ?? ''}`).toString('base64');
  const res = await ctx.http.json<{ access_token?: string; expires_in?: number }>('ebay', TOKEN_URL, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: SCOPE }).toString(),
    cacheTtl: 0,
  });
  if (!res?.access_token) throw new ProviderError('ebay', 'could not get an access token (check the client ID and secret)');
  tokens.set(id, { token: res.access_token, expires: Date.now() + ((res.expires_in ?? 7200) - 300) * 1000 });
  return res.access_token;
}

/** Test hook. */
export function resetEbayTokens() {
  tokens.clear();
}

const words = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !['the', 'and'].includes(w));

/** Search text for a copy: title, plus format, edition name and (for games) platform. */
export function titleQuery(input: PricingInput): string {
  const parts = [input.title];
  const d = input.details;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  if (input.type === 'game' && str(d.platform)) parts.push(str(d.platform)!);
  const fw = FORMAT_WORDS[input.format];
  if (fw && input.type !== 'game' && input.type !== 'cards') parts.push(fw);
  if (input.type === 'cards') {
    // Set and number find the printing; a slab adds its grader and grade ("PSA 10").
    for (const v of [d.set, d.number, d.variant]) if (str(v)) parts.push(str(v)!);
    if (input.format === 'graded' && str(d.grade)) parts.push(`${str(d.grader) ?? ''} ${str(d.grade)}`.trim());
    if (input.format === 'sealed' && str(d.sealedType)) parts.push(str(d.sealedType)!);
  } else if (input.type === 'toys') {
    if (str(d.line) && !input.title.toLowerCase().includes(str(d.line)!.toLowerCase())) parts.push(str(d.line)!);
    if (input.format === 'nfc_card') parts.push('card');
  } else if (input.editionName) parts.push(input.editionName);
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

/** Median listing price in the most common currency, or null when there is none. */
export function medianPrice(items: ItemSummary[]): { valueCents: number; currency: string; count: number } | null {
  const byCurrency = new Map<string, number[]>();
  for (const it of items) {
    const v = Number(it.price?.value);
    const cur = it.price?.currency;
    if (!cur || !Number.isFinite(v) || v <= 0) continue;
    byCurrency.set(cur, [...(byCurrency.get(cur) ?? []), Math.round(v * 100)]);
  }
  const best = [...byCurrency.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  if (!best) return null;
  const [currency, values] = best;
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  const valueCents = values.length % 2 ? values[mid]! : Math.round((values[mid - 1]! + values[mid]!) / 2);
  return { valueCents, currency, count: values.length };
}

async function search(ctx: ProviderContext, params: Record<string, string>): Promise<ItemSummary[]> {
  const url = `${SEARCH_URL}?${new URLSearchParams({ ...params, limit: '50' })}`;
  const res = await ctx.http.json<SearchResult>('ebay', url, {
    headers: {
      Authorization: `Bearer ${await token(ctx)}`,
      'X-EBAY-C-MARKETPLACE-ID': ctx.settings.ebayMarketplace ?? 'EBAY_US',
    },
    cacheTtl: CACHE_TTL,
  });
  return res?.itemSummaries ?? [];
}

/**
 * eBay Browse API: median asking price of current fixed-price listings.
 * Looks up the edition's barcode first (exact edition), then falls back to a
 * title + format search whose listings must mention every word of the title.
 * New listings value sealed/mint copies; used listings value everything else.
 */
export const ebayPricing: PricingProvider = {
  id: 'ebay',
  name: 'eBay',
  isEnabled: (s) => !!s.ebayClientId && !!s.ebayClientSecret,
  // Music with a Discogs release is priced by Discogs, which knows the pressing.
  applies: (input) => !(input.type === 'music' && input.externalIds.discogs_release) && input.title.trim() !== '',

  async getValue(ctx, input): Promise<PriceQuote | null> {
    const isNew = input.condition === 'mint';
    const filter = `buyingOptions:{FIXED_PRICE},conditions:{${isNew ? 'NEW' : 'USED'}}`;
    const conditionBasis = isNew ? 'mint' : null;
    const label = isNew ? 'new' : 'used';

    const gtin = input.barcode?.replace(/\D/g, '') ?? '';
    if (gtin.length >= 8 && gtin.length <= 14) {
      const m = medianPrice(await search(ctx, { gtin, filter }));
      if (m) return { valueCents: m.valueCents, currency: m.currency, conditionBasis, basis: `median of ${m.count} ${label} listings (barcode)` };
    }

    const need = words(input.title);
    const params: Record<string, string> = { q: titleQuery(input), filter };
    const cat = categoryFor(input);
    if (cat) params.category_ids = cat;
    const items = (await search(ctx, params)).filter((it) => {
      const have = new Set(words(it.title ?? ''));
      return need.every((w) => have.has(w)) && !/\b(lot|bundle)\b/i.test(it.title ?? '');
    });
    if (items.length < MIN_TITLE_MATCHES) return null;
    const m = medianPrice(items);
    return m ? { valueCents: m.valueCents, currency: m.currency, conditionBasis, basis: `median of ${m.count} ${label} listings (title search)` } : null;
  },
};
