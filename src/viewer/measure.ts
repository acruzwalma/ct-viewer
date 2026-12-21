// Measurements drawn on a slice: distance, angle, and grey-value statistics in an ellipse.
// Points are stored in the volume's own continuous voxel coordinates (voxel i spans i..i+1),
// so a measurement stays attached to the anatomy whatever the zoom, pan or layout.

import type { PaneKind, PanePlane, Vec3, Volume } from '../volume';

export type MeasureKind = 'ruler' | 'angle' | 'roi';

export interface Measurement {
  id: number;
  kind: MeasureKind;
  /** The view it was drawn in, and the slice of that view it lies on. */
  plane: PaneKind;
  u: 0 | 1 | 2;
  v: 0 | 1 | 2;
  w: 0 | 1 | 2;
  slice: number;
  /** Ruler: two ends. Angle: end, corner, end. Region: two opposite corners of its bounding box. */
  points: Vec3[];
  /** Label lines, refreshed whenever the points change. */
  text: string[];
}

/** What the measurement layer needs to know about one view to draw and hit-test in it. */
export interface PaneView {
  kind: PaneKind;
  plane: PanePlane;
  slice: number;
  width: number;
  height: number;
  toScreen(fu: number, fv: number): [number, number];
  toVoxel(x: number, y: number): [number, number];
}

export interface MeasureSummary {
  id: number;
  kind: MeasureKind;
  plane: PaneKind;
  slice: number;
  text: string;
  selected: boolean;
}

type Part = number | 'body';

const COLOR = '#5ce1e6';
const MIN_DRAG_PX = 4;

export function distanceMm(vol: Volume, a: Vec3, b: Vec3): number {
  let s = 0;
  for (let i = 0; i < 3; i++) {
    const d = (a[i] - b[i]) * vol.spacing[i];
    s += d * d;
  }
  return Math.sqrt(s);
}

/** Angle at `corner` between the arms to `a` and `b`, in degrees, measured in millimetre space. */
export function angleDeg(vol: Volume, a: Vec3, corner: Vec3, b: Vec3): number {
  let dot = 0;
  let la = 0;
  let lb = 0;
  for (let i = 0; i < 3; i++) {
    const x = (a[i] - corner[i]) * vol.spacing[i];
    const y = (b[i] - corner[i]) * vol.spacing[i];
    dot += x * y;
    la += x * x;
    lb += y * y;
  }
  if (la === 0 || lb === 0) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, dot / Math.sqrt(la * lb)))) * 180) / Math.PI;
}

export interface RegionStats {
  count: number;
  mean: number;
  sd: number;
  min: number;
  max: number;
  areaMm2: number;
}

