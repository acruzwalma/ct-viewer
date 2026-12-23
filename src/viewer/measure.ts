// Measurements drawn on a slice: distance, angle, and grey-value statistics in an ellipse.
//
// Each measurement lives on a plane through the scan (a standard slice or a cut) and stores
// its points in that plane's own millimetre coordinates. Lengths and angles are therefore
// plain 2D geometry in real units, whatever the plane's tilt or the zoom on screen.

import type { Vec3, Volume } from '../volume';

export type MeasureKind = 'ruler' | 'angle' | 'roi';
export type PlaneColor = 'axial' | 'coronal' | 'sagittal' | 'cut' | 'section' | 'implant';

/** A plane through the scan: voxel position = o + a * eu + b * ev, with a and b in millimetres. */
export interface Frame {
  /** Identifies the plane; measurements show only on the plane they were drawn on. */
  key: string;
  label: string;
  color: PlaneColor;
  o: Vec3;
  eu: Vec3;
  ev: Vec3;
  /** What the viewer needs to bring this plane back on screen. */
  home: unknown;
}

export type Point = [number, number];

export interface Measurement {
  id: number;
  kind: MeasureKind;
  frame: Frame;
  /** Ruler: two ends. Angle: end, corner, end. Region: two opposite corners of its bounding box. */
  points: Point[];
  /** Label lines, refreshed whenever the points change. */
  text: string[];
}

/** What the measurement layer needs to know about one view to draw and hit-test in it. */
export interface PaneView {
  frame: Frame;
  width: number;
  height: number;
  toScreen(a: number, b: number): [number, number];
  toPlane(x: number, y: number): Point;
  /** Where the view's corner is on the stage, for things that open beside something in it. */
  left?: number;
  top?: number;
}

/** What a view asks of whatever is drawn on top of its picture and can be picked up there. */
export interface Marks {
  hit(view: PaneView, x: number, y: number, reach: number): unknown;
  pointerDown(view: PaneView, x: number, y: number, tool: MeasureKind | null, reach: number): 'drag' | 'done' | null;
  pointerMove(view: PaneView, x: number, y: number): void;
  pointerUp(view: PaneView): void;
  hover(view: PaneView, x: number, y: number, reach: number): string | null;
  draw(ctx: CanvasRenderingContext2D, view: PaneView): void;
}

export interface MeasureSummary {
  id: number;
  kind: MeasureKind | 'implant';
  label: string;
  color: PlaneColor;
  text: string;
  selected: boolean;
  /** For an implant: its number, the user's label for it (may be empty), its size, and what its abutment says. */
  implant?: { id: number; name: string; size: string; abutment: [string, string] | null; sinus?: { text: string; near: boolean } | null; bone?: { text: string; edited: boolean; editing: boolean; found: boolean; check: boolean }; nerve?: { text: string; near: boolean } | null };
}

type Part = number | 'body';

const COLOR = '#5ce1e6';
const MIN_DRAG_PX = 4;

export function voxelAt(f: Frame, p: Point): Vec3 {
  return [f.o[0] + p[0] * f.eu[0] + p[1] * f.ev[0], f.o[1] + p[0] * f.eu[1] + p[1] * f.ev[1], f.o[2] + p[0] * f.eu[2] + p[1] * f.ev[2]];
}

export function distanceMm(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** Angle at `corner` between the arms to `a` and `b`, in degrees. */
export function angleDeg(a: Point, corner: Point, b: Point): number {
  const ax = a[0] - corner[0];
  const ay = a[1] - corner[1];
  const bx = b[0] - corner[0];
  const by = b[1] - corner[1];
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  if (la === 0 || lb === 0) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)))) * 180) / Math.PI;
}

