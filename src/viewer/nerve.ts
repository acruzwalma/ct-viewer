// The mandibular (nerve) canals. Each side of the lower jaw is straightened along the jaw curve
// at the scan's full detail, a little at a time so the page never waits, and traced in the
// background (see nerve.worker.ts). Nothing is drawn until the user opens the Nerve tool. Then
// the canals appear in amber, dashed, with handles: they can be dragged on the panoramic and in
// the cross-sections until they lie right. Confirm makes them the user's: green, solid, locked,
// and measured against implants. Opening the tool again makes them amber and changeable again.

import NerveWorker from './nerve.worker?worker&inline';
import { interacting } from '../pace';
import type { NerveBlock, NerveRetrace, NerveTrace } from './nerve.worker';
import type { JawWhere, OcclusalPlane } from './jaws.worker';
import type { Volume3D } from './volume3d';
import type { PaneView } from './measure';
import type { Volume } from '../volume';

type Vec3 = [number, number, number];

export const NERVE_COLOR = '#ffaa3c';
/** A confirmed canal. */
export const NERVE_SET_COLOR = '#51cf66';
/** An implant closer to a canal than this (mm) is flagged. */
export const NERVE_NEAR_MM = 2;
/** The canal is taken as a tube of this radius (mm) round the traced line. */
export const CANAL_MM = 1.5;

/** The straightened block: sample spacing (mm), from where to where along the jaw curve, how far across, and from how far under the occlusal plane to how far over it. */
const STEP = 0.3;
const ALONG = [14, 98];
const ACROSS = 9;
const HEIGHT = [-46, 18];
/** A handle is not offered nearer than this (mm) to a point the user has already put on the line; and the two ends are kept at least this far apart. */
const APART_MM = 5;
const SHORTEST_MM = 20;
/** A press on the canal this near (mm, along it) to a point of the user's picks that point up, and does not put another beside it. */
const REUSE_MM = 3;
/** A proposal is shown where a clear tube runs unbroken for this long (mm), and offered at all only if that covers this share of the jaw. */
const RUN_MM = 6;
const ENOUGH = 0.4;

export interface NerveStatus {
  /** Still being traced for the first time. */
  busy: boolean;
  /** How many canals there are to show, and how many sides have none. */
  canals: number;
  missing: number;
  /** The Nerve tool is in hand; the canals are confirmed; the user has changed something; a missing canal is being drawn. */
  editing: boolean;
  confirmed: boolean;
  changed: boolean;
  drawing: boolean;
  /** The side last touched, as the patient's ("right" or "left"), which Redraw and Back to proposal then act on; null before any was. */
  side: string | null;
  /** The Nerve tool has been opened on this scan; the canals are switched on. */
  opened: boolean;
  shown: boolean;
  /** Each side, the patient's right first: whether it has a canal, whether that is confirmed, and whether it is being changed now. */
  sides: { name: string; has: boolean; confirmed: boolean; editing: boolean }[];
}

/** One side's canal for the panoramic: its line as places in the scan (voxels), which steps to draw, and the handles to offer (places in the scan). */
export interface NerveLine {
  id: number;
  points: Float32Array | null;
  kind: Uint8Array | null;
  confirmed: boolean;
  handles: { voxel: Vec3; end: boolean; hot: boolean; chosen: boolean }[];
  /** Where a press would put a new point, when the pointer is over the canal away from any point. */
  ghost: Vec3 | null;
}

interface Handle {
  /** The step it is at; its place among the side's points, or -1 for one only offered; and what it is (0 on the canal, 1 its front end, 2 its back end). */
  s: number;
  anchor: number;
  kind: number;
  voxel: Vec3;
}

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
  /** For each step: 255 where there is no canal to show (in front of its front end, behind its back end), else 1 where the line lies on what looks like canal and 0 where it only joins such stretches up. */
  kind: Uint8Array | null;
  /** Which way across the block is towards the cheek. */
  cheek: number;
  first: number;
  last: number;
  /** The user's points, four numbers each: s, h, d (under 0 when the depth was not given: a point put on the panoramic) and 0 for a point on the canal, 1 for its front end, 2 for its back end. */
  anchors: number[];
  /** The user is drawing this side's canal themselves, there being no proposal. */
  drawn: boolean;
  state: 'none' | 'proposed';
  /** The user has confirmed this canal: it is theirs, drawn green and solid, and measured against implants. */
  confirmed: boolean;
  /** A trace has been asked for and not yet answered; and whether the points have changed since. */
  waiting: boolean;
  stale: boolean;
}

