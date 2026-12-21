// The cut view: a slice through the scan along a line drawn on one of the standard views.
// The cut stands perpendicular to the view it was drawn on, so a line drawn on the axial view
// gives an upright slice in which anything lying along that line, such as an angled implant,
// appears straight and at its true length.

import { panePlanes, type PaneKind, type Vec3, type Volume } from '../volume';
import { voxelAt, valueAt, type Frame, type Measurements, type MeasureKind, type PaneView, type Point } from './measure';
import type { PaneDraw, SliceRenderer } from './renderer';

/** A cut: the view it was drawn on and the line's two ends in that view's millimetre coordinates. */
export interface CutDef {
  source: PaneKind;
  a: Point;
  b: Point;
}

export interface CutHost {
  tool(): string;
  marks(): Measurements;
  navigate(voxel: Vec3): void;
  invalidate(): void;
  tag(x: number, y: number, text: string | null): void;
  window(): [number, number];
  setWindow(center: number, width: number): void;
  toggleMaximise(): void;
  close(): void;
}

const SLOT = 4;
const COLOR = '#ffa94d';
const MIN_ZOOM = 0.3;
const MAX_ZOOM = 40;
const ICON_EXPAND = '<svg viewBox="0 0 24 24"><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/></svg>';
const ICON_RESET = '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4v5h5"/></svg>';
const ICON_CLOSE = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const MEASURE: Record<string, MeasureKind> = { ruler: 'ruler', angle: 'angle', roi: 'roi' };

type Mode = 'navigate' | 'pan' | 'zoom' | 'window' | 'measure';

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function child<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent: HTMLElement): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  parent.appendChild(e);
  return e;
}

export class CutPane {
  readonly el: HTMLElement;
  rect = { x: 0, y: 0, w: 0, h: 0 };
  def: CutDef | null = null;
  private title: HTMLElement;
  private readout: HTMLElement;
  private vol: Volume | null = null;
  private frame: Frame | null = null;
  private image: Int16Array | null = null;
  private cols = 0;
  private rows = 0;
  private mmPerCol = 1;
  private mmPerRow = 1;
  /** True when the picture's rows run opposite to the plane's second coordinate. */
  private flip = false;
  private dirty = false;
  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: { mode: Mode; x: number; y: number; ax: number; ay: number } | null = null;
  private hover: { x: number; y: number } | null = null;

  constructor(grid: HTMLElement, private renderer: SliceRenderer, private host: CutHost) {
    const e = (this.el = child('div', 'pane cut-pane', grid));
    e.style.setProperty('--plane', COLOR);
    this.title = child('div', 'pane-title', child('div', 'pane-head', e));
    this.readout = child('div', 'pane-readout', e);
    const tools = child('div', 'pane-tools', e);
    const button = (icon: string, title: string, action: () => void) => {
      const b = child('button', 'pane-btn', tools);
      b.innerHTML = icon;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.addEventListener('click', action);
    };
    button(ICON_RESET, 'Reset this view’s zoom and position', () => this.reset());
    button(ICON_EXPAND, 'Show only the cut, or go back', () => this.host.toggleMaximise());
    button(ICON_CLOSE, 'Close the cut', () => this.host.close());
    this.bind();
  }

  setVolume(vol: Volume | null): void {
    this.vol = vol;
    this.def = null;
    this.frame = null;
    this.image = null;
    this.reset();
  }

  reset(): void {
    this.zoom = 1;
    this.panX = this.panY = 0;
    this.host.invalidate();
  }

  /** The cut's key: measurements made on a cut reappear only on that same cut. */
  static keyOf(d: CutDef): string {
    return `cut:${d.source}:${[...d.a, ...d.b].map((v) => v.toFixed(2)).join(',')}`;
  }

