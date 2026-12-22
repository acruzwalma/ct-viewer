// DICOM header reading and pixel decoding. Runs inside the loader workers.

import * as dicomParser from 'dicom-parser';
import { decodeLosslessJpeg } from './jpegLossless';
import { compressionName, isJpegLossless, isUncompressed } from './transferSyntax';

export interface SliceHeader {
  transferSyntax: string;
  seriesUID: string;
  seriesNumber: number;
  seriesDescription: string;
  modality: string;
  rows: number;
  cols: number;
  frames: number;
  bitsAllocated: number;
  bitsStored: number;
  signed: boolean;
  samplesPerPixel: number;
  slope: number;
  intercept: number;
  /** Distance between row centres (mm), i.e. spacing along the image's vertical axis. */
  rowSpacing: number;
  /** Distance between column centres (mm), i.e. spacing along the image's horizontal axis. */
  colSpacing: number;
  sliceThickness: number;
  spacingBetweenSlices: number;
  position: [number, number, number] | null;
  orientation: number[] | null;
  instanceNumber: number;
  windowCenter: number | null;
  windowWidth: number | null;
  patientName: string;
  patientId: string;
  patientBirthDate: string;
  studyDate: string;
  studyDescription: string;
  manufacturer: string;
  model: string;
  protocol: string;
  kvp: number;
}

const PIXEL_DATA = 'x7fe00010';

function hasPreamble(bytes: Uint8Array): boolean {
  return bytes.length > 132 && bytes[128] === 0x44 && bytes[129] === 0x49 && bytes[130] === 0x43 && bytes[131] === 0x4d;
}

function num(ds: dicomParser.DataSet, tag: string, index = 0, fallback = NaN): number {
  const v = ds.floatString(tag, index);
  return v === undefined || Number.isNaN(v) ? fallback : v;
}

function str(ds: dicomParser.DataSet, tag: string): string {
  return (ds.string(tag) ?? '').trim();
}

function vector(ds: dicomParser.DataSet, tag: string, n: number): number[] | null {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const v = ds.floatString(tag, i);
    if (v === undefined || Number.isNaN(v)) return null;
    out.push(v);
  }
  return out;
}

function parse(bytes: Uint8Array, stopAtPixels: boolean): dicomParser.DataSet | null {
  try {
    return dicomParser.parseDicom(bytes, stopAtPixels ? { untilTag: PIXEL_DATA } : undefined);
  } catch (e) {
    // dicom-parser attaches whatever it managed to read before failing.
    const partial = (e as { dataSet?: dicomParser.DataSet }).dataSet;
    return partial ?? null;
  }
}

/**
 * Returns the header, `null` for files that are not CT-style images, or `'more'` when the
 * buffer was only the head of the file and did not reach the pixel data.
 */
export function readHeader(buffer: ArrayBuffer, complete: boolean): SliceHeader | null | 'more' {
  const bytes = new Uint8Array(buffer);
  if (!hasPreamble(bytes)) return null;
  const ds = parse(bytes, true);
  if (!ds) return complete ? null : 'more';
  if (!ds.elements[PIXEL_DATA]) return complete ? null : 'more';

  const rows = ds.uint16('x00280010') ?? 0;
  const cols = ds.uint16('x00280011') ?? 0;
  if (!rows || !cols) return null;

  const position = vector(ds, 'x00200032', 3) as [number, number, number] | null;
  return {
    transferSyntax: str(ds, 'x00020010') || '1.2.840.10008.1.2',
    seriesUID: str(ds, 'x0020000e'),
    seriesNumber: num(ds, 'x00200011', 0, 0),
    seriesDescription: str(ds, 'x0008103e'),
    modality: str(ds, 'x00080060'),
    rows,
    cols,
    frames: num(ds, 'x00280008', 0, 1),
    bitsAllocated: ds.uint16('x00280100') ?? 16,
    bitsStored: ds.uint16('x00280101') ?? 16,
    signed: (ds.uint16('x00280103') ?? 0) === 1,
    samplesPerPixel: ds.uint16('x00280002') ?? 1,
    slope: num(ds, 'x00281053', 0, 1) || 1,
    intercept: num(ds, 'x00281052', 0, 0),
    rowSpacing: num(ds, 'x00280030', 0, 0),
    colSpacing: num(ds, 'x00280030', 1, 0),
    sliceThickness: num(ds, 'x00180050', 0, 0),
    spacingBetweenSlices: num(ds, 'x00180088', 0, 0),
    position,
    orientation: vector(ds, 'x00200037', 6),
    instanceNumber: num(ds, 'x00200013', 0, 0),
    windowCenter: num(ds, 'x00281050', 0, NaN),
    windowWidth: num(ds, 'x00281051', 0, NaN),
    patientName: str(ds, 'x00100010'),
    patientId: str(ds, 'x00100020'),
    patientBirthDate: str(ds, 'x00100030'),
    studyDate: str(ds, 'x00080020'),
    studyDescription: str(ds, 'x00081030'),
    manufacturer: str(ds, 'x00080070'),
    model: str(ds, 'x00081090'),
    protocol: str(ds, 'x00181030'),
    kvp: num(ds, 'x00180060', 0, 0),
  };
}

