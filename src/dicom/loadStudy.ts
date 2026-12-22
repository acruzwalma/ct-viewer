// Two-pass loading: a quick header scan to find the series and their geometry, then the
// pixel data read straight into the volume so slices appear while loading continues.

import type { SliceHeader } from './parse';
import { canDecode, compressionName } from './transferSyntax';
import { Cancelled, WorkerPool } from './pool';
import type { FileSource } from './sources';
import { cross, dot, type Vec3, type Volume } from '../volume';

export interface SliceRef {
  src: FileSource;
  header: SliceHeader;
  /** Position along the slice normal (mm). */
  location: number;
}

export interface Series {
  key: string;
  label: string;
  slices: SliceRef[];
  header: SliceHeader;
}

export interface Study {
  series: Series[];
  /** Files that were not readable images. */
  skipped: number;
}

export interface LoadedSeries {
  volume: Volume;
  series: Series;
  warnings: string[];
  /** Resolves once every slice is in; rejects with `Cancelled` if another load took over. */
  done: Promise<void>;
}

function normalOf(h: SliceHeader): Vec3 {
  const o = h.orientation;
  if (!o) return [0, 0, 1];
  return cross([o[0], o[1], o[2]], [o[3], o[4], o[5]]);
}

function orientationKey(h: SliceHeader): string {
  return h.orientation ? h.orientation.map((v) => v.toFixed(2)).join(',') : 'none';
}

export async function scanStudy(
  sources: FileSource[],
  pool: WorkerPool,
  onProgress: (done: number, total: number) => void,
): Promise<Study> {
  let done = 0;
  let skipped = 0;
  const groups = new Map<string, SliceRef[]>();

  const BATCH = 24;
  const batches: FileSource[][] = [];
  for (let i = 0; i < sources.length; i += BATCH) batches.push(sources.slice(i, i + BATCH));
  await Promise.all(
    batches.map(async (batch) => {
      let headers: (SliceHeader | null)[] = [];
      try {
        headers = await pool.headers(batch);
      } catch (e) {
        if (e instanceof Cancelled) throw e;
      }
      done += batch.length;
      onProgress(done, sources.length);
      batch.forEach((src, i) => {
        const header = headers[i] ?? null;
        if (!header || header.samplesPerPixel !== 1 || header.frames > 1) {
          skipped++;
          return;
        }
        const key = [header.seriesUID, header.rows, header.cols, orientationKey(header)].join('|');
        const location = header.position ? dot(header.position, normalOf(header)) : header.instanceNumber;
        let list = groups.get(key);
        if (!list) groups.set(key, (list = []));
        list.push({ src, header, location });
      });
    }),
  );

  const series: Series[] = [];
  for (const [key, slices] of groups) {
    slices.sort((a, b) => a.location - b.location || a.header.instanceNumber - b.header.instanceNumber);
    const h = slices[0].header;
    const name = h.seriesDescription || (h.seriesNumber ? `Series ${h.seriesNumber}` : 'Series');
    series.push({ key, slices, header: h, label: `${name} · ${slices.length} × ${h.cols}×${h.rows}` });
  }
  // A real volume has many slices; scouts and screenshots have one or two.
  series.sort((a, b) => b.slices.length - a.slices.length);
  return { series, skipped };
}

