/** Expands an 8-digit UPC-E (number system 0 or 1) to its 12-digit UPC-A form. */
export function upcEtoA(upce: string): string | null {
  if (!/^[01]\d{7}$/.test(upce)) return null;
  const ns = upce[0]!;
  const d = upce.slice(1, 7);
  const check = upce[7]!;
  const last = d[5]!;
  let body: string;
  if ('012'.includes(last)) body = d.slice(0, 2) + last + '0000' + d.slice(2, 5);
  else if (last === '3') body = d.slice(0, 3) + '00000' + d.slice(3, 5);
  else if (last === '4') body = d.slice(0, 4) + '00000' + d[4];
  else body = d.slice(0, 5) + '0000' + last;
  return ns + body + check;
}

/** Normalizes a decoded value: UPC-E is expanded so the server sees the UPC-A printed on the box. */
export function normalizeScan(raw: string, format?: string): string {
  const digits = raw.replace(/[^0-9Xx]/g, '');
  if ((format === 'upc_e' || format === 'UPC_E') && digits.length === 8) return upcEtoA(digits) ?? digits;
  return digits;
}
