// The 3D view: an orbiting camera around the ray-cast scan, style presets, and the link to
// the slice views (click the model to bring every slice view to that point).

import type { Vec3 } from '../volume';
import { drawImplant3D } from './implant3d';
import { Implants, tipOf, TURN_CURSOR, type AbutmentNow, type Implant } from './implants';
import { Jaws, type JawPart, type JawWhere } from './jaws';
import { unitToValue, type View3D, type Volume3D, type VolumeRenderer } from './volume3d';

export interface Host3D {
  tool(): string;
  /** The slice crosshair as a position in the block's millimetre space. */
  crosshairMm(): Vec3;
  /** Moves the slice crosshair to a position in the block's millimetre space. */
  navigateMm(positionMm: Vec3): void;
  invalidate(): void;
  tag(x: number, y: number, text: string | null): void;
  toggleMaximise(): void;
  /** Points to mark on the model (block millimetres): a cut's two ends, or the first one picked. */
  cutMarks(): Vec3[];
  /** Implants to draw over the model: each as rings of points round it (block millimetres), top ring first. */
  implants(): { implant: Implant; abutment: AbutmentNow | null; chosen: boolean; text: string }[];
  /** While an implant is being placed, it points at this place on the model under the pointer. */
  aimMm(positionMm: Vec3): void;
  aiming(): boolean;
  /** True when implants on the model can be picked up: the plain pointer is in use and none is being placed. */
  implantsLoose(): boolean;
  /** Takes hold of an implant's body or tip; false if it may not be moved now. */
  implantGrab(id: number, part: 'body' | 'tip'): boolean;
  /** Puts the top of the implant being held at a place (block millimetres). */
  implantSlide(topMm: Vec3): void;
  /** Turns the implant being held to point at a place, and returns how far it now leans (degrees). */
  implantTurn(atMm: Vec3): number;
  implantDrop(): void;
  /** The selected implant was clicked, not dragged: open its menu beside that place (stage coordinates). */
  implantMenu(id: number, x: number, y: number): void;
  /** Where the jaws are in the reduced copy of the scan, or null when no jaw curve was found. */
  jawWhere(): JawWhere | null;
  hasJaws(): boolean;
  /** An implant's path of draw as a unit vector away from it (block space): its abutment's, or its own axis. */
  pathOf(implant: Implant): Vec3;
  /** Which jaw a place is in going by its height alone: 1 below the bite, 2 above it. */
  jawByHeight(positionMm: Vec3): 1 | 2;
  /** Called when the part shown, or the fixing of it, changes. */
  jawsChanged(): void;
}

export type Style3D = 'bone' | 'skin' | 'dense' | 'xray';

const COLOR = '#74c0fc';
const FOV = (28 * Math.PI) / 180;
const TAN_HALF = Math.tan(FOV / 2);
const ICON_EXPAND = '<svg viewBox="0 0 24 24"><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/></svg>';
const ICON_RESET = '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4v5h5"/></svg>';

/** Named viewpoints: [label, what it shows, yaw, pitch] with the camera on that side of the patient. */
const VIEWPOINTS: [string, string, number, number][] = [
  ['A', 'From the front', 0, 0],
  ['R', 'From the patient’s right', -90, 0],
  ['L', 'From the patient’s left', 90, 0],
  ['P', 'From behind', 180, 0],
  ['S', 'From above', 0, 89],
  ['I', 'From below', 0, -89],
];

type Mode = 'rotate' | 'pan' | 'zoom' | 'level' | 'implant' | 'paint';

/** The most places along one painted stroke that are followed into the model. */
const PAINT_MOST = 4000;

/** How far the pointer must move (pixels) before a press on an implant counts as dragging it. */
const DRAG_PX = 3;
/** How far back (mm) the camera sits for the occlusal view, so the whole arch is in the picture. */
const OCCLUSAL_MM = 170;
/** How close to the round handle at an implant's tip (pixels) a press takes hold of it. */
const HANDLE_PX = 11;

const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const unit = (a: Vec3): Vec3 => scale(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function child<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent: HTMLElement): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  parent.appendChild(e);
  return e;
}

export class Pane3D {
  readonly el: HTMLElement;
  rect = { x: 0, y: 0, w: 0, h: 0 };
  private title: HTMLElement;
  private styleSelect: HTMLSelectElement;
  private partButtons: HTMLElement;
  private fixButton: HTMLButtonElement;
  private undoButton: HTMLButtonElement;
  private adjustBar!: HTMLElement;
  private adjustNote!: HTMLElement;
  private actionSelect!: HTMLSelectElement;
  private brushInput!: HTMLInputElement;
  private applyButton!: HTMLButtonElement;
  /** Brush radius in view pixels, the stroke being painted (view pixels), and where the pointer is. */
  private brush = 9;
  private stroke: [number, number][] | null = null;
  /** True while the stroke in hand is rubbing paint out, and while the pointer rests on paint. */
  private rubbing = false;
  private overPaint = false;
  /** Working space for a stroke: which voxels it has already taken. */
  private painting: Uint8Array | null = null;
  private hoverAt: [number, number] | null = null;
  /** The red tint on the graphics card: what the paint would take away. */
  private tinted: Uint8Array | null = null;
  private occlusalButton: HTMLButtonElement;
  private othersButton: HTMLButtonElement;
  /** With one jaw showing: whether the implants in the other jaw are drawn too. The selected one always is. */
  private others = false;
  private volume: Volume3D | null = null;
  private jaws = new Jaws(() => this.jawsMoved());
  /** Which part of the scan the model shows, and the copy with only that part when it is not all of it. */
  private part: JawPart = 'all';
  private shown: Uint8Array | null = null;
  /** True while clicks on the model move pieces from one jaw to the other. */
  fixing = false;
  /**
   * The snapped view in use, until the model is next turned by hand: along an implant's path of
   * draw, or square onto the occlusal plane. While it is set, choosing a jaw keeps that view.
   */
  private along: Implant | 'occlusal' | null = null;
  /** The wait before the jaws are separated in the background, once the view has first shown. */
  private warm: number | null = null;
  /** The implants as last drawn on the model: outline and tip handle in view pixels, nearest last. */
  private onModel: { implant: Implant; body: [number, number][]; tip: [number, number] | null; chosen: boolean }[] = [];
  /**
   * The implant being dragged on the model. It moves in the plane of the picture: `from` is where
   * the part that is held started (block millimetres), `anchor` where the pointer took hold (view
   * pixels), and `handle` where the part itself was drawn then.
   */
  private held: { part: 'body' | 'tip'; top: Vec3; from: Vec3; anchor: [number, number]; handle: [number, number]; moving: boolean; menu: number | null } | null = null;
  /** Unit directions of the block's i, j, k axes in patient space (left, posterior, superior). */
  private axes: [Vec3, Vec3, Vec3] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  private style: Style3D = 'bone';
  /** The user's adjustment to the style's level, in texture units. */
  private shift = 0;
  private yaw = 0;
  private pitch = 0;
  /** Turn of the picture about the line of sight (degrees). */
  private roll = 0;
  private distance = 500;
  private home = 500;
  /** Where the camera looks, as an offset (mm, patient space) from the middle of the block. */
  private target: Vec3 = [0, 0, 0];
  private stale = true;
  private moving = false;
  private settle: number | null = null;
  private drawn = { w: 0, h: 0 };
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: { mode: Mode; x: number; y: number; travelled: number } | null = null;
  private pinch: { dist: number; mx: number; my: number } | null = null;

