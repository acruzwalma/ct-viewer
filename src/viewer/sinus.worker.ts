// Finds the two maxillary sinuses, on the reduced copy of the scan the 3D model is drawn from. It
// runs here, off the page's own thread, so nothing on screen waits for it.
//
//   1. The level of air inside the head, read where the sinuses should be: it is not as dark
//      there as the air outside the head.
//   2. The air above the occlusal plane, over the back teeth, with a deep layer taken off all round. That
//      closes the opening into the nose, however wide, and leaves each sinus as a piece of its
//      own. The largest piece in the right place on each side is that side's sinus; if nothing is
//      left, the same with a shallow layer taken off.
//      Two things are allowed for. A piece that, with the same layer taken off, still reaches the
//      side of the scan through the air is the open air round the head, and never a sinus (in a
//      narrow face, or with the cheek drawn back, that air lies where a sinus could). And where
//      the scan stops at the top, a sinus may be cut through: the air is not worn away from above
//      there, less of it is asked for, and its middle may lie lower.
//   3. The piece grown back to the full air space.
//   4. Under it, column by column, down through whatever lines the sinus to the bone: its floor.
//   5. How far every place near a sinus is from it, so the page can tell at once how much bone
//      lies between an implant and the sinus.
//
// Checked on 28 public scans from three makes of machine, on the same scans cropped the way a
// small field of view crops them, and against the sinuses clinicians marked on the large-field
// scans of the ToothFairy2 set (University of Modena and Reggio Emilia, CC BY-SA 4.0).

import type { JawWhere, OcclusalPlane } from './jaws.worker';

export interface SinusRequest extends JawWhere {
  data: Uint8Array;
  dims: [number, number, number];
  voxelMm: [number, number, number];
  /** The level of bone, in the copy's own 0 to 255 units. */
  bone: number;
  /** The occlusal plane the jaw separation found: heights are measured from it. */
  plane: OcclusalPlane;
}

export interface SinusSide {
  found: boolean;
  /** The air in it, in cubic centimetres, and the usual thickness (mm) of what lines its floor. */
  cm3: number;
  liningMm: number;
}

export interface SinusResponse {
  /** A block of the copy around the sinuses: its first voxel and its size, along i, j, k. */
  origin: [number, number, number];
  size: [number, number, number];
  /** For each voxel of the block: 0 nothing, 1 or 2 the air of a sinus, 5 or 6 the lining between that air and its bony floor. */
  label: Uint8Array;
  /** For each voxel of the block: how far it is from a sinus (air or lining), in tenths of a millimetre, at most 255. */
  far: Uint8Array;
  sides: [SinusSide, SinusSide];
  ms: number;
}

/** Layers taken off the air before pieces are looked for (mm): deep first, then shallow. */
const BITES = [3.2, 1.6];
/** The least a piece may hold (cm3) after each of those, and the most. */
const LEAST = [0.25, 1.0];
/** The same for a sinus the top of the scan cuts through. */
const CUT_LEAST = [0.06, 0.25];
const MOST = 40;
/** Where a sinus may be: mm above the bite, mm to the side of the middle line, and how far behind the front teeth. */
const ABOVE = [12, 55];
const LOWEST = 6;
const SIDE = [12, 40];
/** The part of the head looked at: from this far (mm) above the bite, this far to each side, and this far behind the back teeth. */
const BOX_ABOVE = 3;
const BOX_SIDE = 46;
const BOX_BEHIND = 28;
/** The lining is followed down to bone for at most this (mm). */
const LINING = 12;
/** Distances are worked out this far (mm) round the sinuses. */
const AROUND = 14;

/** Squared distances along one line: for each place, the least of (distance to p)² + f[p]. */
function nearest(f: Float64Array, n: number, step: number, out: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = -1;
  for (let q = 0; q < n; q++) {
    if (f[q] >= 1e19) continue;
    while (k >= 0) {
      const p = v[k];
      const s = (f[q] + q * q * step * step - (f[p] + p * p * step * step)) / (2 * step * step * (q - p));
      if (s > z[k]) {
        z[k + 1] = s;
        break;
      }
      k--;
    }
    if (k < 0) z[0] = -1e30;
    v[++k] = q;
    z[k + 1] = 1e30;
  }
  if (k < 0) {
    for (let q = 0; q < n; q++) out[q] = 1e20;
    return;
  }
  let j = 0;
  for (let q = 0; q < n; q++) {
    while (z[j + 1] < q) j++;
    const p = v[j];
    out[q] = (q - p) * (q - p) * step * step + f[p];
  }
}

