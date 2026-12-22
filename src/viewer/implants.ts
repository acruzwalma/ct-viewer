// Virtual implants. Each one is an object in the scan (where its top sits, which way it points,
// its diameter and its length), not a drawing on one picture. Every view then shows exactly
// where its own plane cuts through the implant, and later features can build on the same object.

import type { Vec3 } from '../volume';
import type { PaneView } from './measure';

/** Positions and directions are in millimetres along the scan's own axes (voxel index times spacing). */
export interface Implant {
  id: number;
  /** The middle of the top (the platform). */
  top: Vec3;
  /** Unit vector from the top towards the tip. */
  dir: Vec3;
  diameter: number;
  length: number;
}

export const DIAMETERS = [3.5, 4.0, 4.5, 5.0, 5.5, 6.0];
export const LENGTHS = [6, 8, 10, 11.5, 13, 16];
/** For implants that run at an angle through more bone: pterygoid and zygomatic. */
export const LONG_LENGTHS = [18, 20, 25, 30, 35, 40, 45, 50];
export const IMPLANT_COLOR = '#ff8cc6';
/** Clearance drawn around an implant as a dashed line (mm). */
export const SAFETY_MM = 1.5;

const SAFETY_COLOR = '#ffd43b';
const DEFAULT: [number, number] = [4.0, 10];
/** The tip narrows to this share of the diameter. */
const TIP = 0.72;
const AROUND = 28;
const FONT = '600 12px system-ui, -apple-system, "Segoe UI", sans-serif';

type Part = 'body' | 'tip' | 'menu' | 'delete';

export interface ImplantHost {
  spacing(): Vec3 | null;
  /** The direction from a point of the jaw towards the root tips: down in the lower jaw, up in the upper. */
  apical(top: Vec3): Vec3;
  /** Something changed; `moving` is true while an implant is still being dragged. */
  changed(moving: boolean): void;
  /** A new implant has been put down. */
  placed(): void;
  /** The label of an implant was clicked; it sits at this place on the stage, from `top` down to `bottom`. */
  menu(implant: Implant, x: number, top: number, bottom: number): void;
}

const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** The tip of an implant. */
export function tipOf(im: Implant): Vec3 {
  return add(im.top, im.dir, im.length);
}

/**
 * The implant as three rings of points: at the top, where it starts to narrow, and at the tip.
 * `grow` enlarges it all round, for the clearance line. The shape bulges nowhere, so the rings
 * are enough to find where any plane cuts it or how it looks from any side.
 */
