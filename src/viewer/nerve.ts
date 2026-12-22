// The mandibular (nerve) canals. Each side of the lower jaw is straightened along the jaw curve
// at the scan's full detail, a little at a time so the page never waits, and traced in the
// background (see nerve.worker.ts). What comes back is a proposal, drawn dashed where the line
// lies on what looks like canal. It counts for nothing until the user accepts it, or corrects it by clicking
// the canal in a few places: the trace then passes through every clicked point.

import NerveWorker from './nerve.worker?worker&inline';
import type { NerveBlock, NerveRetrace, NerveTrace } from './nerve.worker';
import type { JawWhere, OcclusalPlane } from './jaws.worker';
import type { Volume3D } from './volume3d';
import type { PaneView } from './measure';
import type { Volume } from '../volume';

type Vec3 = [number, number, number];

export const NERVE_COLOR = '#ffaa3c';
/** An implant closer to a canal than this (mm) is flagged. */
export const NERVE_NEAR_MM = 2;
/** The canal is taken as a tube of this radius (mm) round the traced line. */
export const CANAL_MM = 1.5;

/** The straightened block: sample spacing (mm), from where to where along the jaw curve, how far across, and from how far under the occlusal plane to how far over it. */
const STEP = 0.3;
const ALONG = [14, 98];
const ACROSS = 9;
const HEIGHT = [-46, 18];
/** A clicked point makes the line the user's for this far (mm) either side of it, and all the way between two points. */
const OWN_MM = 5;
/** A proposal is shown where a clear tube runs unbroken for this long (mm), and offered at all only if that covers this share of the jaw. */
const RUN_MM = 6;
const ENOUGH = 0.4;

export interface NerveGap {
  /** Bone between the implant and the canal (mm); negative when the implant reaches into it. */
  mm: number;
  /** The nearest places of the two, on the implant and on the canal's edge (mm of the scan). */
  from: Vec3;
  to: Vec3;
}

interface Side {
  ns: number;
  nh: number;
  nd: number;
  /** For each step along the jaw: the height of the occlusal plane there, as an index of the copy. */
  plane: Float32Array;
  /** For each height of the copy from `row0` and each step: the jaw curve there and the direction across it, in the copy's voxels. */
  row0: number;
  rows: number;
  cu: Float32Array;
  cv: Float32Array;
  nu: Float32Array;
  nv: Float32Array;
  /** The traced line: h and d for each step; where a clear tube lies under it; and its places in the scan (voxels). */
  line: Int16Array | null;
  shown: Uint8Array | null;
  points: Float32Array | null;
  /** For each step: 2 where the line is the user's (accepted, or near or between points they clicked), 1 where it is proposed over a clear tube, 0 where the tracer only joined things up. */
  kind: Uint8Array | null;
  /** True once the user has accepted the whole line. */
  all: boolean;
  /** Which way across the block is towards the cheek. */
  cheek: number;
  /** Where the canal seems to leave the bone (the mental foramen), as a place in the scan (voxels), and the step it is at; null when not found. */
  foramen: Vec3 | null;
  first: number;
  last: number;
  /** Points the user clicked, as s, h, d each. */
  anchors: number[];
  state: 'none' | 'proposed' | 'accepted';
  asked: number;
}

export class Nerve {
  shown = true;
  private worker: Worker | null = null;
  private sides: Side[] = [];
  private volume: Volume | null = null;
  private factor: Vec3 = [1, 1, 1];
  private copyMm: Vec3 = [0.5, 0.5, 0.5];
  private axes: Vec3 = [0, 1, 2];
  private up = 1;
  private timer: number | null = null;
  private held: { side: number; index: number } | null = null;
  /** True until both sides have been traced once. */
  busy = false;

  constructor(private onChange: () => void) {}

  /** How many canals are proposed and how many accepted. */
  get status(): { proposed: number; accepted: number; busy: boolean } {
    // A side counts as proposed while any of its line is still only that, and as accepted once any of it is the user's.
    const has = (s: Side, own: boolean) => s.state !== 'none' && !!s.kind && s.kind.some((k) => k !== 255 && (k === 2) === own);
    return { proposed: this.sides.filter((s) => has(s, false)).length, accepted: this.sides.filter((s) => has(s, true)).length, busy: this.busy };
  }

