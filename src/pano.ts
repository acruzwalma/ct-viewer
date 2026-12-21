// One-click panoramic: finds the dental arch in the scan and unrolls a curved slab along it
// into a flat image, the way a panoramic radiograph shows the jaws.
//
// Everything here works in a "canonical" grid that always runs patient-left (+X), posterior
// (+Y) and superior (+Z), whatever order and direction the scanner stored its slices in.

import { panePlanes, type Vec3, type Volume } from './volume';

export type SlabPreset = 'thin' | 'standard' | 'thick';

/** Slab thickness in mm at the front teeth and at the rami; it widens smoothly between. */
const SLABS: Record<SlabPreset, [number, number]> = {
  thin: [8, 16],
  standard: [14, 26],
  thick: [22, 34],
};

export interface Panorama {
  data: Int16Array;
  width: number;
  height: number;
  mmPerCol: number;
  mmPerRow: number;
  /** A brightness window suited to the image: [centre, width]. */
  window: [number, number];
  slab: SlabPreset;
  /** The scan voxel at the middle of the slab behind an image position. */
  toVoxel(col: number, row: number): Vec3;
  /** Where a scan voxel falls in the image, and how far (mm) it lies from the slab's middle. */
  fromVoxel(voxel: Vec3): { col: number; row: number; offMm: number };
  /**
   * The slab's centre line and two edges at the height of an axial slice, as flat [u, v] pairs
   * in the axial view's continuous voxel coordinates, for drawing on that view.
   */
  outline(axialSlice: number): { centre: Float32Array; inner: Float32Array; outer: Float32Array };
}

/** How far above and below the bite the image reaches (mm). */
const ABOVE_BITE_MM = 68;
const BELOW_BITE_MM = 58;
/** Edge enhancement, as panoramic machines apply: blur radius (mm) and strength. */
const SHARPEN_MM = 0.6;
const SHARPEN_AMOUNT = 0.6;

/** Unsharp mask in place: adds back a share of the difference from a Gaussian-blurred copy. */
function sharpen(image: Int16Array, width: number, height: number, sigmaX: number, sigmaY: number, amount: number): void {
  const kernel = (sigma: number): Float32Array => {
    const r = Math.max(1, Math.ceil(2.5 * sigma));
    const k = new Float32Array(2 * r + 1);
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += k[i + r] = Math.exp(-0.5 * (i / sigma) ** 2);
    return k.map((v) => v / sum);
  };
  const kx = kernel(sigmaX);
  const ky = kernel(sigmaY);
  const rx = kx.length >> 1;
  const ry = ky.length >> 1;
  const tmp = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let v = 0;
      for (let k = -rx; k <= rx; k++) v += kx[k + rx] * image[row + Math.min(width - 1, Math.max(0, x + k))];
      tmp[row + x] = v;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let blur = 0;
      for (let k = -ry; k <= ry; k++) blur += ky[k + ry] * tmp[Math.min(height - 1, Math.max(0, y + k)) * width + x];
      const i = y * width + x;
      const v = image[i] + amount * (image[i] - blur);
      image[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : Math.round(v);
    }
  }
}

/** The arch as one sample per image column, in millimetres from the canonical grid's corner. */
interface Arch {
  n: number;
  lowerX: Float64Array;
  lowerY: Float64Array;
  upperX: Float64Array;
  upperY: Float64Array;
  normalX: Float64Array;
  normalY: Float64Array;
  /** Height of the bite (mm up the canonical Z axis), where the two jaw curves blend. */
  biteMm: number;
  colMm: number;
  air: number;
}

interface Grid {
  n: [number, number, number];
  sp: [number, number, number];
  /** Linear index of canonical voxel (0, 0, 0) and the index step per canonical axis. */
  base: number;
  step: [number, number, number];
  axes: [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2];
  neg: [boolean, boolean, boolean];
}