/** The scan's value at a continuous voxel position (voxel i spans i..i+1), or NaN outside it. */
export function valueAt(vol: Volume, p: Vec3): number {
  const [ni, nj, nk] = vol.dims;
  const x = p[0] - 0.5;
  const y = p[1] - 0.5;
  const z = p[2] - 0.5;
  if (x < -0.5 || y < -0.5 || z < -0.5 || x > ni - 0.5 || y > nj - 0.5 || z > nk - 0.5) return NaN;
  const x0 = Math.max(0, Math.min(ni - 1, Math.floor(x)));
  const y0 = Math.max(0, Math.min(nj - 1, Math.floor(y)));
  const z0 = Math.max(0, Math.min(nk - 1, Math.floor(z)));
  const x1 = Math.min(ni - 1, x0 + 1);
  const y1 = Math.min(nj - 1, y0 + 1);
  const z1 = Math.min(nk - 1, z0 + 1);
  const fx = Math.max(0, Math.min(1, x - x0));
  const fy = Math.max(0, Math.min(1, y - y0));
  const fz = Math.max(0, Math.min(1, z - z0));
  const d = vol.data;
  const at = (i: number, j: number, k: number) => d[i + ni * (j + nj * k)];
  const c00 = at(x0, y0, z0) * (1 - fx) + at(x1, y0, z0) * fx;
  const c10 = at(x0, y1, z0) * (1 - fx) + at(x1, y1, z0) * fx;
  const c01 = at(x0, y0, z1) * (1 - fx) + at(x1, y0, z1) * fx;
  const c11 = at(x0, y1, z1) * (1 - fx) + at(x1, y1, z1) * fx;
  return (c00 * (1 - fy) + c10 * fy) * (1 - fz) + (c01 * (1 - fy) + c11 * fy) * fz;
}

export interface RegionStats {
  count: number;
  mean: number;
  sd: number;
  min: number;
  max: number;
  areaMm2: number;
}

/**
 * Statistics over the ellipse inscribed in two corners. The plane is sampled on a grid one
 * voxel apart; on a standard slice the samples fall exactly on voxel centres, so the figures
 * are those of the voxels themselves.
 */
export function regionStats(vol: Volume, frame: Frame, points: Point[]): RegionStats {
  const [p0, p1] = points;
  const ca = (p0[0] + p1[0]) / 2;
  const cb = (p0[1] + p1[1]) / 2;
  const ra = Math.abs(p1[0] - p0[0]) / 2;
  const rb = Math.abs(p1[1] - p0[1]) / 2;
  const out: RegionStats = { count: 0, mean: 0, sd: 0, min: 0, max: 0, areaMm2: Math.PI * ra * rb };
  if (ra <= 0 || rb <= 0) return out;
  // Millimetres per voxel step along each in-plane direction.
  const stepA = 1 / Math.hypot(...frame.eu);
  const stepB = 1 / Math.hypot(...frame.ev);
  let sum = 0;
  let sumSq = 0;
  let min = Infinity;
  let max = -Infinity;
  let count = 0;
  for (let j = Math.floor((cb - rb) / stepB); j <= Math.ceil((cb + rb) / stepB); j++) {
    const b = (j + 0.5) * stepB;
    const db = (b - cb) / rb;
    for (let i = Math.floor((ca - ra) / stepA); i <= Math.ceil((ca + ra) / stepA); i++) {
      const a = (i + 0.5) * stepA;
      const da = (a - ca) / ra;
      if (da * da + db * db > 1) continue;
      const value = valueAt(vol, voxelAt(frame, [a, b]));
      if (Number.isNaN(value)) continue;
      sum += value;
      sumSq += value * value;
      if (value < min) min = value;
      if (value > max) max = value;
      count++;
    }
  }
  if (count === 0) return out;
  const mean = sum / count;
  return { count, mean, sd: Math.sqrt(Math.max(0, sumSq / count - mean * mean)), min: Math.round(min), max: Math.round(max), areaMm2: out.areaMm2 };
}

function segmentDistance(px: number, py: number, a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / len));
  return Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy);
}