export function ringsOf(im: Implant, grow = 0, around = AROUND): Vec3[][] {
  const r = im.diameter / 2;
  const narrow = Math.min(3.5, im.length * 0.4);
  const ref: Vec3 = Math.abs(im.dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = unit(cross(im.dir, ref));
  const e2 = cross(im.dir, e1);
  const levels: [number, number][] = [[-grow, r + grow], [im.length - narrow, r + grow], [im.length + grow, r * TIP + grow]];
  return levels.map(([t, radius]) => {
    const centre = add(im.top, im.dir, t);
    const ring: Vec3[] = [];
    for (let k = 0; k < around; k++) {
      const a = (k / around) * 2 * Math.PI;
      ring.push(add(add(centre, e1, radius * Math.cos(a)), e2, radius * Math.sin(a)));
    }
    return ring;
  });
}

/** The smallest outline that holds a set of points of the plane, in order round its edge. */
export function hull(points: [number, number][]): [number, number][] {
  if (points.length < 3) return [];
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const p of pts) {
    while (lower.length > 1 && turn(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (const p of pts.reverse()) {
    while (upper.length > 1 && turn(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  const out = lower.slice(0, -1).concat(upper.slice(0, -1));
  return out.length >= 3 ? out : [];
}

/** A view's plane in millimetres: a point of it, its two picture directions and its normal. */
interface Plane {
  o: Vec3;
  eu: Vec3;
  ev: Vec3;
  n: Vec3;
}

export class Implants {
  items: Implant[] = [];
  selected: number | null = null;
  private nextId = 1;
  private grab: { im: Implant; part: 'body' | 'tip'; last: [number, number]; off: number; moved: boolean } | null = null;
  /** The view an implant was last touched in; its label is shown there and arrow keys move it in that plane. */
  focus: string | null = null;
  /** Where the selected implant's label was last drawn, by view. */
  private labels = new Map<string, { x: number; y: number; w: number; h: number }>();

  constructor(private host: ImplantHost) {}

  get(id: number): Implant | undefined {
    return this.items.find((m) => m.id === id);
  }

  /** True while an implant is being dragged. */
  active(): boolean {
    return this.grab !== null;
  }

  // ---- geometry -------------------------------------------------------------------------

  private plane(view: PaneView): Plane | null {
    const sp = this.host.spacing();
    if (!sp) return null;
    const f = view.frame;
    const mm = (v: Vec3): Vec3 => [v[0] * sp[0], v[1] * sp[1], v[2] * sp[2]];
    const eu = mm(f.eu);
    const ev = mm(f.ev);
    return { o: mm(f.o), eu, ev, n: cross(eu, ev) };
  }

  /** A point of a view (pixels) as a place in the scan. */
  private place(view: PaneView, pl: Plane, x: number, y: number): Vec3 {
    const [a, b] = view.toPlane(x, y);
    return add(add(pl.o, pl.eu, a), pl.ev, b);
  }

  /** Where a place in the scan falls on a view, and how far (mm) it lies in front of or behind its plane. */
  private project(view: PaneView, pl: Plane, p: Vec3): { x: number; y: number; off: number } {
    const rel = add(p, pl.o, -1);
    const [x, y] = view.toScreen(dot(rel, pl.eu), dot(rel, pl.ev));
    return { x, y, off: dot(rel, pl.n) };
  }

  /** The outline, in view pixels, of where the view's plane cuts through an implant; empty when it misses. */
  private outline(view: PaneView, pl: Plane, im: Implant, grow: number): [number, number][] {
    const rings = ringsOf(im, grow);
    const side = rings.map((ring) => ring.map((p) => dot(add(p, pl.o, -1), pl.n)));
    const cuts: [number, number][] = [];
    const edge = (a: Vec3, sa: number, b: Vec3, sb: number) => {
      if ((sa > 0 && sb > 0) || (sa < 0 && sb < 0) || sa === sb) return;
      const t = sa / (sa - sb);
      const rel = add(add(a, add(b, a, -1), t), pl.o, -1);
      cuts.push(view.toScreen(dot(rel, pl.eu), dot(rel, pl.ev)));
    };
    for (let k = 0; k < rings.length; k++) {
      const ring = rings[k];
      for (let j = 0; j < ring.length; j++) {
        const next = (j + 1) % ring.length;
        edge(ring[j], side[k][j], ring[next], side[k][next]);
        if (k + 1 < rings.length) edge(ring[j], side[k][j], rings[k + 1][j], side[k + 1][j]);
      }
    }
    return hull(cuts);
  }

  private static within(poly: [number, number][], x: number, y: number, reach: number): boolean {
    if (poly.length < 3) return false;
    let sign = 0;
    let inside = true;
    let nearest = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const turn = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
      if (turn !== 0) {
        if (sign === 0) sign = Math.sign(turn);
        else if (Math.sign(turn) !== sign) inside = false;
      }
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = dx * dx + dy * dy;
      const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len));
      nearest = Math.min(nearest, Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy));
    }
    return inside || nearest <= reach;
  }

  /** The tip's handle in a view, shown where the plane passes through the tip. */
  private tipHandle(view: PaneView, pl: Plane, im: Implant): { x: number; y: number; off: number } | null {
    const at = this.project(view, pl, tipOf(im));
    return Math.abs(at.off) <= (im.diameter / 2) * TIP + 0.3 ? at : null;
  }

  // ---- pointer --------------------------------------------------------------------------

  hit(view: PaneView, x: number, y: number, reach: number): { im: Implant; part: Part } | null {
    const pl = this.plane(view);
    if (!pl) return null;
    const chosen = this.selected === null ? undefined : this.get(this.selected);
    const label = this.labels.get(view.frame.key);
    if (chosen && label && x >= label.x && x <= label.x + label.w && y >= label.y && y <= label.y + label.h) {
      return { im: chosen, part: x >= label.x + label.w - 22 ? 'delete' : 'menu' };
    }
    // The selected one first, then the most recently placed.
    const order = [...this.items].reverse().sort((a, b) => Number(b.id === this.selected) - Number(a.id === this.selected));
    for (const im of order) {
      if (im.id === this.selected) {
        const tip = this.tipHandle(view, pl, im);
        if (tip && Math.hypot(x - tip.x, y - tip.y) <= reach + 5) return { im, part: 'tip' };
      }
      if (Implants.within(this.outline(view, pl, im, 0), x, y, reach)) return { im, part: 'body' };
    }
    return null;
  }

  /**
   * Handles a press in a view. Returns 'drag' when it starts moving or placing an implant, 'done'
   * when it was fully handled (its label), or null when it was not for an implant.
   */
  pointerDown(view: PaneView, x: number, y: number, placing: boolean, reach: number): 'drag' | 'done' | null {
    const pl = this.plane(view);
    if (!pl) return null;
    const h = this.hit(view, x, y, reach);
    if (h?.part === 'delete') {
      this.remove(h.im.id);
      return 'done';
    }
    if (h?.part === 'menu') {
      const label = this.labels.get(view.frame.key)!;
      this.host.menu(h.im, (view.left ?? 0) + label.x, (view.top ?? 0) + label.y, (view.top ?? 0) + label.y + label.h);
      return 'done';
    }
    if (h) {
      this.selected = h.im.id;
      this.focus = view.frame.key;
      const at = h.part === 'tip' ? this.project(view, pl, tipOf(h.im)) : null;
      this.grab = { im: h.im, part: h.part as 'body' | 'tip', last: view.toPlane(x, y), off: at ? at.off : 0, moved: false };
      this.host.changed(false);
      return 'drag';
    }
    if (placing) {
      const top = this.place(view, pl, x, y);
      const im: Implant = { id: this.nextId++, top, dir: unit(this.host.apical(top)), diameter: DEFAULT[0], length: DEFAULT[1] };
      this.items.push(im);
      this.selected = im.id;
      this.focus = view.frame.key;
      // It can be slid into place before the button is let go.
      this.grab = { im, part: 'body', last: view.toPlane(x, y), off: 0, moved: false };
      this.host.changed(true);
      this.host.placed();
      return 'drag';
    }
    if (this.selected !== null) {
      this.selected = null;
      this.host.changed(false);
    }
    return null;
  }

  pointerMove(view: PaneView, x: number, y: number): void {
    const g = this.grab;
    const pl = this.plane(view);
    if (!g || !pl) return;
    const [a, b] = view.toPlane(x, y);
    if (g.part === 'body') {
      // The whole implant slides within this view's plane.
      g.im.top = add(add(g.im.top, pl.eu, a - g.last[0]), pl.ev, b - g.last[1]);
    } else {
      // The tip turns towards the pointer, about the top; the length stays as chosen. A tip lying
      // in front of or behind this plane keeps that depth.
      const towards = add(add(add(add(pl.o, pl.eu, a), pl.ev, b), pl.n, g.off), g.im.top, -1);
      if (Math.hypot(...towards) > 0.5) g.im.dir = unit(towards);
    }
    g.last = [a, b];
    g.moved = true;
    this.host.changed(true);
  }

  pointerUp(): void {
    const g = this.grab;
    this.grab = null;
    if (g) this.host.changed(false);
  }

  /** The cursor to show over an implant, or null when the pointer is not on one. */
  hover(view: PaneView, x: number, y: number, reach: number): string | null {
    const h = this.hit(view, x, y, reach);
    if (!h) return null;
    return h.part === 'body' ? 'move' : h.part === 'tip' ? 'grab' : 'pointer';
  }

  // ---- changes --------------------------------------------------------------------------

  setSize(id: number, diameter: number | null, length: number | null): void {
    const im = this.get(id);
    if (!im) return;
    if (diameter !== null) im.diameter = diameter;
    if (length !== null) im.length = length;
    this.host.changed(false);
  }

  /** Moves the selected implant by millimetres along the scan's axes. */
  nudge(by: Vec3): boolean {
    const im = this.selected === null ? undefined : this.get(this.selected);
    if (!im) return false;
    im.top = add(im.top, by);
    this.host.changed(false);
    return true;
  }

  remove(id: number): void {
    this.items = this.items.filter((m) => m.id !== id);
    if (this.selected === id) this.selected = null;
    this.host.changed(false);
  }

  clear(): void {
    this.items = [];
    this.selected = null;
    this.grab = null;
    this.focus = null;
    this.labels.clear();
  }

  static sizeText(im: Implant): string {
    return `${im.diameter.toFixed(1)} × ${im.length} mm`;
  }

  // ---- drawing --------------------------------------------------------------------------

  /** Draws where this view's plane cuts each implant. The context is already translated and clipped to the view. */
  draw(ctx: CanvasRenderingContext2D, view: PaneView): void {
    this.labels.delete(view.frame.key);
    const pl = this.plane(view);
    if (!pl || this.items.length === 0) return;
    for (const im of this.items) {
      const body = this.outline(view, pl, im, 0);
      const zone = this.outline(view, pl, im, SAFETY_MM);
      const chosen = im.id === this.selected;
      const trace = (poly: [number, number][]) => {
        ctx.beginPath();
        poly.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
        ctx.closePath();
      };
      if (zone.length) {
        trace(zone);
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = SAFETY_COLOR;
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }
      if (!body.length) continue;
      trace(body);
      ctx.fillStyle = 'rgba(255,140,198,0.26)';
      ctx.fill();
      ctx.strokeStyle = IMPLANT_COLOR;
      ctx.lineWidth = chosen ? 2 : 1.5;
      ctx.stroke();
      if (!chosen) continue;

      const tip = this.tipHandle(view, pl, im);
      if (tip) {
        ctx.beginPath();
        ctx.arc(tip.x, tip.y, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#fff';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.8)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      if (view.frame.key !== this.focus) continue;
      // Its size, which opens the size menu, and a cross to remove it: beside its topmost point.
      const high = body.reduce((best, p) => (p[1] < best[1] ? p : best));
      const right = Math.max(...body.map((p) => p[0]));
      const text = Implants.sizeText(im);
      ctx.font = FONT;
      const w = ctx.measureText(text).width + 12 + 16 + 22;
      const h = 22;
      const x = Math.max(4, Math.min(view.width - w - 26, right + 10));
      const y = Math.max(28, Math.min(view.height - h - 24, high[1] - h - 12));
      ctx.fillStyle = 'rgba(10,12,16,0.88)';
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 5);
      ctx.fill();
      ctx.strokeStyle = IMPLANT_COLOR;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x + 6, y + h / 2 + 0.5);
      // A small arrow: the label opens a menu.
      const ax = x + w - 22 - 11;
      ctx.beginPath();
      ctx.moveTo(ax - 4, y + h / 2 - 2);
      ctx.lineTo(ax + 4, y + h / 2 - 2);
      ctx.lineTo(ax, y + h / 2 + 3);
      ctx.closePath();
      ctx.fill();
      const bx = x + w - 11;
      ctx.strokeStyle = '#ff8787';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(bx - 4, y + h / 2 - 4);
      ctx.lineTo(bx + 4, y + h / 2 + 4);
      ctx.moveTo(bx + 4, y + h / 2 - 4);
      ctx.lineTo(bx - 4, y + h / 2 + 4);
      ctx.stroke();
      this.labels.set(view.frame.key, { x, y, w, h });
    }
  }
}