  /** The traced lines, for the panoramic: places in the scan (voxels), which steps to draw, and whether still only proposed. */
  lines(): { points: Float32Array; kind: Uint8Array }[] {
    if (!this.shown) return [];
    return this.sides.filter((s) => s.points && s.kind && s.state !== 'none').map((s) => ({ points: s.points!, kind: s.kind! }));
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.worker?.terminate();
    this.worker = null;
    this.sides = [];
    this.volume = null;
    this.held = null;
    this.busy = false;
  }

  start(volume: Volume, copy: Volume3D, where: JawWhere, plane: OcclusalPlane, bone: number, inLowerJaw: (i: number, j: number, k: number) => boolean): void {
    this.stop();
    this.volume = volume;
    this.copyMm = copy.voxelMm;
    this.factor = [0, 1, 2].map((a) => Math.max(1, Math.round(copy.voxelMm[a] / volume.spacing[a]))) as Vec3;
    this.axes = where.axes;
    this.up = where.up;
    const sides = [-1, 1].map((sign) => this.lay(copy, where, plane, sign)).filter((s): s is Side => s !== null);
    if (!sides.length) return;
    this.sides = sides;
    this.busy = true;
    const worker = (this.worker = new NerveWorker());
    worker.onmessage = (e: MessageEvent<NerveTrace>) => {
      if (worker !== this.worker) return;
      this.took(e.data);
    };
    // The block of each side is filled a few steps at a time, between other work, then handed over.
    let side = 0;
    let step = 0;
    let values = new Float32Array(sides[0].ns * sides[0].nh * sides[0].nd);
    let jaw = new Uint8Array(values.length);
    const some = () => {
      this.timer = null;
      const s = sides[side];
      const until = performance.now() + 5;
      while (step < s.ns && performance.now() < until) this.fill(s, step++, values, jaw, inLowerJaw);
      if (step >= s.ns) {
        const block: NerveBlock = { type: 'block', side, ns: s.ns, nh: s.nh, nd: s.nd, step: STEP, values, jaw, bone, from: ALONG[0], cheek: s.cheek, floor: HEIGHT[0], anchors: [] };
        worker.postMessage(block, [values.buffer, jaw.buffer]);
        side++;
        step = 0;
        if (side >= sides.length) return;
        values = new Float32Array(sides[side].ns * sides[side].nh * sides[side].nd);
        jaw = new Uint8Array(values.length);
      }
      this.timer = window.setTimeout(some, 12);
    };
    this.timer = window.setTimeout(some, 400);
  }

