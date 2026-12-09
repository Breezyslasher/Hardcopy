import { z } from 'zod';

export const IdParam = z.object({ id: z.coerce.number().int().positive() });

export const ErrorResponse = z
  .object({
    error: z.string().describe('Machine-readable error code'),
    message: z.string(),
    details: z.unknown().optional(),
  })
  .meta({ id: 'Error' });

export const PaginationQuery = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  order: z.enum(['asc', 'desc']).default('asc'),
};

export function paginated<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  });
}

/** Comma-separated or repeated query values, e.g. `?type=movie,tv`. */
export const csv = <T extends z.ZodType>(item: T) =>
  z.preprocess((v) => {
    if (v === undefined) return undefined;
    const arr = Array.isArray(v) ? v : [v];
    return arr.flatMap((x) => String(x).split(',')).map((s) => s.trim()).filter(Boolean);
  }, z.array(item).optional());

export const Timestamp = z.string().describe('ISO-8601 timestamp (UTC)');
export const DateString = z
  .string()
  .regex(/^\d{4}(-\d{2}(-\d{2})?)?$/, 'YYYY, YYYY-MM or YYYY-MM-DD');
export const CurrencyCode = z.string().regex(/^[A-Z]{3}$/, 'ISO-4217 code');
export const ExternalIds = z
  .record(z.string(), z.string())
  .describe('External IDs keyed by source, e.g. { "tmdb": "603", "isbn": "9780..." }');

/** Escapes LIKE wildcards in user input. Use with `ESCAPE '\\'`. */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
}