function find(req: SinusRequest): SinusResponse {
  const started = performance.now();
  const { data, dims, voxelMm, axes, up, bite, w0, lines, bone, plane } = req;
  const [ni, nj] = dims;
  const stride = [1, ni, ni * nj];
  const sU = stride[axes[0]];
  const sV = stride[axes[1]];
  const sW = stride[axes[2]];
  const nu = dims[axes[0]];
  const nv = dims[axes[1]];
  const nw = dims[axes[2]];
  const mmU = voxelMm[axes[0]];
  const mmV = voxelMm[axes[1]];
  const mmW = voxelMm[axes[2]];
  const none: SinusSide = { found: false, cm3: 0, liningMm: 0 };
  const empty = (): SinusResponse => ({ origin: [0, 0, 0], size: [0, 0, 0], label: new Uint8Array(0), far: new Uint8Array(0), sides: [{ ...none }, { ...none }], ms: Math.round(performance.now() - started) });

  // The middle line of the head and how far back the teeth go, from the jaw curve at the bite.
  const centre = lines[Math.min(lines.length - 1, Math.max(0, Math.round(bite) - w0))];
  const np = centre ? centre.length / 2 : 0;
  if (np < 4) return empty();
  let apex = 0;
  let most = -1;
  const span = Math.hypot(centre[2 * np - 2] - centre[0], centre[2 * np - 1] - centre[1]) || 1;
  for (let q = 0; q < np; q++) {
    const d = Math.abs((centre[2 * q] - centre[0]) * (centre[2 * np - 1] - centre[1]) - (centre[2 * q + 1] - centre[1]) * (centre[2 * np - 2] - centre[0])) / span;
    if (d > most) {
      most = d;
      apex = q;
    }
  }
  const arc = new Float32Array(np);
  const gap = (q: number, r: number) => Math.hypot(centre[2 * q] - centre[2 * r], centre[2 * q + 1] - centre[2 * r + 1]) * mmU;
  for (let q = apex + 1; q < np; q++) arc[q] = arc[q - 1] + gap(q, q - 1);
  for (let q = apex - 1; q >= 0; q--) arc[q] = arc[q + 1] - gap(q, q + 1);
  let left = apex;
  let right = apex;
  for (let q = 0; q < np; q++) {
    if (Math.abs(arc[q] + 48) < Math.abs(arc[left] + 48)) left = q;
    if (Math.abs(arc[q] - 48) < Math.abs(arc[right] - 48)) right = q;
  }
  const ax = centre[2 * apex];
  const ay = centre[2 * apex + 1];
  const mx = (centre[2 * left] + centre[2 * right]) / 2 - ax;
  const my = (centre[2 * left + 1] + centre[2 * right + 1]) / 2 - ay;
  const depth = Math.hypot(mx, my) * mmU;
  if (depth < 15) return empty();
  const bx = (mx * mmU) / depth;
  const by = (my * mmU) / depth;
  // For every place of the head: how far to the side of the middle line it is, and how far behind the front teeth.
  const side = new Float32Array(nu * nv);
  const back = new Float32Array(nu * nv);
  for (let b = 0; b < nv; b++) {
    for (let a = 0; a < nu; a++) {
      side[a + nu * b] = ((a - ax) * by - (b - ay) * bx) * mmU;
      back[a + nu * b] = ((a - ax) * bx + (b - ay) * by) * mmU;
    }
  }
  // The height of the occlusal plane over every place, as an index along the up axis; and from it,
  // how far (mm) above the plane a voxel is.
  const planeW = new Float32Array(nu * nv);
  let planeLow = 1e9;
  let planeHigh = -1e9;
  for (let b = 0; b < nv; b++) {
    for (let a = 0; a < nu; a++) {
      const w = (plane.point[axes[2]] - (((a + 0.5) * mmU - plane.point[axes[0]]) * plane.normal[axes[0]] + ((b + 0.5) * mmV - plane.point[axes[1]]) * plane.normal[axes[1]]) / plane.normal[axes[2]]) / mmW - 0.5;
      planeW[a + nu * b] = w;
      if (w < planeLow) planeLow = w;
      if (w > planeHigh) planeHigh = w;
    }
  }
  const above = (c: number, w: number) => up * (w - planeW[c]) * mmW;

  // 1. The level of soft tissue, then of the air inside the head.
  const all = new Float64Array(256);
  const here = new Float64Array(256);
  let hereN = 0;
  for (let w = 0; w < nw; w += 2) {
    for (let b = 0; b < nv; b += 2) {
      for (let a = 0; a < nu; a += 2) {
        const value = data[a * sU + b * sV + w * sW];
        all[value]++;
        const c = a + nu * b;
        const h = above(c, w);
        if (h <= 14 || h >= 46) continue;
        const s = Math.abs(side[c]);
        if (s > 10 && s < 36 && back[c] > 0.4 * depth && back[c] < depth + 10) {
          here[value]++;
          hereN++;
        }
      }
    }
  }
  let softN = 0;
  for (let value = 13; value < bone; value++) softN += all[value];
  let soft = 13;
  for (let run = 0; soft < bone; soft++) {
    run += all[soft];
    if (run >= softN / 2) break;
  }
  const smooth = new Float64Array(256);
  for (let value = 0; value < 256; value++) {
    let sum = 0;
    for (let e = -3; e <= 3; e++) if (value + e >= 0 && value + e < 256) sum += here[value + e];
    smooth[value] = sum / 7;
  }
  const limit = Math.floor(0.62 * soft);
  let airPeak = 0;
  for (let value = 1; value < limit; value++) if (smooth[value] > smooth[airPeak]) airPeak = value;
  let softPeak = limit;
  for (let value = limit; value < bone; value++) if (smooth[value] > smooth[softPeak]) softPeak = value;
  const level = smooth[airPeak] > 0.002 * hereN ? (airPeak + softPeak) / 2 : 0.6 * soft;

  // 2. The part of the head looked at, as a block of its own with one spare voxel all round.
  let a0 = nu, a1 = -1, b0 = nv, b1 = -1;
  for (let b = 0; b < nv; b++) {
    for (let a = 0; a < nu; a++) {
      const c = a + nu * b;
      if (Math.abs(side[c]) < BOX_SIDE && back[c] > -2 && back[c] < depth + BOX_BEHIND) {
        if (a < a0) a0 = a;
        if (a > a1) a1 = a;
        if (b < b0) b0 = b;
        if (b > b1) b1 = b;
      }
    }
  }
  let wA = nw, wB = -1;
  // Every slice that can hold anything from a little under the plane upwards.
  for (let w = 0; w < nw; w++) {
    if (up * (w - (up > 0 ? planeLow : planeHigh)) * mmW > -LINING) {
      if (w < wA) wA = w;
      if (w > wB) wB = w;
    }
  }
  if (a1 < 0 || wB < 0) return empty();
  // Whether the scan stops at the top of the part looked at: a sinus may then be cut through.
  const cutTop = up > 0 ? wB === nw - 1 : wA === 0;
  a0 = Math.max(0, a0 - 1);
  b0 = Math.max(0, b0 - 1);
  a1 = Math.min(nu - 1, a1 + 1);
  b1 = Math.min(nv - 1, b1 + 1);
  const sa = a1 - a0 + 1;
  const sb = b1 - b0 + 1;
  const sw = wB - wA + 1;
  // The block is laid out along i, j, k like the copy itself, whichever way the head lies in it.
  const n3: [number, number, number] = [0, 0, 0];
  n3[axes[0]] = sa;
  n3[axes[1]] = sb;
  n3[axes[2]] = sw;
  const t3 = [1, n3[0], n3[0] * n3[1]];
  const tU = t3[axes[0]];
  const tV = t3[axes[1]];
  const tW = t3[axes[2]];
  const N = sa * sb * sw;
  const around = [tU, -tU, tV, -tV, tW, -tW];
  // 1: air where a sinus may be. 2: other air above the bite. Nothing on the block's own faces.
  const air = new Uint8Array(N);
  const deep = new Uint8Array(N);
  for (let z = 1; z < sw - 1; z++) {
    const w = wA + z;
    for (let y = 1; y < sb - 1; y++) {
      for (let x = 1; x < sa - 1; x++) {
        const a = a0 + x;
        const b = b0 + y;
        if (data[a * sU + b * sV + w * sW] >= level) continue;
        const c = a + nu * b;
        const h = above(c, w);
        if (h <= 0) continue;
        const l = x * tU + y * tV + z * tW;
        const inBox = h > BOX_ABOVE && Math.abs(side[c]) < BOX_SIDE && back[c] > -2 && back[c] < depth + BOX_BEHIND;
        air[l] = inBox ? 1 : 2;
        if (inBox) deep[l] = 255;
      }
    }
  }
  // Where the scan stops at the top, the air is taken to go on above it: a sinus the scan cuts
  // through is then not worn away from above as if it had a roof there, and what is left of it is
  // enough to be found. (The block's top face, which holds nothing, stands in for that air while
  // the depths are worked out.)
  const topZ = up > 0 ? sw - 1 : 0;
  if (cutTop) {
    for (let y = 1; y < sb - 1; y++) {
      for (let x = 1; x < sa - 1; x++) {
        const l = x * tU + y * tV + topZ * tW;
        if (deep[l - up * tW]) deep[l] = 255;
      }
    }
  }
  // How deep inside that air each voxel is, in steps.
  for (let l = 0; l < N; l++) {
    const d = deep[l];
    if (d) {
      const m = Math.min(deep[l - tU], deep[l - tV], deep[l - tW]) + 1;
      if (m < d) deep[l] = m;
    }
  }
  for (let l = N - 1; l >= 0; l--) {
    const d = deep[l];
    if (d) {
      const m = Math.min(deep[l + tU], deep[l + tV], deep[l + tW]) + 1;
      if (m < d) deep[l] = m;
    }
  }

  // The open air round the head, so that it is never taken for a sinus: all the air of these
  // slices, right across the scan, with the same layer taken off as below; whatever of it then
  // still reaches the side of the scan is open air. (Not the top of the scan: a sinus may be cut
  // off there. A sinus is shut away from the side of the scan by its own walls, and from the nose
  // by the layer taken off.) Worked out for each depth of layer when it is first asked for.
  const wide = nu * nv;
  const allDeep = new Uint8Array(wide * sw);
  for (let z = 0; z < sw; z++) {
    const w = (wA + z) * sW;
    const base = z * wide;
    for (let b = 0; b < nv; b++) for (let a = 0; a < nu; a++) if (data[a * sU + b * sV + w] < level) allDeep[base + a + nu * b] = 255;
  }
  // (Beyond the scan, in every direction, counts as air: the open air is not worn away where the scan stops.)
  for (let z = 0; z < sw; z++) {
    for (let b = 0; b < nv; b++) {
      for (let a = 0; a < nu; a++) {
        const l = a + nu * b + wide * z;
        const d = allDeep[l];
        if (!d) continue;
        const m = Math.min(a > 0 ? allDeep[l - 1] : 255, b > 0 ? allDeep[l - nu] : 255, z > 0 ? allDeep[l - wide] : 255);
        if (m + 1 < d) allDeep[l] = m + 1;
      }
    }
  }
  for (let z = sw - 1; z >= 0; z--) {
    for (let b = nv - 1; b >= 0; b--) {
      for (let a = nu - 1; a >= 0; a--) {
        const l = a + nu * b + wide * z;
        const d = allDeep[l];
        if (!d) continue;
        const m = Math.min(a < nu - 1 ? allDeep[l + 1] : 255, b < nv - 1 ? allDeep[l + nu] : 255, z < sw - 1 ? allDeep[l + wide] : 255);
        if (m + 1 < d) allDeep[l] = m + 1;
      }
    }
  }
  const openAir = (r: number): Uint8Array => {
    const open = new Uint8Array(wide * sw);
    const todo = new Int32Array(wide * sw);
    let tail = 0;
    const take = (l: number) => {
      if (allDeep[l] > r && !open[l]) {
        open[l] = 1;
        todo[tail++] = l;
      }
    };
    for (let z = 0; z < sw; z++) {
      for (let b = 0; b < nv; b++) {
        take(nu * b + wide * z);
        take(nu - 1 + nu * b + wide * z);
      }
      for (let a = 0; a < nu; a++) {
        take(a + wide * z);
        take(a + nu * (nv - 1) + wide * z);
      }
    }
    for (let head = 0; head < tail; head++) {
      const l = todo[head];
      const a = l % nu;
      const b = Math.floor(l / nu) % nv;
      const z = Math.floor(l / wide);
      if (a > 0) take(l - 1);
      if (a < nu - 1) take(l + 1);
      if (b > 0) take(l - nu);
      if (b < nv - 1) take(l + nu);
      if (z > 0) take(l - wide);
      if (z < sw - 1) take(l + wide);
    }
    return open;
  };

  if (cutTop) for (let y = 0; y < sb; y++) for (let x = 0; x < sa; x++) deep[x * tU + y * tV + topZ * tW] = 0;

  const label = new Uint8Array(N);
  const piece = new Int32Array(N);
  const queue = new Int32Array(N);
  const voxelCm3 = (mmU * mmV * mmW) / 1000;
  const sides: [SinusSide, SinusSide] = [{ ...none }, { ...none }];
  const place = (l: number): [number, number, number] => {
    const c = [l % n3[0], Math.floor(l / n3[0]) % n3[1], Math.floor(l / t3[2])];
    return [c[axes[0]], c[axes[1]], c[axes[2]]];
  };
  for (let pass = 0; pass < BITES.length; pass++) {
    if (sides[0].found && sides[1].found) break;
    const r = Math.max(2, Math.round(BITES[pass] / mmU));
    const open = openAir(r);
    piece.fill(0);
    let pieces = 0;
    const best: { id: number; count: number; first: number }[] = [
      { id: 0, count: 0, first: 0 },
      { id: 0, count: 0, first: 0 },
    ];
    for (let l0 = 0; l0 < N; l0++) {
      if (deep[l0] <= r || piece[l0]) continue;
      const id = ++pieces;
      let head = 0;
      let tail = 0;
      queue[tail++] = l0;
      piece[l0] = id;
      let sx = 0, sy = 0, sz = 0;
      let low = 1e9;
      let atTop = false;
      while (head < tail) {
        const l = queue[head++];
        const [x, y, z] = place(l);
        if (cutTop && z === topZ - up) atTop = true;
        sx += x;
        sy += y;
        sz += z;
        const h = above(a0 + x + nu * (b0 + y), wA + z);
        if (h < low) low = h;
        for (let k = 0; k < 6; k++) {
          const m = l + around[k];
          if (deep[m] > r && !piece[m]) {
            piece[m] = id;
            queue[tail++] = m;
          }
        }
      }
      const cm3 = tail * voxelCm3;
      // (A sinus the scan cuts through shows only its lowest part: less of it is asked for, and its middle may lie lower.)
      if (cm3 < (atTop ? CUT_LEAST[pass] : LEAST[pass]) || cm3 > MOST || low < LOWEST) continue;
      // Open to the air round the head: that air, not a sinus.
      {
        const [x, y, z] = place(l0);
        if (open[a0 + x + nu * (b0 + y) + wide * z]) continue;
      }
      const c = a0 + Math.round(sx / tail) + nu * (b0 + Math.round(sy / tail));
      const h = above(c, wA + sz / tail);
      if ((h < ABOVE[0] && !atTop) || h > ABOVE[1] || back[c] < 0.45 * depth || back[c] > depth + 18) continue;
      for (let which = 0; which < 2; which++) {
        const s = side[c] * (which ? 1 : -1);
        if (s >= SIDE[0] && s <= SIDE[1] && !sides[which].found && tail > best[which].count) best[which] = { id, count: tail, first: l0 };
      }
    }
    for (let which = 0; which < 2; which++) {
      if (!best[which].id) continue;
      // 3. Grown back through the air, a little further than was taken off.
      const mine = which + 1;
      let edge: number[] = [];
      for (let l = 0; l < N; l++) {
        if (piece[l] === best[which].id) {
          label[l] = mine;
          edge.push(l);
        }
      }
      for (let round = 0; round < r + 2 && edge.length; round++) {
        const reached: number[] = [];
        for (const l of edge) {
          for (let k = 0; k < 6; k++) {
            const m = l + around[k];
            if (air[m] && !label[m]) {
              label[m] = mine;
              reached.push(m);
            }
          }
        }
        edge = reached;
      }
      sides[which].found = true;
    }
  }
  if (!sides[0].found && !sides[1].found) return empty();

  // 4. The floor: under the lowest air of each column, down through the lining to bone.
  const reach = Math.round(LINING / mmW);
  const linings: number[][] = [[], []];
  const counts = [0, 0];
  for (let y = 1; y < sb - 1; y++) {
    for (let x = 1; x < sa - 1; x++) {
      let lowest = -1;
      for (let e = 0; e < sw; e++) {
        const z = up > 0 ? e : sw - 1 - e;
        const mine = label[x * tU + y * tV + z * tW];
        if (mine === 1 || mine === 2) {
          lowest = z;
          break;
        }
      }
      if (lowest < 0) continue;
      const mine = label[x * tU + y * tV + lowest * tW];
      for (let e = 1; e <= reach; e++) {
        const z = lowest - up * e;
        if (z < 0 || z >= sw) break;
        if (data[(a0 + x) * sU + (b0 + y) * sV + (wA + z) * sW] >= bone) {
          for (let g = 1; g < e; g++) label[x * tU + y * tV + (lowest - up * g) * tW] = mine + 4;
          linings[mine - 1].push((e - 1) * mmW);
          break;
        }
      }
    }
  }
  for (let l = 0; l < N; l++) {
    if (label[l] !== 1 && label[l] !== 2) continue;
    counts[label[l] - 1]++;
  }
  for (let which = 0; which < 2; which++) {
    if (!sides[which].found) continue;
    const sorted = linings[which].sort((p, q) => p - q);
    sides[which].cm3 = counts[which] * voxelCm3;
    sides[which].liningMm = sorted.length ? sorted[sorted.length >> 1] : 0;
  }

  // 5. A block round the sinuses, and in it how far each voxel is from one.
  let x0 = sa, x1 = -1, y0 = sb, y1 = -1, z0 = sw, z1 = -1;
  for (let l = 0; l < N; l++) {
    if (!label[l]) continue;
    const [x, y, z] = place(l);
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  const growU = Math.ceil(AROUND / mmU);
  const growV = Math.ceil(AROUND / mmV);
  const growW = Math.ceil(AROUND / mmW);
  // In the copy's own places now, where the block may reach past the part looked at.
  const ua = Math.max(0, a0 + x0 - growU);
  const ub = Math.min(nu - 1, a0 + x1 + growU);
  const va = Math.max(0, b0 + y0 - growV);
  const vb = Math.min(nv - 1, b0 + y1 + growV);
  const wa = Math.max(0, wA + z0 - growW);
  const wb = Math.min(nw - 1, wA + z1 + growW);
  const mu = ub - ua + 1;
  const mv = vb - va + 1;
  const mw = wb - wa + 1;
  const size: [number, number, number] = [0, 0, 0];
  size[axes[0]] = mu;
  size[axes[1]] = mv;
  size[axes[2]] = mw;
  const origin: [number, number, number] = [0, 0, 0];
  origin[axes[0]] = ua;
  origin[axes[1]] = va;
  origin[axes[2]] = wa;
  const q3 = [1, size[0], size[0] * size[1]];
  const qU = q3[axes[0]];
  const qV = q3[axes[1]];
  const qW = q3[axes[2]];
  const M = mu * mv * mw;
  const outLabel = new Uint8Array(M);
  const square = new Float64Array(M).fill(1e20);
  for (let w = wa; w <= wb; w++) {
    const z = w - wA;
    if (z < 0 || z >= sw) continue;
    for (let b = vb; b >= va; b--) {
      const y = b - b0;
      if (y < 0 || y >= sb) continue;
      for (let a = ua; a <= ub; a++) {
        const x = a - a0;
        if (x < 0 || x >= sa) continue;
        const mine = label[x * tU + y * tV + z * tW];
        if (!mine) continue;
        const o = (a - ua) * qU + (b - va) * qV + (w - wa) * qW;
        outLabel[o] = mine;
        square[o] = 0;
      }
    }
  }
  const longest = Math.max(mu, mv, mw);
  const line = new Float64Array(longest);
  const got = new Float64Array(longest);
  const hull = new Int32Array(longest);
  const cuts = new Float64Array(longest + 1);
  for (const [count, step, mmStep, others] of [
    [mu, qU, mmU, [[mv, qV], [mw, qW]]],
    [mv, qV, mmV, [[mu, qU], [mw, qW]]],
    [mw, qW, mmW, [[mu, qU], [mv, qV]]],
  ] as [number, number, number, [number, number][]][]) {
    for (let p = 0; p < others[0][0]; p++) {
      for (let q = 0; q < others[1][0]; q++) {
        const base = p * others[0][1] + q * others[1][1];
        for (let e = 0; e < count; e++) line[e] = square[base + e * step];
        nearest(line, count, mmStep, got, hull, cuts);
        for (let e = 0; e < count; e++) square[base + e * step] = got[e];
      }
    }
  }
  const far = new Uint8Array(M);
  for (let o = 0; o < M; o++) far[o] = Math.min(255, Math.round(Math.sqrt(square[o]) * 10));
  return { origin, size, label: outLabel, far, sides, ms: Math.round(performance.now() - started) };
}

self.onmessage = (e: MessageEvent<SinusRequest>) => {
  const response = find(e.data);
  (self as unknown as Worker).postMessage(response, [response.label.buffer, response.far.buffer]);
};
