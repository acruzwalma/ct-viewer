// The panoramic view: shows the unrolled image, lets it be zoomed, panned and windowed, and
// links it to the three slice views (click a tooth to bring every view to it).

import type { Panorama, SlabPreset } from '../pano';
import type { Vec3 } from '../volume';
import { IMPLANT_COLOR, SAFETY_MM } from './implants';
import type { PaneDraw, SliceRenderer } from './renderer';

/** What the panoramic view needs from the viewer that owns it. */
export interface PanoHost {
  /** The tool selected on the rail, by name. */
  tool(): string;
  crosshair(): Vec3;
  navigate(voxel: Vec3): void;
  invalidate(): void;
  /** Shows text beside the pointer (stage coordinates), or hides it with null. */
  tag(x: number, y: number, text: string | null): void;
  toggleMaximise(): void;
  rebuild(slab: SlabPreset): void;
  /** Where the cross-sections stand: their image columns, which is the middle one, and how far (mm) they reach above and below the crosshair. */
  sections(): { cols: number[]; middle: number; up: number; down: number } | null;
  /** Each implant's two ends (voxels) and its radius (mm). */
  implants(): { top: Vec3; tip: Vec3; radius: number; chosen: boolean }[];
}

const SLOT = 3;
const COLOR = '#c9a0ff';
const SECTION_COLOR = '#74c0fc';
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 30;
const ICON_EXPAND = '<svg viewBox="0 0 24 24"><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/></svg>';
const ICON_RESET = '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4v5h5"/></svg>';

type Mode = 'navigate' | 'pan' | 'zoom' | 'window';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function child<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent: HTMLElement): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  parent.appendChild(e);
  return e;
}

export class PanoPane {
  readonly el: HTMLElement;
  private title: HTMLElement;
  private slabSelect: HTMLSelectElement;
  private image: Panorama | null = null;
  private dirty = false;
  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private center = 0;
  private width = 1;
  private busy = false;
  rect = { x: 0, y: 0, w: 0, h: 0 };
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: { mode: Mode; x: number; y: number; ax: number; ay: number } | null = null;
  private pinch: { dist: number; mx: number; my: number } | null = null;

  constructor(grid: HTMLElement, private renderer: SliceRenderer, private host: PanoHost) {
    const e = (this.el = child('div', 'pane pano-pane', grid));
    e.style.setProperty('--plane', COLOR);
    const head = child('div', 'pane-head', e);
    this.title = child('div', 'pane-title', head);
    child('div', 'edge edge-left', e).textContent = 'R';
    child('div', 'edge edge-right', e).textContent = 'L';

    const tools = child('div', 'pane-tools', e);
    this.slabSelect = child('select', 'pane-select', tools);
    this.slabSelect.title = 'Slab thickness: how much depth around the arch is included';
    for (const [value, label] of [['thin', 'Thin slab'], ['standard', 'Standard slab'], ['thick', 'Thick slab']]) {
      const o = child('option', '', this.slabSelect);
      o.value = value;
      o.textContent = label;
    }
    this.slabSelect.value = 'standard';
    this.slabSelect.addEventListener('change', () => this.host.rebuild(this.slabSelect.value as SlabPreset));
    const reset = child('button', 'pane-btn', tools);
    reset.innerHTML = ICON_RESET;
    reset.title = 'Reset this view’s zoom, position and brightness';
    reset.setAttribute('aria-label', reset.title);
    reset.addEventListener('click', () => this.reset());
    const enlarge = child('button', 'pane-btn', tools);
    enlarge.innerHTML = ICON_EXPAND;
    enlarge.title = 'Show only the panoramic, or go back';
    enlarge.setAttribute('aria-label', enlarge.title);
    enlarge.addEventListener('click', () => this.host.toggleMaximise());

    this.bind();
  }

  setImage(image: Panorama | null): void {
    const first = !this.image;
    this.image = image;
    this.dirty = !!image;
    if (image) {
      this.slabSelect.value = image.slab;
      [this.center, this.width] = image.window;
    }
    if (first || !image) {
      this.zoom = 1;
      this.panX = this.panY = 0;
    }
    this.setBusy(false);
  }

  setBusy(on: boolean): void {
    this.busy = on;
    this.slabSelect.disabled = on;
    this.host.invalidate();
  }

  reset(): void {
    this.zoom = 1;
    this.panX = this.panY = 0;
    if (this.image) [this.center, this.width] = this.image.window;
    this.host.invalidate();
  }

  // ---- geometry: image millimetres (across, down) <-> view pixels ------------------------

  private sizeMm(): [number, number] {
    const im = this.image!;
    return [im.width * im.mmPerCol, im.height * im.mmPerRow];
  }

  private scale(): number {
    const [w, h] = this.sizeMm();
    return Math.min(this.rect.w / w, this.rect.h / h) * 0.98 * this.zoom;
  }

