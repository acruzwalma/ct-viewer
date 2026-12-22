// The cut view: a slice through the scan along a line drawn on one of the standard views.
// The cut stands perpendicular to the view it was drawn on, so a line drawn on the axial view
// gives an upright slice in which anything lying along that line, such as an angled implant,
// appears straight and at its true length.

import { panePlanes, type PaneKind, type Vec3, type Volume } from '../volume';
import { voxelAt, valueAt, type Frame, type Marks, type MeasureKind, type PaneView, type Point } from './measure';
import type { PaneDraw, SliceRenderer } from './renderer';

/** A cut drawn as a line on a view: that view, and the line's ends in its millimetre coordinates. */
export interface LineCut {
  kind?: 'line';
  source: PaneKind;
  a: Point;
  b: Point;
}

/**
 * A cut through two picked points (continuous voxel coordinates). Of all the planes holding
 * the line between them, the one standing most upright is used, turned about that line by
 * `spin` degrees.
 */
export interface PointsCut {
  kind: 'points';
  p: Vec3;
  q: Vec3;
  spin: number;
}

export type CutDef = LineCut | PointsCut;

export const isPoints = (d: CutDef | null | undefined): d is PointsCut => d?.kind === 'points';

/** Millimetres between a cut's two ends. */
export function cutLength(d: CutDef, spacing: Vec3): number {
  if (isPoints(d)) return Math.hypot((d.q[0] - d.p[0]) * spacing[0], (d.q[1] - d.p[1]) * spacing[1], (d.q[2] - d.p[2]) * spacing[2]);
  return Math.hypot(d.b[0] - d.a[0], d.b[1] - d.a[1]);
}

const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mix3 = (a: Vec3, sa: number, b: Vec3, sb: number): Vec3 => [a[0] * sa + b[0] * sb, a[1] * sa + b[1] * sb, a[2] * sa + b[2] * sb];
const unit3 = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/**
 * For the line through two points of the scan: the patient's directions, the line's own
 * direction, and the most upright plane that holds it, as its second direction and its normal.
 * All are unit vectors in millimetres along the scan's axes.
 */
export function uprightPlane(vol: Volume, p: Vec3, q: Vec3): { up: Vec3; left: Vec3; back: Vec3; d: Vec3; e0: Vec3; n0: Vec3 } {
  const sp = vol.spacing;
  const axial = panePlanes(vol).find((pl) => pl.kind === 'axial')!;
  // Patient directions along the scan's own axes: up, the patient's left, and backward.
  const axis = (a: number, sign: number): Vec3 => [a === 0 ? sign : 0, a === 1 ? sign : 0, a === 2 ? sign : 0];
  const up = axis(axial.w, axial.flipW ? 1 : -1);
  const left = axis(axial.u, axial.flipU ? -1 : 1);
  const back = axis(axial.v, axial.flipV ? -1 : 1);
  const d = unit3([(q[0] - p[0]) * sp[0], (q[1] - p[1]) * sp[1], (q[2] - p[2]) * sp[2]]);
  // Second direction in the plane before any turning: as near upright as the line allows (or
  // front-to-back for a vertical line).
  let e0 = mix3(up, 1, d, -dot3(up, d));
  if (Math.hypot(...e0) < 0.05) e0 = mix3(back, 1, d, -dot3(back, d));
  e0 = unit3(e0);
  return { up, left, back, d, e0, n0: unit3(cross3(d, e0)) };
}

/** The two picture directions (unit, in millimetres along the scan's axes) of a cut through two points. */
export function pointsCutAxes(vol: Volume, def: PointsCut): { eu: Vec3; ev: Vec3 } {
  const { up, left, back, d, e0, n0 } = uprightPlane(vol, def.p, def.q);
  // Picture axes for the unturned plane: up the screen is the patient's "up" within it, so the
  // anatomy is the right way round and the line shows at its true tilt.
  let ev0 = mix3(up, 1, n0, -dot3(up, n0));
  if (Math.hypot(...ev0) < 0.05) ev0 = e0;
  ev0 = unit3(ev0);
  let eu0 = cross3(ev0, n0);
  const toLeft = dot3(eu0, left);
  if (Math.abs(toLeft) > 0.1 ? toLeft < 0 : dot3(eu0, back) < 0) eu0 = [-eu0[0], -eu0[1], -eu0[2]];

  // Turning swings the second direction about the line. The picture axes keep the same
  // relation to the line as before, so on screen the line stays exactly where it was, at the
  // same tilt, and only what surrounds it changes.
  const turn = (def.spin * Math.PI) / 180;
  const e = mix3(e0, Math.cos(turn), cross3(d, e0), Math.sin(turn));
  return { eu: mix3(d, dot3(eu0, d), e, dot3(eu0, e0)), ev: mix3(d, dot3(ev0, d), e, dot3(ev0, e0)) };
}