  /** Sets the line and rebuilds the slice through it. */
  setDef(def: CutDef | null): void {
    this.def = def;
    const vol = this.vol;
    if (!def || !vol) {
      this.frame = null;
      this.image = null;
      this.host.invalidate();
      return;
    }
    const plane = panePlanes(vol).find((p) => p.kind === def.source)!;
    const { u, v, w } = plane;
    const sp = vol.spacing;
    const len = Math.hypot(def.b[0] - def.a[0], def.b[1] - def.a[1]) || 1;
    const dir: Point = [(def.b[0] - def.a[0]) / len, (def.b[1] - def.a[1]) / len];

    // Extend the line both ways to the edges of the scan.
    let s0 = -Infinity;
    let s1 = Infinity;
    const limits = [vol.dims[u] * sp[u], vol.dims[v] * sp[v]];
    for (let k = 0; k < 2; k++) {
      if (Math.abs(dir[k]) < 1e-9) continue;
      const t0 = (0 - def.a[k]) / dir[k];
      const t1 = (limits[k] - def.a[k]) / dir[k];
      s0 = Math.max(s0, Math.min(t0, t1));
      s1 = Math.min(s1, Math.max(t0, t1));
    }
    if (!(s1 > s0)) {
      s0 = 0;
      s1 = len;
    }

    const o: Vec3 = [0, 0, 0];
    o[u] = (def.a[0] + s0 * dir[0]) / sp[u];
    o[v] = (def.a[1] + s0 * dir[1]) / sp[v];
    const eu: Vec3 = [0, 0, 0];
    eu[u] = dir[0] / sp[u];
    eu[v] = dir[1] / sp[v];
    const ev: Vec3 = [0, 0, 0];
    ev[w] = 1 / sp[w];
    this.frame = { key: CutPane.keyOf(def), label: 'Cut', color: 'cut', o, eu, ev, home: { cut: def } };
    // Up and down on the cut follow the way the wheel scrolls the view it was drawn on, so a cut
    // drawn on the axial view has the head at the top.
    this.flip = plane.flipW;

    // One picture column per voxel-width along the line, one row per voxel along the cut's depth.
    this.mmPerCol = Math.min(sp[u], sp[v]);
    this.mmPerRow = sp[w];
    this.cols = Math.max(2, Math.round((s1 - s0) / this.mmPerCol));
    this.rows = vol.dims[w];
    const n = this.cols * this.rows;
    if (!this.image || this.image.length !== n) this.image = new Int16Array(n);

    // Every row uses the same four neighbours and weights per column, so work them out once.
    const strides = [1, vol.dims[0], vol.dims[0] * vol.dims[1]];
    const base = new Int32Array(this.cols).fill(-1);
    const wx = new Float32Array(this.cols);
    const wy = new Float32Array(this.cols);
    for (let c = 0; c < this.cols; c++) {
      const s = (c + 0.5) * this.mmPerCol;
      const fu = o[u] + s * eu[u] - 0.5;
      const fv = o[v] + s * eu[v] - 0.5;
      const iu = Math.floor(fu);
      const iv = Math.floor(fv);
      if (iu < 0 || iv < 0 || iu >= vol.dims[u] - 1 || iv >= vol.dims[v] - 1) continue;
      base[c] = iu * strides[u] + iv * strides[v];
      wx[c] = fu - iu;
      wy[c] = fv - iv;
    }
    const d = vol.data;
    const su = strides[u];
    const sv = strides[v];
    const out = this.image;
    for (let r = 0; r < this.rows; r++) {
      const depth = r * strides[w];
      const row = r * this.cols;
      for (let c = 0; c < this.cols; c++) {
        const b = base[c];
        if (b < 0) {
          out[row + c] = -2000;
          continue;
        }
        const p = depth + b;
        const top = d[p] * (1 - wx[c]) + d[p + su] * wx[c];
        const bottom = d[p + sv] * (1 - wx[c]) + d[p + sv + su] * wx[c];
        out[row + c] = Math.round(top * (1 - wy[c]) + bottom * wy[c]);
      }
    }
    this.dirty = true;
    this.host.invalidate();
  }

  // ---- geometry: plane millimetres (a along the line, b into the depth) <-> view pixels ----

  private size(): [number, number] {
    return [this.cols * this.mmPerCol, this.rows * this.mmPerRow];
  }

  private scale(): number {
    const [w, h] = this.size();
    return Math.min(this.rect.w / w, this.rect.h / h) * 0.96 * this.zoom;
  }

  /** View pixel to picture millimetres (across, down). */
  private toImage(x: number, y: number): [number, number] {
    const [w, h] = this.size();
    const s = this.scale();
    return [(x - this.rect.w / 2) / s + w / 2 + this.panX, (y - this.rect.h / 2) / s + h / 2 + this.panY];
  }

  private toPlane(x: number, y: number): Point {
    const [u, v] = this.toImage(x, y);
    return [u, this.flip ? this.size()[1] - v : v];
  }