/**
 * Decodes one slice to rescaled values (Hounsfield-style units) as 16-bit signed integers.
 * With `half`, the slice is averaged 2x2 in-plane.
 */
export function decodeSlice(buffer: ArrayBuffer, half: boolean): Int16Array {
  const bytes = new Uint8Array(buffer);
  let ds = parse(bytes, true);
  let px = ds?.elements[PIXEL_DATA];
  if (!ds || !px) throw new Error('No image data in file.');

  const ts = str(ds, 'x00020010') || '1.2.840.10008.1.2';
  // JPEG Lossless: the image is wrapped in fragments, which are only listed when the whole file is read.
  let unpacked: Uint16Array | null = null;
  if (isJpegLossless(ts)) {
    ds = parse(bytes, false);
    px = ds?.elements[PIXEL_DATA];
    if (!ds || !px?.fragments?.length) throw new Error('No image data in file.');
    const frame = dicomParser.readEncapsulatedPixelDataFromFragments(ds, px, 0, px.fragments.length);
    unpacked = decodeLosslessJpeg(frame).samples;
  } else if (!isUncompressed(ts) || px.hadUndefinedLength || px.length === 0xffffffff) {
    throw new Error(`Compressed scans (${compressionName(ts)}) are not supported yet.`);
  }

  const rows = ds.uint16('x00280010') ?? 0;
  const cols = ds.uint16('x00280011') ?? 0;
  const bitsAllocated = ds.uint16('x00280100') ?? 16;
  const bitsStored = ds.uint16('x00280101') ?? bitsAllocated;
  const signed = (ds.uint16('x00280103') ?? 0) === 1;
  const slope = num(ds, 'x00281053', 0, 1) || 1;
  const intercept = num(ds, 'x00281052', 0, 0);
  const n = rows * cols;
  const out = new Int16Array(n);

  if (unpacked && unpacked.length < n) throw new Error('Image data is truncated.');
  if (bitsAllocated === 16 || (unpacked && bitsAllocated === 8)) {
    let src: Uint16Array;
    if (unpacked) src = unpacked;
    else {
      if (px.dataOffset + n * 2 > bytes.length) throw new Error('Image data is truncated.');
      const start = bytes.byteOffset + px.dataOffset;
      // Typed-array views need even alignment; copy only when the header length is odd.
      src = start % 2 === 0 ? new Uint16Array(bytes.buffer, start, n) : new Uint16Array(bytes.buffer.slice(start, start + n * 2));
    }
    if (ts === '1.2.840.10008.1.2.2') {
      for (let i = 0; i < n; i++) src[i] = ((src[i] & 0xff) << 8) | (src[i] >> 8);
    }
    const mask = bitsStored >= 16 ? 0xffff : (1 << bitsStored) - 1;
    const signBit = 1 << (bitsStored - 1);
    const range = 1 << bitsStored;
    const simple = slope === 1 && Number.isInteger(intercept);
    for (let i = 0; i < n; i++) {
      let v = src[i] & mask;
      if (signed && v & signBit) v -= range;
      v = simple ? v + intercept : Math.round(v * slope + intercept);
      out[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
    }
  } else if (bitsAllocated === 8) {
    if (px.dataOffset + n > bytes.length) throw new Error('Image data is truncated.');
    for (let i = 0; i < n; i++) out[i] = Math.round(bytes[px.dataOffset + i] * slope + intercept);
  } else {
    throw new Error(`${bitsAllocated}-bit images are not supported.`);
  }

  if (!half) return out;

  const hc = cols >> 1;
  const hr = rows >> 1;
  const small = new Int16Array(hc * hr);
  for (let y = 0; y < hr; y++) {
    const r0 = 2 * y * cols;
    const r1 = r0 + cols;
    for (let x = 0; x < hc; x++) {
      const c = 2 * x;
      small[y * hc + x] = (out[r0 + c] + out[r0 + c + 1] + out[r1 + c] + out[r1 + c + 1]) >> 2;
    }
  }
  return small;
}
