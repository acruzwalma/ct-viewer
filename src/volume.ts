// The scan as one block of voxels plus the geometry that ties it to the patient.
// Patient coordinates follow DICOM (LPS): +x = patient left, +y = posterior, +z = superior, in mm.

export type Vec3 = [number, number, number];

export interface Volume {
  /** Voxel counts along the volume's own i (column), j (row), k (slice) axes. */
  dims: Vec3;
  /** Voxel size in mm along i, j, k. */
  spacing: Vec3;
  /** Rescaled values (Hounsfield-style), laid out as i + ni * (j + nj * k). */
  data: Int16Array;
  /** Patient position (mm) of the centre of voxel (0, 0, 0). */
  origin: Vec3;
  /** Unit direction of the i, j, k axes in patient coordinates. */
  axes: [Vec3, Vec3, Vec3];
  /** False when the files carried no orientation and a standard axial scan was assumed. */
  orientationKnown: boolean;
  /** 2 when the scan was halved in every direction to fit in memory. */
  downsample: 1 | 2;
}

export type PaneKind = 'axial' | 'coronal' | 'sagittal';

/** How one of the three standard views maps onto the volume's axes. */
export interface PanePlane {
  kind: PaneKind;
  /** Volume axis shown left-to-right, top-to-bottom, and the one scrolled through. */
  u: 0 | 1 | 2;
  v: 0 | 1 | 2;
  w: 0 | 1 | 2;
  /** True when the display direction runs against the volume axis. */
  flipU: boolean;
  flipV: boolean;
  /** True when scrolling "forward" (wheel down) should decrease the index along w. */
  flipW: boolean;
  /** Edge letters: left, right, top, bottom. */
  labels: [string, string, string, string];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function dominant(v: Vec3): { axis: 0 | 1 | 2; positive: boolean } {
  const a = [Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2])];
  const axis = (a[0] >= a[1] && a[0] >= a[2] ? 0 : a[1] >= a[2] ? 1 : 2) as 0 | 1 | 2;
  return { axis, positive: v[axis] >= 0 };
}

/**
 * Works out which volume axis lies closest to each patient axis, so the three views follow
 * radiological convention (patient right on screen left, anterior up or left, head up)
 * however the scanner happened to store the slices.
 */
export function panePlanes(vol: Volume): PanePlane[] {
  const along: { axis: 0 | 1 | 2; positive: boolean }[] = [];
  const doms = vol.axes.map(dominant);
  const used = new Set(doms.map((d) => d.axis));
  for (let patient = 0; patient < 3; patient++) {
    // Fall back to the identity mapping if the scan is so oblique that two axes collide.
    const idx = used.size === 3 ? doms.findIndex((d) => d.axis === patient) : patient;
    along.push({ axis: idx as 0 | 1 | 2, positive: used.size === 3 ? doms[idx].positive : true });
  }
  const [x, y, z] = along;
  return [
    // Screen right = patient left (+x), screen down = posterior (+y), wheel down = inferior.
    { kind: 'axial', u: x.axis, v: y.axis, w: z.axis, flipU: !x.positive, flipV: !y.positive, flipW: z.positive, labels: ['R', 'L', 'A', 'P'] },
    // Screen right = patient left (+x), screen down = inferior (-z), wheel down = posterior.
    { kind: 'coronal', u: x.axis, v: z.axis, w: y.axis, flipU: !x.positive, flipV: z.positive, flipW: !y.positive, labels: ['R', 'L', 'S', 'I'] },
    // Screen right = posterior (+y), screen down = inferior (-z), wheel down = patient left.
    { kind: 'sagittal', u: y.axis, v: z.axis, w: x.axis, flipU: !y.positive, flipV: z.positive, flipW: !x.positive, labels: ['A', 'P', 'S', 'I'] },
  ];
}

export function voxelToPatient(vol: Volume, i: number, j: number, k: number): Vec3 {
  const [a, b, c] = vol.axes;
  const [si, sj, sk] = vol.spacing;
  return [
    vol.origin[0] + a[0] * i * si + b[0] * j * sj + c[0] * k * sk,
    vol.origin[1] + a[1] * i * si + b[1] * j * sj + c[1] * k * sk,
    vol.origin[2] + a[2] * i * si + b[2] * j * sj + c[2] * k * sk,
  ];
}

export function voxelValue(vol: Volume, i: number, j: number, k: number): number {
  const [ni, nj] = vol.dims;
  return vol.data[i + ni * (j + nj * k)];
}

export interface Slice {
  data: Int16Array;
  width: number;
  height: number;
}

/**
 * Pulls out the slice perpendicular to axis `w` at `index`. The slice's x axis is the lower
 * numbered of the two remaining volume axes and its y axis the higher. Slices along k are a
 * view into the volume (no copy); the other two are copied into `scratch`.
 */