function lowMemoryDevice(): boolean {
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (mem !== undefined && mem <= 4) return true;
  const ua = navigator.userAgent;
  const iPadOS = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  return /iPad|iPhone|Android/.test(ua) || iPadOS;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export interface LoadOptions {
  /** Force half resolution on or off; by default it is chosen from the device and scan size. */
  half?: boolean;
  onProgress: (done: number, total: number) => void;
  /** Called as slices land, with the range of volume slices (k) that changed. */
  onSlice: (k: number) => void;
}

const HALF_ABOVE_BYTES = 300 * 1024 * 1024;

export function loadSeries(series: Series, pool: WorkerPool, opts: LoadOptions): LoadedSeries {
  const warnings: string[] = [];
  const h = series.header;

  if (!canDecode(h.transferSyntax)) {
    throw new Error(
      `This scan is stored with ${compressionName(h.transferSyntax)} compression, which this viewer cannot open yet. ` +
        'Re-export it as uncompressed or JPEG Lossless DICOM.',
    );
  }

  // Drop repeated positions (the same slice exported twice).
  let slices = series.slices;
  if (h.position) {
    slices = slices.filter((s, i) => i === 0 || Math.abs(s.location - slices[i - 1].location) > 1e-3);
  }
  if (slices.length < 2) throw new Error('This series has only one slice, so there is no volume to show.');

  let sliceSpacing: number;
  if (h.position) {
    const gaps = slices.slice(1).map((s, i) => s.location - slices[i].location);
    sliceSpacing = median(gaps);
    const worst = Math.max(...gaps.map((g) => Math.abs(g - sliceSpacing)));
    if (worst > 0.1 * sliceSpacing) {
      warnings.push('Slice spacing is uneven (slices may be missing), so distances along the scan axis may be off.');
    }
  } else {
    sliceSpacing = h.spacingBetweenSlices || h.sliceThickness || 1;
    warnings.push('The files carry no slice positions; slice order and spacing were taken from the image numbers.');
  }

  const colSpacing = h.colSpacing || h.rowSpacing || 1;
  const rowSpacing = h.rowSpacing || h.colSpacing || 1;
  if (!h.rowSpacing) warnings.push('The files carry no pixel size; 1 mm was assumed.');

  const o = h.orientation;
  const iAxis: Vec3 = o ? [o[0], o[1], o[2]] : [1, 0, 0];
  const jAxis: Vec3 = o ? [o[3], o[4], o[5]] : [0, 1, 0];
  const kAxis = cross(iAxis, jAxis);
  if (!o) warnings.push('The files carry no orientation; a standard axial scan was assumed.');

  const fullBytes = h.cols * h.rows * slices.length * 2;
  let half = opts.half ?? (lowMemoryDevice() && fullBytes > HALF_ABOVE_BYTES);

  const allocate = (useHalf: boolean) => {
    const dims: Vec3 = useHalf
      ? [h.cols >> 1, h.rows >> 1, Math.ceil(slices.length / 2)]
      : [h.cols, h.rows, slices.length];
    return { dims, data: new Int16Array(dims[0] * dims[1] * dims[2]) };
  };

  let alloc: ReturnType<typeof allocate>;
  try {
    alloc = allocate(half);
  } catch {
    if (half) throw new Error('This scan is too large for this device’s memory.');
    half = true;
    try {
      alloc = allocate(true);
    } catch {
      throw new Error('This scan is too large for this device’s memory.');
    }
  }
  if (half) warnings.push('Shown at half resolution to fit this device’s memory.');

  // Unloaded voxels read as far below air so they stay black in every window. (Writing through
  // the whole volume once here is also what makes copying the slices in quick: measured without
  // it, the copies took six times as long, each being the first to touch its memory.)
  alloc.data.fill(-2000);

  const f = half ? 2 : 1;
  const p0: Vec3 = slices[0].header.position ?? [0, 0, 0];
  // At half resolution each voxel covers a 2x2x2 block, so its centre sits half an original voxel in.
  const shift = half ? 0.5 : 0;
  const origin: Vec3 = [0, 1, 2].map(
    (a) => p0[a] + shift * (iAxis[a] * colSpacing + jAxis[a] * rowSpacing + kAxis[a] * sliceSpacing),
  ) as Vec3;

  const volume: Volume = {
    dims: alloc.dims,
    spacing: [colSpacing * f, rowSpacing * f, sliceSpacing * f],
    data: alloc.data,
    origin,
    axes: [iAxis, jAxis, kAxis],
    orientationKnown: !!o,
    downsample: half ? 2 : 1,
  };

  const sliceLen = alloc.dims[0] * alloc.dims[1];
  const filled = new Uint8Array(alloc.dims[2]);
  let loaded = 0;

  // In the order the slices lie in: nothing is shown until all are in, and reading files in
  // their own order is what a spinning disk or a network share does fastest.
  const order = slices.map((_, i) => i);

  const done = Promise.all(
    order.map(async (s) => {
      const px = await pool.pixels(slices[s].src, half);
      if (px.length !== sliceLen) throw new Error('Slices in this series have different sizes.');
      const k = half ? s >> 1 : s;
      const at = k * sliceLen;
      if (!half || filled[k] === 0) {
        volume.data.set(px, at);
      } else {
        const d = volume.data;
        for (let i = 0; i < sliceLen; i++) d[at + i] = (d[at + i] + px[i]) >> 1;
      }
      filled[k]++;
      opts.onSlice(k);
      opts.onProgress(++loaded, slices.length);
    }),
  ).then(() => undefined);

  return { volume, series, warnings, done };
}
