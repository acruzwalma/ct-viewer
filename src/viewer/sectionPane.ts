// The cross-sections: upright slices across the jaw, side by side, at and around the spot
// chosen on the panoramic. Each one is a flat plane through the scan, so distances and angles
// measured on it are true, which they cannot be on the unrolled panoramic image.

import type { Panorama } from '../pano';
import { panePlanes, type PanePlane, type Vec3, type Volume } from '../volume';
import { valueAt, voxelAt, type Frame, type Marks, type MeasureKind, type PaneView, type Point } from './measure';
import type { PaneDraw, SliceRenderer } from './renderer';

export interface SectionHost {
  tool(): string;
  marks(): Marks;
  crosshair(): Vec3;
  /** A click on a cross-section, at a continuous voxel position. */
  pick(voxel: Vec3): void;
  /** Brings the crosshair along when the cross-sections are stepped along the jaw. */
  moveTo(voxel: Vec3): void;
  invalidate(): void;
  tag(x: number, y: number, text: string | null): void;
  window(): [number, number];
  setWindow(center: number, width: number): void;
  showLines(): boolean;
  toggleMaximise(): void;
  /** True when there is an implant to bring the cross-sections to. */
  hasImplants(): boolean;
  /** Brings the cross-sections to the selected implant, or to the next one in turn. */
  toImplant(): void;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One cross-section: its plane and its picture, kept so that stepping back and forth is instant. */
interface Section {
  frame: Frame;
  /** Columns run from the cheek side to the tongue side, rows from the top of the scan down. */
  image: Int16Array;
  cols: number;
  rows: number;
  /** The plane coordinate (mm) of the picture's left edge. */
  left: number;
  /** Where the middle of the jaw sits across the plane (mm) at an axial slice. */
  middle(slice: number): number;
  /** The plane in the axial view: a point of it and the direction to the cheek, in millimetres. */
  base: [number, number];
  out: [number, number];
}

/** One of the side-by-side pictures: where it is drawn and which cross-section it shows. */
interface Cell extends Rect {
  /** How many steps of `APART_MM` this one is from the middle. */
  k: number;
  index: number;
  section: Section | null;
  /** Where the view is centred across the plane (mm), before any panning. */
  mid: number;
}

/** What another view needs in order to draw on, or magnify, one cross-section. */
export interface SectionSurface {
  view: PaneView;
  /** The picture's rectangle and the whole pane's, both in stage coordinates. */
  rect: Rect;
  bounds: Rect;
  slot: number;
  texelAt(x: number, y: number): [number, number];
}

const SLOT = 5;
const COLOR = '#74c0fc';
const AXIAL = '#ff6b6b';
/** Cross-sections sit on a fixed grid along the jaw, so a measured one is found again exactly. */
const GRID_MM = 0.5;
const APART_MM = 2;
const STEP_MM = 1;
const THICK_MM = 1;
/** What one picture frames at 1x zoom: across and down, in millimetres. */
const FIT: [number, number] = [26, 46];
/** How far the picture reaches to each side of the middle of the jaw. */
const MARGIN_MM = 17;
/** The plane's zero is placed this far out on the cheek side, so coordinates stay positive. */
const ORIGIN_MM = 100;
/** Half the length of the line that marks a cross-section on the axial view. */
const TRACE_MM = 13;
const KEEP = 14;
const MIN_ZOOM = 0.4;
const MAX_ZOOM = 20;
const HEAD = 30;
const PAD = 6;
const GAP = 4;
const ICON_EXPAND = '<svg viewBox="0 0 24 24"><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/></svg>';
const ICON_RESET = '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4v5h5"/></svg>';
const ICON_IMPLANT = '<svg viewBox="0 0 24 24"><path d="M8 3h8v4l-1 12-3 3-3-3L8 7z"/><path d="M8.3 10h7.4M8.6 14h6.8"/></svg>';
const MEASURE: Record<string, MeasureKind> = { ruler: 'ruler', angle: 'angle', roi: 'roi' };
const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

type Mode = 'navigate' | 'pan' | 'zoom' | 'window' | 'measure' | 'step';

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function child<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent: HTMLElement): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  parent.appendChild(e);
  return e;
}

