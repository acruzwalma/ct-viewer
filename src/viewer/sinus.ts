// The maxillary sinuses: found once in the background (see sinus.worker.ts), then drawn as an
// outline wherever a view cuts one, and measured against each implant.

import SinusWorker from './sinus.worker?worker&inline';
import type { SinusRequest, SinusResponse } from './sinus.worker';
import type { JawWhere, OcclusalPlane } from './jaws.worker';
import type { Volume3D } from './volume3d';
import type { PaneView } from './measure';

type Vec3 = [number, number, number];

export const SINUS_COLOR = '#59e0b5';
/** An implant closer to a sinus than this (mm) is flagged. */
export const SINUS_NEAR_MM = 2;

/** How an implant stands to the nearest sinus: the least bone between them (mm), and how far its tip has gone in (mm). */
export interface SinusGap {
  mm: number;
  into: number;
}

const NONE: Vec3[][] = [];

export class Sinus {
  /** Whether the outlines are drawn. The distances are worked out either way. */
  shown = true;
  private worker: Worker | null = null;
  private got: SinusResponse | null = null;
  /** Scan voxels to one voxel of the copy, and the scan's own voxel size (mm). */
  private factor: Vec3 = [1, 1, 1];
  private spacing: Vec3 = [1, 1, 1];
  private copyMm = 0.5;
  /** The outline in each view, kept until that view's plane moves: lines in the plane's own units, each as a count and then that many points. */
  private cuts = new Map<string, { plane: string; lines: Float32Array; placed: string; path: Path2D | null }>();
  private floors: Vec3[][] | null = null;
  /** Which way is up in the copy: the axis, and +1 when up is towards higher indices. */
  private up = 1;
  private axis = 2;

  constructor(private onChange: () => void) {}

  /** Null until the scan has been looked at; then which of the two sinuses were found. */
  get found(): [boolean, boolean] | null {
    return this.got ? [this.got.sides[0].found, this.got.sides[1].found] : null;
  }

  get sides(): SinusResponse['sides'] | null {
    return this.got?.sides ?? null;
  }

  get lastMs(): number | null {
    return this.got?.ms ?? null;
  }

  start(volume: Volume3D, spacing: Vec3, where: JawWhere, plane: OcclusalPlane): void {
    this.stop();
    this.spacing = spacing;
    this.up = where.up;
    this.axis = where.axes[2];
    this.factor = [0, 1, 2].map((a) => Math.max(1, Math.round(volume.voxelMm[a] / spacing[a]))) as Vec3;
    this.copyMm = (volume.voxelMm[0] + volume.voxelMm[1] + volume.voxelMm[2]) / 3;
    const worker = (this.worker = new SinusWorker());
    worker.onmessage = (e: MessageEvent<SinusResponse>) => {
      if (worker !== this.worker) return;
      this.got = e.data;
      this.cuts.clear();
      this.floors = null;
      worker.terminate();
      this.onChange();
    };
    const request: SinusRequest = { ...where, plane, data: volume.data, dims: volume.dims, voxelMm: volume.voxelMm, bone: Math.round((volume.levels.bone + 0.015) * 255) };
    worker.postMessage(request);
  }

  stop(): void {
    this.worker?.terminate();
    this.worker = null;
    this.got = null;
    this.cuts.clear();
    this.floors = null;
  }

  /** A place of the scan (in its voxels) as a place in the block round the sinuses (in the copy's voxels). */
  private inBlock(voxel: Vec3): Vec3 {
    const g = this.got!;
    const f = this.factor;
    return [(voxel[0] - (f[0] - 1) / 2) / f[0] - g.origin[0], (voxel[1] - (f[1] - 1) / 2) / f[1] - g.origin[1], (voxel[2] - (f[2] - 1) / 2) / f[2] - g.origin[2]];
  }

