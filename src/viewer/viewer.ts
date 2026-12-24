// The three linked views: layout, slice positions, zoom/pan, brightness/contrast, and
// every pointer, wheel and touch interaction.

import {
  extractCoarseAlongI, extractSlice, fullBounds, panePlanes, voxelToPatient, voxelValue,
  type Bounds, type PaneKind, type PanePlane, type Vec3, type Volume,
} from '../volume';
import { buildPanorama, type Panorama, type SlabPreset } from '../pano';
import { CutPane, cutLength, isPoints, pointsCutAxes, uprightPlane, type CutDef, type LineCut, type PointsCut } from './cutPane';
import { Sinus } from './sinus';
import { unitToValue } from './volume3d';
import { alongLine, boneMarkAt, boneText, drawBone, measureBone, standOf, type BoneHeight, type BoneLevels } from './bone';
import { Nerve, type NerveGap, type NerveStatus } from './nerve';
import { hurry } from '../pace';
import { ABUTMENT_ANGLES, abutmentRings, crestAt, DIAMETERS, Implants, LENGTHS, LONG_LENGTHS, stationsOf, tipOf, type Implant } from './implants';
import { Measurements, type Frame, type Marks, type MeasureKind, type MeasureSummary, type PaneView, type Point } from './measure';
import { Pane3D } from './pane3d';
import type { JawWhere } from './jaws';
import { AngleWindow } from './angles';
import { PanoPane } from './panoPane';
import { SectionPane } from './sectionPane';
import { SliceRenderer, type PaneDraw } from './renderer';
import { buildVolume3D, VolumeRenderer, type Volume3D } from './volume3d';

export type Tool = 'crosshair' | 'scroll' | 'window' | 'pan' | 'zoom' | 'cut' | 'implant' | 'nerve' | MeasureKind;
export type Layout = 'focus' | 'row';

/** What a print-out of the panoramic is to show. */
export interface PrintChoice {
  implants: boolean;
  nerves: boolean;
  sinus: boolean;
  /** The bone height of each implant, in the box. */
  bone: boolean;
}

/** An implant as the printed panoramic lists it. */
export interface PrintedImplant {
  /** The short label it carries on the picture. */
  tag: string;
  /** The user's own label for it; empty when it has only its number. */
  name: string;
  size: string;
  abutment: string | null;
  /** Its bone height, when asked for and there is one. */
  bone: string | null;
}

export interface ViewerEvents {
  onWindow(center: number, width: number): void;
  onTool(tool: Tool): void;
  onLayout(layout: Layout): void;
  onMeasurements(list: MeasureSummary[]): void;
  /** Which main view is showing, and whether the slice views are on screen with it. */
  onView(mode: ViewMode, slicesVisible: boolean): void;
  /** What the pointer is over and what is selected, for the tip line. */
  onContext(context: Context): void;
  /** How the nerve canals stand: found or not, being changed, confirmed. */
  onNerve(status: NerveStatus): void;
  /** Which of the two sinuses were found, or null while that is not known. */
  onSinus(found: [boolean, boolean] | null): void;
  /** The limit the user set in the abutment angles window, to be remembered. */
  onAngleLimit(degrees: number): void;
  /** Print was pressed on the panoramic; `at` is where the button is on the screen. */
  onPrint(at: DOMRect): void;
}

export type ViewMode = 'slices' | 'pano' | 'three';
export type Over = 'slice' | 'pano' | 'three' | 'cut' | 'sections' | null;
export interface Context {
  over: Over;
  selected: boolean;
  pendingAngle: boolean;
  hasCut: boolean;
  /** True after the first of a cut's two points has been picked. */
  picking: boolean;
  /** True when the cut on screen goes through two picked points (it can be turned). */
  cutThroughPoints: boolean;
  /** True when an implant is selected. */
  implant: boolean;
  /** True when the cut on screen is the view along an implant. */
  alongImplant: boolean;
  /** True between the two clicks that place an implant. */
  placing: boolean;
  /** True while clicks on the 3D model move pieces from one jaw to the other. */
  fixingJaws: boolean;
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
  /** 2 while a quick reduced copy of the slice is on screen, 1 for the full one. */
  coarse: number;
  coarseScratch: Int16Array | null;
  lastChange: number;
  refine: number | null;
}

/** A tool, one crosshair line being dragged, or a touch long-press reading values. */
type DragMode = Tool | 'lineU' | 'lineV' | 'probe' | 'measure' | 'cutNew' | 'cutA' | 'cutB' | 'cutMove' | 'cutP0' | 'cutP1';

const CUT_COLOR = '#ffa94d';
const SECTION_COLOR = '#74c0fc';
/** Magnifier shown while a measurement point is dragged: size in pixels and enlargement. */
const LOUPE = 132;
const LOUPE_ZOOM = 3;