export class SectionPane {
  readonly el: HTMLElement;
  rect: Rect = { x: 0, y: 0, w: 0, h: 0 };
  private title: HTMLElement;
  private toImplant: HTMLButtonElement;
  /** Set when the cross-sections must be centred afresh on the crosshair, wherever they are now. */
  private fresh = false;
  private vol: Volume | null = null;
  private axial: PanePlane | null = null;
  private pano: Panorama | null = null;
  /** Grid position of the middle cross-section, or null before the first one is chosen. */
  private at: number | null = null;
  /** True when the crosshair has been moved from another view since the cross-sections last followed it. */
  private stale = true;
  /** Where the pictures are centred down the plane (mm from the top of the scan), and the axial slice there. */
  private centreB = 0;
  private anchorSlice = 0;
  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private cache = new Map<number, Section>();
  /** Which cross-section each texture slot holds. */
  private uploaded: (Section | null)[] = [];
  private cells: Cell[] = [];
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: { mode: Mode; cell: Cell; x: number; y: number; ax: number; ay: number; acc: number } | null = null;
  private pinch: { dist: number; mx: number; my: number } | null = null;
  private hover: { cell: Cell; x: number; y: number } | null = null;
  private wheelAcc = 0;

  constructor(grid: HTMLElement, private renderer: SliceRenderer, private host: SectionHost) {
    const e = (this.el = child('div', 'pane sections-pane', grid));
    e.style.setProperty('--plane', COLOR);
    this.title = child('div', 'pane-title', child('div', 'pane-head', e));
    const tools = child('div', 'pane-tools', e);
    const button = (icon: string, title: string, action: () => void) => {
      const b = child('button', 'pane-btn', tools);
      b.innerHTML = icon;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.addEventListener('click', action);
      return b;
    };
    this.toImplant = button(ICON_IMPLANT, 'Bring the cross-sections to the implant. With several implants, each click goes to the next one', () => this.host.toImplant());
    this.toImplant.classList.add('pane-btn-implant');
    this.toImplant.hidden = true;
    button(ICON_RESET, 'Reset the cross-sections’ zoom and position', () => this.reset());
    button(ICON_EXPAND, 'Show only the cross-sections, or go back', () => this.host.toggleMaximise());
    this.bind();
  }

  setVolume(vol: Volume | null): void {
    this.vol = vol;
    this.axial = vol ? panePlanes(vol).find((p) => p.kind === 'axial')! : null;
    this.setPanorama(null);
    this.zoom = 1;
  }

  /** The panoramic supplies the curve of the jaw that the cross-sections stand across. */
  setPanorama(pano: Panorama | null): void {
    if (pano && this.pano && pano.width === this.pano.width) {
      // The same curve drawn with another slab thickness: nothing here changes.
      this.pano = pano;
      return;
    }
    this.pano = pano;
    this.cache.clear();
    this.uploaded = [];
    this.cells = [];
    this.at = null;
    this.stale = true;
    this.panX = this.panY = 0;
    this.host.invalidate();
  }

  /** The crosshair was moved from another view; the cross-sections follow when next drawn. */
  crossMoved(): void {
    this.stale = true;
  }

  /** Centres the cross-sections on the crosshair when next drawn, even if it is already on one of them. */
  recentre(): void {
    this.fresh = true;
    this.stale = true;
    this.host.invalidate();
  }

  /** The plane shown by the middle cross-section, if there is one. */
  middleKey(): string | null {
    return this.cells[this.cells.length >> 1]?.section?.frame.key ?? null;
  }

  /** The GPU lost its textures; every picture must be sent again. */
  restored(): void {
    this.uploaded = [];
  }

  reset(): void {
    this.zoom = 1;
    this.panX = this.panY = 0;
    if (this.vol) this.centreOn(this.host.crosshair()[this.axial!.w]);
    this.host.invalidate();
  }

  /** Brings a particular cross-section to the middle, centred on a height in its plane. */
  show(index: number, b: number): void {
    if (!this.pano || !this.vol) return;
    this.at = clamp(Math.round(index), 0, this.last());
    this.centreOn(this.sliceAt(b));
    this.stale = false;
    this.arrange();
    this.host.invalidate();
  }

  // ---- geometry -------------------------------------------------------------------------

  private last(): number {
    return Math.floor(((this.pano!.width - 1) * this.pano!.mmPerCol) / GRID_MM);
  }

  /** Millimetres down the plane, from the top of the scan, of the middle of an axial slice. */
  private heightOf(slice: number): number {
    const { w, flipW } = this.axial!;
    const n = this.vol!.dims[w];
    return (flipW ? n - slice - 0.5 : slice + 0.5) * this.vol!.spacing[w];
  }