  /** True when a place of the scan (voxels) lies in a sinus: in its air or in what lines its floor. */
  /** Whether a place of the scan (a voxel) is in a sinus that was found: its air or its lining. */
  inside(voxel: Vec3): boolean {
    const g = this.got;
    if (!g || !g.label.length) return false;
    const c = this.inBlock(voxel);
    const i = Math.round(c[0]);
    const j = Math.round(c[1]);
    const k = Math.round(c[2]);
    const [ni, nj, nk] = g.size;
    return i >= 0 && j >= 0 && k >= 0 && i < ni && j < nj && k < nk && g.label[i + ni * (j + nj * k)] > 0;
  }

  /**
   * How far (mm) a place of the scan (voxels) is from the nearest sinus; 0 inside one. Null where
   * it is too far to say. The edge of a sinus is known to about half a voxel of the copy.
   */
  distance(voxel: Vec3): number | null {
    const g = this.got;
    if (!g || !g.far.length) return null;
    const c = this.inBlock(voxel);
    const [ni, nj, nk] = g.size;
    if (c[0] < 0 || c[1] < 0 || c[2] < 0 || c[0] > ni - 1 || c[1] > nj - 1 || c[2] > nk - 1) return null;
    const i = Math.min(ni - 2, Math.floor(c[0]));
    const j = Math.min(nj - 2, Math.floor(c[1]));
    const k = Math.min(nk - 2, Math.floor(c[2]));
    const fi = c[0] - i;
    const fj = c[1] - j;
    const fk = c[2] - k;
    const at = (di: number, dj: number, dk: number) => g.far[i + di + ni * (j + dj + nj * (k + dk))];
    const tenths =
      (at(0, 0, 0) * (1 - fi) + at(1, 0, 0) * fi) * (1 - fj) * (1 - fk) +
      (at(0, 1, 0) * (1 - fi) + at(1, 1, 0) * fi) * fj * (1 - fk) +
      (at(0, 0, 1) * (1 - fi) + at(1, 0, 1) * fi) * (1 - fj) * fk +
      (at(0, 1, 1) * (1 - fi) + at(1, 1, 1) * fi) * fj * fk;
    if (tenths >= 250) return null;
    // The stored distances run to the middles of the sinus's voxels, and its edge is half a voxel
    // nearer. A little more is taken off, so that against the sinus exactly as it was found the
    // figure is never too generous (checked the long way: within 0.05 mm, on the safe side).
    return Math.max(0, tenths / 10 - 0.75 * this.copyMm);
  }

  /**
   * How an implant stands to the nearest sinus, or null when none is near. `radius` gives the
   * implant's outer radius (mm) at a distance (mm) from its top. Places are in mm of the scan.
   */
  forImplant(top: Vec3, dir: Vec3, length: number, radius: (t: number) => number): SinusGap | null {
    if (!this.got || !this.got.far.length) return null;
    const sp = this.spacing;
    const voxel = (p: Vec3): Vec3 => [p[0] / sp[0], p[1] / sp[1], p[2] / sp[2]];
    // An implant with neither end anywhere near a sinus (every one in the lower jaw) is done with at once.
    const tip: Vec3 = [top[0] + dir[0] * length, top[1] + dir[1] * length, top[2] + dir[2] * length];
    if (this.distance(voxel(top)) === null && this.distance(voxel(tip)) === null) return null;
    // Two directions square to the implant.
    const other: Vec3 = Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const e1: Vec3 = [dir[1] * other[2] - dir[2] * other[1], dir[2] * other[0] - dir[0] * other[2], dir[0] * other[1] - dir[1] * other[0]];
    const l1 = Math.hypot(e1[0], e1[1], e1[2]) || 1;
    e1[0] /= l1;
    e1[1] /= l1;
    e1[2] /= l1;
    const e2: Vec3 = [dir[1] * e1[2] - dir[2] * e1[1], dir[2] * e1[0] - dir[0] * e1[2], dir[0] * e1[1] - dir[1] * e1[0]];
    let least: number | null = null;
    const steps = Math.max(4, Math.round(length / 0.75));
    for (let s = 0; s <= steps; s++) {
      const t = (length * s) / steps;
      const r = radius(t);
      // Round the body at this height; and at the tip, its middle as well.
      for (let q = s === steps ? -1 : 0; q < 12; q++) {
        const c = q < 0 ? 0 : Math.cos((q * Math.PI) / 6) * r;
        const d = q < 0 ? 0 : Math.sin((q * Math.PI) / 6) * r;
        const p: Vec3 = [top[0] + dir[0] * t + e1[0] * c + e2[0] * d, top[1] + dir[1] * t + e1[1] * c + e2[1] * d, top[2] + dir[2] * t + e1[2] * c + e2[2] * d];
        const far = this.distance(voxel(p));
        if (far !== null && (least === null || far < least)) least = far;
      }
    }
    if (least === null) return null;
    // How far the tip has gone in: back along the implant from its tip, while still inside.
    let into = 0;
    while (into < length && this.inside(voxel([top[0] + dir[0] * (length - into), top[1] + dir[1] * (length - into), top[2] + dir[2] * (length - into)]))) into += 0.1;
    return { mm: least, into };
  }

