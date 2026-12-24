// The bone there is for an implant: from the crest of the ridge to the top of the nerve canal
// (lower jaw) or to the floor of the sinus (upper jaw), measured along the implant's own middle
// line, which is the way the drill goes.
//
// - The crest is where that line goes from soft tissue into bone, at or a little above the
//   implant's top: an implant is set with its top on the crest or 1 to 2 mm under it, so the
//   way into bone nearest to 1 mm above the top is taken, looked for from 5 mm above the top to
//   3 mm under it. What counts as bone is judged on the line itself: half way between this
//   scan's soft tissue and the brightest bone on the line near the top (never above four fifths
//   of the way to the scan's own bone level), for half a millimetre in a row. One level for the
//   whole scan was tried first and is wrong for whole scans from some machines. With no such
//   place: if the top stands in soft tissue, the first bone within 14 mm along the line; if it
//   stands in bone or a tooth, the top itself, and the list says so.
//   The crest is marked "check" when it is not where an implant's top says it should be (more
//   than 3.5 mm above the top, or more than 1 mm under it), or was not found near the top.
//   Scored against the mandibles clinicians outlined on held-back ToothFairy2 scans (607
//   toothless ridge sites over the canal in 89 scans, the implant's top on the crest or 1 to
//   2 mm under): a crest is given at 92 in 100 sites; of those, 94 in 100 are within 1 mm and 2
//   in 100 more than 3 mm off (the one-level finder: 86, then 89 and 6). See tools/bone-check.
// - The canal's top is taken at the place on the line that comes nearest the canal's middle,
//   less the canal's half width; only a canal the user has confirmed counts, and only one the
//   line passes within 8 mm of.
// - The sinus floor is where the line reaches the sinus the viewer found, set back to the last
//   bone before it.
//
// Either end can be moved along the line by the user, whose places then stand until the implant
// itself is moved or turned.
import type { Vec3, Volume } from '../volume';
import type { PaneView } from './measure';
import { CANAL_MM } from './nerve';

/** The user's own ends for an implant's bone height, as distances (mm) from its top along its line, and the stand of the implant they were set for. */
export interface BoneEdit {
  crest?: number;
  limit?: number;
  at: string;
}

export interface BoneHeight {
  to: 'nerve' | 'sinus';
  /** Distances (mm) from the implant's top along its line (towards the tip is positive). */
  crest: number;
  limit: number;
  mm: number;
  /** No crest was found near the implant's top, and the top itself stands in for it. */
  fromTop: boolean;
  /** The crest is not where the implant's top says it should be, or was not found near it: worth a look. */
  check: boolean;
  edited: boolean;
}

/** What is needed of an implant here. */
export interface BoneSite {
  top: Vec3;
  dir: Vec3;
  bone?: BoneEdit;
}

export const BONE_COLOR = '#ffffff';
const STEP = 0.1;
/** The crest is looked for from this far above the implant's top to this far under it (mm), nearest to where it is expected; this much bone in a row makes a way into bone. */
const CREST_ABOVE = 5;
const CREST_UNDER = 3;
const CREST_EXPECTED = -1;
const CREST_RUN = 0.5;
/** Where a crest may lie, from the implant's top, without being marked for a look (mm). */
const CREST_PLAUSIBLE: [number, number] = [-3.5, 1];
/** With the top in soft tissue and no bone near it, how far along the line the first bone may be and still be taken for the crest (mm). */
const CREST_AHEAD = 14;
/** The line is read from this far above the implant's top (mm). */
const LINE_FROM = -14;

/** The scan's levels, as scan values: what parts air from tissue, the middle of its soft tissue, and what parts soft tissue from bone. */
export interface BoneLevels {
  skin: number;
  soft: number;
  bone: number;
}
/** How far past the crest the canal or the sinus is looked for (mm), and how near the line must pass a canal's middle. */
const AHEAD = 45;
const BESIDE = 8;