export interface CutHost {
  tool(): string;
  marks(): Marks;
  navigate(voxel: Vec3): void;
  invalidate(): void;
  tag(x: number, y: number, text: string | null): void;
  window(): [number, number];
  setWindow(center: number, width: number): void;
  toggleMaximise(): void;
  close(): void;
  /** Moves one end (0 or 1) of a two-point cut to a new voxel position. */
  movePoint(index: 0 | 1, voxel: Vec3): void;
  /** Turns a two-point cut about its line; `settled` is false while it is still being turned. */
  spin(degrees: number, settled: boolean): void;
  /** Slides a cut drawn as a line sideways by a number of voxel-widths. */
  slide(steps: number): void;
}

const SLOT = 4;
const COLOR = '#ffa94d';
const MIN_ZOOM = 0.3;
const MAX_ZOOM = 40;
const ICON_EXPAND = '<svg viewBox="0 0 24 24"><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/></svg>';
const ICON_RESET = '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4v5h5"/></svg>';
const ICON_CLOSE = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const MEASURE: Record<string, MeasureKind> = { ruler: 'ruler', angle: 'angle', roi: 'roi' };

type Mode = 'navigate' | 'pan' | 'zoom' | 'window' | 'measure' | 'end0' | 'end1';

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function child<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent: HTMLElement): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  parent.appendChild(e);
  return e;
}

export class CutPane {
  readonly el: HTMLElement;
  rect = { x: 0, y: 0, w: 0, h: 0 };
  def: CutDef | null = null;
  /** True when the cut is the view along an implant: its two ends are then the implant's, and are not drawn or dragged here. */
  bare = false;
  private title: HTMLElement;
  private readout: HTMLElement;
  private vol: Volume | null = null;
  private frame: Frame | null = null;
  private image: Int16Array | null = null;
  private cols = 0;
  private rows = 0;
  private mmPerCol = 1;
  private mmPerRow = 1;
  /** True when the picture's rows run opposite to the plane's second coordinate. */
  private flip = false;
  private dirty = false;
  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: { mode: Mode; x: number; y: number; ax: number; ay: number } | null = null;
  private hover: { x: number; y: number } | null = null;
  /** For a two-point cut: where its two ends sit in the plane's coordinates. */
  private ends: [Point, Point] | null = null;
  private spinBox: HTMLElement;
  private spinInput: HTMLInputElement;
  /**
   * For a two-point cut: the point in the scan (voxel coordinates) the view is centred on, and
   * the size in millimetres it frames at 1x zoom. Both are set when the points are picked and
   * then left alone, so turning the cut or nudging an end never moves or rescales the view.
   */
  private anchor3D: Vec3 | null = null;
  private fit: [number, number] | null = null;
  /** Where the view is centred in the current picture (millimetres across and down). */
  private anchor: [number, number] = [0, 0];
  private wheelAcc = 0;
  private settle: number | null = null;

  constructor(grid: HTMLElement, private renderer: SliceRenderer, private host: CutHost) {
    const e = (this.el = child('div', 'pane cut-pane', grid));
    e.style.setProperty('--plane', COLOR);
    this.title = child('div', 'pane-title', child('div', 'pane-head', e));
    this.readout = child('div', 'pane-readout', e);
    // Turning a two-point cut about its line shows the bone on every side of, say, an implant.
    this.spinBox = child('label', 'pane-spin', e);
    this.spinBox.hidden = true;
    child('span', '', this.spinBox).textContent = 'Turn';
    this.spinInput = child('input', '', this.spinBox);
    this.spinInput.type = 'range';
    this.spinInput.step = '1';
    this.spinInput.title = 'Turn the cut about the line between the two points';
    const spinValue = child('span', 'pane-spin-value', this.spinBox);
    this.spinInput.min = '-180';
    this.spinInput.max = '180';
    const turn = (settled: boolean) => {
      // Rest at upright when close to it.
      let v = Number(this.spinInput.value);
      if (Math.abs(v) < 3) v = 0;
      spinValue.textContent = `${v}°`;
      this.host.spin(v, settled);
    };
    this.spinInput.addEventListener('input', () => turn(false));
    this.spinInput.addEventListener('change', () => turn(true));
    this.spinInput.addEventListener('dblclick', () => {
      this.spinInput.value = '0';
      turn(true);
    });

    const tools = child('div', 'pane-tools', e);
    const button = (icon: string, title: string, action: () => void) => {
      const b = child('button', 'pane-btn', tools);
      b.innerHTML = icon;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.addEventListener('click', action);
    };
    button(ICON_RESET, 'Reset this view’s zoom and position', () => this.reset());
    button(ICON_EXPAND, 'Show only the cut, or go back', () => this.host.toggleMaximise());
    button(ICON_CLOSE, 'Close the cut', () => this.host.close());
    this.bind();
  }