  /** Lays out the straightened block of one side: where each of its samples is in the scan. */
  private lay(copy: Volume3D, where: JawWhere, plane: OcclusalPlane, sign: number): Side | null {
    const { axes, up, bite, w0, lines } = where;
    const mm = copy.voxelMm;
    const mmU = mm[axes[0]];
    const mmV = mm[axes[1]];
    const mmW = mm[axes[2]];
    const nw = copy.dims[axes[2]];
    const centre = lines[Math.min(lines.length - 1, Math.max(0, Math.round(bite) - w0))];
    const np = centre ? centre.length / 2 : 0;
    if (np < 4) return null;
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
    // Which point of the curve (a whole number and a part) lies each step along it, going out from the front.
    const at: number[] = [];
    let run = 0;
    let q = apex;
    for (let target = ALONG[0]; target < ALONG[1]; target += STEP) {
      for (;;) {
        const next = q + sign;
        if (next < 0 || next >= np) break;
        const piece = Math.hypot(centre[2 * next] - centre[2 * q], centre[2 * next + 1] - centre[2 * q + 1]) * mmU;
        if (run + piece >= target) {
          at.push(q + (sign * (target - run)) / (piece || 1));
          break;
        }
        run += piece;
        q = next;
      }
      if (at.length < Math.round((target - ALONG[0]) / STEP) + 1) break;
    }
    const ns = at.length;
    if (ns < 40) return null;
    const nh = Math.round((HEIGHT[1] - HEIGHT[0]) / STEP);
    const nd = Math.round((2 * ACROSS) / STEP) + 1;
    const on = (line: Float32Array, where_: number, part: number) => {
      const i0 = Math.min(np - 1, Math.max(0, Math.floor(where_)));
      const i1 = Math.min(np - 1, i0 + 1);
      const f = where_ - i0;
      return line[2 * i0 + part] * (1 - f) + line[2 * i1 + part] * f;
    };
    const planeAt = new Float32Array(ns);
    let low = 1e9;
    let high = -1e9;
    for (let s = 0; s < ns; s++) {
      const u = on(centre, at[s], 0);
      const v = on(centre, at[s], 1);
      const w = (plane.point[axes[2]] - (((u + 0.5) * mmU - plane.point[axes[0]]) * plane.normal[axes[0]] + ((v + 0.5) * mmV - plane.point[axes[1]]) * plane.normal[axes[1]]) / plane.normal[axes[2]]) / mmW - 0.5;
      planeAt[s] = w;
      for (const h of HEIGHT) {
        const reach = w + (up * h) / mmW;
        if (reach < low) low = reach;
        if (reach > high) high = reach;
      }
    }
    const row0 = Math.max(0, Math.floor(low) - 1);
    const rows = Math.min(nw - 1, Math.ceil(high) + 1) - row0 + 1;
    if (rows < 2) return null;
    const cu = new Float32Array(rows * ns);
    const cv = new Float32Array(rows * ns);
    const nu = new Float32Array(rows * ns);
    const nv = new Float32Array(rows * ns);
    // The curve has a corner behind the teeth: it is rounded off over a few millimetres, so the
    // slices across the jaw do not fan out there.
    const r = Math.max(1, Math.round((Math.sqrt(4 * (4 / STEP) * (4 / STEP) + 1) - 1) / 2));
    const a = new Float32Array(ns);
    const b = new Float32Array(ns);
    const even = (line: Float32Array) => {
      for (let pass = 0; pass < 3; pass++) {
        let sum = 0;
        for (let e = -r; e <= r; e++) sum += line[Math.min(ns - 1, Math.max(0, e))];
        for (let e = 0; e < ns; e++) {
          a[e] = sum / (2 * r + 1);
          sum += line[Math.min(ns - 1, e + r + 1)] - line[Math.max(0, e - r)];
        }
        line.set(a);
      }
    };
    for (let row = 0; row < rows; row++) {
      const line = lines[Math.min(lines.length - 1, Math.max(0, row0 + row - w0))];
      const us = new Float32Array(ns);
      for (let s = 0; s < ns; s++) {
        us[s] = on(line, at[s], 0);
        b[s] = on(line, at[s], 1);
      }
      even(us);
      const vs = b.slice();
      even(vs);
      for (let s = 0; s < ns; s++) {
        const p = Math.max(0, s - 1);
        const n = Math.min(ns - 1, s + 1);
        const tu = us[n] - us[p];
        const tv = vs[n] - vs[p];
        const len = Math.hypot(tu, tv) || 1;
        cu[row * ns + s] = us[s];
        cv[row * ns + s] = vs[s];
        nu[row * ns + s] = -tv / len;
        nv[row * ns + s] = tu / len;
      }
    }
    // Which way across is towards the cheek: away from the middle of the whole curve.
    let mu = 0;
    let mv = 0;
    for (let e = 0; e < np; e++) {
      mu += centre[2 * e] / np;
      mv += centre[2 * e + 1] / np;
    }
    const half = (ns >> 1) + (rows >> 1) * ns;
    const cheek = (cu[half] - mu) * nu[half] + (cv[half] - mv) * nv[half] > 0 ? 1 : -1;
    return { ns, nh, nd, plane: planeAt, row0, rows, cu, cv, nu, nv, line: null, shown: null, kind: null, all: false, cheek, foramen: null, first: 0, last: 0, points: null, anchors: [], state: 'none', asked: 0 };
  }