/** The stand of an implant, as a key: a user's ends hold only while it is the same. */
export function standOf(site: BoneSite): string {
  return [...site.top, ...site.dir].map((v) => v.toFixed(3)).join(',');
}

/** The scan's value at a place (mm), between its voxels; far below anything real outside it. */
function valueAt(vol: Volume, x: number, y: number, z: number): number {
  const [ni, nj, nk] = vol.dims;
  const fx = x / vol.spacing[0];
  const fy = y / vol.spacing[1];
  const fz = z / vol.spacing[2];
  if (fx < 0 || fy < 0 || fz < 0 || fx > ni - 1 || fy > nj - 1 || fz > nk - 1) return -32768;
  const i = Math.min(ni - 2, Math.floor(fx));
  const j = Math.min(nj - 2, Math.floor(fy));
  const k = Math.min(nk - 2, Math.floor(fz));
  const a = fx - i;
  const b = fy - j;
  const c = fz - k;
  const d = vol.data;
  const o = i + ni * (j + nj * k);
  const row = ni;
  const slab = ni * nj;
  return (
    ((d[o] * (1 - a) + d[o + 1] * a) * (1 - b) + (d[o + row] * (1 - a) + d[o + row + 1] * a) * b) * (1 - c) +
    ((d[o + slab] * (1 - a) + d[o + slab + 1] * a) * (1 - b) + (d[o + slab + row] * (1 - a) + d[o + slab + row + 1] * a) * b) * c
  );
}

/**
 * Measures the bone for an implant. `levels` are the scan's own levels; `canals` are the confirmed canals' middle lines, each a flat list of places in mm;
 * `inSinus` says whether a place (mm) is in a sinus. Null when the line meets neither a canal nor
 * a sinus, or no bone at all.
 */
export function measureBone(vol: Volume, levels: BoneLevels, site: BoneSite, canals: Float32Array[], inSinus: (p: Vec3) => boolean): BoneHeight | null {
  const { top, dir } = site;
  // Two directions square to the line: the scan is read at its middle and at four places half a millimetre round it.
  const other: Vec3 = Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  let e1: Vec3 = [dir[1] * other[2] - dir[2] * other[1], dir[2] * other[0] - dir[0] * other[2], dir[0] * other[1] - dir[1] * other[0]];
  const l1 = Math.hypot(e1[0], e1[1], e1[2]) || 1;
  e1 = [e1[0] / l1, e1[1] / l1, e1[2] / l1];
  const e2: Vec3 = [dir[1] * e1[2] - dir[2] * e1[1], dir[2] * e1[0] - dir[0] * e1[2], dir[0] * e1[1] - dir[1] * e1[0]];
  const at = (t: number): Vec3 => [top[0] + dir[0] * t, top[1] + dir[1] * t, top[2] + dir[2] * t];
  const value = (t: number): number => {
    const [x, y, z] = at(t);
    const r = 0.5;
    return (
      (valueAt(vol, x, y, z) * 2 +
        valueAt(vol, x + e1[0] * r, y + e1[1] * r, z + e1[2] * r) + valueAt(vol, x - e1[0] * r, y - e1[1] * r, z - e1[2] * r) +
        valueAt(vol, x + e2[0] * r, y + e2[1] * r, z + e2[2] * r) + valueAt(vol, x - e2[0] * r, y - e2[1] * r, z - e2[2] * r)) / 6
    );
  };

  const mine = site.bone && site.bone.at === standOf(site) ? site.bone : undefined;

  const found = mine?.crest !== undefined ? null : findCrest(value, levels);
  if (mine?.crest === undefined && !found) return null;
  const crest = mine?.crest ?? found!.t;
  const fromTop = found?.fromTop ?? false;
  const boneLevel = found?.level ?? levels.skin + 0.8 * (levels.bone - levels.skin);

  // The canal: where the line, from the crest on, comes nearest a confirmed canal's middle.
  let nerve: number | null = null;
  let least = BESIDE;
  const p0 = at(crest);
  for (const line of canals) {
    for (let s = 3; s < line.length; s += 3) {
      const px = line[s - 3], py = line[s - 2], pz = line[s - 1];
      const ux = dir[0] * AHEAD, uy = dir[1] * AHEAD, uz = dir[2] * AHEAD;
      const vx = line[s] - px, vy = line[s + 1] - py, vz = line[s + 2] - pz;
      // (A break in the canal's line is a long jump: not a piece of canal.)
      if (vx * vx + vy * vy + vz * vz > 9) continue;
      const wx = p0[0] - px, wy = p0[1] - py, wz = p0[2] - pz;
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
      const far = Math.hypot(p0[0] + ux * t - (px + vx * r), p0[1] + uy * t - (py + vy * r), p0[2] + uz * t - (pz + vz * r));
      if (far < least) {
        least = far;
        nerve = crest + t * AHEAD - CANAL_MM;
      }
    }
  }

  // The sinus: where the line first reaches it, set back to the last bone before.
  let sinus: number | null = null;
  if (nerve === null) {
    for (let t = crest; t <= crest + AHEAD; t += STEP) {
      if (!inSinus(at(t))) continue;
      let back = t;
      while (back > crest && t - back < 1.2 && value(back - STEP) < boneLevel) back -= STEP;
      sinus = back;
      break;
    }
  }

  const to = nerve !== null ? 'nerve' : sinus !== null ? 'sinus' : null;
  if (!to) return null;
  let limit = (nerve ?? sinus)!;
  if (mine?.limit !== undefined) limit = mine.limit;
  if (limit < crest) limit = crest;
  return { to, crest, limit, mm: limit - crest, fromTop, check: found?.check ?? false, edited: mine?.crest !== undefined || mine?.limit !== undefined };
}

