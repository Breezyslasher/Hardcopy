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

const MANGA_PUBLISHERS =
  /\b(viz|kodansha|yen press|seven seas|vertical( comics| inc)?|tokyopop|square enix|denpa|ghost ship|one peace|shueisha|shogakukan|airship|kaiten|dark horse manga|del rey manga)\b/i;
const COMIC_PUBLISHERS =
  /\b(dc comics|dc books|dc$|marvel|image comics|dark horse|idw|boom!? studios|boom! box|dynamite|oni press|titan comics|valiant|archie comics|fantagraphics|drawn (&|and) quarterly|top shelf|vertigo|wildstorm|aftershock|mad cave|ablaze|humanoids|rebellion|2000 ?ad|skybound|ahoy comics|vault comics)\b/i;

/**
 * Book, comic or manga for an ISBN result. An explicit type from the caller
 * wins; otherwise publisher and subject / category tags decide, so a scanned
 * DC or Viz collection is not filed as a plain book.
 */
export function guessBookType(
  hint: MediaType | undefined,
  info: { publishers?: (string | null | undefined)[]; subjects?: (string | null | undefined)[] },
): 'book' | 'manga' | 'comic' {
  if (hint) return bookType(hint);
  const subjects = (info.subjects ?? []).filter(Boolean).join(' | ').toLowerCase();
  const publishers = (info.publishers ?? []).filter(Boolean).map((p) => p!.trim());
  if (/\bmanga\b/.test(subjects) || publishers.some((p) => MANGA_PUBLISHERS.test(p))) return 'manga';
  if (/\bcomic|graphic novel/.test(subjects) || publishers.some((p) => COMIC_PUBLISHERS.test(p))) return 'comic';
  return 'book';
}