  /** What to say of an implant in the list, or null when no sinus is near it. */
  static text(gap: SinusGap | null): { text: string; near: boolean } | null {
    if (!gap || (gap.mm > 15 && gap.into === 0)) return null;
    if (gap.into > 0.05) return { text: `${gap.into.toFixed(1)} mm into the sinus`, near: true };
    if (gap.mm < 0.05) return { text: 'touches the sinus', near: true };
    return { text: `sinus ${gap.mm.toFixed(1)} mm`, near: gap.mm < SINUS_NEAR_MM };
  }

  /** Draws the outline of each sinus where this view's plane cuts it. */
  draw(ctx: CanvasRenderingContext2D, view: PaneView): void {
    const g = this.got;
    if (!this.shown || !g || !g.label.length) return;
    const f = view.frame;
    const plane = `${f.o.map((x) => x.toFixed(3))}|${f.eu.map((x) => x.toFixed(4))}|${f.ev.map((x) => x.toFixed(4))}`;
    let cut = this.cuts.get(f.key);
    if (!cut || cut.plane !== plane) {
      cut = { plane, lines: this.outline(f.o, f.eu, f.ev), placed: '', path: null };
      this.cuts.set(f.key, cut);
    }
    const lines = cut.lines;
    if (!lines.length) return;
    // The outline as it falls on the screen is kept too, until the view is moved or zoomed:
    // while an implant is dragged, drawing it again costs next to nothing.
    const [ox, oy] = view.toScreen(0, 0);
    const [ax, ay] = view.toScreen(1, 0);
    const [bx, by] = view.toScreen(0, 1);
    const placed = `${ox.toFixed(2)},${oy.toFixed(2)},${ax.toFixed(3)},${ay.toFixed(3)},${bx.toFixed(3)},${by.toFixed(3)}`;
    if (!cut.path || cut.placed !== placed) {
      const path = new Path2D();
      for (let q = 0; q < lines.length; ) {
        const count = lines[q++];
        for (let e = 0; e < count; e++, q += 2) {
          const [x, y] = view.toScreen(lines[q], lines[q + 1]);
          if (e) path.lineTo(x, y);
          else path.moveTo(x, y);
        }
      }
      cut.path = path;
      cut.placed = placed;
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, view.width, view.height);
    ctx.clip();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.lineWidth = 3;
    ctx.stroke(cut.path);
    ctx.strokeStyle = SINUS_COLOR;
    ctx.lineWidth = 1.5;
    ctx.stroke(cut.path);
    ctx.restore();
  }