/**
 * Finds the crest on an implant's line. `value` reads the scan at a distance (mm) from the
 * implant's top along the line. Returns that distance, whether the top itself stands in, whether
 * it is worth a look, and the level bone was judged by; null when there is no bone to find.
 */
export function findCrest(value: (t: number) => number, levels: BoneLevels): { t: number; fromTop: boolean; check: boolean; level: number } | null {
  const n = Math.round((AHEAD - LINE_FROM) / STEP) + 1;
  const v = new Float32Array(n);
  for (let q = 0; q < n; q++) v[q] = value(LINE_FROM + q * STEP);
  const at = (t: number) => Math.round((t - LINE_FROM) / STEP);
  // The ways into bone at a level: from below it to at or above it for CREST_RUN in a row.
  const ways = (level: number): number[] => {
    const out: number[] = [];
    let open = false;
    let run = 0;
    let start = 0;
    for (let q = 0; q < n; q++) {
      if (v[q] < level) {
        open = true;
        run = 0;
        continue;
      }
      if (!open) continue;
      if (run === 0) start = q;
      run++;
      if (run * STEP >= CREST_RUN - 1e-9) {
        out.push(LINE_FROM + start * STEP);
        open = false;
        run = 0;
      }
    }
    return out;
  };
  // The brightest bone on the line near the top (evened over 0.3 mm), against the scan's soft tissue.
  let peak = -Infinity;
  for (let q = at(-4); q < at(5); q++) peak = Math.max(peak, (v[q - 1] + v[q] + v[q + 1]) / 3);
  const contrast = peak - levels.soft;
  const whole = levels.skin + 0.8 * (levels.bone - levels.skin);
  let level = whole;
  if (contrast >= 0.5 * (levels.soft - levels.skin)) {
    level = Math.min(whole, levels.soft + 0.5 * contrast);
    let best: number | null = null;
    for (const t of ways(level)) {
      if (t < -CREST_ABOVE || t > CREST_UNDER) continue;
      if (best === null || Math.abs(t - CREST_EXPECTED) < Math.abs(best - CREST_EXPECTED)) best = t;
    }
    if (best !== null) return { t: best, fromTop: false, check: best < CREST_PLAUSIBLE[0] || best > CREST_PLAUSIBLE[1], level };
  }
  if (v[at(0)] < level) {
    // The top stands in soft tissue or air with no bone near it: the first bone further along,
    // within CREST_AHEAD (further than that it is the far side of the jaw, not a crest).
    const later = ways(level).find((t) => t > 0 && t <= CREST_AHEAD);
    return later === undefined ? null : { t: later, fromTop: false, check: true, level };
  }
  // The top is in bone or a tooth with no way into it near by: the top stands in for the crest.
  return { t: 0, fromTop: true, check: true, level };
}