  private sliceAt(b: number): number {
    const { w, flipW } = this.axial!;
    const n = this.vol!.dims[w];
    const k = b / this.vol!.spacing[w];
    return clamp(Math.floor(flipW ? n - k : k), 0, n - 1);
  }

  private centreOn(slice: number): void {
    this.anchorSlice = slice;
    this.centreB = this.heightOf(slice);
    this.panY = 0;
  }

  /** The cross-section at a grid position, built the first time it is asked for. */
  private section(index: number): Section {
    const known = this.cache.get(index);
    if (known) {
      // Most recently used last, so the oldest are dropped first.
      this.cache.delete(index);
      this.cache.set(index, known);
      return known;
    }
    const built = this.build(index);
    this.cache.set(index, built);
    if (this.cache.size > KEEP) this.cache.delete(this.cache.keys().next().value!);
    return built;
  }

  private build(index: number): Section {
    const vol = this.vol!;
    const { u, v, w, flipW } = this.axial!;
    const sp = vol.spacing;
    const dims = vol.dims;
    const line = this.pano!.section((index * GRID_MM) / this.pano!.mmPerCol);
    const [ox, oy] = line.out;

    // The jaw leans, so its middle is at a different place across the plane at each height.
    // The picture is made wide enough to hold it everywhere.
    let near = Infinity;
    let far = -Infinity;
    for (let k = 0, step = Math.max(1, dims[w] >> 6); k < dims[w]; k += step) {
      const off = line.offset(k);
      near = Math.min(near, off);
      far = Math.max(far, off);
    }
    const mmPerCol = Math.min(sp[u], sp[v]);
    const left = ORIGIN_MM - far - MARGIN_MM;
    const cols = Math.max(2, Math.round((far - near + 2 * MARGIN_MM) / mmPerCol));
    const rows = dims[w];

    // Plane coordinates: `a` runs from the cheek side towards the tongue, `b` down from the top.
    const o: Vec3 = [0, 0, 0];
    o[u] = line.at[0] + (ORIGIN_MM * ox) / sp[u];
    o[v] = line.at[1] + (ORIGIN_MM * oy) / sp[v];
    o[w] = flipW ? dims[w] : 0;
    const eu: Vec3 = [0, 0, 0];
    eu[u] = -ox / sp[u];
    eu[v] = -oy / sp[v];
    const ev: Vec3 = [0, 0, 0];
    ev[w] = (flipW ? -1 : 1) / sp[w];
    const mm = index * GRID_MM;
    const frame: Frame = { key: `section:${index}`, label: `Cross-section ${mm}`, color: 'section', o, eu, ev, home: { section: index } };

    // Each picture column reads the same few voxels of every axial slice, so those and their
    // weights are worked out once. Several samples across the thickness are averaged.
    const across = clamp(Math.round(THICK_MM / mmPerCol), 2, 5);
    const taps = across * 4;
    const strides = [1, dims[0], dims[0] * dims[1]];
    const su = strides[u];
    const sv = strides[v];
    const where = new Int32Array(cols * taps);
    const weight = new Float32Array(cols * taps);
    const inside = new Uint8Array(cols);
    for (let c = 0; c < cols; c++) {
      const a = left + (c + 0.5) * mmPerCol;
      let ok = 1;
      for (let j = 0; j < across; j++) {
        // Along the jaw, which is at right angles to `out`.
        const along = (j - (across - 1) / 2) * (THICK_MM / across);
        const fu = o[u] + a * eu[u] + (along * -oy) / sp[u] - 0.5;
        const fv = o[v] + a * eu[v] + (along * ox) / sp[v] - 0.5;
        const iu = Math.floor(fu);
        const iv = Math.floor(fv);
        if (iu < 0 || iv < 0 || iu >= dims[u] - 1 || iv >= dims[v] - 1) {
          ok = 0;
          break;
        }
        const wx = fu - iu;
        const wy = fv - iv;
        const t = c * taps + j * 4;
        const base = iu * su + iv * sv;
        where[t] = base;
        where[t + 1] = base + su;
        where[t + 2] = base + sv;
        where[t + 3] = base + su + sv;
        weight[t] = ((1 - wx) * (1 - wy)) / across;
        weight[t + 1] = (wx * (1 - wy)) / across;
        weight[t + 2] = ((1 - wx) * wy) / across;
        weight[t + 3] = (wx * wy) / across;
      }
      inside[c] = ok;
    }
    const image = new Int16Array(cols * rows);
    const d = vol.data;
    for (let r = 0; r < rows; r++) {
      const depth = (flipW ? rows - 1 - r : r) * strides[w];
      const row = r * cols;
      for (let c = 0; c < cols; c++) {
        if (!inside[c]) {
          image[row + c] = -2000;
          continue;
        }
        let sum = 0;
        for (let t = c * taps, end = t + taps; t < end; t++) sum += weight[t] * d[depth + where[t]];
        image[row + c] = Math.round(sum);
      }
    }
    return {
      frame, image, cols, rows, left,
      middle: (slice) => ORIGIN_MM - line.offset(slice),
      base: [line.at[0] * sp[u], line.at[1] * sp[v]],
      out: [ox, oy],
    };
  }