export class Nerve {
  shown = true;
  /** Nothing is drawn until the Nerve tool has been opened on this scan. With the tool in hand the canals can be changed; once confirmed they are the user's, and measured. */
  private opened = false;
  private editing = false;
  /** The one side being changed, or null for both (as when the tool is first opened). */
  private only: number | null = null;
  /** The user is drawing a canal the viewer did not find. */
  private drawing = false;
  /** One worker for each side, so that the two are traced at the same time. */
  private workers: Worker[] = [];
  private sides: Side[] = [];
  private volume: Volume | null = null;
  private factor: Vec3 = [1, 1, 1];
  private copyMm: Vec3 = [0.5, 0.5, 0.5];
  private axes: Vec3 = [0, 1, 2];
  private up = 1;
  private timer: number | null = null;
  private held: { side: number; index: number } | null = null;
  /** What is under the pointer, shown so that it is plain what a press will do: a point of the user's (its place among them), an offered handle (-2), or bare canal where a press adds a point (-1). */
  private hot: { side: number; anchor: number; step: number } | null = null;
  /** The point last in hand, which Delete removes; the side last touched; and what the points were before each change, for Undo. */
  private chosen: { side: number; index: number } | null = null;
  private touched: number | null = null;
  private history: { side: number; anchors: number[]; drawn: boolean }[] = [];
  /** Says which of the patient's sides a place of the scan is on. */
  sideName: ((voxel: Vec3) => string) | null = null;
  /** True until both sides have been traced once. */
  busy = false;

  constructor(private onChange: () => void) {}

  get status(): NerveStatus {
    const canals = this.sides.filter((s) => s.state !== 'none').length;
    return {
      busy: this.busy,
      canals,
      missing: this.sides.length - canals,
      editing: this.editing,
      confirmed: canals > 0 && this.sides.every((s) => s.state === 'none' || s.confirmed),
      changed: this.sides.some((s) => s.anchors.length > 0 || s.drawn),
      drawing: this.drawing,
      side: this.nameOf(this.touched),
      opened: this.opened,
      shown: this.shown,
      sides: this.sides
        .map((s, i) => ({ name: this.nameOf(i) ?? (i ? 'left' : 'right'), has: s.state !== 'none', confirmed: s.confirmed && s.state !== 'none', editing: this.changing(i) }))
        .sort((a, b) => (a.name === b.name ? 0 : a.name === 'right' ? -1 : 1)),
    };
  }

  /** Whether a side is being changed now. */
  private changing(index: number): boolean {
    return this.editing && (this.only === null || this.only === index);
  }

  /** The side that is the patient's right or left, as its place among the sides; -1 when there is none. */
  indexOf(name: string): number {
    return this.sides.findIndex((_, i) => this.nameOf(i) === name);
  }

  private nameOf(index: number | null): string | null {
    const side = index === null ? null : this.sides[index];
    if (!side || !this.sideName) return null;
    return this.sideName(this.place(side, side.ns >> 1, side.nh >> 1, side.nd >> 1));
  }