  /** Where a plane of the scan (origin and two edges, in voxels) cuts the sinuses: line segments in the plane's units. */
  private outline(o: Vec3, eu: Vec3, ev: Vec3): Float32Array {
    const g = this.got!;
    const sp = this.spacing;
    const f = this.factor;
    const [ni, nj, nk] = g.size;
    const um: Vec3 = [eu[0] * sp[0], eu[1] * sp[1], eu[2] * sp[2]];
    const vm: Vec3 = [ev[0] * sp[0], ev[1] * sp[1], ev[2] * sp[2]];
    const n: Vec3 = [um[1] * vm[2] - um[2] * vm[1], um[2] * vm[0] - um[0] * vm[2], um[0] * vm[1] - um[1] * vm[0]];
    const uu = um[0] * um[0] + um[1] * um[1] + um[2] * um[2];
    const vv = vm[0] * vm[0] + vm[1] * vm[1] + vm[2] * vm[2];
    // The block's corners, seen from the plane: if all lie to one side, the plane misses it.
    let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
    let below = 0;
    let over = 0;
    for (let c = 0; c < 8; c++) {
      const corner = [c & 1 ? ni : -1, c & 2 ? nj : -1, c & 4 ? nk : -1];
      const d = [0, 1, 2].map((a) => (((corner[a] + g.origin[a]) * f[a] + (f[a] - 1) / 2 - o[a]) * sp[a]));
      const a = (d[0] * um[0] + d[1] * um[1] + d[2] * um[2]) / uu;
      const b = (d[0] * vm[0] + d[1] * vm[1] + d[2] * vm[2]) / vv;
      if (d[0] * n[0] + d[1] * n[1] + d[2] * n[2] < 0) below++;
      else over++;
      if (a < a0) a0 = a;
      if (a > a1) a1 = a;
      if (b < b0) b0 = b;
      if (b > b1) b1 = b;
    }
    if (!below || !over) return new Float32Array(0);
    // One sample to each voxel of the copy, or fewer over a very large cut.
    let da = this.copyMm / Math.sqrt(uu);
    let db = this.copyMm / Math.sqrt(vv);
    const most = 420;
    if ((a1 - a0) / da > most) da = (a1 - a0) / most;
    if ((b1 - b0) / db > most) db = (b1 - b0) / most;
    const na = Math.ceil((a1 - a0) / da) + 1;
    const nb = Math.ceil((b1 - b0) / db) + 1;
    const grid = new Uint8Array(na * nb);
    let any = false;
    for (let y = 0; y < nb; y++) {
      const b = b0 + y * db;
      for (let x = 0; x < na; x++) {
        const a = a0 + x * da;
        const i = Math.round((o[0] + eu[0] * a + ev[0] * b - (f[0] - 1) / 2) / f[0] - g.origin[0]);
        const j = Math.round((o[1] + eu[1] * a + ev[1] * b - (f[1] - 1) / 2) / f[1] - g.origin[1]);
        const k = Math.round((o[2] + eu[2] * a + ev[2] * b - (f[2] - 1) / 2) / f[2] - g.origin[2]);
        if (i >= 0 && j >= 0 && k >= 0 && i < ni && j < nj && k < nk && g.label[i + ni * (j + nj * k)]) {
          grid[x + na * y] = 1;
          any = true;
        }
      }
    }
    if (!any) return new Float32Array(0);
    // The edge of what was found, square by square: a line joins the middles of the sides it
    // crosses. Each side of a square has a number, so the pieces can be linked end to end.
    const ends: number[] = [];
    const across = (x: number, y: number) => 2 * (x + na * y);
    const down = (x: number, y: number) => 2 * (x + na * y) + 1;
    for (let y = 0; y < nb - 1; y++) {
      for (let x = 0; x < na - 1; x++) {
        const kind = grid[x + na * y] | (grid[x + 1 + na * y] << 1) | (grid[x + 1 + na * (y + 1)] << 2) | (grid[x + na * (y + 1)] << 3);
        if (kind === 0 || kind === 15) continue;
        const top = across(x, y);
        const right = down(x + 1, y);
        const bottom = across(x, y + 1);
        const left = down(x, y);
        switch (kind) {
          case 1: case 14: ends.push(left, top); break;
          case 2: case 13: ends.push(top, right); break;
          case 4: case 11: ends.push(right, bottom); break;
          case 8: case 7: ends.push(bottom, left); break;
          case 3: case 12: ends.push(left, right); break;
          case 6: case 9: ends.push(top, bottom); break;
          case 5: ends.push(left, top, right, bottom); break;
          case 10: ends.push(top, right, bottom, left); break;
        }
      }
    }
    // Linked into unbroken lines, which draw faster and cleaner than loose pieces.
    const at = new Map<number, number[]>();
    for (let e = 0; e < ends.length; e++) {
      const list = at.get(ends[e]);
      if (list) list.push(e);
      else at.set(ends[e], [e]);
    }
    const used = new Uint8Array(ends.length / 2);
    const out: number[] = [];
    const point = (id: number) => {
      const cell = id >> 1;
      const x = cell % na;
      const y = (cell - x) / na;
      if (id & 1) out.push(a0 + x * da, b0 + (y + 0.5) * db);
      else out.push(a0 + (x + 0.5) * da, b0 + y * db);
    };
    for (let piece = 0; piece < used.length; piece++) {
      if (used[piece]) continue;
      // Back along the line to where it starts (or all the way round, if it is a ring).
      let first = piece;
      let from = ends[2 * piece];
      for (let guard = 0; guard < used.length; guard++) {
        const other = (at.get(from) ?? []).map((e) => e >> 1).find((q) => q !== first && !used[q]);
        if (other === undefined || other === piece) break;
        from = ends[2 * other] === from ? ends[2 * other + 1] : ends[2 * other];
        first = other;
      }
      // Then forwards, marking each piece as it is passed.
      const begin = out.length;
      out.push(0);
      let here = from;
      let now: number | undefined = first;
      let count = 0;
      point(here);
      count++;
      while (now !== undefined && !used[now]) {
        used[now] = 1;
        here = ends[2 * now] === here ? ends[2 * now + 1] : ends[2 * now];
        point(here);
        count++;
        const passed: number = now;
        now = (at.get(here) ?? []).map((e) => e >> 1).find((q) => q !== passed && !used[q]);
      }
      out[begin] = count;
    }
    return Float32Array.from(out);
  }

