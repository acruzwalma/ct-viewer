// The two jaws as separate parts of the 3D model: starts the work in the background, keeps the
// user's corrections, and hands the 3D view a copy of the scan with only one part left in it.

import JawWorker from './jaws.worker.ts?worker&inline';
import type { JawClick, JawRequest, JawResponse, JawWhere, OcclusalPlane } from './jaws.worker';
import type { Volume3D } from './volume3d';

export type { JawClick, JawWhere };
/** What the 3D model shows: all of the scan, or one part of it. */
export type JawPart = 'all' | 'lower' | 'upper';

export class Jaws {
  private worker: Worker | null = null;
  private volume: Volume3D | null = null;
  private part: Uint8Array | null = null;
  /** Changes applied, one group for each time Apply was pressed; and strokes painted since. */
  private applied: JawClick[][] = [];
  private strokes: JawClick[][] = [];
  /** The separation as it would be with the strokes applied. */
  private preview: Uint8Array | null = null;
  private previewing = false;
  private dropped = 0;
  private leaving: { jaw: 1 | 2; mask: Uint8Array; mm3: number } | null = null;
  private asked = 0;
  private answered = 0;
  private made: { want: JawPart; data: Uint8Array } | null = null;
  /** The occlusal plane found with the separation, or null before that. */
  plane: OcclusalPlane | null = null;
  /** How long the last run took, for the record. */
  lastMs = 0;

  constructor(private onChange: () => void) {}

  /** True once the parts are known, even if a correction is still being worked in. */
  get ready(): boolean {
    return this.part !== null;
  }

  get started(): boolean {
    return this.worker !== null;
  }

  /** True while the first separation, or a correction, is being worked out. */
  get busy(): boolean {
    return this.worker !== null && (this.part === null || this.answered < this.asked);
  }

  get corrections(): number {
    return this.applied.length + this.strokes.length;
  }

  start(volume: Volume3D, where: JawWhere): void {
    this.stop();
    this.volume = volume;
    const worker = (this.worker = new JawWorker());
    worker.onmessage = (e: MessageEvent<JawResponse>) => {
      if (worker !== this.worker || e.data.id < this.asked) return;
      this.answered = e.data.id;
      this.lastMs = e.data.ms;
      this.plane = e.data.plane;
      if (e.data.id <= this.dropped && e.data.id > 0) {
        // For paint that has since been dropped.
      } else if (this.previewing && e.data.id > 0) {
        this.preview = e.data.part;
        this.leaving = null;
      } else {
        this.part = e.data.part;
        this.preview = null;
        this.leaving = null;
        this.made = null;
      }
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

  private send(): void {
    if (!this.worker) return;
    const clicks = [...this.applied.flat(), ...this.strokes.flat()];
    this.previewing = this.strokes.length > 0;
    const request: JawRequest = { type: 'clicks', id: ++this.asked, clicks };
    this.worker.postMessage(request);
    this.onChange();
  }

  /** True when something has been painted that has not been applied yet. */
  get painted(): boolean {
    return this.strokes.length > 0;
  }

  /**
   * Adds a painted stroke: marks saying what the bone under them should join. Nothing changes
   * yet; the separation is worked out again in the background as a preview, and `going` then
   * says what would leave the jaw on screen.
   */
  paint(stroke: JawClick[]): void {
    if (!stroke.length) return;
    this.strokes.push(stroke);
    this.send();
  }

  /** Changes what everything painted so far should join. */
  retarget(to: JawClick['to']): void {
    if (!this.strokes.length) return;
    for (const stroke of this.strokes) for (const c of stroke) c.to = to;
    this.send();
  }

  /** Makes the preview the separation in use. False while there is no finished preview. */
  apply(): boolean {
    if (!this.preview || !this.strokes.length || this.busy) return false;
    this.applied.push(this.strokes.flat());
    this.strokes = [];
    this.part = this.preview;
    this.preview = null;
    this.made = null;
    this.leaving = null;
    this.onChange();
    return true;
  }

  /** Drops everything painted and not applied. */
  discard(): void {
    if (!this.strokes.length) return;
    this.strokes = [];
    this.preview = null;
    this.leaving = null;
    // An answer still on its way is for paint that is gone.
    this.dropped = this.asked;
    this.onChange();
  }

  /** Takes back the last stroke painted, or failing that the last change applied. False when there is neither. */
  undo(): boolean {
    if (this.strokes.length) {
      this.strokes.pop();
      this.preview = null;
      this.leaving = null;
      if (this.strokes.length) this.send();
      else {
        this.dropped = this.asked;
        this.onChange();
      }
      return true;
    }
    if (!this.applied.length) return false;
    this.applied.pop();
    this.send();
    return true;
  }

  /**
   * What the paint would take out of a jaw (1 lower, 2 upper): 255 for each voxel that is in it
   * now and would not be, else 0; and how much bone that is. Null while there is no preview.
   */
  going(jaw: 1 | 2): { mask: Uint8Array; mm3: number } | null {
    const now = this.part;
    const then = this.preview;
    const v = this.volume;
    if (!now || !then || !v) return null;
    if (this.leaving?.jaw === jaw) return this.leaving;
    const mask = new Uint8Array(now.length);
    const bone = (v.levels.bone + 0.015) * 255;
    let n = 0;
    for (let p = 0; p < now.length; p++) {
      if (now[p] === jaw && then[p] !== jaw) {
        mask[p] = 255;
        if (v.data[p] >= bone) n++;
      }
    }
    this.leaving = { jaw, mask, mm3: n * v.voxelMm[0] * v.voxelMm[1] * v.voxelMm[2] };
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
    this.applied = [];
    this.strokes = [];
    this.preview = null;
    this.previewing = false;
    this.dropped = 0;
    this.leaving = null;
    this.asked = 0;
    this.answered = 0;
    this.made = null;
  }
}
