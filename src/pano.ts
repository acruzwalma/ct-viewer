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

/** How far the curve is carried straight on past the last bone found at each end (mm). */
const EXTEND_MM = 40;
/** How far to the tongue side and the cheek side of the slab's middle metal is looked for (mm). */
const METAL_INWARD_MM = -24;
const METAL_OUTWARD_MM = 40;
const METAL_STEP_MM = 0.6;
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

/**
 * The arch as one sample per image column, in millimetres from the canonical grid's corner:
 * a base curve with its sideways normal, plus how far along that normal the middle of the
 * slab sits at each height. That offset field is what lets the slab lean with the jaw, from
 * the chin up through the teeth to the condyles, instead of standing straight up.
 */
interface Arch {
  n: number;
  baseX: Float64Array;
  baseY: Float64Array;
  normalX: Float64Array;
  normalY: Float64Array;
  /** Offsets (mm) on a coarse grid: `levels` heights by `tracked` columns. */
  field: Float32Array;
  levels: number;
  tracked: number;
  /** Image columns between tracked columns, and height (mm) of the first level and between levels. */
  colStride: number;
  levelStartMm: number;
  levelStepMm: number;
  /** Height of the bite (mm up the canonical Z axis); the image is cropped around it. */
  biteMm: number;
  colMm: number;
  air: number;
  /** Values above this are metal (implants, crowns, brackets), not anatomy. */
  metal: number;
  /** Per level of the field: whether any metal lies at that height. */
  metalAt: Uint8Array;
}

