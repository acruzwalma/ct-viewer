// The two jaws as separate parts of the 3D model: starts the separation in the background, keeps
// the user's adjustments to it, and hands the 3D view a copy of the scan with only one part
// left in it.
//
// Adjustments are painted: a stroke is the exact set of voxels under the brush. Painted voxels
// wait, shown in red, until they are applied: then each one is given to the other jaw, or to
// nothing. Nothing else changes, so what is red is exactly what goes.

import JawWorker from './jaws.worker.ts?worker&inline';
import type { JawRequest, JawResponse, JawWhere, OcclusalPlane } from './jaws.worker';
import type { Volume3D } from './volume3d';

export type { JawWhere };
/** What the 3D model shows: all of the scan, or one part of it. */
export type JawPart = 'all' | 'lower' | 'upper';
/** What painted bone is given to: 1 the lower jaw, 2 the upper jaw, 4 nothing (removed from both). */
export type PaintTo = 1 | 2 | 4;

export class Jaws {
  private worker: Worker | null = null;
  private volume: Volume3D | null = null;
  /** For every voxel: 1 lower jaw, 2 upper jaw and skull, 3 spine and neck, 4 removed by the user, 0 nothing. */
  private part: Uint8Array | null = null;
  /**
   * Strokes made and not yet applied, in order: the voxels under each, and whether it painted
   * them or rubbed paint off them.
   */
  private strokes: { voxels: Int32Array; erase: boolean }[] = [];
  /** Changes applied: the voxels changed and what each was before, for taking them back. */
  private applied: { voxels: Int32Array; before: Uint8Array }[] = [];
  private made: { want: JawPart; data: Uint8Array } | null = null;
  private leaving: { mask: Uint8Array; mm3: number; count: number } | null = null;
  /** The occlusal plane found with the separation, or null before that. */
  plane: OcclusalPlane | null = null;
  /** How long the separation took, for the record. */
  lastMs = 0;

  /** Called once the occlusal plane is known. */
  onPlane: (() => void) | null = null;

  constructor(private onChange: () => void) {}

  /** True once the parts are known. */
  get ready(): boolean {
    return this.part !== null;
  }

  get started(): boolean {
    return this.worker !== null;
  }

  /** True while the separation is being worked out. */
  get busy(): boolean {
    return this.worker !== null && this.part === null;
  }

  /** How many strokes and applied changes there are to take back. */
  get corrections(): number {
    return this.applied.length + this.strokes.length;
  }

  /** True when there is paint waiting to be applied. */
  get painted(): boolean {
    return (this.going()?.count ?? 0) > 0;
  }

  /** Every voxel that is painted and waiting, once each. */
  paintedVoxels(): Int32Array {
    const mask = this.going()?.mask;
    if (!mask) return new Int32Array(0);
    const seen = new Set<number>();
    for (const stroke of this.strokes) {
      if (stroke.erase) continue;
      for (let q = 0; q < stroke.voxels.length; q++) if (mask[stroke.voxels[q]]) seen.add(stroke.voxels[q]);
    }
    return Int32Array.from(seen);
  }

  /** True when a voxel is painted and waiting. */
  isPainted(voxel: number): boolean {
    return this.going()?.mask[voxel] === 255;
  }

  start(volume: Volume3D, where: JawWhere): void {
    this.stop();
    this.volume = volume;
    const worker = (this.worker = new JawWorker());
    worker.onmessage = (e: MessageEvent<JawResponse>) => {
      if (worker !== this.worker) return;
      this.part = e.data.part;
      this.plane = e.data.plane;
      this.onPlane?.();
      this.lastMs = e.data.ms;
      this.made = null;
      // The separation is worked out once; adjustments are made here, on its result.
      worker.terminate();
      this.onChange();
    };
    const request: JawRequest = {
      type: 'init',
      ...where,
      data: volume.data,
      dims: volume.dims,
      voxelMm: volume.voxelMm,
      bone: Math.round((volume.levels.bone + 0.015) * 255),
      dense: Math.round(volume.levels.dense * 255),
    };
    worker.postMessage(request);
  }

  /** Adds a painted stroke: the voxels under the brush. Nothing changes until it is applied. */
  paint(voxels: Int32Array): void {
    if (!voxels.length || !this.part) return;
    this.strokes.push({ voxels, erase: false });
    this.leaving = null;
    this.onChange();
  }