  setVolume(vol: Volume | null): void {
    this.vol = vol;
    this.def = null;
    this.frame = null;
    this.image = null;
    this.reset();
  }

  reset(): void {
    this.zoom = 1;
    this.panX = this.panY = 0;
    this.host.invalidate();
  }

  /** The cut's key: measurements made on a cut reappear only on that same cut. */
  static keyOf(d: CutDef): string {
    if (isPoints(d)) return `cut:points:${[...d.p, ...d.q, d.spin].map((v) => v.toFixed(2)).join(',')}`;
    return `cut:${d.source}:${[...d.a, ...d.b].map((v) => v.toFixed(2)).join(',')}`;
  }

  /**
   * Sets the cut and rebuilds the slice through it. With `quick`, a two-point cut is built at
   * half detail, for use while it is being turned.
   */
  setDef(def: CutDef | null, quick = false, reframe = false): void {
    this.def = def;
    const vol = this.vol;
    this.spinBox.hidden = !isPoints(def);
    if (!def || !vol) {
      this.frame = null;
      this.image = null;
      this.ends = null;
      this.anchor3D = this.fit = null;
      this.host.invalidate();
      return;
    }
    if (isPoints(def)) {
      this.buildThroughPoints(vol, def, quick, reframe);
      return;
    }
    this.ends = null;
    this.anchor3D = this.fit = null;
    const plane = panePlanes(vol).find((p) => p.kind === def.source)!;
    const { u, v, w } = plane;
    const sp = vol.spacing;
    const len = Math.hypot(def.b[0] - def.a[0], def.b[1] - def.a[1]) || 1;
    const dir: Point = [(def.b[0] - def.a[0]) / len, (def.b[1] - def.a[1]) / len];

    // Extend the line both ways to the edges of the scan.
    let s0 = -Infinity;
    let s1 = Infinity;
    const limits = [vol.dims[u] * sp[u], vol.dims[v] * sp[v]];
    for (let k = 0; k < 2; k++) {
      if (Math.abs(dir[k]) < 1e-9) continue;
      const t0 = (0 - def.a[k]) / dir[k];
      const t1 = (limits[k] - def.a[k]) / dir[k];
      s0 = Math.max(s0, Math.min(t0, t1));
      s1 = Math.min(s1, Math.max(t0, t1));
    }
    if (!(s1 > s0)) {
      s0 = 0;
      s1 = len;
    }

    const o: Vec3 = [0, 0, 0];
    o[u] = (def.a[0] + s0 * dir[0]) / sp[u];
    o[v] = (def.a[1] + s0 * dir[1]) / sp[v];
    const eu: Vec3 = [0, 0, 0];
    eu[u] = dir[0] / sp[u];
    eu[v] = dir[1] / sp[v];
    const ev: Vec3 = [0, 0, 0];
    ev[w] = 1 / sp[w];
    this.frame = { key: CutPane.keyOf(def), label: 'Cut', color: 'cut', o, eu, ev, home: { cut: def } };
    // Up and down on the cut follow the way the wheel scrolls the view it was drawn on, so a cut
    // drawn on the axial view has the head at the top.
    this.flip = plane.flipW;

    // One picture column per voxel-width along the line, one row per voxel along the cut's depth.
    this.mmPerCol = Math.min(sp[u], sp[v]);
    this.mmPerRow = sp[w];
    this.cols = Math.max(2, Math.round((s1 - s0) / this.mmPerCol));
    this.rows = vol.dims[w];
    this.anchor = [(this.cols * this.mmPerCol) / 2, (this.rows * this.mmPerRow) / 2];
    const n = this.cols * this.rows;
    if (!this.image || this.image.length !== n) this.image = new Int16Array(n);

    // Every row uses the same four neighbours and weights per column, so work them out once.
    const strides = [1, vol.dims[0], vol.dims[0] * vol.dims[1]];
    const base = new Int32Array(this.cols).fill(-1);
    const wx = new Float32Array(this.cols);
    const wy = new Float32Array(this.cols);
    for (let c = 0; c < this.cols; c++) {
      const s = (c + 0.5) * this.mmPerCol;
      const fu = o[u] + s * eu[u] - 0.5;
      const fv = o[v] + s * eu[v] - 0.5;
      const iu = Math.floor(fu);
      const iv = Math.floor(fv);
      if (iu < 0 || iv < 0 || iu >= vol.dims[u] - 1 || iv >= vol.dims[v] - 1) continue;
      base[c] = iu * strides[u] + iv * strides[v];
      wx[c] = fu - iu;
      wy[c] = fv - iv;
    }
    const d = vol.data;
    const su = strides[u];
    const sv = strides[v];
    const out = this.image;
    for (let r = 0; r < this.rows; r++) {
      const depth = r * strides[w];
      const row = r * this.cols;
      for (let c = 0; c < this.cols; c++) {
        const b = base[c];
        if (b < 0) {
          out[row + c] = -2000;
          continue;
        }
        const p = depth + b;
        const top = d[p] * (1 - wx[c]) + d[p + su] * wx[c];
        const bottom = d[p + sv] * (1 - wx[c]) + d[p + sv + su] * wx[c];
        out[row + c] = Math.round(top * (1 - wy[c]) + bottom * wy[c]);
      }
    }
    this.dirty = true;
    this.host.invalidate();
  }