  private toImage(x: number, y: number): [number, number] {
    const [w, h] = this.sizeMm();
    const s = this.scale();
    return [(x - this.rect.w / 2) / s + w / 2 + this.panX, (y - this.rect.h / 2) / s + h / 2 + this.panY];
  }

  private toScreen(u: number, v: number): [number, number] {
    const [w, h] = this.sizeMm();
    const s = this.scale();
    return [(u - w / 2 - this.panX) * s + this.rect.w / 2, (v - h / 2 - this.panY) * s + this.rect.h / 2];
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
    const im = this.image!;
    const [u, v] = this.toImage(x, y);
    const col = u / im.mmPerCol;
    const row = v / im.mmPerRow;
    if (col < 0 || row < 0 || col >= im.width || row >= im.height) return;
    this.host.navigate(im.toVoxel(col, row));
  }

  private bind(): void {
    const e = this.el;
    const onControl = (ev: Event) => !!(ev.target as HTMLElement).closest?.('.pane-tools');

    e.addEventListener('pointerdown', (ev) => {
      if (!this.image || onControl(ev)) return;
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
      let mode: Mode = tool === 'pan' || tool === 'scroll' ? 'pan' : tool === 'zoom' ? 'zoom' : tool === 'window' ? 'window' : 'navigate';
      if (ev.button === 1 || ev.shiftKey) mode = 'pan';
      else if (ev.button === 2) mode = 'window';
      else if (ev.ctrlKey || ev.metaKey) mode = 'zoom';
      this.drag = { mode, x, y, ax: x, ay: y };
      if (mode === 'navigate') this.navigate(x, y);
      ev.preventDefault();
    });

    e.addEventListener('pointermove', (ev) => {
      if (!this.image) return;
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
        const s = this.scale();
        this.panX -= (mx - this.pinch.mx) / s;
        this.panY -= (my - this.pinch.my) / s;
        if (this.pinch.dist > 0) this.zoomAt(mx, my, dist / this.pinch.dist);
        this.pinch = { dist, mx, my };
        this.host.invalidate();
        return;
      }
      const d = this.drag;
      if (!d || !known) return;
      const dx = x - d.x;
      const dy = y - d.y;
      d.x = x;
      d.y = y;
      if (d.mode === 'navigate') this.navigate(x, y);
      else if (d.mode === 'pan') {
        const s = this.scale();
        this.panX -= dx / s;
        this.panY -= dy / s;
        this.host.invalidate();
      } else if (d.mode === 'zoom') this.zoomAt(d.ax, d.ay, Math.exp(-dy * 0.01));
      else {
        const k = clamp(this.width / 400, 0.5, 24);
        this.center = Math.round(this.center + dy * k);
        this.width = Math.max(1, Math.round(this.width + dx * k));
        this.host.tag(this.rect.x + x, this.rect.y + y, `L ${this.center}  W ${this.width}`);
        this.host.invalidate();
      }
    });

    const end = (ev: PointerEvent) => {
      this.pointers.delete(ev.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      this.drag = null;
      this.host.tag(0, 0, null);
    };
    e.addEventListener('pointerup', end);
    e.addEventListener('pointercancel', end);

    e.addEventListener(
      'wheel',
      (ev) => {
        if (!this.image) return;
        ev.preventDefault();
        const [x, y] = this.local(ev);
        const px = ev.deltaMode === 1 ? ev.deltaY * 33 : ev.deltaMode === 2 ? ev.deltaY * 400 : ev.deltaY;
        // There are no slices to step through here, so the wheel zooms.
        this.zoomAt(x, y, Math.exp(-clamp(px, -40, 40) * 0.01));
      },
      { passive: false },
    );
    e.addEventListener('dblclick', (ev) => {
      if (this.image && !onControl(ev)) this.host.toggleMaximise();
    });
    e.addEventListener('contextmenu', (ev) => ev.preventDefault());
  }

  // ---- drawing --------------------------------------------------------------------------

  /** Uploads the image if it changed and returns how to draw it, or null when hidden. */
  prepare(dpr: number): PaneDraw | null {
    const im = this.image;
    if (!im || this.rect.w < 2 || this.rect.h < 2) return null;
    if (this.dirty) {
      this.renderer.upload(SLOT, { data: im.data, width: im.width, height: im.height });
      this.dirty = false;
    }
    const x0 = Math.round(this.rect.x * dpr);
    const y0 = Math.round(this.rect.y * dpr);
    const x1 = Math.round((this.rect.x + this.rect.w) * dpr);
    const y1 = Math.round((this.rect.y + this.rect.h) * dpr);
    const texel = (dx: number, dy: number): [number, number] => {
      const [u, v] = this.toImage(dx / dpr, dy / dpr);
      return [u / im.mmPerCol, v / im.mmPerRow];
    };
    const o = texel(0, 0);
    const ax = texel(1, 0);
    const ay = texel(0, 1);
    return {
      slot: SLOT, x: x0, y: y0, w: x1 - x0, h: y1 - y0,
      rowX: [ax[0] - o[0], ay[0] - o[0], o[0]],
      rowY: [ax[1] - o[1], ay[1] - o[1], o[1]],
      texPerPx: 1 / (this.scale() * dpr * Math.min(im.mmPerCol, im.mmPerRow)),
      center: this.center,
      width: this.width,
    };
  }

