// How an implant and its abutment look on the 3D model: drawn over the picture as shaded solids
// with threads, so they read as real objects. It is all flat drawing on top of the model, so
// the scan itself is never rendered again for it.

import type { Vec3 } from '../volume';
import { across, COLLAR_MM, abutmentRings, hull, ring, TIP, type AbutmentNow, type Implant } from './implants';

type Flat = [number, number];
type Project = (p: Vec3) => Flat | null;

const AROUND = 18;

/**
 * How a turned metal part takes the light across its width: dark at the edge, a sharp bright
 * streak, the metal's own tone, a fainter second reflection, and dark again.
 */
type Finish = [number, string][];
const TITANIUM: Finish = [[0, '#4b4e54'], [0.16, '#a9aeb6'], [0.27, '#fbfcfd'], [0.4, '#b3b8c0'], [0.6, '#7b8089'], [0.8, '#c3c8cf'], [0.92, '#8b9099'], [1, '#3f4247']];
const POLISHED: Finish = [[0, '#3c6178'], [0.16, '#9cc7dc'], [0.27, '#ffffff'], [0.42, '#b4dcef'], [0.62, '#6f9fb8'], [0.82, '#cfeaf7'], [1, '#2e556b']];

function finish(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, stops: Finish): CanvasGradient {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  for (const [at, color] of stops) g.addColorStop(at, color);
  return g;
}
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function trace(ctx: CanvasRenderingContext2D, poly: Flat[]): void {
  ctx.beginPath();
  poly.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.closePath();
}

const middle = (pts: Flat[]): Flat => pts.reduce((s, p) => [s[0] + p[0] / pts.length, s[1] + p[1] / pts.length] as Flat, [0, 0] as Flat);

/** Projects rings of points, or gives null if any of them is behind the camera. */
function flatten(rings: Vec3[][], project: Project): Flat[][] | null {
  const out: Flat[][] = [];
  for (const r of rings) {
    const row: Flat[] = [];
    for (const p of r) {
      const q = project(p);
      if (!q) return null;
      row.push(q);
    }
    out.push(row);
  }
  return out;
}

/**
 * Fills the outline of a round solid so that it looks round: light where it faces the viewer's
 * left, darker towards both edges. Returns the outline.
 */
function rounded(ctx: CanvasRenderingContext2D, rings: Flat[][], stops: Finish): Flat[] {
  const outline = hull(rings.flat());
  if (!outline.length) return outline;
  const a = middle(rings[0]);
  const b = middle(rings[rings.length - 1]);
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  // Across the solid, always the same way round on screen so the light does not jump sides.
  let nx = l < 0.5 ? 1 : -(b[1] - a[1]) / l;
  let ny = l < 0.5 ? 0 : (b[0] - a[0]) / l;
  if (nx > 0 || (nx === 0 && ny > 0)) {
    nx = -nx;
    ny = -ny;
  }
  let w = 1;
  for (const p of outline) w = Math.max(w, Math.abs((p[0] - a[0]) * nx + (p[1] - a[1]) * ny));
  trace(ctx, outline);
  ctx.fillStyle = finish(ctx, a[0] + nx * w, a[1] + ny * w, a[0] - nx * w, a[1] - ny * w, stops);
  ctx.fill();
  return outline;
}

/** Draws the part of a ring that faces the viewer, as a thread or an edge would show. */
function frontArc(ctx: CanvasRenderingContext2D, points: Vec3[], centre: Vec3, eye: Vec3, project: Project): void {
  const flat = points.map((p) => (dot(sub(p, centre), sub(eye, p)) > 0 ? project(p) : null));
  ctx.beginPath();
  for (let k = 0; k < flat.length; k++) {
    const p = flat[k];
    const q = flat[(k + 1) % flat.length];
    if (!p || !q) continue;
    ctx.moveTo(p[0], p[1]);
    ctx.lineTo(q[0], q[1]);
  }
  ctx.stroke();
}

/** How far through one turn of thread a point is: 0 on the crest, 0.5 in the valley. */
const wave = (x: number) => x - Math.floor(x);

/**
 * Draws one implant, with its abutment and path of draw if it has them, and returns the
 * implant's outline on screen (for placing its label), or null when it cannot be seen.
 *
 * The implant is drawn in the style of current tapered designs: a core that narrows all the
 * way down, a thread that stands prouder of it towards the tip, a short collar with fine
 * grooves under a bevelled top, and cutting flutes at the tip. Its outer size, the crests of
 * the thread, is exactly the outline the slice views show.
 */