const MEASURE_TOOLS: Record<string, MeasureKind> = { ruler: 'ruler', angle: 'angle', roi: 'roi' };
/** Implants share the measurement list; their ids there start here. */
const IMPLANT_IDS = 1_000_000;
/** How far from the bite, into a jaw, the middle of its crowns is taken to be (mm). */
const CROWN_MM = 3.5;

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
  /** True while the loading ring covers the scan, when drawing it would be wasted work. */
  private covered = false;
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: Drag | null = null;
  private pinch: { pane: Pane; dist: number; mx: number; my: number } | null = null;
  private hover: { pane: Pane; x: number; y: number } | null = null;
  private pressTimer: number | null = null;
  private panoPane!: PanoPane;
  private pano: Panorama | null = null;
  private panoOn = false;
  private panoMax = false;
  /** The height the viewer itself last put the views at (the bite, then the occlusal plane), so that it only moves them again if the user has not. */
  private autoHeight: number | null = null;
  /** The one nerve canal the Nerve tool is to change, as its place among the sides; null for both. */
  private nerveOnly: number | null = null;
  private panoProgress: (fraction: number | null) => void = () => {};
  private sectionPane!: SectionPane;
  private sectionsMax = false;
  /** True while the cross-sections themselves are moving the crosshair, so they do not chase it. */
  private sectionsLead = false;
  private volumeRenderer!: VolumeRenderer;
  private pane3d!: Pane3D;
  private vol3d: Volume3D | null = null;
  private angles!: AngleWindow;
  private nameInput!: HTMLInputElement;
  private threeOn = false;
  private threeMax = false;
  private cutPane!: CutPane;
  private cutOn = false;
  private cutMax = false;
  /** A cut line being drawn; it becomes the cut when the pointer is released. */
  private cutDraft: LineCut | null = null;
  /** The first of two picked points (continuous voxel coordinates), waiting for the second. */
  private cutPick: Vec3 | null = null;
  private loupe: { x: number; y: number; clear?: boolean } | null = null;
  private over: Over = null;
  private lastContext = '';
  /** In-flight or finished background builds, so a click during one waits for it instead of starting again. */
  private threeReady: Promise<void> | null = null;
  private panoReady: Promise<void> | null = null;
  private threeProgress: ((fraction: number | null) => void) | null = null;
  private marks = new Measurements(
    () => this.vol,
    () => {
      this.events.onMeasurements(this.listed());
      this.emitContext();
      this.invalidate();
    },
    // A finished measurement puts the tool away, and the magnifier with it.
    () => this.setTool('crosshair'),
  );

  private implants = new Implants({
    spacing: () => this.vol?.spacing ?? null,
    apical: (top) => this.apical(top),
    teeth: (top) => this.teethPoint(top),
    changed: (moving) => {
      this.followImplant(moving);
      if (this.sizeFor !== null && this.sizeFor !== this.implants.selected) this.closeSizeMenu();
      this.events.onMeasurements(this.listed());
      this.emitContext();
      this.invalidate();
    },
    placed: () => {
      this.placedAt = performance.now();
      this.setTool('crosshair');
    },
    // When an implant has been moved, the views move with it, so they still show it as they did.
    moved: (by) => {
      const sp = this.vol!.spacing;
      this.moveCross(this.cross.map((c, a) => c + by[a] / sp[a]) as Vec3);
    },
    tag: (x, y, text) => this.tagAt(x, y, text),
    menu: (implant, x, top, bottom) => this.openSizeMenu(implant, x, top, bottom),
  });
  /** When the last implant was finished; the click that does it must not also enlarge the view. */
  private placedAt = 0;
  /** The plane the view along an implant showed when a drag inside it began. */
  private frozen: { eu: Vec3; ev: Vec3 } | null = null;
  private panoDrag: { part: 'body' | 'tip'; start: [number, number]; spot: { col: number; row: number; aside: number }; from: Vec3; press: [number, number]; moving: boolean; menu: number | null } | null = null;
  /** The implant the cut view is looking along, if it is. */
  private alongImplant: number | null = null;
  /** The implant the cross-sections were last brought to. */
  private sectionsOn: number | null = null;
  /** Set when the selected implant's label should move to the middle cross-section. */
  private labelOnSections = false;
  private sizeMenu!: HTMLElement;
  private sizeFor: number | null = null;
  /** Measurements and implants together, as the views see them: one layer drawn over the picture. */
  /** The maxillary sinuses, found in the background once the jaws have been separated. */
  readonly sinus = new Sinus(() => {
    this.boneStamp++;
    this.events.onSinus(this.sinus.found);
    this.events.onMeasurements(this.listed());
    this.invalidate();
  });
  /** The nerve canals of the lower jaw: proposed in the background, shown with the Nerve tool, the user's to correct and confirm. */
  readonly nerve = new Nerve(() => {
    this.boneStamp++;
    this.events.onNerve(this.nerve.status);
    this.events.onMeasurements(this.listed());
    this.invalidate();
  });
  /** Bone height: whether it is shown, which implant's is being changed and which of its two marks is in hand or under the pointer, and what was last worked out for each implant. */
  private boneOn = false;
  private boneEdit: number | null = null;
  private boneHeld: 'crest' | 'limit' | null = null;
  private boneHot: 'crest' | 'limit' | null = null;
  private boneStamp = 0;
  private boneKept = new Map<number, { key: string; height: BoneHeight | null }>();
  private layer: Marks = {
    // While an implant waits for its tip, the next click anywhere is that tip, whatever lies under it.
    hit: (view, x, y, reach) => this.boneMark(view, x, y, reach) ?? (this.tool === 'nerve' ? true : null) ?? (this.implants.placing() ? true : null) ?? this.implants.hit(view, x, y, reach) ?? this.marks.hit(view, x, y, reach),
    pointerDown: (view, x, y, tool, reach) => {
      // While an implant's bone height is being changed, its two marks come first.
      const mark = this.boneMark(view, x, y, reach);
      if (mark) {
        this.boneHeld = mark;
        return 'drag';
      }
      // With the Nerve tool a press takes a handle or the canal's ring in hand; anywhere else it is an ordinary click.
      if (this.tool === 'nerve') return this.nerve.pointerDown(view, x, y, reach);
      // A measurement waiting for its next point takes the click; otherwise implants come first.
      if (!this.marks.awaiting() || this.implants.placing()) {
        const taken = this.implants.pointerDown(view, x, y, this.tool === 'implant', reach);
        if (taken) {
          if (this.marks.selected !== null) {
            this.marks.selected = null;
            this.events.onMeasurements(this.listed());
          }
          return taken;
        }
      }
      const taken = this.marks.pointerDown(view, x, y, tool, reach);
      if (taken && this.implants.selected !== null) {
        this.implants.selected = null;
        this.closeSizeMenu();
        this.events.onMeasurements(this.listed());
      }
      return taken;
    },
    pointerMove: (view, x, y) => (this.boneHeld ? this.boneDrag(view, x, y) : this.nerve.active() ? this.nerve.pointerMove(view, x, y) : this.implants.active() ? this.implants.pointerMove(view, x, y) : this.marks.pointerMove(view, x, y)),
    pointerUp: (view) => (this.boneHeld ? void (this.boneHeld = null) : this.nerve.active() ? this.nerve.pointerUp() : this.implants.active() ? this.implants.pointerUp() : this.marks.pointerUp(view)),
    hover: (view, x, y, reach) => this.boneHover(view, x, y, reach) ?? (this.tool === 'nerve' ? this.nerve.hover(view, x, y, reach) : null) ?? (this.marks.awaiting() && !this.implants.placing() ? null : this.implants.hover(view, x, y, reach)) ?? this.marks.hover(view, x, y, reach),
    draw: (ctx, view) => {
      this.sinus.draw(ctx, view);
      this.nerve.draw(ctx, view, this.nerveGapShown());
      this.implants.draw(ctx, view);
      this.drawBone(ctx, view);
      this.marks.draw(ctx, view);
    },
  };

  constructor(private stage: HTMLElement, private events: ViewerEvents) {
    this.glCanvas = el('canvas', 'layer', stage);
    this.overlay = el('canvas', 'layer', stage);
    this.ctx = this.overlay.getContext('2d')!;
    this.renderer = new SliceRenderer(this.glCanvas);
    this.renderer.onRestore = () => {
      for (const p of this.panes) p.dirty = true;
      this.sectionPane.restored();
      this.volumeRenderer.init();
      this.pane3d.restored();
      this.invalidate();
    };
    this.grid = el('div', 'panes', stage);
    this.tag = el('div', 'drag-tag', stage);
    this.tag.hidden = true;

    for (const kind of KINDS) {
      const pe = el('div', `pane pane-${kind}`, this.grid);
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
        coarse: 1, coarseScratch: null, lastChange: 0, refine: null,
      };
      this.panes.push(pane);
      this.bind(pane);
      this.bindSlider(pane);
      resetBtn.addEventListener('click', () => this.resetPane(pane));
      enlargeBtn.addEventListener('click', () => this.enlarge(pane));
    }
    this.focus = this.active = this.panes[0];
    for (const p of this.panes) this.watch(p.el, 'slice');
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
        if (this.justPlaced()) return;
        this.panoMax = !this.panoMax;
        this.sectionsMax = false;
        this.maximised = null;
        this.applyLayout();
      },
      sections: () => this.sectionPane.marks(),
      sinusFloor: (hidden) => this.sinus.floor(hidden),
      nerves: (print) => this.nerve.lines(print),
      nervePress: (id, handle, step, col, row) => !!this.pano && this.nerve.pressPano(id, handle, step, this.pano.toVoxel(col, row)),
      nerveDrag: (col, row) => {
        if (this.pano) this.nerve.dragPano(this.pano.toVoxel(col, row));
      },
      nerveRelease: () => this.nerve.pointerUp(),
      nerveHover: (id, handle, step) => this.nerve.hoverPano(id, handle, step),
      nerveRemove: (id, handle) => this.nerve.removePano(id, handle),
      implants: () => this.implantEnds(),
      implantPress: (id, part, col, row) => {
        if (id === null || part === null || this.implants.placing()) {
          if (this.tool !== 'implant' && !this.implants.placing()) return false;
          // Placing on the panoramic puts the point in the middle of the jaw there, and the
          // first click brings the other views to it for the fine work.
          const at = this.panoPlace(col, row, 0);
          if (this.implants.point(at, null)) this.moveCross(this.voxelOf(at));
          return true;
        }
        const was = this.implants.selected === id;
        const im = this.implants.begin(id, part);
        if (!im) return false;
        const from = part === 'tip' ? tipOf(im) : im.top;
        this.panoDrag = { part, start: [col, row], spot: this.panoSpot(from), from: [...from], press: [NaN, NaN], moving: false, menu: was && part === 'body' ? id : null };
        return true;
      },
      implantDrag: (col, row, x, y) => {
        const d = this.panoDrag;
        if (!d) return;
        if (!d.moving) {
          // The same small allowance as on the other views: a click alone moves nothing.
          if (Number.isNaN(d.press[0])) d.press = [x, y];
          const far = Math.hypot(x - d.press[0], y - d.press[1]);
          if (far < 3) return;
          d.moving = true;
          d.start = [d.start[0] + ((col - d.start[0]) * 3) / far, d.start[1] + ((row - d.start[1]) * 3) / far];
        }
        // It moves as far as the pointer has, along the jaw and up or down, keeping its place
        // between cheek and tongue.
        const here = this.panoPlace(d.spot.col + col - d.start[0], d.spot.row + row - d.start[1], d.spot.aside);
        const was = this.panoPlace(d.spot.col, d.spot.row, d.spot.aside);
        const to = d.from.map((v, a) => v + here[a] - was[a]) as Vec3;
        if (d.part === 'body') this.implants.slideTo(to);
        else this.implants.turnTo(to);
        const im = this.implants.selected === null ? undefined : this.implants.get(this.implants.selected);
        this.tagAt(x, y, d.part === 'body' || !im ? 'Move' : `Tilt ${this.implants.tilt(im).toFixed(0)}°`);
      },
      implantRelease: (x, y) => {
        const d = this.panoDrag;
        this.panoDrag = null;
        this.implants.pointerUp();
        // A click, not a drag, on the selected implant opens its menu.
        if (d && !d.moving && d.menu !== null) this.implantMenuAt(d.menu, x, y);
      },
      wheelSections: (delta) => this.sectionPane.wheel(delta),
      implantHover: (col, row) => {
        if (!this.implants.placing()) return false;
        this.implants.aim(this.panoPlace(col, row, 0));
        return true;
      },
      rebuild: (slab) => void this.buildPano(slab).catch(() => this.panoPane.setBusy(false)),
      print: (at) => this.events.onPrint(at),
    });
    this.cutPane = new CutPane(this.grid, this.renderer, {
      tool: () => this.tool,
      marks: () => this.layer,
      navigate: (voxel) => {
        // With the Cut tool a click picks an end; otherwise it moves the slice views.
        if (this.tool === 'cut') this.pickCutPoint(voxel.map((v) => v + 0.5) as Vec3);
        else this.moveCross(voxel);
      },
      movePoint: (index, voxel) => {
        const def = this.cutPane.def;
        if (isPoints(def)) this.setCut({ ...def, p: index === 0 ? voxel : def.p, q: index === 1 ? voxel : def.q });
      },
      spin: (degrees, settled) => {
        const def = this.cutPane.def;
        if (isPoints(def)) this.setCut({ ...def, spin: degrees }, !settled);
      },
      slide: (steps) => {
        const def = this.cutPane.def;
        if (!def || isPoints(def)) return;
        // Sideways means across the line, within the view it was drawn on, a voxel-width at a time.
        const len = Math.hypot(def.b[0] - def.a[0], def.b[1] - def.a[1]) || 1;
        const by = steps * Math.min(...this.vol!.spacing);
        const shift: Point = [(-(def.b[1] - def.a[1]) / len) * by, ((def.b[0] - def.a[0]) / len) * by];
        this.setCut({ ...def, a: [def.a[0] + shift[0], def.a[1] + shift[1]], b: [def.b[0] + shift[0], def.b[1] + shift[1]] });
      },
      invalidate: () => this.invalidate(),
      tag: (x, y, text) => {
        this.tag.hidden = text === null;
        if (text === null) return;
        this.tag.textContent = text;
        this.tag.style.left = `${clamp(x + 16, 4, this.stage.clientWidth - 130)}px`;
        this.tag.style.top = `${clamp(y + 18, 4, this.stage.clientHeight - 28)}px`;
      },
      window: () => [this.center, this.width],
      setWindow: (c, w) => this.setWindow(c, w),
      toggleMaximise: () => {
        if (this.justPlaced()) return;
        this.cutMax = !this.cutMax;
        this.maximised = null;
        this.applyLayout();
      },
      close: () => this.closeCut(),
    });
    const tagAt = (x: number, y: number, text: string | null) => this.tagAt(x, y, text);
    const lead = (voxel: Vec3) => {
      this.sectionsLead = true;
      this.moveCross(voxel.map(Math.floor) as Vec3);
      this.sectionsLead = false;
    };
    this.sectionPane = new SectionPane(this.grid, this.renderer, {
      tool: () => this.tool,
      marks: () => this.layer,
      crosshair: () => this.cross,
      pick: (voxel) => {
        // With the Cut tool a click picks an end; otherwise it moves the other views here.
        if (this.tool === 'cut') this.pickCutPoint(voxel);
        else lead(voxel);
      },
      moveTo: lead,
      invalidate: () => this.invalidate(),
      tag: tagAt,
      window: () => [this.center, this.width],
      setWindow: (c, w) => this.setWindow(c, w),
      showLines: () => this.showCross,
      hasImplants: () => this.implants.items.length > 0,
      toImplant: () => this.showImplantOnSections(),
      toggleMaximise: () => {
        if (this.justPlaced()) return;
        this.sectionsMax = !this.sectionsMax;
        this.panoMax = false;
        this.maximised = null;
        this.applyLayout();
      },
    });
    this.watch(this.sectionPane.el, 'sections');
    this.watch(this.panoPane.el, 'pano');
    this.watch(this.cutPane.el, 'cut');
    this.volumeRenderer = new VolumeRenderer(this.renderer.context);
    this.pane3d = new Pane3D(this.grid, this.volumeRenderer, {
      tool: () => this.tool,
      crosshairMm: () => this.cross.map((c, a) => (c + 0.5) * this.vol!.spacing[a]) as Vec3,
      navigateMm: (mm) => {
        const voxel = mm.map((v, a) => v / this.vol!.spacing[a]) as Vec3;
        if (this.tool === 'cut') this.pickCutPoint(voxel);
        else if (this.tool === 'implant' || this.implants.placing()) {
          // On the model the point lands on the bone surface that was clicked.
          if (this.implants.point(mm, null)) this.moveCross(this.voxelOf(mm));
        } else this.moveCross(voxel.map(Math.floor) as Vec3);
      },
      aimMm: (mm) => this.implants.aim(mm),
      aiming: () => this.implants.placing(),
      implantsLoose: () => this.tool === 'crosshair' && !this.implants.placing(),
      implantGrab: (id, part) => {
        this.closeSizeMenu();
        return this.implants.begin(id, part) !== null;
      },
      implantSlide: (top) => this.implants.slideTo(top),
      implantTurn: (at) => {
        this.implants.turnTo(at);
        const im = this.implants.items.find((m) => m.id === this.implants.selected);
        return im ? this.implants.tilt(im) : 0;
      },
      implantDrop: () => this.implants.pointerUp(),
      implantMenu: (id, x, y) => this.implantMenuAt(id, x, y),
      hasJaws: () => this.pano !== null,
      pathOf: (im) => this.implants.abutment(im)?.dir ?? [-im.dir[0], -im.dir[1], -im.dir[2]],
      jawByHeight: (mm) => {
        const { w, flipW } = this.panes[0].plane!;
        const bite = this.pano ? this.pano.biteSlice + 0.5 : this.vol!.dims[w] / 2;
        return (mm[w] / this.vol!.spacing[w] - bite) * (flipW ? 1 : -1) > 0 ? 2 : 1;
      },
      jawWhere: () => this.jawWhere(),
      jawsChanged: () => this.emitContext(),
      cutMarks: () => {
        const def = this.cutPane.def;
        const sp = this.vol!.spacing;
        const points = this.cutPick ? [this.cutPick] : this.cutOn && isPoints(def) ? [def.p, def.q] : [];
        if (this.alongImplant !== null) return [];
        return points.map((v) => [v[0] * sp[0], v[1] * sp[1], v[2] * sp[2]] as Vec3);
      },
      implants: () => this.implants.items.map((im) => ({ implant: im, abutment: this.implants.abutment(im), chosen: im.id === this.implants.selected, text: Implants.shortName(im) })),
      invalidate: () => this.invalidate(),
      tag: (x, y, text) => {
        this.tag.hidden = text === null;
        if (text === null) return;
        this.tag.textContent = text;
        this.tag.style.left = `${clamp(x + 16, 4, this.stage.clientWidth - 130)}px`;
        this.tag.style.top = `${clamp(y + 18, 4, this.stage.clientHeight - 28)}px`;
      },
      toggleMaximise: () => {
        if (this.justPlaced()) return;
        this.threeMax = !this.threeMax;
        this.maximised = null;
        this.applyLayout();
      },
    });
    this.watch(this.pane3d.el, 'three');
    this.buildSizeMenu();
    this.angles = new AngleWindow(
      this.stage,
      {
        paths: () =>
          this.implants.items.map((im) => {
            const now = this.implants.abutment(im);
            return {
              id: im.id,
              name: Implants.nameOf(im),
              jaw: this.pane3d.jawOf(im),
              path: now?.dir ?? [-im.dir[0], -im.dir[1], -im.dir[2]],
              note: now ? `${now.angle}° abutment` : 'no abutment',
            };
          }),
        selected: () => this.implants.selected,
        select: (id) => {
          if (!this.implants.get(id)) return;
          this.implants.selected = id;
          this.events.onMeasurements(this.listed());
          this.emitContext();
          this.invalidate();
        },
        limitChanged: (degrees) => this.events.onAngleLimit(degrees),
      },
      10,
    );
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
    this.implants.clear();
    this.untie();
    this.closeSizeMenu();
    this.pano = null;
    this.panoOn = this.panoMax = this.sectionsMax = false;
    this.panoPane.setImage(null);
    this.sectionPane.setVolume(vol);
    this.vol3d = null;
    this.sinus.stop();
    this.nerve.stop();
    if (this.tool === 'nerve') this.setTool('crosshair');
    this.events.onSinus(null);
    this.events.onNerve(this.nerve.status);
    this.angles.hide();
    this.threeOn = this.threeMax = false;
    this.cutOn = this.cutMax = false;
    this.cutPick = null;
    this.cutPane.setVolume(vol);
    this.threeReady = this.panoReady = null;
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
    this.autoHeight = null;
    this.defaultWindow = window;
    this.setWindow(window[0], window[1]);
    this.invalidate();
  }

  /** Call while loading, as each slice of the volume (index along k) arrives. */
  /** The loading ring has come down over the scan, or lifted: lifted, everything is drawn afresh. */
  setCovered(on: boolean): void {
    this.covered = on;
    if (on) return;
    for (const p of this.panes) p.dirty = true;
    this.invalidate();
  }

  sliceLoaded(k: number): void {
    for (const p of this.panes) {
      if (!p.plane) continue;
      if (p.plane.w !== 2 || this.cross[2] === k) p.dirty = true;
    }
    // While the loading ring covers the scan there is nothing to see: the slices are only noted.
    if (this.covered) return;
    // Slices arrive far faster than the screen needs to show them, and every redraw takes time
    // away from reading the next ones. A few redraws a second is enough to watch the scan fill in.
    if (this.loadRedraw === null) {
      this.loadRedraw = window.setTimeout(() => {
        this.loadRedraw = null;
        this.invalidate();
      }, 300);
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
    if (tool !== this.tool) {
      this.marks.cancel();
      this.implants.cancel();
    }
    // Adjusting the separation of the jaws is done with Browse in hand: picking any other tool
    // leaves it (paint not yet applied is dropped, as when it is left by its own button).
    if (tool !== 'crosshair' && this.pane3d?.fixing) this.pane3d.setFixing(false);
    // The nerve canals are changed in the panoramic view only (on the panoramic and its cross-sections).
    if (tool === 'nerve' && !this.panoOn) tool = 'crosshair';
    this.tool = tool;
    this.nerve.edit(tool === 'nerve', this.nerveOnly);
    this.grid.dataset.tool = tool;
    this.events.onTool(tool);
  }

  setLayout(layout: Layout): void {
    this.layout = layout;
    this.maximised = null;
    this.panoOn = this.panoMax = this.sectionsMax = false;
    this.threeOn = this.threeMax = false;
    this.cutMax = false;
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

  // ---- tips and "not here" notes --------------------------------------------------------

  private emitContext(): void {
    // Every change to an implant or to what is selected comes through here.
    this.angles?.update();
    const context: Context = {
      over: this.over,
      selected: this.marks.selected !== null,
      pendingAngle: this.marks.awaiting(),
      hasCut: this.cutOn,
      picking: this.cutPick !== null,
      cutThroughPoints: this.cutOn && isPoints(this.cutPane.def),
      implant: this.implants.selected !== null,
      alongImplant: this.cutOn && this.alongImplant !== null,
      placing: this.implants.placing(),
      fixingJaws: this.pane3d?.fixing ?? false,
    };
    const key = JSON.stringify(context);
    if (key === this.lastContext) return;
    this.lastContext = key;
    this.events.onContext(context);
  }

  /** Shows a short message inside a view for a few seconds: why something does not work there. */
  private note(el: HTMLElement, text: string): void {
    let box = el.querySelector<HTMLElement>('.pane-note');
    if (!box) {
      box = document.createElement('div');
      box.className = 'pane-note';
      box.setAttribute('role', 'status');
      el.appendChild(box);
    }
    box.textContent = text;
    box.hidden = false;
    clearTimeout(Number(box.dataset.timer));
    box.dataset.timer = String(window.setTimeout(() => (box!.hidden = true), 5000));
  }

  /** Tracks which view the pointer is over, and explains tools that do not apply to it. */
  private watch(el: HTMLElement, over: Exclude<Over, null>): void {
    el.addEventListener('pointerenter', () => {
      this.over = over;
      this.emitContext();
    });
    if (over === 'slice') return;
    el.addEventListener(
      'pointerdown',
      (ev) => {
        if (ev.button !== 0 || (ev.target as HTMLElement).closest('.pane-tools, .pane-views')) return;
        const measuring = !!MEASURE_TOOLS[this.tool];
        if (this.tool === 'cut' && over === 'pano') this.note(el, 'Pick the two ends on a slice view or on the 3D model.');

        else if (measuring && over === 'pano') {
          this.note(el, 'Distances cannot be measured on the panoramic, because it is an unrolled image. Your click has moved the cross-sections below to this spot: measure on those.');
        } else if (measuring && over === 'three') {
          this.note(el, 'Measure on the slice views. Click a point on the model to bring the slice views to it.');
        }
      },
      true,
    );
  }

  // ---- measurements ---------------------------------------------------------------------

  /** One view as the measurement layer sees it: its slice and voxel/screen conversions. */
  private view(p: Pane): PaneView {
    const pl = p.plane!;
    const { dims, spacing } = this.vol!;
    const slice = this.cross[pl.w];
    // The plane's own coordinates: millimetres along the view's two volume axes, from index zero.
    const o: Vec3 = [0, 0, 0];
    o[pl.w] = slice + 0.5;
    const eu: Vec3 = [0, 0, 0];
    eu[pl.u] = 1 / spacing[pl.u];
    const ev: Vec3 = [0, 0, 0];
    ev[pl.v] = 1 / spacing[pl.v];
    const frame: Frame = {
      key: `${p.kind}:${slice}`, label: `${TITLES[p.kind]} ${slice + 1}`, color: p.kind,
      o, eu, ev, home: { pane: p.kind, slice },
    };
    const sizeU = dims[pl.u] * spacing[pl.u];
    const sizeV = dims[pl.v] * spacing[pl.v];
    return {
      frame,
      width: p.rect.w,
      height: p.rect.h,
      toScreen: (a, b) => this.toScreen(p, pl.flipU ? sizeU - a : a, pl.flipV ? sizeV - b : b),
      toPlane: (x, y) => {
        const [U, V] = this.toDisplay(p, x, y);
        return [pl.flipU ? sizeU - U : U, pl.flipV ? sizeV - V : V];
      },
      left: p.rect.x,
      top: p.rect.y,
    };
  }

  /**
   * The view now showing a given plane, whichever kind it is: what the measurement layer needs,
   * where it is on the stage, and how to read its picture for the magnifier.
   */
  private surface(key: string): { view: PaneView; rect: Pane['rect']; bounds?: Pane['rect']; slot: number; texelAt(x: number, y: number): [number, number] } | null {
    const p = this.panes.find((q) => q.rect.w > 2 && this.view(q).frame.key === key);
    if (p) return { view: this.view(p), rect: p.rect, slot: this.panes.indexOf(p), texelAt: (x, y) => this.texelAt(p, x, y) };
    const cut = this.cutPane.view();
    if (cut?.frame.key === key) return { view: cut, rect: this.cutPane.rect, slot: this.cutPane.slot, texelAt: (x, y) => this.cutPane.texelAt(x, y) };
    return this.sectionPane.surface(key);
  }

  /** Slice texel under a point of a view (CSS pixels), allowing for a coarse copy being shown. */
  private texelAt(p: Pane, x: number, y: number): [number, number] {
    const pl = p.plane!;
    const [U, V] = this.toDisplay(p, x, y);
    const [fu, fv] = this.toVoxel(p, U, V);
    // The slice texture's x axis is the lower numbered volume axis of the pair.
    return pl.u > pl.v ? [fv / p.coarse, fu / p.coarse] : [fu / p.coarse, fv / p.coarse];
  }

  measurements(): MeasureSummary[] {
    return this.listed();
  }

  /** Measurements, then implants, as one list for the top bar. */
  private listed(): MeasureSummary[] {
    const implants: MeasureSummary[] = this.implants.items.map((im) => {
      const sinus = this.sinusOf(im);
      const nerve = Nerve.text(this.nerveGap(im));
      return {
        id: IMPLANT_IDS + im.id, kind: 'implant', label: Implants.nameOf(im), color: 'implant', selected: im.id === this.implants.selected,
        text: Implants.sizeText(im) + (im.abutment ? `  ·  ${this.implants.abutmentText(im)}` : '') + (sinus ? `  ·  ${sinus.text}` : '') + (nerve ? `  ·  ${nerve.text}` : '') + (this.boneOn && this.boneOf(im) ? `  ·  ${boneText(this.boneOf(im)!)}` : ''),
        implant: { id: im.id, name: im.name ?? '', size: Implants.sizeText(im), abutment: this.implants.abutmentLines(im), sinus, nerve, bone: this.boneListed(im) },
      };
    });
    return [...this.marks.summary(), ...implants];
  }

  /**
   * The panoramic for the printer: the whole of it as a picture about `wide` pixels across, with
   * what was asked for of the implants, the nerve canals and the sinus outline on it (where there
   * are any), and for the implants their size and abutment, in the list's order. `tag` is the short label an implant carries there. Null when there is
   * no panoramic.
   */
  printable(show: PrintChoice, wide = 3000): { picture: HTMLCanvasElement; implants: PrintedImplant[] } | null {
    const can = this.printChoices();
    const on = { implants: show.implants && can.implants > 0, nerves: show.nerves && can.nerves, sinus: show.sinus && can.sinus };
    const bone = on.implants && show.bone && can.bone;
    const picture = this.pano ? this.panoPane.picture(wide, this.invert, on) : null;
    if (!picture) return null;
    const implants = !on.implants ? [] : this.implants.items.map((im) => ({
      tag: Implants.shortName(im), name: im.name?.trim() ?? '', size: Implants.sizeText(im),
      abutment: this.implants.abutmentLines(im)?.[0] ?? null,
      bone: bone && this.boneOf(im) ? boneText(this.boneOf(im)!) : null,
    }));
    return { picture, implants };
  }

  /** What there is that a print-out could show: how many implants, nerve canals (once the Nerve tool has been opened on them), a sinus, a bone height for some implant. */
  printChoices(): { implants: number; nerves: boolean; sinus: boolean; bone: boolean } {
    const nerve = this.nerve.status;
    return { implants: this.implants.items.length, nerves: nerve.opened && nerve.canals > 0, sinus: !!this.sinus.found?.some(Boolean), bone: this.implants.items.some((im) => this.boneOf(im)) };
  }

  // ---- bone height -----------------------------------------------------------------------

  /** The bone there is for an implant (see bone.ts), worked out once for each stand of it; null when its line meets no confirmed canal and no sinus, or the scan's bone level is not known yet. */
  private boneOf(im: Implant): BoneHeight | null {
    if (!this.vol || !this.vol3d) return null;
    const key = `${standOf(im)}|${im.bone ? `${im.bone.crest},${im.bone.limit},${im.bone.at}` : ''}|${this.boneStamp}`;
    const kept = this.boneKept.get(im.id);
    if (kept && kept.key === key) return kept.height;
    const sp = this.vol.spacing;
    const height = measureBone(this.vol, this.boneLevels()!, im, this.nerve.confirmedLines(), (p) => this.sinus.inside([p[0] / sp[0], p[1] / sp[1], p[2] / sp[2]]));
    this.boneKept.set(im.id, { key, height });
    return height;
  }

  /** The scan's levels for telling bone on a line: found once for each scan, from its reduced copy. */
  private boneLevelsOf: { of: Volume3D; levels: BoneLevels } | null = null;
  private boneLevels(): BoneLevels | null {
    const c = this.vol3d;
    if (!c) return null;
    if (this.boneLevelsOf?.of !== c) {
      // The middle of the soft tissue: the middle value of what lies between the air/tissue and tissue/bone levels.
      const lo = Math.round(c.levels.skin * 255);
      const hi = Math.round(c.levels.bone * 255);
      const hist = new Float64Array(256);
      for (let q = 0; q < c.data.length; q += 7) hist[c.data[q]]++;
      let all = 0;
      for (let b = lo; b < hi; b++) all += hist[b];
      let sum = 0;
      let middle = lo;
      for (let b = lo; b < hi; b++) {
        sum += hist[b];
        if (sum >= all / 2) {
          middle = b;
          break;
        }
      }
      this.boneLevelsOf = { of: c, levels: { skin: unitToValue(c.levels.skin), soft: unitToValue(middle / 255), bone: unitToValue(c.levels.bone) } };
    }
    return this.boneLevelsOf.levels;
  }

  /** Where the crest is found on a line (a top and a direction, mm of the scan), as a distance from the top: for checking the finder against known cases. */
  crestOn(top: Vec3, dir: Vec3): { t: number; fromTop: boolean; check: boolean } | null {
    const levels = this.boneLevels();
    if (!this.vol || !levels) return null;
    const h = measureBone(this.vol, levels, { top, dir }, [], () => true);
    return h ? { t: h.crest, fromTop: h.fromTop, check: h.check } : null;
  }

  /** What the list says of an implant's bone height; nothing while bone heights are switched off. */
  private boneListed(im: Implant): { text: string; edited: boolean; editing: boolean; found: boolean; check: boolean } | undefined {
    if (!this.boneOn && this.boneEdit !== im.id) return undefined;
    const h = this.boneOf(im);
    return { text: h ? boneText(h, false) : 'Bone —', edited: !!h?.edited, editing: this.boneEdit === im.id, found: !!h, check: !!h?.check && !h.edited };
  }

  private drawBone(ctx: CanvasRenderingContext2D, view: PaneView): void {
    if (!this.vol || (!this.boneOn && this.boneEdit === null)) return;
    for (const im of this.implants.items) {
      const editing = this.boneEdit === im.id;
      if (!this.boneOn && !editing) continue;
      const h = this.boneOf(im);
      if (h) drawBone(ctx, this.vol, view, im, h, im.diameter / 2, editing, editing ? this.boneHeld ?? this.boneHot : null);
    }
  }

  /** Which mark of the bone height being changed lies under a place in a view. */
  private boneMark(view: PaneView, x: number, y: number, reach: number): 'crest' | 'limit' | null {
    const im = this.boneEdit !== null ? this.implants.get(this.boneEdit) : undefined;
    const h = im && this.vol ? this.boneOf(im) : null;
    return im && h ? boneMarkAt(this.vol!, view, im, h, im.diameter / 2, x, y, reach) : null;
  }

  private boneHover(view: PaneView, x: number, y: number, reach: number): string | null {
    if (this.boneEdit === null) return null;
    const mark = this.boneMark(view, x, y, reach);
    if (mark !== this.boneHot) {
      this.boneHot = mark;
      this.invalidate();
    }
    return mark ? 'grab' : null;
  }

  /** The mark in hand follows the pointer, along the implant's line; the crest stays above the other end. */
  private boneDrag(view: PaneView, x: number, y: number): void {
    const im = this.boneEdit !== null ? this.implants.get(this.boneEdit) : undefined;
    const h = im ? this.boneOf(im) : null;
    if (!im || !h || !this.vol || !this.boneHeld) return;
    const t = alongLine(this.vol, view, im, x, y);
    const at = standOf(im);
    const mine = im.bone && im.bone.at === at ? im.bone : { at };
    im.bone = this.boneHeld === 'crest' ? { ...mine, crest: Math.min(t, h.limit - 0.5) } : { ...mine, limit: Math.max(t, h.crest + 0.5) };
    this.events.onMeasurements(this.listed());
    this.invalidate();
  }

  /** Shows or hides every implant's bone height, in the list and on the views. */
  setBoneShown(on: boolean): void {
    this.boneOn = on;
    if (!this.vol) return;
    this.events.onMeasurements(this.listed());
    this.invalidate();
  }

  /**
   * Opens an implant's bone height to be changed: the view along the implant comes up, which
   * holds the whole line, and the two marks on it (the crest; the canal's top or the sinus floor)
   * can be slid along it. With null, done.
   */
  editBone(id: number | null): void {
    if (id === null) {
      if (this.boneEdit !== null && this.alongImplant === this.boneEdit) this.closeCut();
      this.endBoneEdit();
      return;
    }
    const im = this.implants.get(id);
    if (!im || !this.vol) return;
    if (this.viewMode() !== 'slices') void this.setView('slices', () => {});
    this.implants.selected = id;
    this.viewAlongImplant(id);
    this.boneEdit = id;
    this.events.onMeasurements(this.listed());
    this.invalidate();
  }

  /** Puts an implant's bone height back to what the viewer measures. */
  resetBone(id: number): void {
    const im = this.implants.get(id);
    if (!im) return;
    delete im.bone;
    this.events.onMeasurements(this.listed());
    this.invalidate();
  }

  private endBoneEdit(): void {
    if (this.boneEdit === null) return;
    this.boneEdit = null;
    this.boneHeld = this.boneHot = null;
    if (!this.vol) return;
    this.events.onMeasurements(this.listed());
    this.invalidate();
  }

  /** What the list says of an implant and the nearest sinus, or null when none is near. */
  private sinusOf(im: Implant): { text: string; near: boolean } | null {
    return Sinus.text(this.sinus.forImplant(im.top, im.dir, im.length, (t) => crestAt(im, t)));
  }

  /** The bone between an implant and the nearest accepted nerve canal. */
  private nerveGap(im: Implant): NerveGap | null {
    return this.nerve.forImplant(im.top, im.dir, im.length, (t) => crestAt(im, t));
  }

  /** The same for the selected implant, for the line drawn from it to the canal. */
  private nerveGapShown(): NerveGap | null {
    const im = this.implants.items.find((m) => m.id === this.implants.selected);
    return im ? this.nerveGap(im) : null;
  }

  /**
   * Takes up the Nerve tool: for both canals (the first time it is opened), or for the patient's
   * right or left one alone, the other staying confirmed and measured. Only in the panoramic view.
   */
  startNerve(side: string | null): void {
    if (!this.panoOn) return;
    const index = side ? this.nerve.indexOf(side) : -1;
    this.nerveOnly = index >= 0 ? index : null;
    this.setTool('nerve');
  }

  /** Confirms the nerve canals as they stand (and puts the Nerve tool down, which locks them); or forgets the user's changes and starts again from the proposal. */
  confirmNerves(): void {
    this.nerve.confirm();
    this.setTool('crosshair');
  }

  /** Clears a side's canal for the user to draw it themselves on the panoramic; or stops taking their clicks as its points. */
  drawNerve(on: boolean): void {
    if (on) this.nerve.redraw();
    else this.nerve.setDrawing(false);
  }

  clearNerves(): void {
    this.nerve.clear();
  }

  /** Traces the nerve canals, once the jaws have been separated: a proposal for the user. */
  private findNerves(): void {
    const where = this.jawWhere();
    const plane = this.pane3d.jaws.plane;
    if (!this.vol || !this.vol3d || !where || !plane) return;
    const jaws = this.pane3d.jaws;
    // The panoramic shows the patient's right on its left.
    this.nerve.sideName = (voxel) => (this.pano && this.pano.fromVoxel(voxel).col < this.pano.width / 2 ? 'right' : 'left');
    this.nerve.start(this.vol, this.vol3d, where, plane, unitToValue(this.vol3d.levels.bone + 0.015), (i, j, k) => jaws.partAt(i, j, k) === 1);
  }

  /** Shows or hides the outlines of the sinuses; hidden, implants are not measured against them either. */
  setSinusShown(on: boolean): void {
    this.sinus.shown = on;
    // (With no scan open there is nothing to list or draw: the page sets these as it starts, before its list exists.)
    if (!this.vol) return;
    this.events.onMeasurements(this.listed());
    this.invalidate();
  }

  /** Shows or hides the nerve canals, without changing how they stand; hidden, implants are not measured against them, and they cannot be changed. */
  setNerveShown(on: boolean): void {
    if (!on && this.tool === 'nerve') this.setTool('crosshair');
    this.nerve.shown = on;
    if (!this.vol) return;
    this.events.onNerve(this.nerve.status);
    this.events.onMeasurements(this.listed());
    this.invalidate();
  }

  /** Looks for the sinuses, once the jaws have been separated and their plane is known. */
  private findSinuses(): void {
    const where = this.jawWhere();
    const plane = this.pane3d.jaws.plane;
    if (!this.vol || !this.vol3d || !where || !plane) return;
    this.sinus.start(this.vol3d, this.vol.spacing, where, plane);
  }

  removeMeasurement(id: number): void {
    if (id >= IMPLANT_IDS) this.implants.remove(id - IMPLANT_IDS);
    else this.marks.remove(id);
  }

  /** Deletes the selected measurement or implant. Returns false when nothing was selected. */
  removeSelectedMeasurement(): boolean {
    // With the Nerve tool in hand it is the canal's point last touched that goes.
    if (this.tool === 'nerve') return this.nerve.remove();
    if (this.implants.selected !== null) {
      this.implants.remove(this.implants.selected);
      return true;
    }
    if (this.marks.selected === null) return false;
    this.marks.remove(this.marks.selected);
    return true;
  }

  clearMeasurements(): void {
    this.implants.clear();
    this.closeSizeMenu();
    if (this.alongImplant !== null) this.closeCut();
    this.marks.clear();
    this.events.onMeasurements(this.listed());
    this.emitContext();
    this.invalidate();
  }

  /** Abandons a half-drawn angle and clears the selection. */
  cancelMeasurement(): void {
    this.marks.cancel();
    this.closeSizeMenu();
    if (this.pane3d.escape()) return;
    // An implant whose tip has not been clicked yet is dropped; the tool stays for another go.
    if (this.implants.cancel()) return;
    if (this.implants.selected !== null) {
      this.implants.selected = null;
      this.events.onMeasurements(this.listed());
      this.emitContext();
      this.invalidate();
    }
    if (this.cutPick) {
      this.cutPick = null;
      this.emitContext();
      this.invalidate();
    }
    if (this.marks.selected !== null) {
      this.marks.selected = null;
      this.events.onMeasurements(this.listed());
      this.emitContext();
      this.invalidate();
    }
  }

  /** Brings all three views to a measurement: its slice, with the crosshair at its centre. */
  showMeasurement(id: number): void {
    const im = id >= IMPLANT_IDS ? this.implants.get(id - IMPLANT_IDS) : undefined;
    if (im && this.vol) {
      // An implant: every view goes to its top, and it becomes the selected one.
      this.marks.selected = null;
      this.implants.selected = im.id;
      this.implants.focus = null;
      this.moveCross(im.top.map((v, a) => Math.floor(v / this.vol!.spacing[a])) as Vec3);
      this.events.onMeasurements(this.listed());
      this.emitContext();
      return;
    }
    const m = this.marks.get(id);
    if (!m || !this.vol) return;
    const f = m.frame;
    const ca = m.points.reduce((s, p) => s + p[0], 0) / m.points.length;
    const cb = m.points.reduce((s, p) => s + p[1], 0) / m.points.length;
    const next = [0, 1, 2].map((a) => Math.floor(f.o[a] + ca * f.eu[a] + cb * f.ev[a])) as Vec3;
    const home = f.home as { cut?: CutDef; section?: number };
    if (home.cut) {
      this.untie();
      this.setCut(home.cut, false, true);
    }
    this.implants.selected = null;
    this.marks.selected = id;
    if (home.section !== undefined && this.pano) {
      // A measurement on a cross-section: back to the panoramic view with that one in the middle.
      if (!this.panoOn || this.panoMax || this.maximised) {
        this.threeOn = this.threeMax = this.cutOn = this.cutMax = false;
        this.panoOn = true;
        this.panoMax = false;
        this.maximised = null;
        this.applyLayout();
      }
      this.sectionsLead = true;
      this.moveCross(next);
      this.sectionsLead = false;
      this.sectionPane.show(home.section, cb);
    } else this.moveCross(next);
    this.events.onMeasurements(this.listed());
    this.emitContext();
    this.invalidate();
  }

  /** Adds a measurement from voxel coordinates in a named view; used by automated checks. */
  addMeasurement(kind: MeasureKind, pane: PaneKind, points: Vec3[]): MeasureSummary {
    const p = this.panes.find((x) => x.kind === pane)!;
    const pl = p.plane!;
    const sp = this.vol!.spacing;
    const m = this.marks.add(kind, this.view(p).frame, points.map((v) => [v[pl.u] * sp[pl.u], v[pl.v] * sp[pl.v]] as Point));
    return this.marks.summary().find((s) => s.id === m.id)!;
  }

  /** Moves the selected measurement's point by a step on screen (dx, dy in -1..1), of `mm` millimetres. */
  nudgeMeasurement(dx: number, dy: number, mm: number): boolean {
    const m = this.marks.selected === null ? undefined : this.marks.get(this.marks.selected);
    const implant = this.implants.selected !== null && this.implants.focus !== null;
    if ((!m && !implant) || !this.vol) return false;
    // An implant moves within the view it was last touched in.
    const view = this.surface(implant ? this.implants.focus! : m!.frame.key)?.view;
    if (!view) return false;
    // Which way "right" and "down" on screen run in the plane's own coordinates.
    const o = view.toPlane(0, 0);
    const r = view.toPlane(1, 0);
    const d = view.toPlane(0, 1);
    const unit = (p: Point): Point => {
      const l = Math.hypot(p[0] - o[0], p[1] - o[1]) || 1;
      return [(p[0] - o[0]) / l, (p[1] - o[1]) / l];
    };
    const ex = unit(r);
    const ey = unit(d);
    const da = (dx * ex[0] + dy * ey[0]) * mm;
    const db = (dx * ex[1] + dy * ey[1]) * mm;
    if (!implant) return this.marks.nudge(da, db);
    const f = view.frame;
    const sp = this.vol.spacing;
    return this.implants.nudge([0, 1, 2].map((a) => (da * f.eu[a] + db * f.ev[a]) * sp[a]) as Vec3);
  }

  // ---- implants -------------------------------------------------------------------------

  /** Which way the roots point at a place in the jaws: down below the bite, up above it. */
  private apical(top: Vec3): Vec3 {
    const vol = this.vol!;
    const { w, flipW } = this.panes[0].plane!;
    const up = flipW ? 1 : -1;
    const bite = this.pano ? this.pano.biteSlice + 0.5 : vol.dims[w] / 2;
    const dir: Vec3 = [0, 0, 0];
    dir[w] = (top[w] / vol.spacing[w] - bite) * up > 0 ? up : -up;
    return dir;
  }

  /**
   * The middle of the teeth beside an implant's top: the point of the jaw's curve at that place
   * along the arch, at the height of the crowns on the implant's side of the bite. This is where
   * a screw channel should come out through a back tooth; it is an estimate from the curve the
   * panoramic found, good to a millimetre or two where there are teeth to follow.
   */
  private teethPoint(top: Vec3): Vec3 | null {
    if (!this.pano || !this.vol) return null;
    const { w, flipW } = this.panes[0].plane!;
    const sp = this.vol.spacing;
    const up = flipW ? 1 : -1;
    const bite = this.pano.biteSlice;
    const above = (top[w] / sp[w] - 0.5 - bite) * up > 0;
    const level = bite + (above ? up : -up) * (CROWN_MM / sp[w]);
    const spot = this.panoSpot(top);
    const [first, step] = this.panoRows(spot.col);
    return this.panoPlace(spot.col, (level - first) / step + 0.5, 0);
  }

  /** The voxel that holds a place in the scan given in millimetres. */
  private voxelOf(mm: Vec3): Vec3 {
    const { spacing, dims } = this.vol!;
    return mm.map((v, a) => clamp(Math.floor(v / spacing[a]), 0, dims[a] - 1)) as Vec3;
  }

  /** Each implant's two ends as voxels, for the panoramic. */
  private implantEnds(): { id: number; name: string; top: Vec3; tip: Vec3; radius: number; profile: [number, number][]; chosen: boolean; placing: boolean; abutment: { neck: Vec3; end: Vec3 } | null }[] {
    if (!this.vol) return [];
    return this.implants.items.map((im) => {
      const now = this.implants.abutment(im);
      const shape = now ? abutmentRings(im, now, 4) : null;
      return {
        id: im.id, name: Implants.shortName(im), top: this.voxelOf(im.top), tip: this.voxelOf(tipOf(im)), radius: im.diameter / 2,
        profile: stationsOf(im).map((t): [number, number] => [t / im.length, crestAt(im, t)]),
        chosen: im.id === this.implants.selected, placing: this.implants.placing() && im.id === this.implants.selected,
        abutment: shape ? { neck: this.voxelOf(shape.neck), end: this.voxelOf(shape.end) } : null,
      };
    });
  }

  /** How the panoramic's rows count through the axial slices at a column: the slice of row 0, and the step per row. */
  private panoRows(col: number): [number, number] {
    const w = this.panes[0].plane!.w;
    const first = this.pano!.toVoxel(col, 0)[w];
    return [first, this.pano!.toVoxel(col, 1)[w] - first || -1];
  }

  /**
   * A position on the panoramic image as a place in the scan (mm): in the middle of the jaw
   * there, or `aside` millimetres from the middle towards the cheek.
   */
  private panoPlace(col: number, row: number, aside: number): Vec3 {
    const pano = this.pano!;
    const { spacing: sp, dims } = this.vol!;
    const { u, v, w } = this.panes[0].plane!;
    const c = clamp(col, 0.5, pano.width - 0.5);
    const [first, step] = this.panoRows(c);
    // Continuous slice position, counted between slice centres.
    const slice = clamp(first + step * (row - 0.5), 0, dims[w] - 1);
    const line = pano.section(c - 0.5);
    const low = Math.floor(slice);
    const middle = line.offset(low) + (line.offset(Math.min(dims[w] - 1, low + 1)) - line.offset(low)) * (slice - low);
    const out: Vec3 = [0, 0, 0];
    out[u] = line.at[0] * sp[u] + (middle + aside) * line.out[0];
    out[v] = line.at[1] * sp[v] + (middle + aside) * line.out[1];
    out[w] = (slice + 0.5) * sp[w];
    return out;
  }

  /** The reverse: where a place in the scan falls on the panoramic, and how far to the cheek side of the jaw's middle. */
  private panoSpot(mm: Vec3): { col: number; row: number; aside: number } {
    const pano = this.pano!;
    const { spacing: sp, dims } = this.vol!;
    const { u, v, w } = this.panes[0].plane!;
    const col = pano.fromVoxel(this.voxelOf(mm)).col;
    const [first, step] = this.panoRows(col);
    const slice = clamp(mm[w] / sp[w] - 0.5, 0, dims[w] - 1);
    const line = pano.section(col - 0.5);
    const low = Math.floor(slice);
    const middle = line.offset(low) + (line.offset(Math.min(dims[w] - 1, low + 1)) - line.offset(low)) * (slice - low);
    const across = (mm[u] - line.at[0] * sp[u]) * line.out[0] + (mm[v] - line.at[1] * sp[v]) * line.out[1];
    return { col, row: (slice - first) / step + 0.5, aside: across - middle };
  }

  /** True just after the click that finished an implant, which may be the second half of a double-click. */
  private justPlaced(): boolean {
    return performance.now() - this.placedAt < 700;
  }

  private tagAt(x: number, y: number, text: string | null): void {
    this.tag.hidden = text === null;
    if (text === null) return;
    this.tag.textContent = text;
    this.tag.style.left = `${clamp(x + 16, 4, this.stage.clientWidth - 130)}px`;
    this.tag.style.top = `${clamp(y + 18, 4, this.stage.clientHeight - 28)}px`;
  }

  private implantCut(im: Implant, spin: number): PointsCut {
    const sp = this.vol!.spacing;
    const voxel = (mm: Vec3) => mm.map((v, a) => v / sp[a]) as Vec3;
    return { kind: 'points', p: voxel(im.top), q: voxel(tipOf(im)), spin };
  }

  /**
   * Takes back the last change: a piece moved between the jaws while that is being fixed,
   * otherwise the last change to an implant. Returns false when there is nothing to take back.
   */
  undo(): boolean {
    if (this.tool === 'nerve') return this.nerve.undo();
    if (this.pane3d.fixing) return this.pane3d.undoFix();
    this.closeSizeMenu();
    return this.implants.undo();
  }

  /**
   * Shows the 3D model looking straight down an implant's path of draw: the path its abutment
   * gives it, or its own axis when it has none.
   */
  async lookDownPath(id: number): Promise<void> {
    const im = this.implants.get(id);
    if (!im) return;
    this.closeSizeMenu();
    await this.show3D(true, () => {});
    this.pane3d.lookAlong(im);
  }

  /** Enter while adjusting the separation of the jaws: does what was painted. False when there is nothing to apply. */
  applyAdjust(): boolean {
    return this.pane3d.applyPaint();
  }

  /** Opens an implant's menu beside a place on the views (stage coordinates). */
  implantMenuAt(id: number, x: number, y: number): void {
    const im = this.implants.get(id);
    if (im) this.openSizeMenu(im, x + 18, y - 30, y + 30);
  }

  /** Gives an implant the standard abutment that fits best. */
  addAbutment(id: number): void {
    this.implants.setAbutment(id, { angle: null });
    if (this.sizeFor === id) this.markSizes();
  }

  /** Gives an implant the user's own label. */
  renameImplant(id: number, name: string): void {
    this.implants.rename(id, name);
    if (this.sizeFor === id) this.markSizes();
  }

  /** Sets the angle up to which the abutment angles window shows green. */
  setAngleLimit(degrees: number): void {
    this.angles.setLimit(degrees);
  }

  /** Where the jaws are in the reduced copy of the scan the 3D model is drawn from. */
  private jawWhere(): JawWhere | null {
    const vol = this.vol;
    const pano = this.pano;
    const small = this.vol3d;
    const plane = this.panes[0].plane;
    if (!vol || !pano || !small || !plane) return null;
    const { u, v, w, flipW } = plane;
    const f = Math.round(vol.dims[0] / small.dims[0]);
    const bite = (pano.biteSlice + 0.5) / f - 0.5;
    // The jaw curve at every height the separation looks at: 32 mm either side of the bite.
    const reach = Math.ceil(32 / small.voxelMm[w]);
    const w0 = Math.max(0, Math.round(bite) - reach);
    const w1 = Math.min(small.dims[w] - 1, Math.round(bite) + reach);
    const lines: Float32Array[] = [];
    for (let k = w0; k <= w1; k++) {
      const centre = pano.outline(clamp(Math.round((k + 0.5) * f), 0, vol.dims[w] - 1)).centre;
      const line = new Float32Array(centre.length);
      for (let q = 0; q < centre.length; q++) line[q] = centre[q] / f;
      lines.push(line);
    }
    return { axes: [u, v, w], up: flipW ? 1 : -1, bite, w0, lines };
  }

  /**
   * Brings the cross-sections to an implant, so the middle one passes through it: the one named,
   * else the selected one, else (or when already there) the next in turn.
   */
  showImplantOnSections(id?: number): void {
    const items = this.implants.items;
    if (!items.length || !this.pano || !this.vol) return;
    let im = id === undefined ? undefined : this.implants.get(id);
    if (!im) {
      const chosen = this.implants.selected;
      const last = items.findIndex((m) => m.id === this.sectionsOn);
      im = chosen !== null && chosen !== this.sectionsOn ? this.implants.get(chosen) : items[(last + 1) % items.length];
    }
    if (!im) return;
    this.closeSizeMenu();
    this.sectionsOn = im.id;
    this.marks.selected = null;
    this.implants.selected = im.id;
    if (!this.panoOn || this.panoMax || this.maximised) {
      this.threeOn = this.threeMax = this.cutOn = this.cutMax = false;
      this.panoOn = true;
      this.panoMax = false;
      this.maximised = null;
      this.applyLayout();
    }
    // The middle of its length: for an implant that leans along the jaw, the one upright slice that
    // shows most of it. With an abutment, its top instead, where the abutment and its path are.
    const along = im.abutment ? 0 : im.length / 2;
    this.moveCross(this.voxelOf(im.top.map((v, a) => v + im!.dir[a] * along) as Vec3));
    this.sectionPane.recentre();
    this.labelOnSections = true;
    this.events.onMeasurements(this.listed());
    this.emitContext();
  }

  /**
   * Shows the cut view along an implant: a slice through its whole length that the wheel turns
   * about it, which is how an implant set at an angle is checked against the bone on every side.
   */
  viewAlongImplant(id: number): void {
    const im = this.implants.get(id);
    if (!im || !this.vol) return;
    if (this.boneEdit !== id) this.endBoneEdit();
    this.closeSizeMenu();
    this.alongImplant = id;
    this.cutPane.bare = true;
    this.setCut(this.implantCut(im, 0), false, true);
    this.emitContext();
  }

  /** Keeps the view along an implant on it while it is moved, turned or resized. */
  private followImplant(moving: boolean): void {
    if (this.alongImplant === null || !this.cutOn) return;
    const im = this.implants.get(this.alongImplant);
    const def = this.cutPane.def;
    if (!im || !isPoints(def)) {
      this.frozen = null;
      this.closeCut();
      return;
    }
    const frame = this.cutPane.view()?.frame;
    if (moving && frame && this.implants.draggedIn() === frame.key) {
      // Dragged within this very view, the implant stays in the plane the picture shows, so the
      // picture is left alone: nothing to rebuild, and so nothing to wait for.
      if (!this.frozen) {
        const sp = this.vol!.spacing;
        const mm = (e: Vec3): Vec3 => [e[0] * sp[0], e[1] * sp[1], e[2] * sp[2]];
        this.frozen = { eu: mm(frame.eu), ev: mm(frame.ev) };
      }
      return;
    }
    let next = this.implantCut(im, def.spin);
    if (this.frozen) {
      // Let go: the view is rebuilt once, on the same plane, which for the implant's new line
      // means a new amount of turn.
      next = { ...next, spin: this.turnFor(next, this.frozen.eu, this.frozen.ev) };
      this.frozen = null;
    }
    const same = next.spin === def.spin && next.p.every((c, a) => c === def.p[a]) && next.q.every((c, a) => c === def.q[a]);
    if (!same) this.setCut(next, moving);
  }

  /**
   * The turn (degrees) that shows a cut through a new line on the plane a picture already has,
   * given that picture's two directions, and the same way round.
   */
  private turnFor(cut: PointsCut, eu: Vec3, ev: Vec3): number {
    const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const normal: Vec3 = [eu[1] * ev[2] - eu[2] * ev[1], eu[2] * ev[0] - eu[0] * ev[2], eu[0] * ev[1] - eu[1] * ev[0]];
    // A cut turned by s has the normal n0 cos s - e0 sin s, so two turns half a circle apart
    // give this plane. One shows it as it is on screen now; the other shows its mirror image.
    const { e0, n0 } = uprightPlane(this.vol!, cut.p, cut.q);
    const first = (Math.atan2(-dot(normal, e0), dot(normal, n0)) * 180) / Math.PI;
    const likeness = (spin: number) => {
      const axes = pointsCutAxes(this.vol!, { ...cut, spin });
      return dot(axes.eu, eu) + dot(axes.ev, ev);
    };
    const second = first > 0 ? first - 180 : first + 180;
    return likeness(first) >= likeness(second) ? first : second;
  }

  /** The cut view goes back to being an ordinary cut. */
  private untie(): void {
    this.endBoneEdit();
    this.alongImplant = null;
    this.cutPane.bare = false;
  }

  private buildSizeMenu(): void {
    const menu = (this.sizeMenu = el('div', 'implant-menu', this.stage));
    menu.hidden = true;
    // Its label: whatever the user wants to call it. The first three characters show on the implant.
    const naming = el('label', 'implant-row', menu);
    el('span', 'implant-name', naming).textContent = 'Label';
    const name = (this.nameInput = el('input', 'implant-label', naming));
    name.type = 'text';
    name.maxLength = 24;
    name.title = 'Your own label for this implant, such as a tooth number. Its first three characters show on the implant.';
    name.addEventListener('input', () => this.sizeFor !== null && this.implants.rename(this.sizeFor, name.value));
    name.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter' || ev.key === 'Escape') name.blur();
    });
    const row = (name: string, values: number[], kind: 'd' | 'l') => {
      const r = el('div', 'implant-row', menu);
      el('span', 'implant-name', r).textContent = name;
      for (const v of values) {
        const b = el('button', 'implant-chip', r);
        b.textContent = kind === 'd' ? v.toFixed(1) : String(v);
        b.dataset[kind] = String(v);
        b.addEventListener('click', () => {
          if (this.sizeFor === null) return;
          this.implants.setSize(this.sizeFor, kind === 'd' ? v : null, kind === 'l' ? v : null);
          this.markSizes();
        });
      }
    };
    row('Diameter', DIAMETERS, 'd');
    row('Length', LENGTHS, 'l');
    // The long lengths (zygomatic, pterygoid) wait behind a link at the end of the lengths.
    const longer = el('button', 'implant-chip implant-more', menu.lastElementChild as HTMLElement);
    longer.textContent = 'Longer ▸';
    longer.dataset.k = 'longer';
    longer.title = '18 to 50 mm';
    longer.addEventListener('click', () => {
      this.longOpen = !this.longOpen;
      this.markSizes();
    });
    row('Longer', LONG_LENGTHS, 'l');
    (menu.lastElementChild as HTMLElement).classList.add('implant-longer');
    // The abutment: none, the standard angle that fits best, or one chosen by hand.
    const chips = (name: string, cls: string, items: [string, string, () => void][]) => {
      const r = el('div', `implant-row ${cls}`, menu);
      el('span', 'implant-name', r).textContent = name;
      for (const [label, key, act] of items) {
        const b = el('button', 'implant-chip implant-blue', r);
        b.textContent = label;
        b.dataset.k = key;
        b.addEventListener('click', () => {
          if (this.sizeFor === null) return;
          act();
          this.markSizes();
        });
      }
    };
    chips('Abutment', 'implant-abutment', [
      ['None', 'none', () => this.implants.setAbutment(this.sizeFor!, 'none')],
      ['Best fit', 'best', () => this.implants.setAbutment(this.sizeFor!, { angle: null })],
      ...ABUTMENT_ANGLES.map((a): [string, string, () => void] => [`${a}°`, String(a), () => this.implants.setAbutment(this.sizeFor!, { angle: a })]),
    ]);
    chips('Aim at', 'implant-aim', [
      ['Middle of the teeth', 'teeth', () => this.implants.setAbutment(this.sizeFor!, { aim: 'teeth' })],
      ['Upright', 'upright', () => this.implants.setAbutment(this.sizeFor!, { aim: 'upright' })],
      ['Parallel', 'parallel', () => {}],
    ]);
    const parallel = el('button', 'implant-along implant-parallel', menu);
    parallel.textContent = 'Make the other abutments parallel to this one';
    parallel.title = 'Each other implant gets the standard abutment that fits this path best';
    parallel.addEventListener('click', () => {
      if (this.sizeFor === null) return;
      this.implants.parallelTo(this.sizeFor);
      this.markSizes();
    });
    const along = el('button', 'implant-along', menu);
    along.textContent = 'View along the implant';
    along.title = 'A slice through its whole length; the wheel turns it';
    along.addEventListener('click', () => this.sizeFor !== null && this.viewAlongImplant(this.sizeFor));
    const compare = el('button', 'implant-along implant-with-abutment', menu);
    compare.textContent = 'Compare abutment angles';
    compare.title = 'The angle between this path of draw and each other one in the jaw';
    compare.addEventListener('click', () => {
      this.closeSizeMenu();
      this.angles.show();
    });
    const down = el('button', 'implant-along implant-with-abutment', menu);
    down.textContent = 'Look down the path of draw';
    down.title = 'The 3D model seen straight down this implant’s path of draw';
    down.addEventListener('click', () => this.sizeFor !== null && void this.lookDownPath(this.sizeFor));
    const across = el('button', 'implant-along', menu);
    across.textContent = 'Show on the cross-sections';
    across.title = 'Brings the cross-sections to this implant';
    across.addEventListener('click', () => this.sizeFor !== null && this.showImplantOnSections(this.sizeFor));
    // A press anywhere else puts the menu away.
    document.addEventListener('pointerdown', (ev) => {
      if (!menu.hidden && !menu.contains(ev.target as Node)) this.closeSizeMenu();
    }, true);
  }

  /** Whether the long lengths are showing in the size menu. */
  private longOpen = false;

  private markSizes(): void {
    const im = this.sizeFor === null ? undefined : this.implants.get(this.sizeFor);
    if (im && document.activeElement !== this.nameInput) {
      this.nameInput.value = im.name ?? '';
      this.nameInput.placeholder = `No. ${im.id}`;
    }
    const ab = im?.abutment;
    // The long lengths show once asked for, and always for an implant that has one.
    const long = !!im && LONG_LENGTHS.includes(im.length);
    this.sizeMenu.querySelector<HTMLElement>('.implant-longer')!.hidden = !this.longOpen && !long;
    for (const b of this.sizeMenu.querySelectorAll<HTMLElement>('.implant-with-abutment')) b.hidden = !ab;
    for (const b of this.sizeMenu.querySelectorAll<HTMLElement>('.implant-chip')) {
      const k = b.dataset.k;
      if (k === 'longer') {
        b.hidden = long;
        b.textContent = this.longOpen ? 'Longer ▾' : 'Longer ▸';
        continue;
      }
      let on: boolean;
      if (k === undefined) on = !!im && (b.dataset.d !== undefined ? Number(b.dataset.d) === im.diameter : Number(b.dataset.l) === im.length);
      else if (b.parentElement!.classList.contains('implant-abutment')) on = k === 'none' ? !ab : !!ab && (k === 'best' ? ab.angle === null : ab.angle === Number(k));
      else {
        on = !!ab && (k === 'parallel' ? typeof ab.aim === 'number' : ab.aim === k);
        // "Parallel" is set with the button below; it shows here only while it applies.
        if (k === 'parallel') {
          b.hidden = !on;
          if (on) b.textContent = `Parallel to ${typeof ab!.aim === 'number' && this.implants.get(ab!.aim) ? Implants.nameOf(this.implants.get(ab!.aim)!) : 'No. ' + ab!.aim}`;
        }
      }
      b.setAttribute('aria-pressed', String(on));
    }
    this.sizeMenu.querySelector<HTMLElement>('.implant-aim')!.hidden = !ab;
    this.sizeMenu.querySelector<HTMLElement>('.implant-parallel')!.hidden = !ab || this.implants.items.length < 2;
    // With best fit, say which angle that is.
    const best = this.sizeMenu.querySelector<HTMLElement>('.implant-abutment [data-k="best"]')!;
    const now = im ? this.implants.abutment(im) : null;
    best.textContent = ab && ab.angle === null && now ? `Best fit: ${now.angle}°` : 'Best fit';
  }

  private openSizeMenu(im: Implant, x: number, top: number, bottom: number): void {
    // Opened by a press, which the listener above would at once take as a press elsewhere.
    requestAnimationFrame(() => {
      this.sizeFor = im.id;
      this.markSizes();
      const menu = this.sizeMenu;
      menu.hidden = false;
      menu.style.left = `${clamp(x, 4, Math.max(4, this.stage.clientWidth - menu.offsetWidth - 4))}px`;
      // Above the label where there is room, so the menu does not cover the implant beneath it.
      const above = top - menu.offsetHeight - 4;
      menu.style.top = `${above >= 4 ? above : clamp(bottom + 4, 4, Math.max(4, this.stage.clientHeight - menu.offsetHeight - 4))}px`;
    });
  }

  private closeSizeMenu(): void {
    this.sizeFor = null;
    if (this.sizeMenu) this.sizeMenu.hidden = true;
  }

  // ---- cut ------------------------------------------------------------------------------

  /**
   * One end of a cut picked by a click, on any view or the 3D model. The second pick makes the
   * cut through both and goes back to browsing.
   */
  private pickCutPoint(voxel: Vec3): void {
    const first = this.cutPick;
    if (!first) {
      this.cutPick = voxel;
      this.emitContext();
      this.invalidate();
      return;
    }
    this.cutPick = null;
    this.untie();
    if (cutLength({ kind: 'points', p: first, q: voxel, spin: 0 }, this.vol!.spacing) < 1) {
      this.emitContext();
      return;
    }
    this.setCut({ kind: 'points', p: first, q: voxel, spin: 0 }, false, true);
    this.setTool('crosshair');
    this.emitContext();
  }

  /**
   * Shows a cut, or removes it with null. `quick` builds a two-point cut at half detail;
   * `reframe` centres and sizes the cut view on a newly picked pair of points.
   */
  private setCut(def: CutDef | null, quick = false, reframe = false): void {
    this.cutPane.setDef(def, quick, reframe);
    const on = !!def && cutLength(def, this.vol!.spacing) >= (isPoints(def) ? 1 : 2);
    if (on !== this.cutOn || (on && (this.panoOn || this.threeOn))) {
      this.cutOn = on;
      if (on) this.panoOn = this.panoMax = this.sectionsMax = this.threeOn = this.threeMax = false;
      this.cutMax = false;
      this.maximised = null;
      this.applyLayout();
    }
    this.invalidate();
  }

  closeCut(): void {
    this.untie();
    this.setCut(null);
  }

  hasCut(): boolean {
    return this.cutOn;
  }

  /**
   * The point the magnifier should show and the plane it is on: a measurement point being placed
   * or dragged, a cut's end being dragged, or, with a measuring tool chosen, the pointer itself.
   */
  private loupeTarget(): { key: string; point: Point } | null {
    const measuring = this.marks.dragging();
    if (measuring) return measuring;
    const d = this.drag;
    const def = this.cutPane.def;
    if (d && (d.mode === 'cutP0' || d.mode === 'cutP1') && isPoints(def)) {
      const v = d.mode === 'cutP0' ? def.p : def.q;
      const pl = d.pane.plane!;
      const sp = this.vol!.spacing;
      return { key: this.view(d.pane).frame.key, point: [v[pl.u] * sp[pl.u], v[pl.v] * sp[pl.v]] };
    }
    const onCut = this.cutPane.loupePoint();
    const cutView = this.cutPane.view();
    if (onCut && cutView) return { key: cutView.frame.key, point: onCut };
    const onSection = this.sectionPane.loupePoint();
    if (onSection) return onSection;
    if (MEASURE_TOOLS[this.tool] && this.hover && !d) {
      const view = this.view(this.hover.pane);
      return { key: view.frame.key, point: view.toPlane(this.hover.x, this.hover.y) };
    }
    return null;
  }

  /** Brings the slice views to one end of a cut through points, so it is adjusted on its own slice. */
  private showCutEnd(which: 'cutP0' | 'cutP1'): void {
    const def = this.cutPane.def;
    if (isPoints(def)) this.moveCross((which === 'cutP0' ? def.p : def.q).map(Math.floor) as Vec3);
  }

  /** Which part of the cut line is within reach of a point on its source view. */
  private cutAt(p: Pane, x: number, y: number, reach: number): 'cutA' | 'cutB' | 'cutMove' | 'cutP0' | 'cutP1' | null {
    const def = this.cutPane.def;
    // While a new pair is half picked the old ends are hidden, so they cannot be grabbed. Along an
    // implant the ends are the implant's own, moved by dragging it.
    if (this.cutPick || this.alongImplant !== null) return null;
    if (this.cutOn && isPoints(def)) {
      // The two ends of a cut through points can be dragged on any slice view.
      const sp = this.vol!.spacing;
      const pl = p.plane!;
      const view = this.view(p);
      for (const [mode, v] of [['cutP0', def.p], ['cutP1', def.q]] as const) {
        const s = view.toScreen(v[pl.u] * sp[pl.u], v[pl.v] * sp[pl.v]);
        if (Math.hypot(x - s[0], y - s[1]) <= reach + 5) return mode;
      }
      return null;
    }
    if (!this.cutOn || !def || isPoints(def) || def.source !== p.kind) return null;
    const view = this.view(p);
    const a = view.toScreen(def.a[0], def.a[1]);
    const b = view.toScreen(def.b[0], def.b[1]);
    if (Math.hypot(x - a[0], y - a[1]) <= reach + 4) return 'cutA';
    if (Math.hypot(x - b[0], y - b[1]) <= reach + 4) return 'cutB';
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = dx * dx + dy * dy;
    const t = len === 0 ? 0 : clamp(((x - a[0]) * dx + (y - a[1]) * dy) / len, 0, 1);
    return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy) <= reach ? 'cutMove' : null;
  }

  /**
   * For a cut through two points: where its plane crosses this slice (dashed), and the points
   * themselves, solid when they lie on this slice and hollow when they lie on another.
   */
  private drawCutPoints(ctx: CanvasRenderingContext2D, p: Pane): void {
    const def = this.cutPane.def;
    const pts = this.cutPick ? [this.cutPick] : this.cutOn && isPoints(def) ? [def.p, def.q] : [];
    if (pts.length === 0) return;
    const pl = p.plane!;
    const sp = this.vol!.spacing;
    const view = this.view(p);
    const level = this.cross[pl.w] + 0.5;
    const screen = (v: Vec3) => view.toScreen(v[pl.u] * sp[pl.u], v[pl.v] * sp[pl.v]);

    const frame = pts.length === 2 ? this.cutPane.view()?.frame : null;
    if (frame) {
      // Points of the plane are o + a*eu + b*ev; on this slice their coordinate along w equals `level`.
      const [w, h] = this.cutPane.extent();
      const ends: Vec3[] = [];
      const at = (a: number, b: number): Vec3 => [frame.o[0] + a * frame.eu[0] + b * frame.ev[0], frame.o[1] + a * frame.eu[1] + b * frame.ev[1], frame.o[2] + a * frame.eu[2] + b * frame.ev[2]];
      if (Math.abs(frame.ev[pl.w]) >= Math.abs(frame.eu[pl.w]) && Math.abs(frame.ev[pl.w]) > 1e-6) {
        for (const a of [0, w]) ends.push(at(a, (level - frame.o[pl.w] - a * frame.eu[pl.w]) / frame.ev[pl.w]));
      } else if (Math.abs(frame.eu[pl.w]) > 1e-6) {
        for (const b of [0, h]) ends.push(at((level - frame.o[pl.w] - b * frame.ev[pl.w]) / frame.eu[pl.w], b));
      }
      if (ends.length === 2) {
        const a = screen(ends[0]);
        const b = screen(ends[1]);
        ctx.strokeStyle = CUT_COLOR;
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    for (const v of this.alongImplant !== null ? [] : pts) {
      const [x, y] = screen(v);
      const here = Math.abs(v[pl.w] - level) <= 0.5;
      ctx.beginPath();
      ctx.arc(x, y, here ? 5 : 6, 0, Math.PI * 2);
      ctx.lineWidth = here ? 1 : 1.5;
      if (here) {
        ctx.fillStyle = CUT_COLOR;
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      } else ctx.strokeStyle = CUT_COLOR;
      ctx.stroke();
    }
  }

  /** Draws the cut's line and its two handles on the view it was drawn on. */
  private drawCutLine(ctx: CanvasRenderingContext2D, p: Pane, def: LineCut): void {
    const view = this.view(p);
    const a = view.toScreen(def.a[0], def.a[1]);
    const b = view.toScreen(def.b[0], def.b[1]);
    // The cut runs on past both handles to the edge of the scan; show that faintly.
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const far = 4000 / (Math.hypot(dx, dy) || 1);
    for (const [color, width, dash, k] of [['rgba(0,0,0,0.55)', 3.5, [], 0], [CUT_COLOR, 1, [5, 5], far], [CUT_COLOR, 2, [], 0]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash([...dash]);
      ctx.beginPath();
      ctx.moveTo(a[0] - dx * k, a[1] - dy * k);
      ctx.lineTo(b[0] + dx * k, b[1] + dy * k);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const h of [a, b]) {
      ctx.beginPath();
      ctx.rect(h[0] - 5, h[1] - 5, 10, 10);
      ctx.fillStyle = CUT_COLOR;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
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
    if (on) {
      await this.prepare3D(onProgress);
      if (this.vol !== vol || !this.vol3d) return;
    }
    this.panoOn = this.panoMax = this.sectionsMax = false;
    if (on) this.cutOn = this.cutMax = false;
    this.threeOn = on;
    this.threeMax = false;
    this.maximised = null;
    this.applyLayout();
  }

  /** Builds the 3D view's copy of the scan if it is not there yet, without showing it. */
  prepare3D(onProgress?: (fraction: number | null) => void): Promise<void> {
    const vol = this.vol;
    if (onProgress) this.threeProgress = onProgress;
    if (!vol || this.vol3d) {
      onProgress?.(null);
      return Promise.resolve();
    }
    this.threeReady ??= buildVolume3D(vol, (f) => this.threeProgress?.(f))
      .then((built) => {
        if (this.vol !== vol) return;
        this.vol3d = built;
        this.pane3d.setVolume(built, vol.axes);
      })
      .finally(() => {
        this.threeProgress?.(null);
        this.threeProgress = null;
      });
    return this.threeReady;
  }

  /**
   * Prepares the 3D view and the panoramic in the background once a scan has loaded, so that
   * switching to either is immediate. Failures are kept for when the view is asked for.
   */
  async prepareViews(): Promise<void> {
    // The panoramic first: it is the quicker of the two, and neither needs the other. (A view the
    // user switches to meanwhile is hurried past whichever is being made: see setView.)
    await this.preparePano().catch(() => {});
    await this.prepare3D().catch(() => {});
    // With both in hand the jaws can be separated, in the background; the sinuses follow from that.
    this.pane3d.jaws.onPlane = () => {
      this.toOcclusal();
      // One after the other with a pause between, so that starting them never holds the page up for long.
      const scan = this.vol;
      window.setTimeout(() => scan === this.vol && this.findSinuses(), 150);
      window.setTimeout(() => scan === this.vol && this.findNerves(), 900);
    };
    this.pane3d.separate();
  }

  /**
   * Puts the views at the height of the occlusal plane, where the cross-sections stand on the jaw
   * curve: the panoramic's estimate of the bite, which they were at until now, can be a centimetre
   * off, or worse. Not if the user has moved the height themselves in the meantime.
   */
  private toOcclusal(): void {
    const vol = this.vol;
    const pano = this.pano;
    const plane = this.pane3d.jaws.plane;
    if (!vol || !pano || !plane) return;
    const w = this.panes[0].plane!.w;
    if (this.cross[w] !== (this.autoHeight ?? vol.dims[w] >> 1) || Math.abs(plane.normal[w]) < 0.2) return;
    const at = pano.fromVoxel(this.cross);
    const on = pano.toVoxel(at.col, at.row);
    // The plane is kept in millimetres of the scan, measured to the middle of a voxel.
    const mm = (a: number) => (on[a] + 0.5) * vol.spacing[a];
    const [u, v] = [0, 1, 2].filter((a) => a !== w);
    const level = plane.point[w] - (plane.normal[u] * (mm(u) - plane.point[u]) + plane.normal[v] * (mm(v) - plane.point[v])) / plane.normal[w];
    const next: Vec3 = [...this.cross];
    next[w] = Math.round(level / vol.spacing[w] - 0.5);
    this.moveCross(next);
    this.autoHeight = this.cross[w];
  }

  /** Which main view is showing. */
  viewMode(): ViewMode {
    return this.threeOn ? 'three' : this.panoOn ? 'pano' : 'slices';
  }

  /** Switches between the slice views, the panoramic and the 3D view. */
  async setView(mode: ViewMode, onProgress: (fraction: number | null) => void): Promise<void> {
    // The view the user has asked for is made ahead of anything else still being made.
    const job = mode === 'three' ? '3d' : mode === 'pano' ? 'pano' : null;
    if (job) {
      hurry(job, true);
      try {
        if (mode === 'three') await this.show3D(true, onProgress);
        else await this.showPanoramic(true, onProgress);
      } finally {
        hurry(job, false);
      }
    } else {
      this.panoOn = this.panoMax = this.sectionsMax = this.threeOn = this.threeMax = false;
      this.maximised = null;
      this.applyLayout();
    }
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
    if (on) {
      await this.preparePano(onProgress);
      if (!this.pano) return;
    }
    this.threeOn = this.threeMax = false;
    if (on) this.cutOn = this.cutMax = false;
    this.panoOn = on;
    this.panoMax = this.sectionsMax = false;
    this.maximised = null;
    this.applyLayout();
  }

  /** Builds the panoramic if it is not there yet, without showing it. Rejects if no jaws are found. */
  preparePano(onProgress?: (fraction: number | null) => void): Promise<void> {
    if (onProgress) this.panoProgress = onProgress;
    if (!this.vol || this.pano) {
      onProgress?.(null);
      return Promise.resolve();
    }
    this.panoReady ??= this.buildPano('standard');
    return this.panoReady;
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
      this.sectionPane.setPanorama(image);
      // A scan opens at its middle height, which in a tall one is far above the teeth: the
      // cross-sections would then show sinus, not jaw. Unless the user has already moved off
      // that height, the views go to the panoramic's own estimate of the bite; and from there to
      // the occlusal plane, once the jaws have been separated and it is known (see toOcclusal).
      const w = this.panes[0].plane!.w;
      if (this.cross[w] === vol.dims[w] >> 1) {
        const next: Vec3 = [...this.cross];
        next[w] = image.biteSlice;
        this.moveCross(next);
        this.autoHeight = this.cross[w];
      }
    } finally {
      this.panoProgress(null);
      this.panoProgress = () => {};
      this.invalidate();
    }
  }

  /** Draws the panoramic's slab on the axial view: its middle line and both edges. */
  private drawArch(ctx: CanvasRenderingContext2D, p: Pane): void {
    const view = this.view(p);
    const pl = p.plane!;
    const sp = this.vol!.spacing;
    const lines = this.pano!.outline(this.cross[pl.w]);
    const stroke = (pts: Float32Array, color: string, width: number, dash: number[]) => {
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 2) {
        // The outline comes in voxel coordinates; the view works in millimetres.
        const [x, y] = view.toScreen(pts[i] * sp[pl.u], pts[i + 1] * sp[pl.v]);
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

    // Where each cross-section stands, the middle one brighter.
    for (const t of this.sectionPane.traces(this.cross[pl.w])) {
      const a = view.toScreen(t.a[0], t.a[1]);
      const b = view.toScreen(t.b[0], t.b[1]);
      ctx.strokeStyle = SECTION_COLOR;
      ctx.globalAlpha = t.middle ? 1 : 0.6;
      ctx.lineWidth = t.middle ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // ---- layout ---------------------------------------------------------------------------

  private enlarge(p: Pane): void {
    this.panoMax = this.sectionsMax = this.threeMax = this.cutMax = false;
    if (this.maximised) this.maximised = null;
    else if (!this.panoOn && !this.threeOn && !this.cutOn && this.layout === 'focus' && p !== this.focus) this.focus = p;
    else this.maximised = p;
    this.applyLayout();
  }

  private applyLayout(): void {
    // Leaving the panoramic view puts the Nerve tool down: what was changed stays, unconfirmed.
    if (this.tool === 'nerve' && !this.panoOn) this.setTool('crosshair');
    const mode = this.maximised
      ? 'max'
      : this.threeOn
        ? (this.threeMax ? 'threemax' : 'three')
        : this.panoOn
          ? (this.panoMax ? 'panomax' : this.sectionsMax ? 'sectionsmax' : 'pano')
          : this.cutOn
            ? (this.cutMax ? 'cutmax' : 'cut')
            : this.layout;
    this.grid.className = `panes layout-${mode}`;
    this.grid.dataset.tool = this.tool;
    for (const p of this.panes) {
      p.el.classList.toggle('is-focus', p === (this.maximised ?? this.focus));
      const state = this.maximised === p ? 'restore' : !this.panoOn && !this.threeOn && !this.cutOn && this.layout === 'focus' && p !== this.focus ? 'swap' : 'max';
      p.enlargeBtn.innerHTML = state === 'restore' ? ICON_RESTORE : ICON_EXPAND;
      p.enlargeBtn.title =
        state === 'restore' ? 'Back to all views' : state === 'swap' ? 'Make this the large view' : 'Show only this view';
      p.enlargeBtn.setAttribute('aria-label', p.enlargeBtn.title);
    }
    this.events.onLayout(this.layout);
    const slices = !(this.panoOn && this.panoMax) && !(this.threeOn && this.threeMax) && !(this.cutOn && this.cutMax);
    this.events.onView(this.threeOn ? 'three' : this.panoOn ? 'pano' : 'slices', slices);
    this.emitContext();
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
    const c = this.cutPane.el.getBoundingClientRect();
    this.cutPane.rect = { x: c.left - base.left, y: c.top - base.top, w: c.width, h: c.height };
    const s = this.sectionPane.el.getBoundingClientRect();
    this.sectionPane.rect = { x: s.left - base.left, y: s.top - base.top, w: s.width, h: s.height };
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
    if (!this.sectionsLead) this.sectionPane.crossMoved();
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
        if (this.drag?.mode === 'measure') this.layer.pointerUp(this.view(this.drag.pane));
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
        // Existing things come first, whatever tool is selected: a measurement's handles, then the
        // cut line's. Only then does the tool start something new.
        const onCut = this.layer.hit(this.view(p), x, y, reach) ? null : this.cutAt(p, x, y, reach);
        const taken = onCut ? null : this.layer.pointerDown(this.view(p), x, y, measuring, reach);
        if (taken === 'done') {
          this.drag = null;
          ev.preventDefault();
          return;
        }
        if (taken === 'drag') mode = 'measure';
        else if (onCut) mode = onCut;
        else if (this.tool === 'cut') mode = 'cutNew';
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
      if (mode === 'cutP0' || mode === 'cutP1') this.showCutEnd(mode);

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
            this.layer.pointerMove(this.view(p), x, y);
            break;
          case 'cutNew':
            // Only the line is shown while it is drawn; the views rearrange on release, so nothing
            // moves under the pointer.
            this.cutDraft = { source: p.kind, a: this.view(p).toPlane(d.ax, d.ay), b: this.view(p).toPlane(x, y) };
            this.invalidate();
            break;
          case 'cutP0':
          case 'cutP1': {
            // The end moves within this slice's plane and keeps its depth. It moves by as much as
            // the pointer does, so a click that is slightly off the marker does not shift it.
            const def = this.cutPane.def;
            if (!isPoints(def)) break;
            const pl = p.plane!;
            const sp = this.vol!.spacing;
            const view = this.view(p);
            const now = view.toPlane(x, y);
            const was = view.toPlane(x - dx, y - dy);
            const moved: Vec3 = [...(d.mode === 'cutP0' ? def.p : def.q)];
            moved[pl.u] = clamp(moved[pl.u] + (now[0] - was[0]) / sp[pl.u], 0, this.vol!.dims[pl.u]);
            moved[pl.v] = clamp(moved[pl.v] + (now[1] - was[1]) / sp[pl.v], 0, this.vol!.dims[pl.v]);
            this.setCut({ ...def, p: d.mode === 'cutP0' ? moved : def.p, q: d.mode === 'cutP1' ? moved : def.q });
            break;
          }
          case 'cutA':
          case 'cutB':
          case 'cutMove': {
            const def = this.cutPane.def as LineCut;
            const view = this.view(p);
            const now = view.toPlane(x, y);
            const was = view.toPlane(x - dx, y - dy);
            const shift: Point = [now[0] - was[0], now[1] - was[1]];
            const move = (pt: Point, on: boolean): Point => (on ? [pt[0] + shift[0], pt[1] + shift[1]] : pt);
            this.setCut({ source: def.source, a: move(def.a, d.mode !== 'cutB'), b: move(def.b, d.mode !== 'cutA') });
            break;
          }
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
        const onMeasure = over ? null : this.layer.hover(this.view(p), x, y, 6);
        const onCut = over || onMeasure ? null : this.cutAt(p, x, y, 6);
        // No readout or magnifier while the pointer is over the view's own buttons or slider.
        if (over) this.hover = null;
        const line = over || onMeasure || onCut || MEASURE_TOOLS[this.tool] || this.tool === 'cut' || this.tool === 'implant' ? null : this.lineAt(p, x, y, 6);
        e.style.cursor = onMeasure ?? (onCut ? (onCut === 'cutMove' ? 'move' : 'grab') : line === 'u' ? 'ew-resize' : line === 'v' ? 'ns-resize' : line === 'both' ? 'move' : '');
        this.invalidate();
      }
    });

    const end = (ev: PointerEvent) => {
      this.pointers.delete(ev.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      this.clearPress();
      if (this.drag?.mode === 'probe') this.hover = null;
      // The other two slice views follow an end once it has been put down.
      if (this.drag?.mode === 'cutP0' || this.drag?.mode === 'cutP1') this.showCutEnd(this.drag.mode);
      if (this.drag?.mode === 'measure') this.layer.pointerUp(this.view(this.drag.pane));
      if (this.drag?.mode === 'cutNew') {
        // A click without a drag is not a cut: keep whatever was there before.
        const def = this.cutDraft;
        const d = this.drag;
        this.cutDraft = null;
        if (def && Math.hypot(def.b[0] - def.a[0], def.b[1] - def.a[1]) >= 2) {
          this.untie();
          this.setCut(def);
          // One cut at a time: go back to browsing so a stray drag does not replace it.
          this.setTool('crosshair');
        } else if (d.moved < 4) {
          // A click, not a drag: it picks one end of a cut through two points.
          const view = this.view(d.pane);
          const f = view.frame;
          const [a, b] = view.toPlane(d.ax, d.ay);
          this.pickCutPoint([f.o[0] + a * f.eu[0] + b * f.ev[0], f.o[1] + a * f.eu[1] + b * f.ev[1], f.o[2] + a * f.eu[2] + b * f.ev[2]]);
        }
      }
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
      if (!this.vol || this.onControl(ev) || this.justPlaced()) return;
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
        // The slice across the scan's first axis is slow to gather. While it is being scrolled,
        // show a quarter-size copy at once and bring in the full slice when the movement stops.
        const now = performance.now();
        const quick = pl.w === 0 && now - p.lastChange < 150 && vol.dims[1] * vol.dims[2] > 200_000;
        p.lastChange = now;
        if (p.refine !== null) clearTimeout(p.refine);
        p.refine = null;
        if (quick) {
          const slice = extractCoarseAlongI(vol, this.cross[0], 2, p.coarseScratch);
          p.coarseScratch = slice.data;
          p.coarse = 2;
          this.renderer.upload(slot, slice);
          p.refine = window.setTimeout(() => {
            p.refine = null;
            p.lastChange = 0;
            p.dirty = true;
            this.invalidate();
          }, 140);
        } else {
          const slice = extractSlice(vol, pl.w, this.cross[pl.w], p.scratch);
          if (pl.w !== 2) p.scratch = slice.data;
          p.coarse = 1;
          this.renderer.upload(slot, slice);
        }
        p.dirty = false;
      }

      const x0 = Math.round(p.rect.x * dpr);
      const y0 = Math.round(p.rect.y * dpr);
      const x1 = Math.round((p.rect.x + p.rect.w) * dpr);
      const y1 = Math.round((p.rect.y + p.rect.h) * dpr);

      const o = this.texelAt(p, 0, 0);
      const ax = this.texelAt(p, 1 / dpr, 0);
      const ay = this.texelAt(p, 0, 1 / dpr);
      const s = this.scale(p) * dpr;
      draws.push({
        slot, x: x0, y: y0, w: x1 - x0, h: y1 - y0,
        rowX: [ax[0] - o[0], ay[0] - o[0], o[0]],
        rowY: [ax[1] - o[1], ay[1] - o[1], o[1]],
        texPerPx: 1 / (s * Math.min(vol.spacing[pl.u], vol.spacing[pl.v]) * p.coarse),
      });
    });

    const cutDraw = this.cutPane.prepare(dpr);
    if (cutDraw) draws.push(cutDraw);
    draws.push(...this.sectionPane.prepare(dpr));
    if (this.labelOnSections) {
      const key = this.sectionPane.middleKey();
      if (key) {
        this.implants.focus = key;
        this.labelOnSections = false;
      }
    }

    // Magnifier: while a measurement point is dragged, the area around it is drawn again enlarged
    // from the scan itself, so the extra detail is real.
    this.loupe = null;
    const held = this.loupeTarget();
    const on = held ? this.surface(held.key) : null;
    if (held && on) {
      const { rect } = on;
      // A cross-section is narrow, so its magnifier may sit over its neighbours.
      const room = on.bounds ?? rect;
      const [px, py] = on.view.toScreen(held.point[0], held.point[1]);
      // Above and to the right of the point, or wherever it fits inside the view.
      let lx = rect.x + px + 30;
      let ly = rect.y + py - 30 - LOUPE;
      if (lx + LOUPE > room.x + room.w - 4) lx = rect.x + px - 30 - LOUPE;
      if (ly < room.y + 4) ly = rect.y + py + 30;
      lx = clamp(lx, room.x + 4, Math.max(room.x + 4, room.x + room.w - LOUPE - 4));
      ly = clamp(ly, room.y + 4, Math.max(room.y + 4, room.y + room.h - LOUPE - 4));
      const texel = (dx: number, dy: number): [number, number] =>
        on.texelAt(px + (dx / dpr - LOUPE / 2) / LOUPE_ZOOM, py + (dy / dpr - LOUPE / 2) / LOUPE_ZOOM);
      const o = texel(0, 0);
      const ax = texel(1, 0);
      const ay = texel(0, 1);
      const size = Math.round(LOUPE * dpr);
      draws.push({
        slot: on.slot,
        x: Math.round(lx * dpr), y: Math.round(ly * dpr), w: size, h: size,
        rowX: [ax[0] - o[0], ay[0] - o[0], o[0]],
        rowY: [ax[1] - o[1], ay[1] - o[1], o[1]],
        texPerPx: Math.hypot(ax[0] - o[0], ax[1] - o[1]),
      });
      this.loupe = { x: lx, y: ly, clear: !!on.bounds };
    }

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
    this.cutPane.overlay(ctx, dpr);
    this.sectionPane.overlay(ctx, dpr);
    if (this.loupe) {
      // Frame the magnifier and mark the exact point at its centre.
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, this.loupe.x * dpr, this.loupe.y * dpr);
      // Over the cross-sections it covers neighbouring pictures; their labels must not show through.
      if (this.loupe.clear) ctx.clearRect(0, 0, LOUPE, LOUPE);
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(0, 0, LOUPE, LOUPE);
      const m = LOUPE / 2;
      ctx.strokeStyle = '#5ce1e6';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const [x0, y0, x1, y1] of [[m - 14, m, m - 3, m], [m + 3, m, m + 14, m], [m, m - 14, m, m - 3], [m, m + 3, m, m + 14]]) {
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
      }
      ctx.stroke();
      ctx.restore();
    }
    this.panoPane.overlay(ctx, dpr);
    this.pane3d.overlay(ctx, dpr);
    if (this.implants.settle()) this.invalidate();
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
    const cutLine = this.cutDraft ?? (this.cutOn ? this.cutPane.def : null);
    if (cutLine && !isPoints(cutLine) && cutLine.source === p.kind) this.drawCutLine(ctx, p, cutLine);
    this.drawCutPoints(ctx, p);
    this.layer.draw(ctx, this.view(p));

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