  constructor(grid: HTMLElement, private renderer: VolumeRenderer, private host: Host3D) {
    const e = (this.el = child('div', 'pane three-pane', grid));
    e.style.setProperty('--plane', COLOR);
    this.title = child('div', 'pane-title', child('div', 'pane-head', e));

    const tools = child('div', 'pane-tools', e);
    this.fixButton = child('button', 'pane-btn pane-btn-text', tools);
    this.fixButton.dataset.act = 'fix';
    this.fixButton.textContent = 'Adjust segmentation';
    this.fixButton.title = 'Adjust the separation of the jaws: paint over anything that does not belong to this jaw, then move it to the other jaw or remove it';
    this.fixButton.hidden = true;
    // After a mouse click the button lets go of the keyboard, so that Enter applies paint and does not press it again.
    this.fixButton.addEventListener('click', (ev) => {
      if (ev.detail > 0) this.fixButton.blur();
      this.setFixing(!this.fixing);
    });
    // What adjusting needs sits in a row of its own under the buttons, and only while adjusting.
    const adjust = (this.adjustBar = child('div', 'pane-adjust', e));
    adjust.hidden = true;
    this.adjustNote = child('span', 'pane-adjust-note', adjust);
    this.actionSelect = child('select', 'pane-select', adjust);
    this.actionSelect.dataset.act = 'action';
    this.actionSelect.title = 'What happens to what you paint';
    for (const [value, label] of [['move', 'Move to other jaw'], ['remove', 'Remove']]) {
      const o = child('option', '', this.actionSelect);
      o.value = value;
      o.textContent = label;
    }
    this.actionSelect.addEventListener('change', () => {
      // Let go of the keyboard, so that Enter applies and does not open this list again.
      this.actionSelect.blur();
      this.controls();
    });
    const size = child('label', 'pane-adjust-brush', adjust);
    size.title = 'Brush size';
    child('span', '', size).textContent = 'Brush';
    this.brushInput = child('input', '', size);
    this.brushInput.type = 'range';
    this.brushInput.min = '3';
    this.brushInput.max = '24';
    this.brushInput.value = String(this.brush);
    this.brushInput.addEventListener('input', () => {
      this.brush = Number(this.brushInput.value);
      this.host.invalidate();
    });
    this.brushInput.addEventListener('change', () => this.brushInput.blur());
    this.applyButton = child('button', 'pane-btn pane-btn-text', adjust);
    this.applyButton.dataset.act = 'apply';
    this.applyButton.textContent = 'Apply';
    this.applyButton.title = 'Do it: the red part leaves this jaw (Enter)';
    this.applyButton.addEventListener('click', (ev) => {
      if (ev.detail > 0) this.applyButton.blur();
      this.applyPaint();
    });
    this.undoButton = child('button', 'pane-btn pane-btn-text', adjust);
    this.undoButton.dataset.act = 'undo';
    this.undoButton.textContent = 'Undo';
    this.undoButton.title = 'Take back the last stroke, or the last change applied (Ctrl+Z)';
    this.undoButton.hidden = true;
    this.undoButton.addEventListener('click', (ev) => {
      if (ev.detail > 0) this.undoButton.blur();
      this.undoFix();
    });
    this.occlusalButton = child('button', 'pane-btn pane-btn-text', tools);
    this.occlusalButton.dataset.act = 'occlusal';
    this.occlusalButton.textContent = 'Occlusal';
    this.occlusalButton.hidden = true;
    this.occlusalButton.addEventListener('click', (ev) => {
      if (ev.detail > 0) this.occlusalButton.blur();
      this.lookOcclusal();
    });
    this.othersButton = child('button', 'pane-btn pane-btn-text', tools);
    this.othersButton.dataset.act = 'others';
    this.othersButton.textContent = 'All implants';
    this.othersButton.title = 'Also show the implants in the other jaw, to see where their paths of draw meet this one. The selected implant always shows.';
    this.othersButton.hidden = true;
    this.othersButton.setAttribute('aria-pressed', 'false');
    this.othersButton.addEventListener('click', (ev) => {
      if (ev.detail > 0) this.othersButton.blur();
      this.others = !this.others;
      this.othersButton.setAttribute('aria-pressed', String(this.others));
      this.host.invalidate();
    });
    // One click shows the whole scan, or one jaw on its own.
    this.partButtons = child('div', 'pane-seg', tools);
    this.partButtons.hidden = true;
    this.partButtons.setAttribute('role', 'group');
    this.partButtons.setAttribute('aria-label', 'Which part of the scan to show');
    const parts: [JawPart, string, string][] = [
      ['all', 'All', 'Show the whole scan'],
      ['upper', 'Upper', 'Show only the upper jaw and skull, with the implants in it'],
      ['lower', 'Lower', 'Show only the lower jaw, with the implants in it'],
    ];
    for (const [value, label, hint] of parts) {
      const b = child('button', 'pane-btn pane-btn-text', this.partButtons);
      b.dataset.part = value;
      b.textContent = label;
      b.title = hint;
      b.setAttribute('aria-pressed', String(value === 'all'));
      b.addEventListener('click', (ev) => {
        if (ev.detail > 0) b.blur();
        this.setPart(value);
      });
    }
    this.styleSelect = child('select', 'pane-select', tools);
    this.styleSelect.title = 'What to show';
    for (const [value, label] of [['bone', 'Bone'], ['skin', 'Skin'], ['dense', 'Teeth and metal'], ['xray', 'X-ray']]) {
      const o = child('option', '', this.styleSelect);
      o.value = value;
      o.textContent = label;
    }
    this.styleSelect.addEventListener('change', () => {
      this.style = this.styleSelect.value as Style3D;
      this.shift = 0;
      this.changed();
    });
    const reset = child('button', 'pane-btn', tools);
    reset.innerHTML = ICON_RESET;
    reset.title = 'Reset the 3D view';
    reset.setAttribute('aria-label', reset.title);
    reset.addEventListener('click', () => this.reset());
    const enlarge = child('button', 'pane-btn', tools);
    enlarge.innerHTML = ICON_EXPAND;
    enlarge.title = 'Show only the 3D view, or go back';
    enlarge.setAttribute('aria-label', enlarge.title);
    enlarge.addEventListener('click', () => this.host.toggleMaximise());

    const views = child('div', 'pane-views', e);
    for (const [label, hint, yaw, pitch] of VIEWPOINTS) {
      const b = child('button', 'pane-btn', views);
      b.textContent = label;
      b.title = hint;
      b.setAttribute('aria-label', hint);
      b.addEventListener('click', (ev) => {
        // Drop focus after a mouse click so no focus ring is left behind on the button.
        if (ev.detail > 0) b.blur();
        this.yaw = yaw;
        this.pitch = pitch;
        this.roll = 0;
        this.along = null;
        this.target = [0, 0, 0];
        this.controls();
        this.changed();
      });
    }
    this.bind();
  }