/**
 * What is said of it: "Bone 15.9 mm to nerve". Where the implant's top stands in for the crest
 * that is said too, as is a line the user has changed. `marked` adds "(check)" for a crest worth
 * a look, where nothing else on the page says so (a print-out, copied text).
 */
export function boneText(h: BoneHeight, marked = true): string {
  return `Bone ${h.mm.toFixed(1)} mm to ${h.to === 'nerve' ? 'nerve' : 'sinus'}${h.fromTop ? ', from implant top' : ''}${h.edited ? ' (edited)' : marked && h.check ? ' (check)' : ''}`;
}

// ---- on a view ------------------------------------------------------------------------------

interface Shown {
  /** The two ends on the screen, the direction across the line there, and half the width of the marks across it. */
  crest: [number, number];
  limit: [number, number];
  across: [number, number];
  half: number;
}

/** Where an implant's bone line falls in a view, or null when the view's plane does not hold it. */
function place(vol: Volume, view: PaneView, site: BoneSite, h: BoneHeight, radius: number): Shown | null {
  const sp = vol.spacing;
  const f = view.frame;
  const um: Vec3 = [f.eu[0] * sp[0], f.eu[1] * sp[1], f.eu[2] * sp[2]];
  const vm: Vec3 = [f.ev[0] * sp[0], f.ev[1] * sp[1], f.ev[2] * sp[2]];
  const n: Vec3 = [um[1] * vm[2] - um[2] * vm[1], um[2] * vm[0] - um[0] * vm[2], um[0] * vm[1] - um[1] * vm[0]];
  const nl = Math.hypot(n[0], n[1], n[2]) || 1;
  const uu = um[0] * um[0] + um[1] * um[1] + um[2] * um[2];
  const vv = vm[0] * vm[0] + vm[1] * vm[1] + vm[2] * vm[2];
  const see = (t: number): [number, number, number] => {
    const d0 = site.top[0] + site.dir[0] * t - f.o[0] * sp[0];
    const d1 = site.top[1] + site.dir[1] * t - f.o[1] * sp[1];
    const d2 = site.top[2] + site.dir[2] * t - f.o[2] * sp[2];
    return [(d0 * um[0] + d1 * um[1] + d2 * um[2]) / uu, (d0 * vm[0] + d1 * vm[1] + d2 * vm[2]) / vv, (d0 * n[0] + d1 * n[1] + d2 * n[2]) / nl];
  };
  const a = see(h.crest);
  const b = see(h.limit);
  if (Math.abs(a[2]) > 1.5 || Math.abs(b[2]) > 1.5) return null;
  const crest = view.toScreen(a[0], a[1]);
  const limit = view.toScreen(b[0], b[1]);
  // How long a millimetre along the line is on the screen, from a second place on it.
  const c = see(h.crest + 10);
  const far = view.toScreen(c[0], c[1]);
  const len = Math.hypot(far[0] - crest[0], far[1] - crest[1]);
  if (len < 1) return null;
  const perMm = len / 10;
  return { crest, limit, across: [-(far[1] - crest[1]) / len, (far[0] - crest[0]) / len], half: (radius + 2.5) * perMm };
}