  /** How far (mm, along the jaw) a point of the axial view lies from a cross-section's plane. */
  private aside(index: number, point: [number, number]): number {
    const line = this.pano!.section((index * GRID_MM) / this.pano!.mmPerCol);
    const sp = this.vol!.spacing;
    const { u, v } = this.axial!;
    return (point[0] - line.at[0] * sp[u]) * -line.out[1] + (point[1] - line.at[1] * sp[v]) * line.out[0];
  }

  /**
   * True when a point of an axial slice lies on a cross-section's plane and near the jaw there.
   * The plane runs on across the mouth and through the other side of the jaw, which does not count.
   */
  private holds(index: number, point: [number, number], slice: number): boolean {
    if (Math.abs(this.aside(index, point)) >= 0.6) return false;
    const line = this.pano!.section((index * GRID_MM) / this.pano!.mmPerCol);
    const sp = this.vol!.spacing;
    const { u, v } = this.axial!;
    const out = (point[0] - line.at[0] * sp[u]) * line.out[0] + (point[1] - line.at[1] * sp[v]) * line.out[1];
    return Math.abs(out - line.offset(slice)) < MARGIN_MM;
  }

  /** Brings the cross-sections to the crosshair after it has been moved from another view. */
  private follow(): void {
    this.stale = false;
    const cross = this.host.crosshair();
    const { u, v, w } = this.axial!;
    const sp = this.vol!.spacing;
    const point: [number, number] = [(cross[u] + 0.5) * sp[u], (cross[v] + 0.5) * sp[v]];

    // If the crosshair is still on one of the planes being shown (it was only moved up or down,
    // say by scrolling the axial view), the same cross-sections stay.
    let same = !this.fresh && this.at !== null && this.cells.some((c) => c.section && this.holds(c.index, point, cross[w]));
    this.fresh = false;
    if (!same) {
      // Otherwise the middle one becomes the plane that holds the crosshair: start from the
      // nearest part of the jaw and look a little each way for the plane the point lies on.
      const start = Math.round(((this.pano!.fromVoxel(cross).col - 0.5) * this.pano!.mmPerCol) / GRID_MM);
      const reach = Math.round(20 / GRID_MM);
      let best = clamp(start, 0, this.last());
      let bestScore = Infinity;
      for (let i = Math.max(0, start - reach); i <= Math.min(this.last(), start + reach); i++) {
        // Nearly on the plane, and among those the one closest to where the search started.
        const score = Math.abs(this.aside(i, point)) + Math.abs(i - start) * GRID_MM * 0.02;
        if (score < bestScore) {
          bestScore = score;
          best = i;
        }
      }
      same = best === this.at;
      this.at = best;
      this.panX = 0;
    }
    // The pictures stay put while the crosshair moves up and down within them, and are centred
    // on it again when it would leave the middle of the view or a new place is chosen.
    const height = this.heightOf(cross[w]);
    const cell = this.cells[this.cells.length >> 1];
    const span = cell ? (cell.h / this.scale(cell)) * 0.35 : 0;
    if (!same || Math.abs(height - (this.centreB + this.panY)) > span) this.centreOn(cross[w]);
  }

  /** Works out the side-by-side pictures: as many as fit, an odd number, the chosen one in the middle. */
  private arrange(): void {
    this.cells = [];
    if (this.at === null || !this.pano || !this.vol || this.rect.w < 2 || this.rect.h < HEAD + 40) return;
    const room = this.rect.w - 2 * PAD;
    const count = room >= 5 * 84 ? 5 : room >= 3 * 84 ? 3 : 1;
    const w = (room - GAP * (count - 1)) / count;
    const h = this.rect.h - HEAD - PAD;
    const per = Math.round(APART_MM / GRID_MM);
    for (let i = 0; i < count; i++) {
      const k = i - (count >> 1);
      const index = this.at + k * per;
      const section = index >= 0 && index <= this.last() ? this.section(index) : null;
      this.cells.push({ x: PAD + i * (w + GAP), y: HEAD, w, h, k, index, section, mid: section ? section.middle(this.anchorSlice) : 0 });
    }
  }

