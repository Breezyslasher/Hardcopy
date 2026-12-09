import { bookFormat, bookType, guessBookType, isbnDetails } from './books-common.js';
import type { Candidate, MetadataProvider } from './types.js';
import { compact, ids, isoDate, yearOf } from './types.js';

const BASE = 'https://openlibrary.org';
const cover = (id?: number) => (id && id > 0 ? `https://covers.openlibrary.org/b/id/${id}-L.jpg` : null);

interface Details {
  key: string; // /books/OL..M
  title: string;
  subtitle?: string;
  authors?: { key: string; name: string }[];
  publishers?: string[];
  publish_date?: string;
  number_of_pages?: number;
  physical_format?: string;
  isbn_13?: string[];
  isbn_10?: string[];
  works?: { key: string }[];
  covers?: number[];
  languages?: { key: string }[];
  series?: string[];
  subjects?: (string | { name?: string })[];
}

interface SearchDoc {
  key: string; // /works/OL..W
  title: string;
  author_name?: string[];
  first_publish_year?: number;
  cover_i?: number;
  isbn?: string[];
}

interface WorkJson {
  key: string;
  title: string;
  covers?: number[];
  first_publish_date?: string;
  description?: string | { value: string };
}

const workId = (key?: string) => key?.replace('/works/', '');

/** Open Library. No key needed. ISBN lookups are edition-level. */
export const openlibrary: MetadataProvider = {
  id: 'openlibrary',
  name: 'Open Library',
  mediaTypes: ['book', 'manga', 'comic'],
  isEnabled: () => true,

  async lookupBarcode(ctx, isbn, opts) {
    const key = `ISBN:${isbn}`;
    const res = await ctx.http.json<Record<string, { details: Details }>>(
      'openlibrary',
      `${BASE}/api/books?bibkeys=${encodeURIComponent(key)}&format=json&jscmd=details`,
    );
    const d = res?.[key]?.details;
    if (!d) return [];
    const type = guessBookType(opts.type, {
      publishers: d.publishers,
      subjects: (d.subjects ?? []).map((x) => (typeof x === 'string' ? x : x.name)),
    });
    const olWork = workId(d.works?.[0]?.key);
    const title = d.subtitle ? `${d.title}: ${d.subtitle}` : d.title;
    const img = cover(d.covers?.[0]);
    const edId = d.key.replace('/books/', '');
    return [
      {
        source: 'openlibrary',
        sourceId: olWork ?? edId,
        url: `${BASE}${d.key}`,
        work: {
          type,
          title,
          year: yearOf(d.publish_date),
          creators: (d.authors ?? []).map((a) => a.name),
          coverUrl: img,
          externalIds: ids({ openlibrary_work: olWork }),
        },
        edition: compact({
          format: bookFormat(type, d.physical_format),
          barcode: isbn,
          publisher: d.publishers?.[0] ?? null,
          releaseDate: isoDate(d.publish_date),
          coverUrl: img,
          externalIds: { openlibrary_edition: edId, isbn },
          details: compact({
            ...isbnDetails(type, d.isbn_13?.[0] ?? (isbn.length === 13 ? isbn : undefined), d.isbn_10?.[0]),
            pageCount: d.number_of_pages,
            ...(type === 'manga' && d.series?.[0] ? { series: d.series[0] } : {}),
          }),
        }),
      },
    ];
  },

  async search(ctx, query, opts) {
    const type = bookType(opts.type);
    const params = new URLSearchParams({
      q: query,
      limit: String(opts.limit ?? 10),
      fields: 'key,title,author_name,first_publish_year,cover_i',
    });
    const res = await ctx.http.json<{ docs: SearchDoc[] }>('openlibrary', `${BASE}/search.json?${params}`);
    return (res?.docs ?? []).map(
      (d): Candidate => ({
        source: 'openlibrary',
        sourceId: workId(d.key)!,
        url: `${BASE}${d.key}`,
        work: {
          type,
          title: d.title,
          year: d.first_publish_year ?? null,
          creators: d.author_name ?? [],
          coverUrl: cover(d.cover_i),
          externalIds: { openlibrary_work: workId(d.key)! },
        },
        edition: null,
      }),
    );
  },

  async getById(ctx, id) {
    if (!/^OL\d+W$/.test(id)) return null;
    const w = await ctx.http.json<WorkJson>('openlibrary', `${BASE}/works/${id}.json`);
    if (!w) return null;
    const description = typeof w.description === 'string' ? w.description : w.description?.value;
    return {
      source: 'openlibrary',
      sourceId: id,
      url: `${BASE}/works/${id}`,
      work: {
        type: 'book',
        title: w.title,
        year: yearOf(w.first_publish_date),
        creators: [],
        coverUrl: cover(w.covers?.[0]),
        externalIds: { openlibrary_work: id },
        metadata: description ? { description } : null,
      },
      edition: null,
    };
  },
};
