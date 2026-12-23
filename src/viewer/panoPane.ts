// The panoramic view: shows the unrolled image, lets it be zoomed, panned and windowed, and
// links it to the three slice views (click a tooth to bring every view to it).

import { SINUS_COLOR } from './sinus';
import { CANAL_MM, NERVE_COLOR, NERVE_SET_COLOR, drawGhost, drawHandle, type NerveLine } from './nerve';
import type { Panorama, SlabPreset } from '../pano';
import type { Vec3 } from '../volume';
import { ABUTMENT_COLOR, IMPLANT_COLOR, Implants, SAFETY_MM, TURN_CURSOR } from './implants';
import type { PaneDraw, SliceRenderer } from './renderer';

/** What the panoramic view needs from the viewer that owns it. */
export interface PanoHost {
  /** The nerve canals: each one's line, whether confirmed, and with the Nerve tool in hand its handles. */
  nerves(print?: boolean): NerveLine[];
  /**
   * With the Nerve tool: a press on a canal's handle (its place in that canal's list), on the canal
   * itself at a step of its line, or on bare picture (both -1), at an image position. True when taken.
   */
  nervePress(id: number, handle: number, step: number, col: number, row: number): boolean;
  nerveDrag(col: number, row: number): void;
  nerveRelease(): void;
  /** The pointer is over that handle, or the canal at that step, or neither (id -1), with no button down: the cursor that says what a press would do. */
  nerveHover(id: number, handle: number, step: number): string | null;
  /** A right-click on a handle: removes it, if it is a point of the user's. True when it was. */
  nerveRemove(id: number, handle: number): boolean;
  /** The floor of each sinus as places of the scan (voxels); empty when there is none to draw. */
  sinusFloor(hidden?: boolean): Vec3[][];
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
  /** `profile` is the implant's outer shape: its radius (mm) at fractions of the way from top to tip. */
  implants(): { id: number; name: string; top: Vec3; tip: Vec3; radius: number; profile: [number, number][]; chosen: boolean; placing: boolean; abutment: { neck: Vec3; end: Vec3 } | null }[];
  /**
   * A press at an image position (column, row), on an implant's body or tip or on neither.
   * True when it was taken: an implant is being placed there, or the one pressed is now dragged.
   */
  implantPress(id: number | null, part: 'body' | 'tip' | null, col: number, row: number): boolean;
  /** The pointer has moved to this image position during such a drag; x and y are stage coordinates. */
  implantDrag(col: number, row: number, x: number, y: number): void;
  /** The press has ended at this place (stage coordinates). */
  implantRelease(x: number, y: number): void;
  /** The pointer is over this image position with no button down. True while an implant is being aimed. */
  implantHover(col: number, row: number): boolean;
  /** The wheel was turned over the panoramic: the cross-sections step along the jaw. */
  wheelSections(delta: number): void;
  /** The Print button was pressed; `at` is where it is on the screen. */
  print(at: DOMRect): void;
}

const SLOT = 3;
const COLOR = '#c9a0ff';
const SECTION_COLOR = '#74c0fc';
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 30;
const ICON_EXPAND = '<svg viewBox="0 0 24 24"><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/></svg>';
const ICON_PRINT = '<svg viewBox="0 0 24 24"><path d="M7 9V4h10v5M7 17H4v-7h16v7h-3M7 14h10v6H7z"/></svg>';
const ICON_RESET = '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4v5h5"/></svg>';

