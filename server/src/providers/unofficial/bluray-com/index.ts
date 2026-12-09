import type { MetadataProvider } from '../../types.js';
import { getRelease, isConfigured, lookupBarcode } from './client.js';
import { toCandidate } from './map.js';

export const blurayCom: MetadataProvider = {
  id: 'bluray_com',
  name: 'Blu-ray.com',
  mediaTypes: ['movie', 'tv'],
  unofficial: true,
  note: 'Unofficial — may break. Needs the app signing key and your own risk; see the provider README.',
  // Opt-in, and only usable once the signing key is set.
  isEnabled: (s) => s.blurayComEnabled === true && typeof s.blurayComSecret === 'string' && s.blurayComSecret.length > 0,

  async lookupBarcode(ctx, code) {
    if (!isConfigured(ctx)) return [];
    return (await lookupBarcode(ctx, code)).map(toCandidate);
  },

  async getById(ctx, id) {
    if (!isConfigured(ctx)) return null;
    const r = await getRelease(ctx, id);
    return r ? toCandidate(r) : null;
  },
};
