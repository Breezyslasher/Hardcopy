import type { MediaType } from '../domain/media.js';

/** Maps a free-text binding ("Paperback", "Hardback"...) onto a format for book-like types. */
export function bookFormat(type: MediaType, binding: string | null | undefined): string | null {
  const b = (binding ?? '').toLowerCase();
  const hard = /hard ?(cover|back)|library binding/.test(b);
  const mass = /mass[- ]market/.test(b);
  const soft = /paper ?back|soft ?cover|trade/.test(b);
  switch (type) {
    case 'manga':
      if (/box/.test(b)) return 'box_set';
      if (/omnibus/.test(b)) return 'omnibus';
      return 'tankobon';
    case 'comic':
      if (/omnibus/.test(b)) return 'omnibus';
      if (hard) return 'hardcover';
      return soft ? 'trade_paperback' : null;
    case 'book':
      if (hard) return 'hardcover';
      if (mass) return 'mass_market';
      if (soft) return 'paperback';
      return null;
    default:
      return null;
  }
}

export const bookTypes = ['book', 'manga', 'comic'] as const;
export function bookType(type: MediaType | undefined): 'book' | 'manga' | 'comic' {
  return type === 'manga' || type === 'comic' ? type : 'book';
}

/** Puts ISBN fields where each type's edition details schema expects them. */
export function isbnDetails(type: 'book' | 'manga' | 'comic', isbn13?: string, isbn10?: string) {
  const d: Record<string, string> = {};
  if (isbn13) d.isbn13 = isbn13;
  if (isbn10 && type === 'book') d.isbn10 = isbn10;
  return d;
}
