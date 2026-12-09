import type { ProviderContext } from './types.js';

export interface UpcProduct {
  source: string;
  title: string;
  brand: string | null;
  category: string | null;
  imageUrl: string | null;
}

interface Item {
  title?: string;
  brand?: string;
  category?: string;
  images?: string[];
}

/**
 * Generic UPC lookup: returns retail product names such as
 * "The Matrix [4K UHD + Blu-ray] (Steelbook)" that the title parser turns into a work + edition.
 * Without a key the free trial endpoint is used (about 100 lookups/day).
 */
export async function upcitemdbLookup(ctx: ProviderContext, code: string): Promise<UpcProduct[]> {
  const key = ctx.settings.upcitemdbKey;
  const url = key
    ? `https://api.upcitemdb.com/prod/v1/lookup?upc=${code}`
    : `https://api.upcitemdb.com/prod/trial/lookup?upc=${code}`;
  const res = await ctx.http.json<{ code?: string; items?: Item[] }>('upcitemdb', url, {
    headers: key ? { user_key: key, key_type: '3scale' } : {},
  });
  return (res?.items ?? [])
    .filter((i) => i.title)
    .map((i) => ({
      source: 'upcitemdb',
      title: i.title!,
      brand: i.brand || null,
      category: i.category || null,
      imageUrl: i.images?.[0] ?? null,
    }));
}