  /** Where a sample of a side's block is in the scan, in its voxels. */
  private place(side: Side, s: number, h: number, d: number): Vec3 {
    const mmU = this.copyMm[this.axes[0]];
    const mmW = this.copyMm[this.axes[2]];
    const s0 = Math.min(side.ns - 1, Math.max(0, Math.round(s)));
    const w = side.plane[s0] + (this.up * (HEIGHT[0] + h * STEP)) / mmW;
    const row = Math.min(side.rows - 1.001, Math.max(0, w - side.row0));
    const r0 = Math.floor(row);
    const f = row - r0;
    const l0 = r0 * side.ns + s0;
    const l1 = l0 + side.ns;
    const across = (-ACROSS + d * STEP) / mmU;
    const copy: Vec3 = [0, 0, 0];
    copy[this.axes[0]] = side.cu[l0] * (1 - f) + side.cu[l1] * f + (side.nu[l0] * (1 - f) + side.nu[l1] * f) * across;
    copy[this.axes[1]] = side.cv[l0] * (1 - f) + side.cv[l1] * f + (side.nv[l0] * (1 - f) + side.nv[l1] * f) * across;
    copy[this.axes[2]] = w;
    const g = this.factor;
    return [copy[0] * g[0] + (g[0] - 1) / 2, copy[1] * g[1] + (g[1] - 1) / 2, copy[2] * g[2] + (g[2] - 1) / 2];
  }

  /** The step, height and place across of a side's block nearest a place of the scan (voxels), or null when that is outside it. */
  private find(side: Side, voxel: Vec3): [number, number, number] | null {
    const g = this.factor;
    const copy = [(voxel[0] - (g[0] - 1) / 2) / g[0], (voxel[1] - (g[1] - 1) / 2) / g[1], (voxel[2] - (g[2] - 1) / 2) / g[2]];
    const u = copy[this.axes[0]];
    const v = copy[this.axes[1]];
    const w = copy[this.axes[2]];
    const mmU = this.copyMm[this.axes[0]];
    const mmW = this.copyMm[this.axes[2]];
    const row = Math.round(w - side.row0);
    if (row < 0 || row >= side.rows) return null;
    let best = -1;
    let least = 1e9;
    for (let s = 0; s < side.ns; s++) {
      const l = row * side.ns + s;
      const du = u - side.cu[l];
      const dv = v - side.cv[l];
      // Along the curve's own direction this place should be level with the step.
      const off = Math.abs(du * side.nv[l] - dv * side.nu[l]);
      if (off < least) {
        least = off;
        best = s;
      }
    }
    if (best < 0 || least * mmU > 2) return null;
    const l = row * side.ns + best;
    const across = ((u - side.cu[l]) * side.nu[l] + (v - side.cv[l]) * side.nv[l]) * mmU;
    const h = ((this.up * (w - side.plane[best]) * mmW) - HEIGHT[0]) / STEP;
    const d = (across + ACROSS) / STEP;
    if (h < 0 || h > side.nh - 1 || d < 0 || d > side.nd - 1) return null;
    return [best, h, d];
  }

  private fill(side: Side, s: number, values: Float32Array, jaw: Uint8Array, inLowerJaw: (i: number, j: number, k: number) => boolean): void {
    const vol = this.volume!;
    const [ni, nj, nk] = vol.dims;
    const data = vol.data;
    const g = this.factor;
    let l = s * side.nh * side.nd;
    for (let h = 0; h < side.nh; h++) {
      for (let d = 0; d < side.nd; d++, l++) {
        const p = this.place(side, s, h, d);
        const x = Math.min(ni - 1.001, Math.max(0, p[0]));
        const y = Math.min(nj - 1.001, Math.max(0, p[1]));
        const z = Math.min(nk - 1.001, Math.max(0, p[2]));
        const i = Math.floor(x);
        const j = Math.floor(y);
        const k = Math.floor(z);
        const fx = x - i;
        const fy = y - j;
        const fz = z - k;
        const o = i + ni * (j + nj * k);
        const below = (data[o] * (1 - fx) + data[o + 1] * fx) * (1 - fy) + (data[o + ni] * (1 - fx) + data[o + ni + 1] * fx) * fy;
        const o2 = o + ni * nj;
        const over = (data[o2] * (1 - fx) + data[o2 + 1] * fx) * (1 - fy) + (data[o2 + ni] * (1 - fx) + data[o2 + ni + 1] * fx) * fy;
        values[l] = below * (1 - fz) + over * fz;
        jaw[l] = inLowerJaw(Math.round((p[0] - (g[0] - 1) / 2) / g[0]), Math.round((p[1] - (g[1] - 1) / 2) / g[1]), Math.round((p[2] - (g[2] - 1) / 2) / g[2])) ? 1 : 0;
      }
    }
  }

