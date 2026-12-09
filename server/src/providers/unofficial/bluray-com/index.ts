import type { MetadataProvider } from '../../types.js';
import { getRelease, IMPLEMENTED, lookupBarcode } from './client.js';
import { toCandidate } from './map.js';

export const blurayCom: MetadataProvider = {
  id: 'bluray_com',
  name: 'Blu-ray.com',
  mediaTypes: ['movie', 'tv'],
  unofficial: true,
  note: IMPLEMENTED
    ? 'Unofficial — may break. Uses your own Blu-ray.com account.'
    : 'Unofficial — may break. Not available yet: waiting for the app traffic capture (see the provider README).',
  isEnabled: (s) => IMPLEMENTED && s.blurayComEnabled === true,

  async lookupBarcode(ctx, code) {
    return (await lookupBarcode(ctx, code)).map(toCandidate);
  },

  async getById(ctx, id) {
    const r = await getRelease(ctx, id);
    return r ? toCandidate(r) : null;
  },
};
