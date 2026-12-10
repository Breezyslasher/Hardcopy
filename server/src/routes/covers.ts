import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireUser } from '../lib/auth.js';
import { badRequest } from '../lib/errors.js';
import { sha256 } from '../lib/crypto.js';
import { largeGoogleCover } from '../providers/googlebooks.js';

/** Hosts covers are cached from (a host or any subdomain of it). Anything else loads directly in the browser. */
export const COVER_HOSTS = [
  'covers.openlibrary.org',
  'archive.org', // Open Library and Cover Art Archive images redirect here
  'books.google.com',
  'books.googleusercontent.com',
  'image.tmdb.org',
  'discogs.com',
  'coverartarchive.org',
  'images.igdb.com',
  'metron.cloud',
  'static-bluray.com',
  'blu-ray.com',
  'cards.scryfall.io',
  'images.pokemontcg.io',
  'images.scrydex.com', // Pokémon TCG API images
  'images.ygoprodeck.com',
  'raw.githubusercontent.com', // AmiiboAPI images
];

const MAX_BYTES = 10 * 1024 * 1024;
const TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
};
const EXT_TYPES = Object.fromEntries(Object.entries(TYPES).map(([t, e]) => [e, t]));

export function isCoverHost(url: URL): boolean {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.port && url.port !== '80' && url.port !== '443') return false;
  const host = url.hostname.toLowerCase();
  return COVER_HOSTS.some((h) => host === h || host.endsWith('.' + h));
}

/**
 * Cover images are fetched once from their source and kept in the data volume,
 * so they load fast and keep working when the source is slow or refuses
 * hotlinked images.
 */
export const coverRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('preHandler', requireUser);
  const dir = path.join(app.config.dataDir, 'covers');
  const inflight = new Map<string, Promise<{ file: string; type: string } | null>>();

  const cached = (key: string) => {
    for (const [ext, type] of Object.entries(EXT_TYPES)) {
      const file = path.join(dir, `${key}.${ext}`);
      if (existsSync(file)) return { file, type };
    }
    return null;
  };

  async function download(source: URL, key: string) {
    let url = source;
    for (let hop = 0; hop < 5; hop++) {
      if (!isCoverHost(url)) return null;
      // Generous timeout: Open Library covers can take 10+ seconds, and each cover is only fetched once.
      const res = await app.http.fetchRaw('covers', url.toString(), {}, 45_000);
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get('location');
        if (!next) return null;
        url = new URL(next, url);
        continue;
      }
      if (res.status !== 200) return null;
      const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      const ext = TYPES[type];
      if (!ext || Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) return null;
      const body = Buffer.from(await res.arrayBuffer());
      if (body.length === 0 || body.length > MAX_BYTES) return null;
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${key}.${ext}`);
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, body);
      renameSync(tmp, file);
      return { file, type };
    }
    return null;
  }

  app.get(
    '/covers',
    {
      schema: {
        tags: ['covers'],
        summary: 'Cover image, cached locally',
        description:
          'Returns the image at `url`, downloading it once into the data volume. Images from hosts outside the ' +
          'known cover sources, or that cannot be fetched, answer with a redirect to `url` itself. Google Books ' +
          'covers are requested at their largest size.',
        querystring: z.object({ url: z.string().url().max(2000) }),
        produces: Object.values(EXT_TYPES),
      },
    },
    async (request, reply) => {
      let source: URL;
      try {
        source = new URL(largeGoogleCover(request.query.url) ?? request.query.url);
      } catch {
        throw badRequest('Invalid url');
      }
      const direct = () => reply.redirect(request.query.url, 302);
      if (!isCoverHost(source)) return direct();

      const key = sha256(source.toString());
      let hit = cached(key);
      if (!hit) {
        let job = inflight.get(key);
        if (!job) {
          job = download(source, key)
            .catch((err) => {
              request.log.warn({ err: (err as Error).message }, 'cover download failed');
              return null;
            })
            .finally(() => inflight.delete(key));
          inflight.set(key, job);
        }
        hit = await job;
      }
      if (!hit) return direct();
      return reply
        .header('Content-Type', hit.type)
        .header('Cache-Control', 'private, max-age=31536000, immutable')
        .send(readFileSync(hit.file));
    },
  );
};
