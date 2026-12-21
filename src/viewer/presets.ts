// Brightness/contrast presets, as window centre (level) and width in Hounsfield-style units.

import type { Volume } from '../volume';

export interface Preset {
  id: string;
  label: string;
  center: number;
  width: number;
}

/** Tuned on cone-beam scans, whose values are only roughly Hounsfield units. */
const FIXED: Preset[] = [
  { id: 'bone', label: 'Bone', center: 700, width: 3000 },
  { id: 'teeth', label: 'Teeth', center: 1600, width: 3200 },
  { id: 'soft', label: 'Soft tissue', center: 100, width: 1200 },
];

/** A window spanning the bulk of the scan's values, from a sparse sample of voxels. */
export function autoWindow(vol: Volume): [number, number] {
  const d = vol.data;
  const step = Math.max(1, Math.floor(d.length / 400_000));
  const sample = new Int16Array(Math.ceil(d.length / step));
  let n = 0;
  for (let i = 0; i < d.length; i += step) sample[n++] = d[i];
  const s = sample.subarray(0, n).sort();
  const lo = s[Math.floor(n * 0.02)];
  const hi = s[Math.floor(n * 0.998)];
  const width = Math.max(1, hi - lo);
  return [Math.round(lo + width / 2), width];
}

export function buildPresets(fileWindow: [number, number] | null): Preset[] {
  const list: Preset[] = [];
  if (fileWindow) list.push({ id: 'file', label: 'Scanner default', center: fileWindow[0], width: fileWindow[1] });
  list.push(...FIXED);
  return list;
}