  /**
   * The floor of each sinus as places of the scan (voxels): under every other column of the
   * copy, the lowest place that is still sinus. For the panoramic, which draws it as a line.
   * `hidden` gives it even while the outline is switched off (for a print-out that asks for it).
   */
  floor(hidden = false): Vec3[][] {
    const g = this.got;
    if ((!this.shown && !hidden) || !g || !g.label.length) return NONE;
    const up = this.up;
    const axis = this.axis;
    if (this.floors) return this.floors;
    const f = this.factor;
    const n = g.size;
    const step = [1, n[0], n[0] * n[1]];
    const a = (axis + 1) % 3;
    const b = (axis + 2) % 3;
    const sides: Vec3[][] = [[], []];
    for (let y = 0; y < n[b]; y += 2) {
      for (let x = 0; x < n[a]; x += 2) {
        for (let e = 0; e < n[axis]; e++) {
          const z = up > 0 ? e : n[axis] - 1 - e;
          const mine = g.label[x * step[a] + y * step[b] + z * step[axis]];
          if (!mine) continue;
          const c: Vec3 = [0, 0, 0];
          c[a] = x;
          c[b] = y;
          c[axis] = z - up * 0.5;
          sides[(mine - 1) & 1].push([(c[0] + g.origin[0]) * f[0] + (f[0] - 1) / 2, (c[1] + g.origin[1]) * f[1] + (f[1] - 1) / 2, (c[2] + g.origin[2]) * f[2] + (f[2] - 1) / 2]);
          break;
        }
      }
    }
    this.floors = sides;
    return sides;
  }
}