export function drawImplant3D(ctx: CanvasRenderingContext2D, project: Project, eye: Vec3, im: Implant, now: AbutmentNow | null, chosen: boolean): Flat[] | null {
  const r = im.diameter / 2;
  const L = im.length;
  const narrow = Math.min(3.5, L * 0.4);
  const at = (t: number): Vec3 => [im.top[0] + im.dir[0] * t, im.top[1] + im.dir[1] * t, im.top[2] + im.dir[2] * t];
  const straight: Vec3 = [-im.dir[0], -im.dir[1], -im.dir[2]];
  const [e1, e2] = across(im.dir);

  // The profile. Crests follow the size shown on the slices; the core tapers from just under
  // the collar to half the radius at the tip, so the thread deepens as it goes down.
  const collar = Math.min(1.8, L * 0.16);
  const crest = (t: number) => (t <= L - narrow ? r : r * (1 - (1 - TIP) * ((t - (L - narrow)) / narrow)));
  const core = (t: number) => r * (0.9 - 0.4 * Math.max(0, (t - collar) / (L - collar)));
  const pitch = Math.max(1.25, L / 16);
  /** The radius at a distance along the implant and an angle round it: thread, valley, collar or bevel. */
  const radius = (t: number, angle: number): number => {
    if (t < 0.45) return r * (0.86 + 0.14 * (t / 0.45));
    if (t < collar) return r;
    if (t > L - 0.5) return core(L) * (0.55 + 0.45 * ((L - t) / 0.5));
    const w = wave((t - collar) / pitch - angle / (2 * Math.PI));
    // A crest a quarter of a turn wide with sloping flanks down into the valley.
    const up = w < 0.14 || w > 0.86 ? 1 : w < 0.36 ? 1 - (w - 0.14) / 0.22 : w > 0.64 ? (w - 0.64) / 0.22 : 0;
    return core(t) + (crest(t) - core(t)) * up;
  };
  const point = (t: number, angle: number, rad = radius(t, angle)): Vec3 => {
    const c = at(t);
    const x = rad * Math.cos(angle);
    const y = rad * Math.sin(angle);
    return [c[0] + e1[0] * x + e2[0] * y, c[1] + e1[1] * x + e2[1] * y, c[2] + e1[2] * x + e2[2] * y];
  };

  if (now) {
    // Behind everything else: the path of draw, a see-through column that fades away.
    const shape = abutmentRings(im, now, AROUND);
    const path = flatten(shape.path, project);
    if (path) {
      const from = middle(path[0]);
      const to = middle(path[1]);
      const fade = ctx.createLinearGradient(from[0], from[1], to[0], to[1]);
      fade.addColorStop(0, 'rgba(140,220,255,0.5)');
      fade.addColorStop(1, 'rgba(140,220,255,0.05)');
      trace(ctx, hull(path.flat()));
      ctx.fillStyle = fade;
      ctx.fill();
    }
  }

  // Its two edges as seen from here: the points furthest to either side of its line, which a
  // spiral thread leaves half a turn out of step with each other.
  const toEye = sub(eye, at(L / 2));
  const side: Vec3 = [im.dir[1] * toEye[2] - im.dir[2] * toEye[1], im.dir[2] * toEye[0] - im.dir[0] * toEye[2], im.dir[0] * toEye[1] - im.dir[1] * toEye[0]];
  const sideLength = Math.hypot(side[0], side[1], side[2]);
  const ends = flatten([ring(im.top, im.dir, 0, radius(0, 0), AROUND), ring(im.top, im.dir, L, radius(L, 0), AROUND)], project);
  if (!ends) return null;
  let silhouette: Flat[] = [];
  if (sideLength > 0.2 * Math.hypot(toEye[0], toEye[1], toEye[2])) {
    const angle = Math.atan2(dot(side, e2), dot(side, e1));
    const left: Flat[] = [];
    const right: Flat[] = [];
    const steps = Math.min(220, Math.ceil((L / pitch) * 10));
    for (let i = 0; i <= steps; i++) {
      const t = (L * i) / steps;
      const a = project(point(t, angle));
      const b = project(point(t, angle + Math.PI));
      if (!a || !b) return null;
      left.push(a);
      right.push(b);
    }
    silhouette = [...left, ...right.reverse()];
  }
  // Seen nearly end on, its outline is just its widest ring.
  const whole = silhouette.length ? silhouette : hull(flatten([ring(im.top, im.dir, collar, r, AROUND)], project)?.flat() ?? []);
  if (whole.length < 3) return null;

  // Shaded across its width so that it looks round, lit from the viewer's left.
  const a = ends[0].length ? middle(ends[0]) : whole[0];
  const b = middle(ends[1]);
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  let nx = l < 0.5 ? 1 : -(b[1] - a[1]) / l;
  let ny = l < 0.5 ? 0 : (b[0] - a[0]) / l;
  if (nx > 0 || (nx === 0 && ny > 0)) {
    nx = -nx;
    ny = -ny;
  }
  let w = 1;
  for (const q of whole) w = Math.max(w, Math.abs((q[0] - a[0]) * nx + (q[1] - a[1]) * ny));
  const shade = finish(ctx, a[0] + nx * w, a[1] + ny * w, a[0] - nx * w, a[1] - ny * w, TITANIUM);
  const fillAll = () => {
    trace(ctx, whole);
    ctx.fill();
    for (const end of ends) {
      trace(ctx, hull(end));
      ctx.fill();
    }
  };
  ctx.fillStyle = shade;
  fillAll();

  // The thread itself: a spiral, drawn where it faces the viewer. Its valley is a dark line and
  // its crest a light one, each as wide as the thread appears, so it reads as ribs at any zoom.
  const scale = l / L;
  const spiral = (phase: number, rad: (t: number) => number, color: string, width: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    let last: Flat | null = null;
    const turns = (L - 0.5 - collar) / pitch;
    const steps = Math.ceil(turns * 16);
    for (let i = 0; i <= steps; i++) {
      const turn = (turns * i) / steps;
      const t = collar + (turn + phase) * pitch;
      if (t > L - 0.5) break;
      const angle = turn * 2 * Math.PI;
      const p = point(t, angle, rad(t));
      const c = at(t);
      const flat = dot(sub(p, c), sub(eye, p)) > 0 ? project(p) : null;
      if (flat && last) {
        ctx.moveTo(last[0], last[1]);
        ctx.lineTo(flat[0], flat[1]);
      }
      last = flat;
    }
    ctx.stroke();
    ctx.lineCap = 'butt';
  };
  const turnPx = pitch * scale;
  spiral(0.5, (t) => core(t) * 1.02, 'rgba(22,24,30,0.6)', Math.max(1, turnPx * 0.36));
  // A thin dark line under each crest, then the crest itself catching the light.
  spiral(0.2, (t) => crest(t) * 0.97, 'rgba(40,43,50,0.45)', Math.max(0.8, turnPx * 0.1));
  spiral(0, crest, 'rgba(255,255,255,0.9)', Math.max(0.8, turnPx * 0.14));

  // Fine grooves round the collar, and cutting flutes up from the tip.
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(30,33,40,0.5)';
  for (const t of [collar * 0.45, collar * 0.72]) frontArc(ctx, ring(im.top, im.dir, t, r, AROUND), at(t), eye, project);
  ctx.strokeStyle = 'rgba(18,20,26,0.8)';
  ctx.lineWidth = Math.max(1.2, r * scale * 0.22);
  for (let k = 0; k < 3; k++) {
    const angle = (k * 2 * Math.PI) / 3;
    ctx.beginPath();
    let last: Flat | null = null;
    for (let i = 0; i <= 6; i++) {
      // Each flute runs up from the tip, leaning with the thread.
      const t = L - 0.3 - (i / 6) * Math.min(4.5, L * 0.3);
      const p = point(t, angle + i * 0.09, crest(t) * 0.97);
      const flat = dot(sub(p, at(t)), sub(eye, p)) > 0 ? project(p) : null;
      if (flat && last) {
        ctx.moveTo(last[0], last[1]);
        ctx.lineTo(flat[0], flat[1]);
      }
      last = flat;
    }
    ctx.stroke();
  }

  trace(ctx, whole);
  // The selected one is edged in the implants' own pink, which is how the other views show it.
  ctx.strokeStyle = chosen ? '#ff8cc6' : 'rgba(20,22,28,0.9)';
  ctx.lineWidth = chosen ? 2 : 1;
  ctx.stroke();
  const outline = hull(whole);
  const body = ends;

  if (now) {
    // The abutment, seated on the top and bending towards its path.
    const shape = abutmentRings(im, now, AROUND);
    const solid = flatten(shape.body, project);
    if (solid) {
      const edge = rounded(ctx, solid, POLISHED);
      ctx.strokeStyle = 'rgba(15,70,100,0.55)';
      ctx.lineWidth = 1;
      const seat: Vec3 = [im.top[0] + straight[0] * COLLAR_MM, im.top[1] + straight[1] * COLLAR_MM, im.top[2] + straight[2] * COLLAR_MM];
      frontArc(ctx, shape.body[1], seat, eye, project);
      trace(ctx, edge);
      ctx.strokeStyle = 'rgba(10,50,75,0.9)';
      ctx.stroke();
      // Its flat top, when that end faces the viewer.
      if (dot(now.dir, sub(eye, shape.neck)) > 0) {
        trace(ctx, hull(solid[2]));
        ctx.fillStyle = '#d9f2ff';
        ctx.fill();
        ctx.stroke();
        const c = middle(solid[2]);
        trace(ctx, solid[2].map((p) => [c[0] + (p[0] - c[0]) * 0.4, c[1] + (p[1] - c[1]) * 0.4] as Flat));
        ctx.fillStyle = 'rgba(15,70,100,0.75)';
        ctx.fill();
      }
    }
  } else if (dot(straight, sub(eye, im.top)) > 0) {
    // No abutment: the implant's own top, with the socket an abutment would seat in.
    trace(ctx, hull(body[0]));
    ctx.fillStyle = '#e4e7eb';
    ctx.fill();
    ctx.strokeStyle = 'rgba(20,22,28,0.9)';
    ctx.lineWidth = 1;
    ctx.stroke();
    const c = middle(body[0]);
    trace(ctx, body[0].map((p) => [c[0] + (p[0] - c[0]) * 0.45, c[1] + (p[1] - c[1]) * 0.45] as Flat));
    ctx.fillStyle = 'rgba(28,30,36,0.85)';
    ctx.fill();
  }
  return outline;
}
