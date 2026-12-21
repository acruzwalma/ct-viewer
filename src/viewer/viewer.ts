// The three linked views: layout, slice positions, zoom/pan, brightness/contrast, and
// every pointer, wheel and touch interaction.

import {
  extractSlice, fullBounds, panePlanes, voxelToPatient, voxelValue,
  type Bounds, type PaneKind, type PanePlane, type Vec3, type Volume,
} from '../volume';
import { buildPanorama, type Panorama, type SlabPreset } from '../pano';
import { Measurements, type MeasureKind, type MeasureSummary, type PaneView } from './measure';
import { Pane3D } from './pane3d';
import { PanoPane } from './panoPane';
import { SliceRenderer, type PaneDraw } from './renderer';
import { buildVolume3D, VolumeRenderer, type Volume3D } from './volume3d';

export type Tool = 'crosshair' | 'scroll' | 'window' | 'pan' | 'zoom' | MeasureKind;
export type Layout = 'focus' | 'row';

export interface ViewerEvents {
  onWindow(center: number, width: number): void;
  onTool(tool: Tool): void;
  onLayout(layout: Layout): void;
  onMeasurements(list: MeasureSummary[]): void;
  onPanoramic(on: boolean): void;
  on3D(on: boolean): void;
}

const COLORS: Record<PaneKind, string> = {
  axial: '#ff6b6b',
  coronal: '#51cf66',
  sagittal: '#fcc419',
};
const TITLES: Record<PaneKind, string> = { axial: 'Axial', coronal: 'Coronal', sagittal: 'Sagittal' };
const KINDS: PaneKind[] = ['axial', 'coronal', 'sagittal'];
const AXIS_NAMES = ['x', 'y', 'z'];

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 40;
/** Width kept clear on the right of each view for its slice slider. */
const GUTTER = 22;
/** Share of the view the anatomy fills at 1x zoom. */
const FIT = 0.96;
const LONG_PRESS_MS = 450;

const ICON_EXPAND = '<svg viewBox="0 0 24 24"><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/></svg>';
const ICON_RESTORE = '<svg viewBox="0 0 24 24"><path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5"/></svg>';
const ICON_RESET = '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4v5h5"/></svg>';

interface Pane {
  kind: PaneKind;
  plane: PanePlane | null;
  el: HTMLElement;
  title: HTMLElement;
  readout: HTMLElement;
  edge: HTMLElement[];
  slider: HTMLElement;
  thumb: HTMLElement;
  enlargeBtn: HTMLButtonElement;
  /** Zoom relative to "anatomy fills the view", and pan (mm) away from the anatomy's centre. */
  zoom: number;
  panU: number;
  panV: number;
  dirty: boolean;
  scratch: Int16Array | null;
  /** Position inside the stage in CSS pixels; zero-sized when hidden. */
  rect: { x: number; y: number; w: number; h: number };
  wheelAcc: number;
}

/** A tool, one crosshair line being dragged, or a touch long-press reading values. */
type DragMode = Tool | 'lineU' | 'lineV' | 'probe' | 'measure';

const MEASURE_TOOLS: Record<string, MeasureKind> = { ruler: 'ruler', angle: 'angle', roi: 'roi' };