  private scale(c: Rect): number {
    return Math.min(c.w / FIT[0], c.h / FIT[1]) * this.zoom;
  }

  /** A point of one picture (pixels from its corner) in its plane's millimetres. */
  private toPlane(c: Cell, x: number, y: number): Point {
    const s = this.scale(c);
    return [(x - c.w / 2) / s + c.mid + this.panX, (y - c.h / 2) / s + this.centreB + this.panY];
  }

  private toScreen(c: Cell, a: number, b: number): [number, number] {
    const s = this.scale(c);
    return [(a - c.mid - this.panX) * s + c.w / 2, (b - this.centreB - this.panY) * s + c.h / 2];
  }

  private texelAt(c: Cell, x: number, y: number): [number, number] {
    const [a, b] = this.toPlane(c, x, y);
    const sp = this.vol!.spacing;
    return [(a - c.section!.left) / Math.min(sp[this.axial!.u], sp[this.axial!.v]), b / sp[this.axial!.w]];
  }

  private view(c: Cell): PaneView {
    return {
      frame: c.section!.frame,
      width: c.w,
      height: c.h,
      toScreen: (a, b) => this.toScreen(c, a, b),
      toPlane: (x, y) => this.toPlane(c, x, y),
      left: this.rect.x + c.x,
      top: this.rect.y + c.y,
    };
  }

  /** The picture showing a given plane, for the measurement layer and the magnifier. */
  surface(key: string): SectionSurface | null {
    const c = this.cells.find((q) => q.section?.frame.key === key);
    if (!c || this.rect.w < 2) return null;
    return {
      view: this.view(c),
      rect: { x: this.rect.x + c.x, y: this.rect.y + c.y, w: c.w, h: c.h },
      bounds: this.rect,
      slot: SLOT + this.cells.indexOf(c),
      texelAt: (x, y) => this.texelAt(c, x, y),
    };
  }

  /** With a measuring tool chosen, the point under the pointer, for the magnifier. */
  loupePoint(): { key: string; point: Point } | null {
    const h = this.hover;
    if (!h || this.drag || !MEASURE[this.host.tool()] || !h.cell.section) return null;
    return { key: h.cell.section.frame.key, point: this.toPlane(h.cell, h.x, h.y) };
  }

  /** Where each cross-section crosses an axial slice, as line ends in the axial view's millimetres. */
  traces(slice: number): { a: [number, number]; b: [number, number]; middle: boolean }[] {
    if (this.rect.w < 2) return [];
    return this.cells.flatMap((c) => {
      const s = c.section;
      if (!s) return [];
      const off = ORIGIN_MM - s.middle(slice);
      const end = (t: number): [number, number] => [s.base[0] + (off + t) * s.out[0], s.base[1] + (off + t) * s.out[1]];
      return [{ a: end(TRACE_MM), b: end(-TRACE_MM), middle: c.k === 0 }];
    });
  }

  /**
   * For the panoramic: the image column of each cross-section, and how far above and below the
   * crosshair's height they reach on screen (mm).
   */
  marks(): { cols: number[]; middle: number; up: number; down: number } | null {
    const cell = this.cells[this.cells.length >> 1];
    if (!cell || this.rect.w < 2 || !this.pano) return null;
    const shown = this.cells.filter((c) => c.section);
    const height = this.heightOf(this.host.crosshair()[this.axial!.w]);
    return {
      cols: shown.map((c) => (c.index * GRID_MM) / this.pano!.mmPerCol),
      middle: shown.findIndex((c) => c.k === 0),
      up: height - this.toPlane(cell, 0, 0)[1],
      down: this.toPlane(cell, 0, cell.h)[1] - height,
    };
  }

  private zoomAt(c: Cell, x: number, y: number, factor: number): void {
    const before = this.toPlane(c, x, y);
    this.zoom = clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    const after = this.toPlane(c, x, y);
    this.panX += before[0] - after[0];
    this.panY += before[1] - after[1];
    this.host.invalidate();
  }

