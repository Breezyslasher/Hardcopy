import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { MediaType } from '../domain/media.js';
import { getAllSettings } from '../domain/settings.js';
import { requireUser } from '../lib/auth.js';
import { HttpError, notFound } from '../lib/errors.js';
import { ErrorResponse } from '../lib/schemas.js';
import { enabledProviders, getProvider, PROVIDERS } from '../providers/index.js';
import { asTvWhenSeason } from '../barcode/resolver.js';
import { parseSourceLink } from '../providers/links.js';
import { Candidate, type ProviderContext } from '../providers/types.js';

const ProviderInfo = z
  .object({
    id: z.string(),
    name: z.string(),
    mediaTypes: z.array(MediaType),
    enabled: z.boolean().describe('False when required credentials are not configured'),
    unofficial: z.boolean().describe('Unofficial providers are opt-in and may break'),
    note: z.string().nullable(),
    capabilities: z.array(z.enum(['search', 'barcode', 'getById'])),
  })
  .meta({ id: 'MetadataProvider' });

const SourceError = z.object({ source: z.string(), message: z.string() });

/** Remote metadata lookups (TMDB, Discogs, MusicBrainz, Open Library, Google Books, IGDB). */
export const lookupRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onRequest', requireUser);
  const ctx = (): ProviderContext => ({ settings: getAllSettings(app.db), http: app.http });

  app.get(
    '/lookup/providers',
    {
      schema: {
        tags: ['lookup'],
        summary: 'Metadata providers and whether each is configured',
        response: { 200: z.array(ProviderInfo) },
      },
    },
    async () => {
      const settings = getAllSettings(app.db);
      return PROVIDERS.map((p) => ({
        id: p.id,
        name: p.name,
        mediaTypes: [...p.mediaTypes],
        enabled: p.isEnabled(settings),
        unofficial: !!p.unofficial,
        note: p.note ?? null,
        capabilities: [
          ...(p.search ? (['search'] as const) : []),
          ...(p.lookupBarcode ? (['barcode'] as const) : []),
          ...(p.getById ? (['getById'] as const) : []),
        ],
      }));
    },
  );

  app.get(
    '/lookup/search',
    {
      schema: {
        tags: ['lookup'],
        summary: 'Search remote metadata sources',
        description:
          'Queries every configured provider for the type (or only `provider`) and returns candidates ' +
          'to pre-fill a work and edition. A failing provider is reported in `errors` and skipped. ' +
          'When `q` is a link to an item on a source (a MusicBrainz or Discogs release, a TMDB movie or show, ' +
          'an Open Library work, a Google Books volume, or a Blu-ray.com disc when that unofficial provider is enabled), ' +
          'that item is fetched directly and returned alone.',
        querystring: z.object({
          q: z.string().trim().min(1),
          type: MediaType.optional(),
          provider: z.string().optional(),
          year: z.coerce.number().int().optional(),
          platform: z.string().optional().describe('Game platform hint'),
          limit: z.coerce.number().int().min(1).max(25).default(10),
        }),
        response: {
          200: z.object({ results: z.array(Candidate), errors: z.array(SourceError) }),
          404: ErrorResponse,
        },
      },
    },
    async (request) => {
      const { q, type, provider, year, platform, limit } = request.query;
      const c = ctx();
      const link = parseSourceLink(q);
      if (link) {
        const p = getProvider(link.provider);
        if (!p?.getById || !p.isEnabled(c.settings)) {
          return { results: [], errors: [{ source: link.provider, message: `${p?.name ?? link.provider} is not set up, so its links cannot be opened` }] };
        }
        try {
          const found = await p.getById(c, link.id);
          // Blu-ray.com has no TV flag; a season set is recognised the same way as on a scan.
          const result = found && p.id === 'bluray_com' ? asTvWhenSeason(found) : found;
          return { results: result ? [result] : [], errors: [] };
        } catch (err) {
          request.log.warn({ provider: p.id, err: (err as Error).message }, 'metadata link lookup failed');
          return { results: [], errors: [{ source: p.id, message: (err as Error).message }] };
        }
      }
      let providers = enabledProviders(c.settings, type).filter((p) => p.search);
      if (provider) {
        providers = providers.filter((p) => p.id === provider);
        if (!providers.length) throw notFound(`Provider "${provider}"`);
      }
      const errors: z.infer<typeof SourceError>[] = [];
      const lists = await Promise.all(
        providers.map((p) =>
          p.search!(c, q, { type, year, platform, limit }).catch((err: Error) => {
            errors.push({ source: p.id, message: err.message });
            request.log.warn({ provider: p.id, err: err.message }, 'metadata search failed');
            return [];
          }),
        ),
      );
      // Interleave so every source's best results come first.
      const results: z.infer<typeof Candidate>[] = [];
      for (let i = 0; i < limit; i++) for (const list of lists) if (list[i]) results.push(list[i]!);
      return { results: results.slice(0, limit * Math.max(1, providers.length)), errors };
    },
  );

  app.get(
    '/lookup/:provider/*',
    {
      schema: {
        tags: ['lookup'],
        summary: 'Fetch full details for a candidate',
        description: 'The path after the provider is the candidate `sourceId`, e.g. `/lookup/tmdb/movie/603`.',
        params: z.object({ provider: z.string(), '*': z.string().min(1) }),
        response: { 200: Candidate, 404: ErrorResponse, 502: ErrorResponse },
      },
    },
    async (request) => {
      const c = ctx();
      const p = getProvider(request.params.provider);
      if (!p || !p.getById || !p.isEnabled(c.settings)) throw notFound(`Provider "${request.params.provider}"`);
      try {
        const found = await p.getById(c, request.params['*']);
        if (!found) throw notFound('Item');
        return found;
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(502, 'provider_error', (err as Error).message);
      }
    },
  );
};
