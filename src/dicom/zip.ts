// Minimal zip reader that works on a Blob without loading the whole archive:
// it reads the central directory, then inflates one entry at a time.

export interface ZipEntry {
  name: string;
  method: number; // 0 = stored, 8 = deflate
  compSize: number;
  size: number;
  headerOffset: number;
}

const EOCD_SIG = 0x06054b50;
const EOCD64_LOCATOR_SIG = 0x07064b50;
const EOCD64_SIG = 0x06064b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

async function view(blob: Blob, start: number, end: number): Promise<DataView> {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

function u64(dv: DataView, at: number): number {
  return Number(dv.getBigUint64(at, true));
}

export async function isZip(blob: Blob): Promise<boolean> {
  if (blob.size < 22) return false;
  const dv = await view(blob, 0, 4);
  return dv.getUint32(0, true) === LOCAL_SIG;
}

export async function listZip(blob: Blob): Promise<ZipEntry[]> {
  const tailLen = Math.min(blob.size, 65557);
  const tailStart = blob.size - tailLen;
  const tail = await view(blob, tailStart, blob.size);

  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('This zip file could not be read (no directory found).');

  let count = tail.getUint16(eocd + 10, true);
  let cdSize = tail.getUint32(eocd + 12, true);
  let cdOffset = tail.getUint32(eocd + 16, true);

  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || tail.getUint32(loc, true) !== EOCD64_LOCATOR_SIG) {
      throw new Error('This zip file could not be read (incomplete zip64 directory).');
    }
    const at = u64(tail, loc + 8);
    const rec = await view(blob, at, at + 56);
    if (rec.getUint32(0, true) !== EOCD64_SIG) {
      throw new Error('This zip file could not be read (bad zip64 directory).');
    }
    count = u64(rec, 32);
    cdSize = u64(rec, 40);
    cdOffset = u64(rec, 48);
  }

  const cd = await view(blob, cdOffset, cdOffset + cdSize);
  const bytes = new Uint8Array(cd.buffer);
  const decoder = new TextDecoder('utf-8');
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let n = 0; n < count && p + 46 <= cd.byteLength; n++) {
    if (cd.getUint32(p, true) !== CENTRAL_SIG) break;
    const flags = cd.getUint16(p + 8, true);
    const method = cd.getUint16(p + 10, true);
    let compSize = cd.getUint32(p + 20, true);
    let size = cd.getUint32(p + 24, true);
    const nameLen = cd.getUint16(p + 28, true);
    const extraLen = cd.getUint16(p + 30, true);
    const commentLen = cd.getUint16(p + 32, true);
    let headerOffset = cd.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));

    // zip64 extended information: only the fields that overflowed are present, in this order.
    let x = p + 46 + nameLen;
    const extraEnd = x + extraLen;
    while (x + 4 <= extraEnd) {
      const id = cd.getUint16(x, true);
      const len = cd.getUint16(x + 2, true);
      if (id === 0x0001) {
        let q = x + 4;
        if (size === 0xffffffff) { size = u64(cd, q); q += 8; }
        if (compSize === 0xffffffff) { compSize = u64(cd, q); q += 8; }
        if (headerOffset === 0xffffffff) { headerOffset = u64(cd, q); q += 8; }
      }
      x += 4 + len;
    }

    p = extraEnd + commentLen;
    if (name.endsWith('/')) continue;
    if (flags & 1) throw new Error('This zip file is password protected.');
    if (method !== 0 && method !== 8) continue;
    entries.push({ name, method, compSize, size, headerOffset });
  }
  return entries;
}

/** Read an entry's bytes. With maxBytes, stops inflating early and returns only the head. */
export async function readZipEntry(
  blob: Blob,
  entry: Pick<ZipEntry, 'method' | 'compSize' | 'headerOffset'>,
  maxBytes?: number,
): Promise<ArrayBuffer> {
  const head = await view(blob, entry.headerOffset, entry.headerOffset + 30);
  if (head.getUint32(0, true) !== LOCAL_SIG) throw new Error('Corrupt zip entry.');
  const start = entry.headerOffset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const data = blob.slice(start, start + entry.compSize);

  if (entry.method === 0) {
    return (maxBytes ? data.slice(0, maxBytes) : data).arrayBuffer();
  }

  const stream = data.stream().pipeThrough(new DecompressionStream('deflate-raw'));
  if (!maxBytes) return new Response(stream).arrayBuffer();

  const reader = stream.getReader();
  const out = new Uint8Array(maxBytes);
  let got = 0;
  while (got < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    const take = Math.min(value.length, maxBytes - got);
    out.set(value.subarray(0, take), got);
    got += take;
  }
  reader.cancel().catch(() => {});
  return out.buffer.slice(0, got);
}
