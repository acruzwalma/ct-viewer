// How an implant and its abutment look on the 3D model: drawn over the picture as shaded solids
// with threads, so they read as real objects. It is all flat drawing on top of the model, so
// the scan itself is never rendered again for it.

import type { Vec3 } from '../volume';
import { across, COLLAR_MM, abutmentRings, collarOf, coreAt, crestAt, hull, pitchOf, radiusAt, ring, type AbutmentNow, type Implant } from './implants';

type Flat = [number, number];
type Project = (p: Vec3) => Flat | null;

const AROUND = 18;

/**
 * How a turned metal part takes the light across its width: dark at the edge, a sharp bright
 * streak, the metal's own tone, a fainter second reflection, and dark again.
 */
type Finish = [number, string][];
const PINK_METAL: Finish = [[0, '#6b2550'], [0.16, '#e68fbe'], [0.27, '#fff4f9'], [0.4, '#f6a3cf'], [0.6, '#c2629a'], [0.8, '#f9badb'], [0.92, '#cf70a6'], [1, '#581d42']];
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

/** How see-through the parts of an implant behind bone are drawn. */
const BEHIND = 0.4;

/**
 * Draws one implant, with its abutment and path of draw if it has them, and returns the
 * implant's outline on screen (for placing its label), or null when it cannot be seen.
 *
 * It is drawn as the tapered, threaded shape the slices show, with a metallic finish in the
 * implants' own pink. `hidden` says whether a place in the scan has bone between it and the
 * viewer: the parts of the implant that do are drawn faintly, as if seen through the bone, and
 * the parts out in soft tissue or air are drawn solid.
 */
export function drawImplant3D(ctx: CanvasRenderingContext2D, project: Project, eye: Vec3, im: Implant, now: AbutmentNow | null, chosen: boolean, hidden: (p: Vec3) => boolean): Flat[] | null {
  const r = im.diameter / 2;
  const L = im.length;
  const at = (t: number): Vec3 => [im.top[0] + im.dir[0] * t, im.top[1] + im.dir[1] * t, im.top[2] + im.dir[2] * t];
  const straight: Vec3 = [-im.dir[0], -im.dir[1], -im.dir[2]];
  const [e1, e2] = across(im.dir);
  const collar = collarOf(im);
  const pitch = pitchOf(im);
  const crest = (t: number) => crestAt(im, t);
  const core = (t: number) => coreAt(im, t);
  const point = (t: number, angle: number, rad = radiusAt(im, t, angle)): Vec3 => {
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
  const ends = flatten([ring(im.top, im.dir, 0, crest(0), AROUND), ring(im.top, im.dir, L, crest(L), AROUND)], project);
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
  const shade = finish(ctx, a[0] + nx * w, a[1] + ny * w, a[0] - nx * w, a[1] - ny * w, PINK_METAL);
  const scale = l / L;
  const turnPx = pitch * scale;
  /** One line of the thread's spiral, drawn where it faces the viewer. */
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
      const p = point(t, turn * 2 * Math.PI, rad(t));
      const flat = dot(sub(p, at(t)), sub(eye, p)) > 0 ? project(p) : null;
      if (flat && last) {
        ctx.moveTo(last[0], last[1]);
        ctx.lineTo(flat[0], flat[1]);
      }
      last = flat;
    }
    ctx.stroke();
    ctx.lineCap = 'butt';
  };
  /** The whole implant: its body, the thread as ribs of light and shadow, the collar's grooves and its edge. */
  const paint = () => {
    ctx.fillStyle = shade;
    trace(ctx, whole);
    ctx.fill();
    for (const end of ends) {
      trace(ctx, hull(end));
      ctx.fill();
    }
    // The valley of the thread is a dark line and its crest a light one, each as wide as the
    // thread appears, so it reads as ribs at any zoom.
    spiral(0.5, (t) => core(t) * 1.02, 'rgba(72,14,48,0.62)', Math.max(1, turnPx * 0.36));
    spiral(0.2, (t) => crest(t) * 0.97, 'rgba(96,24,66,0.42)', Math.max(0.8, turnPx * 0.1));
    spiral(0, crest, 'rgba(255,246,251,0.92)', Math.max(0.8, turnPx * 0.14));
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(96,24,66,0.5)';
    for (const t of [collar * 0.45, collar * 0.72]) frontArc(ctx, ring(im.top, im.dir, t, r, AROUND), at(t), eye, project);
    trace(ctx, whole);
    ctx.strokeStyle = chosen ? '#fff' : 'rgba(64,16,44,0.9)';
    ctx.lineWidth = chosen ? 1.5 : 1;
    ctx.stroke();
  };

  // Which stretches of it have bone in front of them, as seen from here. Each short stretch is
  // tested at three places on the side facing the viewer.
  const count = Math.max(6, Math.min(40, Math.round(L / 0.8)));
  const towards = sub(eye, at(L / 2));
  const lead = dot(towards, im.dir);
  const flatTowards: Vec3 = [towards[0] - im.dir[0] * lead, towards[1] - im.dir[1] * lead, towards[2] - im.dir[2] * lead];
  const front = Math.atan2(dot(flatTowards, e2), dot(flatTowards, e1));
  const behind: boolean[] = [];
  for (let i = 0; i < count; i++) {
    const t = (L * (i + 0.5)) / count;
    let n = 0;
    for (const turn of [-0.9, 0, 0.9]) if (hidden(point(t, front + turn, crest(t) + 0.4))) n++;
    behind.push(n >= 2);
  }
  /** Limits drawing to the stretches that are, or are not, behind bone. */
  const only = (want: boolean) => {
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      if (behind[i] !== want) continue;
      const from = i === 0 ? -0.5 : (L * i) / count - 0.04;
      const to = i === count - 1 ? L + 0.5 : (L * (i + 1)) / count + 0.04;
      const rings = flatten([ring(im.top, im.dir, from, crest(Math.max(0, from)) + 0.7, 12), ring(im.top, im.dir, to, crest(Math.min(L, to)) + 0.7, 12)], project);
      if (!rings) continue;
      hull(rings.flat()).forEach((p, k) => (k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
      ctx.closePath();
    }
    ctx.clip();
  };
  for (const want of [true, false]) {
    if (!behind.includes(want)) continue;
    ctx.save();
    if (behind.includes(!want)) only(want);
    ctx.globalAlpha = want ? BEHIND : 1;
    paint();
    ctx.restore();
  }
  const outline = hull(whole);
  const body = ends;
  // The abutment and the implant's top take the same test, as one piece each.
  ctx.save();
  ctx.globalAlpha = hidden(at(-1.6)) ? BEHIND + 0.15 : 1;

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
    ctx.fillStyle = '#ffe3f0';
    ctx.fill();
    ctx.strokeStyle = 'rgba(64,16,44,0.9)';
    ctx.lineWidth = 1;
    ctx.stroke();
    const c = middle(body[0]);
    trace(ctx, body[0].map((p) => [c[0] + (p[0] - c[0]) * 0.45, c[1] + (p[1] - c[1]) * 0.45] as Flat));
    ctx.fillStyle = 'rgba(64,16,44,0.88)';
    ctx.fill();
  }
  ctx.restore();
  return outline;
}
