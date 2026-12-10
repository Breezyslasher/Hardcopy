import { eq, lt } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { providerCache } from '../db/schema.js';
import { sha256 } from '../lib/crypto.js';

export const USER_AGENT = 'Hardcopy/0.1 +https://github.com/Breezyslasher/Hardcopy';

export class ProviderError extends Error {
  constructor(
    public provider: string,
    message: string,
    public status?: number,
  ) {
    super(`${provider}: ${message}`);
  }
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface RequestOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  /** Cache successful responses for this many seconds. 0 disables caching. */
  cacheTtl?: number;
  /** Extra text that distinguishes cache entries (e.g. a POST body). Never put secrets here. */
  cacheKey?: string;
  /** Slows this provider down further than its default rate limit (never speeds it up). */
  minIntervalMs?: number;
  /** Also retry 5xx answers, for read-only APIs known to fail now and then (Pokémon TCG API). */
  retryServerErrors?: boolean;
}

const DAY = 24 * 60 * 60;

/** Minimum milliseconds between requests per provider, matching each API's published limits. */
export const RATE_LIMITS: Record<string, number> = {
  musicbrainz: 1100,
  coverartarchive: 250,
  discogs: 1000,
  tmdb: 100,
  openlibrary: 350,
  googlebooks: 250,
  igdb: 260,
  twitch: 1000,
  upcitemdb: 2000,
  ebay: 500,
  // Metron allows 20 requests a minute per user.
  metron: 3100,
  // AmiiboAPI, Scryfall (asks for 50-100 ms between requests), Pokémon TCG API, YGOPRODeck (20/s).
  amiibo: 500,
  scryfall: 120,
  pokemontcg: 300,
  ygoprodeck: 100,
  covers: 50,
  // Unofficial provider: hard floor of one request per 2 seconds.
  bluray_com: 2000,
};

/**
 * HTTP client shared by providers: proper User-Agent, timeout, a per-provider
 * rate limit (requests are queued, not dropped) and a response cache in SQLite.
 */
export class HttpClient {
  private queues = new Map<string, Promise<void>>();
  private last = new Map<string, number>();

  constructor(
    private db: Db | null,
    private fetchImpl: FetchLike = fetch,
    private opts: { timeoutMs?: number; rateLimits?: Record<string, number>; retryDelayMs?: number } = {},
  ) {}

  private async throttle(provider: string, minIntervalMs = 0): Promise<void> {
    const interval = Math.max((this.opts.rateLimits ?? RATE_LIMITS)[provider] ?? 200, minIntervalMs);
    const prev = this.queues.get(provider) ?? Promise.resolve();
    const next = prev.then(async () => {
      const wait = (this.last.get(provider) ?? 0) + interval - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.last.set(provider, Date.now());
    });
    this.queues.set(provider, next.catch(() => {}));
    return next;
  }

  private cacheId(provider: string, url: string, extra?: string) {
    return `${provider}:${sha256(url + '\n' + (extra ?? ''))}`;
  }

  /** GET/POST JSON. Returns null on 404; throws ProviderError on other failures. */
  async json<T = unknown>(provider: string, url: string, options: RequestOptions = {}): Promise<T | null> {
    const ttl = options.cacheTtl ?? 30 * DAY;
    const key = this.cacheId(provider, url, options.cacheKey);
    if (ttl > 0 && this.db) {
      const hit = this.db.select().from(providerCache).where(eq(providerCache.key, key)).get();
      if (hit && hit.expiresAt > new Date().toISOString()) return hit.value as T;
    }

    // Throttled (429) or temporarily unavailable (503): back off and retry twice.
    let res!: Response;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const base = this.opts.retryDelayMs ?? 1000;
        const wait = retryAfter > 0 && retryAfter <= 10 ? retryAfter * 1000 : base * 2 ** (attempt - 1);
        await new Promise((r) => setTimeout(r, base === 0 ? 0 : wait));
      }
      await this.throttle(provider, options.minIntervalMs);
      try {
        res = await this.fetchImpl(url, {
          method: options.method ?? 'GET',
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...options.headers },
          body: options.body,
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15000),
        });
      } catch (err) {
        throw new ProviderError(provider, `request failed: ${(err as Error).message}`);
      }
      if (res.status !== 429 && res.status !== 503 && !(options.retryServerErrors && res.status >= 500)) break;
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new ProviderError(provider, `HTTP ${res.status}`, res.status);
    let body: T;
    try {
      body = (await res.json()) as T;
    } catch {
      throw new ProviderError(provider, 'invalid JSON response');
    }

    if (ttl > 0 && this.db) {
      const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
      this.db
        .insert(providerCache)
        .values({ key, provider, value: body as object, expiresAt })
        .onConflictDoUpdate({ target: providerCache.key, set: { value: body as object, expiresAt } })
        .run();
    }
    return body;
  }

  /**
   * Raw GET for binary content (cover images): rate limited, proper User-Agent
   * and timeout, redirects not followed so the caller can check each hop.
   */
  async fetchRaw(provider: string, url: string, headers: Record<string, string> = {}, timeoutMs?: number): Promise<Response> {
    await this.throttle(provider);
    try {
      return await this.fetchImpl(url, {
        method: 'GET',
        headers: { 'User-Agent': USER_AGENT, Accept: 'image/*', ...headers },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs ?? this.opts.timeoutMs ?? 15000),
      });
    } catch (err) {
      throw new ProviderError(provider, `request failed: ${(err as Error).message}`);
    }
  }

  pruneCache(): number {
    if (!this.db) return 0;
    return this.db.delete(providerCache).where(lt(providerCache.expiresAt, new Date().toISOString())).run()
      .changes;
  }
}