  /**
   * The wheel, over these pictures or over the panoramic: steps every cross-section along the
   * jaw. A mouse wheel moves one step for each notch; a trackpad's small movements add up to steps.
   */
  wheel(delta: number): void {
    if (!this.pano || !this.vol) return;
    if (this.at === null || this.stale) {
      // Not yet brought to the crosshair. On screen that is done the usual way; hidden (the
      // panoramic filling the window), the nearest place along the jaw is near enough to start from.
      if (this.rect.w >= 2) {
        this.arrange();
        this.follow();
      } else {
        this.at = clamp(Math.round(((this.pano.fromVoxel(this.host.crosshair()).col - 0.5) * this.pano.mmPerCol) / GRID_MM), 0, this.last());
      }
    }
    let steps: number;
    if (Math.abs(delta) >= 40) {
      steps = Math.sign(delta) * Math.max(1, Math.round(Math.abs(delta) / 100));
      this.wheelAcc = 0;
    } else {
      this.wheelAcc += delta;
      steps = Math.trunc(this.wheelAcc / 16);
      this.wheelAcc -= steps * 16;
    }
    this.step(steps);
  }

  /** Moves every cross-section along the jaw, and the crosshair with them at its own height. */
  private step(steps: number): void {
    if (this.at === null || !this.pano || !this.vol || !steps) return;
    const next = clamp(this.at + steps * Math.round(STEP_MM / GRID_MM), 0, this.last());
    if (next === this.at) return;
    this.at = next;
    this.arrange();
    const { u, v, w } = this.axial!;
    const sp = this.vol.spacing;
    const slice = this.host.crosshair()[w];
    const line = this.pano.section((next * GRID_MM) / this.pano.mmPerCol);
    const off = line.offset(slice);
    const voxel: Vec3 = [0, 0, 0];
    voxel[u] = line.at[0] + (off * line.out[0]) / sp[u];
    voxel[v] = line.at[1] + (off * line.out[1]) / sp[v];
    voxel[w] = slice + 0.5;
    this.host.moveTo(voxel);
    this.host.invalidate();
  }

  // ---- input ----------------------------------------------------------------------------