/** A starting curve found at one or two heights, as distance from an origin along each ray. */
interface Seed {
  originX: number;
  originY: number;
  /** Per ray: distance (mm) to the lower and upper jaw; NaN where nothing was found. */
  lower: Float64Array;
  upper: Float64Array;
  /** Heights (mm) the two curves were found at; equal when there is a single curve. */
  lowerMm: number;
  upperMm: number;
  biteMm: number;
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

const RAY_ANGLES: number[] = [];
for (let a = -138; a <= 138.001; a += 1.5) RAY_ANGLES.push((a * Math.PI) / 180);

/**
 * Finds the arch in three steps.
 *
 * 1. A starting curve. The chin is the lowest bone near the front of the face; rays cast from
 *    the midline behind it find the body of the mandible in the few centimetres above, with or
 *    without teeth. If the scan does not include the chin, the teeth are used instead: the bite
 *    is the height where the densest voxels peak, and the rays find the teeth either side of it.
 * 2. Following the bone. From the starting height the curve is carried up and down the scan
 *    one level at a time, each column moving sideways to stay on the bone it finds nearby.
 * 3. Smoothing the result into the offset field the image is sampled through.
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
  const slice = cx * cy;
  const value = (bin: number) => bin * 16 - 32768;

  const lo = percentileBin(hist, 0, 4095, 0.005);
  const hi = percentileBin(hist, 0, 4095, 0.995);
  const airBin = otsu(hist, lo, hi) + 1;
  const tissueTop = percentileBin(hist, airBin, 4095, 0.995);
  const airLevel = value(airBin);
  const boneLevel = value(otsu(hist, airBin, tissueTop) + 1);
  const teethLevel = value(tissueTop);
  const air = value(lo);

  /** Brightest value down each column of the scan between two coarse heights. */
  const projection = (z0: number, z1: number): Int16Array => {
    const out = new Int16Array(slice).fill(-32768);
    for (let z = Math.max(0, z0); z < Math.min(cz, z1); z++) {
      const off = z * slice;
      for (let i = 0; i < slice; i++) {
        const v = coarse[off + i];
        if (v > out[i]) out[i] = v;
      }
    }
    return out;
  };
  const levelsFor = (mm: number) => Math.round(mm / pitchZ);
  const at = (sorted: number[], f: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * f))];

  const rayStep = Math.min(pitchX, pitchY);
  const rayCount = Math.floor((110 - 3) / rayStep);
  const weights = new Float64Array(rayCount);
  /** Weighted centre (mm from the origin) of the outermost dense stretch along a ray. */
  const outermost = (
    originX: number, originY: number, theta: number,
    image: Int16Array, level: number, cap: number, gapMm: number, need: number,
  ): number => {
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

  /** The ray origin: on the midline, level with the back of a set of points (coarse x, y). */
  const originOf = (xs: number[], ys: number[]): [number, number] => {
    xs.sort((p, q) => p - q);
    ys.sort((p, q) => p - q);
    return [((at(xs, 0.02) + at(xs, 0.98)) / 2 + 0.5) * pitchX, (at(ys, 0.92) + 0.5) * pitchY];
  };

  // ---- step 1a: start from the teeth ------------------------------------------------------
  const seedFromTeeth = (): Seed | null => {
    // The bite: the height with the most teeth-dense voxels, smoothed over about 5 mm.
    const counts = new Float64Array(cz);
    for (let z = 0; z < cz; z++) {
      let c = 0;
      for (let i = z * slice, end = i + slice; i < end; i++) if (coarse[i] > teethLevel) c++;
      counts[z] = c;
    }
    const win = Math.max(1, levelsFor(5));
    let bite = 0;
    let best = -1;
    for (let z = 0; z < cz; z++) {
      let c = 0;
      for (let k = -(win >> 1); k <= win >> 1; k++) c += counts[Math.min(cz - 1, Math.max(0, z + k))];
      if (c > best) {
        best = c;
        bite = z;
      }
    }
    const crowns = projection(bite + levelsFor(-7), bite + levelsFor(7));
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
    // Too few dense points to be a dentition: scattered flecks, or no teeth at all.
    if (tx.length * pitchX * pitchY < 85) return null;
    const [originX, originY] = originOf(tx, ty);
    const jaw = projection(bite + levelsFor(-22), bite + levelsFor(6));
    const lowerTeeth = projection(bite + levelsFor(-10), bite + levelsFor(-1));
    const upperTeeth = projection(bite + levelsFor(1), bite + levelsFor(10));
    const lower = new Float64Array(RAY_ANGLES.length);
    const upper = new Float64Array(RAY_ANGLES.length);
    let withTeeth = 0;
    RAY_ANGLES.forEach((theta, i) => {
      const low = outermost(originX, originY, theta, lowerTeeth, teethLevel, 2000, 10, 1500 * scale);
      const up = outermost(originX, originY, theta, upperTeeth, teethLevel, 2000, 10, 1500 * scale);
      const bone = outermost(originX, originY, theta, jaw, boneLevel, 3000, 6, 600 * scale);
      if (!Number.isNaN(low) || !Number.isNaN(up)) withTeeth++;
      lower[i] = !Number.isNaN(low) ? low : !Number.isNaN(up) ? up : bone;
      upper[i] = !Number.isNaN(up) ? up : !Number.isNaN(low) ? low : bone;
    });
    if (withTeeth < 12) return null;
    const biteMm = (bite + 0.5) * pitchZ;
    return { originX, originY, lower, upper, lowerMm: biteMm - 4, upperMm: biteMm + 4, biteMm };
  };

  // ---- step 1b: start from the jaw bone, for scans without teeth ---------------------------
  const seedFromBone = (): Seed | null => {
    // Head midline: the centre of everything that is not air.
    let total = 0;
    let moment = 0;
    for (let z = 0; z < cz; z += 4) {
      for (let y = 0; y < cy; y++) {
        const row = z * slice + y * cx;
        for (let x = 0; x < cx; x++) {
          if (coarse[row + x] > airLevel) {
            total++;
            moment += x;
          }
        }
      }
    }
    if (total === 0) return null;
    const midX = moment / total;
    const x0 = Math.max(0, Math.round(midX - 25 / pitchX));
    const x1 = Math.min(cx, Math.round(midX + 25 / pitchX));

    // How far forward the bone reaches at each height, within 25 mm of the midline.
    const front = new Float64Array(cz).fill(Infinity);
    let foremost = Infinity;
    for (let z = 0; z < cz; z++) {
      for (let y = 0; y < cy; y++) {
        let c = 0;
        const row = z * slice + y * cx;
        for (let x = x0; x < x1; x++) if (coarse[row + x] > boneLevel) c++;
        if (c >= 3) {
          front[z] = y;
          break;
        }
      }
      if (front[z] < foremost) foremost = front[z];
    }
    // The chin: the lowest height where bone comes within 40 mm of the foremost bone in the scan
    // and stays there for 6 mm going up. The hyoid and spine below it sit much further back.
    const reach = foremost + 40 / pitchY;
    const run = Math.max(1, levelsFor(6));
    let chin = -1;
    for (let z = 0; z + run <= cz && chin < 0; z++) {
      let ok = true;
      for (let k = 0; k < run && ok; k++) ok = front[z + k] < reach;
      if (ok) chin = z;
    }
    if (chin < 0) return null;

    // The body of the mandible lies in the 4 cm above the chin, teeth or no teeth.
    const z0 = chin + levelsFor(3);
    const z1 = chin + levelsFor(40);
    const jaw = projection(z0, z1);
    let chinFront = Infinity;
    for (let z = chin; z < Math.min(cz, z1); z++) if (front[z] < chinFront) chinFront = front[z];
    const limit = chinFront + 45 / pitchY;
    const bx: number[] = [];
    const by: number[] = [];
    for (let y = 0; y < Math.min(cy, limit); y++) {
      for (let x = 0; x < cx; x++) {
        if (jaw[y * cx + x] > boneLevel) {
          bx.push(x);
          by.push(y);
        }
      }
    }
    if (bx.length < 50) return null;
    const [originX, originY] = originOf(bx, by);
    const r = new Float64Array(RAY_ANGLES.length);
    RAY_ANGLES.forEach((theta, i) => {
      r[i] = outermost(originX, originY, theta, jaw, boneLevel, 3000, 6, 600 * scale);
    });
    const startMm = (chin + 0.5) * pitchZ + 20;
    return { originX, originY, lower: r, upper: r, lowerMm: startMm, upperMm: startMm, biteMm: (chin + 0.5) * pitchZ + 40 };
  };

  // ---- from rays to image columns ---------------------------------------------------------
  const toColumns = (seed: Seed) => {
    const found = new Uint8Array(RAY_ANGLES.length);
    for (let i = 0; i < found.length; i++) found[i] = Number.isNaN(seed.lower[i]) ? 0 : 1;
    // Keep the unbroken run of rays either side of straight ahead, bridging gaps of a few rays.
    const mid = RAY_ANGLES.length >> 1;
    const near = (from: number, to: number) => {
      for (let i = Math.max(0, from); i <= Math.min(found.length - 1, to); i++) if (found[i]) return true;
      return false;
    };
    // Walking outward, the run also ends where the distance jumps: past the back of the ramus the
    // next bone a ray meets (mastoid, vertebra) is not part of the jaw.
    // The test applies only behind the molars, and against the last few rays rather than one, so
    // an uneven ridge further forward does not cut the arch short.
    const behind = (95 * Math.PI) / 180;
    const walk = (dir: 1 | -1): number => {
      let end = mid;
      const recent: number[] = [];
      for (let i = mid; i >= 0 && i < found.length; i += dir) {
        if (found[i]) {
          const r = seed.lower[i];
          if (recent.length >= 3 && Math.abs(RAY_ANGLES[i]) > behind && Math.abs(r - median(recent.slice(-3))) > 12) break;
          recent.push(r);
          end = i;
        } else if (!(dir > 0 ? near(i + 1, i + 5) : near(i - 5, i - 1))) break;
      }
      return end;
    };
    const first = walk(-1);
    const last = walk(1);
    const count = last - first + 1;
    let hits = 0;
    for (let i = first; i <= last; i++) hits += found[i];
    if (count < 40 || hits < 30) return null;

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
    const toXY = (r: Float64Array): [Float64Array, Float64Array] => {
      const x = new Float64Array(count);
      const y = new Float64Array(count);
      for (let k = 0; k < count; k++) {
        x[k] = seed.originX + r[k] * Math.sin(RAY_ANGLES[first + k]);
        y[k] = seed.originY - r[k] * Math.cos(RAY_ANGLES[first + k]);
      }
      return [x, y];
    };
    const [lx, ly] = toXY(fill(seed.lower));
    const [ux, uy] = toXY(fill(seed.upper));

    // One image column per `colMm` of length along the curve midway between the two jaws.
    const colMm = Math.min(spX, spY);
    const along = new Float64Array(count);
    for (let k = 1; k < count; k++) {
      along[k] = along[k - 1] + Math.hypot((lx[k] + ux[k] - lx[k - 1] - ux[k - 1]) / 2, (ly[k] + uy[k] - ly[k - 1] - uy[k - 1]) / 2);
    }
    const inner = Math.floor(along[count - 1] / colMm);
    // Shorter than this is not a jaw: a fragment, or something else entirely.
    if (inner < 90 / colMm) return null;
    const stations = new Float64Array(inner).map((_, i) => i * colMm);
    const sigma = 4 / colMm;
    const cols = [lx, ly, ux, uy].map((a) => gaussian(interp(stations, along, a), sigma));

    // Carry both ends straight on past the last bone found, to reach the condyles.
    const extend = Math.round(EXTEND_MM / colMm);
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
    const baseX = new Float64Array(n).map((_, i) => (lowerX[i] + upperX[i]) / 2);
    const baseY = new Float64Array(n).map((_, i) => (lowerY[i] + upperY[i]) / 2);
    const normalX = new Float64Array(n);
    const normalY = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1);
      const b = Math.min(n - 1, i + 1);
      const [tX, tY] = unit(baseX[b] - baseX[a], baseY[b] - baseY[a]);
      normalX[i] = tY;
      normalY[i] = -tX;
    }
    // Where the lower and upper curves sit relative to the base, along its normal.
    const lowerOff = new Float64Array(n).map((_, i) => (lowerX[i] - baseX[i]) * normalX[i] + (lowerY[i] - baseY[i]) * normalY[i]);
    const upperOff = new Float64Array(n).map((_, i) => (upperX[i] - baseX[i]) * normalX[i] + (upperY[i] - baseY[i]) * normalY[i]);
    return { n, colMm, baseX, baseY, normalX, normalY, lowerOff, upperOff };
  };

  // The jaw bone is tried first because it is always there. Teeth are the fallback for scans that
  // do not reach down to the chin; they cannot come first, because "teeth-dense" is judged
  // relative to the scan, and in a patient without teeth the densest voxels are cortical bone.
  const seeds: (() => Seed | null)[] = [seedFromBone, seedFromTeeth];
  let seed: Seed | null = null;
  let curve: ReturnType<typeof toColumns> = null;
  for (const make of seeds) {
    seed = make();
    curve = seed && toColumns(seed);
    if (curve) break;
  }
  if (!seed || !curve) {
    throw new Error('The jaws could not be found in this scan, so a panoramic view could not be made.');
  }
  const { n, colMm, baseX, baseY, normalX, normalY } = curve;

  // ---- step 2: follow the bone up and down ------------------------------------------------
  const colStride = Math.max(1, Math.round(1 / colMm));
  const tracked = Math.ceil(n / colStride);
  const levels = cz;
  const field = new Float32Array(levels * tracked);
  const seedLow = Math.min(levels - 1, Math.max(0, Math.round(seed.lowerMm / pitchZ - 0.5)));
  const seedHigh = Math.min(levels - 1, Math.max(seedLow, Math.round(seed.upperMm / pitchZ - 0.5)));
  for (let k = seedLow; k <= seedHigh; k++) {
    const f = seedHigh > seedLow ? (k - seedLow) / (seedHigh - seedLow) : 0;
    for (let c = 0; c < tracked; c++) {
      const i = Math.min(n - 1, c * colStride);
      field[k * tracked + c] = curve.lowerOff[i] * (1 - f) + curve.upperOff[i] * f;
    }
  }

  const sampleStep = rayStep;
  const reachSamples = Math.ceil(9 / sampleStep);
  const needBone = 900 * (0.5 / sampleStep);
  const held = new Float64Array(tracked);
  const row = new Float64Array(tracked);
  /** Moves the curve at level `k` onto nearby bone, starting from the offsets in `from`. */
  const settle = (k: number, from: Float64Array): Float64Array => {
    const za = Math.max(0, k - 1) * slice;
    const zb = k * slice;
    const zc = Math.min(cz - 1, k + 1) * slice;
    for (let c = 0; c < tracked; c++) {
      const i = Math.min(n - 1, c * colStride);
      // The search widens a little while a column has had nothing to hold on to.
      const window = 5 + Math.min(4, 0.5 * held[c]);
      let sum = 0;
      let moment = 0;
      for (let s = -reachSamples; s <= reachSamples; s++) {
        const t = s * sampleStep;
        if (Math.abs(t) > window) continue;
        const x = Math.round((baseX[i] + (from[c] + t) * normalX[i]) / pitchX - 0.5);
        const y = Math.round((baseY[i] + (from[c] + t) * normalY[i]) / pitchY - 0.5);
        if (x < 0 || y < 0 || x >= cx || y >= cy) continue;
        const p = y * cx + x;
        const v = Math.max(coarse[za + p], coarse[zb + p], coarse[zc + p]);
        const w = Math.min(1500, Math.max(0, v - boneLevel));
        sum += w;
        moment += w * t;
      }
      if (sum > needBone) {
        // Move part of the way, and no faster than the jaw could plausibly lean.
        const move = 0.6 * pitchZ * (moment / sum);
        row[c] = from[c] + Math.max(-pitchZ, Math.min(pitchZ, move));
        held[c] = 0;
      } else {
        row[c] = from[c];
        held[c] += pitchZ;
      }
    }
    return gaussian(row, 3 / (colStride * colMm));
  };
  const sweep = (from: number, to: number, stepBy: number) => {
    held.fill(0);
    let prev: Float64Array = Float64Array.from(field.subarray(from * tracked, (from + 1) * tracked));
    for (let k = from + stepBy; stepBy > 0 ? k <= to : k >= to; k += stepBy) {
      prev = settle(k, prev);
      field.set(prev, k * tracked);
    }
  };
  if (seedLow === seedHigh) {
    // A single starting curve came from a tall projection; settle it at its own height first.
    let start: Float64Array = Float64Array.from(field.subarray(seedLow * tracked, (seedLow + 1) * tracked));
    for (let pass = 0; pass < 5; pass++) start = settle(seedLow, start);
    field.set(start, seedLow * tracked);
  }
  sweep(seedLow, 0, -1);
  sweep(seedHigh, levels - 1, 1);

  // ---- step 3: smooth along the height so the slab leans without kinks ----------------------
  const column = new Float64Array(levels);
  for (let c = 0; c < tracked; c++) {
    for (let k = 0; k < levels; k++) column[k] = field[k * tracked + c];
    const smooth = gaussian(column, 2 / pitchZ);
    for (let k = 0; k < levels; k++) field[k * tracked + c] = smooth[k];
  }

  // Metal is far denser than enamel on every scanner; where the scale is compressed, 3000 is
  // still above bone and dentine.
  const metal = Math.max(3000, teethLevel * 1.6);
  const metalAt = new Uint8Array(levels);
  for (let z = 0; z < cz; z++) {
    for (let i = z * slice, end = i + slice; i < end; i++) {
      if (coarse[i] > metal) {
        // Mark the neighbouring levels too, as the coarse copy skips slices between them.
        metalAt[Math.max(0, z - 1)] = metalAt[z] = metalAt[Math.min(cz - 1, z + 1)] = 1;
        break;
      }
    }
  }

  return {
    n, baseX, baseY, normalX, normalY,
    field, levels, tracked, colStride,
    levelStartMm: 0.5 * pitchZ, levelStepMm: pitchZ,
    biteMm: seed.biteMm, colMm, air, metal, metalAt,
  };
}

