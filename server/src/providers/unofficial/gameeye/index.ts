import { classify } from '../../../barcode/codes.js';
import { homeRegion } from '../../discogs.js';
import type { MetadataProvider } from '../../types.js';
import {
  categoriesFor,
  itemById,
  itemCandidate,
  itemsByBarcode,
  searchItems,
  unmatchedByBarcode,
  unmatchedToCandidate,
} from './map.js';
import { gameEyeStore } from './store.js';

/** Every spelling of a barcode GameEye may have stored (UPC-A as 12 or 13 digits). */
export function barcodeVariants(code: string): string[] {
  const info = classify(code);
  return [...new Set([info.normalized, ...info.variants])].filter((c) => /^\d{8,14}$/.test(c));
}

/**
 * GameEye's offline database of games, systems, controllers, accessories and
 * toys-to-life, kept locally in the data volume. Unofficial and opt-in. Lookups
 * read the local copy; only the database download touches GameEye's servers.
 */
export const gameeye: MetadataProvider = {
  id: 'gameeye',
  name: 'GameEye',
  mediaTypes: ['game', 'hardware', 'toys'],
  unofficial: true,
  note: 'Unofficial — may break. Downloads the database the GameEye app uses offline (about 150 MB) and looks barcodes up locally.',
  isEnabled: (s) => s.gameeyeEnabled === true && !!gameEyeStore()?.isReady(),

  async lookupBarcode(_ctx, code, opts) {
    const db = gameEyeStore()?.db();
    if (!db) return [];
    const codes = barcodeVariants(code);
    const cats = categoriesFor(opts.type);
    if (cats && !cats.length) return [];
    const rows = itemsByBarcode(db, codes, cats);
    if (rows.length) return rows.map((r) => itemCandidate(db, { ...r, upc: classify(code).normalized }));
    const unmatched = unmatchedByBarcode(db, codes);
    if (unmatched) {
      const c = unmatchedToCandidate({ ...unmatched, upc: classify(code).normalized });
      if (!opts.type || opts.type === c.work.type) return [c];
    }
    return [];
  },

  async search(ctx, query, opts) {
    const db = gameEyeStore()?.db();
    if (!db) return [];
    const cats = categoriesFor(opts.type);
    if (cats && !cats.length) return [];
    return searchItems(db, query, { cats, platform: opts.platform, limit: opts.limit ?? 10, homeIso: homeRegion(ctx.settings) }).map((r) => itemCandidate(db, r));
  },

  async getById(_ctx, id) {
    const db = gameEyeStore()?.db();
    if (!db || !/^\d+$/.test(id)) return null;
    const row = itemById(db, Number(id));
    return row ? itemCandidate(db, row) : null;
  },
};