export function extractSlice(vol: Volume, w: 0 | 1 | 2, index: number, scratch: Int16Array | null): Slice {
  const [ni, nj, nk] = vol.dims;
  const d = vol.data;
  if (w === 2) {
    return { data: d.subarray(index * ni * nj, (index + 1) * ni * nj), width: ni, height: nj };
  }
  if (w === 1) {
    const out = scratch && scratch.length === ni * nk ? scratch : new Int16Array(ni * nk);
    for (let k = 0; k < nk; k++) {
      const start = ni * (index + nj * k);
      out.set(d.subarray(start, start + ni), k * ni);
    }
    return { data: out, width: ni, height: nk };
  }
  const out = scratch && scratch.length === nj * nk ? scratch : new Int16Array(nj * nk);
  let o = 0;
  for (let k = 0; k < nk; k++) {
    let p = index + ni * nj * k;
    for (let j = 0; j < nj; j++, p += ni) out[o++] = d[p];
  }
  return { data: out, width: nj, height: nk };
}

export type Bounds = [[number, number], [number, number], [number, number]];

export function fullBounds(vol: Volume): Bounds {
  return [[0, vol.dims[0]], [0, vol.dims[1]], [0, vol.dims[2]]];
}

/**
 * The box (in voxel coordinates, low edge to high edge per axis) that holds the patient
 * rather than the surrounding air, so views can open zoomed to the anatomy. Works on a coarse
 * sample: an Otsu threshold separates air from tissue whatever value scale the scanner uses.
 */
export function contentBounds(vol: Volume): Bounds {
  const [ni, nj, nk] = vol.dims;
  const d = vol.data;
  const step = Math.max(1, Math.round(Math.cbrt((ni * nj * nk) / 4e6)));
  const si = Math.ceil(ni / step);
  const sj = Math.ceil(nj / step);
  const sk = Math.ceil(nk / step);
  const sample = new Int16Array(si * sj * sk);
  const hist = new Float64Array(4096);
  let n = 0;
  for (let k = 0; k < nk; k += step) {
    for (let j = 0; j < nj; j += step) {
      let p = ni * (j + nj * k);
      for (let i = 0; i < ni; i += step, p += step) {
        const v = d[p];
        sample[n++] = v;
        hist[(v + 32768) >> 4]++;
      }
    }
  }

  // Ignore the extreme half percent at each end (padding values, metal) when splitting.
  let lo = 0;
  let hi = 4095;
  for (let acc = 0; lo < 4095 && (acc += hist[lo]) < n * 0.005; lo++);
  for (let acc = 0; hi > 0 && (acc += hist[hi]) < n * 0.005; hi--);
  if (hi <= lo) return fullBounds(vol);

  let total = 0;
  let sumAll = 0;
  for (let b = lo; b <= hi; b++) {
    total += hist[b];
    sumAll += b * hist[b];
  }
  let wB = 0;
  let sumB = 0;
  let best = -1;
  let split = lo;
  for (let b = lo; b < hi; b++) {
    wB += hist[b];
    sumB += b * hist[b];
    const wF = total - wB;
    if (wB === 0 || wF === 0) continue;
    const diff = sumB / wB - (sumAll - sumB) / wF;
    const between = wB * wF * diff * diff;
    if (between > best) {
      best = between;
      split = b;
    }
  }
  const threshold = (split + 1) * 16 - 32768;

  const counts = [new Uint32Array(si), new Uint32Array(sj), new Uint32Array(sk)];
  let q = 0;
  for (let k = 0; k < sk; k++) {
    for (let j = 0; j < sj; j++) {
      for (let i = 0; i < si; i++) {
        if (sample[q++] > threshold) {
          counts[0][i]++;
          counts[1][j]++;
          counts[2][k]++;
        }
      }
    }
  }

  const sizes = [si, sj, sk];
  const out = fullBounds(vol);
  for (let a = 0; a < 3; a++) {
    // A slab counts as anatomy once tissue covers a small share of it, which skips stray specks.
    const need = ((n / sizes[a]) * 0.004) | 0;
    let first = 0;
    let last = sizes[a] - 1;
    while (first < last && counts[a][first] <= need) first++;
    while (last > first && counts[a][last] <= need) last--;
    if (counts[a][first] <= need) continue;
    const margin = 0.03 * (last + 1 - first) * step;
    out[a] = [Math.max(0, first * step - margin), Math.min(vol.dims[a], (last + 1) * step + margin)];
  }
  return out;
}

/**
 * A reduced copy of the slice perpendicular to the i axis, keeping every `step`-th voxel each
 * way. Reading that slice means jumping through the whole scan, so while it is being scrolled
 * a coarse copy is shown first and the full one follows when the movement stops.
 */
export function extractCoarseAlongI(vol: Volume, index: number, step: number, scratch: Int16Array | null): Slice {
  const [ni, nj, nk] = vol.dims;
  const w = Math.floor(nj / step);
  const h = Math.floor(nk / step);
  const out = scratch && scratch.length === w * h ? scratch : new Int16Array(w * h);
  const d = vol.data;
  let o = 0;
  for (let k = 0; k < h; k++) {
    let p = index + ni * nj * (k * step);
    for (let j = 0; j < w; j++, p += ni * step) out[o++] = d[p];
  }
  return { data: out, width: w, height: h };
}