  private local(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  /** The picture under a point of the pane, or the nearest one sideways. */
  private cellAt(x: number): Cell | null {
    let best: Cell | null = null;
    for (const c of this.cells) {
      if (!c.section) continue;
      if (!best || Math.abs(x - c.x - c.w / 2) < Math.abs(x - best.x - best.w / 2)) best = c;
    }
    return best;
  }

  private navigate(c: Cell, x: number, y: number): void {
    const p = voxelAt(c.section!.frame, this.toPlane(c, x, y));
    if (p.some((q, a) => q < 0 || q >= this.vol!.dims[a])) return;
    this.host.pick(p);
  }

  private bind(): void {
    const e = this.el;
    const onControl = (ev: Event) => !!(ev.target as HTMLElement).closest?.('.pane-tools');

    e.addEventListener('pointerdown', (ev) => {
      if (onControl(ev)) return;
      const [px, py] = this.local(ev);
      const cell = this.cellAt(px);
      if (!cell) return;
      e.setPointerCapture(ev.pointerId);
      this.pointers.set(ev.pointerId, { x: px, y: py });
      this.hover = null;
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        if (this.drag?.mode === 'measure') this.host.marks().pointerUp(this.view(this.drag.cell));
        this.drag = null;
        this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
        return;
      }
      if (this.pointers.size > 2) return;

      const x = px - cell.x;
      const y = py - cell.y;
      const tool = this.host.tool();
      let mode: Mode = tool === 'pan' ? 'pan' : tool === 'scroll' ? 'step' : tool === 'zoom' ? 'zoom' : tool === 'window' ? 'window' : 'navigate';
      if (ev.button === 1 || ev.shiftKey) mode = 'pan';
      else if (ev.button === 2) mode = 'window';
      else if (ev.ctrlKey || ev.metaKey) mode = 'zoom';
      else {
        // Existing measurements first, then whatever the tool starts.
        const taken = this.host.marks().pointerDown(this.view(cell), x, y, MEASURE[tool] ?? null, ev.pointerType === 'touch' ? 12 : 6);
        if (taken === 'done') {
          ev.preventDefault();
          return;
        }
        if (taken === 'drag') mode = 'measure';
      }
      this.drag = { mode, cell, x, y, ax: x, ay: y, acc: 0 };
      if (mode === 'navigate') this.navigate(cell, x, y);
      ev.preventDefault();
    });

    e.addEventListener('pointermove', (ev) => {
      const [px, py] = this.local(ev);
      const known = this.pointers.get(ev.pointerId);
      if (known) {
        known.x = px;
        known.y = py;
      }
      if (this.pinch && this.pointers.size >= 2) {
        const [a, b] = [...this.pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const cell = this.cellAt(mx);
        if (!cell) return;
        const s = this.scale(cell);
        this.panX -= (mx - this.pinch.mx) / s;
        this.panY -= (my - this.pinch.my) / s;
        if (this.pinch.dist > 0) this.zoomAt(cell, mx - cell.x, my - cell.y, dist / this.pinch.dist);
        this.pinch = { dist, mx, my };
        this.host.invalidate();
        return;
      }
      const d = this.drag;
      if (!d || !known) {
        const cell = ev.pointerType !== 'touch' && !onControl(ev) && py >= HEAD ? this.cellAt(px) : null;
        this.hover = cell ? { cell, x: px - cell.x, y: py - cell.y } : null;
        e.style.cursor = cell ? (this.host.marks().hover(this.view(cell), px - cell.x, py - cell.y, 6) ?? '') : '';
        this.host.invalidate();
        return;
      }
      // A drag stays with the picture it started on, even when the pointer leaves it.
      const c = d.cell;
      const x = px - c.x;
      const y = py - c.y;
      const dx = x - d.x;
      const dy = y - d.y;
      d.x = x;
      d.y = y;
      if (d.mode === 'measure') this.host.marks().pointerMove(this.view(c), x, y);
      else if (d.mode === 'navigate') this.navigate(c, x, y);
      else if (d.mode === 'pan') {
        const s = this.scale(c);
        this.panX -= dx / s;
        this.panY -= dy / s;
        this.host.invalidate();
      } else if (d.mode === 'zoom') this.zoomAt(c, d.ax, d.ay, Math.exp(-dy * 0.01));
      else if (d.mode === 'step') {
        d.acc += dy;
        const steps = Math.trunc(d.acc / 8);
        d.acc -= steps * 8;
        this.step(steps);
      } else {
        const [center, width] = this.host.window();
        const k = clamp(width / 400, 0.5, 24);
        this.host.setWindow(center + dy * k, width + dx * k);
        const [c2, w2] = this.host.window();
        this.host.tag(this.rect.x + px, this.rect.y + py, `L ${c2}  W ${w2}`);
      }
    });

    const end = (ev: PointerEvent) => {
      this.pointers.delete(ev.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      if (this.drag?.mode === 'measure') this.host.marks().pointerUp(this.view(this.drag.cell));
      this.drag = null;
      this.host.tag(0, 0, null);
      this.host.invalidate();
    };
    e.addEventListener('pointerup', end);
    e.addEventListener('pointercancel', end);
    e.addEventListener('pointerleave', () => {
      this.hover = null;
      e.style.cursor = '';
      this.host.invalidate();
    });
    e.addEventListener(
      'wheel',
      (ev) => {
        const [px, py] = this.local(ev);
        const cell = this.cellAt(px);
        if (!cell) return;
        ev.preventDefault();
        const delta = ev.deltaMode === 1 ? ev.deltaY * 33 : ev.deltaMode === 2 ? ev.deltaY * 400 : ev.deltaY;
        if (ev.ctrlKey || ev.metaKey) {
          this.zoomAt(cell, px - cell.x, py - cell.y, Math.exp(-clamp(delta, -40, 40) * 0.01));
          return;
        }
        // As on the slice views, the wheel moves through the scan: here, along the jaw.
        this.wheel(delta);
      },
      { passive: false },
    );
    e.addEventListener('dblclick', (ev) => {
      if (this.cells.length && !onControl(ev)) this.host.toggleMaximise();
    });
    e.addEventListener('contextmenu', (ev) => ev.preventDefault());
  }

  // ---- drawing --------------------------------------------------------------------------

  /** Builds and uploads whatever changed and returns how to draw each picture. Nothing is done while hidden. */
  prepare(dpr: number): PaneDraw[] {
    if (!this.pano || !this.vol || this.rect.w < 2 || this.rect.h < 2) {
      this.cells = [];
      return [];
    }
    if (this.stale) {
      this.arrange();
      this.follow();
    }
    this.arrange();
    const sp = this.vol.spacing;
    const texel = Math.min(sp[this.axial!.u], sp[this.axial!.v], sp[this.axial!.w]);
    const draws: PaneDraw[] = [];
    this.cells.forEach((c, i) => {
      const s = c.section;
      if (!s) return;
      if (this.uploaded[i] !== s) {
        this.renderer.upload(SLOT + i, { data: s.image, width: s.cols, height: s.rows });
        this.uploaded[i] = s;
      }
      const x0 = Math.round((this.rect.x + c.x) * dpr);
      const y0 = Math.round((this.rect.y + c.y) * dpr);
      const x1 = Math.round((this.rect.x + c.x + c.w) * dpr);
      const y1 = Math.round((this.rect.y + c.y + c.h) * dpr);
      const o = this.texelAt(c, 0, 0);
      const ax = this.texelAt(c, 1 / dpr, 0);
      const ay = this.texelAt(c, 0, 1 / dpr);
      draws.push({
        slot: SLOT + i, x: x0, y: y0, w: x1 - x0, h: y1 - y0,
        rowX: [ax[0] - o[0], ay[0] - o[0], o[0]],
        rowY: [ax[1] - o[1], ay[1] - o[1], o[1]],
        texPerPx: 1 / (this.scale(c) * dpr * texel),
      });
    });
    return draws;
  }

  overlay(ctx: CanvasRenderingContext2D, dpr: number): void {
    const zoom = Math.abs(this.zoom - 1) > 0.005 ? `  ·  ${this.zoom.toFixed(1)}×` : '';
    const title = this.rect.w < 330 ? 'Cross-sections' : `Cross-sections  ·  ${APART_MM} mm apart  ·  ${THICK_MM} mm thick${zoom}`;
    if (this.title.textContent !== title) this.title.textContent = title;
    const none = !this.host.hasImplants();
    if (this.toImplant.hidden !== none) this.toImplant.hidden = none;
    if (!this.cells.length || !this.vol) return;

    const height = this.heightOf(this.host.crosshair()[this.axial!.w]);
    const text = (label: string, x: number, y: number, color = 'rgba(255,255,255,0.9)') => {
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.lineWidth = 3;
      ctx.strokeText(label, x, y);
      ctx.fillStyle = color;
      ctx.fillText(label, x, y);
    };
    this.cells.forEach((c, i) => {
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, (this.rect.x + c.x) * dpr, (this.rect.y + c.y) * dpr);
      ctx.beginPath();
      ctx.rect(0, 0, c.w, c.h);
      ctx.clip();
      ctx.lineJoin = 'round';
      if (c.section) {
        if (this.host.showLines()) {
          // Where the axial slice cuts through, in the axial view's colour.
          const y = Math.round(this.toScreen(c, 0, height)[1]) + 0.5;
          ctx.strokeStyle = AXIAL;
          ctx.globalAlpha = 0.8;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(20, y);
          ctx.lineTo(c.w - 20, y);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
        this.host.marks().draw(ctx, this.view(c));

        ctx.font = `600 12px ${FONT}`;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        text('B', 6, c.h / 2);
        ctx.textAlign = 'right';
        text('L', c.w - 6, c.h / 2);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.font = `${c.k === 0 ? '600 ' : ''}12px ${FONT}`;
        text(c.k === 0 ? 'Here' : `${c.k > 0 ? '+' : '−'}${Math.abs(c.k) * APART_MM} mm`, 6, c.h - 5, c.k === 0 ? COLOR : undefined);

        if (this.hover?.cell === c) {
          const value = valueAt(this.vol!, voxelAt(c.section.frame, this.toPlane(c, this.hover.x, this.hover.y)));
          if (!Number.isNaN(value)) {
            ctx.font = `11px ${FONT}`;
            ctx.textBaseline = 'top';
            text(`Grey value ${Math.round(value)}`, 6, 5);
          }
        }
        if (i === this.cells.length - 1) {
          // One scale bar serves them all: they share a zoom.
          const s = this.scale(c);
          let mm = 1;
          for (const step of [1, 2, 5, 10, 20, 50]) if (step * s <= clamp(c.w * 0.45, 30, 120)) mm = step;
          const len = mm * s;
          const bx = c.w - 8 - len;
          const by = c.h - 8;
          ctx.strokeStyle = 'rgba(0,0,0,0.75)';
          ctx.lineWidth = 3.5;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + len, by);
          ctx.stroke();
          ctx.strokeStyle = 'rgba(255,255,255,0.9)';
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.font = `11px ${FONT}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          text(`${mm} mm`, bx + len / 2, by - 3);
        }
      }
      ctx.strokeStyle = c.k === 0 ? COLOR : 'rgba(255,255,255,0.14)';
      ctx.lineWidth = c.k === 0 ? 3 : 2;
      ctx.strokeRect(0, 0, c.w, c.h);
      ctx.restore();
    });
  }
}
