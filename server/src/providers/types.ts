import { z } from 'zod';
import type { SettingValues } from '../domain/settings.js';
import { MediaType } from '../domain/media.js';
import type { HttpClient } from './http.js';

/** Work fields as a provider sees them; maps onto POST /works. */
export const CandidateWork = z.object({
  type: MediaType,
  title: z.string(),
  year: z.number().int().nullable().optional(),
  creators: z.array(z.string()).optional(),
  coverUrl: z.string().nullable().optional(),
  externalIds: z.record(z.string(), z.string()).optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
});
export type CandidateWork = z.infer<typeof CandidateWork>;

/** Edition fields as far as the provider knows them; maps onto POST /editions. */
export const CandidateEdition = z.object({
  format: z.string().nullable().optional(),
  barcode: z.string().nullable().optional(),
  catalogNumber: z.string().nullable().optional(),
  region: z.string().nullable().optional(),
  publisher: z.string().nullable().optional(),
  releaseDate: z.string().nullable().optional(),
  editionName: z.string().nullable().optional(),
  discCount: z.number().int().nullable().optional(),
  coverUrl: z.string().nullable().optional(),
  externalIds: z.record(z.string(), z.string()).optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type CandidateEdition = z.infer<typeof CandidateEdition>;

export const Candidate = z
  .object({
    source: z.string().describe('Provider id, e.g. "tmdb"'),
    sourceId: z.string().describe('Id to pass to GET /lookup/{source}/{sourceId}'),
    url: z.string().nullable().optional().describe('Link to the item on the source site'),
    work: CandidateWork,
    edition: CandidateEdition.nullable().describe('Present when the source knows the specific release'),
  })
  .meta({ id: 'Candidate' });
export type Candidate = z.infer<typeof Candidate>;

export interface ProviderContext {
  settings: SettingValues;
  http: HttpClient;
}

export interface SearchOptions {
  type?: MediaType;
  year?: number;
  /** Game platform hint, used by IGDB. */
  platform?: string;
  limit?: number;
  /** Comic issue number, to pick one issue of a series. */
  issue?: string;
}

/**
 * One metadata source. A provider whose required credentials are missing
 * reports isEnabled() = false and is hidden, never an error.
 */
export interface MetadataProvider {
  id: string;
  name: string;
  mediaTypes: readonly MediaType[];
  /** Unofficial providers are opt-in and labeled "may break". */
  unofficial?: boolean;
  /** Shown next to the provider in Settings. */
  note?: string;
  isEnabled(settings: SettingValues): boolean;
  search?(ctx: ProviderContext, query: string, opts: SearchOptions): Promise<Candidate[]>;
  lookupBarcode?(ctx: ProviderContext, code: string, opts: SearchOptions): Promise<Candidate[]>;
  getById?(ctx: ProviderContext, id: string): Promise<Candidate | null>;
}

/** Parses the leading year from "1999", "1999-03-31" or "31 March 1999". */
export function yearOf(value: unknown): number | null {
  if (typeof value === 'number' && value > 1000 && value < 3000) return value;
  if (typeof value !== 'string') return null;
  const m = value.match(/\b(1[89]\d\d|2[01]\d\d)\b/);
  return m ? Number(m[1]) : null;
}

/** Normalizes provider dates to YYYY, YYYY-MM or YYYY-MM-DD, or null. */
export function isoDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = value.match(/^(\d{4})(-\d{2})?(-\d{2})?/);
  if (m) return m[0];
  const y = yearOf(value);
  return y ? String(y) : null;
}

/** Drops null, undefined and empty-string values. */
export function compact<T extends Record<string, unknown>>(obj: T): { [K in keyof T]?: NonNullable<T[K]> } {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== ''),
  ) as { [K in keyof T]?: NonNullable<T[K]> };
}

/** Like compact, for string maps such as externalIds. */
export function ids(obj: Record<string, string | null | undefined>): Record<string, string> {
  return compact(obj) as Record<string, string>;
}