type Mode = 'navigate' | 'pan' | 'zoom' | 'window' | 'implant' | 'nerve';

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
  /** Where each implant was last drawn, for picking it up. */
  private shown: { id: number; chosen: boolean; body: [number, number][]; tip: [number, number] }[] = [];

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
    const print = child('button', 'pane-btn pane-btn-text', tools);
    print.innerHTML = `${ICON_PRINT}<span>Print</span>`;
    print.title = 'Print the panoramic on one page: choose what goes on it (implants and their labels, nerve canals, sinus outline)';
    print.setAttribute('aria-haspopup', 'menu');
    print.addEventListener('click', () => this.host.print(print.getBoundingClientRect()));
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

  /** How much of the view the whole image takes at no zoom: a little under all of it. */
  private fit = 0.98;

  private sizeMm(): [number, number] {
    const im = this.image!;
    return [im.width * im.mmPerCol, im.height * im.mmPerRow];
  }

  private scale(): number {
    const [w, h] = this.sizeMm();
    return Math.min(this.rect.w / w, this.rect.h / h) * this.fit * this.zoom;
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

  /** The image position (column, row) under a point of the view. */
  private spot(x: number, y: number): [number, number] {
    const [u, v] = this.toImage(x, y);
    return [u / this.image!.mmPerCol, v / this.image!.mmPerRow];
  }

  /** The implant under a point of the view: the selected one's tilt handle first, then any body. */
  private implantAt(x: number, y: number): { id: number; part: 'body' | 'tip' } | null {
    for (const s of this.shown) if (s.chosen && Math.hypot(x - s.tip[0], y - s.tip[1]) <= 14) return { id: s.id, part: 'tip' };
    for (const s of this.shown) {
      let side = 0;
      let inside = true;
      for (let i = 0; i < s.body.length && inside; i++) {
        const a = s.body[i];
        const b = s.body[(i + 1) % s.body.length];
        const turn = Math.sign((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]));
        if (turn !== 0 && side !== 0 && turn !== side) inside = false;
        if (turn !== 0) side = turn;
      }
      if (inside) return { id: s.id, part: 'body' };
    }
    return null;
  }

  /** A canal's line on the screen, for the steps it runs between: x and y for each, and the step the first is. */
  private nerveLine(nerve: NerveLine): (Float32Array & { from?: number }) | null {
    const im = this.image;
    if (!im || !nerve.points || !nerve.kind) return null;
    let placed = this.nerveOf.get(nerve.points);
    if (!placed || placed.image !== im) {
      const at = new Float32Array((nerve.points.length / 3) * 2);
      for (let q = 0; q < nerve.points.length / 3; q++) {
        const p = im.fromVoxel([nerve.points[3 * q], nerve.points[3 * q + 1], nerve.points[3 * q + 2]]);
        at[2 * q] = p.col * im.mmPerCol;
        at[2 * q + 1] = p.row * im.mmPerRow;
      }
      placed = { image: im, at };
      this.nerveOf.set(nerve.points, placed);
    }
    let first = 0;
    while (first < nerve.kind.length && nerve.kind[first] === 255) first++;
    let last = nerve.kind.length - 1;
    while (last > first && nerve.kind[last] === 255) last--;
    if (last <= first) return null;
    const out: Float32Array & { from?: number } = new Float32Array(2 * (last - first + 1));
    for (let q = first; q <= last; q++) {
      const [x, y] = this.toScreen(placed.at[2 * q], placed.at[2 * q + 1]);
      out[2 * (q - first)] = x;
      out[2 * (q - first) + 1] = y;
    }
    out.from = first;
    return out;
  }

  /** What of the nerve canals lies under a place on the screen: a handle, or a canal's band at a step of its line. */
  private nerveAt(x: number, y: number): { id: number; handle: number; step: number } | null {
    const im = this.image;
    if (!im) return null;
    const nerves = this.host.nerves();
    for (const nerve of nerves) {
      for (let h = 0; h < nerve.handles.length; h++) {
        const p = im.fromVoxel(nerve.handles[h].voxel);
        const [hx, hy] = this.toScreen(p.col * im.mmPerCol, p.row * im.mmPerRow);
        if (Math.hypot(hx - x, hy - y) <= 11) return { id: nerve.id, handle: h, step: -1 };
      }
    }
    const reach = Math.max(7, CANAL_MM * this.scale() + 3);
    for (const nerve of nerves) {
      if (!nerve.handles.length) continue;
      const line = this.nerveLine(nerve);
      if (!line) continue;
      let best = -1;
      let least = reach;
      for (let q = 0; q < line.length / 2; q++) {
        const d = Math.hypot(line[2 * q] - x, line[2 * q + 1] - y);
        if (d <= least) {
          least = d;
          best = q;
        }
      }
      if (best >= 0) return { id: nerve.id, handle: -1, step: best + (line.from ?? 0) };
    }
    return null;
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
      if (tool === 'nerve' && ev.button === 2) {
        // A right-click on one of the user's points removes it.
        const hit = this.nerveAt(x, y);
        if (hit && hit.handle >= 0 && this.host.nerveRemove(hit.id, hit.handle)) {
          this.pointers.delete(ev.pointerId);
          ev.preventDefault();
          return;
        }
      }
      if (mode === 'navigate' && tool === 'nerve') {
        // With the Nerve tool a handle or the canal itself is taken in hand, or a point of a canal being drawn is put down.
        const hit = this.nerveAt(x, y);
        const [col, row] = this.spot(x, y);
        if (this.host.nervePress(hit?.id ?? -1, hit?.handle ?? -1, hit?.step ?? -1, col, row)) {
          this.drag = { mode: 'nerve', x, y, ax: x, ay: y };
          e.style.cursor = 'grabbing';
          ev.preventDefault();
          return;
        }
      }
      if (mode === 'navigate') {
        // An implant under the pointer is picked up, and the Implant tool places one here;
        // otherwise the click moves the other views to this spot.
        const hit = this.implantAt(x, y);
        const [col, row] = this.spot(x, y);
        if (this.host.implantPress(hit?.id ?? null, hit?.part ?? null, col, row)) {
          this.drag = hit ? { mode: 'implant', x, y, ax: x, ay: y } : null;
          ev.preventDefault();
          return;
        }
      }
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
      if (!this.drag && !this.pinch && ev.pointerType !== 'touch') {
        const [col, row] = this.spot(x, y);
        const hit = onControl(ev) || this.host.implantHover(col, row) ? null : this.implantAt(x, y);
        let nerve: string | null = null;
        if (this.host.tool() === 'nerve') {
          const at = onControl(ev) ? null : this.nerveAt(x, y);
          nerve = this.host.nerveHover(at?.id ?? -1, at?.handle ?? -1, at?.step ?? -1);
        }
        e.style.cursor = nerve ?? (hit ? (hit.part === 'tip' ? TURN_CURSOR : 'move') : '');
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
      else if (d.mode === 'implant') {
        const [col, row] = this.spot(x, y);
        this.host.implantDrag(col, row, this.rect.x + x, this.rect.y + y);
      } else if (d.mode === 'nerve') {
        const [col, row] = this.spot(x, y);
        this.host.nerveDrag(col, row);
      } else if (d.mode === 'pan') {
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
      if (this.drag?.mode === 'implant') {
        const [x, y] = this.local(ev);
        this.host.implantRelease(this.rect.x + x, this.rect.y + y);
      }
      if (this.drag?.mode === 'nerve') {
        this.host.nerveRelease();
        e.style.cursor = '';
      }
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
        // The wheel moves the cross-sections along the jaw, as it does over them; Ctrl-wheel zooms.
        if (ev.ctrlKey || ev.metaKey) this.zoomAt(x, y, Math.exp(-clamp(px, -40, 40) * 0.01));
        else this.host.wheelSections(px);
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

  /** The floor of each sinus, as a line. */
  private drawSinus(ctx: CanvasRenderingContext2D, floors: Vec3[][]): void {
    const im = this.image!;
    // The floor of each sinus: over each column of the image, the lowest place that is still sinus.
    if (this.floorOf.image !== im || this.floorOf.from !== floors) {
      this.floorOf = {
        image: im,
        from: floors,
        lines: floors.map((points) => {
          const low = new Map<number, number>();
          for (const p of points) {
            const q = im.fromVoxel(p);
            const col = Math.round(q.col);
            if (q.row > (low.get(col) ?? -1e9)) low.set(col, q.row);
          }
          // The lowest within a millimetre and a half either way, then evened out: the floor as a
          // panoramic shows it, without the teeth of a comb where few places fall on a column.
          const reach = Math.max(1, Math.round(1.5 / im.mmPerCol));
          const cols = [...low.keys()].sort((p, q) => p - q);
          const lowest: [number, number][] = [];
          for (const col of cols) {
            let row = -1e9;
            let n = 0;
            for (let e = -reach; e <= reach; e++) {
              const r = low.get(col + e);
              if (r === undefined) continue;
              n++;
              if (r > row) row = r;
            }
            if (n > reach) lowest.push([col, row]);
          }
          return lowest.map(([col], q) => {
            let sum = 0;
            let n = 0;
            for (let e = -reach; e <= reach; e++) {
              const other = lowest[q + e];
              if (other && Math.abs(other[0] - col) <= 2 * reach) {
                sum += other[1];
                n++;
              }
            }
            return [col, sum / n] as [number, number];
          });
        }),
      };
    }
    for (const line of this.floorOf.lines) {
      if (line.length < 4) continue;
      ctx.beginPath();
      let last = -1e9;
      for (const [col, row] of line) {
        const [sx, sy] = this.toScreen(col * im.mmPerCol, row * im.mmPerRow);
        if (col - last > 3) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
        last = col;
      }
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.5)';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.strokeStyle = SINUS_COLOR;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  /** The nerve canals. */
  private drawNerves(ctx: CanvasRenderingContext2D, nerves: NerveLine[]): void {
    const im = this.image!;
    // The nerve canals, each as a band its own width: amber and dashed while proposed, green and solid once confirmed.
    for (const nerve of nerves) {
      const color = nerve.confirmed ? NERVE_SET_COLOR : NERVE_COLOR;
      const line = this.nerveLine(nerve);
      if (line && line.length >= 4) {
        const n = line.length / 2;
        const half = CANAL_MM * this.scale();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let q = 0; q < n; q++) ctx.lineTo(line[2 * q], line[2 * q + 1]);
        ctx.globalAlpha = nerve.confirmed ? 0.2 : 0.14;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2 * half;
        ctx.stroke();
        ctx.globalAlpha = 1;
        // Its two edges, each the line moved half the canal's width to one side.
        const edges = new Path2D();
        for (const sign of [-1, 1]) {
          for (let q = 0; q < n; q++) {
            const a = Math.max(0, q - 4);
            const b = Math.min(n - 1, q + 4);
            const tx = line[2 * b] - line[2 * a];
            const ty = line[2 * b + 1] - line[2 * a + 1];
            const tl = Math.hypot(tx, ty) || 1;
            const x = line[2 * q] - (sign * half * ty) / tl;
            const y = line[2 * q + 1] + (sign * half * tx) / tl;
            if (q) edges.lineTo(x, y);
            else edges.moveTo(x, y);
          }
        }
        // And round each end.
        for (const [q, o] of [[0, Math.min(n - 1, 4)], [n - 1, Math.max(0, n - 5)]]) {
          const turn = Math.atan2(line[2 * q + 1] - line[2 * o + 1], line[2 * q] - line[2 * o]);
          edges.moveTo(line[2 * q] + half * Math.cos(turn - Math.PI / 2), line[2 * q + 1] + half * Math.sin(turn - Math.PI / 2));
          edges.arc(line[2 * q], line[2 * q + 1], half, turn - Math.PI / 2, turn + Math.PI / 2);
        }
        ctx.lineCap = 'butt';
        ctx.setLineDash(nerve.confirmed ? [] : [7, 5]);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.5)';
        ctx.lineWidth = 3.5;
        ctx.stroke(edges);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.8;
        ctx.stroke(edges);
        ctx.setLineDash([]);
      }
      // Its handles: round for a point on the canal, a diamond for an end; and where a press would add a point.
      for (const h of nerve.handles) {
        const p = im.fromVoxel(h.voxel);
        const [x, y] = this.toScreen(p.col * im.mmPerCol, p.row * im.mmPerRow);
        drawHandle(ctx, x, y, color, h.end, h.hot, h.chosen);
      }
      if (nerve.ghost) {
        const p = im.fromVoxel(nerve.ghost);
        drawGhost(ctx, ...this.toScreen(p.col * im.mmPerCol, p.row * im.mmPerRow), color);
      }
    }
  }

  /**
   * The implants, as the view is set. `live` is the view itself, which also notes where each one
   * was drawn (for the pointer) and gives the selected one its handle; a picture has neither.
   */
  private drawImplants(ctx: CanvasRenderingContext2D, live: boolean): void {
    const image = this.image!;
    const im2 = (voxel: Vec3): [number, number] => {
      const q = image.fromVoxel(voxel);
      return this.toScreen(q.col * image.mmPerCol, q.row * image.mmPerRow);
    };
    // Implants, as their length and width laid on the image. The dashed line is the clearance.
    if (live) this.shown = [];
    for (const im of this.host.implants()) {
      const a = im2(im.top);
      const b = im2(im.tip);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 2) continue;
      const ux = (b[0] - a[0]) / len;
      const uy = (b[1] - a[1]) / len;
      const outline = (grow: number): [number, number][] => {
        // Down one side from the top to the tip, then back up the other.
        const g = grow * this.scale();
        const last = im.profile.length - 1;
        const edge = (side: number) =>
          im.profile.map(([f, radius], i): [number, number] => {
            const along = f * len + (i === 0 ? -g : i === last ? g : 0);
            const r = (radius + grow) * this.scale() * side;
            return [a[0] + ux * along + uy * r, a[1] + uy * along - ux * r];
          });
        return [...edge(1), ...edge(-1).reverse()];
      };
      const shape = (grow: number) => {
        ctx.beginPath();
        outline(grow).forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
        ctx.closePath();
      };
      if (live) this.shown.push({ id: im.id, chosen: im.chosen, body: outline(0), tip: b });
      if (im.abutment) {
        // The abutment on the implant's top, and its path of draw as a shadow that fades away.
        const n = im2(im.abutment.neck);
        const e = im2(im.abutment.end);
        const quad = (p: [number, number], q: [number, number], rp: number, rq: number) => {
          const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
          const nx = (-(q[1] - p[1]) / l) * this.scale();
          const ny = ((q[0] - p[0]) / l) * this.scale();
          ctx.beginPath();
          ctx.moveTo(p[0] + nx * rp, p[1] + ny * rp);
          ctx.lineTo(q[0] + nx * rq, q[1] + ny * rq);
          ctx.lineTo(q[0] - nx * rq, q[1] - ny * rq);
          ctx.lineTo(p[0] - nx * rp, p[1] - ny * rp);
          ctx.closePath();
        };
        const fade = ctx.createLinearGradient(n[0], n[1], e[0], e[1]);
        fade.addColorStop(0, 'rgba(140,220,255,0.36)');
        fade.addColorStop(1, 'rgba(140,220,255,0.05)');
        quad(n, e, im.radius * 0.75, im.radius * 0.75);
        ctx.fillStyle = fade;
        ctx.fill();
        // The abutment sits flat on the implant's top, as wide as the implant, and narrows to its path.
        const side = uy * -(e[1] - n[1]) + -ux * (e[0] - n[0]) < 0 ? -1 : 1;
        const l = Math.hypot(e[0] - n[0], e[1] - n[1]) || 1;
        const px = ((-(e[1] - n[1]) / l) * side * im.radius * 0.75) * this.scale();
        const py = (((e[0] - n[0]) / l) * side * im.radius * 0.75) * this.scale();
        const r = im.radius * this.scale();
        ctx.beginPath();
        ctx.moveTo(a[0] + uy * r, a[1] - ux * r);
        ctx.lineTo(n[0] + px, n[1] + py);
        ctx.lineTo(n[0] - px, n[1] - py);
        ctx.lineTo(a[0] - uy * r, a[1] + ux * r);
        ctx.closePath();
        ctx.fillStyle = 'rgba(140,220,255,0.45)';
        ctx.fill();
        ctx.strokeStyle = ABUTMENT_COLOR;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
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
      ctx.lineWidth = im.chosen && live ? 2 : 1.5;
      ctx.stroke();
      // Its short label, on the implant itself.
      ctx.font = '700 10px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(40, 8, 26, 0.9)';
      ctx.strokeText(im.name, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 0.5);
      ctx.fillStyle = '#fff';
      ctx.fillText(im.name, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 0.5);
      if (live && im.chosen && !im.placing) Implants.drawHandle(ctx, b[0], b[1]);
    }
  }

  /**
   * The panoramic as a picture for the printer, about `wide` pixels across, at the brightness
   * the view is set to, whatever part of it the view is showing, less the empty black at its
   * sides: with R, L and a bar to measure by, and as asked the implants, the nerve canals and the
   * sinus floors as the view draws them.
   */
  picture(wide: number, invert: boolean, show: { implants: boolean; nerves: boolean; sinus: boolean }): HTMLCanvasElement | null {
    const im = this.image;
    if (!im) return null;
    const hMm = this.sizeMm()[1];
    // Columns at either side that show nothing (all but black at the view's brightness) are left
    // off, so that what there is to see is larger on the page. A column shows something when more
    // than a fiftieth of it is brighter than a dark grey; 3 mm are kept beyond the outermost such.
    const dark = this.center + (0.14 - 0.5) * Math.max(1, this.width);
    const shows = (col: number) => {
      let n = 0;
      for (let y = 0; y < im.height; y++) if (im.data[y * im.width + col] > dark) n++;
      return n > im.height / 50;
    };
    const margin = Math.round(3 / im.mmPerCol);
    let c0 = 0;
    let c1 = im.width - 1;
    while (c0 < c1 && !shows(c0)) c0++;
    while (c1 > c0 && !shows(c1)) c1--;
    c0 = Math.max(0, c0 - margin);
    c1 = Math.min(im.width - 1, c1 + margin);
    // (Nothing to see at all, or next to nothing left: the whole image.)
    if (c1 - c0 < im.width / 4) [c0, c1] = [0, im.width - 1];
    const cols = c1 - c0 + 1;
    const wMm = cols * im.mmPerCol;
    const W = Math.round(Math.max(wide, cols));
    const H = Math.round((W * hMm) / wMm);
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    // The image enlarged smoothly (a cubic through four neighbours each way): first along the
    // rows, then down the columns, and through the brightness window last.
    const taps = (n: number, from: number, first = 0, count = from) => {
      const at = new Int32Array(4 * n);
      const weight = new Float32Array(4 * n);
      for (let q = 0; q < n; q++) {
        const x = first + ((q + 0.5) * count) / n - 0.5;
        const x0 = Math.floor(x);
        const t = x - x0;
        const w = [((-t + 2) * t - 1) * t * 0.5, ((3 * t - 5) * t * t + 2) * 0.5, ((-3 * t + 4) * t + 1) * t * 0.5, (t - 1) * t * t * 0.5];
        for (let k = 0; k < 4; k++) {
          at[4 * q + k] = clamp(x0 - 1 + k, 0, from - 1);
          weight[4 * q + k] = w[k];
        }
      }
      return { at, weight };
    };
    const across = taps(W, im.width, c0, cols);
    const down = taps(H, im.height);
    const rows = new Float32Array(W * im.height);
    for (let y = 0; y < im.height; y++) {
      const o = y * im.width;
      for (let x = 0; x < W; x++) {
        const q = 4 * x;
        rows[y * W + x] =
          im.data[o + across.at[q]] * across.weight[q] + im.data[o + across.at[q + 1]] * across.weight[q + 1] +
          im.data[o + across.at[q + 2]] * across.weight[q + 2] + im.data[o + across.at[q + 3]] * across.weight[q + 3];
      }
    }
    const pixels = ctx.createImageData(W, H);
    const out = new Uint32Array(pixels.data.buffer);
    const gain = 255 / Math.max(1, this.width);
    const lift = 127.5 - this.center * gain;
    for (let y = 0; y < H; y++) {
      const q = 4 * y;
      const r0 = down.at[q] * W, r1 = down.at[q + 1] * W, r2 = down.at[q + 2] * W, r3 = down.at[q + 3] * W;
      const w0 = down.weight[q], w1 = down.weight[q + 1], w2 = down.weight[q + 2], w3 = down.weight[q + 3];
      for (let x = 0; x < W; x++) {
        let g = (rows[r0 + x] * w0 + rows[r1 + x] * w1 + rows[r2 + x] * w2 + rows[r3 + x] * w3) * gain + lift;
        g = g < 0 ? 0 : g > 255 ? 255 : g | 0;
        if (invert) g = 255 - g;
        out[y * W + x] = 0xff000000 | (g << 16) | (g << 8) | g;
      }
    }
    ctx.putImageData(pixels, 0, 0);

    // What is drawn over it, as on a screen this many pixels wide (which sets how heavy the lines
    // and how large the labels are), with the whole image in view.
    const screen = 1200;
    const keep = { rect: this.rect, zoom: this.zoom, panX: this.panX, panY: this.panY, fit: this.fit };
    this.rect = { ...this.rect, x: 0, y: 0, w: screen, h: (screen * H) / W };
    this.fit = 1;
    this.zoom = 1;
    // (Zoomed and moved so that the columns kept fill it.)
    this.zoom = screen / wMm / this.scale();
    this.panX = (c0 + cols / 2) * im.mmPerCol - (im.width * im.mmPerCol) / 2;
    this.panY = 0;
    try {
      ctx.setTransform(W / screen, 0, 0, W / screen, 0, 0);
      if (show.sinus) this.drawSinus(ctx, this.host.sinusFloor(true));
      if (show.nerves) this.drawNerves(ctx, this.host.nerves(true));
      if (show.implants) this.drawImplants(ctx, false);
      const h = this.rect.h;
      const write = (text: string, x: number, y: number, align: CanvasTextAlign, size: number) => {
        ctx.font = `700 ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`;
        ctx.textAlign = align;
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.8)';
        ctx.strokeText(text, x, y);
        ctx.fillStyle = '#fff';
        ctx.fillText(text, x, y);
      };
      write('R', 14, h / 2, 'left', 16);
      write('L', screen - 14, h / 2, 'right', 16);
      // A bar 20 mm long, bottom right.
      const bar = 20 * this.scale();
      const x1 = screen - 16;
      const y1 = h - 16;
      for (const [color, width] of [['rgba(0,0,0,0.8)', 4], ['#fff', 1.6]] as const) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(x1 - bar, y1 - 5);
        ctx.lineTo(x1 - bar, y1);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x1, y1 - 5);
        ctx.stroke();
      }
      write('20 mm', x1 - bar / 2, y1 - 11, 'center', 11);
    } finally {
      ({ rect: this.rect, zoom: this.zoom, panX: this.panX, panY: this.panY, fit: this.fit } = keep);
    }
    return canvas;
  }

  /** Marks where the slice views' crosshair falls on the panoramic. */
  /** Each nerve canal as it falls on the image, kept until the image or the canal changes. */
  private nerveOf = new WeakMap<Float32Array, { image: unknown; at: Float32Array }>();
  /** The sinus floors as lines on the image, kept until the image or the sinuses change. */
  private floorOf: { image: unknown; from: unknown; lines: [number, number][][] } = { image: null, from: null, lines: [] };

  overlay(ctx: CanvasRenderingContext2D, dpr: number): void {
    const im = this.image;
    const title = !im ? 'Panoramic' : this.busy ? 'Panoramic  ·  rebuilding…' : `Panoramic${Math.abs(this.zoom - 1) > 0.005 ? `  ·  ${this.zoom.toFixed(1)}×` : ''}`;
    if (this.title.textContent !== title) this.title.textContent = title;
    if (!im || this.rect.w < 2 || this.rect.h < 2) return;

    const at = im.fromVoxel(this.host.crosshair());
    const [x, y] = this.toScreen(at.col * im.mmPerCol, at.row * im.mmPerRow);
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, this.rect.x * dpr, this.rect.y * dpr);
    ctx.beginPath();
    ctx.rect(0, 0, this.rect.w, this.rect.h);
    ctx.clip();
    this.drawSinus(ctx, this.host.sinusFloor());
    this.drawNerves(ctx, this.host.nerves());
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
    this.drawImplants(ctx, true);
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
