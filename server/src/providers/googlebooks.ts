import { bookFormat, bookType, guessBookType, isbnDetails } from './books-common.js';
import type { Candidate, MetadataProvider, ProviderContext, SearchOptions } from './types.js';
import { compact, ids as idMap, isoDate, yearOf } from './types.js';

const API = 'https://www.googleapis.com/books/v1/volumes';

interface Volume {
  id: string;
  volumeInfo: {
    title: string;
    subtitle?: string;
    authors?: string[];
    publisher?: string;
    publishedDate?: string;
    pageCount?: number;
    language?: string;
    description?: string;
    industryIdentifiers?: { type: string; identifier: string }[];
    imageLinks?: { thumbnail?: string; smallThumbnail?: string };
    categories?: string[];
    infoLink?: string;
  };
}

/**
 * Google's API thumbnails are 128 px wide. The same image URL with
 * `fife=w800-h1200` returns the largest size Google has, up to 800 px (zoom=0
 * instead often returns an "image not available" placeholder).
 */
export function largeGoogleCover(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url.replace(/^http:/, 'https:'));
    if (u.hostname !== 'books.google.com' || !u.pathname.startsWith('/books/content')) return u.toString();
    u.searchParams.delete('edge');
    u.searchParams.set('fife', 'w800-h1200');
    return u.toString();
  } catch {
    return url;
  }
}

function toCandidate(v: Volume, opts: SearchOptions, barcode?: string): Candidate {
  const i = v.volumeInfo;
  // Barcode scans guess comic / manga from the publisher and categories; searches use the chosen type.
  const type = barcode ? guessBookType(opts.type, { publishers: [i.publisher], subjects: i.categories }) : bookType(opts.type);
  const ids = Object.fromEntries((i.industryIdentifiers ?? []).map((x) => [x.type, x.identifier]));
  const img = largeGoogleCover(i.imageLinks?.thumbnail ?? null);
  return {
    source: 'googlebooks',
    sourceId: v.id,
    url: i.infoLink ?? `https://books.google.com/books?id=${v.id}`,
    work: {
      type,
      title: i.subtitle ? `${i.title}: ${i.subtitle}` : i.title,
      year: yearOf(i.publishedDate),
      creators: i.authors ?? [],
      coverUrl: img,
      externalIds: {},
      metadata: i.description ? { description: i.description } : null,
    },
    edition: compact({
      // Google gives no binding; manga volumes default to tankobon, others are left to the user.
      format: bookFormat(type, null),
      barcode: barcode ?? ids.ISBN_13 ?? null,
      publisher: i.publisher ?? null,
      releaseDate: isoDate(i.publishedDate),
      coverUrl: img,
      externalIds: idMap({ googlebooks: v.id, isbn: ids.ISBN_13 }),
      details: compact({
        ...isbnDetails(type, ids.ISBN_13, ids.ISBN_10),
        pageCount: i.pageCount || undefined,
        ...(type !== 'comic' && i.language ? { language: i.language } : {}),
      }),
    }),
  };
}

async function query(ctx: ProviderContext, q: string, limit: number) {
  const params = new URLSearchParams({ q, maxResults: String(limit) });
  const cacheKey = params.toString();
  if (ctx.settings.googleBooksApiKey) params.set('key', ctx.settings.googleBooksApiKey);
  const res = await ctx.http.json<{ items?: Volume[] }>('googlebooks', `${API}?${params}`, { cacheKey });
  return res?.items ?? [];
}

/** Google Books. Works without a key at a low quota; a key raises it. */
export const googlebooks: MetadataProvider = {
  id: 'googlebooks',
  name: 'Google Books',
  mediaTypes: ['book', 'manga', 'comic'],
  isEnabled: () => true,

  async lookupBarcode(ctx, isbn, opts) {
    return (await query(ctx, `isbn:${isbn}`, 5)).map((v) => toCandidate(v, opts, isbn));
  },

  async search(ctx, q, opts) {
    return (await query(ctx, q, opts.limit ?? 10)).map((v) => toCandidate(v, opts));
  },

  async getById(ctx, id) {
    if (!/^[\w-]+$/.test(id)) return null;
    const v = await ctx.http.json<Volume>('googlebooks', `${API}/${id}`);
    return v ? toCandidate(v, {}) : null;
  },
};