export class Measurements {
  items: Measurement[] = [];
  selected: number | null = null;
  private nextId = 1;
  private grab: { m: Measurement; part: Part; last: Point; creating: boolean } | null = null;
  /** The point last grabbed on the selected measurement; arrow keys nudge it. */
  private active: Part = 'body';
  /** An angle whose second arm still follows the pointer, waiting for the click that places it. */
  private pending: { m: Measurement; index: number } | null = null;
  /** True while the press that places a pending point is held; its release may finish the measurement. */
  private placing = false;
  /** Where the selected measurement's delete button was last drawn. */
  private deleteAt: { id: number; x: number; y: number } | null = null;
  /** Which plane's view drew that delete button. */
  private shownIn: string | null = null;

  /**
   * `finished` is called when a new measurement has all its points, whether it was dragged out
   * or placed click by click.
   */
  constructor(private volume: () => Volume | null, private changed: () => void, private finished: () => void = () => {}) {}

  // ---- queries --------------------------------------------------------------------------

  summary(): MeasureSummary[] {
    return this.items.map((m) => ({
      id: m.id, kind: m.kind, label: m.frame.label, color: m.frame.color, text: m.text.join(' · '), selected: m.id === this.selected,
    }));
  }

  get(id: number): Measurement | undefined {
    return this.items.find((m) => m.id === id);
  }

  private shown(view: PaneView, m: Measurement): boolean {
    return m.frame.key === view.frame.key;
  }

  private screen(view: PaneView, _m: Measurement, p: Point): [number, number] {
    return view.toScreen(p[0], p[1]);
  }

  /** The four corners of a region's bounding box, in a fixed order used for its handles. */
  private corners(m: Measurement): Point[] {
    const [a, b] = m.points;
    return [0, 1, 2, 3].map((k) => [(k === 0 || k === 3 ? a : b)[0], (k < 2 ? a : b)[1]] as Point);
  }

  /** True while a measurement is waiting for a click to place its next point. */
  awaiting(): boolean {
    return this.pending !== null;
  }

  /** The point being dragged right now, and the plane it is on, for the magnifier. */
  dragging(): { key: string; point: Point } | null {
    const g = this.grab;
    if (!g) {
      // A point still following the pointer counts as held.
      const w = this.pending;
      return w ? { key: w.m.frame.key, point: w.m.points[w.index] } : null;
    }
    if (g.part === 'body') return null;
    const pts = g.m.kind === 'roi' ? this.corners(g.m) : g.m.points;
    return { key: g.m.frame.key, point: pts[g.part] };
  }

  /** Moves the selected measurement's last-grabbed point (or all of it) by millimetres in its plane. */
  nudge(da: number, db: number): boolean {
    const m = this.selected === null ? undefined : this.get(this.selected);
    if (!m) return false;
    const part = this.active;
    if (part === 'body' || part >= (m.kind === 'roi' ? 4 : m.points.length)) {
      for (const p of m.points) {
        p[0] += da;
        p[1] += db;
      }
    } else if (m.kind === 'roi') {
      m.points[part === 0 || part === 3 ? 0 : 1][0] += da;
      m.points[part < 2 ? 0 : 1][1] += db;
    } else {
      m.points[part][0] += da;
      m.points[part][1] += db;
    }
    this.refresh(m);
    this.changed();
    return true;
  }

  private handles(m: Measurement): Point[] {
    return m.kind === 'roi' ? this.corners(m) : m.points;
  }

  /** What is under this point: a handle (its index), the body, or the delete button. */
  hit(view: PaneView, x: number, y: number, reach: number): { m: Measurement; part: Part | 'delete' } | null {
    const del = this.deleteAt;
    if (del && Math.hypot(x - del.x, y - del.y) <= 9 + reach / 2) {
      const m = this.get(del.id);
      if (m && this.shown(view, m)) return { m, part: 'delete' };
    }
    // Topmost (most recent) first, and the selected one before all others.
    const order = [...this.items].reverse().sort((a, b) => Number(b.id === this.selected) - Number(a.id === this.selected));
    for (const m of order) {
      if (!this.shown(view, m)) continue;
      const hs = this.handles(m).map((p) => this.screen(view, m, p));
      for (let i = 0; i < hs.length; i++) {
        if (Math.hypot(x - hs[i][0], y - hs[i][1]) <= reach + 3) return { m, part: i };
      }
      if (m.kind === 'roi') {
        const cx = (hs[0][0] + hs[2][0]) / 2;
        const cy = (hs[0][1] + hs[2][1]) / 2;
        const rx = Math.abs(hs[2][0] - hs[0][0]) / 2 + reach;
        const ry = Math.abs(hs[2][1] - hs[0][1]) / 2 + reach;
        if (rx > 0 && ry > 0 && ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) return { m, part: 'body' };
      } else {
        for (let i = 0; i + 1 < hs.length; i++) {
          if (segmentDistance(x, y, hs[i], hs[i + 1]) <= reach) return { m, part: 'body' };
        }
      }
    }
    return null;
  }

