/** Normalizes a scanned or typed barcode: digits (and X for ISBN-10) only. */
export function normalizeBarcode(code: string): string {
  return code.replace(/[^0-9Xx]/g, '').toUpperCase();
}
