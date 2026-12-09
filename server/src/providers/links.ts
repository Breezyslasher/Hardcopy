/**
 * A pasted link to an item on a metadata source, turned into that provider's id so the
 * item can be fetched directly instead of searched for.
 */
export interface SourceLink {
  provider: string;
  id: string;
}

const PATTERNS: [RegExp, string, (m: RegExpMatchArray) => string][] = [
  // https://musicbrainz.org/release/81ee3dad-1eb4-4094-91cb-8253245def44
  [/^(?:[\w-]+\.)?musicbrainz\.org\/release\/([0-9a-f-]{36})\b/i, 'musicbrainz', (m) => m[1]!.toLowerCase()],
  // https://www.discogs.com/release/1234567-Artist-Title, also with a language prefix (/de/release/…)
  [/^(?:www\.)?discogs\.com\/(?:[a-z]{2}\/)?release\/(\d+)/i, 'discogs', (m) => m[1]!],
  // https://www.themoviedb.org/movie/603-the-matrix, /tv/1396-breaking-bad
  [/^(?:www\.)?themoviedb\.org\/(movie|tv)\/(\d+)/i, 'tmdb', (m) => `${m[1]!.toLowerCase()}/${m[2]}`],
  // https://www.blu-ray.com/movies/Title-4K-Blu-ray/292578/ (Blu-ray and 4K, category 7) and
  // https://www.blu-ray.com/dvd/Title-DVD/13783/ (category 21): the provider's "productid/categoryid".
  [/^(?:www\.|m\.)?blu-ray\.com\/(movies|dvd)\/[^/]+\/(\d+)/i, 'bluray_com', (m) => `${m[2]}/${m[1]!.toLowerCase() === 'dvd' ? 21 : 7}`],
  // https://openlibrary.org/works/OL45804W/Title
  [/^(?:www\.)?openlibrary\.org\/works\/(OL\d+W)\b/i, 'openlibrary', (m) => m[1]!.toUpperCase()],
  // https://books.google.com/books?id=abc123 and https://www.google.com/books/edition/_/abc123
  [/^books\.google\.[a-z.]+\/books\?(?:.*&)?id=([\w-]+)/i, 'googlebooks', (m) => m[1]!],
  [/^(?:www\.)?google\.[a-z.]+\/books\/edition\/[^/]*\/([\w-]+)/i, 'googlebooks', (m) => m[1]!],
];

export function parseSourceLink(text: string): SourceLink | null {
  const s = text.trim().replace(/^https?:\/\//i, '');
  if (/\s/.test(s)) return null;
  for (const [re, provider, id] of PATTERNS) {
    const m = s.match(re);
    if (m) return { provider, id: id(m) };
  }
  return null;
}
