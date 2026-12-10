import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { settings } from '../db/schema.js';

interface SettingDef<T extends z.ZodType> {
  schema: T;
  default: z.output<T> | null;
  /** Secret values are write-only through the API. */
  secret?: boolean;
  /** Optional environment variable that overrides the stored value. */
  env?: string;
  description: string;
}

function def<T extends z.ZodType>(d: SettingDef<T>): SettingDef<T> {
  return d;
}

const currency = z.string().regex(/^[A-Z]{3}$/, 'ISO-4217 currency code, e.g. USD');

/**
 * All user-editable settings. Stored in the database, editable from the
 * Settings page; environment variables are optional overrides only.
 */
export const SETTING_DEFS = {
  currency: def({ schema: currency, default: 'USD', env: 'HARDCOPY_CURRENCY', description: 'Default currency for values' }),
  language: def({ schema: z.string().min(2), default: 'en-US', env: 'HARDCOPY_LANGUAGE', description: 'Metadata language' }),
  ebayMarketplace: def({ schema: z.string().regex(/^EBAY_[A-Z]{2,}$/), default: 'EBAY_US', env: 'HARDCOPY_EBAY_MARKETPLACE', description: 'eBay marketplace for price lookups' }),
  priceRefreshDays: def({ schema: z.number().int().min(1).max(365), default: 7, env: 'HARDCOPY_PRICE_REFRESH_DAYS', description: 'Days between automatic price refreshes' }),
  tmdbApiKey: def({ schema: z.string().min(1), default: null, secret: true, env: 'TMDB_API_KEY', description: 'TMDB API key (movies / TV)' }),
  discogsToken: def({ schema: z.string().min(1), default: null, secret: true, env: 'DISCOGS_TOKEN', description: 'Discogs personal access token (music)' }),
  igdbClientId: def({ schema: z.string().min(1), default: null, secret: true, env: 'IGDB_CLIENT_ID', description: 'Twitch client ID for IGDB (games)' }),
  igdbClientSecret: def({ schema: z.string().min(1), default: null, secret: true, env: 'IGDB_CLIENT_SECRET', description: 'Twitch client secret for IGDB (games)' }),
  googleBooksApiKey: def({ schema: z.string().min(1), default: null, secret: true, env: 'GOOGLE_BOOKS_API_KEY', description: 'Google Books API key (optional)' }),
  metronToken: def({ schema: z.string().min(1), default: null, secret: true, env: 'METRON_API_TOKEN', description: 'Metron API token (comic issues by barcode); create one under API Tokens on your metron.cloud account page' }),
  pokemonTcgApiKey: def({ schema: z.string().min(1), default: null, secret: true, env: 'POKEMONTCG_API_KEY', description: 'Pokémon TCG API key (optional; raises the daily limit)' }),
  pricechartingToken: def({ schema: z.string().min(1), default: null, secret: true, env: 'PRICECHARTING_TOKEN', description: 'PriceCharting API token (games, paid)' }),
  ebayClientId: def({ schema: z.string().min(1), default: null, secret: true, env: 'EBAY_CLIENT_ID', description: 'eBay developer client ID' }),
  ebayClientSecret: def({ schema: z.string().min(1), default: null, secret: true, env: 'EBAY_CLIENT_SECRET', description: 'eBay developer client secret' }),
  upcitemdbKey: def({ schema: z.string().min(1), default: null, secret: true, env: 'UPCITEMDB_KEY', description: 'UPCitemdb key (blank uses the free tier)' }),
  blurayComEnabled: def({ schema: z.boolean(), default: false, env: 'BLURAY_COM_ENABLED', description: 'Unofficial — may break. Use Blu-ray.com for movie/TV barcode lookups, with your own account, at your own risk' }),
  blurayComUsername: def({ schema: z.string().min(1), default: null, secret: true, env: 'BLURAY_COM_USERNAME', description: 'Blu-ray.com username or email (unofficial provider)' }),
  blurayComPassword: def({ schema: z.string().min(1), default: null, secret: true, env: 'BLURAY_COM_PASSWORD', description: 'Blu-ray.com password (unofficial provider)' }),
  blurayComMinIntervalSeconds: def({ schema: z.number().min(2).max(60), default: 2, env: 'BLURAY_COM_MIN_INTERVAL_SECONDS', description: 'Seconds between Blu-ray.com requests (2 minimum; can only be made slower)' }),
  blurayComSecret: def({ schema: z.string().min(1), default: null, secret: true, env: 'BLURAY_COM_SECRET', description: 'Unofficial — may break. Blu-ray.com app request-signing key, required for lookups. Read from your own copy of the My Movies app; see the provider README. Not shipped with Hardcopy.' }),
  gameeyeEnabled: def({ schema: z.boolean(), default: false, env: 'GAMEEYE_ENABLED', description: 'Unofficial — may break. Download the database the GameEye app uses offline (about 150 MB) and use it for game, console, accessory and toys-to-life barcode lookups' }),
  gameeyeUpdateDays: def({ schema: z.number().int().min(1).max(365), default: 7, env: 'GAMEEYE_UPDATE_DAYS', description: 'Days between checks for a newer GameEye database (it is downloaded again only when GameEye publishes a new version)' }),
  blurayComAppVersion: def({ schema: z.string().min(1), default: '2026.2.0', env: 'BLURAY_COM_APP_VERSION', description: 'My Movies app version the signing key belongs to (part of the signature)' }),

} as const;

