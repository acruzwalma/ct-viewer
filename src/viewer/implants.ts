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
  abutment?: Abutment;
}

/**
 * An angled abutment on an implant. It bends the line the restoration is seated and screwed
 * along (its path of draw) away from the implant's own line, by one of the standard angles.
 */
export interface Abutment {
  /** Degrees of bend, or null to use whichever standard angle fits best. */
  angle: number | null;
  /** Which way round the implant the bend faces (radians), or null to face what it is aimed at. */
  turn: number | null;
  /** What the path should point at: the middle of the teeth, straight up from the jaw, or parallel to another implant's path (its id). */
  aim: 'teeth' | 'upright' | number;
}

/** An abutment worked out for where its implant now is. */
export interface AbutmentNow {
  angle: number;
  /** Unit vector along the path, away from the implant. */
  dir: Vec3;
  /** How far (degrees) the path is from what it is aimed at. */
  off: number;
  /** For the teeth: how far (mm) the path passes from the middle of the teeth. */
  miss: number | null;
  target: Vec3 | null;
  aim: 'teeth' | 'upright' | number;
}

export const ABUTMENT_ANGLES = [0, 17, 30, 45, 60];
export const ABUTMENT_COLOR = '#8cdcff';
/** Height of the abutment itself, and how far beyond it the path is drawn (mm). */
export const ABUTMENT_MM = 3;
const PATH_MM = 18;
/** The abutment's seat: a short straight collar on the implant's top before the bend (mm). */
export const COLLAR_MM = 0.8;
/** How far along the path its turn handle sits (mm from the implant's top): near enough to stay in view. */
const TURN_AT_MM = 11;

export const DIAMETERS = [3.5, 4.0, 4.5, 5.0, 5.5, 6.0];
export const LENGTHS = [6, 8, 10, 11.5, 13, 16];
/** For implants that run at an angle through more bone: pterygoid and zygomatic. */
export const LONG_LENGTHS = [18, 20, 25, 30, 35, 40, 45, 50];
export const IMPLANT_COLOR = '#ff8cc6';
/** Clearance drawn around an implant as a dashed line (mm). */
export const SAFETY_MM = 1.5;

const SAFETY_COLOR = '#ffd43b';
const DEFAULT: [number, number] = [4.0, 10];
/** Where the taper meets the rounded tip, the implant is this share of its diameter. */
export const TIP = 0.68;
const AROUND = 28;
/** How far the pointer must move (pixels) before a press on an implant counts as dragging it. */
const DRAG_PX = 3;
/** A second click this close to the first (mm) asks for a standard implant, not a direction. */
const SAME_SPOT_MM = 2;
/** Radius of the tilt handle, in pixels. */
const HANDLE = 9;
/** The pointer over the tilt handle: a turning arrow. */
export const TURN_CURSOR =
  `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="-12 -12 24 24"><path d="M-6 3a7 7 0 1 1 3.5 4.6" fill="none" stroke="#000" stroke-width="4.5" stroke-linecap="round"/><path d="M-8.5 9.5 -1.5 8 -6 2.5z" fill="#000" stroke="#000" stroke-width="2.5" stroke-linejoin="round"/><path d="M-6 3a7 7 0 1 1 3.5 4.6" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/><path d="M-8.5 9.5 -1.5 8 -6 2.5z" fill="#fff"/></svg>')}") 12 12, grab`;
const FONT = '600 12px system-ui, -apple-system, "Segoe UI", sans-serif';

type Part = 'body' | 'tip' | 'turn' | 'menu' | 'delete' | 'abutment';

export interface ImplantHost {
  spacing(): Vec3 | null;
  /** The direction from a point of the jaw towards the root tips: down in the lower jaw, up in the upper. */
  apical(top: Vec3): Vec3;
  /** Something changed; `moving` is true while an implant is still being dragged. */
  changed(moving: boolean): void;
  /** A new implant has been put down, tip and all. */
  placed(): void;
  /** The middle of the teeth nearest an implant's top, at crown height, or null when that is not known. */
  teeth(top: Vec3): Vec3 | null;
  /** A drag has ended and moved an implant's top by this much (mm). */
  moved(by: Vec3): void;
  /** Shows a word beside the pointer (stage coordinates) while dragging, or hides it with null. */
  tag(x: number, y: number, text: string | null): void;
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
const degrees = (a: Vec3, b: Vec3) => (Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) * 180) / Math.PI;