  /** Marks where the slice views' crosshair falls on the panoramic. */
  overlay(ctx: CanvasRenderingContext2D, dpr: number): void {
    const im = this.image;
    const title = !im ? 'Panoramic' : this.busy ? 'Panoramic  ·  rebuilding…' : `Panoramic${Math.abs(this.zoom - 1) > 0.005 ? `  ·  ${this.zoom.toFixed(1)}×` : ''}`;
    if (this.title.textContent !== title) this.title.textContent = title;
    if (!im || this.rect.w < 2 || this.rect.h < 2) return;

    const at = im.fromVoxel(this.host.crosshair());
    const [x, y] = this.toScreen(at.col * im.mmPerCol, at.row * im.mmPerRow);
    const im2 = (voxel: Vec3): [number, number] => {
      const q = im.fromVoxel(voxel);
      return this.toScreen(q.col * im.mmPerCol, q.row * im.mmPerRow);
    };
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, this.rect.x * dpr, this.rect.y * dpr);
    ctx.beginPath();
    ctx.rect(0, 0, this.rect.w, this.rect.h);
    ctx.clip();
    const sections = this.host.sections();
    if (sections) {
      // A line down the image where each cross-section stands, the middle one brighter.
      const top = y - sections.up * this.scale();
      const bottom = y + sections.down * this.scale();
      sections.cols.forEach((col, i) => {
        const sx = Math.round(this.toScreen(col * im.mmPerCol, 0)[0]) + 0.5;
        ctx.strokeStyle = SECTION_COLOR;
        ctx.globalAlpha = i === sections.middle ? 1 : 0.55;
        ctx.lineWidth = i === sections.middle ? 2 : 1;
        ctx.beginPath();
        ctx.moveTo(sx, top);
        ctx.lineTo(sx, bottom);
        ctx.stroke();
      });
    }
    // Implants, as their length and width laid on the image. The dashed line is the clearance.
    for (const im of this.host.implants()) {
      const a = im2(im.top);
      const b = im2(im.tip);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 2) continue;
      const ux = (b[0] - a[0]) / len;
      const uy = (b[1] - a[1]) / len;
      const shape = (grow: number) => {
        const r = (im.radius + grow) * this.scale();
        const g = grow * this.scale();
        const narrow = Math.min(len * 0.4, 3.5 * this.scale());
        ctx.beginPath();
        ctx.moveTo(a[0] - ux * g + uy * r, a[1] - uy * g - ux * r);
        ctx.lineTo(b[0] - ux * narrow + uy * r, b[1] - uy * narrow - ux * r);
        ctx.lineTo(b[0] + ux * g + uy * (r - im.radius * 0.28 * this.scale()), b[1] + uy * g - ux * (r - im.radius * 0.28 * this.scale()));
        ctx.lineTo(b[0] + ux * g - uy * (r - im.radius * 0.28 * this.scale()), b[1] + uy * g + ux * (r - im.radius * 0.28 * this.scale()));
        ctx.lineTo(b[0] - ux * narrow - uy * r, b[1] - uy * narrow + ux * r);
        ctx.lineTo(a[0] - ux * g - uy * r, a[1] - uy * g + ux * r);
        ctx.closePath();
      };
      shape(SAFETY_MM);
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = '#ffd43b';
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      shape(0);
      ctx.fillStyle = 'rgba(255,140,198,0.3)';
      ctx.fill();
      ctx.strokeStyle = IMPLANT_COLOR;
      ctx.lineWidth = im.chosen ? 2 : 1.5;
      ctx.stroke();
    }
    // Fainter when the crosshair is well off the slab, where the mark is only approximate.
    ctx.globalAlpha = at.offMm > 15 ? 0.35 : 0.9;
    const px = Math.round(x) + 0.5;
    const py = Math.round(y) + 0.5;
    for (const [color, width] of [['rgba(0,0,0,0.6)', 3], [COLOR, 1.25]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(px - 22, py);
      ctx.lineTo(px - 7, py);
      ctx.moveTo(px + 7, py);
      ctx.lineTo(px + 22, py);
      ctx.moveTo(px, py - 22);
      ctx.lineTo(px, py - 7);
      ctx.moveTo(px, py + 7);
      ctx.lineTo(px, py + 22);
      ctx.stroke();
    }
    ctx.restore();
  }
}