/** Statistics over the voxels whose centres fall inside the ellipse inscribed in the two corners. */
export function regionStats(vol: Volume, m: Pick<Measurement, 'u' | 'v' | 'w' | 'slice' | 'points'>): RegionStats {
  const [p0, p1] = m.points;
  const cu = (p0[m.u] + p1[m.u]) / 2;
  const cv = (p0[m.v] + p1[m.v]) / 2;
  const ru = Math.abs(p1[m.u] - p0[m.u]) / 2;
  const rv = Math.abs(p1[m.v] - p0[m.v]) / 2;
  const areaMm2 = Math.PI * ru * vol.spacing[m.u] * rv * vol.spacing[m.v];
  const out: RegionStats = { count: 0, mean: 0, sd: 0, min: 0, max: 0, areaMm2 };
  if (ru <= 0 || rv <= 0) return out;

  const [ni, nj] = vol.dims;
  const strides = [1, ni, ni * nj];
  const base = m.slice * strides[m.w];
  const u0 = Math.max(0, Math.floor(cu - ru));
  const u1 = Math.min(vol.dims[m.u] - 1, Math.ceil(cu + ru));
  const v0 = Math.max(0, Math.floor(cv - rv));
  const v1 = Math.min(vol.dims[m.v] - 1, Math.ceil(cv + rv));
  let sum = 0;
  let sumSq = 0;
  let min = Infinity;
  let max = -Infinity;
  let count = 0;
  for (let iv = v0; iv <= v1; iv++) {
    const dv = (iv + 0.5 - cv) / rv;
    for (let iu = u0; iu <= u1; iu++) {
      const du = (iu + 0.5 - cu) / ru;
      if (du * du + dv * dv > 1) continue;
      const value = vol.data[base + iu * strides[m.u] + iv * strides[m.v]];
      sum += value;
      sumSq += value * value;
      if (value < min) min = value;
      if (value > max) max = value;
      count++;
    }
  }
  if (count === 0) return out;
  const mean = sum / count;
  return { count, mean, sd: Math.sqrt(Math.max(0, sumSq / count - mean * mean)), min, max, areaMm2 };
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
  private grab: { m: Measurement; part: Part; last: [number, number]; creating: boolean } | null = null;
  /** An angle whose second arm still follows the pointer, waiting for the click that places it. */
  private pending: Measurement | null = null;
  /** Where the selected measurement's delete button was last drawn. */
  private deleteAt: { id: number; x: number; y: number } | null = null;

  constructor(private volume: () => Volume | null, private changed: () => void) {}

  // ---- queries --------------------------------------------------------------------------

  summary(): MeasureSummary[] {
    return this.items.map((m) => ({
      id: m.id, kind: m.kind, plane: m.plane, slice: m.slice, text: m.text.join(' · '), selected: m.id === this.selected,
    }));
  }

  get(id: number): Measurement | undefined {
    return this.items.find((m) => m.id === id);
  }

  private shown(view: PaneView, m: Measurement): boolean {
    return m.plane === view.kind && m.slice === view.slice;
  }

  private screen(view: PaneView, m: Measurement, p: Vec3): [number, number] {
    return view.toScreen(p[m.u], p[m.v]);
  }

  /** The four corners of a region's bounding box, in a fixed order used for its handles. */
  private corners(m: Measurement): Vec3[] {
    const [a, b] = m.points;
    return [0, 1, 2, 3].map((k) => {
      const c: Vec3 = [...a];
      c[m.u] = (k === 0 || k === 3 ? a : b)[m.u];
      c[m.v] = (k < 2 ? a : b)[m.v];
      return c;
    });
  }

  private handles(m: Measurement): Vec3[] {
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

  private point(view: PaneView, x: number, y: number): Vec3 {
    const [fu, fv] = view.toVoxel(x, y);
    const p: Vec3 = [0, 0, 0];
    p[view.plane.u] = fu;
    p[view.plane.v] = fv;
    p[view.plane.w] = view.slice + 0.5;
    return p;
  }

  private refresh(m: Measurement): void {
    const vol = this.volume();
    if (!vol) return;
    if (m.kind === 'ruler') {
      m.text = [`${distanceMm(vol, m.points[0], m.points[1]).toFixed(1)} mm`];
    } else if (m.kind === 'angle') {
      m.text = m.points.length < 3 ? ['…'] : [`${angleDeg(vol, m.points[0], m.points[1], m.points[2]).toFixed(1)}°`];
    } else {
      const s = regionStats(vol, m);
      m.text = s.count
        ? [`Mean ${s.mean.toFixed(0)}  SD ${s.sd.toFixed(0)}`, `${s.areaMm2.toFixed(1)} mm²  ${s.min} to ${s.max}`]
        : [`${s.areaMm2.toFixed(1)} mm²`];
    }
  }

  /** Adds a finished measurement from voxel coordinates; used by tests and scripted input. */
  add(kind: MeasureKind, view: Pick<PaneView, 'kind' | 'plane' | 'slice'>, points: Vec3[]): Measurement {
    const { u, v, w } = view.plane;
    const m: Measurement = { id: this.nextId++, kind, plane: view.kind, u, v, w, slice: view.slice, points, text: [] };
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
    if (this.pending && this.shown(view, this.pending)) {
      const m = this.pending;
      this.pending = null;
      m.points[2] = this.point(view, x, y);
      this.refresh(m);
      this.grab = { m, part: 2, last: view.toVoxel(x, y), creating: false };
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
      this.grab = { m: h.m, part: h.part, last: view.toVoxel(x, y), creating: false };
      this.changed();
      return 'drag';
    }

    if (tool) {
      this.cancel();
      const p = this.point(view, x, y);
      const m = this.add(tool, view, [p, [...p]]);
      this.grab = { m, part: tool === 'roi' ? 2 : 1, last: view.toVoxel(x, y), creating: true };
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
    const [fu, fv] = view.toVoxel(x, y);
    if (g.part === 'body') {
      for (const p of m.points) {
        p[m.u] += fu - g.last[0];
        p[m.v] += fv - g.last[1];
      }
    } else if (m.kind === 'roi') {
      // Corner k takes its u from the first point for k = 0 or 3, and its v for k < 2.
      m.points[g.part === 0 || g.part === 3 ? 0 : 1][m.u] = fu;
      m.points[g.part < 2 ? 0 : 1][m.v] = fv;
    } else {
      m.points[g.part][m.u] = fu;
      m.points[g.part][m.v] = fv;
    }
    g.last = [fu, fv];
    this.refresh(m);
    this.changed();
  }

  pointerUp(view: PaneView): void {
    const g = this.grab;
    this.grab = null;
    if (!g?.creating) return;
    const m = g.m;
    const a = this.screen(view, m, m.points[0]);
    const b = this.screen(view, m, m.points[1]);
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < MIN_DRAG_PX) {
      // A click without a drag: nothing worth keeping.
      this.remove(m.id);
      return;
    }
    if (m.kind === 'angle') {
      // The drag drew the first arm into the corner. Start the second arm at 60 degrees so it is
      // visible at once; it then follows the pointer until the next press places it.
      const dx = a[0] - b[0];
      const dy = a[1] - b[1];
      const cos = Math.cos(Math.PI / 3);
      const sin = Math.sin(Math.PI / 3);
      m.points[2] = this.point(view, b[0] + dx * cos - dy * sin, b[1] + dx * sin + dy * cos);
      this.pending = m;
      this.refresh(m);
      this.changed();
    }
  }

  /** Mouse movement with no button down: steers a pending angle and reports the cursor to show. */
  hover(view: PaneView, x: number, y: number, reach: number): string | null {
    if (this.pending && this.shown(view, this.pending)) {
      this.pending.points[2] = this.point(view, x, y);
      this.refresh(this.pending);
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
    const id = this.pending.id;
    this.pending = null;
    this.remove(id);
  }

  remove(id: number): void {
    this.items = this.items.filter((m) => m.id !== id);
    if (this.selected === id) this.selected = null;
    if (this.pending?.id === id) this.pending = null;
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
    if (this.deleteAt && this.get(this.deleteAt.id)?.plane === view.kind) this.deleteAt = null;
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
