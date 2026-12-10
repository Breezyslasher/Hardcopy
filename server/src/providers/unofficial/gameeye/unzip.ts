import { createReadStream, createWriteStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/**
 * Extracts one entry of a zip file to `outPath`, streaming. Enough for GameEye's
 * database archives (one stored or deflated file, under 4 GB, no zip64), so no
 * zip library is needed.
 */
export async function extractZipEntry(zipPath: string, entryName: string, outPath: string): Promise<void> {
  const fh = await open(zipPath, 'r');
  let dataStart: number;
  let compSize: number;
  let method: number;
  try {
    const { size } = await fh.stat();
    const tailLen = Math.min(size, 22 + 0xffff);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error('not a zip file');
    const entries = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOffset);

    let found: { method: number; compSize: number; offset: number } | null = null;
    for (let p = 0, n = 0; n < entries && p + 46 <= cd.length; n++) {
      if (cd.readUInt32LE(p) !== CENTRAL) throw new Error('bad zip central directory');
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
      if (name === entryName) {
        found = { method: cd.readUInt16LE(p + 10), compSize: cd.readUInt32LE(p + 20), offset: cd.readUInt32LE(p + 42) };
        break;
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    if (!found) throw new Error(`${entryName} not found in archive`);
    if (found.method !== 0 && found.method !== 8) throw new Error(`unsupported zip compression method ${found.method}`);

    const local = Buffer.alloc(30);
    await fh.read(local, 0, 30, found.offset);
    if (local.readUInt32LE(0) !== LOCAL) throw new Error('bad zip local header');
    dataStart = found.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
    compSize = found.compSize;
    method = found.method;
  } finally {
    await fh.close();
  }

  const input = createReadStream(zipPath, { start: dataStart, end: dataStart + compSize - 1 });
  const output = createWriteStream(outPath);
  if (method === 8) await pipeline(input, createInflateRaw(), output);
  else await pipeline(input, output);
}
