// The three linked views: layout, slice positions, zoom/pan, brightness/contrast, and
// every pointer, wheel and touch interaction.

import { extractSlice, panePlanes, voxelToPatient, voxelValue, type PaneKind, type PanePlane, type Vec3, type Volume } from '../volume';
import { SliceRenderer, type PaneDraw } from './renderer';

export type Tool = 'crosshair' | 'scroll' | 'window' | 'pan' | 'zoom';
export type Layout = 'row' | 'focus';

export interface ViewerEvents {
  onWindow(center: number, width: number): void;
  onTool(tool: Tool): void;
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

interface Pane {
  kind: PaneKind;
  plane: PanePlane | null;
  el: HTMLElement;
  title: HTMLElement;
  readout: HTMLElement;
  zoomLabel: HTMLElement;
  edge: HTMLElement[];
  zoom: number;
  panU: number;
  panV: number;
  dirty: boolean;
  scratch: Int16Array | null;
  /** Position inside the stage in CSS pixels; zero-sized when hidden. */
  rect: { x: number; y: number; w: number; h: number };
  wheelAcc: number;
}

type DragMode = Tool;

interface Drag {
  pane: Pane;
  mode: DragMode;
  x: number;
  y: number;
  acc: number;
  /** Where a zoom drag started, so the image grows around that point. */
  ax: number;
  ay: number;
}

function el(tag: string, cls: string, parent: HTMLElement): HTMLElement {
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
  private panes: Pane[] = [];
  private vol: Volume | null = null;
  private cross: Vec3 = [0, 0, 0];
  private center = 400;
  private width = 2000;
  private defaultWindow: [number, number] = [400, 2000];
  private tool: Tool = 'crosshair';
  private layout: Layout = 'row';
  private maximised: Pane | null = null;
  private focus: Pane;
  private active: Pane;
  private showCross = true;
  private smooth = true;
  private invert = false;
  private frameQueued = false;
  private loadRedraw: number | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: Drag | null = null;
  private pinch: { pane: Pane; dist: number; mx: number; my: number } | null = null;
  private hover: { pane: Pane; x: number; y: number } | null = null;

  constructor(private stage: HTMLElement, private events: ViewerEvents) {
    this.glCanvas = el('canvas', 'layer', stage) as HTMLCanvasElement;
    this.overlay = el('canvas', 'layer', stage) as HTMLCanvasElement;
    this.ctx = this.overlay.getContext('2d')!;
    this.renderer = new SliceRenderer(this.glCanvas);
    this.renderer.onRestore = () => {
      for (const p of this.panes) p.dirty = true;
      this.invalidate();
    };
    this.grid = el('div', 'panes layout-row', stage);

    for (const kind of KINDS) {
      const pe = el('div', 'pane', this.grid);
      pe.style.setProperty('--plane', COLORS[kind]);
      const head = el('div', 'pane-head', pe);
      const title = el('div', 'pane-title', head);
      const zoomLabel = el('div', 'pane-zoom', pe);
      const readout = el('div', 'pane-readout', pe);
      const edge = ['left', 'right', 'top', 'bottom'].map((side) => el('div', `edge edge-${side}`, pe));
      const pane: Pane = {
        kind, plane: null, el: pe, title, readout, zoomLabel, edge,
        zoom: 1, panU: 0, panV: 0, dirty: true, scratch: null,
        rect: { x: 0, y: 0, w: 0, h: 0 }, wheelAcc: 0,
      };
      this.panes.push(pane);
      this.bind(pane);
    }
    this.focus = this.active = this.panes[0];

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

  setWindow(center: number, width: number): void {
    this.center = Math.round(center);
    this.width = Math.max(1, Math.round(width));
    this.events.onWindow(this.center, this.width);
    this.invalidate();
  }

  setTool(tool: Tool): void {
    this.tool = tool;
    this.grid.dataset.tool = tool;
    this.events.onTool(tool);
  }

  setLayout(layout: Layout): void {
    this.layout = layout;
    this.maximised = null;
    this.focus = this.active;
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

  reset(): void {
    if (!this.vol) return;
    for (const p of this.panes) {
      p.zoom = 1;
      p.panU = p.panV = 0;
    }
    const d = this.vol.dims;
    this.moveCross([d[0] >> 1, d[1] >> 1, d[2] >> 1]);
    this.setWindow(this.defaultWindow[0], this.defaultWindow[1]);
  }

  /** Steps the view under the pointer (or the last one used) through its slices. */
  scrollActive(steps: number): void {
    this.scrollBy(this.active, steps);
  }

  toggleMaximise(): void {
    this.maximised = this.maximised ? null : this.active;
    this.applyLayout();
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

  // ---- layout ---------------------------------------------------------------------------

  private applyLayout(): void {
    this.grid.className = `panes layout-${this.maximised ? 'max' : this.layout}`;
    this.grid.dataset.tool = this.tool;
    for (const p of this.panes) {
      p.el.classList.toggle('is-focus', p === (this.maximised ?? this.focus));
    }
    this.invalidate();
  }

  private measure(): void {
    const base = this.stage.getBoundingClientRect();
    for (const p of this.panes) {
      const r = p.el.getBoundingClientRect();
      p.rect = { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height };
    }
  }

  // ---- geometry -------------------------------------------------------------------------
  // "Display" coordinates are millimetres across (U) and down (V) the slice as shown.

  private sizeU(p: Pane): number {
    return this.vol!.dims[p.plane!.u] * this.vol!.spacing[p.plane!.u];
  }

  private sizeV(p: Pane): number {
    return this.vol!.dims[p.plane!.v] * this.vol!.spacing[p.plane!.v];
  }

  /** CSS pixels per millimetre. */
  private scale(p: Pane): number {
    return Math.min(p.rect.w / this.sizeU(p), p.rect.h / this.sizeV(p)) * p.zoom;
  }

  private toDisplay(p: Pane, x: number, y: number): [number, number] {
    const s = this.scale(p);
    return [(x - p.rect.w / 2) / s + this.sizeU(p) / 2 + p.panU, (y - p.rect.h / 2) / s + this.sizeV(p) / 2 + p.panV];
  }

  private toScreen(p: Pane, U: number, V: number): [number, number] {
    const s = this.scale(p);
    return [(U - this.sizeU(p) / 2 - p.panU) * s + p.rect.w / 2, (V - this.sizeV(p) / 2 - p.panV) * s + p.rect.h / 2];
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

  private zoomAt(p: Pane, x: number, y: number, factor: number): void {
    const before = this.toDisplay(p, x, y);
    p.zoom = clamp(p.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    const after = this.toDisplay(p, x, y);
    p.panU += before[0] - after[0];
    p.panV += before[1] - after[1];
    this.invalidate();
  }

  // ---- input ----------------------------------------------------------------------------

  private local(p: Pane, e: { clientX: number; clientY: number }): [number, number] {
    const r = p.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private bind(p: Pane): void {
    const e = p.el;

    e.addEventListener('pointerdown', (ev) => {
      if (!this.vol) return;
      e.setPointerCapture(ev.pointerId);
      const [x, y] = this.local(p, ev);
      this.pointers.set(ev.pointerId, { x, y });
      this.active = p;
      this.hover = null;

      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.drag = null;
        this.pinch = { pane: p, dist: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
        return;
      }
      if (this.pointers.size > 2) return;

      let mode: DragMode = this.tool;
      if (ev.button === 1) mode = 'pan';
      else if (ev.button === 2) mode = 'window';
      else if (ev.shiftKey) mode = 'pan';
      else if (ev.ctrlKey || ev.metaKey) mode = 'zoom';
      this.drag = { pane: p, mode, x, y, acc: 0, ax: x, ay: y };
      if (mode === 'crosshair') this.crossTo(p, x, y);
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
        switch (d.mode) {
          case 'crosshair':
            this.crossTo(p, x, y);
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
        this.active = p;
        this.hover = { pane: p, x, y };
        this.invalidate();
      }
    });

    const end = (ev: PointerEvent) => {
      this.pointers.delete(ev.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      // After a pinch, the finger left on the glass should not start dragging the tool.
      this.drag = null;
    };
    e.addEventListener('pointerup', end);
    e.addEventListener('pointercancel', end);
    e.addEventListener('pointerleave', () => {
      if (this.hover?.pane === p) {
        this.hover = null;
        this.invalidate();
      }
    });

    e.addEventListener(
      'wheel',
      (ev) => {
        if (!this.vol) return;
        ev.preventDefault();
        this.active = p;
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

    e.addEventListener('dblclick', () => {
      if (!this.vol) return;
      this.active = p;
      this.toggleMaximise();
    });
    e.addEventListener('contextmenu', (ev) => ev.preventDefault());
  }

  private crossTo(p: Pane, x: number, y: number): void {
    const [U, V] = this.toDisplay(p, x, y);
    const [fu, fv] = this.toVoxel(p, U, V);
    const next: Vec3 = [...this.cross];
    next[p.plane!.u] = Math.floor(fu);
    next[p.plane!.v] = Math.floor(fv);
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
      const [cx, cy] = this.toScreen(p, this.voxelToDisplay(p, 'u', this.cross[pl.u]), this.voxelToDisplay(p, 'v', this.cross[pl.v]));
      const gap = 14;
      // Stop short of the edges so the lines do not run through the orientation letters.
      const inset = 26;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.85;
      // Each line is where another view's slice cuts through this one, in that view's colour.
      const vertical = this.panes.find((o) => o.plane!.w === pl.u)!;
      const horizontal = this.panes.find((o) => o.plane!.w === pl.v)!;
      const px = Math.round(cx) + 0.5;
      const py = Math.round(cy) + 0.5;
      ctx.strokeStyle = COLORS[vertical.kind];
      ctx.beginPath();
      ctx.moveTo(px, Math.min(inset + 22, py - gap));
      ctx.lineTo(px, py - gap);
      ctx.moveTo(px, py + gap);
      ctx.lineTo(px, Math.max(h - inset, py + gap));
      ctx.stroke();
      ctx.strokeStyle = COLORS[horizontal.kind];
      ctx.beginPath();
      ctx.moveTo(Math.min(inset, px - gap), py);
      ctx.lineTo(px - gap, py);
      ctx.moveTo(px + gap, py);
      ctx.lineTo(Math.max(w - inset, px + gap), py);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Scale bar: the largest round length that fits in about a fifth of the view.
    const s = this.scale(p);
    const target = clamp(w * 0.22, 50, 180);
    let mm = 0.1;
    for (const step of [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200]) {
      if (step * s <= target) mm = step;
    }
    const len = mm * s;
    const bx = w - 14 - len;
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
    const here = voxelToPatient(vol, this.cross[0], this.cross[1], this.cross[2]);
    // Name the slice by the patient axis it steps along, e.g. "z 12.5 mm" for an axial view.
    const axis = pl.kind === 'axial' ? 2 : pl.kind === 'coronal' ? 1 : 0;
    const title = `${TITLES[p.kind]}  ${index + 1} / ${vol.dims[pl.w]}  ·  ${AXIS_NAMES[axis]} ${here[axis].toFixed(1)} mm`;
    if (p.title.textContent !== title) p.title.textContent = title;

    const zoom = Math.abs(p.zoom - 1) > 0.005 ? `${p.zoom.toFixed(p.zoom < 10 ? 1 : 0)}×` : '';
    if (p.zoomLabel.textContent !== zoom) p.zoomLabel.textContent = zoom;

    let text = '';
    if (this.hover?.pane === p) {
      const v = this.voxelAt(p, this.hover.x, this.hover.y);
      if (v) {
        const pos = voxelToPatient(vol, v[0], v[1], v[2]);
        text = `${voxelValue(vol, v[0], v[1], v[2])} HU   x ${pos[0].toFixed(1)}  y ${pos[1].toFixed(1)}  z ${pos[2].toFixed(1)} mm`;
      }
    }
    if (p.readout.textContent !== text) p.readout.textContent = text;
  }
}