  private took(t: NerveTrace): void {
    const side = this.sides[t.side];
    if (!side) return;
    side.line = t.line;
    const points = new Float32Array(3 * side.ns);
    for (let s = 0; s < side.ns; s++) points.set(this.place(side, s, t.line[2 * s], t.line[2 * s + 1]), 3 * s);
    side.points = points;
    // The canal ends at the mental foramen, where one was found: in front of it there is nothing to show, unless the user has marked a point there.
    side.foramen = t.foramen ? this.place(side, t.foramen[0], t.foramen[1], t.line[2 * t.foramen[0] + 1]) : null;
    side.first = t.first;
    side.last = t.last;
    // Where a clear tube runs under it for long enough to be believed.
    const shown = new Uint8Array(side.ns);
    const least = Math.round(RUN_MM / STEP);
    for (let s = 0; s < side.ns; ) {
      if (!t.clear[s]) {
        s++;
        continue;
      }
      let end = s;
      let gap = 0;
      for (let e = s; e < side.ns && gap <= 3; e++) {
        if (t.clear[e]) {
          end = e;
          gap = 0;
        } else gap++;
      }
      if (end - s + 1 >= least) shown.fill(1, s, end + 1);
      s = end + 1;
    }
    side.shown = shown;
    let n = 0;
    for (let s = t.first; s <= t.last; s++) n += shown[s];
    // Nothing is proposed when the line found no canal at all (it then runs between no two steps).
    side.state = side.anchors.length || side.all ? 'accepted' : t.last > t.first && n >= ENOUGH * (t.last - t.first + 1) ? 'proposed' : 'none';
    this.own(side);
    if (this.sides.every((s) => s.line)) this.busy = false;
    this.onChange();
  }

  /** Works out which of a side's line is the user's: all of it once accepted, else near and between the points they clicked. */
  private own(side: Side): void {
    if (!side.shown) return;
    const kind = Uint8Array.from(side.shown);
    if (side.all) kind.fill(2);
    else if (side.anchors.length) {
      const reach = Math.round(OWN_MM / STEP);
      let first = 1e9;
      let last = -1e9;
      for (let q = 0; q < side.anchors.length; q += 3) {
        first = Math.min(first, side.anchors[q]);
        last = Math.max(last, side.anchors[q]);
      }
      kind.fill(2, Math.max(0, Math.round(first) - reach), Math.min(side.ns, Math.round(last) + reach + 1));
    }
    // 255: in front of the mental foramen, where there is no canal to show.
    kind.fill(255, 0, Math.min(side.ns, side.first));
    kind.fill(255, Math.min(side.ns, side.last + 1));
    side.kind = kind;
  }

  private retrace(index: number): void {
    const side = this.sides[index];
    if (!side || !this.worker) return;
    const message: NerveRetrace = { type: 'retrace', side: index, anchors: side.anchors.slice() };
    this.worker.postMessage(message);
  }

  /** Takes every proposed canal as it stands. */
  accept(): void {
    for (const side of this.sides) {
      if (side.state === 'none' || !side.line) continue;
      side.all = true;
      side.state = 'accepted';
      this.own(side);
    }
    this.onChange();
  }

  /** Forgets the user's points and anything accepted: back to what the viewer proposes. */
  clear(): void {
    this.sides.forEach((side, index) => {
      side.anchors = [];
      side.all = false;
      side.state = 'none';
      this.retrace(index);
    });
    this.onChange();
  }

  // ---- the plane of a view ---------------------------------------------------------------