  setVolume(volume: Volume3D | null, axes: [Vec3, Vec3, Vec3]): void {
    this.volume = volume;
    this.axes = axes;
    this.jaws.stop();
    this.part = 'all';
    this.shown = null;
    this.fixing = false;
    this.along = null;
    this.stroke = null;
    this.tinted = null;
    this.renderer.setTint(null);
    if (this.warm !== null) clearTimeout(this.warm);
    this.warm = null;
    this.controls();
    this.renderer.setVolume(volume);
    if (volume) {
      const radius = Math.hypot(...volume.sizeMm) / 2;
      this.home = (radius / Math.sin(FOV / 2)) * 0.82;
      this.reset();
    }
  }

  /** Call after the GPU context was lost and rebuilt. */
  restored(): void {
    this.stale = true;
  }

  reset(): void {
    this.yaw = 20;
    this.pitch = 8;
    this.roll = 0;
    this.along = null;
    this.distance = this.home;
    this.target = [0, 0, 0];
    this.shift = 0;
    this.controls();
    this.changed();
  }

  // ---- the jaws as separate parts --------------------------------------------------------

  /**
   * Shows all of the scan, or one jaw. The first time a jaw is asked for, the two are separated
   * in the background (about a second); the model shows everything until that is done.
   */
  setPart(part: JawPart): void {
    if (!this.volume) return;
    this.part = part;
    // Paint belongs to the jaw it was painted on.
    this.jaws.discard();
    this.stroke = null;
    if (part === 'all') this.fixing = false;
    else if (!this.separate()) this.part = 'all';
    this.aim();
    this.jawsMoved();
  }

  /** Starts separating the jaws if that has not been started. False when it cannot be done for this scan. */
  private separate(): boolean {
    if (this.warm !== null) clearTimeout(this.warm);
    this.warm = null;
    if (this.jaws.started) return true;
    const where = this.volume ? this.host.jawWhere() : null;
    if (!where) return false;
    this.jaws.start(this.volume!, where);
    return true;
  }

  /**
   * Which jaw an implant is in: 1 lower, 2 upper. Most of its length decides, by the part of the
   * scan it runs through; out of bone altogether, or before the jaws are separated, its top does,
   * by which side of the bite it is on.
   */
  jawOf(im: Implant): 1 | 2 {
    const mm = this.volume?.voxelMm;
    let lower = 0;
    let upper = 0;
    if (mm && this.jaws.ready) {
      for (let f = 0.15; f < 1; f += 0.1) {
        const t = im.length * f;
        const part = this.jaws.partAt(
          Math.floor((im.top[0] + im.dir[0] * t) / mm[0]),
          Math.floor((im.top[1] + im.dir[1] * t) / mm[1]),
          Math.floor((im.top[2] + im.dir[2] * t) / mm[2]),
        );
        if (part === 1) lower++;
        else if (part === 2) upper++;
      }
    }
    return lower > upper ? 1 : upper > lower ? 2 : this.host.jawByHeight(im.top);
  }

  /**
   * Turns the model to look straight down an implant's path of draw, at the implant, with only
   * the implant's own jaw showing: the place where the screw channel comes out is then seen
   * against the biting surfaces of that jaw. Choosing the other jaw from there turns the view
   * round to look along the same path at the opposing teeth, where the path lands.
   */
  lookAlong(im: Implant): void {
    if (!this.volume) return;
    this.along = im;
    this.setPart(this.jawOf(im) === 1 ? 'lower' : 'upper');
  }

  /**
   * Snaps the model square onto the occlusal plane of the jaw that is showing: the lower jaw from
   * above, the upper from below. Choosing the other jaw from there shows that one the same way.
   */
  lookOcclusal(): void {
    if (this.part === 'all' || !this.jaws.plane) return;
    this.along = 'occlusal';
    this.aim();
    this.jawsMoved();
  }

  /** Points the camera for the snapped view in use: along a path of draw, or square onto the occlusal plane. */
  private aim(): void {
    const v = this.volume;
    const snap = this.along;
    if (!v || !snap) return;
    if (snap === 'occlusal') {
      const plane = this.jaws.plane;
      if (!plane || this.part === 'all') return;
      // The lower jaw is looked at from above, the upper from below, wide enough for the whole arch.
      this.lookFrom(scale(plane.normal, this.part === 'lower' ? 1 : -1), plane.point, OCCLUSAL_MM, false);
      return;
    }
    // For the implant's own jaw the camera sits out along the path, looking back down it. For the
    // opposing jaw it sits behind the implant, looking out along the path at the teeth it meets.
    const own = this.jawOf(snap) === 1 ? 'lower' : 'upper';
    this.lookFrom(scale(this.host.pathOf(snap), this.part === 'all' || this.part === own ? 1 : -1), snap.top, 150, true);
  }

  /**
   * Puts the camera out from a place in a given direction (both in block space), looking back at
   * it. `closer` keeps the camera where it is if it is already nearer than the distance given.
   */
  private lookFrom(direction: Vec3, at: Vec3, distance: number, closer: boolean): void {
    const v = this.volume!;
    const toPatient = (b: Vec3): Vec3 => add(add(scale(this.axes[0], b[0]), this.axes[1], b[1]), this.axes[2], b[2]);
    const out = unit(toPatient(direction));
    // Straight up or down has no "level", so stop just short.
    this.pitch = clamp((Math.asin(clamp(out[2], -1, 1)) * 180) / Math.PI, -89.5, 89.5);
    this.yaw = (Math.atan2(out[0], -out[1]) * 180) / Math.PI;
    this.roll = 0;
    if (Math.abs(out[2]) > 0.7) {
      // Seen from above or below, keep the picture the way the S and I buttons show it, with the
      // patient's left on the right of the screen, whichever way the line of sight leans.
      const now = this.frame();
      const want = unit(add([1, 0, 0], now.forward, -now.forward[0]));
      this.roll = (Math.atan2(dot(want, now.up), dot(want, now.right)) * 180) / Math.PI;
    }
    this.target = toPatient(add(at, scale(v.sizeMm, 0.5), -1));
    this.distance = closer ? Math.min(this.distance, distance) : distance;
    this.stale = true;
  }

  /** Turns on or off the mode in which painting on the model moves or removes what is painted. */
  setFixing(on: boolean): void {
    on = on && this.part !== 'all' && this.jaws.ready;
    if (on === this.fixing) return;
    this.fixing = on;
    this.stroke = null;
    if (!on) this.jaws.discard();
    this.jawsMoved();
  }

  /** Takes back the last stroke or the last change applied. False when adjusting is off or there is nothing to take back. */
  undoFix(): boolean {
    return this.fixing && this.jaws.undo();
  }

