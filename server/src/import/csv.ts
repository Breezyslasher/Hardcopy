/**
 * Parses CSV text into rows of fields. Handles quoted fields with commas, newlines and
 * doubled quotes, CRLF line ends, a byte-order mark, and the space some exporters put
 * after a comma before a quoted field (`a, "b"`).
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const n = text.length;
  while (i < n) {
    // Start of a field: spaces before an opening quote are dropped.
    let j = i;
    while (j < n && text[j] === ' ') j++;
    let field = '';
    if (text[j] === '"') {
      i = j + 1;
      for (;;) {
        const q = text.indexOf('"', i);
        if (q < 0) {
          field += text.slice(i);
          i = n;
          break;
        }
        field += text.slice(i, q);
        if (text[q + 1] === '"') {
          field += '"';
          i = q + 2;
        } else {
          i = q + 1;
          break;
        }
      }
      // Anything between the closing quote and the next separator is kept.
      while (i < n && text[i] !== ',' && text[i] !== '\n' && text[i] !== '\r') field += text[i++];
    } else {
      while (i < n && text[i] !== ',' && text[i] !== '\n' && text[i] !== '\r') field += text[i++];
    }
    row.push(field);
    if (text[i] === ',') {
      i++;
      if (i === n) row.push('');
      continue;
    }
    if (text[i] === '\r') i++;
    if (text[i] === '\n') i++;
    if (!(row.length === 1 && row[0] === '')) rows.push(row);
    row = [];
  }
  // A last line ending in a comma, with no newline after it.
  if (row.length) rows.push(row);
  return rows;
}

/** CSV rows as objects keyed by the header row. Blank header columns are dropped. */
export function csvRecords(text: string): { header: string[]; records: Record<string, string>[] } {
  const [header = [], ...rows] = parseCsv(text);
  const names = header.map((h) => h.trim());
  return {
    header: names.filter(Boolean),
    records: rows.map((r) => Object.fromEntries(names.map((h, k) => [h, (r[k] ?? '').trim()]).filter(([h]) => h))),
  };
}