  /** Rubs paint off the voxels under the brush. Those that were not painted are unaffected. */
  erase(voxels: Int32Array): void {
    if (!voxels.length || !this.part || !this.strokes.length) return;
    this.strokes.push({ voxels, erase: true });
    this.leaving = null;
    // With no paint left there is nothing to keep, or to undo.
    if (!this.going()?.count) this.strokes = [];
    this.leaving = null;
    this.onChange();
  }

  /** Gives everything painted to a jaw, or to nothing. False when nothing is painted. */
  apply(to: PaintTo): boolean {
    const part = this.part;
    const mask = this.going()?.mask;
    if (!part || !mask) return false;
    // Every voxel still painted, once each.
    const painted: number[] = [];
    for (let p = 0; p < mask.length; p++) if (mask[p]) painted.push(p);
    if (!painted.length) return false;
    const all = Int32Array.from(painted);
    const before = new Uint8Array(all.length);
    for (let q = 0; q < all.length; q++) {
      before[q] = part[all[q]];
      part[all[q]] = to;
    }
    this.applied.push({ voxels: all, before });
    this.strokes = [];
    this.leaving = null;
    this.made = null;
    this.onChange();
    return true;
  }

  /** Drops everything painted and not applied. */
  discard(): void {
    if (!this.strokes.length) return;
    this.strokes = [];
    this.leaving = null;
    this.onChange();
  }

  /** Takes back the last stroke painted, or failing that the last change applied. False when there is neither. */
  undo(): boolean {
    if (this.strokes.length) {
      this.strokes.pop();
      this.leaving = null;
      this.onChange();
      return true;
    }
    const last = this.applied.pop();
    if (!last || !this.part) return false;
    for (let q = 0; q < last.voxels.length; q++) this.part[last.voxels[q]] = last.before[q];
    this.made = null;
    this.onChange();
    return true;
  }

  /**
   * What is painted and waiting: 255 for each painted voxel, else 0; how many voxels; and how
   * much bone that is. Null when no stroke has been made.
   */
  going(): { mask: Uint8Array; mm3: number; count: number } | null {
    const v = this.volume;
    if (!v || !this.part || !this.strokes.length) return null;
    if (this.leaving) return this.leaving;
    const mask = new Uint8Array(this.part.length);
    const bone = (v.levels.bone + 0.015) * 255;
    let n = 0;
    let count = 0;
    // The strokes in the order they were made: paint goes on, and is rubbed off again.
    for (const stroke of this.strokes) {
      const to = stroke.erase ? 0 : 255;
      for (let q = 0; q < stroke.voxels.length; q++) {
        const p = stroke.voxels[q];
        if (mask[p] === to) continue;
        mask[p] = to;
        const step = to ? 1 : -1;
        count += step;
        if (v.data[p] >= bone) n += step;
      }
    }
    this.leaving = { mask, mm3: n * v.voxelMm[0] * v.voxelMm[1] * v.voxelMm[2], count };
    return this.leaving;
  }

  /** The part a voxel of the reduced copy belongs to: 1 lower jaw, 2 upper jaw and skull, 0 neither or not known. */
  partAt(i: number, j: number, k: number): number {
    const v = this.volume;
    if (!v || !this.part) return 0;
    const [ni, nj, nk] = v.dims;
    return i < 0 || j < 0 || k < 0 || i >= ni || j >= nj || k >= nk ? 0 : this.part[i + ni * (j + nj * k)];
  }

  /** The scan with only one part left in it, or null while the parts are not known yet. */
  only(want: JawPart): Uint8Array | null {
    const whole = this.volume?.data;
    if (!whole || !this.part || want === 'all') return null;
    if (this.made?.want === want) return this.made.data;
    const part = this.part;
    const keep = want === 'lower' ? 1 : 2;
    const data = new Uint8Array(whole.length);
    for (let p = 0; p < whole.length; p++) if (part[p] === keep) data[p] = whole[p];
    this.made = { want, data };
    return data;
  }

  stop(): void {
    this.worker?.terminate();
    this.worker = null;
    this.volume = null;
    this.part = null;
    this.plane = null;
    this.strokes = [];
    this.applied = [];
    this.made = null;
    this.leaving = null;
  }
}