  // ---- editing --------------------------------------------------------------------------

  private point(view: PaneView, x: number, y: number): Point {
    return view.toPlane(x, y);
  }

  private refresh(m: Measurement): void {
    const vol = this.volume();
    if (!vol) return;
    if (m.kind === 'ruler') {
      m.text = [`${distanceMm(m.points[0], m.points[1]).toFixed(1)} mm`];
    } else if (m.kind === 'angle') {
      m.text = m.points.length < 3 ? ['…'] : [`${angleDeg(m.points[0], m.points[1], m.points[2]).toFixed(1)}°`];
    } else {
      const s = regionStats(vol, m.frame, m.points);
      m.text = s.count
        ? [`Mean ${s.mean.toFixed(0)}  SD ${s.sd.toFixed(0)}`, `${s.areaMm2.toFixed(1)} mm²  ${s.min} to ${s.max}`]
        : [`${s.areaMm2.toFixed(1)} mm²`];
    }
  }

  /** Adds a finished measurement from points in a plane's millimetre coordinates. */
  add(kind: MeasureKind, frame: Frame, points: Point[]): Measurement {
    const m: Measurement = { id: this.nextId++, kind, frame, points, text: [] };
    this.refresh(m);
    this.items.push(m);
    this.selected = m.id;
    this.changed();
    return m;
  }

  /**
   * Handles a press in a view. Returns 'drag' when the press starts moving or creating a
   * measurement, 'done' when it was fully handled (a delete), or null when it was not for us.
   */
  pointerDown(view: PaneView, x: number, y: number, tool: MeasureKind | null, reach: number): 'drag' | 'done' | null {
    if (this.pending && this.shown(view, this.pending.m)) {
      // This press places the point that has been following the pointer; dragging still adjusts it.
      const { m, index } = this.pending;
      m.points[index] = this.point(view, x, y);
      this.refresh(m);
      this.active = m.kind === 'roi' ? 2 : index;
      this.grab = { m, part: this.active, last: view.toPlane(x, y), creating: false };
      this.placing = true;
      this.changed();
      return 'drag';
    }

    const h = this.hit(view, x, y, reach);
    if (h?.part === 'delete') {
      this.remove(h.m.id);
      return 'done';
    }
    if (h) {
      this.selected = h.m.id;
      this.active = h.part;
      this.grab = { m: h.m, part: h.part, last: view.toPlane(x, y), creating: false };
      this.changed();
      return 'drag';
    }

    if (tool) {
      this.cancel();
      const p = this.point(view, x, y);
      const m = this.add(tool, view.frame, [p, [...p] as Point]);
      this.active = tool === 'roi' ? 2 : 1;
      this.grab = { m, part: this.active, last: view.toPlane(x, y), creating: true };
      return 'drag';
    }

    if (this.selected !== null) {
      this.selected = null;
      this.changed();
    }
    return null;
  }

