import { ProviderError } from '../../http.js';
import type { ProviderContext } from '../../types.js';
import { signedQuery } from './sign.js';
import type { BlurayItem, BlurayProduct } from './types.js';
import { mapProductDetail, releaseFromItem } from './map.js';
import type { BlurayRelease } from './types.js';

const API_BASE = 'https://m.blu-ray.com';

/** True once the user has supplied the app signing key. Without it, no request can be signed. */
export function isConfigured(ctx: ProviderContext): boolean {
  return typeof ctx.settings.blurayComSecret === 'string' && ctx.settings.blurayComSecret.length > 0;
}

function requireSecret(ctx: ProviderContext): string {
  const secret = ctx.settings.blurayComSecret;
  if (!secret) throw new ProviderError('bluray_com', 'no signing key configured');
  return secret;
}

/**
 * Headers as the app sends them: its User-Agent ("My Movies/<version> Android <release> (<sdk>)")
 * and the default Accept of Java's HttpURLConnection, rather than Hardcopy's own.
 */
export function appHeaders(appVersion: string): Record<string, string> {
  return {
    'User-Agent': `My Movies/${appVersion} Android 14 (34)`,
    Accept: 'text/html, image/gif, image/jpeg, *; q=.2, */*; q=.2',
  };
}

interface ApiResult {
  error?: string;
  message?: string;
  ts?: string;
  items?: unknown[];
  [k: string]: unknown;
}

/**
 * Signed GET against the app API. The server rejects a stale timestamp with
 * error 23 and returns its own `ts`; we re-sign once with that and retry, the
 * way the app does. Any other error is thrown so the scan falls through to the
 * next provider.
 */
async function signedGet(ctx: ProviderContext, path: string, params: Record<string, string>): Promise<ApiResult> {
  const secret = requireSecret(ctx);
  const appVersion = ctx.settings.blurayComAppVersion ?? '2026.2.0';
  const minIntervalMs = (ctx.settings.blurayComMinIntervalSeconds ?? 2) * 1000;

  let timestamp: number | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const url = `${API_BASE}${path}?${signedQuery({ params, secret, appVersion, timestamp })}`;
    // cacheTtl 0: each signed URL is unique (nonce + timestamp), so the HTTP
    // cache would never hit. Repeat scans are served by the local barcode cache.
    const body = await ctx.http.json<ApiResult>('bluray_com', url, { cacheTtl: 0, minIntervalMs, headers: appHeaders(appVersion) });
    if (body === null) return {};
    if (body.error) {
      const retryTs = Number(body.ts) || undefined;
      if (body.error === '23' && attempt === 0 && retryTs) {
        timestamp = retryTs;
        continue;
      }
      // The app shows most codes as a bare "Connection error (code N)", so keep the whole
      // (short) error body in the log: it is the only clue to what the server objected to.
      const extra = JSON.stringify(Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'error' && k !== 'message' && k !== 'session'))).slice(0, 300);
      throw new ProviderError(
        'bluray_com',
        `api error ${body.error}${body.message ? `: ${body.message}` : ''}${extra !== '{}' ? ` ${extra}` : ''}`,
      );
    }
    return body;
  }
  throw new ProviderError('bluray_com', 'signing rejected after timestamp retry');
}

/** Barcode -> matching releases. */
export async function lookupBarcode(ctx: ProviderContext, upc: string): Promise<BlurayRelease[]> {
  const body = await signedGet(ctx, '/api/querygtin.php', { gtin: upc, imgsz: '1' });
  const items = Array.isArray(body.items) ? (body.items as BlurayItem[]) : [];
  return items.map((item) => releaseFromItem(item, upc)).filter((r): r is BlurayRelease => r !== null);
}

/** "productid/categoryid" -> full release. */
export async function getRelease(ctx: ProviderContext, id: string): Promise<BlurayRelease | null> {
  const [productid, categoryid] = id.split('/');
  if (!productid) return null;
  const params: Record<string, string> = { productid, imgsz: '1' };
  if (categoryid) params.categoryid = categoryid;
  const body = await signedGet(ctx, '/api/products/get.php', params);
  const product = (body.product ?? body) as BlurayProduct | undefined;
  if (!product || (typeof product.title !== 'string' && typeof product.pid !== 'number')) return null;
  return mapProductDetail(product);
}