  /** Builds the slice through two picked points: the most upright plane holding them, then turned. */
  private buildThroughPoints(vol: Volume, def: PointsCut, quick: boolean, reframe: boolean): void {
    const sp = vol.spacing;
    const { eu, ev } = pointsCutAxes(vol, def);
    const P: Vec3 = [def.p[0] * sp[0], def.p[1] * sp[1], def.p[2] * sp[2]];
    const Q: Vec3 = [def.q[0] * sp[0], def.q[1] * sp[1], def.q[2] * sp[2]];

    // The picture covers everything the plane crosses inside the scan.
    let s0 = Infinity;
    let s1 = -Infinity;
    let t0 = Infinity;
    let t1 = -Infinity;
    for (let c = 0; c < 8; c++) {
      const rel: Vec3 = [
        (c & 1 ? vol.dims[0] * sp[0] : 0) - P[0],
        (c & 2 ? vol.dims[1] * sp[1] : 0) - P[1],
        (c & 4 ? vol.dims[2] * sp[2] : 0) - P[2],
      ];
      const s = dot3(rel, eu);
      const t = dot3(rel, ev);
      s0 = Math.min(s0, s);
      s1 = Math.max(s1, s);
      t0 = Math.min(t0, t);
      t1 = Math.max(t1, t);
    }
    const px = Math.min(...sp) * (quick ? 2 : 1);
    this.mmPerCol = this.mmPerRow = px;
    this.cols = Math.max(2, Math.min(4096, Math.round((s1 - s0) / px)));
    this.rows = Math.max(2, Math.min(4096, Math.round((t1 - t0) / px)));
    this.flip = true;

    const origin = mix3(mix3(P, 1, eu, s0), 1, ev, t0);
    const o: Vec3 = [origin[0] / sp[0], origin[1] / sp[1], origin[2] / sp[2]];
    const euV: Vec3 = [eu[0] / sp[0], eu[1] / sp[1], eu[2] / sp[2]];
    const evV: Vec3 = [ev[0] / sp[0], ev[1] / sp[1], ev[2] / sp[2]];
    this.frame = { key: CutPane.keyOf(def), label: 'Cut', color: 'cut', o, eu: euV, ev: evV, home: { cut: def } };
    const rel: Vec3 = [Q[0] - P[0], Q[1] - P[1], Q[2] - P[2]];
    this.ends = [[-s0, -t0], [dot3(rel, eu) - s0, dot3(rel, ev) - t0]];

    const n2 = this.cols * this.rows;
    if (!this.image || this.image.length !== n2) this.image = new Int16Array(n2);
    const out = this.image;
    const data = vol.data;
    const [ni, nj, nk] = vol.dims;
    const sj = ni;
    const sk = ni * nj;
    // Step per picture column, in voxels.
    const dx = euV[0] * px;
    const dy = euV[1] * px;
    const dz = euV[2] * px;
    for (let r = 0; r < this.rows; r++) {
      const b = (r + 0.5) * px;
      // Voxel-centre coordinates of the first sample on this row.
      let x = o[0] + b * evV[0] + 0.5 * dx - 0.5;
      let y = o[1] + b * evV[1] + 0.5 * dy - 0.5;
      let z = o[2] + b * evV[2] + 0.5 * dz - 0.5;
      const row = r * this.cols;
      for (let c = 0; c < this.cols; c++, x += dx, y += dy, z += dz) {
        const x0 = Math.floor(x);
        const y0 = Math.floor(y);
        const z0 = Math.floor(z);
        if (x0 < 0 || y0 < 0 || z0 < 0 || x0 >= ni - 1 || y0 >= nj - 1 || z0 >= nk - 1) {
          out[row + c] = -2000;
          continue;
        }
        const fx = x - x0;
        const fy = y - y0;
        const fz = z - z0;
        const i = x0 + sj * y0 + sk * z0;
        const c00 = data[i] + (data[i + 1] - data[i]) * fx;
        const c10 = data[i + sj] + (data[i + sj + 1] - data[i + sj]) * fx;
        const c01 = data[i + sk] + (data[i + sk + 1] - data[i + sk]) * fx;
        const c11 = data[i + sk + sj] + (data[i + sk + sj + 1] - data[i + sk + sj]) * fx;
        const lower = c00 + (c10 - c00) * fy;
        const upper = c01 + (c11 - c01) * fy;
        out[row + c] = Math.round(lower + (upper - lower) * fz);
      }
    }
    this.dirty = true;

    // A newly picked pair is framed so both ends and some bone around them fill the view. After
    // that the view stays centred on the same point of the scan, whatever is turned or adjusted.
    if (reframe || !this.anchor3D || !this.fit) {
      const [a0, a1] = this.ends;
      this.anchor3D = [(def.p[0] + def.q[0]) / 2, (def.p[1] + def.q[1]) / 2, (def.p[2] + def.q[2]) / 2];
      this.fit = [Math.abs(a1[0] - a0[0]) + 50, Math.abs(a1[1] - a0[1]) + 50];
      this.zoom = 1;
      this.panX = this.panY = 0;
    }
    const at: Vec3 = [this.anchor3D[0] * sp[0] - origin[0], this.anchor3D[1] * sp[1] - origin[1], this.anchor3D[2] * sp[2] - origin[2]];
    this.anchor = [dot3(at, eu), this.rows * px - dot3(at, ev)];
    if (Math.round(def.spin) !== Number(this.spinInput.value)) this.spinInput.value = String(Math.round(def.spin));
    this.spinBox.querySelector('.pane-spin-value')!.textContent = `${Math.round(def.spin)}°`;
    this.host.invalidate();
  }