  /** Does what was painted: the red part leaves this jaw. False when there is nothing ready to apply. */
  applyPaint(): boolean {
    return this.fixing && this.jaws.apply(this.paintTo());
  }

  /** Esc while adjusting: first drops paint that has not been applied, then leaves adjusting. True if it did either. */
  escape(): boolean {
    if (!this.fixing) return false;
    if (this.jaws.painted) this.jaws.discard();
    else this.setFixing(false);
    return true;
  }

  /**
   * The painted voxels a rubbing-out stroke passes over: every one that is drawn under the brush
   * on screen, however deep it lies, so that no paint is left behind where the brush has been.
   */
  private paintUnder(stroke: [number, number][]): Int32Array {
    const v = this.volume;
    if (!v) return new Int32Array(0);
    const mm = v.voxelMm;
    const [ni, nj] = v.dims;
    const c = this.camera();
    const aspect = this.rect.w / this.rect.h;
    const r = this.brush + 1;
    // Places along the stroke close enough together that their circles cover it.
    const points: [number, number][] = [stroke[0]];
    for (let q = 1; q < stroke.length; q++) {
      const [x0, y0] = points[points.length - 1];
      const [x1, y1] = stroke[q];
      const n = Math.floor(Math.hypot(x1 - x0, y1 - y0) / Math.max(1.5, r / 3));
      for (let e = 1; e <= n; e++) points.push([x0 + ((x1 - x0) * e) / n, y0 + ((y1 - y0) * e) / n]);
    }
    const out: number[] = [];
    for (const p of this.jaws.paintedVoxels()) {
      const i = p % ni;
      const j = Math.floor(p / ni) % nj;
      const k = Math.floor(p / (ni * nj));
      const rel: Vec3 = [(i + 0.5) * mm[0] - c.eye[0], (j + 0.5) * mm[1] - c.eye[1], (k + 0.5) * mm[2] - c.eye[2]];
      const z = dot(rel, c.forward);
      if (z <= 1) continue;
      const x = ((dot(rel, c.right) / (z * TAN_HALF * aspect) + 1) / 2) * this.rect.w;
      const y = ((1 - dot(rel, c.up) / (z * TAN_HALF)) / 2) * this.rect.h;
      for (const [px, py] of points) {
        if ((x - px) * (x - px) + (y - py) * (y - py) <= r * r) {
          out.push(p);
          break;
        }
      }
    }
    return Int32Array.from(out);
  }

  /** True when the surface under a point of the view is painted and waiting. */
  private onPaint(x: number, y: number): boolean {
    const v = this.volume;
    const hit = v && this.jaws.painted ? this.pick(x, y) : null;
    if (!v || !hit) return false;
    const mm = v.voxelMm;
    return this.jaws.isPainted(Math.floor(hit[0] / mm[0]) + v.dims[0] * (Math.floor(hit[1] / mm[1]) + v.dims[1] * Math.floor(hit[2] / mm[2])));
  }

  /** What painted bone is to join: the other jaw, or nothing. */
  private paintTo(): 1 | 2 | 4 {
    return this.actionSelect.value === 'remove' ? 4 : this.part === 'lower' ? 2 : 1;
  }

  /**
   * Turns a stroke on the picture into the voxels it paints. The brush is the circle on screen,
   * pushed into the model: it takes everything of the jaw on show that lies under the circle,
   * from the surface under the pointer to a depth equal to the circle's width. So a small brush
   * trims a thin layer and a large one takes more, and nothing outside the circle is touched.
   */
  private voxelsUnder(stroke: [number, number][]): Int32Array {
    const v = this.volume;
    if (!v || this.part === 'all') return new Int32Array(0);
    const showing = this.part === 'lower' ? 1 : 2;
    const mm = v.voxelMm;
    const [ni, nj] = v.dims;
    const c = this.camera();
    const r = this.brush;
    // Places along the stroke, half a brush apart.
    const points: [number, number][] = [stroke[0]];
    const gap = Math.max(2, r / 2);
    for (let q = 1; q < stroke.length; q++) {
      const [x0, y0] = points[points.length - 1];
      const [x1, y1] = stroke[q];
      const n = Math.floor(Math.hypot(x1 - x0, y1 - y0) / gap);
      for (let e = 1; e <= n; e++) points.push([x0 + ((x1 - x0) * e) / n, y0 + ((y1 - y0) * e) / n]);
    }
    // Where the middle of the brush misses (a thin strand, an edge), a few places round it are tried.
    const probes: [number, number][] = [[0, 0]];
    for (const f of [0.5, 0.9]) for (let a = 0; a < 4; a++) probes.push([Math.cos((a * Math.PI) / 2) * r * f, Math.sin((a * Math.PI) / 2) * r * f]);
    const scratch = this.painting?.length === v.data.length ? this.painting : (this.painting = new Uint8Array(v.data.length));
    const out: number[] = [];
    for (const [px, py] of points.slice(0, PAINT_MOST)) {
      let hit: Vec3 | null = null;
      for (const [ox, oy] of probes) if ((hit = this.pick(px + ox, py + oy))) break;
      if (!hit) continue;
      const { origin, dir } = this.ray(px, py);
      // The brush's size in the scan at the depth of what it touches, and how far along the line
      // of sight it reaches: from just in front of the surface to one brush-width behind it.
      const R = Math.max(0.75 * Math.min(...mm), r * ((2 * dot(add(hit, c.eye, -1), c.forward) * TAN_HALF) / this.rect.h));
      const t0 = dot(add(hit, origin, -1), dir);
      const from = t0 - Math.min(R, 1.5);
      const to = t0 + 2 * R;
      const lo = [0, 1, 2].map((a) => Math.max(0, Math.floor((Math.min(origin[a] + dir[a] * from, origin[a] + dir[a] * to) - R) / mm[a])));
      const hi = [0, 1, 2].map((a) => Math.min(v.dims[a] - 1, Math.floor((Math.max(origin[a] + dir[a] * from, origin[a] + dir[a] * to) + R) / mm[a])));
      for (let k = lo[2]; k <= hi[2]; k++) {
        for (let j = lo[1]; j <= hi[1]; j++) {
          for (let i = lo[0]; i <= hi[0]; i++) {
            const dx = (i + 0.5) * mm[0] - origin[0];
            const dy = (j + 0.5) * mm[1] - origin[1];
            const dz = (k + 0.5) * mm[2] - origin[2];
            const t = dx * dir[0] + dy * dir[1] + dz * dir[2];
            if (t < from || t > to || dx * dx + dy * dy + dz * dz - t * t > R * R) continue;
            const p = i + ni * (j + nj * k);
            if (scratch[p] || this.jaws.partAt(i, j, k) !== showing) continue;
            scratch[p] = 1;
            out.push(p);
          }
        }
      }
    }
    for (const p of out) scratch[p] = 0;
    return Int32Array.from(out);
  }