  private seen(view: PaneView): { at: (voxel: ArrayLike<number>, from: number) => [number, number, number]; perMm: number } {
    const sp = this.volume!.spacing;
    const f = view.frame;
    const um: Vec3 = [f.eu[0] * sp[0], f.eu[1] * sp[1], f.eu[2] * sp[2]];
    const vm: Vec3 = [f.ev[0] * sp[0], f.ev[1] * sp[1], f.ev[2] * sp[2]];
    const n: Vec3 = [um[1] * vm[2] - um[2] * vm[1], um[2] * vm[0] - um[0] * vm[2], um[0] * vm[1] - um[1] * vm[0]];
    const nl = Math.hypot(n[0], n[1], n[2]) || 1;
    const uu = um[0] * um[0] + um[1] * um[1] + um[2] * um[2];
    const vv = vm[0] * vm[0] + vm[1] * vm[1] + vm[2] * vm[2];
    const [x0, y0] = view.toScreen(0, 0);
    const [x1, y1] = view.toScreen(1, 0);
    return {
      // A place of the scan as this view's plane sees it: across, down, and how far (mm) off the plane.
      at: (voxel, from) => {
        const d0 = (voxel[from] - f.o[0]) * sp[0];
        const d1 = (voxel[from + 1] - f.o[1]) * sp[1];
        const d2 = (voxel[from + 2] - f.o[2]) * sp[2];
        return [(d0 * um[0] + d1 * um[1] + d2 * um[2]) / uu, (d0 * vm[0] + d1 * vm[1] + d2 * vm[2]) / vv, (d0 * n[0] + d1 * n[1] + d2 * n[2]) / nl];
      },
      perMm: Math.hypot(x1 - x0, y1 - y0) / Math.sqrt(uu),
    };
  }