  /**
   * The point the magnifier should show on this view, if any: an end being dragged, or, with a
   * measuring tool chosen, wherever the pointer is.
   */
  loupePoint(): Point | null {
    if (this.ends && this.drag?.mode === 'end0') return this.ends[0];
    if (this.ends && this.drag?.mode === 'end1') return this.ends[1];
    if (this.hover && !this.drag && MEASURE[this.host.tool()]) return this.toPlane(this.hover.x, this.hover.y);
    return null;
  }

  /** Which end of a two-point cut, if either, is within reach of a point of the view. */
  private endAt(x: number, y: number, reach: number): 0 | 1 | null {
    if (!this.ends || this.bare) return null;
    for (const i of [0, 1] as const) {
      const [sx, sy] = this.toScreen(this.ends[i][0], this.ends[i][1]);
      if (Math.hypot(x - sx, y - sy) <= reach + 5) return i;
    }
    return null;
  }

  // ---- geometry: plane millimetres (a along the line, b into the depth) <-> view pixels ----

  private size(): [number, number] {
    return [this.cols * this.mmPerCol, this.rows * this.mmPerRow];
  }

  private scale(): number {
    const [w, h] = this.fit ?? this.size();
    return Math.min(this.rect.w / w, this.rect.h / h) * 0.96 * this.zoom;
  }