  /** Puts the right copy of the scan on the graphics card, and the controls in step with it. */
  private jawsMoved(): void {
    const v = this.volume;
    if (v) {
      const data = this.jaws.only(this.part);
      if (data !== this.shown) {
        this.shown = data;
        this.renderer.setVolume(data ? { ...v, data } : v);
        this.stale = true;
      }
      // What the paint would take away is shown in red until it is applied or dropped.
      const going = this.fixing && this.part !== 'all' ? this.jaws.going() : null;
      if ((going?.mask ?? null) !== this.tinted) {
        this.tinted = going?.mask ?? null;
        this.renderer.setTint(this.tinted);
        this.stale = true;
      }
    }
    this.controls();
    this.host.jawsChanged();
    this.host.invalidate();
  }

  private controls(): void {
    const ready = this.part !== 'all' && this.jaws.ready;
    this.fixButton.hidden = !ready;
    const plane = this.jaws.plane;
    this.occlusalButton.hidden = !ready || !plane;
    this.occlusalButton.setAttribute('aria-pressed', String(this.along === 'occlusal'));
    this.occlusalButton.title = plane?.teeth === false
      ? 'Look square onto the occlusal plane of this jaw. No teeth of both jaws were found meeting, so the plane is an estimate: the middle of the gap between the jaws.'
      : 'Look square onto the occlusal plane of this jaw: the flat surface that best fits where the teeth meet';
    this.fixButton.setAttribute('aria-pressed', String(this.fixing));
    for (const b of this.partButtons.querySelectorAll<HTMLElement>('button')) b.setAttribute('aria-pressed', String(b.dataset.part === this.part));
    this.undoButton.hidden = !(this.fixing && this.jaws.corrections > 0);
    this.el.classList.toggle('fixing', this.fixing);
    this.adjustBar.hidden = !this.fixing;
    const going = this.fixing && this.part !== 'all' ? this.jaws.going() : null;
    const removing = this.actionSelect.value === 'remove';
    this.applyButton.hidden = !this.jaws.painted;
    this.applyButton.disabled = !going || !going.count;
    this.adjustNote.textContent = !going || !going.count
      ? 'Right-drag to paint what does not belong'
      : going.mm3 < 0.5
          ? 'Nothing there to take'
          : `The red part (${going.mm3 < 100 ? going.mm3.toFixed(0) + ' mm³' : (going.mm3 / 1000).toFixed(1) + ' cm³'}) will be ${removing ? 'removed' : 'moved'}  ·  start on red to rub out`;
  }

  // ---- camera ---------------------------------------------------------------------------

  /** Patient-space vector expressed along the block's own axes. */
  private toBlock(v: Vec3): Vec3 {
    return [dot(v, this.axes[0]), dot(v, this.axes[1]), dot(v, this.axes[2])];
  }

  /** Camera position and unit axes in the block's millimetre space. */
  private camera(): { eye: Vec3; right: Vec3; up: Vec3; forward: Vec3 } {
    const { out, right, up, forward } = this.frame();
    const centre = scale(this.volume!.sizeMm, 0.5);
    const eye = add(centre, this.toBlock(add(this.target, out, this.distance)));
    return { eye, right: this.toBlock(right), up: this.toBlock(up), forward: this.toBlock(forward) };
  }

  /** The camera's unit axes in patient space, and the direction from what it looks at to itself. */
  private frame(): { out: Vec3; right: Vec3; up: Vec3; forward: Vec3 } {
    const y = (this.yaw * Math.PI) / 180;
    const p = (this.pitch * Math.PI) / 180;
    // Yaw 0 puts the camera in front of the face (patient anterior is -y), looking back at it.
    const out: Vec3 = [Math.sin(y) * Math.cos(p), -Math.cos(y) * Math.cos(p), Math.sin(p)];
    const forward = scale(out, -1);
    // The level direction across the picture depends on yaw alone, so the camera can be carried
    // right over the top of the head or under the chin and round the other side without a jump.
    const level: Vec3 = [Math.cos(y), Math.sin(y), 0];
    const upright = cross(level, forward);
    // Roll turns the picture about the line of sight. It is zero except after looking down a path.
    const r = (this.roll * Math.PI) / 180;
    const right = add(scale(level, Math.cos(r)), upright, Math.sin(r));
    const up = add(scale(upright, Math.cos(r)), level, -Math.sin(r));
    return { out, right, up, forward };
  }

  /** The style's opacity ramp, colour and mode, with the user's level adjustment applied. */
  private look(): Pick<View3D, 'lo' | 'hi' | 'color' | 'mode'> {
    const l = this.volume!.levels;
    const s = this.shift;
    switch (this.style) {
      case 'skin':
        return { lo: l.skin - 0.02 + s, hi: l.skin + 0.03 + s, color: [0.87, 0.72, 0.63], mode: 0 };
      case 'dense': {
        // Just under the densest half percent of tissue: enamel, metal and the thickest cortex.
        const lo = l.dense - 0.04 + s;
        return { lo, hi: lo + 0.06, color: [0.95, 0.95, 0.92], mode: 0 };
      }
      case 'xray':
        // Brightest-value projection: start a little under bone so soft tissue stays dark.
        return { lo: l.bone - 0.1 + s, hi: 0.98 + s, color: [1, 1, 1], mode: 1 };
      default:
        return { lo: l.bone - 0.02 + s, hi: l.bone + 0.05 + s, color: [0.93, 0.89, 0.8], mode: 0 };
    }
  }

  /** The ray through a point of the view (CSS pixels), in the block's millimetre space. */
  private ray(x: number, y: number): { origin: Vec3; dir: Vec3 } {
    const c = this.camera();
    const nx = (x / this.rect.w) * 2 - 1;
    const ny = 1 - (y / this.rect.h) * 2;
    const aspect = this.rect.w / this.rect.h;
    return { origin: c.eye, dir: unit(add(add(c.forward, c.right, nx * TAN_HALF * aspect), c.up, ny * TAN_HALF)) };
  }

  /** Where the line of sight through a point of the view meets the plane of the picture through a place. */
  private onPicture(x: number, y: number, through: Vec3): Vec3 {
    const { origin, dir } = this.ray(x, y);
    const n = this.camera().forward;
    return add(origin, dir, dot(add(through, origin, -1), n) / dot(dir, n));
  }

  /** The implant under a point of the view, and whether the point is on its tip handle or its body. */
  private implantAt(x: number, y: number): { implant: Implant; part: 'body' | 'tip'; handle: [number, number]; chosen: boolean } | null {
    for (const m of this.onModel) {
      if (m.tip && Math.hypot(x - m.tip[0], y - m.tip[1]) <= HANDLE_PX) return { implant: m.implant, part: 'tip', handle: m.tip, chosen: m.chosen };
    }
    for (const m of this.onModel) {
      let inside = false;
      for (let a = 0, b = m.body.length - 1; a < m.body.length; b = a++) {
        const [xa, ya] = m.body[a];
        const [xb, yb] = m.body[b];
        if (ya > y !== yb > y && x < ((xb - xa) * (y - ya)) / (yb - ya) + xa) inside = !inside;
      }
      if (inside) return { implant: m.implant, part: 'body', handle: [x, y], chosen: m.chosen };
    }
    return null;
  }