/** The slab's sideways offset (mm) for an image column at a height, read from the coarse field. */
function offsetAt(a: Arch, col: number, zMm: number): number {
  const fc = Math.min(a.tracked - 1, Math.max(0, col / a.colStride));
  const fk = Math.min(a.levels - 1, Math.max(0, (zMm - a.levelStartMm) / a.levelStepMm));
  const c0 = Math.floor(fc);
  const k0 = Math.floor(fk);
  const c1 = Math.min(a.tracked - 1, c0 + 1);
  const k1 = Math.min(a.levels - 1, k0 + 1);
  const tc = fc - c0;
  const tk = fk - k0;
  const f = a.field;
  const low = f[k0 * a.tracked + c0] * (1 - tc) + f[k0 * a.tracked + c1] * tc;
  const high = f[k1 * a.tracked + c0] * (1 - tc) + f[k1 * a.tracked + c1] * tc;
  return low * (1 - tk) + high * tk;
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

  /** Middle of the slab (mm) for an image column at a height. */
  const centre = (i: number, zMm: number): [number, number] => {
    const off = offsetAt(a, i, zMm);
    return [a.baseX[i] + off * a.normalX[i], a.baseY[i] + off * a.normalY[i]];
  };

  const STEPS = 33;
  const slabWeight = new Float64Array(STEPS);
  let slabSum = 0;
  for (let k = 0; k < STEPS; k++) {
    const f = (k / (STEPS - 1)) * 2 - 1;
    slabWeight[k] = 0.5 + 0.5 * Math.cos(Math.PI * f * 0.85);
    slabSum += slabWeight[k];
  }

  // For one height: where each sample reads from (offset within a slice) and its four weights.
  const offsets = new Int32Array(n * STEPS);
  const w00 = new Float32Array(n * STEPS);
  const w10 = new Float32Array(n * STEPS);
  const w01 = new Float32Array(n * STEPS);
  const w11 = new Float32Array(n * STEPS);
  const airShare = new Float32Array(n);
  const midX = new Float64Array(n);
  const midY = new Float64Array(n);
  const fillTable = (zMm: number): void => {
    for (let i = 0; i < n; i++) {
      const [px, py] = centre(i, zMm);
      midX[i] = px;
      midY[i] = py;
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
  const solidMetal = Math.max(6000, a.metal * 1.8);
  const isMetal = new Uint8Array(n * rows);
  /** For metal pixels: how far (mm) from the slab's middle the metal was found, so a click lands on it. */
  const metalDepth = new Int8Array(n * rows);
  const dX = g.step[0];
  const dY = g.step[1];
  let lastPause = performance.now();
  for (let z = zTop; z >= zBottom; z--) {
    fillTable((z + 0.5) * spZ);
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
    // Metal outside the slab shows through, as it does on a panoramic radiograph, so implants
    // that angle away from the arch (zygomatic, pterygoid) are seen along their whole length.
    const level = Math.min(a.levels - 1, Math.max(0, Math.round(((z + 0.5) * spZ - a.levelStartMm) / a.levelStepMm)));
    if (a.metalAt[level]) {
      for (let i = 0; i < n; i++) {
        // Inside the slab the bar is higher: enamel there can read as high as light metal on some
        // scanners, and must not be painted over. Solid implants clear the higher bar easily.
        const inside = half[i] + 1;
        let found = false;
        let foundAt = 0;
        for (let t = METAL_INWARD_MM; t <= METAL_OUTWARD_MM && !found; t += METAL_STEP_MM) {
          const x = Math.floor((midX[i] + t * a.normalX[i]) / spX);
          const y = Math.floor((midY[i] + t * a.normalY[i]) / spY);
          if (x < 0 || y < 0 || x >= nX || y >= nY) continue;
          found = d[sliceBase + x * dX + y * dY] > (t > -inside && t < inside ? solidMetal : a.metal);
          foundAt = t;
        }
        const brightest = found ? a.metal + 1 : a.metal;
        if (brightest > a.metal) {
          // Shown as one bright level: how far above the threshold it reads carries no meaning.
          out[row + i] = Math.max(out[row + i], Math.round(a.metal + 800));
          isMetal[row + i] = 1;
          metalDepth[row + i] = Math.round(foundAt);
        }
      }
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
  for (let i = 0; i < out.length; i += Math.max(1, Math.floor(out.length / 200_000))) {
    // Metal would drag the window up and leave the anatomy dark.
    if (!isMetal[i]) sample.push(out[i]);
  }
  sample.sort((p, q) => p - q);
  const low = sample[Math.floor(sample.length * 0.25)];
  const high = sample[Math.floor(sample.length * 0.992)];
  const width = Math.max(1, high - low);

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
      const r = Math.min(rows - 1, Math.max(0, Math.floor(row)));
      const i = Math.min(n - 1, Math.max(0, Math.floor(col)));
      const z = zTop - r;
      let [px, py] = centre(i, (z + 0.5) * spZ);
      if (isMetal[r * n + i]) {
        // Metal drawn from outside the slab: go to the metal itself, not the slab behind it.
        px += metalDepth[r * n + i] * a.normalX[i];
        py += metalDepth[r * n + i] * a.normalY[i];
      }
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
      const zMm = (z + 0.5) * spZ;
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < n; i++) {
        const [px, py] = centre(i, zMm);
        const dx = px - x;
        const dy = py - y;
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
      const zMm = (z + 0.5) * spZ;
      const stride = Math.max(1, Math.round(1 / a.colMm));
      const count = Math.ceil(n / stride);
      const middle = new Float32Array(count * 2);
      const inner = new Float32Array(count * 2);
      const outer = new Float32Array(count * 2);
      // Canonical millimetres to the axial view's continuous voxel coordinates.
      const u = (mm: number) => (g.neg[0] ? nX - mm / spX : mm / spX);
      const v = (mm: number) => (g.neg[1] ? nY - mm / spY : mm / spY);
      for (let k = 0; k < count; k++) {
        const i = Math.min(n - 1, k * stride);
        const [px, py] = centre(i, zMm);
        middle[2 * k] = u(px);
        middle[2 * k + 1] = v(py);
        inner[2 * k] = u(px - half[i] * a.normalX[i]);
        inner[2 * k + 1] = v(py - half[i] * a.normalY[i]);
        outer[2 * k] = u(px + half[i] * a.normalX[i]);
        outer[2 * k + 1] = v(py + half[i] * a.normalY[i]);
      }
      return { centre: middle, inner, outer };
    },
  };
}