  /** Draws each canal where this view cuts it or runs along it; with the tool in hand, the user's points too. */
  draw(ctx: CanvasRenderingContext2D, view: PaneView, tool: boolean, gap: NerveGap | null): void {
    if (!this.shown || !this.volume) return;
    const see = this.seen(view);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, view.width, view.height);
    ctx.clip();
    const ring = CANAL_MM * see.perMm;
    const sp = this.volume.spacing;
    for (const side of this.sides) {
      const pts = side.points;
      if (!pts || side.state === 'none') continue;
      // Solid where the line is the user's; dashed where it is proposed over a clear tube; faint
      // and dotted where the tracer only joined those up.
      const kind = side.kind;
      if (!kind) continue;
      const paths = [new Path2D(), new Path2D(), new Path2D()];
      const mmPer = Math.hypot(sp[0], sp[1], sp[2]) / Math.sqrt(3);
      let before: [number, number, number] | null = null;
      for (let s = 0; s < side.ns; s++) {
        const now = see.at(pts, 3 * s);
        if (before) {
          if (kind[s] === 255 || kind[s - 1] === 255) {
            before = now;
            continue;
          }
          const path = paths[Math.min(kind[s], kind[s - 1])];
          if (before[2] * now[2] <= 0 && before[2] !== now[2]) {
            // The canal passes through the plane here: a ring its own size.
            const f = before[2] / (before[2] - now[2]);
            const [x, y] = view.toScreen(before[0] + (now[0] - before[0]) * f, before[1] + (now[1] - before[1]) * f);
            path.moveTo(x + ring, y);
            path.arc(x, y, ring, 0, Math.PI * 2);
          } else if (Math.abs(before[2]) < 1 && Math.abs(now[2]) < 1 && Math.abs(now[2] - before[2]) < 0.35 * STEP * mmPer + 0.05) {
            // It runs along the plane here: its line.
            const [x0, y0] = view.toScreen(before[0], before[1]);
            const [x1, y1] = view.toScreen(now[0], now[1]);
            path.moveTo(x0, y0);
            path.lineTo(x1, y1);
          }
        }
        before = now;
      }
      for (const [path, dash, alpha] of [[paths[2], [], 1], [paths[1], [5, 4], 0.9], [paths[0], [1.5, 5], 0.6]] as [Path2D, number[], number][]) {
        ctx.setLineDash(dash);
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
        ctx.lineWidth = 4;
        ctx.stroke(path);
        ctx.strokeStyle = NERVE_COLOR;
        ctx.lineWidth = 2;
        ctx.stroke(path);
      }
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      // Where the canal seems to leave the bone: a diamond, for the user to check.
      if (side.foramen) {
        const p = see.at(side.foramen, 0);
        if (Math.abs(p[2]) < 1.2) {
          const [x, y] = view.toScreen(p[0], p[1]);
          ctx.beginPath();
          ctx.moveTo(x, y - 7);
          ctx.lineTo(x + 7, y);
          ctx.lineTo(x, y + 7);
          ctx.lineTo(x - 7, y);
          ctx.closePath();
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
          ctx.lineWidth = 4;
          ctx.stroke();
          ctx.strokeStyle = NERVE_COLOR;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }
      if (tool) {
        for (let q = 0; q < side.anchors.length; q += 3) {
          const p = see.at(this.place(side, side.anchors[q], side.anchors[q + 1], side.anchors[q + 2]), 0);
          if (Math.abs(p[2]) > 1.5) continue;
          const [x, y] = view.toScreen(p[0], p[1]);
          ctx.beginPath();
          ctx.arc(x, y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = NERVE_COLOR;
          ctx.fill();
          ctx.strokeStyle = '#1b1206';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      }
    }
    // The selected implant's distance to the canal, where this view shows both ends of it.
    if (gap) {
      const a = see.at([gap.from[0] / sp[0], gap.from[1] / sp[1], gap.from[2] / sp[2]], 0);
      const b = see.at([gap.to[0] / sp[0], gap.to[1] / sp[1], gap.to[2] / sp[2]], 0);
      if (Math.abs(a[2]) < 1.2 && Math.abs(b[2]) < 1.2 && gap.mm > 0.05) {
        const [x0, y0] = view.toScreen(a[0], a[1]);
        const [x1, y1] = view.toScreen(b[0], b[1]);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
        ctx.lineWidth = 3.5;
        ctx.stroke();
        ctx.strokeStyle = gap.mm < NERVE_NEAR_MM ? '#ff8787' : '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        const text = `${gap.mm.toFixed(1)} mm`;
        ctx.font = '600 11px system-ui, -apple-system, "Segoe UI", sans-serif';
        const w = ctx.measureText(text).width;
        const mx = (x0 + x1) / 2 + 8;
        const my = (y0 + y1) / 2;
        ctx.fillStyle = 'rgba(20, 23, 28, 0.9)';
        ctx.fillRect(mx - 4, my - 9, w + 8, 18);
        ctx.fillStyle = gap.mm < NERVE_NEAR_MM ? '#ff8787' : '#ffffff';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, mx, my + 0.5);
      }
    }
    ctx.restore();
  }

  // ---- the user's points -----------------------------------------------------------------

  private voxelAt(view: PaneView, x: number, y: number): Vec3 {
    const [a, b] = view.toPlane(x, y);
    const f = view.frame;
    return [f.o[0] + f.eu[0] * a + f.ev[0] * b, f.o[1] + f.eu[1] * a + f.ev[1] * b, f.o[2] + f.eu[2] * a + f.ev[2] * b];
  }

  /** With the Nerve tool: picks up a point under the pointer, or puts a new one where the canal was clicked. */
  pointerDown(view: PaneView, x: number, y: number, reach: number): 'drag' | null {
    if (!this.volume || !this.shown) return null;
    const see = this.seen(view);
    for (let index = 0; index < this.sides.length; index++) {
      const side = this.sides[index];
      for (let q = 0; q < side.anchors.length; q += 3) {
        const p = see.at(this.place(side, side.anchors[q], side.anchors[q + 1], side.anchors[q + 2]), 0);
        const [px, py] = view.toScreen(p[0], p[1]);
        if (Math.abs(p[2]) <= 1.5 && Math.hypot(px - x, py - y) <= Math.max(8, reach)) {
          this.held = { side: index, index: q };
          return 'drag';
        }
      }
    }
    const voxel = this.voxelAt(view, x, y);
    for (let index = 0; index < this.sides.length; index++) {
      const side = this.sides[index];
      if (!side.line) continue;
      const found = this.find(side, voxel);
      if (!found) continue;
      // A point at the same step replaces the one that was there.
      for (let q = 0; q < side.anchors.length; q += 3) {
        if (Math.abs(side.anchors[q] - found[0]) < 2 / STEP) {
          side.anchors.splice(q, 3);
          q -= 3;
        }
      }
      side.anchors.push(...found);
      side.state = 'accepted';
      this.own(side);
      this.held = { side: index, index: side.anchors.length - 3 };
      this.retrace(index);
      this.onChange();
      return 'drag';
    }
    return null;
  }

  active(): boolean {
    return this.held !== null;
  }

  pointerMove(view: PaneView, x: number, y: number): void {
    const held = this.held;
    if (!held) return;
    const side = this.sides[held.side];
    const found = this.find(side, this.voxelAt(view, x, y));
    if (!found) return;
    side.anchors[held.index] = found[0];
    side.anchors[held.index + 1] = found[1];
    side.anchors[held.index + 2] = found[2];
    this.own(side);
    this.onChange();
  }

  pointerUp(): void {
    const held = this.held;
    this.held = null;
    if (held) this.retrace(held.side);
  }

  // ---- implants --------------------------------------------------------------------------

  /**
   * How an implant stands to the nearest accepted canal, or null when none is near. `radius`
   * gives the implant's outer radius (mm) at a distance (mm) from its top. Places are in mm of the scan.
   */
  forImplant(top: Vec3, dir: Vec3, length: number, radius: (t: number) => number): NerveGap | null {
    if (!this.volume) return null;
    const sp = this.volume.spacing;
    let best: NerveGap | null = null;
    for (const side of this.sides) {
      const pts = side.points;
      const kind = side.kind;
      if (!pts || !kind || side.state !== 'accepted') continue;
      const hop = 1;
      let px = pts[0] * sp[0];
      let py = pts[1] * sp[1];
      let pz = pts[2] * sp[2];
      for (let s = hop; s < side.ns; s += hop) {
        const qx = pts[3 * s] * sp[0];
        const qy = pts[3 * s + 1] * sp[1];
        const qz = pts[3 * s + 2] * sp[2];
        if (kind[s] !== 2 || kind[s - 1] !== 2) {
          px = qx;
          py = qy;
          pz = qz;
          continue;
        }
        // The nearest places of two straight pieces: the implant's middle line, and this piece of the canal.
        const ux = dir[0] * length, uy = dir[1] * length, uz = dir[2] * length;
        const vx = qx - px, vy = qy - py, vz = qz - pz;
        const wx = top[0] - px, wy = top[1] - py, wz = top[2] - pz;
        const a = ux * ux + uy * uy + uz * uz;
        const b = ux * vx + uy * vy + uz * vz;
        const c = vx * vx + vy * vy + vz * vz;
        const d = ux * wx + uy * wy + uz * wz;
        const e = vx * wx + vy * wy + vz * wz;
        const den = a * c - b * b;
        let t = den > 1e-9 ? Math.min(1, Math.max(0, (b * e - c * d) / den)) : 0;
        let r = c > 1e-9 ? Math.min(1, Math.max(0, (b * t + e) / c)) : 0;
        t = a > 1e-9 ? Math.min(1, Math.max(0, (b * r - d) / a)) : 0;
        r = c > 1e-9 ? Math.min(1, Math.max(0, (b * t + e) / c)) : 0;
        const ix = top[0] + ux * t, iy = top[1] + uy * t, iz = top[2] + uz * t;
        const cx = px + vx * r, cy = py + vy * r, cz = pz + vz * r;
        const far = Math.hypot(cx - ix, cy - iy, cz - iz);
        const body = radius(t * length);
        const mm = far - body - CANAL_MM;
        if (!best || mm < best.mm) {
          const k = far > 1e-6 ? 1 / far : 0;
          const nx = (cx - ix) * k, ny = (cy - iy) * k, nz = (cz - iz) * k;
          best = { mm, from: [ix + nx * body, iy + ny * body, iz + nz * body], to: [cx - nx * CANAL_MM, cy - ny * CANAL_MM, cz - nz * CANAL_MM] };
        }
        px = qx;
        py = qy;
        pz = qz;
      }
    }
    return best && best.mm <= 15 ? best : null;
  }

  /** What to say of an implant in the list, or null when no accepted canal is near it. */
  static text(gap: NerveGap | null): { text: string; near: boolean } | null {
    if (!gap) return null;
    if (gap.mm <= 0.05) return { text: gap.mm < -0.05 ? `${(-gap.mm).toFixed(1)} mm into the nerve canal` : 'touches the nerve canal', near: true };
    return { text: `nerve ${gap.mm.toFixed(1)} mm`, near: gap.mm < NERVE_NEAR_MM };
  }
}
