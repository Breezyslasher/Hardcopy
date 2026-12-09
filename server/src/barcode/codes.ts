/** Barcode classification and check-digit validation (UPC-A, EAN-13, EAN-8, ISBN-10/13). */

export type BarcodeKind = 'isbn13' | 'isbn10' | 'ean13' | 'upca' | 'ean8' | 'unknown';
export type GameRegion = 'NTSC-U' | 'NTSC-J' | 'PAL';

export interface BarcodeInfo {
  /** Digits only (and X for ISBN-10). */
  normalized: string;
  kind: BarcodeKind;
  /** Check digit is correct. Unknown kinds are never valid. */
  valid: boolean;
  /** ISBN-13 form for ISBNs (ISBN-10s are converted). */
  isbn13: string | null;
  /** Equivalent spellings to try against the local cache (UPC-A <-> EAN-13 with leading 0). */
  variants: string[];
  /** Region guessed from the GS1 country prefix; only meaningful for games. */
  regionHint: GameRegion | null;
  /** 5-digit add-on printed beside periodical barcodes (comics: issue, cover, printing), when scanned. */
  addon: string | null;
}

/** UPC company prefixes of comic publishers (DC, Marvel, Image, Dark Horse, IDW, BOOM!, Dynamite). */
const COMIC_UPC_PREFIXES = ['761941', '759606', '709853', '761568', '827714', '844284', '725130'];

/** A periodical code: a UPC-A with its add-on, or a UPC-A from a known comic publisher. */
export function looksLikeComic(info: BarcodeInfo): boolean {
  if (info.kind !== 'upca') return false;
  return !!info.addon || COMIC_UPC_PREFIXES.some((p) => info.normalized.startsWith(p));
}

export function normalize(code: string): string {
  return code.replace(/[^0-9Xx]/g, '').toUpperCase();
}

function gtinCheck(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  const body = digits.slice(0, -1);
  let sum = 0;
  // Weights alternate 3,1 starting from the digit next to the check digit.
  for (let i = 0; i < body.length; i++) {
    const d = Number(body[body.length - 1 - i]);
    sum += i % 2 === 0 ? d * 3 : d;
  }
  return (10 - (sum % 10)) % 10 === Number(digits[digits.length - 1]);
}

function isbn10Check(code: string): boolean {
  if (!/^\d{9}[\dX]$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += (code[i] === 'X' ? 10 : Number(code[i])) * (10 - i);
  return sum % 11 === 0;
}

export function isbn10to13(isbn10: string): string {
  const body = '978' + isbn10.slice(0, 9);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 === 0 ? 1 : 3);
  return body + String((10 - (sum % 10)) % 10);
}

/** GS1 prefix ranges, coarse: enough to pre-fill a game's region. */
function regionFromEan13(ean: string): GameRegion | null {
  const p = Number(ean.slice(0, 3));
  if (p <= 139) return 'NTSC-U';
  if (p >= 450 && p <= 459) return 'NTSC-J';
  if (p >= 490 && p <= 499) return 'NTSC-J';
  // Europe (300-569 except Japan ranges), plus Australia/NZ (930-942)
  if ((p >= 300 && p <= 569) || (p >= 930 && p <= 942) || (p >= 640 && p <= 649) || (p >= 700 && p <= 709) || (p >= 730 && p <= 789) || (p >= 800 && p <= 849) || (p >= 870 && p <= 879) || (p >= 900 && p <= 919)) {
    return 'PAL';
  }
  return null;
}

export function classify(code: string): BarcodeInfo {
  const n = normalize(code);
  const base: Pick<BarcodeInfo, 'normalized' | 'isbn13' | 'variants' | 'regionHint' | 'addon'> = {
    normalized: n,
    isbn13: null,
    variants: [n],
    regionHint: null,
    addon: null,
  };
  if (n.length === 13 && /^\d+$/.test(n)) {
    const valid = gtinCheck(n);
    if (/^97[89]/.test(n)) return { ...base, kind: 'isbn13', valid, isbn13: n, variants: [n] };
    const variants = n.startsWith('0') ? [n, n.slice(1)] : [n];
    return { ...base, kind: 'ean13', valid, variants, regionHint: regionFromEan13(n) };
  }
  // UPC-A + 5-digit add-on (comics, magazines): the full code is one issue.
  if (n.length === 17 && /^\d+$/.test(n)) {
    return { ...base, kind: 'upca', valid: gtinCheck(n.slice(0, 12)), addon: n.slice(12), regionHint: regionFromEan13('0' + n.slice(0, 12)) };
  }
  if (n.length === 12 && /^\d+$/.test(n)) {
    return { ...base, kind: 'upca', valid: gtinCheck(n), variants: [n, '0' + n], regionHint: regionFromEan13('0' + n) };
  }
  if (n.length === 10 && isbn10Check(n)) {
    const isbn13 = isbn10to13(n);
    return { ...base, kind: 'isbn10', valid: true, isbn13, variants: [n, isbn13] };
  }
  if (n.length === 8 && /^\d+$/.test(n)) return { ...base, kind: 'ean8', valid: gtinCheck(n) };
  return { ...base, kind: 'unknown', valid: false };
}
