import { createHash, randomInt } from 'node:crypto';

const hex = (algo: string, input: string) => createHash(algo).update(input, 'utf8').digest('hex');
export const md5 = (s: string) => hex('md5', s);
export const sha256 = (s: string) => hex('sha256', s);
export const sha512 = (s: string) => hex('sha512', s);

const NONCE_CHARS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function nonce(len = 16): string {
  let s = '';
  for (let i = 0; i < len; i++) s += NONCE_CHARS[randomInt(NONCE_CHARS.length)];
  return s;
}

/**
 * Replicates java.net.URLEncoder.encode(s, "UTF-8"): letters, digits and
 * `* - _ .` pass through, space becomes `+`, every other byte becomes %XX
 * (uppercase). The app signs and sends its query this way, so the signature
 * only matches if we encode identically.
 */
export function javaFormEncode(s: string): string {
  let out = '';
  for (const byte of Buffer.from(s, 'utf8')) {
    const c = String.fromCharCode(byte);
    if (/[A-Za-z0-9*\-_.]/.test(c)) out += c;
    else if (c === ' ') out += '+';
    else out += '%' + byte.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

/** Sorted `key=value` pairs, Java-form-encoded, joined with `&`. Empty values are dropped. */
export function canonicalQuery(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((k) => [k, params[k]] as [string, string | undefined])
    .filter((pair): pair is [string, string] => pair[0] !== '' && pair[1] !== '' && pair[1] !== undefined)
    .map(([k, v]) => `${javaFormEncode(k)}=${javaFormEncode(v)}`)
    .join('&');
}

export interface SignInput {
  params: Record<string, string>;
  secret: string;
  appVersion: string;
  /** Overridable for tests; random/real values in production. */
  nonceValue?: string;
  timestamp?: number;
  /** Parameters derived from this request's nonce and timestamp (login's `eph`); signed with the rest. */
  derived?: (au: string, at: string) => Record<string, string>;
}

/**
 * Adds the app's request-signing parameters (an, au, at, ah, rs) to a request.
 * - an = md5(app id string)
 * - au = random nonce, at = unix seconds
 * - ah = sha256(au + an + at + secret)
 * - rs = sha512(canonical query of everything except rs + secret)
 * The secret is the app key; it is supplied from settings and never stored here.
 */
export function signParams(input: SignInput): Record<string, string> {
  const { params, secret, appVersion } = input;
  const au = input.nonceValue ?? nonce(16);
  const at = String(input.timestamp ?? Math.floor(Date.now() / 1000));
  const an = md5(`MyMovies Android ${appVersion}`);
  const ah = sha256(au + an + at + secret);
  const signed: Record<string, string> = { ...params, ...input.derived?.(au, at), an, au, at, ah };
  signed.rs = sha512(canonicalQuery(signed) + secret);
  return signed;
}

/** The query string to send: sorted and encoded exactly as the signature was computed. */
export function signedQuery(input: SignInput): string {
  return canonicalQuery(signParams(input));
}

/**
 * Login proof the app sends as `eph` instead of the password:
 * Base64(SHA-256-hex(au + at) + MD5-hex(password)), with no line wrapping.
 */
export function loginProof(au: string, at: string, password: string): string {
  return Buffer.from(sha256(au + at) + md5(password), 'utf8').toString('base64');
}
