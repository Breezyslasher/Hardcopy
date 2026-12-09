import { ProviderError } from '../../http.js';
import type { ProviderContext } from '../../types.js';
import { loginProof, signedQuery } from './sign.js';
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
 * Signed request against the app API. The server rejects a stale timestamp with
 * error 23 and returns its own `ts`; we re-sign once with that and retry, the
 * way the app does. Any other error is thrown as a BlurayApiError so the caller
 * can re-login (5/6/7) or the scan can fall through to the next provider.
 */
async function signedCall(
  ctx: ProviderContext,
  path: string,
  params: Record<string, string>,
  opts: { post?: boolean; derived?: (au: string, at: string) => Record<string, string> } = {},
): Promise<ApiResult> {
  const secret = requireSecret(ctx);
  const appVersion = ctx.settings.blurayComAppVersion ?? '2026.2.0';
  const minIntervalMs = (ctx.settings.blurayComMinIntervalSeconds ?? 2) * 1000;

  let timestamp: number | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const query = signedQuery({ params, secret, appVersion, timestamp, derived: opts.derived });
    // cacheTtl 0: each signed request is unique (nonce + timestamp), so the HTTP
    // cache would never hit. Repeat scans are served by the local barcode cache.
    let body: ApiResult | null;
    try {
      body = opts.post
      ? await ctx.http.json<ApiResult>('bluray_com', `${API_BASE}${path}`, {
          cacheTtl: 0,
          minIntervalMs,
          method: 'POST',
          body: query,
          headers: { ...appHeaders(appVersion), 'Content-Type': 'application/x-www-form-urlencoded' },
        })
      : await ctx.http.json<ApiResult>('bluray_com', `${API_BASE}${path}?${query}`, { cacheTtl: 0, minIntervalMs, headers: appHeaders(appVersion) });
    } catch (err) {
      // A rejected session comes back as HTTP 403 with {"error":"5"}; the HTTP client
      // throws before reading the body, so treat a 403 on a signed-in call as a stale session.
      if (err instanceof ProviderError && err.status === 403 && params.session) throw new BlurayApiError({ error: '5', message: 'session rejected' });
      throw err;
    }
    if (body === null) return {};
    if (body.error) {
      const retryTs = Number(body.ts) || undefined;
      if (body.error === '23' && attempt === 0 && retryTs) {
        timestamp = retryTs;
        continue;
      }
      throw new BlurayApiError(body);
    }
    return body;
  }
  throw new ProviderError('bluray_com', 'signing rejected after timestamp retry');
}

/** An error body from the API. Codes 5, 6 and 7 mean the session is missing or stale. */
export class BlurayApiError extends ProviderError {
  readonly code: string;
  constructor(body: ApiResult) {
    // The app shows most codes as a bare "Connection error (code N)", so keep the whole
    // (short) error body in the log: it is the only clue to what the server objected to.
    const extra = JSON.stringify(
      Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'error' && k !== 'message' && k !== 'session' && k !== 'userid')),
    ).slice(0, 300);
    super('bluray_com', `api error ${body.error}${body.message ? `: ${body.message}` : ''}${extra !== '{}' ? ` ${extra}` : ''}`);
    this.code = String(body.error);
  }
  get staleSession() {
    return this.code === '5' || this.code === '6' || this.code === '7';
  }
}

/**
 * Sessions by account, kept in memory only: a restart costs one login. The
 * session token is never logged or stored in the database.
 */
const sessions = new Map<string, { session: string; userid: number }>();
export function resetBluraySessions() {
  sessions.clear();
}

function account(ctx: ProviderContext): { username: string; password: string } | null {
  const username = ctx.settings.blurayComUsername;
  const password = ctx.settings.blurayComPassword;
  return typeof username === 'string' && username && typeof password === 'string' && password ? { username, password } : null;
}

/** Logs in the way the app does: POST /api2/userauth.php with `u` and the `eph` proof. */
async function login(ctx: ProviderContext): Promise<string> {
  const acct = account(ctx);
  if (!acct) throw new ProviderError('bluray_com', 'no Blu-ray.com username and password set');
  let body: ApiResult;
  try {
    body = await signedCall(ctx, '/api2/userauth.php', { u: acct.username }, { post: true, derived: (au, at) => ({ eph: loginProof(au, at, acct.password) }) });
  } catch (err) {
    if (err instanceof BlurayApiError && err.code === '4') throw new ProviderError('bluray_com', 'login failed: incorrect Blu-ray.com username or password');
    throw err;
  }
  const session = typeof body.session === 'string' ? body.session : '';
  if (!session || !(Number(body.userid) > 0)) throw new ProviderError('bluray_com', 'login failed: no session in the response');
  sessions.set(acct.username, { session, userid: Number(body.userid) });
  return session;
}

/**
 * Signed GET, with the account's session when a username and password are set
 * (optional: lookups and detail work without one). A stale session is replaced
 * once by logging in again.
 */
async function signedGet(ctx: ProviderContext, path: string, params: Record<string, string>): Promise<ApiResult> {
  const acct = account(ctx);
  let session = acct ? sessions.get(acct.username)?.session : undefined;
  if (acct && !session) session = await login(ctx);
  // Say in the error whether the request was signed in: error 8 means different things with and without a session.
  const signedIn = (err: BlurayApiError) =>
    new ProviderError('bluray_com', `${err.message.replace(/^bluray_com: /, '')} [signed in as user ${sessions.get(acct!.username)?.userid ?? '?'}, session sent]`);
  try {
    return await signedCall(ctx, path, session ? { ...params, session } : params);
  } catch (err) {
    if (!(err instanceof BlurayApiError)) throw err;
    if (acct && err.staleSession) {
      sessions.delete(acct.username);
      try {
        return await signedCall(ctx, path, { ...params, session: await login(ctx) });
      } catch (retryErr) {
        throw retryErr instanceof BlurayApiError ? signedIn(retryErr) : retryErr;
      }
    }
    throw acct ? signedIn(err) : err;
  }
}

/** Barcode -> matching releases. */
/**
 * The app pads every scanned code to a 14-digit GTIN before the lookup ("00" before a
 * 12-digit UPC, "0" before a 13-digit EAN); the API answers error 8 to anything else.
 */
export function toGtin14(code: string): string {
  const digits = code.replace(/\D/g, '');
  return digits.length === 12 || digits.length === 13 ? digits.padStart(14, '0') : digits;
}

export async function lookupBarcode(ctx: ProviderContext, upc: string): Promise<BlurayRelease[]> {
  // othermedia=1: the app's scanner always asks for other media types too.
  const body = await signedGet(ctx, '/api/querygtin.php', { gtin: toGtin14(upc), imgsz: '1', othermedia: '1' });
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
  // The live API wraps the detail in `item`.
  const product = (body.item ?? body.product ?? body) as BlurayProduct | undefined;
  if (!product || (typeof product.title !== 'string' && typeof product.pid !== 'number')) return null;
  return mapProductDetail(product);
}
