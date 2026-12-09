import createClient from 'openapi-fetch';
import type { components, paths } from './schema';

/** Typed client for the public Hardcopy API. The web UI uses nothing else. */
export const api = createClient<paths>({ baseUrl: '', credentials: 'same-origin' });

export type Schemas = components['schemas'];
export type Work = Schemas['Work'];
export type Edition = Schemas['Edition'];
export type Copy = Schemas['Copy'];
export type Collection = Schemas['Collection'];
export type Candidate = Schemas['Candidate'];
export type BarcodeMatch = Schemas['BarcodeMatch'];
export type BarcodeResolution = Schemas['BarcodeResolution'];
export type ApiToken = Schemas['ApiToken'];
export type User = Schemas['User'];
export type MediaType = Work['type'];
export type PricePoint = Schemas['PricePoint'];

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

/** Unwraps an openapi-fetch result, throwing ApiError on failure. */
export async function unwrap<T>(
  p: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await p;
  if (error !== undefined || !response.ok) {
    const e = (error ?? {}) as { error?: string; message?: string; details?: unknown };
    throw new ApiError(response.status, e.error ?? 'error', e.message ?? response.statusText, e.details);
  }
  return data as T;
}

/** Human-readable message for an error, including validation details. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (Array.isArray(err.details) && err.details.length) {
      const parts = (err.details as { path?: string; message?: string }[])
        .map((d) => [d.path, d.message].filter(Boolean).join(': '))
        .filter(Boolean);
      if (parts.length) return `${err.message} (${parts.join('; ')})`;
    }
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

/** GET /api/v1/lookup/{provider}/{sourceId}; sourceIds can contain "/" (e.g. "movie/603"). */
export async function lookupDetails(provider: string, sourceId: string): Promise<Candidate> {
  const path = sourceId.split('/').map(encodeURIComponent).join('/');
  const res = await fetch(`/api/v1/lookup/${encodeURIComponent(provider)}/${path}`, { credentials: 'same-origin' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? 'error', body.message ?? res.statusText);
  return body as Candidate;
}
