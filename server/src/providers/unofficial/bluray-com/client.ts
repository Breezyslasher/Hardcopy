import { ProviderError } from '../../http.js';
import type { ProviderContext } from '../../types.js';
import type { BlurayRelease } from './types.js';

/**
 * Set to true once the endpoints in README.md are documented from captured
 * traffic and the functions below are implemented. Do not guess endpoints.
 */
export const IMPLEMENTED = false;

export function requestOptions(ctx: ProviderContext) {
  return { minIntervalMs: (ctx.settings.blurayComMinIntervalSeconds ?? 2) * 1000 };
}

const notCaptured = () =>
  new ProviderError('bluray_com', 'not implemented: endpoints not yet captured and documented');

/** Barcode -> matching releases. */
export async function lookupBarcode(_ctx: ProviderContext, _upc: string): Promise<BlurayRelease[]> {
  throw notCaptured();
}

/** Release id -> full release. */
export async function getRelease(_ctx: ProviderContext, _id: string): Promise<BlurayRelease | null> {
  throw notCaptured();
}