function grid(vol: Volume): Grid {
  const axial = panePlanes(vol).find((p) => p.kind === 'axial')!;
  const axes: Grid['axes'] = [axial.u, axial.v, axial.w];
  const neg: Grid['neg'] = [axial.flipU, axial.flipV, !axial.flipW];
  const strides = [1, vol.dims[0], vol.dims[0] * vol.dims[1]];
  let base = 0;
  const step: [number, number, number] = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    const s = strides[axes[a]];
    step[a] = neg[a] ? -s : s;
    if (neg[a]) base += (vol.dims[axes[a]] - 1) * s;
  }
  return {
    n: [vol.dims[axes[0]], vol.dims[axes[1]], vol.dims[axes[2]]],
    sp: [vol.spacing[axes[0]], vol.spacing[axes[1]], vol.spacing[axes[2]]],
    base, step, axes, neg,
  };
}

function smoothstep(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/** Otsu's split of histogram bins lo..hi: the bin boundary that best separates two groups. */
function otsu(hist: Float64Array, lo: number, hi: number): number {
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
  return split;
}

/** The bin below which `fraction` of the counts in bins lo..hi fall. */
function percentileBin(hist: Float64Array, lo: number, hi: number, fraction: number): number {
  let total = 0;
  for (let b = lo; b <= hi; b++) total += hist[b];
  let acc = 0;
  for (let b = lo; b <= hi; b++) {
    acc += hist[b];
    if (acc >= total * fraction) return b;
  }
  return hi;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[s.length >> 1];
}

function medianFilter(a: Float64Array, size: number): Float64Array {
  const out = new Float64Array(a.length);
  const half = size >> 1;
  for (let i = 0; i < a.length; i++) {
    const win: number[] = [];
    for (let k = -half; k <= half; k++) win.push(a[Math.min(a.length - 1, Math.max(0, i + k))]);
    out[i] = median(win);
  }
  return out;
}

function gaussian(a: Float64Array, sigma: number): Float64Array {
  const r = Math.max(1, Math.round(3 * sigma));
  const kernel: number[] = [];
  let sum = 0;
  for (let k = -r; k <= r; k++) {
    const w = Math.exp(-0.5 * (k / sigma) ** 2);
    kernel.push(w);
    sum += w;
  }
  const out = new Float64Array(a.length);
  for (let i = 0; i < a.length; i++) {
    let v = 0;
    for (let k = -r; k <= r; k++) v += kernel[k + r] * a[Math.min(a.length - 1, Math.max(0, i + k))];
    out[i] = v / sum;
  }
  return out;
}

/** Linear interpolation of ys(xs) at each of `at`; xs must be increasing. */
function interp(at: Float64Array, xs: Float64Array, ys: Float64Array): Float64Array {
  const out = new Float64Array(at.length);
  let j = 0;
  for (let i = 0; i < at.length; i++) {
    const x = at[i];
    while (j < xs.length - 2 && xs[j + 1] < x) j++;
    const span = xs[j + 1] - xs[j];
    const t = span > 0 ? Math.min(1, Math.max(0, (x - xs[j]) / span)) : 0;
    out[i] = ys[j] + t * (ys[j + 1] - ys[j]);
  }
  return out;
}

/**
 * Finds the arch. Teeth are the densest thing in the scan apart from metal, so the bite is
 * the height where dense voxels peak; rays cast from between the molars then find the teeth
 * (separately just below and just above the bite, since the two jaws do not line up at the
 * front) and, behind the last teeth, the bone of the jaw leading back to the rami.
 */
function findArch(vol: Volume, g: Grid): Arch {
  const d = vol.data;
  const [nX, nY, nZ] = g.n;
  const [spX, spY, spZ] = g.sp;

  // A coarse copy (about 0.75 mm) in canonical orientation is plenty to locate the arch.
  const sxy = Math.max(1, Math.round(0.75 / Math.min(spX, spY)));
  const sz = Math.max(1, Math.round(0.75 / spZ));
  const cx = Math.floor(nX / sxy);
  const cy = Math.floor(nY / sxy);
  const cz = Math.floor(nZ / sz);
  const coarse = new Int16Array(cx * cy * cz);
  const hist = new Float64Array(4096);
  let o = 0;
  for (let z = 0; z < cz; z++) {
    for (let y = 0; y < cy; y++) {
      let p = g.base + z * sz * g.step[2] + y * sxy * g.step[1];
      const dp = sxy * g.step[0];
      for (let x = 0; x < cx; x++, p += dp) {
        const v = d[p];
        coarse[o++] = v;
        hist[(v + 32768) >> 4]++;
      }
    }
  }
  const pitchX = sxy * spX;
  const pitchY = sxy * spY;
  const pitchZ = sz * spZ;
  const value = (bin: number) => bin * 16 - 32768;

  const lo = percentileBin(hist, 0, 4095, 0.005);
  const hi = percentileBin(hist, 0, 4095, 0.995);
  const airBin = otsu(hist, lo, hi) + 1;
  const tissueTop = percentileBin(hist, airBin, 4095, 0.995);
  const boneLevel = value(otsu(hist, airBin, tissueTop) + 1);
  const teethLevel = value(tissueTop);
  const air = value(lo);

  // The bite: the height with the most teeth-dense voxels, smoothed over about 5 mm.
  const counts = new Float64Array(cz);
  const slice = cx * cy;
  for (let z = 0; z < cz; z++) {
    let c = 0;
    for (let i = z * slice, end = i + slice; i < end; i++) if (coarse[i] > teethLevel) c++;
    counts[z] = c;
  }
  const win = Math.max(1, Math.round(5 / pitchZ));
  let bite = 0;
  let bestCount = -1;
  for (let z = 0; z < cz; z++) {
    let c = 0;
    for (let k = -(win >> 1); k <= win >> 1; k++) c += counts[Math.min(cz - 1, Math.max(0, z + k))];
    if (c > bestCount) {
      bestCount = c;
      bite = z;
    }
  }

  /** Brightest value down each column of the scan between two heights (mm) relative to the bite. */
  const projection = (fromMm: number, toMm: number): Int16Array => {
    const z0 = Math.max(0, bite + Math.round(fromMm / pitchZ));
    const z1 = Math.min(cz, bite + Math.round(toMm / pitchZ));
    const out = new Int16Array(slice).fill(-32768);
    for (let z = z0; z < z1; z++) {
      const off = z * slice;
      for (let i = 0; i < slice; i++) {
        const v = coarse[off + i];
        if (v > out[i]) out[i] = v;
      }
    }
    return out;
  };
  const jaw = projection(-22, 6);
  const lowerTeeth = projection(-10, -1);
  const upperTeeth = projection(1, 10);
  const crowns = projection(-7, 7);

  const tx: number[] = [];
  const ty: number[] = [];
  for (let y = 0; y < cy; y++) {
    for (let x = 0; x < cx; x++) {
      if (crowns[y * cx + x] > teethLevel) {
        tx.push(x);
        ty.push(y);
      }
    }
  }
  if (tx.length < 150) {
    throw new Error('No teeth were found to follow, so a panoramic view could not be made from this scan.');
  }
  tx.sort((a, b) => a - b);
  ty.sort((a, b) => a - b);
  const at = (s: number[], f: number) => s[Math.min(s.length - 1, Math.floor(s.length * f))];
  // The ray origin sits on the midline, level with the back teeth, so each ray crosses the arch once.
  const originX = ((at(tx, 0.02) + at(tx, 0.98)) / 2 + 0.5) * pitchX;
  const originY = (at(ty, 0.92) + 0.5) * pitchY;

  const rayStep = Math.min(pitchX, pitchY);
  const rayCount = Math.floor((110 - 3) / rayStep);
  const angles: number[] = [];
  for (let a = -138; a <= 138.001; a += 1.5) angles.push((a * Math.PI) / 180);
  const weights = new Float64Array(rayCount);

  /** Weighted centre (mm from the origin) of the outermost dense stretch along a ray. */
  const outermost = (theta: number, image: Int16Array, level: number, cap: number, gapMm: number, need: number): number => {
    const sin = Math.sin(theta);
    const cos = Math.cos(theta);
    let last = -1;
    for (let i = 0; i < rayCount; i++) {
      const r = 3 + i * rayStep;
      const x = Math.round((originX + r * sin) / pitchX - 0.5);
      const y = Math.round((originY - r * cos) / pitchY - 0.5);
      let w = 0;
      if (x >= 0 && y >= 0 && x < cx && y < cy) w = Math.min(cap, Math.max(0, image[y * cx + x] - level));
      weights[i] = w;
      if (w > 0) last = i;
    }
    if (last < 0) return NaN;
    const gap = Math.round(gapMm / rayStep);
    let first = last;
    for (let i = last; i >= 0; i--) {
      if (weights[i] <= 0) continue;
      if (first - i <= gap) first = i;
      else break;
    }
    let sum = 0;
    let moment = 0;
    for (let i = first; i <= last; i++) {
      sum += weights[i];
      moment += weights[i] * (3 + i * rayStep);
    }
    return sum >= need ? moment / sum : NaN;
  };

  // The "need" figures are sums of (value - level) over ray samples; scale them to the sampling.
  const scale = 0.5 / rayStep;
  const rLower = new Float64Array(angles.length);
  const rUpper = new Float64Array(angles.length);
  const found = new Uint8Array(angles.length);
  angles.forEach((theta, i) => {
    const low = outermost(theta, lowerTeeth, teethLevel, 2000, 10, 1500 * scale);
    const up = outermost(theta, upperTeeth, teethLevel, 2000, 10, 1500 * scale);
    const bone = outermost(theta, jaw, boneLevel, 3000, 6, 600 * scale);
    const l = !Number.isNaN(low) ? low : !Number.isNaN(up) ? up : bone;
    const u = !Number.isNaN(up) ? up : !Number.isNaN(low) ? low : bone;
    rLower[i] = l;
    rUpper[i] = u;
    found[i] = Number.isNaN(l) ? 0 : 1;
  });

  // Keep the unbroken run of rays either side of straight ahead, bridging gaps of a few rays.
  const mid = angles.length >> 1;
  const near = (from: number, to: number) => {
    for (let i = Math.max(0, from); i <= Math.min(angles.length - 1, to); i++) if (found[i]) return true;
    return false;
  };
  let first = mid;
  while (first > 0 && near(first - 5, first - 1)) first--;
  let last = mid;
  while (last < angles.length - 1 && near(last + 1, last + 5)) last++;
  while (first < last && !found[first]) first++;
  while (last > first && !found[last]) last--;
  const count = last - first + 1;
  if (count < 40) throw new Error('The dental arch could not be traced in this scan.');

  const fill = (r: Float64Array): Float64Array => {
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = first; i <= last; i++) {
      if (found[i]) {
        xs.push(i);
        ys.push(r[i]);
      }
    }
    const idx = new Float64Array(count).map((_, k) => first + k);
    return gaussian(medianFilter(interp(idx, Float64Array.from(xs), Float64Array.from(ys)), 7), 3);
  };
  const lowerR = fill(rLower);
  const upperR = fill(rUpper);

  const toXY = (r: Float64Array): [Float64Array, Float64Array] => {
    const x = new Float64Array(count);
    const y = new Float64Array(count);
    for (let k = 0; k < count; k++) {
      x[k] = originX + r[k] * Math.sin(angles[first + k]);
      y[k] = originY - r[k] * Math.cos(angles[first + k]);
    }
    return [x, y];
  };
  const [lx, ly] = toXY(lowerR);
  const [ux, uy] = toXY(upperR);

  // One image column per `colMm` of length along the curve midway between the two jaws.
  const colMm = Math.min(spX, spY);
  const along = new Float64Array(count);
  for (let k = 1; k < count; k++) {
    along[k] = along[k - 1] + Math.hypot((lx[k] + ux[k] - lx[k - 1] - ux[k - 1]) / 2, (ly[k] + uy[k] - ly[k - 1] - uy[k - 1]) / 2);
  }
  const inner = Math.floor(along[count - 1] / colMm);
  const stations = new Float64Array(inner).map((_, i) => i * colMm);
  const sigma = 4 / colMm;
  const column = (a: Float64Array) => gaussian(interp(stations, along, a), sigma);
  const cols = [lx, ly, ux, uy].map(column);

  // Carry both ends straight on past the last bone found, to take in the back of the rami.
  const extend = Math.round(22 / colMm);
  const chord = Math.max(2, Math.round(3 / colMm));
  const n = inner + 2 * extend;
  const meanX = new Float64Array(inner).map((_, i) => (cols[0][i] + cols[2][i]) / 2);
  const meanY = new Float64Array(inner).map((_, i) => (cols[1][i] + cols[3][i]) / 2);
  const unit = (ax: number, ay: number): [number, number] => {
    const l = Math.hypot(ax, ay) || 1;
    return [ax / l, ay / l];
  };
  const startDir = unit(meanX[0] - meanX[chord], meanY[0] - meanY[chord]);
  const endDir = unit(meanX[inner - 1] - meanX[inner - 1 - chord], meanY[inner - 1] - meanY[inner - 1 - chord]);
  const stretch = (a: Float64Array, axis: 0 | 1): Float64Array => {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      if (i < extend) out[i] = a[0] + (extend - i) * colMm * startDir[axis];
      else if (i >= extend + inner) out[i] = a[inner - 1] + (i - extend - inner + 1) * colMm * endDir[axis];
      else out[i] = a[i - extend];
    }
    return out;
  };
  const lowerX = stretch(cols[0], 0);
  const lowerY = stretch(cols[1], 1);
  const upperX = stretch(cols[2], 0);
  const upperY = stretch(cols[3], 1);

  const normalX = new Float64Array(n);
  const normalY = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    const [tX, tY] = unit((lowerX[b] + upperX[b] - lowerX[a] - upperX[a]) / 2, (lowerY[b] + upperY[b] - lowerY[a] - upperY[a]) / 2);
    normalX[i] = tY;
    normalY[i] = -tX;
  }

  return { n, lowerX, lowerY, upperX, upperY, normalX, normalY, biteMm: (bite * sz + 0.5) * spZ, colMm, air };
}