  /** The canals for the panoramic. */
  lines(print = false): NerveLine[] {
    if ((!this.shown && !print) || !this.opened) return [];
    return this.sides
      .map((s, id) => {
        const hot = this.hot && this.hot.side === id ? this.hot : null;
        const line = s.line;
        return {
          id,
          points: s.state !== 'none' ? s.points : null,
          kind: s.kind,
          confirmed: s.confirmed,
          handles: this.changing(id) && !print ? this.handles(s).map((h) => ({ voxel: h.voxel, end: h.kind !== 0, hot: !!hot && (h.anchor >= 0 ? hot.anchor === h.anchor : hot.anchor === -2 && hot.step === h.s), chosen: h.anchor >= 0 && this.chosen?.side === id && this.chosen.index === h.anchor })) : [],
          ghost: this.changing(id) && !print && hot && hot.anchor === -1 && line && s.state !== 'none' ? this.place(s, hot.step, line[2 * hot.step], line[2 * hot.step + 1]) : null,
        };
      })
      .filter((l) => l.points || l.handles.length);
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    for (const w of this.workers) w.terminate();
    this.workers = [];
    this.sides = [];
    this.volume = null;
    this.held = null;
    this.busy = false;
    this.opened = this.editing = this.drawing = false;
    this.only = null;
    this.hot = this.chosen = null;
    this.touched = null;
    this.history = [];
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
    // A worker for each side where the computer has cores to spare; on a small one, one worker for both, so that the views keep theirs.
    const spare = (navigator.hardwareConcurrency || 4) > 2;
    const workers = (this.workers = sides.slice(0, spare ? sides.length : 1).map(() => new NerveWorker()));
    for (const worker of workers) {
      worker.onmessage = (e: MessageEvent<NerveTrace>) => {
        if (workers !== this.workers) return;
        this.took(e.data);
      };
    }
    // The block of each side is filled a few steps at a time, between other work, then handed over.
    let side = 0;
    let step = 0;
    let values = new Float32Array(sides[0].ns * sides[0].nh * sides[0].nd);
    let jaw = new Uint8Array(values.length);
    const some = () => {
      this.timer = null;
      // Not while the user is scrolling or dragging: this can wait, and the views cannot.
      if (interacting()) {
        this.timer = window.setTimeout(some, 80);
        return;
      }
      const s = sides[side];
      const until = performance.now() + 5;
      while (step < s.ns && performance.now() < until) this.fill(s, step++, values, jaw, inLowerJaw);
      if (step >= s.ns) {
        const block: NerveBlock = { type: 'block', side, ns: s.ns, nh: s.nh, nd: s.nd, step: STEP, values, jaw, bone, from: ALONG[0], cheek: s.cheek, floor: HEIGHT[0], anchors: [] };
        workers[side % workers.length].postMessage(block, [values.buffer, jaw.buffer]);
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
    return { ns, nh, nd, plane: planeAt, row0, rows, cu, cv, nu, nv, line: null, shown: null, kind: null, cheek, first: 0, last: 0, points: null, anchors: [], drawn: false, state: 'none', confirmed: false, waiting: false, stale: false };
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
    const last = side.nd - 1;
    for (let h = 0; h < side.nh; h++) {
      // Across the jaw the samples lie on a straight line: its two ends are worked out, and the rest lie evenly between.
      const a = this.place(side, s, h, 0);
      const b = this.place(side, s, h, last);
      const dx = (b[0] - a[0]) / last;
      const dy = (b[1] - a[1]) / last;
      const dz = (b[2] - a[2]) / last;
      for (let d = 0; d < side.nd; d++, l++) {
        const p0 = a[0] + dx * d;
        const p1 = a[1] + dy * d;
        const p2 = a[2] + dz * d;
        const x = Math.min(ni - 1.001, Math.max(0, p0));
        const y = Math.min(nj - 1.001, Math.max(0, p1));
        const z = Math.min(nk - 1.001, Math.max(0, p2));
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
        jaw[l] = inLowerJaw(Math.round((p0 - (g[0] - 1) / 2) / g[0]), Math.round((p1 - (g[1] - 1) / 2) / g[1]), Math.round((p2 - (g[2] - 1) / 2) / g[2])) ? 1 : 0;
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
    // 255: in front of the canal's front end and behind its back end, where there is nothing to show.
    const kind = Uint8Array.from(shown);
    kind.fill(255, 0, Math.min(side.ns, t.first));
    kind.fill(255, Math.min(side.ns, t.last + 1));
    side.kind = kind;
    // A canal is offered when enough of the line lies on what looks like one; a line the user has put points on is theirs to judge.
    // And a canal the user is drawing themselves is theirs alone: nothing shows until it has two points to run between.
    side.state = t.last > t.first && (side.drawn ? side.anchors.length >= 8 : side.anchors.length > 0 || n >= ENOUGH * (t.last - t.first + 1)) ? 'proposed' : 'none';
    side.waiting = false;
    if (side.stale) {
      side.stale = false;
      this.retrace(t.side);
    }
    if (this.sides.every((s) => s.line)) this.busy = false;
    this.onChange();
  }

  /** Asks for a side's line again, through the user's points. One at a time: a change made meanwhile is sent when the answer is back. */
  private retrace(index: number): void {
    const side = this.sides[index];
    const worker = this.workers[index % Math.max(1, this.workers.length)];
    if (!side || !worker) return;
    if (side.waiting) {
      side.stale = true;
      return;
    }
    side.waiting = true;
    const message: NerveRetrace = { type: 'retrace', side: index, own: side.drawn, anchors: side.anchors.slice() };
    worker.postMessage(message);
  }

  /**
   * The Nerve tool was taken up or put down. Taking it up shows the canals and makes them
   * changeable: both of them, or with `only` the one side, the other staying as it is. A canal
   * being changed is no longer confirmed.
   */
  edit(on: boolean, only: number | null = null): void {
    if (on && (only === null || !this.sides[only])) only = null;
    if (on === this.editing && (!on || only === this.only)) return;
    this.editing = on;
    this.pointerUp();
    this.hot = this.chosen = null;
    this.drawing = false;
    if (on) {
      this.opened = true;
      this.shown = true;
      this.only = only;
      this.touched = only;
      this.sides.forEach((side, index) => {
        if (this.changing(index)) side.confirmed = false;
      });
    }
    this.onChange();
  }

  /** The user is happy with the canals being changed as they stand: from now they are measured against implants. */
  confirm(): void {
    this.sides.forEach((side, index) => {
      if (this.changing(index) && side.state !== 'none') side.confirmed = true;
    });
    this.drawing = false;
    this.onChange();
  }

  /** Forgets the user's changes, on the side last touched or (before any was) on both: back to what the viewer proposes. */
  clear(): void {
    this.sides.forEach((side, index) => {
      if (!this.changing(index) || (this.touched !== null && index !== this.touched)) return;
      if (!side.anchors.length && !side.drawn) return;
      this.remember(index);
      side.anchors = [];
      side.drawn = false;
      this.retrace(index);
    });
    this.drawing = false;
    this.chosen = null;
    this.onChange();
  }

  /**
   * Clears a side for the user to draw its canal themselves, by clicks along it on the panoramic
   * from the mental foramen to the lingula: the side last touched, else any with no canal, else both.
   */
  redraw(): void {
    if (!this.editing) return;
    const mine = this.sides.map((_, i) => i).filter((i) => this.changing(i));
    const missing = mine.filter((i) => this.sides[i].state === 'none' && !this.sides[i].drawn);
    const which = this.touched !== null && this.changing(this.touched) ? [this.touched] : missing.length ? missing : mine;
    for (const index of which) {
      const side = this.sides[index];
      if (!side.line) continue;
      this.remember(index);
      side.anchors = [];
      side.drawn = true;
      side.state = 'none';
    }
    this.drawing = true;
    this.chosen = null;
    this.onChange();
  }

  /** Stops (or starts again) taking clicks on the panoramic as points of a canal being drawn. */
  setDrawing(on: boolean): void {
    this.drawing = on && this.editing;
    this.onChange();
  }

  /** Keeps what a side's points are, before they change, for Undo. */
  private remember(index: number): void {
    const side = this.sides[index];
    this.history.push({ side: index, anchors: side.anchors.slice(), drawn: side.drawn });
    if (this.history.length > 60) this.history.shift();
  }

  /** Takes back the last change to the canals. False when there is none to take back. */
  undo(): boolean {
    const was = this.history.pop();
    const side = was ? this.sides[was.side] : null;
    if (!was || !side || !this.editing) return false;
    side.anchors = was.anchors;
    side.drawn = was.drawn;
    this.chosen = null;
    this.hot = null;
    this.retrace(was.side);
    this.onChange();
    return true;
  }

  /** Removes the point last in hand. False when there is none. */
  remove(): boolean {
    return !!this.chosen && this.drop(this.chosen.side, this.chosen.index);
  }

  private drop(index: number, q: number): boolean {
    const side = this.sides[index];
    if (!this.editing || !side || q < 0 || q + 3 >= side.anchors.length) return false;
    this.remember(index);
    side.anchors.splice(q, 4);
    if (side.drawn) this.ends(side);
    this.chosen = null;
    this.hot = null;
    this.touched = index;
    this.retrace(index);
    this.onChange();
    return true;
  }

  /** The handles of a side: the user's own points, and where there is room a few offered along the line (its two ends and three between). */
  private handles(side: Side): Handle[] {
    const out: Handle[] = [];
    const line = side.line;
    for (let q = 0; q < side.anchors.length; q += 4) {
      const s = Math.min(side.ns - 1, Math.max(0, Math.round(side.anchors[q])));
      const d = side.anchors[q + 2] >= 0 ? side.anchors[q + 2] : line && side.state !== 'none' ? line[2 * s + 1] : (side.nd - 1) / 2;
      out.push({ s, anchor: q, kind: side.anchors[q + 3], voxel: this.place(side, s, side.anchors[q + 1], d) });
    }
    if (side.state === 'none' || !line || side.drawn) return out;
    const apart = APART_MM / STEP;
    const offer = (s: number, kind: number) => {
      if (out.some((h) => Math.abs(h.s - s) < apart || (kind && h.kind === kind))) return;
      out.push({ s, anchor: -1, kind, voxel: this.place(side, s, line[2 * s], line[2 * s + 1]) });
    };
    offer(side.first, 1);
    offer(side.last, 2);
    for (const f of [0.25, 0.5, 0.75]) offer(Math.round(side.first + f * (side.last - side.first)), 0);
    return out;
  }

  /** The point of the user's, on the canal and not one of its ends, that lies within reach of a step along it; -1 when none does. */
  private nearby(side: Side, s: number): number {
    let best = -1;
    let least = REUSE_MM / STEP;
    for (let q = 0; q < side.anchors.length; q += 4) {
      const off = Math.abs(side.anchors[q] - s);
      if (side.anchors[q + 3] === 0 && off <= least) {
        least = off;
        best = q;
      }
    }
    return best;
  }

  /**
   * A handle is taken in hand. One that was only offered, or a place on the canal, becomes a point
   * of the user's where the line is, unless one of theirs lies close by: then that one is taken.
   * `free` leaves a new point's depth for the line to find.
   */
  private take(index: number, h: { s: number; anchor: number; kind: number }, free: boolean): void {
    const side = this.sides[index];
    this.remember(index);
    let q = h.anchor;
    if (q < 0 && h.kind === 0) q = this.nearby(side, h.s);
    if (q < 0) {
      const line = side.line!;
      side.anchors.push(h.s, line[2 * h.s], free ? -1 : line[2 * h.s + 1], h.kind);
      q = side.anchors.length - 4;
    }
    this.held = { side: index, index: q };
    this.chosen = { side: index, index: q };
    this.touched = index;
    this.hot = null;
  }

  /**
   * The point in hand goes to a place of its side's block. Nothing is refused: a point may go
   * anywhere in the block, save that it does not pass an end the user has set themselves, and
   * the two ends keep a canal's length between them.
   */
  private move(found: [number, number, number], free: boolean): void {
    const held = this.held;
    if (!held) return;
    const side = this.sides[held.side];
    const a = side.anchors;
    const q = held.index;
    let s = found[0];
    if (side.drawn) {
      // Of a canal being drawn, the foremost point is its front end and the hindmost its back end.
      a[q] = s;
      this.ends(side);
    } else {
      let front = -1;
      let back = -1;
      for (let e = 0; e < a.length; e += 4) {
        if (e === q) continue;
        if (a[e + 3] === 1) front = a[e];
        if (a[e + 3] === 2) back = a[e];
      }
      const least = Math.round(SHORTEST_MM / STEP);
      if (a[q + 3] === 1) s = Math.min(s, (back >= 0 ? back : side.last) - least);
      else if (a[q + 3] === 2) s = Math.max(s, (front >= 0 ? front : side.first) + least);
      else {
        if (front >= 0) s = Math.max(front + 1, s);
        if (back >= 0) s = Math.min(back - 1, s);
      }
      a[q] = Math.max(0, Math.min(side.ns - 1, s));
    }
    a[q + 1] = found[1];
    a[q + 2] = free ? -1 : found[2];
    this.retrace(held.side);
    this.onChange();
  }

  private ends(side: Side): void {
    const a = side.anchors;
    let lo = 0;
    let hi = 0;
    for (let q = 0; q < a.length; q += 4) {
      a[q + 3] = 0;
      if (a[q] < a[lo]) lo = q;
      if (a[q] > a[hi]) hi = q;
    }
    if (a.length) a[lo + 3] = 1;
    if (a.length > 4) a[hi + 3] = 2;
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

  /** Draws each canal where this view cuts it (a ring its own size) or runs along it; with the tool in hand, its handles too. */
  draw(ctx: CanvasRenderingContext2D, view: PaneView, gap: NerveGap | null): void {
    if (!this.shown || !this.opened || !this.volume) return;
    const see = this.seen(view);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, view.width, view.height);
    ctx.clip();
    const ring = CANAL_MM * see.perMm;
    const sp = this.volume.spacing;
    for (const side of this.sides) {
      const id = this.sides.indexOf(side);
      const color = side.confirmed ? NERVE_SET_COLOR : NERVE_COLOR;
      const pts = side.points;
      const kind = side.kind;
      if (pts && kind && side.state !== 'none') {
        // Amber and dashed while it is only proposed (fainter where the line merely joins stretches of canal up); green and solid once confirmed.
        const paths = [new Path2D(), new Path2D()];
        const mmPer = Math.hypot(sp[0], sp[1], sp[2]) / Math.sqrt(3);
        let before: [number, number, number] | null = null;
        for (let s = 0; s < side.ns; s++) {
          const now = see.at(pts, 3 * s);
          if (before && kind[s] !== 255 && kind[s - 1] !== 255) {
            const path = paths[side.confirmed ? 1 : Math.min(kind[s], kind[s - 1])];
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
        for (const [path, alpha] of [[paths[1], 1], [paths[0], 0.6]] as [Path2D, number][]) {
          ctx.setLineDash(side.confirmed ? [] : [5, 4]);
          ctx.globalAlpha = alpha;
          ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
          ctx.lineWidth = 4;
          ctx.stroke(path);
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.stroke(path);
        }
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }
      if (this.changing(id)) {
        const hot = this.hot && this.hot.side === id ? this.hot : null;
        for (const h of this.handles(side)) {
          const p = see.at(h.voxel, 0);
          if (Math.abs(p[2]) > 1.5) continue;
          const [x, y] = view.toScreen(p[0], p[1]);
          const over = !!hot && (h.anchor >= 0 ? hot.anchor === h.anchor : hot.anchor === -2 && hot.step === h.s);
          drawHandle(ctx, x, y, color, h.kind !== 0, over, h.anchor >= 0 && this.chosen?.side === id && this.chosen.index === h.anchor);
        }
        // Where a press would put a new point.
        if (hot && hot.anchor === -1 && side.line && side.state !== 'none') {
          const p = see.at(this.place(side, hot.step, side.line[2 * hot.step], side.line[2 * hot.step + 1]), 0);
          if (Math.abs(p[2]) <= 1.5) drawGhost(ctx, ...view.toScreen(p[0], p[1]), color);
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

  /** What of the canals lies under a place of a slice or cross-section: a handle, or the canal's ring where the view cuts it. */
  private under(view: PaneView, x: number, y: number, reach: number): { side: number; h: { s: number; anchor: number; kind: number } } | null {
    const see = this.seen(view);
    const near = Math.max(9, reach);
    for (let index = 0; index < this.sides.length; index++) {
      if (!this.changing(index)) continue;
      for (const h of this.handles(this.sides[index])) {
        const p = see.at(h.voxel, 0);
        if (Math.abs(p[2]) > 1.5) continue;
        const [px, py] = view.toScreen(p[0], p[1]);
        if (Math.hypot(px - x, py - y) <= near) return { side: index, h };
      }
    }
    const ring = CANAL_MM * see.perMm + 4;
    for (let index = 0; index < this.sides.length; index++) {
      const side = this.sides[index];
      const pts = side.points;
      if (!pts || side.state === 'none' || !this.changing(index)) continue;
      let before = see.at(pts, 3 * side.first);
      for (let s = side.first + 1; s <= side.last; s++) {
        const now = see.at(pts, 3 * s);
        if (before[2] * now[2] <= 0 && before[2] !== now[2]) {
          const f = before[2] / (before[2] - now[2]);
          const [px, py] = view.toScreen(before[0] + (now[0] - before[0]) * f, before[1] + (now[1] - before[1]) * f);
          if (Math.hypot(px - x, py - y) <= ring) return { side: index, h: { s: f < 0.5 ? s - 1 : s, anchor: -1, kind: 0 } };
        }
        before = now;
      }
    }
    return null;
  }

  /** Notes what is under the pointer, so that it can be shown: true when that changed. */
  private look(side: number, h: { s: number; anchor: number; kind: number } | null): boolean {
    let next: typeof this.hot = null;
    if (h) {
      // A place on the canal with one of the user's points close by means that point; an offered handle is itself.
      const near = h.anchor < 0 && h.kind === 0 ? this.nearby(this.sides[side], h.s) : -1;
      next = { side, anchor: h.anchor >= 0 ? h.anchor : near >= 0 ? near : h.anchor === -1 && h.kind === 0 && !this.handles(this.sides[side]).some((o) => o.anchor < 0 && o.s === h.s) ? -1 : -2, step: h.s };
    }
    const same = next === this.hot || (!!next && !!this.hot && next.side === this.hot.side && next.anchor === this.hot.anchor && next.step === this.hot.step);
    this.hot = next;
    if (next) this.touched = next.side;
    return !same;
  }

  /** With the Nerve tool, the pointer over a slice or cross-section with no button down: the cursor that says what a press would do. */
  hover(view: PaneView, x: number, y: number, reach: number): string | null {
    // Of the views this is used in, only the cross-sections (which belong to the panoramic view) take changes.
    if (!this.volume || !this.shown || !this.editing || this.held || !view.frame.key.startsWith('section:')) return null;
    const found = this.under(view, x, y, reach);
    if (this.look(found?.side ?? -1, found?.h ?? null)) this.onChange();
    return !this.hot ? (this.drawing ? 'crosshair' : null) : this.hot.anchor === -1 ? 'copy' : 'grab';
  }

  /** With the Nerve tool, on a slice or a cross-section: picks up a handle, or the canal's ring where the view cuts it; while a canal is being drawn, puts a point where the click fell. */
  pointerDown(view: PaneView, x: number, y: number, reach: number): 'drag' | null {
    if (!this.volume || !this.shown || !this.editing || !view.frame.key.startsWith('section:')) return null;
    const found = this.under(view, x, y, reach);
    if (found) {
      this.take(found.side, found.h, false);
      this.onChange();
      return 'drag';
    }
    return this.drawing && this.put(this.voxelAt(view, x, y), false) ? 'drag' : null;
  }

  /** While a canal is being drawn: a new point of it at a place of the scan, on a side that has no canal of the viewer's. */
  private put(voxel: Vec3, free: boolean): boolean {
    for (let index = 0; index < this.sides.length; index++) {
      const side = this.sides[index];
      if (!side.line || !this.changing(index) || (side.state !== 'none' && !side.drawn)) continue;
      const found = this.find(side, voxel);
      if (!found) continue;
      this.remember(index);
      side.drawn = true;
      side.anchors.push(found[0], found[1], free ? -1 : found[2], 0);
      this.ends(side);
      this.held = { side: index, index: side.anchors.length - 4 };
      this.chosen = { side: index, index: side.anchors.length - 4 };
      this.touched = index;
      this.retrace(index);
      this.onChange();
      return true;
    }
    return false;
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
    // An end of the canal is moved along the jaw on the panoramic only: here, its height and depth.
    if (!side.drawn && side.anchors[held.index + 3] !== 0) found[0] = side.anchors[held.index];
    this.move(found, false);
  }

  pointerUp(): void {
    const held = this.held;
    this.held = null;
    if (!held) return;
    // A press that changed nothing (a point picked up and put down where it was) leaves nothing to undo.
    const was = this.history[this.history.length - 1];
    const now = this.sides[held.side];
    if (was && was.side === held.side && was.drawn === now.drawn && was.anchors.length === now.anchors.length && was.anchors.every((v, i) => v === now.anchors[i])) this.history.pop();
    this.retrace(held.side);
  }

  /** On the panoramic: the pointer is over a handle (its place in that line's list), the canal at a step, or neither (id -1). The cursor that says what a press would do. */
  hoverPano(id: number, handle: number, step: number): string | null {
    if (!this.editing || !this.shown || this.held) return null;
    const side = this.changing(id) ? this.sides[id] : undefined;
    const h = !side ? null : handle >= 0 ? (this.handles(side)[handle] ?? null) : step >= 0 && side.state !== 'none' ? { s: step, anchor: -1, kind: 0 } : null;
    if (this.look(id, h)) this.onChange();
    return !this.hot ? (this.drawing ? 'crosshair' : null) : this.hot.anchor === -1 ? 'copy' : 'grab';
  }

  /**
   * On the panoramic, with the Nerve tool: a handle was pressed (its place in that line's list),
   * or the canal itself at a step, or bare picture (both -1) at a place of the scan. True when
   * something is now in hand. Points put here leave their depth for the line to find.
   */
  pressPano(id: number, handle: number, step: number, voxel: Vec3): boolean {
    if (!this.editing || !this.shown) return false;
    const side = this.changing(id) ? this.sides[id] : undefined;
    if (side && handle >= 0) {
      const h = this.handles(side)[handle];
      if (!h) return false;
      this.take(id, h, true);
    } else if (side && step >= 0 && side.state !== 'none') this.take(id, { s: step, anchor: -1, kind: 0 }, true);
    else return this.drawing && this.put(voxel, true);
    this.onChange();
    return true;
  }

  /** On the panoramic: the handle under a right-click is removed, if it is a point of the user's. */
  removePano(id: number, handle: number): boolean {
    const side = this.sides[id];
    const h = side && this.changing(id) ? this.handles(side)[handle] : null;
    return !!h && h.anchor >= 0 && this.drop(id, h.anchor);
  }

  dragPano(voxel: Vec3): void {
    const held = this.held;
    if (!held) return;
    const found = this.find(this.sides[held.side], voxel);
    if (found) this.move(found, true);
  }

  // ---- implants --------------------------------------------------------------------------

  /** The confirmed canals' middle lines, each a flat list of places in mm of the scan: for measuring bone height to. Shown or hidden alike. */
  confirmedLines(): Float32Array[] {
    if (!this.volume) return [];
    const sp = this.volume.spacing;
    const out: Float32Array[] = [];
    for (const side of this.sides) {
      const pts = side.points;
      const kind = side.kind;
      if (!pts || !kind || side.state === 'none' || !side.confirmed) continue;
      const line: number[] = [];
      for (let s = 0; s < side.ns; s++) if (kind[s] !== 255) line.push(pts[3 * s] * sp[0], pts[3 * s + 1] * sp[1], pts[3 * s + 2] * sp[2]);
      if (line.length >= 6) out.push(new Float32Array(line));
    }
    return out;
  }

  /**
   * How an implant stands to the nearest confirmed canal, or null when none is near or none is confirmed. `radius`
   * gives the implant's outer radius (mm) at a distance (mm) from its top. Places are in mm of the scan.
   */
  forImplant(top: Vec3, dir: Vec3, length: number, radius: (t: number) => number): NerveGap | null {
    if (!this.volume || !this.shown) return null;
    const sp = this.volume.spacing;
    let best: NerveGap | null = null;
    for (const side of this.sides) {
      const pts = side.points;
      const kind = side.kind;
      if (!pts || !kind || side.state === 'none' || !side.confirmed) continue;
      const hop = 1;
      let px = pts[0] * sp[0];
      let py = pts[1] * sp[1];
      let pz = pts[2] * sp[2];
      for (let s = hop; s < side.ns; s += hop) {
        const qx = pts[3 * s] * sp[0];
        const qy = pts[3 * s + 1] * sp[1];
        const qz = pts[3 * s + 2] * sp[2];
        if (kind[s] === 255 || kind[s - 1] === 255) {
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

  /** What to say of an implant in the list, or null when no confirmed canal is near it. */
  static text(gap: NerveGap | null): { text: string; near: boolean } | null {
    if (!gap) return null;
    if (gap.mm <= 0.05) return { text: gap.mm < -0.05 ? `${(-gap.mm).toFixed(1)} mm into the nerve canal` : 'touches the nerve canal', near: true };
    return { text: `nerve ${gap.mm.toFixed(1)} mm`, near: gap.mm < NERVE_NEAR_MM };
  }
}

/** A handle: a round dot for a point on the canal, a diamond for one of its ends; larger under the pointer, ringed when it is the point last in hand. */
export function drawHandle(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, end: boolean, hot: boolean, chosen: boolean): void {
  const r = (end ? 7 : 5.5) + (hot ? 2.5 : 0);
  ctx.beginPath();
  if (end) {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
  } else ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
  ctx.lineWidth = 4.5;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.stroke();
  if (chosen) {
    ctx.beginPath();
    ctx.arc(x, y, r + 5, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

/** Where a press would put a new point: a faint dot with a plus in it. */
export function drawGhost(ctx: CanvasRenderingContext2D, x: number, y: number, color: string): void {
  ctx.beginPath();
  ctx.arc(x, y, 7, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x - 3.5, y);
  ctx.lineTo(x + 3.5, y);
  ctx.moveTo(x, y - 3.5);
  ctx.lineTo(x, y + 3.5);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.8;
  ctx.stroke();
}