  /** First point along a ray where the scan reaches the level being shown, or null. */
  private pick(x: number, y: number): Vec3 | null {
    const v = this.volume!;
    const { origin, dir } = this.ray(x, y);
    const look = this.look();
    const level = ((look.lo + look.hi) / 2) * 255;
    let near = 0;
    let far = Infinity;
    for (let a = 0; a < 3; a++) {
      const t0 = (0 - origin[a]) / dir[a];
      const t1 = (v.sizeMm[a] - origin[a]) / dir[a];
      near = Math.max(near, Math.min(t0, t1));
      far = Math.min(far, Math.max(t0, t1));
    }
    const step = Math.min(...v.voxelMm) * 0.5;
    const [ni, nj, nk] = v.dims;
    // What is on screen: with one jaw shown, a click goes through where the other was.
    const data = this.shown ?? v.data;
    let best = -1;
    let bestAt: Vec3 | null = null;
    for (let t = near; t < far; t += step) {
      const p = add(origin, dir, t);
      const i = Math.floor(p[0] / v.voxelMm[0]);
      const j = Math.floor(p[1] / v.voxelMm[1]);
      const k = Math.floor(p[2] / v.voxelMm[2]);
      if (i < 0 || j < 0 || k < 0 || i >= ni || j >= nj || k >= nk) continue;
      const value = data[i + ni * (j + nj * k)];
      if (look.mode === 0) {
        if (value >= level) return p;
      } else if (value > best) {
        // In the X-ray style the picture shows the brightest point on each ray.
        best = value;
        bestAt = p;
      }
    }
    return look.mode === 1 && best >= look.lo * 255 ? bestAt : null;
  }

  /**
   * True when there is bone between a place in the scan and the viewer. It walks from the place
   * towards the eye through the reduced copy of the scan the model is drawn from, which is a
   * few thousand look-ups for a whole implant.
   */
  private behindBone(from: Vec3, eye: Vec3): boolean {
    const v = this.volume!;
    const level = (v.levels.bone + 0.015) * 255;
    const dir = unit(add(eye, from, -1));
    const step = Math.min(...v.voxelMm);
    const [ni, nj, nk] = v.dims;
    const data = this.shown ?? v.data;
    for (let t = step; t < 80; t += step) {
      const i = Math.floor((from[0] + dir[0] * t) / v.voxelMm[0]);
      const j = Math.floor((from[1] + dir[1] * t) / v.voxelMm[1]);
      const k = Math.floor((from[2] + dir[2] * t) / v.voxelMm[2]);
      // Past the edge of the scan there is nothing more in the way.
      if (i < 0 || j < 0 || k < 0 || i >= ni || j >= nj || k >= nk) return false;
      if (data[i + ni * (j + nj * k)] >= level) return true;
    }
    return false;
  }

  // ---- input ----------------------------------------------------------------------------

  private changed(): void {
    this.stale = true;
    this.host.invalidate();
  }

  /** Marks the view as in motion: it is drawn coarser until the movement stops. */
  private nudge(): void {
    this.moving = true;
    this.stale = true;
    if (this.settle !== null) clearTimeout(this.settle);
    this.settle = window.setTimeout(() => {
      this.settle = null;
      this.moving = false;
      this.changed();
    }, 180);
    this.host.invalidate();
  }

  private zoomBy(factor: number): void {
    this.distance = clamp(this.distance / factor, this.home * 0.12, this.home * 3);
    this.nudge();
  }

  private panBy(dx: number, dy: number): void {
    // Move the target so the model follows the pointer at the depth of the target.
    const mmPerPx = (2 * this.distance * TAN_HALF) / this.rect.h;
    const { right, up } = this.frame();
    this.target = add(add(this.target, right, -dx * mmPerPx), up, dy * mmPerPx);
    this.nudge();
  }