const archCache = new WeakMap<Volume, Arch>();

/**
 * Builds the panoramic image. The slab is sampled across its thickness with more weight near
 * the middle, like the focal trough of a panoramic machine, and averaged, which gives the
 * radiograph look. Runs in slices of work so the page stays responsive.
 */
export async function buildPanorama(vol: Volume, slab: SlabPreset, onProgress: (fraction: number) => void): Promise<Panorama> {
  const g = grid(vol);
  let arch = archCache.get(vol);
  if (!arch) {
    arch = findArch(vol, g);
    archCache.set(vol, arch);
  }
  const a = arch;
  const d = vol.data;
  const [nX, nY, nZ] = g.n;
  const [spX, spY, spZ] = g.sp;
  const n = a.n;

  const [front, back] = SLABS[slab];
  const half = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const fromMiddle = Math.abs(i - (n - 1) / 2) / ((n - 1) / 2);
    half[i] = (front + (back - front) * smoothstep((fromMiddle - 0.25) / 0.5)) / 2;
  }

  /** How far the slab has moved from the lower jaw's curve (0) to the upper jaw's (1) at a height. */
  const blend = (zMm: number) => smoothstep((zMm - a.biteMm + 4) / 8);

  const STEPS = 33;
  const slabWeight = new Float64Array(STEPS);
  let slabSum = 0;
  for (let k = 0; k < STEPS; k++) {
    const f = (k / (STEPS - 1)) * 2 - 1;
    slabWeight[k] = 0.5 + 0.5 * Math.cos(Math.PI * f * 0.85);
    slabSum += slabWeight[k];
  }

  // For one blend value: where each sample reads from (offset within a slice) and its four weights.
  const offsets = new Int32Array(n * STEPS);
  const w00 = new Float32Array(n * STEPS);
  const w10 = new Float32Array(n * STEPS);
  const w01 = new Float32Array(n * STEPS);
  const w11 = new Float32Array(n * STEPS);
  const airShare = new Float32Array(n);
  let tableFor = -1;
  const fillTable = (w: number): void => {
    if (w === tableFor) return;
    tableFor = w;
    for (let i = 0; i < n; i++) {
      const px = a.lowerX[i] + w * (a.upperX[i] - a.lowerX[i]);
      const py = a.lowerY[i] + w * (a.upperY[i] - a.lowerY[i]);
      let outside = 0;
      for (let k = 0; k < STEPS; k++) {
        const f = (k / (STEPS - 1)) * 2 - 1;
        const fx = (px + f * half[i] * a.normalX[i]) / spX - 0.5;
        const fy = (py + f * half[i] * a.normalY[i]) / spY - 0.5;
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const t = i * STEPS + k;
        const weight = slabWeight[k] / slabSum;
        if (x0 < 0 || y0 < 0 || x0 >= nX - 1 || y0 >= nY - 1) {
          offsets[t] = -1;
          outside += weight;
          continue;
        }
        const ax = fx - x0;
        const ay = fy - y0;
        offsets[t] = x0 * g.step[0] + y0 * g.step[1];
        w00[t] = weight * (1 - ax) * (1 - ay);
        w10[t] = weight * ax * (1 - ay);
        w01[t] = weight * (1 - ax) * ay;
        w11[t] = weight * ax * ay;
      }
      // Samples that fall outside the scan count as air.
      airShare[i] = outside * a.air;
    }
  };

  // A panoramic runs from about the floor of the orbits to below the chin, not the whole scan.
  const zTop = Math.min(nZ - 1, Math.floor((a.biteMm + ABOVE_BITE_MM) / spZ));
  const zBottom = Math.max(0, Math.floor((a.biteMm - BELOW_BITE_MM) / spZ));
  const rows = zTop - zBottom + 1;
  const out = new Int16Array(n * rows);
  const dX = g.step[0];
  const dY = g.step[1];
  let lastPause = performance.now();
  for (let z = zTop; z >= zBottom; z--) {
    fillTable(blend((z + 0.5) * spZ));
    const sliceBase = g.base + z * g.step[2];
    const row = (zTop - z) * n;
    for (let i = 0; i < n; i++) {
      let acc = airShare[i];
      for (let t = i * STEPS, end = t + STEPS; t < end; t++) {
        const off = offsets[t];
        if (off < 0) continue;
        const p = sliceBase + off;
        acc += w00[t] * d[p] + w10[t] * d[p + dX] + w01[t] * d[p + dY] + w11[t] * d[p + dX + dY];
      }
      out[row + i] = Math.round(acc);
    }
    if (performance.now() - lastPause > 40) {
      onProgress((zTop - z) / rows);
      await new Promise((resolve) => setTimeout(resolve));
      lastPause = performance.now();
    }
  }
  sharpen(out, n, rows, SHARPEN_MM / a.colMm, SHARPEN_MM / spZ, SHARPEN_AMOUNT);
  onProgress(1);

  // Window: from a little below the typical value (soft tissue) up to dense enamel, letting metal
  // and the brightest crowns saturate so that bone sits in the mid greys.
  const sample: number[] = [];
  for (let i = 0; i < out.length; i += Math.max(1, Math.floor(out.length / 200_000))) sample.push(out[i]);
  sample.sort((p, q) => p - q);
  const low = sample[Math.floor(sample.length * 0.25)];
  const high = sample[Math.floor(sample.length * 0.992)];
  const width = Math.max(1, high - low);

  const position = (col: number, zMm: number): [number, number] => {
    const i = Math.min(n - 1, Math.max(0, Math.floor(col)));
    const w = blend(zMm);
    return [a.lowerX[i] + w * (a.upperX[i] - a.lowerX[i]), a.lowerY[i] + w * (a.upperY[i] - a.lowerY[i])];
  };
  /** Canonical index along an axis to the volume's own index. */
  const toVolume = (axis: 0 | 1 | 2, c: number) => (g.neg[axis] ? g.n[axis] - 1 - c : c);

  return {
    data: out,
    width: n,
    height: rows,
    mmPerCol: a.colMm,
    mmPerRow: spZ,
    window: [Math.round(low + width / 2), width],
    slab,
    toVoxel(col, row) {
      const z = Math.min(zTop, Math.max(zBottom, zTop - Math.floor(row)));
      const [px, py] = position(col, (z + 0.5) * spZ);
      const voxel: Vec3 = [0, 0, 0];
      voxel[g.axes[0]] = toVolume(0, Math.min(nX - 1, Math.max(0, Math.floor(px / spX))));
      voxel[g.axes[1]] = toVolume(1, Math.min(nY - 1, Math.max(0, Math.floor(py / spY))));
      voxel[g.axes[2]] = toVolume(2, z);
      return voxel;
    },
    fromVoxel(voxel) {
      const x = (toVolume(0, voxel[g.axes[0]]) + 0.5) * spX;
      const y = (toVolume(1, voxel[g.axes[1]]) + 0.5) * spY;
      const z = toVolume(2, voxel[g.axes[2]]);
      const w = blend((z + 0.5) * spZ);
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < n; i++) {
        const dx = a.lowerX[i] + w * (a.upperX[i] - a.lowerX[i]) - x;
        const dy = a.lowerY[i] + w * (a.upperY[i] - a.lowerY[i]) - y;
        const dist = dx * dx + dy * dy;
        if (dist < bestD) {
          bestD = dist;
          best = i;
        }
      }
      return { col: best + 0.5, row: zTop - z + 0.5, offMm: Math.sqrt(bestD) };
    },
    outline(axialSlice) {
      const z = toVolume(2, axialSlice);
      const w = blend((z + 0.5) * spZ);
      const stride = Math.max(1, Math.round(1 / a.colMm));
      const count = Math.ceil(n / stride);
      const centre = new Float32Array(count * 2);
      const inner = new Float32Array(count * 2);
      const outer = new Float32Array(count * 2);
      // Canonical millimetres to the axial view's continuous voxel coordinates.
      const u = (mm: number) => (g.neg[0] ? nX - mm / spX : mm / spX);
      const v = (mm: number) => (g.neg[1] ? nY - mm / spY : mm / spY);
      for (let k = 0; k < count; k++) {
        const i = Math.min(n - 1, k * stride);
        const px = a.lowerX[i] + w * (a.upperX[i] - a.lowerX[i]);
        const py = a.lowerY[i] + w * (a.upperY[i] - a.lowerY[i]);
        centre[2 * k] = u(px);
        centre[2 * k + 1] = v(py);
        inner[2 * k] = u(px - half[i] * a.normalX[i]);
        inner[2 * k + 1] = v(py - half[i] * a.normalY[i]);
        outer[2 * k] = u(px + half[i] * a.normalX[i]);
        outer[2 * k + 1] = v(py + half[i] * a.normalY[i]);
      }
      return { centre, inner, outer };
    },
  };
}
