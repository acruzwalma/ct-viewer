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
  private clicks: JawClick[] = [];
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
    return this.clicks.length;
  }

  start(volume: Volume3D, where: JawWhere): void {
    this.stop();
    this.volume = volume;
    const worker = (this.worker = new JawWorker());
    worker.onmessage = (e: MessageEvent<JawResponse>) => {
      if (worker !== this.worker || e.data.id < this.asked) return;
      this.part = e.data.part;
      this.plane = e.data.plane;
      this.answered = e.data.id;
      this.lastMs = e.data.ms;
      this.made = null;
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
    const request: JawRequest = { type: 'clicks', id: ++this.asked, clicks: this.clicks };
    this.worker.postMessage(request);
    this.onChange();
  }

  /** Moves the piece that was clicked to the other jaw. */
  correct(click: JawClick): void {
    this.clicks.push(click);
    this.send();
  }

  /** Takes back the last correction. Returns false when there is none. */
  undo(): boolean {
    if (!this.clicks.length) return false;
    this.clicks.pop();
    this.send();
    return true;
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
    this.clicks = [];
    this.asked = 0;
    this.answered = 0;
    this.made = null;
  }
}