export type SettingKey = keyof typeof SETTING_DEFS;
export type SettingValues = { [K in SettingKey]: z.output<(typeof SETTING_DEFS)[K]['schema']> | null };

export const SETTING_KEYS = Object.keys(SETTING_DEFS) as SettingKey[];
export const SECRET_KEYS = SETTING_KEYS.filter((k) => SETTING_DEFS[k].secret);
export const PUBLIC_KEYS = SETTING_KEYS.filter((k) => !SETTING_DEFS[k].secret);

/** Effective value: env override, then stored value, then default. */
export function getAllSettings(db: Db, env: NodeJS.ProcessEnv = process.env): SettingValues {
  const stored = new Map(db.select().from(settings).all().map((r) => [r.key, r.value]));
  const out: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    const d = SETTING_DEFS[key];
    const envValue = d.env ? env[d.env] : undefined;
    if (envValue !== undefined && envValue !== '') {
      const raw =
        typeof d.default === 'number' ? Number(envValue) : typeof d.default === 'boolean' ? envValue === 'true' : envValue;
      const parsed = d.schema.safeParse(raw);
      if (parsed.success) {
        out[key] = parsed.data;
        continue;
      }
    }
    out[key] = stored.has(key) ? stored.get(key) : d.default;
  }
  return out as SettingValues;
}

export function getSetting<K extends SettingKey>(db: Db, key: K): SettingValues[K] {
  return getAllSettings(db)[key];
}

/** Keys whose effective value comes from an environment variable (read-only in the UI). */
export function envOverriddenKeys(env: NodeJS.ProcessEnv = process.env): SettingKey[] {
  return SETTING_KEYS.filter((k) => {
    const name = SETTING_DEFS[k].env;
    return name !== undefined && env[name] !== undefined && env[name] !== '';
  });
}

/** Writes settings; `null` resets a key to its default. Values must already be validated. */
export function updateSettings(db: Db, patch: Partial<Record<SettingKey, unknown>>): void {
  db.transaction((tx) => {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      if (value === null) {
        tx.delete(settings).where(eq(settings.key, key)).run();
      } else {
        const updatedAt = new Date().toISOString();
        tx.insert(settings)
          .values({ key, value, updatedAt })
          .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt } })
          .run();
      }
    }
  });
}

/** Zod schema for PATCH /settings: every key optional, nullable to reset. */
export const SettingsPatch = z
  .object(
    Object.fromEntries(
      SETTING_KEYS.map((k) => [k, SETTING_DEFS[k].schema.nullable().optional()]),
    ) as { [K in SettingKey]: z.ZodOptional<z.ZodNullable<(typeof SETTING_DEFS)[K]['schema']>> },
  )
  .strict();