  private toScreen(a: number, b: number): [number, number] {
    const [w, h] = this.size();
    const s = this.scale();
    const v = this.flip ? h - b : b;
    return [(a - w / 2 - this.panX) * s + this.rect.w / 2, (v - h / 2 - this.panY) * s + this.rect.h / 2];
  }

  /** This view as the measurement layer sees it, or null when there is no cut. */
  view(): PaneView | null {
    if (!this.frame) return null;
    return {
      frame: this.frame,
      width: this.rect.w,
      height: this.rect.h,
      toScreen: (a, b) => this.toScreen(a, b),
      toPlane: (x, y) => this.toPlane(x, y),
    };
  }

  /** Picture texel under a view pixel, for drawing and for the magnifier. */
  texelAt(x: number, y: number): [number, number] {
    const [a, b] = this.toPlane(x, y);
    return [a / this.mmPerCol, b / this.mmPerRow];
  }

  get slot(): number {
    return SLOT;
  }

  texelsPerPixel(dpr: number): number {
    return 1 / (this.scale() * dpr * Math.min(this.mmPerCol, this.mmPerRow));
  }

  private zoomAt(x: number, y: number, factor: number): void {
    const before = this.toImage(x, y);
    this.zoom = clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    const after = this.toImage(x, y);
    this.panX += before[0] - after[0];
    this.panY += before[1] - after[1];
    this.host.invalidate();
  }

  // ---- input ----------------------------------------------------------------------------

  private local(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private navigate(x: number, y: number): void {
    if (!this.frame || !this.vol) return;
    const p = voxelAt(this.frame, this.toPlane(x, y));
    if (p.some((c, a) => c < 0 || c >= this.vol!.dims[a])) return;
    this.host.navigate(p.map(Math.floor) as Vec3);
  }

  private bind(): void {
    const e = this.el;
    const onControl = (ev: Event) => !!(ev.target as HTMLElement).closest?.('.pane-tools');

    e.addEventListener('pointerdown', (ev) => {
      const view = this.view();
      if (!view || onControl(ev)) return;
      e.setPointerCapture(ev.pointerId);
      const [x, y] = this.local(ev);
      this.pointers.set(ev.pointerId, { x, y });
      this.hover = null;
      if (this.pointers.size > 1) {
        this.drag = null;
        return;
      }
      const tool = this.host.tool();
      let mode: Mode = tool === 'pan' || tool === 'scroll' ? 'pan' : tool === 'zoom' ? 'zoom' : tool === 'window' ? 'window' : 'navigate';
      if (ev.button === 1 || ev.shiftKey) mode = 'pan';
      else if (ev.button === 2) mode = 'window';
      else if (ev.ctrlKey || ev.metaKey) mode = 'zoom';
      else {
        const taken = this.host.marks().pointerDown(view, x, y, MEASURE[tool] ?? null, ev.pointerType === 'touch' ? 12 : 6);
        if (taken === 'done') {
          ev.preventDefault();
          return;
        }
        if (taken === 'drag') mode = 'measure';
      }
      this.drag = { mode, x, y, ax: x, ay: y };
      if (mode === 'navigate') this.navigate(x, y);
      ev.preventDefault();
    });

    e.addEventListener('pointermove', (ev) => {
      const view = this.view();
      if (!view) return;
      const [x, y] = this.local(ev);
      const known = this.pointers.get(ev.pointerId);
      if (known) {
        known.x = x;
        known.y = y;
      }
      const d = this.drag;
      if (!d || !known) {
        if (ev.pointerType !== 'touch' && !onControl(ev)) {
          this.hover = { x, y };
          e.style.cursor = this.host.marks().hover(view, x, y, 6) ?? '';
          this.host.invalidate();
        }
        return;
      }
      const dx = x - d.x;
      const dy = y - d.y;
      d.x = x;
      d.y = y;
      if (d.mode === 'measure') this.host.marks().pointerMove(view, x, y);
      else if (d.mode === 'navigate') this.navigate(x, y);
      else if (d.mode === 'pan') {
        const s = this.scale();
        this.panX -= dx / s;
        this.panY -= dy / s;
        this.host.invalidate();
      } else if (d.mode === 'zoom') this.zoomAt(d.ax, d.ay, Math.exp(-dy * 0.01));
      else {
        const [center, width] = this.host.window();
        const k = clamp(width / 400, 0.5, 24);
        this.host.setWindow(center + dy * k, width + dx * k);
        const [c2, w2] = this.host.window();
        this.host.tag(this.rect.x + x, this.rect.y + y, `L ${c2}  W ${w2}`);
      }
    });

    const end = (ev: PointerEvent) => {
      const view = this.view();
      this.pointers.delete(ev.pointerId);
      if (this.drag?.mode === 'measure' && view) this.host.marks().pointerUp(view);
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
        if (!this.frame) return;
        ev.preventDefault();
        const [x, y] = this.local(ev);
        const px = ev.deltaMode === 1 ? ev.deltaY * 33 : ev.deltaMode === 2 ? ev.deltaY * 400 : ev.deltaY;
        // A cut has no neighbouring slices to step through, so the wheel zooms.
        this.zoomAt(x, y, Math.exp(-clamp(px, -40, 40) * 0.01));
      },
      { passive: false },
    );
    e.addEventListener('dblclick', (ev) => {
      if (this.frame && !onControl(ev)) this.host.toggleMaximise();
    });
    e.addEventListener('contextmenu', (ev) => ev.preventDefault());
  }