  private local(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private bind(): void {
    const e = this.el;
    const onControl = (ev: Event) => !!(ev.target as HTMLElement).closest?.('.pane-tools, .pane-views, .pane-adjust');

    e.addEventListener('pointerdown', (ev) => {
      if (!this.volume || onControl(ev)) return;
      e.setPointerCapture(ev.pointerId);
      const [x, y] = this.local(ev);
      this.pointers.set(ev.pointerId, { x, y });
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.drag = null;
        this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
        return;
      }
      if (this.pointers.size > 2) return;
      const tool = this.host.tool();
      let mode: Mode = tool === 'pan' ? 'pan' : tool === 'zoom' ? 'zoom' : tool === 'window' ? 'level' : 'rotate';
      if (ev.button === 1 || ev.shiftKey) mode = 'pan';
      else if (this.fixing && this.part !== 'all' && this.jaws.ready && (ev.button === 2 || (ev.button === 0 && ev.altKey))) mode = 'paint';
      else if (ev.button === 2) mode = 'level';
      else if (ev.ctrlKey || ev.metaKey) mode = 'zoom';
      // A press on an implant takes hold of it; anywhere else it turns the model as before.
      const on = mode === 'rotate' && ev.button === 0 && !this.fixing && this.host.implantsLoose() ? this.implantAt(x, y) : null;
      if (on && this.host.implantGrab(on.implant.id, on.part)) {
        mode = 'implant';
        this.held = { part: on.part, top: [...on.implant.top], from: on.part === 'tip' ? tipOf(on.implant) : [...on.implant.top], anchor: [x, y], handle: on.handle, moving: false, menu: on.chosen && on.part === 'body' ? on.implant.id : null };
      }
      if (mode === 'paint') {
        // A stroke that starts on paint rubs paint out; one that starts anywhere else paints.
        this.rubbing = this.onPaint(x, y);
        this.stroke = [[x, y]];
      }
      this.drag = { mode, x, y, travelled: 0 };
      ev.preventDefault();
    });

    e.addEventListener('pointermove', (ev) => {
      if (!this.volume) return;
      const [x, y] = this.local(ev);
      const known = this.pointers.get(ev.pointerId);
      if (known) {
        known.x = x;
        known.y = y;
      }
      if (this.pinch && this.pointers.size >= 2) {
        const [a, b] = [...this.pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        this.panBy(mx - this.pinch.mx, my - this.pinch.my);
        if (this.pinch.dist > 0) this.zoomBy(dist / this.pinch.dist);
        this.pinch = { dist, mx, my };
        return;
      }
      const d = this.drag;
      if (!d && this.volume && this.host.aiming()) {
        const hit = this.pick(x, y);
        if (hit) this.host.aimMm(hit);
      }
      if (this.fixing) {
        // The brush is drawn round the pointer, and the stroke under it while painting.
        this.hoverAt = (ev.target as HTMLElement).closest?.('.pane-tools, .pane-views, .pane-adjust') ? null : [x, y];
        // Over paint, the brush shows that it will rub out.
        if (!d) this.overPaint = this.hoverAt !== null && this.jaws.painted && this.onPaint(x, y);
        if (d?.mode === 'paint' && this.stroke) {
          const last = this.stroke[this.stroke.length - 1];
          if (Math.hypot(x - last[0], y - last[1]) >= 2) this.stroke.push([x, y]);
        }
        this.host.invalidate();
        if (d?.mode === 'paint') return;
      }
      if (!d) {
        const on = !this.fixing && this.host.implantsLoose() && !(ev.target as HTMLElement).closest?.('.pane-tools, .pane-views, .pane-adjust') ? this.implantAt(x, y) : null;
        const cursor = on ? (on.part === 'tip' ? TURN_CURSOR : 'move') : '';
        if (e.style.cursor !== cursor) e.style.cursor = cursor;
      }
      if (!d || !known) return;
      const h = this.held;
      if (d.mode === 'implant' && h) {
        if (!h.moving) {
          // A click to select it, even with an unsteady hand, leaves it exactly where it was.
          const far = Math.hypot(x - h.anchor[0], y - h.anchor[1]);
          if (far < DRAG_PX) return;
          h.moving = true;
          h.anchor = [h.anchor[0] + ((x - h.anchor[0]) * DRAG_PX) / far, h.anchor[1] + ((y - h.anchor[1]) * DRAG_PX) / far];
        }
        // The held part follows the pointer across the picture, at the depth it started at.
        const to = this.onPicture(h.handle[0] + x - h.anchor[0], h.handle[1] + y - h.anchor[1], h.from);
        if (h.part === 'body') {
          const start = this.onPicture(h.handle[0], h.handle[1], h.from);
          this.host.implantSlide(add(h.top, add(to, start, -1)));
          this.host.tag(this.rect.x + x, this.rect.y + y, 'Move');
        } else this.host.tag(this.rect.x + x, this.rect.y + y, `Tilt ${Math.round(this.host.implantTurn(to))}°`);
        return;
      }
      const dx = x - d.x;
      const dy = y - d.y;
      d.x = x;
      d.y = y;
      d.travelled += Math.hypot(dx, dy);
      if (d.mode === 'rotate') {
        // Turned by hand, the view is no longer a snapped one.
        if (this.along) {
          this.along = null;
          this.controls();
        }
        // With the picture rolled, the drag is read the way it looks on screen.
        const r = (this.roll * Math.PI) / 180;
        // Past the top or the bottom the model is seen upside down, and a sideways drag is read
        // the other way so that it still follows the pointer.
        const over = Math.cos((this.pitch * Math.PI) / 180) < 0 ? -1 : 1;
        this.yaw -= (dx * Math.cos(r) + dy * Math.sin(r)) * 0.4 * over;
        // There is no stop: it keeps turning as far as it is dragged.
        this.pitch = ((((this.pitch + (dy * Math.cos(r) - dx * Math.sin(r)) * 0.4 + 180) % 360) + 360) % 360) - 180;
        this.nudge();
      } else if (d.mode === 'pan') this.panBy(dx, dy);
      else if (d.mode === 'zoom') this.zoomBy(Math.exp(-dy * 0.01));
      else {
        this.shift = clamp(this.shift + dy * 0.0012, -0.3, 0.5);
        const look = this.look();
        this.host.tag(this.rect.x + x, this.rect.y + y, `Level ${unitToValue((look.lo + look.hi) / 2)}`);
        this.nudge();
      }
    });

    const end = (ev: PointerEvent) => {
      const d = this.drag;
      this.pointers.delete(ev.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      this.drag = null;
      if (this.held) {
        const h = this.held;
        this.held = null;
        this.host.implantDrop();
        // A click, not a drag, on the selected implant opens its menu.
        if (!h.moving && h.menu !== null && ev.type === 'pointerup') this.host.implantMenu(h.menu, this.rect.x + h.anchor[0], this.rect.y + h.anchor[1]);
      }
      this.host.tag(0, 0, null);
      // A press without movement is a click on the model: take the slice views there.
      if (d && d.mode === 'rotate' && d.travelled < 4 && ev.type === 'pointerup' && this.volume) {
        // While adjusting, a click is one dab of the brush.
        if (this.fixing && this.part !== 'all' && this.host.tool() === 'crosshair' && !this.host.aiming()) {
          // A click is one dab of the brush: on paint it rubs the paint out, anywhere else it paints.
          if (this.onPaint(d.x, d.y)) this.jaws.erase(this.paintUnder([[d.x, d.y]]));
          else this.jaws.paint(this.voxelsUnder([[d.x, d.y]]));
        }
        else {
          const hit = this.pick(d.x, d.y);
          if (hit) this.host.navigateMm(hit);
        }
      }
      if (d && d.mode === 'paint' && this.stroke) {
        if (ev.type === 'pointerup') {
          if (this.rubbing) this.jaws.erase(this.paintUnder(this.stroke));
          else this.jaws.paint(this.voxelsUnder(this.stroke));
        }
        this.stroke = null;
        this.rubbing = false;
        this.host.invalidate();
      }
    };
    e.addEventListener('pointerleave', () => {
      if (!this.hoverAt) return;
      this.hoverAt = null;
      this.host.invalidate();
    });
    e.addEventListener('pointerup', end);
    e.addEventListener('pointercancel', end);

    e.addEventListener(
      'wheel',
      (ev) => {
        if (!this.volume) return;
        ev.preventDefault();
        const px = ev.deltaMode === 1 ? ev.deltaY * 33 : ev.deltaMode === 2 ? ev.deltaY * 400 : ev.deltaY;
        this.zoomBy(Math.exp(-clamp(px, -40, 40) * 0.01));
      },
      { passive: false },
    );
    e.addEventListener('dblclick', (ev) => {
      if (this.volume && !onControl(ev)) this.host.toggleMaximise();
    });
    e.addEventListener('contextmenu', (ev) => ev.preventDefault());
  }

  // ---- drawing --------------------------------------------------------------------------

  /**
   * Redraws the off-screen picture if the view changed, and returns the canvas rectangle
   * (device pixels) to copy it into, or null when the view is hidden.
   */
  prepare(dpr: number): { x: number; y: number; w: number; h: number } | null {
    const v = this.volume;
    if (!v || this.rect.w < 2 || this.rect.h < 2) return null;
    const x = Math.round(this.rect.x * dpr);
    const y = Math.round(this.rect.y * dpr);
    const w = Math.round((this.rect.x + this.rect.w) * dpr) - x;
    const h = Math.round((this.rect.y + this.rect.h) * dpr) - y;
    // While moving: half the pixels each way and longer steps. At rest: full detail.
    const q = this.moving ? 0.5 : 1;
    const rw = Math.max(1, Math.round(w * q));
    const rh = Math.max(1, Math.round(h * q));
    if (this.stale || rw !== this.drawn.w || rh !== this.drawn.h) {
      const c = this.camera();
      const aspect = rw / rh;
      this.renderer.render(
        {
          eye: c.eye,
          right: scale(c.right, TAN_HALF * aspect),
          up: scale(c.up, TAN_HALF),
          forward: c.forward,
          ...this.look(),
          stepMm: Math.min(...v.voxelMm) * (this.moving ? 1.4 : 0.6),
        },
        rw,
        rh,
      );
      this.stale = false;
      this.drawn = { w: rw, h: rh };
    }
    return { x, y, w, h };
  }

  /** Copies the picture to the canvas; call after the slice views have been drawn. */
  blit(rect: { x: number; y: number; w: number; h: number }, canvasHeight: number): void {
    this.renderer.blit(rect.x, rect.y, rect.w, rect.h, canvasHeight);
  }

  /** Title, and a marker where the slice crosshair sits in the 3D view. */
  overlay(ctx: CanvasRenderingContext2D, dpr: number): void {
    const name = this.part === 'lower' ? 'Lower jaw' : 'Upper jaw';
    const title = !this.volume
      ? '3D  ·  preparing…'
      : this.part === 'all'
        ? '3D'
        : !this.jaws.ready
          ? '3D  ·  separating the jaws…'
          : `3D  ·  ${name}${this.along === 'occlusal' ? (this.jaws.plane?.teeth === false ? '  ·  occlusal view, plane estimated' : '  ·  occlusal view') : ''}`;
    if (this.title.textContent !== title) this.title.textContent = title;
    const can = !!this.volume && this.host.hasJaws();
    if (this.partButtons.hidden === can) this.partButtons.hidden = !can;
    // The jaws are separated in the background soon after the 3D view first shows, so that the
    // first press of Upper or Lower is as quick as the rest.
    if (can && !this.jaws.started && this.warm === null && this.rect.w >= 2) {
      this.warm = window.setTimeout(() => {
        this.warm = null;
        if (this.volume && !this.jaws.started) this.separate();
      }, 400);
    }
    this.onModel = [];
    if (!this.volume || this.rect.w < 2 || this.rect.h < 2) return;
    const c = this.camera();
    const rel = add(this.host.crosshairMm(), c.eye, -1);
    const depth = dot(rel, c.forward);
    if (depth <= 1) return;
    const aspect = this.rect.w / this.rect.h;
    const sx = ((dot(rel, c.right) / (depth * TAN_HALF * aspect) + 1) / 2) * this.rect.w;
    const sy = ((1 - dot(rel, c.up) / (depth * TAN_HALF)) / 2) * this.rect.h;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, this.rect.x * dpr, this.rect.y * dpr);
    ctx.beginPath();
    ctx.rect(0, 0, this.rect.w, this.rect.h);
    ctx.clip();
    // A cut's ends, joined by its line.
    const project = (mm: Vec3): [number, number] | null => {
      const r = add(mm, c.eye, -1);
      const z = dot(r, c.forward);
      if (z <= 1) return null;
      return [((dot(r, c.right) / (z * TAN_HALF * aspect) + 1) / 2) * this.rect.w, ((1 - dot(r, c.up) / (z * TAN_HALF)) / 2) * this.rect.h];
    };
    const marks = this.host.cutMarks().map(project).filter((m): m is [number, number] => m !== null);
    if (marks.length === 2) {
      for (const [color, width] of [['rgba(0,0,0,0.6)', 4], ['#ffa94d', 2]] as const) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(marks[0][0], marks[0][1]);
        ctx.lineTo(marks[1][0], marks[1][1]);
        ctx.stroke();
      }
    }
    // Implants are drawn over the model, so they show even where bone is in front of them.
    const showing = this.part !== 'all' && this.jaws.ready ? (this.part === 'lower' ? 1 : 2) : 0;
    let elsewhere = 0;
    for (const im of this.host.implants()) {
      // With one jaw showing, the implants in the other are hidden with it, except the selected
      // one (its path of draw is then seen against this jaw) and unless all are asked for.
      if (showing && !im.chosen && this.jawOf(im.implant) !== showing) {
        elsewhere++;
        if (!this.others) continue;
      }
      const body = drawImplant3D(ctx, project, c.eye, im.implant, im.abutment, im.chosen, (p) => this.behindBone(p, c.eye));
      if (!body) continue;
      // The selected implant carries the round handle at its tip that tilts it, as on the slices.
      // Seen end on, the handle would only cover the place the path comes out, so it is left off.
      const top = project(im.implant.top);
      const end = im.chosen && !this.host.aiming() ? project(tipOf(im.implant)) : null;
      const tip = end && top && Math.hypot(end[0] - top[0], end[1] - top[1]) > HANDLE_PX * 1.5 ? end : null;
      if (tip) Implants.drawHandle(ctx, tip[0], tip[1]);
      this.onModel.push({ implant: im.implant, body, tip, chosen: im.chosen });
      // Its short label, on the implant itself: nothing beside it to cover the bone.
      const mid = project(add(im.implant.top, im.implant.dir, im.implant.length * 0.45));
      if (mid) {
        ctx.font = '700 11px system-ui, -apple-system, "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(40, 8, 26, 0.9)';
        ctx.strokeText(im.text, mid[0], mid[1] + 0.5);
        ctx.fillStyle = '#fff';
        ctx.fillText(im.text, mid[0], mid[1] + 0.5);
      }
    }
    // The toggle is offered only when there is an implant it would bring back.
    if (this.othersButton.hidden !== (elsewhere === 0)) this.othersButton.hidden = elsewhere === 0;
    if (this.fixing) {
      // The stroke being painted, and the brush round the pointer.
      if (this.stroke) {
        ctx.strokeStyle = this.rubbing ? 'rgba(235, 240, 245, 0.45)' : 'rgba(255, 170, 60, 0.4)';
        ctx.lineWidth = this.brush * 2;
        ctx.lineCap = ctx.lineJoin = 'round';
        ctx.beginPath();
        this.stroke.forEach(([x, y], q) => (q ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        if (this.stroke.length === 1) ctx.lineTo(this.stroke[0][0] + 0.01, this.stroke[0][1]);
        ctx.stroke();
      }
      if (this.hoverAt) {
        // An orange ring paints; a white dashed one rubs paint out.
        const rub = this.stroke ? this.rubbing : this.overPaint;
        ctx.strokeStyle = rub ? 'rgba(245, 248, 250, 0.95)' : 'rgba(255, 190, 90, 0.95)';
        ctx.setLineDash(rub ? [4, 3] : []);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(this.hoverAt[0], this.hoverAt[1], this.brush, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    for (const m of marks) {
      ctx.beginPath();
      ctx.arc(m[0], m[1], 5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffa94d';
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    for (const [color, width] of [['rgba(0,0,0,0.6)', 3.5], [COLOR, 1.5]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.arc(sx, sy, 7, 0, Math.PI * 2);
      ctx.moveTo(sx - 16, sy);
      ctx.lineTo(sx - 7, sy);
      ctx.moveTo(sx + 7, sy);
      ctx.lineTo(sx + 16, sy);
      ctx.moveTo(sx, sy - 16);
      ctx.lineTo(sx, sy - 7);
      ctx.moveTo(sx, sy + 7);
      ctx.lineTo(sx, sy + 16);
      ctx.stroke();
    }
    ctx.restore();
  }
}