  pointerMove(view: PaneView, x: number, y: number): void {
    const g = this.grab;
    if (!g) return;
    const m = g.m;
    const [fu, fv] = view.toPlane(x, y);
    if (g.part === 'body') {
      for (const p of m.points) {
        p[0] += fu - g.last[0];
        p[1] += fv - g.last[1];
      }
    } else if (m.kind === 'roi') {
      // Corner k takes its first coordinate from the first point for k = 0 or 3, its second for k < 2.
      m.points[g.part === 0 || g.part === 3 ? 0 : 1][0] = fu;
      m.points[g.part < 2 ? 0 : 1][1] = fv;
    } else {
      m.points[g.part][0] = fu;
      m.points[g.part][1] = fv;
    }
    g.last = [fu, fv];
    this.refresh(m);
    this.changed();
  }

  pointerUp(view: PaneView): void {
    const g = this.grab;
    this.grab = null;
    if (!g) return;
    const m = g.m;

    if (this.placing && this.pending?.m === m) {
      // The pending point has just been placed.
      const index = this.pending.index;
      this.placing = false;
      this.pending = null;
      if (m.kind === 'angle' && index === 1) this.startSecondArm(view, m);
      else this.finished();
      this.changed();
      return;
    }
    this.placing = false;
    if (!g.creating) return;

    const a = this.screen(view, m, m.points[0]);
    const b = this.screen(view, m, m.points[1]);
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < MIN_DRAG_PX) {
      // A click, not a drag: the first point is placed and the second now follows the pointer
      // until the next click.
      this.pending = { m, index: 1 };
      this.changed();
      return;
    }
    if (m.kind === 'angle') this.startSecondArm(view, m);
    else this.finished();
  }

  /**
   * An angle's first arm is in place. Start the second at 60 degrees so it is visible at once;
   * it then follows the pointer until the next click places it.
   */
  private startSecondArm(view: PaneView, m: Measurement): void {
    const a = this.screen(view, m, m.points[0]);
    const b = this.screen(view, m, m.points[1]);
    const dx = a[0] - b[0];
    const dy = a[1] - b[1];
    const cos = Math.cos(Math.PI / 3);
    const sin = Math.sin(Math.PI / 3);
    m.points[2] = this.point(view, b[0] + dx * cos - dy * sin, b[1] + dx * sin + dy * cos);
    this.pending = { m, index: 2 };
    this.refresh(m);
    this.changed();
  }

  /** Mouse movement with no button down: steers a point waiting to be placed and reports the cursor to show. */
  hover(view: PaneView, x: number, y: number, reach: number): string | null {
    if (this.pending && this.shown(view, this.pending.m)) {
      const { m, index } = this.pending;
      m.points[index] = this.point(view, x, y);
      this.refresh(m);
      this.changed();
      return 'crosshair';
    }
    const h = this.hit(view, x, y, reach);
    if (!h) return null;
    return h.part === 'delete' ? 'pointer' : h.part === 'body' ? 'move' : 'grab';
  }

  /** Drops an angle that is still waiting for its second arm. */
  cancel(): void {
    if (!this.pending) return;
    const id = this.pending.m.id;
    this.pending = null;
    this.placing = false;
    this.remove(id);
  }

  remove(id: number): void {
    this.items = this.items.filter((m) => m.id !== id);
    if (this.selected === id) this.selected = null;
    if (this.pending?.m.id === id) this.pending = null;
    if (this.grab?.m.id === id) this.grab = null;
    this.changed();
  }

  clear(): void {
    this.items = [];
    this.selected = null;
    this.pending = null;
    this.grab = null;
    this.deleteAt = null;
    this.changed();
  }

  // ---- drawing --------------------------------------------------------------------------

  /** Draws this view's measurements. The context is already translated and clipped to the view. */
  draw(ctx: CanvasRenderingContext2D, view: PaneView): void {
    if (this.deleteAt && this.shownIn === view.frame.key) this.deleteAt = null;
    for (const m of this.items) {
      if (!this.shown(view, m)) continue;
      const selected = m.id === this.selected;
      const pts = m.points.map((p) => this.screen(view, m, p));

      const path = new Path2D();
      let anchor: [number, number];
      if (m.kind === 'roi') {
        const cx = (pts[0][0] + pts[1][0]) / 2;
        const cy = (pts[0][1] + pts[1][1]) / 2;
        const rx = Math.abs(pts[1][0] - pts[0][0]) / 2;
        const ry = Math.abs(pts[1][1] - pts[0][1]) / 2;
        path.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        anchor = [cx + rx + 10, cy];
      } else {
        path.moveTo(pts[0][0], pts[0][1]);
        for (const p of pts.slice(1)) path.lineTo(p[0], p[1]);
        if (m.kind === 'angle' && pts.length === 3) {
          const a0 = Math.atan2(pts[0][1] - pts[1][1], pts[0][0] - pts[1][0]);
          const a1 = Math.atan2(pts[2][1] - pts[1][1], pts[2][0] - pts[1][0]);
          let sweep = a1 - a0;
          if (sweep > Math.PI) sweep -= 2 * Math.PI;
          if (sweep < -Math.PI) sweep += 2 * Math.PI;
          const r = Math.min(22, Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]) / 2);
          path.moveTo(pts[1][0] + r * Math.cos(a0), pts[1][1] + r * Math.sin(a0));
          path.arc(pts[1][0], pts[1][1], r, a0, a0 + sweep, sweep < 0);
          // Put the label outside the angle, away from both arms.
          const mid = a0 + sweep / 2 + Math.PI;
          anchor = [pts[1][0] + 16 * Math.cos(mid) - (Math.cos(mid) < 0 ? 44 : 0), pts[1][1] + 16 * Math.sin(mid)];
        } else {
          const end = pts[1][0] >= pts[0][0] ? pts[1] : pts[0];
          anchor = [end[0] + 10, end[1] - 4];
        }
      }

      // A dark underlay keeps the lines readable over both bone and air.
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(0,0,0,0.65)';
      ctx.lineWidth = 3.5;
      ctx.stroke(path);
      ctx.strokeStyle = COLOR;
      ctx.lineWidth = 1.5;
      ctx.stroke(path);

      if (m.kind === 'roi' && selected) {
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(92,225,230,0.5)';
        ctx.strokeRect(Math.min(pts[0][0], pts[1][0]), Math.min(pts[0][1], pts[1][1]), Math.abs(pts[1][0] - pts[0][0]), Math.abs(pts[1][1] - pts[0][1]));
        ctx.setLineDash([]);
      }

      const handles = m.kind === 'roi' ? (selected ? this.corners(m).map((p) => this.screen(view, m, p)) : []) : pts;
      for (const h of handles) {
        ctx.beginPath();
        ctx.arc(h[0], h[1], selected ? 4 : 2.5, 0, Math.PI * 2);
        ctx.fillStyle = selected ? '#fff' : COLOR;
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.7)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      this.label(ctx, view, m, anchor, selected);
    }
  }

  private label(ctx: CanvasRenderingContext2D, view: PaneView, m: Measurement, anchor: [number, number], selected: boolean): void {
    ctx.font = '600 12px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const lineH = 15;
    const textW = Math.max(...m.text.map((t) => ctx.measureText(t).width));
    const w = textW + 12 + (selected ? 22 : 0);
    const h = m.text.length * lineH + 6;
    const x = Math.max(4, Math.min(view.width - w - 26, anchor[0]));
    const y = Math.max(28, Math.min(view.height - h - 24, anchor[1] - h / 2));

    ctx.fillStyle = 'rgba(10,12,16,0.78)';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 5);
    ctx.fill();
    ctx.fillStyle = selected ? '#fff' : COLOR;
    m.text.forEach((t, i) => ctx.fillText(t, x + 6, y + 3 + lineH * (i + 0.5)));

    if (selected) {
      const bx = x + w - 12;
      const by = y + h / 2;
      this.deleteAt = { id: m.id, x: bx, y: by };
      this.shownIn = view.frame.key;
      ctx.strokeStyle = '#ff8787';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(bx - 4, by - 4);
      ctx.lineTo(bx + 4, by + 4);
      ctx.moveTo(bx + 4, by - 4);
      ctx.lineTo(bx - 4, by + 4);
      ctx.stroke();
    }
  }
}