/**
 * Draws an implant's bone line in a view: the line, a mark across it at each end, and its length
 * beside it. `editing` adds a knob to each mark, which says it can be slid along the line.
 */
export function drawBone(ctx: CanvasRenderingContext2D, vol: Volume, view: PaneView, site: BoneSite, h: BoneHeight, radius: number, editing: boolean, hot: 'crest' | 'limit' | null): void {
  const s = place(vol, view, site, h, radius);
  if (!s) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, view.width, view.height);
  ctx.clip();
  const [ax, ay] = s.across;
  const path = new Path2D();
  path.moveTo(s.crest[0], s.crest[1]);
  path.lineTo(s.limit[0], s.limit[1]);
  for (const p of [s.crest, s.limit]) {
    path.moveTo(p[0] - ax * s.half, p[1] - ay * s.half);
    path.lineTo(p[0] + ax * s.half, p[1] + ay * s.half);
  }
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.65)';
  ctx.lineWidth = 4;
  ctx.stroke(path);
  ctx.strokeStyle = BONE_COLOR;
  ctx.lineWidth = 1.6;
  ctx.stroke(path);
  if (editing) {
    for (const [name, p] of [['crest', s.crest], ['limit', s.limit]] as const) {
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(p[0] + ax * s.half * side, p[1] + ay * s.half * side, hot === name ? 6 : 4.5, 0, 2 * Math.PI);
        ctx.fillStyle = BONE_COLOR;
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
  }
  // Its length, beside the middle of the line; and while it is being changed, what each mark is.
  const write = (text: string, x: number, y: number) => {
    ctx.font = '600 11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = ax >= 0 ? 'left' : 'right';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.8)';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = BONE_COLOR;
    ctx.fillText(text, x, y);
  };
  const out = s.half + 9;
  write(`${h.mm.toFixed(1)} mm`, (s.crest[0] + s.limit[0]) / 2 + ax * out, (s.crest[1] + s.limit[1]) / 2 + ay * out);
  if (editing) {
    write('crest', s.crest[0] + ax * out, s.crest[1] + ay * out);
    write(h.to === 'nerve' ? 'top of canal' : 'sinus floor', s.limit[0] + ax * out, s.limit[1] + ay * out);
  }
  ctx.restore();
}

/** Which of the two marks lies under a place on the screen, if either. */
export function boneMarkAt(vol: Volume, view: PaneView, site: BoneSite, h: BoneHeight, radius: number, x: number, y: number, reach: number): 'crest' | 'limit' | null {
  const s = place(vol, view, site, h, radius);
  if (!s) return null;
  const near = Math.max(8, reach);
  let best: 'crest' | 'limit' | null = null;
  let least = near;
  for (const [name, p] of [['crest', s.crest], ['limit', s.limit]] as const) {
    // How far from the mark's own stretch across the line.
    const along = (x - p[0]) * s.across[0] + (y - p[1]) * s.across[1];
    const clamped = Math.max(-s.half - 5, Math.min(s.half + 5, along));
    const far = Math.hypot(x - (p[0] + s.across[0] * clamped), y - (p[1] + s.across[1] * clamped));
    if (far <= least) {
      least = far;
      best = name;
    }
  }
  return best;
}

/** How far along an implant's line (mm from its top) the place under the pointer lies, in a view. */
export function alongLine(vol: Volume, view: PaneView, site: BoneSite, x: number, y: number): number {
  const sp = vol.spacing;
  const f = view.frame;
  const [a, b] = view.toPlane(x, y);
  const px = (f.o[0] + f.eu[0] * a + f.ev[0] * b) * sp[0];
  const py = (f.o[1] + f.eu[1] * a + f.ev[1] * b) * sp[1];
  const pz = (f.o[2] + f.eu[2] * a + f.ev[2] * b) * sp[2];
  return (px - site.top[0]) * site.dir[0] + (py - site.top[1]) * site.dir[1] + (pz - site.top[2]) * site.dir[2];
}