  /** View pixel to picture millimetres (across, down). */
  private toImage(x: number, y: number): [number, number] {
    const s = this.scale();
    return [(x - this.rect.w / 2) / s + this.anchor[0] + this.panX, (y - this.rect.h / 2) / s + this.anchor[1] + this.panY];
  }

  private toPlane(x: number, y: number): Point {
    const [u, v] = this.toImage(x, y);
    return [u, this.flip ? this.size()[1] - v : v];
  }

  private toScreen(a: number, b: number): [number, number] {
    const s = this.scale();
    const v = this.flip ? this.size()[1] - b : b;
    return [(a - this.anchor[0] - this.panX) * s + this.rect.w / 2, (v - this.anchor[1] - this.panY) * s + this.rect.h / 2];
  }

  /** The picture's extent in the plane's millimetres. */
  extent(): [number, number] {
    return this.size();
  }

  /** This view as the measurement layer sees it, or null when there is no cut. */
  view(): PaneView | null {
    if (!this.frame) return null;
    return {
      frame: this.frame,
      width: this.rect.w,
      height: this.rect.h,
      toScreen: (a, b) => this.toScreen(a, b),
      toPlane: (x, y) => this.toPlane(x, y),
      left: this.rect.x,
      top: this.rect.y,
    };
  }

  /** Picture texel under a view pixel, for drawing and for the magnifier. */
  texelAt(x: number, y: number): [number, number] {
    const [a, b] = this.toPlane(x, y);
    return [a / this.mmPerCol, b / this.mmPerRow];
  }

  get slot(): number {
    return SLOT;
  }

  texelsPerPixel(dpr: number): number {
    return 1 / (this.scale() * dpr * Math.min(this.mmPerCol, this.mmPerRow));
  }

  private zoomAt(x: number, y: number, factor: number): void {
    const before = this.toImage(x, y);
    this.zoom = clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    const after = this.toImage(x, y);
    this.panX += before[0] - after[0];
    this.panY += before[1] - after[1];
    this.host.invalidate();
  }

  // ---- input ----------------------------------------------------------------------------