  // ---- drawing --------------------------------------------------------------------------

  /** Uploads the picture if it changed and returns how to draw it, or null when hidden. */
  prepare(dpr: number): PaneDraw | null {
    if (!this.image || !this.frame || this.rect.w < 2 || this.rect.h < 2) return null;
    if (this.dirty) {
      this.renderer.upload(SLOT, { data: this.image, width: this.cols, height: this.rows });
      this.dirty = false;
    }
    const x0 = Math.round(this.rect.x * dpr);
    const y0 = Math.round(this.rect.y * dpr);
    const x1 = Math.round((this.rect.x + this.rect.w) * dpr);
    const y1 = Math.round((this.rect.y + this.rect.h) * dpr);
    const o = this.texelAt(0, 0);
    const ax = this.texelAt(1 / dpr, 0);
    const ay = this.texelAt(0, 1 / dpr);
    return {
      slot: SLOT, x: x0, y: y0, w: x1 - x0, h: y1 - y0,
      rowX: [ax[0] - o[0], ay[0] - o[0], o[0]],
      rowY: [ax[1] - o[1], ay[1] - o[1], o[1]],
      texPerPx: this.texelsPerPixel(dpr),
    };
  }

  overlay(ctx: CanvasRenderingContext2D, dpr: number): void {
    const view = this.view();
    const length = this.def ? Math.hypot(this.def.b[0] - this.def.a[0], this.def.b[1] - this.def.a[1]) : 0;
    const zoom = Math.abs(this.zoom - 1) > 0.005 ? `  ·  ${this.zoom.toFixed(1)}×` : '';
    const title = view ? `Cut  ·  line ${length.toFixed(1)} mm${zoom}` : 'Cut';
    if (this.title.textContent !== title) this.title.textContent = title;
    let text = '';
    if (view && this.hover && this.vol) {
      const value = valueAt(this.vol, voxelAt(view.frame, this.toPlane(this.hover.x, this.hover.y)));
      if (!Number.isNaN(value)) text = `Grey value ${Math.round(value)}`;
    }
    if (this.readout.textContent !== text) this.readout.textContent = text;
    if (!view || this.rect.w < 2 || this.rect.h < 2) return;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, this.rect.x * dpr, this.rect.y * dpr);
    ctx.beginPath();
    ctx.rect(0, 0, this.rect.w, this.rect.h);
    ctx.clip();
    this.host.marks().draw(ctx, view);

    // Scale bar, as on the slice views.
    const s = this.scale();
    const target = clamp(this.rect.w * 0.22, 50, 180);
    let mm = 0.1;
    for (const step of [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200]) if (step * s <= target) mm = step;
    const len = mm * s;
    const bx = this.rect.w - 16 - len;
    const by = this.rect.h - 16;
    ctx.strokeStyle = ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(bx, by - 4);
    ctx.lineTo(bx, by);
    ctx.lineTo(bx + len, by);
    ctx.lineTo(bx + len, by - 4);
    ctx.stroke();
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${mm} mm`, bx + len / 2, by - 4);
    ctx.restore();
  }
}