/** Two directions square to a line and to each other, to measure a turn about it against. */
export function across(line: Vec3): [Vec3, Vec3] {
  const ref: Vec3 = Math.abs(line[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = unit(cross(line, ref));
  return [e1, cross(line, e1)];
}

/** A ring of points round a line, at a distance along it. */
export function ring(from: Vec3, line: Vec3, t: number, radius: number, around: number): Vec3[] {
  const [e1, e2] = across(line);
  const centre = add(from, line, t);
  const out: Vec3[] = [];
  for (let k = 0; k < around; k++) {
    const a = (k / around) * 2 * Math.PI;
    out.push(add(add(centre, e1, radius * Math.cos(a)), e2, radius * Math.sin(a)));
  }
  return out;
}

/**
 * An abutment as rings of points: the abutment itself, narrowing from the implant's top, and
 * the path of draw going on from it as a straight column.
 */
export function abutmentRings(im: Implant, now: AbutmentNow, around = AROUND): { body: Vec3[][]; path: Vec3[][]; neck: Vec3; end: Vec3 } {
  const r = im.diameter / 2;
  // It sits flat on the implant's top, as wide as the implant, and only then bends away.
  const straight: Vec3 = [-im.dir[0], -im.dir[1], -im.dir[2]];
  const seat = add(im.top, straight, COLLAR_MM);
  const rise = ABUTMENT_MM - COLLAR_MM;
  return {
    body: [ring(im.top, straight, 0, r, around), ring(im.top, straight, COLLAR_MM, r, around), ring(seat, now.dir, rise, r * 0.75, around)],
    path: [ring(seat, now.dir, rise, r * 0.75, around), ring(seat, now.dir, rise + PATH_MM, r * 0.75, around)],
    neck: add(seat, now.dir, rise),
    end: add(seat, now.dir, rise + PATH_MM),
  };
}

/** The tip of an implant. */
export function tipOf(im: Implant): Vec3 {
  return add(im.top, im.dir, im.length);
}

// ---- the implant's shape ------------------------------------------------------------------
// One description, used by every view: a current tapered design. Under a bevelled top is a
// short straight collar; the body then narrows to a rounded tip. A spiral thread stands on a
// core that narrows faster than the crests do, so the thread deepens towards the tip.

const BEVEL_MM = 0.45;
const DOME_MM = 0.5;
/** The very end, as a share of the diameter. */
const END = 0.42;

/** Length of the smooth collar under the top (mm). */
export function collarOf(im: Implant): number {
  return Math.min(1.8, im.length * 0.16);
}

/** Distance from one turn of the thread to the next (mm). */
export function pitchOf(im: Implant): number {
  return Math.max(1.25, im.length / 16);
}

/** Where the straight part ends and the taper begins, and where the taper ends in the rounded tip (mm from the top). */
function taperOf(im: Implant): [number, number] {
  return [Math.max(collarOf(im), im.length * 0.35), im.length - DOME_MM];
}

/** The radius over the crests of the thread at a distance from the top: the implant's outer size there. */
export function crestAt(im: Implant, t: number): number {
  const r = im.diameter / 2;
  const [from, to] = taperOf(im);
  if (t < BEVEL_MM) return r * (0.86 + (0.14 * Math.max(0, t)) / BEVEL_MM);
  if (t <= from) return r;
  if (t <= to) return r * (1 - ((1 - TIP) * (t - from)) / (to - from));
  return r * (TIP - (TIP - END) * Math.min(1, (t - to) / DOME_MM));
}

/** The radius of the core the thread stands on. */
export function coreAt(im: Implant, t: number): number {
  const collar = collarOf(im);
  const core = (im.diameter / 2) * (0.9 - 0.42 * Math.max(0, (t - collar) / (im.length - collar)));
  return Math.min(core, crestAt(im, t) * 0.9);
}

/** The radius at a distance from the top and an angle round the implant: on a crest, down a flank or in the valley. */
export function radiusAt(im: Implant, t: number, angle: number): number {
  const collar = collarOf(im);
  if (t < collar || t > im.length - DOME_MM) return crestAt(im, t);
  const turn = (t - collar) / pitchOf(im) - angle / (2 * Math.PI);
  const w = turn - Math.floor(turn);
  // A crest a quarter of a turn wide, with sloping flanks down into the valley.
  const up = w < 0.14 || w > 0.86 ? 1 : w < 0.36 ? 1 - (w - 0.14) / 0.22 : w > 0.64 ? (w - 0.64) / 0.22 : 0;
  return coreAt(im, t) + (crestAt(im, t) - coreAt(im, t)) * up;
}

/** The distances from the top at which the outer shape changes slope, top to tip. */
export function stationsOf(im: Implant): number[] {
  const [from, to] = taperOf(im);
  return [0, BEVEL_MM, from, to, im.length];
}

/**
 * The implant's outer shape as rings of points, top to tip. `grow` enlarges it all round, for
 * the clearance line. The shape bulges nowhere, so the rings are enough to find where any plane
 * cuts it or how it looks from any side.
 */
export function ringsOf(im: Implant, grow = 0, around = AROUND): Vec3[][] {
  const stations = stationsOf(im);
  return stations.map((t, i) => ring(im.top, im.dir, i === 0 ? -grow : i === stations.length - 1 ? t + grow : t, crestAt(im, t) + grow, around));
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
  private grab: {
    im: Implant;
    part: 'body' | 'tip' | 'turn';
    last: [number, number];
    off: number;
    from: Vec3;
    key: string | null;
    /** Where the press landed (view pixels), and how far it was from the handle it took hold of (plane mm). */
    press: [number, number];
    slip: [number, number];
    /** False until the pointer has moved far enough to mean a drag and not just a click. */
    moving: boolean;
  } | null = null;
  /** Earlier states of the implants, newest last, for undoing the last change. */
  private history: string[] = [];
  /** The view to put the selected implant's label in when the one it was in has gone from the screen. */
  private spare: { key: string; along: boolean } | null = null;
  private labelled = false;
  private worked = new Map<number, { key: string; now: AbutmentNow | null }>();
  /** A new implant whose top has been clicked and whose tip still follows the pointer. */
  private pending: { im: Implant; upright: Vec3 } | null = null;
  /** The view an implant was last touched in; its label is shown there and arrow keys move it in that plane. */
  focus: string | null = null;
  /** Where the selected implant's label was last drawn, by view. */
  private labels = new Map<string, { x: number; y: number; w: number; h: number }>();
  /** The "+ Abutment" chip under the label of a selected implant that has none, by view. */
  private adds = new Map<string, { x: number; y: number; w: number; h: number }>();

  constructor(private host: ImplantHost) {}

  get(id: number): Implant | undefined {
    return this.items.find((m) => m.id === id);
  }

  /** True while an implant is being dragged. */
  active(): boolean {
    return this.grab !== null;
  }

  /** Keeps the implants as they are now, so the change about to be made can be undone. */
  private remember(): void {
    this.history.push(JSON.stringify({ items: this.items, selected: this.selected }));
    if (this.history.length > 60) this.history.shift();
  }

  /** Takes back the last change to the implants. Returns false when there is nothing to take back. */
  undo(): boolean {
    const was = this.history.pop();
    if (was === undefined) return false;
    const state = JSON.parse(was) as { items: Implant[]; selected: number | null };
    this.items = state.items;
    this.selected = state.selected;
    this.grab = null;
    this.pending = null;
    this.worked.clear();
    this.host.tag(0, 0, null);
    this.host.changed(false);
    return true;
  }

  /**
   * Call once every view has been drawn. The selected implant's label lives in one view; if that
   * view is no longer on screen the label moves to another that shows the implant, by preference
   * one that runs along it. Returns true when the views need drawing again for that.
   */
  settle(): boolean {
    const move = this.selected !== null && !this.labelled && this.spare !== null && this.spare.key !== this.focus;
    if (move) this.focus = this.spare!.key;
    this.labelled = false;
    this.spare = null;
    return move;
  }

  /** True between the two clicks that place an implant. */
  placing(): boolean {
    return this.pending !== null;
  }

  /** The view an implant is being dragged in, if it is one of the flat views. */
  draggedIn(): string | null {
    return this.grab?.key ?? null;
  }

  // ---- abutments ------------------------------------------------------------------------

  /** An implant's abutment as it stands now: its angle, where its path points and how well that suits its aim. */
  abutment(im: Implant, depth = 0): AbutmentNow | null {
    const ab = im.abutment;
    if (!ab) return null;
    const other = typeof ab.aim === 'number' && depth < 2 ? this.get(ab.aim) : undefined;
    const leader = other && other !== im ? this.abutment(other, depth + 1) : null;
    // Worked out again only when something it depends on has changed.
    const key = JSON.stringify([im.top, im.dir, ab, leader?.dir]);
    const known = this.worked.get(im.id);
    if (known?.key === key) return known.now;

    const straight: Vec3 = [-im.dir[0], -im.dir[1], -im.dir[2]];
    let aim = ab.aim;
    let want: Vec3 | null = null;
    let target: Vec3 | null = null;
    if (typeof aim === 'number') {
      if (leader) want = leader.dir;
      else aim = 'upright';
    }
    // The path leaves from the top of the abutment's seat, just above the implant.
    const seat = add(im.top, straight, COLLAR_MM);
    if (aim === 'teeth') {
      target = this.host.teeth(im.top);
      const to = target ? add(target, seat, -1) : null;
      if (to && Math.hypot(...to) > 1) want = unit(to);
      else {
        aim = 'upright';
        target = null;
      }
    }
    if (!want) {
      const down = unit(this.host.apical(im.top));
      want = [-down[0], -down[1], -down[2]];
    }
    const [e1, e2] = across(straight);
    const lean = degrees(straight, want);
    const angle = ab.angle ?? ABUTMENT_ANGLES.reduce((best, a) => (Math.abs(a - lean) < Math.abs(best - lean) ? a : best));
    const turn = ab.turn ?? Math.atan2(dot(want, e2), dot(want, e1));
    const bend = (angle * Math.PI) / 180;
    const dir = unit(add(add([straight[0] * Math.cos(bend), straight[1] * Math.cos(bend), straight[2] * Math.cos(bend)], e1, Math.cos(turn) * Math.sin(bend)), e2, Math.sin(turn) * Math.sin(bend)));
    let miss: number | null = null;
    if (target) {
      const to = add(target, seat, -1);
      miss = Math.hypot(...add(to, dir, -dot(to, dir)));
    }
    const now: AbutmentNow = { angle, dir, off: degrees(dir, want), miss, target, aim };
    this.worked.set(im.id, { key, now });
    return now;
  }

  /** An abutment's angle, and how well it suits its aim, as two short phrases for its label. */
  abutmentLines(im: Implant): [string, string] | null {
    const now = this.abutment(im);
    if (!now) return null;
    const fit =
      now.aim === 'teeth' && now.miss !== null
        ? `${now.miss.toFixed(1)} mm from mid-teeth`
        : now.aim === 'upright'
          ? `${now.off.toFixed(0)}° off upright`
          : `${now.off.toFixed(0)}° off No. ${now.aim}`;
    return [`${now.angle}° abutment`, fit];
  }

  abutmentText(im: Implant): string {
    return this.abutmentLines(im)?.join('  ·  ') ?? '';
  }

  /**
   * Gives an implant an abutment, changes it, or takes it away. A chosen angle of null means the
   * best standard fit. Choosing what to aim at also turns the abutment to face it again.
   */
  setAbutment(id: number, change: { angle?: number | null; aim?: Abutment['aim'] } | 'none'): void {
    const im = this.get(id);
    if (!im) return;
    this.remember();
    if (change === 'none') delete im.abutment;
    else {
      const ab = (im.abutment ??= { angle: null, turn: null, aim: 'teeth' });
      if (change.angle !== undefined) ab.angle = change.angle;
      if (change.aim !== undefined) {
        ab.aim = change.aim;
        ab.turn = null;
      }
    }
    this.host.changed(false);
  }

  /** Aims every other implant's abutment along the same line as this one's, each at its best standard angle. */
  parallelTo(id: number): void {
    const lead = this.get(id);
    if (!lead) return;
    this.remember();
    lead.abutment ??= { angle: null, turn: null, aim: 'teeth' };
    if (typeof lead.abutment.aim === 'number') lead.abutment.aim = 'upright';
    for (const im of this.items) if (im !== lead) im.abutment = { angle: null, turn: null, aim: id };
    this.host.changed(false);
  }

  /** The turn handle at the far end of an abutment's path, where a view's plane passes through it. */
  private turnHandle(view: PaneView, pl: Plane, im: Implant): { x: number; y: number; off: number } | null {
    const now = this.abutment(im);
    if (!now) return null;
    const at = this.project(view, pl, add(add(im.top, im.dir, -COLLAR_MM), now.dir, TURN_AT_MM - COLLAR_MM));
    return Math.abs(at.off) <= Math.min(1.05, (im.diameter / 2) * 0.75 + 0.3) ? at : null;
  }

  // ---- placing: the top, then the tip ---------------------------------------------------

  /**
   * A click with the Implant tool at a place in the scan. The first puts the top there and the
   * implant then follows the pointer; the second fixes the tip. Returns true for the first.
   */
  point(at: Vec3, key: string | null): boolean {
    const w = this.pending;
    if (w) {
      this.aim(at);
      this.pending = null;
      this.host.placed();
      this.host.changed(false);
      return false;
    }
    this.remember();
    const upright = unit(this.host.apical(at));
    const im: Implant = { id: this.nextId++, top: at, dir: upright, diameter: DEFAULT[0], length: DEFAULT[1] };
    this.items.push(im);
    this.selected = im.id;
    this.focus = key;
    this.pending = { im, upright };
    this.host.changed(true);
    return true;
  }

  /**
   * Points the implant being placed at a place in the scan. Its length is the nearest real
   * size. On the spot it was started from there is no direction to take, so it stands upright
   * at the usual size: that is what a double-click gives.
   */
  aim(at: Vec3): void {
    const w = this.pending;
    if (!w) return;
    const to = add(at, w.im.top, -1);
    const far = Math.hypot(...to);
    if (far < SAME_SPOT_MM) {
      w.im.dir = w.upright;
      w.im.length = DEFAULT[1];
    } else {
      w.im.dir = unit(to);
      w.im.length = [...LENGTHS, ...LONG_LENGTHS].reduce((best, l) => (Math.abs(l - far) < Math.abs(best - far) ? l : best));
    }
    this.host.changed(true);
  }

  /** Abandons an implant whose tip has not been clicked yet. Returns true if there was one. */
  cancel(): boolean {
    const w = this.pending;
    if (!w) return false;
    this.pending = null;
    // It never finished being placed, so there is nothing of it to undo back to.
    this.history.pop();
    this.items = this.items.filter((m) => m !== w.im);
    if (this.selected === w.im.id) this.selected = null;
    this.host.changed(false);
    return true;
  }

  // ---- dragging from a view that is not flat (the panoramic) ----------------------------

  /** Starts a drag of an implant's body or tip; the caller then says where it should go. */
  begin(id: number, part: 'body' | 'tip'): Implant | null {
    const im = this.get(id);
    if (!im) return null;
    this.selected = id;
    this.grab = { im, part, last: [0, 0], off: 0, from: [...im.top], key: null, press: [0, 0], slip: [0, 0], moving: false };
    this.host.changed(false);
    return im;
  }

  /** Puts the top of the implant being dragged at a place in the scan. */
  slideTo(top: Vec3): void {
    if (!this.grab) return;
    this.started();
    this.grab.im.top = top;
    this.host.changed(true);
  }

  /** Turns the implant being dragged, about its top, to point at a place in the scan. */
  turnTo(at: Vec3): void {
    if (!this.grab) return;
    this.started();
    const to = add(at, this.grab.im.top, -1);
    if (Math.hypot(...to) > 0.5) this.grab.im.dir = unit(to);
    this.host.changed(true);
  }

  /** The first real movement of a drag: from here on it is a change that can be undone. */
  private started(): void {
    if (!this.grab || this.grab.moving) return;
    this.grab.moving = true;
    this.remember();
  }

  /** How far an implant leans from upright, in degrees. */
  tilt(im: Implant): number {
    const up = unit(this.host.apical(im.top));
    return (Math.acos(Math.max(-1, Math.min(1, dot(im.dir, up)))) * 180) / Math.PI;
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
    return this.cut(view, pl, ringsOf(im, grow));
  }

  /**
   * Where a view's plane cuts through the implant with its thread, for a plane that runs more
   * along the implant than across it: the two edges of the cut, each a row of crests and valleys.
   * Empty when the plane runs across the implant, where the cut is simply round.
   */
  private threaded(view: PaneView, pl: Plane, im: Implant): [number, number][] {
    if (Math.abs(dot(im.dir, pl.n)) > 0.5) return [];
    const [e1, e2] = across(im.dir);
    const a = dot(pl.n, e1);
    const b = dot(pl.n, e2);
    const span = Math.hypot(a, b);
    const facing = Math.atan2(b, a);
    const steps = Math.min(260, Math.ceil((im.length / pitchOf(im)) * 12));
    const sides: [number, number][][] = [[], []];
    for (let i = 0; i <= steps; i++) {
      const t = (im.length * i) / steps;
      const centre = add(im.top, im.dir, t);
      const off = dot(add(centre, pl.o, -1), pl.n);
      const pair: ([number, number] | null)[] = [1, -1].map((sign) => {
        // A point of the ring at this height lies on the plane where cos(angle - facing) = -off / (radius * span).
        // The radius depends on the angle through the thread, so it is settled in a few rounds.
        let radius = crestAt(im, t);
        let angle = 0;
        for (let k = 0; k < 3; k++) {
          const c = -off / (radius * span);
          if (Math.abs(c) > 1) return null;
          angle = facing + sign * Math.acos(c);
          radius = radiusAt(im, t, angle);
        }
        const rel = add(add(add(centre, e1, radius * Math.cos(angle)), e2, radius * Math.sin(angle)), pl.o, -1);
        return view.toScreen(dot(rel, pl.eu), dot(rel, pl.ev));
      });
      if (pair[0] && pair[1]) {
        sides[0].push(pair[0]);
        sides[1].push(pair[1]);
      }
    }
    return sides[0].length < 2 ? [] : [...sides[0], ...sides[1].reverse()];
  }

  /** Where a view's plane cuts through a shape given as rings of points, joined ring to ring. */
  private cut(view: PaneView, pl: Plane, rings: Vec3[][]): [number, number][] {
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
    // Only where the plane passes close to the middle of the tip, so side-by-side slices do not all show it.
    return Math.abs(at.off) <= Math.min(1.05, (im.diameter / 2) * TIP + 0.3) ? at : null;
  }

  /** Draws the tilt handle: a ring with a turning arrow, so it reads as "this end swings". */
  static drawHandle(ctx: CanvasRenderingContext2D, x: number, y: number, color = '#b02a6b'): void {
    ctx.beginPath();
    ctx.arc(x, y, HANDLE, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, 4.6, Math.PI * 0.9, Math.PI * 0.45, false);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 5.6, y + 6.4);
    ctx.lineTo(x - 0.6, y + 5.4);
    ctx.lineTo(x - 4, y + 1.2);
    ctx.closePath();
    ctx.fill();
    ctx.lineCap = 'butt';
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
    const more = this.adds.get(view.frame.key);
    if (chosen && more && x >= more.x && x <= more.x + more.w && y >= more.y && y <= more.y + more.h) return { im: chosen, part: 'abutment' };
    // The selected one first, then the most recently placed.
    const order = [...this.items].reverse().sort((a, b) => Number(b.id === this.selected) - Number(a.id === this.selected));
    for (const im of order) {
      if (im.id === this.selected) {
        const tip = this.tipHandle(view, pl, im);
        if (tip && Math.hypot(x - tip.x, y - tip.y) <= reach + HANDLE) return { im, part: 'tip' };
        const turn = this.turnHandle(view, pl, im);
        if (turn && Math.hypot(x - turn.x, y - turn.y) <= reach + HANDLE) return { im, part: 'turn' };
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
    if (this.pending) {
      // The second click: the tip.
      this.point(this.place(view, pl, x, y), view.frame.key);
      return 'done';
    }
    const h = this.hit(view, x, y, reach);
    if (h?.part === 'delete') {
      this.remove(h.im.id);
      return 'done';
    }
    if (h?.part === 'abutment') {
      // One click gives it the standard abutment that fits best, and opens the menu to change it.
      this.setAbutment(h.im.id, { angle: null });
      const label = this.labels.get(view.frame.key);
      if (label) this.host.menu(h.im, (view.left ?? 0) + label.x, (view.top ?? 0) + label.y, (view.top ?? 0) + label.y + label.h);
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
      const at = h.part === 'tip' ? this.project(view, pl, tipOf(h.im)) : h.part === 'turn' ? this.turnHandle(view, pl, h.im) : null;
      const here = view.toPlane(x, y);
      // A handle is held wherever on it the press landed: it must not jump to sit under the pointer.
      const held = at ? view.toPlane(at.x, at.y) : here;
      this.grab = {
        im: h.im, part: h.part as 'body' | 'tip' | 'turn', last: here, off: at ? at.off : 0, from: [...h.im.top], key: view.frame.key,
        press: [x, y], slip: [here[0] - held[0], here[1] - held[1]], moving: false,
      };
      this.host.changed(false);
      return 'drag';
    }
    if (placing) {
      // The first click: the top. The implant now follows the pointer until the tip is clicked.
      this.point(this.place(view, pl, x, y), view.frame.key);
      return 'done';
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
    if (!g.moving) {
      // A click to select it, even with an unsteady hand, leaves it exactly where it was.
      const far = Math.hypot(x - g.press[0], y - g.press[1]);
      if (far < DRAG_PX) return;
      this.started();
      // From here it follows the pointer, less the few pixels of that allowance, so it neither
      // jumps to catch up nor falls further behind when the mouse sets off quickly.
      const from = view.toPlane(g.press[0], g.press[1]);
      const used: [number, number] = [((a - from[0]) * DRAG_PX) / far, ((b - from[1]) * DRAG_PX) / far];
      g.last = [from[0] + used[0], from[1] + used[1]];
      g.slip = [g.slip[0] + used[0], g.slip[1] + used[1]];
    }
    if (g.part === 'body') {
      // The whole implant slides within this view's plane.
      g.im.top = add(add(g.im.top, pl.eu, a - g.last[0]), pl.ev, b - g.last[1]);
    } else if (g.part === 'turn' && g.im.abutment) {
      // The abutment turns about the implant to face the pointer; its angle stays as chosen.
      const towards = add(add(add(add(pl.o, pl.eu, a - g.slip[0]), pl.ev, b - g.slip[1]), pl.n, g.off), g.im.top, -1);
      const [e1, e2] = across([-g.im.dir[0], -g.im.dir[1], -g.im.dir[2]]);
      if (Math.hypot(dot(towards, e1), dot(towards, e2)) > 0.3) g.im.abutment.turn = Math.atan2(dot(towards, e2), dot(towards, e1));
    } else {
      // The tip turns towards the pointer, about the top; the length stays as chosen. A tip lying
      // in front of or behind this plane keeps that depth.
      const towards = add(add(add(add(pl.o, pl.eu, a - g.slip[0]), pl.ev, b - g.slip[1]), pl.n, g.off), g.im.top, -1);
      if (Math.hypot(...towards) > 0.5) g.im.dir = unit(towards);
    }
    g.last = [a, b];
    this.host.tag((view.left ?? 0) + x, (view.top ?? 0) + y, g.part === 'body' ? 'Move' : g.part === 'turn' ? 'Turn the abutment' : `Tilt ${this.tilt(g.im).toFixed(0)}°`);
    this.host.changed(true);
  }

  pointerUp(): void {
    const g = this.grab;
    this.grab = null;
    if (!g) return;
    this.host.tag(0, 0, null);
    this.host.changed(false);
    const by = add(g.im.top, g.from, -1);
    if (Math.hypot(...by) > 0) this.host.moved(by);
  }

  /** The cursor to show over an implant, or null when the pointer is not on one. */
  hover(view: PaneView, x: number, y: number, reach: number): string | null {
    const pl = this.plane(view);
    if (this.pending && pl) {
      // Between the two clicks the implant points at wherever the pointer is.
      this.aim(this.place(view, pl, x, y));
      return 'crosshair';
    }
    const h = this.hit(view, x, y, reach);
    if (!h) return null;
    return h.part === 'body' ? 'move' : h.part === 'tip' || h.part === 'turn' ? TURN_CURSOR : 'pointer';
  }

  // ---- changes --------------------------------------------------------------------------

  setSize(id: number, diameter: number | null, length: number | null): void {
    const im = this.get(id);
    if (!im) return;
    this.remember();
    if (diameter !== null) im.diameter = diameter;
    if (length !== null) im.length = length;
    this.host.changed(false);
  }

  /** Moves the selected implant by millimetres along the scan's axes. */
  nudge(by: Vec3): boolean {
    const im = this.selected === null ? undefined : this.get(this.selected);
    if (!im) return false;
    this.remember();
    im.top = add(im.top, by);
    this.host.changed(false);
    return true;
  }

  remove(id: number): void {
    this.remember();
    this.items = this.items.filter((m) => m.id !== id);
    if (this.selected === id) this.selected = null;
    this.host.changed(false);
  }

  clear(): void {
    this.items = [];
    this.selected = null;
    this.grab = null;
    this.pending = null;
    this.focus = null;
    this.history = [];
    this.labels.clear();
    this.adds.clear();
    this.worked.clear();
  }

  static sizeText(im: Implant): string {
    return `${im.diameter.toFixed(1)} × ${im.length} mm`;
  }

  /** Draws an implant's abutment and the see-through path of draw beyond it, where this view's plane cuts them. */
  private drawAbutment(ctx: CanvasRenderingContext2D, view: PaneView, pl: Plane, im: Implant, chosen: boolean): void {
    const now = this.abutment(im);
    if (!now) return;
    const shape = abutmentRings(im, now);
    const trace = (poly: [number, number][]) => {
      ctx.beginPath();
      poly.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
      ctx.closePath();
    };
    // The path: a soft shadow that fades with distance, so the bone and teeth show through it.
    const path = this.cut(view, pl, shape.path);
    if (path.length) {
      const from = this.project(view, pl, shape.neck);
      const to = this.project(view, pl, shape.end);
      const fade = (near: number, far: number) => {
        const g = ctx.createLinearGradient(from.x, from.y, to.x, to.y);
        g.addColorStop(0, `rgba(140,220,255,${near})`);
        g.addColorStop(1, `rgba(140,220,255,${far})`);
        return g;
      };
      trace(path);
      ctx.fillStyle = fade(0.34, 0.05);
      ctx.fill();
      ctx.strokeStyle = fade(0.55, 0.08);
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    const body = this.cut(view, pl, shape.body);
    if (body.length) {
      trace(body);
      ctx.fillStyle = 'rgba(140,220,255,0.42)';
      ctx.fill();
      ctx.strokeStyle = ABUTMENT_COLOR;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    // What it is aimed at: a small mark at the middle of the teeth, where this view passes through it.
    if (now.target) {
      const t = this.project(view, pl, now.target);
      if (Math.abs(t.off) <= 1) {
        ctx.strokeStyle = 'rgba(0,0,0,0.7)';
        ctx.lineWidth = 3;
        for (const pass of [0, 1]) {
          ctx.beginPath();
          ctx.moveTo(t.x - 6, t.y);
          ctx.lineTo(t.x + 6, t.y);
          ctx.moveTo(t.x, t.y - 6);
          ctx.lineTo(t.x, t.y + 6);
          ctx.stroke();
          if (pass === 0) {
            ctx.strokeStyle = ABUTMENT_COLOR;
            ctx.lineWidth = 1.5;
          }
        }
      }
    }
    if (chosen && this.pending?.im !== im) {
      const turn = this.turnHandle(view, pl, im);
      if (turn) Implants.drawHandle(ctx, turn.x, turn.y, '#1971c2');
    }
  }

  // ---- drawing --------------------------------------------------------------------------

  /** Draws where this view's plane cuts each implant. The context is already translated and clipped to the view. */
  draw(ctx: CanvasRenderingContext2D, view: PaneView): void {
    this.labels.delete(view.frame.key);
    this.adds.delete(view.frame.key);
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
      if (body.length) {
        // Drawn with its thread where the slice runs along it; the plain outline is kept for picking it up.
        const cut = this.threaded(view, pl, im);
        trace(cut.length ? cut : body);
        ctx.lineJoin = 'round';
        ctx.fillStyle = 'rgba(255,140,198,0.26)';
        ctx.fill();
        ctx.strokeStyle = IMPLANT_COLOR;
        ctx.lineWidth = chosen ? 2 : 1.5;
        ctx.stroke();
      }
      // The abutment goes on after the implant, so it sits on the implant's top edge with no seam.
      this.drawAbutment(ctx, view, pl, im, chosen);
      if (!body.length || !chosen) continue;

      const placing = this.pending?.im === im;
      const tip = placing ? null : this.tipHandle(view, pl, im);
      if (tip) Implants.drawHandle(ctx, tip.x, tip.y);
      if (view.frame.key !== this.focus) {
        // Not where its label lives, but a place the label could move to if that view has gone.
        const along = Math.abs(dot(im.dir, pl.n)) < 0.5;
        if (!this.spare || (along && !this.spare.along)) this.spare = { key: view.frame.key, along };
        continue;
      }
      this.labelled = true;
      // Its size, which opens the size menu, and a cross to remove it: beside its topmost point.
      const high = body.reduce((best, p) => (p[1] < best[1] ? p : best));
      const low = body.reduce((best, p) => (p[1] > best[1] ? p : best));
      const right = Math.max(...body.map((p) => p[0]));
      const text = Implants.sizeText(im);
      const fit = this.abutmentLines(im);
      ctx.font = FONT;
      // While it is still being placed the label only says the size.
      const w = ctx.measureText(text).width + 12 + (placing ? 0 : 16 + 22);
      const h = 22;
      // The label and the abutment's lines under it stay clear of the abutment and its path: on
      // the other side of the implant from where the path leads.
      const block = h + (fit ? 39 : placing ? 0 : 25);
      const now = this.abutment(im);
      const upward = !!now && this.project(view, pl, add(im.top, now.dir, 5)).y < this.project(view, pl, im.top).y;
      const x = Math.max(4, Math.min(view.width - w - 26, right + 10));
      const y = Math.max(28, Math.min(view.height - block - 24, upward ? low[1] + 14 : high[1] - block - 12));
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
      if (placing) continue;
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
      // With no abutment yet, a chip under the label that adds one.
      if (!fit) {
        const word = '+ Abutment';
        const cw = ctx.measureText(word).width + 14;
        const cx = Math.max(4, Math.min(view.width - cw - 4, x));
        const cy = y + h + 3;
        ctx.fillStyle = 'rgba(10,12,16,0.88)';
        ctx.beginPath();
        ctx.roundRect(cx, cy, cw, 20, 5);
        ctx.fill();
        ctx.strokeStyle = ABUTMENT_COLOR;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = ABUTMENT_COLOR;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(word, cx + 7, cy + 10.5);
        this.adds.set(view.frame.key, { x: cx, y: cy, w: cw, h: 20 });
      }
      // Under it, how well the abutment suits what it is aimed at.
      if (fit) {
        // Two short lines, so the box fits a narrow cross-section.
        ctx.font = FONT;
        const fw = Math.max(...fit.map((t) => ctx.measureText(t).width)) + 12;
        const fx = Math.max(4, Math.min(view.width - fw - 4, x));
        ctx.fillStyle = ABUTMENT_COLOR;
        ctx.beginPath();
        ctx.roundRect(fx, y + h + 3, fw, 36, 5);
        ctx.fill();
        ctx.fillStyle = '#06202e';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        fit.forEach((t, i) => ctx.fillText(t, fx + 6, y + h + 13 + i * 16));
      }
    }
  }
}