interface Drag {
  pane: Pane;
  mode: DragMode;
  pointerId: number;
  x: number;
  y: number;
  acc: number;
  /** Where the drag started. */
  ax: number;
  ay: number;
  moved: number;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent: HTMLElement): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  parent.appendChild(e);
  return e;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export class Viewer {
  private renderer: SliceRenderer;
  private glCanvas: HTMLCanvasElement;
  private overlay: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private grid: HTMLElement;
  private tag: HTMLElement;
  private panes: Pane[] = [];
  private vol: Volume | null = null;
  private cross: Vec3 = [0, 0, 0];
  /** The part of the volume the views frame at 1x zoom (voxel coordinates). */
  private box: Bounds = [[0, 1], [0, 1], [0, 1]];
  private boxAnim = 0;
  private center = 400;
  private width = 2000;
  private defaultWindow: [number, number] = [400, 2000];
  private tool: Tool = 'crosshair';
  private layout: Layout = 'focus';
  private maximised: Pane | null = null;
  private focus: Pane;
  private active: Pane;
  private showCross = true;
  private smooth = true;
  private invert = false;
  private linkZoom = true;
  private frameQueued = false;
  private loadRedraw: number | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: Drag | null = null;
  private pinch: { pane: Pane; dist: number; mx: number; my: number } | null = null;
  private hover: { pane: Pane; x: number; y: number } | null = null;
  private pressTimer: number | null = null;
  private panoPane!: PanoPane;
  private pano: Panorama | null = null;
  private panoOn = false;
  private panoMax = false;
  private panoProgress: (fraction: number | null) => void = () => {};
  private volumeRenderer!: VolumeRenderer;
  private pane3d!: Pane3D;
  private vol3d: Volume3D | null = null;
  private threeOn = false;
  private threeMax = false;
  private marks = new Measurements(
    () => this.vol,
    () => {
      this.events.onMeasurements(this.marks.summary());
      this.invalidate();
    },
  );

  constructor(private stage: HTMLElement, private events: ViewerEvents) {
    this.glCanvas = el('canvas', 'layer', stage);
    this.overlay = el('canvas', 'layer', stage);
    this.ctx = this.overlay.getContext('2d')!;
    this.renderer = new SliceRenderer(this.glCanvas);
    this.renderer.onRestore = () => {
      for (const p of this.panes) p.dirty = true;
      this.volumeRenderer.init();
      this.pane3d.restored();
      this.invalidate();
    };
    this.grid = el('div', 'panes', stage);
    this.tag = el('div', 'drag-tag', stage);
    this.tag.hidden = true;

    for (const kind of KINDS) {
      const pe = el('div', 'pane', this.grid);
      pe.style.setProperty('--plane', COLORS[kind]);
      const head = el('div', 'pane-head', pe);
      const title = el('div', 'pane-title', head);
      const readout = el('div', 'pane-readout', pe);
      const edge = ['left', 'right', 'top', 'bottom'].map((side) => el('div', `edge edge-${side}`, pe));

      const tools = el('div', 'pane-tools', pe);
      const resetBtn = el('button', 'pane-btn', tools);
      resetBtn.innerHTML = ICON_RESET;
      resetBtn.title = 'Reset this view’s zoom and position';
      resetBtn.setAttribute('aria-label', resetBtn.title);
      const enlargeBtn = el('button', 'pane-btn', tools);

      const slider = el('div', 'slider', pe);
      slider.setAttribute('role', 'slider');
      slider.setAttribute('aria-label', `${TITLES[kind]} slice`);
      slider.setAttribute('aria-orientation', 'vertical');
      const track = el('div', 'slider-track', slider);
      const thumb = el('div', 'slider-thumb', track);

      const pane: Pane = {
        kind, plane: null, el: pe, title, readout, edge, slider, thumb, enlargeBtn,
        zoom: 1, panU: 0, panV: 0, dirty: true, scratch: null,
        rect: { x: 0, y: 0, w: 0, h: 0 }, wheelAcc: 0,
      };
      this.panes.push(pane);
      this.bind(pane);
      this.bindSlider(pane);
      resetBtn.addEventListener('click', () => this.resetPane(pane));
      enlargeBtn.addEventListener('click', () => this.enlarge(pane));
    }
    this.focus = this.active = this.panes[0];
    this.panoPane = new PanoPane(this.grid, this.renderer, {
      tool: () => this.tool,
      crosshair: () => this.cross,
      navigate: (voxel) => this.moveCross(voxel),
      invalidate: () => this.invalidate(),
      tag: (x, y, text) => {
        this.tag.hidden = text === null;
        if (text === null) return;
        this.tag.textContent = text;
        this.tag.style.left = `${clamp(x + 16, 4, this.stage.clientWidth - 130)}px`;
        this.tag.style.top = `${clamp(y + 18, 4, this.stage.clientHeight - 28)}px`;
      },
      toggleMaximise: () => {
        this.panoMax = !this.panoMax;
        this.maximised = null;
        this.applyLayout();
      },
      rebuild: (slab) => void this.buildPano(slab).catch(() => this.panoPane.setBusy(false)),
    });
    this.volumeRenderer = new VolumeRenderer(this.renderer.context);
    this.pane3d = new Pane3D(this.grid, this.volumeRenderer, {
      tool: () => this.tool,
      crosshairMm: () => this.cross.map((c, a) => (c + 0.5) * this.vol!.spacing[a]) as Vec3,
      navigateMm: (mm) => this.moveCross(mm.map((v, a) => Math.floor(v / this.vol!.spacing[a])) as Vec3),
      invalidate: () => this.invalidate(),
      tag: (x, y, text) => {
        this.tag.hidden = text === null;
        if (text === null) return;
        this.tag.textContent = text;
        this.tag.style.left = `${clamp(x + 16, 4, this.stage.clientWidth - 130)}px`;
        this.tag.style.top = `${clamp(y + 18, 4, this.stage.clientHeight - 28)}px`;
      },
      toggleMaximise: () => {
        this.threeMax = !this.threeMax;
        this.maximised = null;
        this.applyLayout();
      },
    });
    this.applyLayout();

    new ResizeObserver(() => {
      this.stage.classList.toggle('portrait', this.stage.clientWidth < this.stage.clientHeight * 0.9);
      this.invalidate();
    }).observe(stage);
    // Zooming the page or moving between screens changes the pixel density without a resize.
    window.addEventListener('resize', () => this.invalidate());
  }

  // ---- public controls ------------------------------------------------------------------

  setVolume(vol: Volume, window: [number, number]): void {
    this.vol = vol;
    this.marks.clear();
    this.pano = null;
    this.panoOn = this.panoMax = false;
    this.panoPane.setImage(null);
    this.vol3d = null;
    this.threeOn = this.threeMax = false;
    this.pane3d.setVolume(null, vol.axes);
    this.applyLayout();
    this.box = fullBounds(vol);
    cancelAnimationFrame(this.boxAnim);
    const planes = panePlanes(vol);
    for (const p of this.panes) {
      p.plane = planes.find((pl) => pl.kind === p.kind)!;
      p.zoom = 1;
      p.panU = p.panV = 0;
      p.dirty = true;
      p.scratch = null;
      p.plane.labels.forEach((letter, i) => (p.edge[i].textContent = vol.orientationKnown ? letter : ''));
    }
    this.cross = [vol.dims[0] >> 1, vol.dims[1] >> 1, vol.dims[2] >> 1];
    this.defaultWindow = window;
    this.setWindow(window[0], window[1]);
    this.invalidate();
  }

  /** Call while loading, as each slice of the volume (index along k) arrives. */
  sliceLoaded(k: number): void {
    for (const p of this.panes) {
      if (!p.plane) continue;
      if (p.plane.w !== 2 || this.cross[2] === k) p.dirty = true;
    }
    // Slices arrive far faster than the screen needs to show them; redraw about 12 times a second
    // so drawing does not compete with loading.
    if (this.loadRedraw === null) {
      this.loadRedraw = window.setTimeout(() => {
        this.loadRedraw = null;
        this.invalidate();
      }, 80);
    }
  }

  /** Frames the views on this part of the volume (the anatomy), easing from the current framing. */
  setContentBounds(target: Bounds): void {
    if (!this.vol) return;
    const from = this.box.map((r) => [...r]) as Bounds;
    const start = performance.now();
    cancelAnimationFrame(this.boxAnim);
    const step = (now: number) => {
      const t = clamp((now - start) / 320, 0, 1);
      const e = 1 - (1 - t) ** 3;
      this.box = from.map((r, a) => [r[0] + (target[a][0] - r[0]) * e, r[1] + (target[a][1] - r[1]) * e]) as Bounds;
      this.invalidate();
      if (t < 1) this.boxAnim = requestAnimationFrame(step);
    };
    this.boxAnim = requestAnimationFrame(step);
  }

  setWindow(center: number, width: number): void {
    this.center = Math.round(center);
    this.width = Math.max(1, Math.round(width));
    this.events.onWindow(this.center, this.width);
    this.invalidate();
  }

  setTool(tool: Tool): void {
    if (tool !== this.tool) this.marks.cancel();
    this.tool = tool;
    this.grid.dataset.tool = tool;
    this.events.onTool(tool);
  }

  setLayout(layout: Layout): void {
    this.layout = layout;
    this.maximised = null;
    this.panoOn = this.panoMax = false;
    this.threeOn = this.threeMax = false;
    this.applyLayout();
  }

  getLayout(): Layout {
    return this.layout;
  }

  setCrosshairVisible(on: boolean): void {
    this.showCross = on;
    this.invalidate();
  }

  setSmooth(on: boolean): void {
    this.smooth = on;
    this.invalidate();
  }

  setInvert(on: boolean): void {
    this.invert = on;
    this.invalidate();
  }

  setLinkZoom(on: boolean): void {
    this.linkZoom = on;
    if (on) {
      for (const p of this.panes) p.zoom = this.active.zoom;
      this.invalidate();
    }
  }

  /** Resets every view's zoom and position, the crosshair and the brightness. */
  reset(): void {
    if (!this.vol) return;
    for (const p of this.panes) {
      p.zoom = 1;
      p.panU = p.panV = 0;
    }
    this.moveCross(this.box.map((r) => (r[0] + r[1]) / 2) as Vec3);
    this.setWindow(this.defaultWindow[0], this.defaultWindow[1]);
  }

  /** Steps the view under the pointer (or the last one used) through its slices. */
  scrollActive(steps: number): void {
    this.scrollBy(this.active, steps);
  }

  /** Enlarges the view under the pointer one step: small to large, large to full, full back. */
  enlargeActive(): void {
    this.enlarge(this.active);
  }

  /** Voxel under the crosshair and its value; used by tests and, later, measurements. */
  probe(): { voxel: Vec3; value: number; patient: Vec3 } | null {
    if (!this.vol) return null;
    const [i, j, k] = this.cross;
    return { voxel: [i, j, k], value: voxelValue(this.vol, i, j, k), patient: voxelToPatient(this.vol, i, j, k) };
  }

  setCross(voxel: Vec3): void {
    this.moveCross(voxel);
  }

  /** Snapshot of view state for automated checks. */
  debug(): { layout: string; focus: PaneKind; active: PaneKind; maximised: PaneKind | null; zoom: number[]; box: Bounds } {
    return {
      layout: this.layout,
      focus: this.focus.kind,
      active: this.active.kind,
      maximised: this.maximised?.kind ?? null,
      zoom: this.panes.map((p) => +p.zoom.toFixed(3)),
      box: this.box,
    };
  }

  // ---- measurements ---------------------------------------------------------------------

  /** One view as the measurement layer sees it: its slice and voxel/screen conversions. */
  private view(p: Pane): PaneView {
    const pl = p.plane!;
    const { dims, spacing } = this.vol!;
    return {
      kind: p.kind,
      plane: pl,
      slice: this.cross[pl.w],
      width: p.rect.w,
      height: p.rect.h,
      toScreen: (fu, fv) =>
        this.toScreen(p, (pl.flipU ? dims[pl.u] - fu : fu) * spacing[pl.u], (pl.flipV ? dims[pl.v] - fv : fv) * spacing[pl.v]),
      toVoxel: (x, y) => {
        const [U, V] = this.toDisplay(p, x, y);
        return this.toVoxel(p, U, V);
      },
    };
  }

  measurements(): MeasureSummary[] {
    return this.marks.summary();
  }

  removeMeasurement(id: number): void {
    this.marks.remove(id);
  }

  /** Deletes the selected measurement. Returns false when nothing was selected. */
  removeSelectedMeasurement(): boolean {
    if (this.marks.selected === null) return false;
    this.marks.remove(this.marks.selected);
    return true;
  }

  clearMeasurements(): void {
    this.marks.clear();
  }

  /** Abandons a half-drawn angle and clears the selection. */
  cancelMeasurement(): void {
    this.marks.cancel();
    if (this.marks.selected !== null) {
      this.marks.selected = null;
      this.events.onMeasurements(this.marks.summary());
      this.invalidate();
    }
  }

  /** Brings all three views to a measurement: its slice, with the crosshair at its centre. */
  showMeasurement(id: number): void {
    const m = this.marks.get(id);
    if (!m || !this.vol) return;
    const centre: Vec3 = [0, 0, 0];
    for (const pt of m.points) for (let a = 0; a < 3; a++) centre[a] += pt[a] / m.points.length;
    const next = centre.map((c) => Math.floor(c)) as Vec3;
    next[m.w] = m.slice;
    this.marks.selected = id;
    this.moveCross(next);
    this.events.onMeasurements(this.marks.summary());
  }

  /** Adds a measurement from voxel coordinates in a named view; used by automated checks. */
  addMeasurement(kind: MeasureKind, pane: PaneKind, points: Vec3[]): MeasureSummary {
    const p = this.panes.find((x) => x.kind === pane)!;
    const m = this.marks.add(kind, this.view(p), points);
    return this.marks.summary().find((s) => s.id === m.id)!;
  }

  // ---- 3D ------------------------------------------------------------------------------

  is3D(): boolean {
    return this.threeOn;
  }

  /**
   * Shows or hides the 3D view, preparing the GPU copy of the scan the first time.
   * `onProgress` gets a fraction while preparing and null when done.
   */
  async show3D(on: boolean, onProgress: (fraction: number | null) => void): Promise<void> {
    const vol = this.vol;
    if (!vol) return;
    if (on && !this.vol3d) {
      try {
        const built = await buildVolume3D(vol, onProgress);
        if (this.vol !== vol) return;
        this.vol3d = built;
        this.pane3d.setVolume(built, vol.axes);
      } finally {
        onProgress(null);
      }
    }
    this.panoOn = this.panoMax = false;
    this.threeOn = on;
    this.threeMax = false;
    this.maximised = null;
    this.applyLayout();
  }

  // ---- panoramic ------------------------------------------------------------------------

  isPanoramic(): boolean {
    return this.panoOn;
  }

  /**
   * Shows or hides the panoramic view, building the image the first time. `onProgress` gets a
   * fraction while building and null when done. Rejects if the arch cannot be found.
   */
  async showPanoramic(on: boolean, onProgress: (fraction: number | null) => void): Promise<void> {
    this.panoProgress = onProgress;
    if (on && !this.pano) await this.buildPano('standard');
    if (on && !this.pano) return;
    this.threeOn = this.threeMax = false;
    this.panoOn = on;
    this.panoMax = false;
    this.maximised = null;
    this.applyLayout();
  }

  private async buildPano(slab: SlabPreset): Promise<void> {
    const vol = this.vol;
    if (!vol) return;
    this.panoPane.setBusy(true);
    try {
      const image = await buildPanorama(vol, slab, (f) => this.panoProgress(f));
      // The scan may have been replaced while this one was being built.
      if (this.vol !== vol) return;
      this.pano = image;
      this.panoPane.setImage(image);
    } finally {
      this.panoProgress(null);
      this.invalidate();
    }
  }

  /** Draws the panoramic's slab on the axial view: its middle line and both edges. */
  private drawArch(ctx: CanvasRenderingContext2D, p: Pane): void {
    const view = this.view(p);
    const lines = this.pano!.outline(view.slice);
    const stroke = (pts: Float32Array, color: string, width: number, dash: number[]) => {
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 2) {
        const [x, y] = view.toScreen(pts[i], pts[i + 1]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.setLineDash(dash);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    };
    stroke(lines.inner, 'rgba(201,160,255,0.45)', 1, [4, 4]);
    stroke(lines.outer, 'rgba(201,160,255,0.45)', 1, [4, 4]);
    stroke(lines.centre, 'rgba(201,160,255,0.95)', 1.5, []);
    ctx.setLineDash([]);
  }

  // ---- layout ---------------------------------------------------------------------------

  private enlarge(p: Pane): void {
    this.panoMax = this.threeMax = false;
    if (this.maximised) this.maximised = null;
    else if (!this.panoOn && !this.threeOn && this.layout === 'focus' && p !== this.focus) this.focus = p;
    else this.maximised = p;
    this.applyLayout();
  }

  private applyLayout(): void {
    const mode = this.maximised
      ? 'max'
      : this.threeOn
        ? (this.threeMax ? 'threemax' : 'three')
        : this.panoOn
          ? (this.panoMax ? 'panomax' : 'pano')
          : this.layout;
    this.grid.className = `panes layout-${mode}`;
    this.grid.dataset.tool = this.tool;
    for (const p of this.panes) {
      p.el.classList.toggle('is-focus', p === (this.maximised ?? this.focus));
      const state = this.maximised === p ? 'restore' : !this.panoOn && !this.threeOn && this.layout === 'focus' && p !== this.focus ? 'swap' : 'max';
      p.enlargeBtn.innerHTML = state === 'restore' ? ICON_RESTORE : ICON_EXPAND;
      p.enlargeBtn.title =
        state === 'restore' ? 'Back to all views' : state === 'swap' ? 'Make this the large view' : 'Show only this view';
      p.enlargeBtn.setAttribute('aria-label', p.enlargeBtn.title);
    }
    this.events.onLayout(this.layout);
    this.events.onPanoramic(this.panoOn);
    this.events.on3D(this.threeOn);
    this.invalidate();
  }

  private setActive(p: Pane): void {
    if (this.active === p && p.el.classList.contains('is-active')) return;
    this.active = p;
    for (const o of this.panes) o.el.classList.toggle('is-active', o === p);
  }

  private measure(): void {
    const base = this.stage.getBoundingClientRect();
    for (const p of this.panes) {
      const r = p.el.getBoundingClientRect();
      p.rect = { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height };
    }
    const r = this.panoPane.el.getBoundingClientRect();
    this.panoPane.rect = { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height };
    const t = this.pane3d.el.getBoundingClientRect();
    this.pane3d.rect = { x: t.left - base.left, y: t.top - base.top, w: t.width, h: t.height };
  }

  // ---- geometry -------------------------------------------------------------------------
  // "Display" coordinates are millimetres across (U) and down (V) the slice as shown.

  /** The framed region of this view in display coordinates: centre and size. */
  private home(p: Pane): { cu: number; cv: number; w: number; h: number } {
    const { u, v, flipU, flipV } = p.plane!;
    const { dims, spacing } = this.vol!;
    const range = (a: number, flip: boolean): [number, number] => {
      const [lo, hi] = this.box[a];
      return flip ? [(dims[a] - hi) * spacing[a], (dims[a] - lo) * spacing[a]] : [lo * spacing[a], hi * spacing[a]];
    };
    const [u0, u1] = range(u, flipU);
    const [v0, v1] = range(v, flipV);
    return { cu: (u0 + u1) / 2, cv: (v0 + v1) / 2, w: Math.max(1e-3, u1 - u0), h: Math.max(1e-3, v1 - v0) };
  }

  /** Width of the view left of its slider, where the image is centred. */
  private usable(p: Pane): number {
    return Math.max(1, p.rect.w - GUTTER);
  }

  /** CSS pixels per millimetre. */
  private scale(p: Pane): number {
    const h = this.home(p);
    return Math.min(this.usable(p) / h.w, Math.max(1, p.rect.h) / h.h) * FIT * p.zoom;
  }

  private toDisplay(p: Pane, x: number, y: number): [number, number] {
    const s = this.scale(p);
    const h = this.home(p);
    return [(x - this.usable(p) / 2) / s + h.cu + p.panU, (y - p.rect.h / 2) / s + h.cv + p.panV];
  }

  private toScreen(p: Pane, U: number, V: number): [number, number] {
    const s = this.scale(p);
    const h = this.home(p);
    return [(U - h.cu - p.panU) * s + this.usable(p) / 2, (V - h.cv - p.panV) * s + p.rect.h / 2];
  }

  /** Continuous voxel coordinates along the view's u and v axes. */
  private toVoxel(p: Pane, U: number, V: number): [number, number] {
    const { u, v, flipU, flipV } = p.plane!;
    const { dims, spacing } = this.vol!;
    const iu = U / spacing[u];
    const iv = V / spacing[v];
    return [flipU ? dims[u] - iu : iu, flipV ? dims[v] - iv : iv];
  }

  /** Display position of the centre of voxel index `c` along the view's u or v axis. */
  private voxelToDisplay(p: Pane, axis: 'u' | 'v', c: number): number {
    const pl = p.plane!;
    const a = axis === 'u' ? pl.u : pl.v;
    const flip = axis === 'u' ? pl.flipU : pl.flipV;
    const { dims, spacing } = this.vol!;
    return (flip ? dims[a] - (c + 0.5) : c + 0.5) * spacing[a];
  }

  /** Where the crosshair sits in this view, in CSS pixels. */
  private crossScreen(p: Pane): [number, number] {
    const pl = p.plane!;
    return this.toScreen(p, this.voxelToDisplay(p, 'u', this.cross[pl.u]), this.voxelToDisplay(p, 'v', this.cross[pl.v]));
  }

  private voxelAt(p: Pane, x: number, y: number): Vec3 | null {
    const [U, V] = this.toDisplay(p, x, y);
    const [fu, fv] = this.toVoxel(p, U, V);
    const { dims } = this.vol!;
    const pl = p.plane!;
    const iu = Math.floor(fu);
    const iv = Math.floor(fv);
    if (iu < 0 || iv < 0 || iu >= dims[pl.u] || iv >= dims[pl.v]) return null;
    const out: Vec3 = [0, 0, 0];
    out[pl.u] = iu;
    out[pl.v] = iv;
    out[pl.w] = this.cross[pl.w];
    return out;
  }

  /** Which crosshair line, if any, is within reach of this point. */
  private lineAt(p: Pane, x: number, y: number, reach: number): 'u' | 'v' | 'both' | null {
    if (!this.showCross) return null;
    const [cx, cy] = this.crossScreen(p);
    const nearU = Math.abs(x - cx) <= reach;
    const nearV = Math.abs(y - cy) <= reach;
    if (nearU && nearV) return 'both';
    return nearU ? 'u' : nearV ? 'v' : null;
  }

  // ---- state changes --------------------------------------------------------------------

  private moveCross(next: Vec3): void {
    if (!this.vol) return;
    const d = this.vol.dims;
    for (let a = 0; a < 3; a++) {
      const v = clamp(Math.round(next[a]), 0, d[a] - 1);
      if (v !== this.cross[a]) {
        this.cross[a] = v;
        for (const p of this.panes) if (p.plane!.w === a) p.dirty = true;
      }
    }
    this.invalidate();
  }

  private scrollBy(p: Pane, steps: number): void {
    if (!this.vol || !steps) return;
    const next: Vec3 = [...this.cross];
    next[p.plane!.w] += p.plane!.flipW ? -steps : steps;
    this.moveCross(next);
  }

  private zoomOne(p: Pane, x: number, y: number, zoom: number): void {
    const before = this.toDisplay(p, x, y);
    p.zoom = zoom;
    const after = this.toDisplay(p, x, y);
    p.panU += before[0] - after[0];
    p.panV += before[1] - after[1];
  }

  private zoomAt(p: Pane, x: number, y: number, factor: number): void {
    const zoom = clamp(p.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    this.zoomOne(p, x, y, zoom);
    if (this.linkZoom) {
      for (const o of this.panes) {
        if (o === p || o.rect.w < 2) {
          if (o !== p) o.zoom = zoom;
          continue;
        }
        // The other views grow around the crosshair, the point all three share, when it is in view.
        const [cx, cy] = this.crossScreen(o);
        const inside = cx >= 0 && cy >= 0 && cx <= this.usable(o) && cy <= o.rect.h;
        this.zoomOne(o, inside ? cx : this.usable(o) / 2, inside ? cy : o.rect.h / 2, zoom);
      }
    }
    this.invalidate();
  }

  private resetPane(p: Pane): void {
    p.panU = p.panV = 0;
    if (this.linkZoom) for (const o of this.panes) o.zoom = 1;
    else p.zoom = 1;
    this.invalidate();
  }

  // ---- input ----------------------------------------------------------------------------

  private local(p: Pane, e: { clientX: number; clientY: number }): [number, number] {
    const r = p.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private onControl(ev: Event): boolean {
    return !!(ev.target as HTMLElement).closest?.('.pane-tools, .slider');
  }

  private clearPress(): void {
    if (this.pressTimer !== null) clearTimeout(this.pressTimer);
    this.pressTimer = null;
  }

  private showTag(p: Pane, x: number, y: number, text: string): void {
    this.tag.hidden = false;
    this.tag.textContent = text;
    this.tag.style.left = `${clamp(p.rect.x + x + 16, 4, this.stage.clientWidth - 130)}px`;
    this.tag.style.top = `${clamp(p.rect.y + y + 18, 4, this.stage.clientHeight - 28)}px`;
  }

  private bind(p: Pane): void {
    const e = p.el;

    e.addEventListener('pointerdown', (ev) => {
      if (!this.vol || this.onControl(ev)) return;
      e.setPointerCapture(ev.pointerId);
      const [x, y] = this.local(p, ev);
      this.pointers.set(ev.pointerId, { x, y });
      this.setActive(p);
      this.hover = null;
      this.clearPress();

      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        if (this.drag?.mode === 'measure') this.marks.pointerUp(this.view(this.drag.pane));
        this.drag = null;
        this.pinch = { pane: p, dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
        return;
      }
      if (this.pointers.size > 2) return;

      const touch = ev.pointerType === 'touch';
      let mode: DragMode = this.tool;
      if (ev.button === 1) mode = 'pan';
      else if (ev.button === 2) mode = 'window';
      else if (ev.shiftKey) mode = 'pan';
      else if (ev.ctrlKey || ev.metaKey) mode = 'zoom';
      else {
        const reach = touch ? 12 : 6;
        const measuring = MEASURE_TOOLS[this.tool] ?? null;
        // Measurements come first: their handles can be grabbed with any tool selected.
        const taken = this.marks.pointerDown(this.view(p), x, y, measuring, reach);
        if (taken === 'done') {
          this.drag = null;
          ev.preventDefault();
          return;
        }
        if (taken === 'drag') mode = 'measure';
        else if (!measuring) {
          // Grabbing a crosshair line moves just that plane.
          const line = this.lineAt(p, x, y, reach);
          if (line === 'u') mode = 'lineU';
          else if (line === 'v') mode = 'lineV';
          else if (line === 'both') mode = 'crosshair';
        }
      }
      this.drag = { pane: p, mode, pointerId: ev.pointerId, x, y, acc: 0, ax: x, ay: y, moved: 0 };
      if (mode === 'crosshair') this.crossTo(p, x, y);

      if (touch && mode !== 'measure') {
        // Holding a finger still reads out the value under it, as hovering does with a mouse.
        this.pressTimer = window.setTimeout(() => {
          const d = this.drag;
          if (!d || d.pointerId !== ev.pointerId || d.moved > 8) return;
          d.mode = 'probe';
          this.hover = { pane: p, x: d.x, y: d.y };
          this.invalidate();
        }, LONG_PRESS_MS);
      }
      ev.preventDefault();
    });

    e.addEventListener('pointermove', (ev) => {
      if (!this.vol) return;
      const [x, y] = this.local(p, ev);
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
        const pane = this.pinch.pane;
        const s = this.scale(pane);
        pane.panU -= (mx - this.pinch.mx) / s;
        pane.panV -= (my - this.pinch.my) / s;
        if (this.pinch.dist > 0) this.zoomAt(pane, mx, my, dist / this.pinch.dist);
        this.pinch.dist = dist;
        this.pinch.mx = mx;
        this.pinch.my = my;
        this.invalidate();
        return;
      }

      const d = this.drag;
      if (d && known) {
        const dx = x - d.x;
        const dy = y - d.y;
        d.x = x;
        d.y = y;
        d.moved = Math.max(d.moved, Math.hypot(x - d.ax, y - d.ay));
        switch (d.mode) {
          case 'crosshair':
            this.crossTo(p, x, y);
            break;
          case 'lineU':
            this.crossTo(p, x, y, 'u');
            break;
          case 'lineV':
            this.crossTo(p, x, y, 'v');
            break;
          case 'probe':
            this.hover = { pane: p, x, y };
            this.invalidate();
            break;
          case 'measure':
            this.marks.pointerMove(this.view(p), x, y);
            break;
          case 'scroll': {
            d.acc += dy;
            const steps = Math.trunc(d.acc / 3);
            d.acc -= steps * 3;
            this.scrollBy(p, steps);
            break;
          }
          case 'window': {
            const k = clamp(this.width / 400, 0.5, 24);
            this.setWindow(this.center + dy * k, this.width + dx * k);
            this.showTag(p, x, y, `L ${this.center}  W ${this.width}`);
            break;
          }
          case 'pan': {
            const s = this.scale(p);
            p.panU -= dx / s;
            p.panV -= dy / s;
            this.invalidate();
            break;
          }
          case 'zoom':
            this.zoomAt(p, d.ax, d.ay, Math.exp(-dy * 0.01));
            break;
        }
        return;
      }

      if (ev.pointerType !== 'touch') {
        this.setActive(p);
        this.hover = { pane: p, x, y };
        const over = this.onControl(ev);
        const onMeasure = over ? null : this.marks.hover(this.view(p), x, y, 6);
        const line = over || onMeasure || MEASURE_TOOLS[this.tool] ? null : this.lineAt(p, x, y, 6);
        e.style.cursor = onMeasure ?? (line === 'u' ? 'ew-resize' : line === 'v' ? 'ns-resize' : line === 'both' ? 'move' : '');
        this.invalidate();
      }
    });

    const end = (ev: PointerEvent) => {
      this.pointers.delete(ev.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      this.clearPress();
      if (this.drag?.mode === 'probe') this.hover = null;
      if (this.drag?.mode === 'measure') this.marks.pointerUp(this.view(this.drag.pane));
      // After a pinch, the finger left on the glass should not start dragging the tool.
      this.drag = null;
      this.tag.hidden = true;
      this.invalidate();
    };
    e.addEventListener('pointerup', end);
    e.addEventListener('pointercancel', end);
    e.addEventListener('pointerleave', () => {
      e.style.cursor = '';
      if (this.hover?.pane === p && this.drag?.mode !== 'probe') {
        this.hover = null;
        this.invalidate();
      }
    });

    e.addEventListener(
      'wheel',
      (ev) => {
        if (!this.vol) return;
        ev.preventDefault();
        this.setActive(p);
        const [x, y] = this.local(p, ev);
        const px = ev.deltaMode === 1 ? ev.deltaY * 33 : ev.deltaMode === 2 ? ev.deltaY * 400 : ev.deltaY;
        if (ev.ctrlKey || ev.metaKey) {
          // Trackpad pinches arrive as ctrl+wheel with small deltas; mouse wheels send big ones.
          this.zoomAt(p, x, y, Math.exp(-clamp(px, -40, 40) * 0.01));
          return;
        }
        if (Math.abs(px) >= 40) {
          // A mouse wheel notch: one slice per notch, more when spun fast.
          this.scrollBy(p, Math.sign(px) * Math.max(1, Math.round(Math.abs(px) / 100)));
          p.wheelAcc = 0;
        } else {
          p.wheelAcc += px;
          const steps = Math.trunc(p.wheelAcc / 16);
          p.wheelAcc -= steps * 16;
          this.scrollBy(p, steps);
        }
      },
      { passive: false },
    );

    e.addEventListener('dblclick', (ev) => {
      if (!this.vol || this.onControl(ev)) return;
      this.setActive(p);
      this.enlarge(p);
    });
    e.addEventListener('contextmenu', (ev) => ev.preventDefault());
  }

  /** The slice slider on a view's right edge: drag or click anywhere on it to jump. */
  private bindSlider(p: Pane): void {
    const s = p.slider;
    const set = (ev: PointerEvent) => {
      if (!this.vol) return;
      const r = s.firstElementChild!.getBoundingClientRect();
      const t = clamp((ev.clientY - r.top) / Math.max(1, r.height), 0, 1);
      const n = this.vol.dims[p.plane!.w];
      const along = Math.round(t * (n - 1));
      const next: Vec3 = [...this.cross];
      next[p.plane!.w] = p.plane!.flipW ? n - 1 - along : along;
      this.moveCross(next);
    };
    s.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      s.setPointerCapture(ev.pointerId);
      s.classList.add('is-dragging');
      this.setActive(p);
      set(ev);
    });
    s.addEventListener('pointermove', (ev) => {
      if (s.hasPointerCapture(ev.pointerId)) set(ev);
    });
    const stop = () => s.classList.remove('is-dragging');
    s.addEventListener('pointerup', stop);
    s.addEventListener('pointercancel', stop);
  }

  private crossTo(p: Pane, x: number, y: number, only?: 'u' | 'v'): void {
    const [U, V] = this.toDisplay(p, x, y);
    const [fu, fv] = this.toVoxel(p, U, V);
    const next: Vec3 = [...this.cross];
    if (only !== 'v') next[p.plane!.u] = Math.floor(fu);
    if (only !== 'u') next[p.plane!.v] = Math.floor(fv);
    this.moveCross(next);
  }

  // ---- drawing --------------------------------------------------------------------------

  invalidate(): void {
    if (this.frameQueued) return;
    this.frameQueued = true;
    requestAnimationFrame(() => {
      this.frameQueued = false;
      this.frame();
    });
  }

  private frame(): void {
    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(1, Math.round(this.stage.clientWidth * dpr));
    const H = Math.max(1, Math.round(this.stage.clientHeight * dpr));
    for (const c of [this.glCanvas, this.overlay]) {
      if (c.width !== W || c.height !== H) {
        c.width = W;
        c.height = H;
      }
    }
    this.measure();
    const vol = this.vol;
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!vol) {
      this.renderer.draw([], { center: 0, width: 1, filter: 0, invert: false });
      return;
    }

    const draws: PaneDraw[] = [];
    this.panes.forEach((p, slot) => {
      if (p.rect.w < 2 || p.rect.h < 2) return;
      const pl = p.plane!;
      if (p.dirty) {
        const slice = extractSlice(vol, pl.w, this.cross[pl.w], p.scratch);
        if (pl.w !== 2) p.scratch = slice.data;
        this.renderer.upload(slot, slice);
        p.dirty = false;
      }

      const x0 = Math.round(p.rect.x * dpr);
      const y0 = Math.round(p.rect.y * dpr);
      const x1 = Math.round((p.rect.x + p.rect.w) * dpr);
      const y1 = Math.round((p.rect.y + p.rect.h) * dpr);

      // The slice texture's x axis is the lower numbered volume axis of the pair.
      const swap = pl.u > pl.v;
      const texel = (dx: number, dy: number): [number, number] => {
        const [U, V] = this.toDisplay(p, dx / dpr, dy / dpr);
        const [fu, fv] = this.toVoxel(p, U, V);
        return swap ? [fv, fu] : [fu, fv];
      };
      const o = texel(0, 0);
      const ax = texel(1, 0);
      const ay = texel(0, 1);
      const s = this.scale(p) * dpr;
      draws.push({
        slot, x: x0, y: y0, w: x1 - x0, h: y1 - y0,
        rowX: [ax[0] - o[0], ay[0] - o[0], o[0]],
        rowY: [ax[1] - o[1], ay[1] - o[1], o[1]],
        texPerPx: 1 / (s * Math.min(vol.spacing[pl.u], vol.spacing[pl.v])),
      });
    });

    const panoDraw = this.panoPane.prepare(dpr);
    if (panoDraw) draws.push(panoDraw);
    // The 3D picture is ray cast off-screen first (only when it changed), then copied in below.
    const threeRect = this.pane3d.prepare(dpr);

    this.renderer.draw(draws, {
      center: this.center,
      width: this.width,
      filter: this.smooth ? 2 : 0,
      invert: this.invert,
    });

    for (const p of this.panes) {
      if (p.rect.w < 2 || p.rect.h < 2) continue;
      this.drawOverlay(p, dpr);
      this.updateText(p);
    }
    if (threeRect) this.pane3d.blit(threeRect, H);
    this.panoPane.overlay(ctx, dpr);
    this.pane3d.overlay(ctx, dpr);
  }

  private drawOverlay(p: Pane, dpr: number): void {
    const ctx = this.ctx;
    const { x, y, w, h } = p.rect;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, x * dpr, y * dpr);
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();

    if (this.showCross) {
      const pl = p.plane!;
      const [cx, cy] = this.crossScreen(p);
      const gap = 14;
      // Stop short of the edges so the lines do not run through the letters, buttons and slider.
      const left = 26;
      const right = w - GUTTER - 22;
      const top = 48;
      const bottom = h - 26;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.85;
      // Each line is where another view's slice cuts through this one, in that view's colour.
      const vertical = this.panes.find((o) => o.plane!.w === pl.u)!;
      const horizontal = this.panes.find((o) => o.plane!.w === pl.v)!;
      const px = Math.round(cx) + 0.5;
      const py = Math.round(cy) + 0.5;
      ctx.strokeStyle = COLORS[vertical.kind];
      ctx.beginPath();
      ctx.moveTo(px, Math.min(top, py - gap));
      ctx.lineTo(px, py - gap);
      ctx.moveTo(px, py + gap);
      ctx.lineTo(px, Math.max(bottom, py + gap));
      ctx.stroke();
      ctx.strokeStyle = COLORS[horizontal.kind];
      ctx.beginPath();
      ctx.moveTo(Math.min(left, px - gap), py);
      ctx.lineTo(px - gap, py);
      ctx.moveTo(px + gap, py);
      ctx.lineTo(Math.max(right, px + gap), py);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    if (this.panoOn && this.pano && p.kind === 'axial') this.drawArch(ctx, p);
    this.marks.draw(ctx, this.view(p));

    // A ring around the point being read out by a touch long-press, visible past the fingertip.
    if (this.drag?.mode === 'probe' && this.hover?.pane === p) {
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(this.hover.x, this.hover.y, 26, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Scale bar: the largest round length that fits in about a fifth of the view.
    const s = this.scale(p);
    const target = clamp(w * 0.22, 50, 180);
    let mm = 0.1;
    for (const step of [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200]) {
      if (step * s <= target) mm = step;
    }
    const len = mm * s;
    const bx = w - GUTTER - 14 - len;
    const by = h - 16;
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(bx, by - 4);
    ctx.lineTo(bx, by);
    ctx.lineTo(bx + len, by);
    ctx.lineTo(bx + len, by - 4);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${mm} mm`, bx + len / 2, by - 4);
    ctx.restore();
  }

  private updateText(p: Pane): void {
    const vol = this.vol!;
    const pl = p.plane!;
    const index = this.cross[pl.w];
    const count = vol.dims[pl.w];
    const here = voxelToPatient(vol, this.cross[0], this.cross[1], this.cross[2]);
    // Name the slice by the patient axis it steps along, e.g. "z 12.5 mm" for an axial view.
    const axis = pl.kind === 'axial' ? 2 : pl.kind === 'coronal' ? 1 : 0;
    const zoom = Math.abs(p.zoom - 1) > 0.005 ? `  ·  ${p.zoom.toFixed(p.zoom < 10 ? 1 : 0)}×` : '';
    // Small views keep just the name and slice number so the title is not cut off by the buttons.
    const title = p.rect.w < 330
      ? `${TITLES[p.kind]}  ${index + 1} / ${count}`
      : `${TITLES[p.kind]}  ${index + 1} / ${count}  ·  ${AXIS_NAMES[axis]} ${here[axis].toFixed(1)} mm${zoom}`;
    if (p.title.textContent !== title) p.title.textContent = title;

    // The thumb moves down as the wheel scrolls down.
    const along = pl.flipW ? count - 1 - index : index;
    const top = `${(count > 1 ? along / (count - 1) : 0) * 100}%`;
    if (p.thumb.style.top !== top) {
      p.thumb.style.top = top;
      p.slider.setAttribute('aria-valuemin', '1');
      p.slider.setAttribute('aria-valuemax', String(count));
      p.slider.setAttribute('aria-valuenow', String(index + 1));
    }

    let text = '';
    if (this.hover?.pane === p) {
      const v = this.voxelAt(p, this.hover.x, this.hover.y);
      if (v) {
        const pos = voxelToPatient(vol, v[0], v[1], v[2]);
        // Cone-beam values are not calibrated Hounsfield units, so no unit is claimed.
        text = `Grey value ${voxelValue(vol, v[0], v[1], v[2])}   x ${pos[0].toFixed(1)}  y ${pos[1].toFixed(1)}  z ${pos[2].toFixed(1)} mm`;
      }
    }
    if (p.readout.textContent !== text) p.readout.textContent = text;
  }
}