  private local(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private navigate(x: number, y: number): void {
    if (!this.frame || !this.vol) return;
    const p = voxelAt(this.frame, this.toPlane(x, y));
    if (p.some((c, a) => c < 0 || c >= this.vol!.dims[a])) return;
    this.host.navigate(p.map(Math.floor) as Vec3);
  }

  private bind(): void {
    const e = this.el;
    const onControl = (ev: Event) => !!(ev.target as HTMLElement).closest?.('.pane-tools, .pane-spin');

    e.addEventListener('pointerdown', (ev) => {
      const view = this.view();
      if (!view || onControl(ev)) return;
      e.setPointerCapture(ev.pointerId);
      const [x, y] = this.local(ev);
      this.pointers.set(ev.pointerId, { x, y });
      this.hover = null;
      if (this.pointers.size > 1) {
        this.drag = null;
        return;
      }
      const tool = this.host.tool();
      let mode: Mode = tool === 'pan' || tool === 'scroll' ? 'pan' : tool === 'zoom' ? 'zoom' : tool === 'window' ? 'window' : 'navigate';
      if (ev.button === 1 || ev.shiftKey) mode = 'pan';
      else if (ev.button === 2) mode = 'window';
      else if (ev.ctrlKey || ev.metaKey) mode = 'zoom';
      else {
        const reach = ev.pointerType === 'touch' ? 12 : 6;
        // Existing things first: a measurement's handles, then the cut's own two ends.
        const end = this.host.marks().hit(view, x, y, reach) ? null : this.endAt(x, y, reach);
        const taken = end !== null ? null : this.host.marks().pointerDown(view, x, y, MEASURE[tool] ?? null, reach);
        if (taken === 'done') {
          ev.preventDefault();
          return;
        }
        if (end !== null) mode = end === 0 ? 'end0' : 'end1';
        else if (taken === 'drag') mode = 'measure';
      }
      this.drag = { mode, x, y, ax: x, ay: y };
      if (mode === 'navigate') this.navigate(x, y);
      ev.preventDefault();
    });

    e.addEventListener('pointermove', (ev) => {
      const view = this.view();
      if (!view) return;
      const [x, y] = this.local(ev);
      const known = this.pointers.get(ev.pointerId);
      if (known) {
        known.x = x;
        known.y = y;
      }
      const d = this.drag;
      if (!d || !known) {
        if (ev.pointerType !== 'touch' && !onControl(ev)) {
          this.hover = { x, y };
          e.style.cursor = this.host.marks().hover(view, x, y, 6) ?? (this.endAt(x, y, 6) !== null ? 'grab' : '');
          this.host.invalidate();
        }
        return;
      }
      const dx = x - d.x;
      const dy = y - d.y;
      d.x = x;
      d.y = y;
      if (d.mode === 'measure') this.host.marks().pointerMove(view, x, y);
      else if (d.mode === 'end0' || d.mode === 'end1') {
        // The end stays in the plane on screen and moves by as much as the pointer does; the cut
        // is rebuilt through its new position.
        const i = d.mode === 'end0' ? 0 : 1;
        const now = this.toPlane(x, y);
        const was = this.toPlane(x - dx, y - dy);
        const at = this.ends![i];
        this.host.movePoint(i, voxelAt(view.frame, [at[0] + now[0] - was[0], at[1] + now[1] - was[1]]));
      }
      else if (d.mode === 'navigate') this.navigate(x, y);
      else if (d.mode === 'pan') {
        const s = this.scale();
        this.panX -= dx / s;
        this.panY -= dy / s;
        this.host.invalidate();
      } else if (d.mode === 'zoom') this.zoomAt(d.ax, d.ay, Math.exp(-dy * 0.01));
      else {
        const [center, width] = this.host.window();
        const k = clamp(width / 400, 0.5, 24);
        this.host.setWindow(center + dy * k, width + dx * k);
        const [c2, w2] = this.host.window();
        this.host.tag(this.rect.x + x, this.rect.y + y, `L ${c2}  W ${w2}`);
      }
    });

    const end = (ev: PointerEvent) => {
      const view = this.view();
      this.pointers.delete(ev.pointerId);
      if (this.drag?.mode === 'measure' && view) this.host.marks().pointerUp(view);
      this.drag = null;
      this.host.tag(0, 0, null);
      this.host.invalidate();
    };
    e.addEventListener('pointerup', end);
    e.addEventListener('pointercancel', end);
    e.addEventListener('pointerleave', () => {
      this.hover = null;
      e.style.cursor = '';
      this.host.invalidate();
    });
    e.addEventListener(
      'wheel',
      (ev) => {
        const def = this.def;
        if (!this.frame || !def) return;
        ev.preventDefault();
        const [x, y] = this.local(ev);
        const px = ev.deltaMode === 1 ? ev.deltaY * 33 : ev.deltaMode === 2 ? ev.deltaY * 400 : ev.deltaY;
        if (ev.ctrlKey || ev.metaKey) {
          this.zoomAt(x, y, Math.exp(-clamp(px, -40, 40) * 0.01));
          return;
        }
        // As on the slice views, the wheel moves through the scan and Ctrl-wheel zooms. Here
        // "through" means turning a two-point cut about its line, or sliding a drawn cut sideways.
        let steps: number;
        if (Math.abs(px) >= 40) {
          steps = Math.sign(px) * Math.max(1, Math.round(Math.abs(px) / 100));
          this.wheelAcc = 0;
        } else {
          this.wheelAcc += px;
          steps = Math.trunc(this.wheelAcc / 16);
          this.wheelAcc -= steps * 16;
        }
        if (!steps) return;
        if (!isPoints(def)) {
          this.host.slide(steps);
          return;
        }
        // Three degrees a notch, all the way round. Drawn at half detail until the wheel rests.
        let spin = def.spin + steps * 3;
        spin = ((((spin + 180) % 360) + 360) % 360) - 180;
        this.host.spin(spin, false);
        if (this.settle !== null) clearTimeout(this.settle);
        this.settle = window.setTimeout(() => {
          this.settle = null;
          if (isPoints(this.def)) this.host.spin(this.def.spin, true);
        }, 220);
      },
      { passive: false },
    );
    e.addEventListener('dblclick', (ev) => {
      if (this.frame && !onControl(ev)) this.host.toggleMaximise();
    });
    e.addEventListener('contextmenu', (ev) => ev.preventDefault());
  }

  // ---- drawing --------------------------------------------------------------------------

  /** Uploads the picture if it changed and returns how to draw it, or null when hidden. */
  prepare(dpr: number): PaneDraw | null {
    if (!this.image || !this.frame || this.rect.w < 2 || this.rect.h < 2) return null;
    if (this.dirty) {
      this.renderer.upload(SLOT, { data: this.image, width: this.cols, height: this.rows });
      this.dirty = false;
    }
    const x0 = Math.round(this.rect.x * dpr);
    const y0 = Math.round(this.rect.y * dpr);
    const x1 = Math.round((this.rect.x + this.rect.w) * dpr);
    const y1 = Math.round((this.rect.y + this.rect.h) * dpr);
    const o = this.texelAt(0, 0);
    const ax = this.texelAt(1 / dpr, 0);
    const ay = this.texelAt(0, 1 / dpr);
    return {
      slot: SLOT, x: x0, y: y0, w: x1 - x0, h: y1 - y0,
      rowX: [ax[0] - o[0], ay[0] - o[0], o[0]],
      rowY: [ax[1] - o[1], ay[1] - o[1], o[1]],
      texPerPx: this.texelsPerPixel(dpr),
    };
  }

  overlay(ctx: CanvasRenderingContext2D, dpr: number): void {
    const view = this.view();
    const length = this.def && this.vol ? cutLength(this.def, this.vol.spacing) : 0;
    const zoom = Math.abs(this.zoom - 1) > 0.005 ? `  ·  ${this.zoom.toFixed(1)}×` : '';
    const title = !view ? 'Cut' : this.bare ? `Along the implant${zoom}` : isPoints(this.def) ? `Cut  ·  ${length.toFixed(1)} mm between the points${zoom}` : `Cut  ·  line ${length.toFixed(1)} mm${zoom}`;
    if (this.title.textContent !== title) this.title.textContent = title;
    let text = '';
    if (view && this.hover && this.vol) {
      const value = valueAt(this.vol, voxelAt(view.frame, this.toPlane(this.hover.x, this.hover.y)));
      if (!Number.isNaN(value)) text = `Grey value ${Math.round(value)}`;
    }
    if (this.readout.textContent !== text) this.readout.textContent = text;
    if (!view || this.rect.w < 2 || this.rect.h < 2) return;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, this.rect.x * dpr, this.rect.y * dpr);
    ctx.beginPath();
    ctx.rect(0, 0, this.rect.w, this.rect.h);
    ctx.clip();
    if (this.ends && !this.bare) {
      // The line between the two picked points, its length, and a handle on each end.
      const a = this.toScreen(this.ends[0][0], this.ends[0][1]);
      const b = this.toScreen(this.ends[1][0], this.ends[1][1]);
      for (const [color, width] of [['rgba(0,0,0,0.6)', 3.5], [COLOR, 1.5]] as const) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
      }
      for (const h of [a, b]) {
        ctx.beginPath();
        ctx.rect(h[0] - 5, h[1] - 5, 10, 10);
        ctx.fillStyle = COLOR;
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.7)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      const text = `${length.toFixed(1)} mm`;
      ctx.font = '600 12px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      const tw = ctx.measureText(text).width + 12;
      const far = b[0] >= a[0] ? b : a;
      const lx = clamp(far[0] + 12, 4, this.rect.w - tw - 4);
      const ly = clamp(far[1] - 10, 30, this.rect.h - 30);
      ctx.fillStyle = 'rgba(10,12,16,0.78)';
      ctx.beginPath();
      ctx.roundRect(lx, ly - 10, tw, 20, 5);
      ctx.fill();
      ctx.fillStyle = COLOR;
      ctx.fillText(text, lx + 6, ly);
    }
    this.host.marks().draw(ctx, view);

    // Scale bar, as on the slice views.
    const s = this.scale();
    const target = clamp(this.rect.w * 0.22, 50, 180);
    let mm = 0.1;
    for (const step of [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200]) if (step * s <= target) mm = step;
    const len = mm * s;
    const bx = this.rect.w - 16 - len;
    const by = this.rect.h - 16;
    ctx.strokeStyle = ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(bx, by - 4);
    ctx.lineTo(bx, by);
    ctx.lineTo(bx + len, by);
    ctx.lineTo(bx + len, by - 4);
    ctx.stroke();
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${mm} mm`, bx + len / 2, by - 4);
    ctx.restore();
  }
}
