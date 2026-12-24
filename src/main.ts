import './style.css';
import { loadSeries, scanStudy, type Series, type Study } from './dicom/loadStudy';
import { Cancelled, WorkerPool } from './dicom/pool';
import { sourcesFromDrop, sourcesFromFiles, type FileSource } from './dicom/sources';
import type { SliceHeader } from './dicom/parse';
import { allowRead, canPickHandles, filesFromHandle, forgetScan, lastScan, pickFolderHandle, rememberScan, type ScanHandle } from './recent';
import { contentBounds, type Volume } from './volume';
import { autoWindow, buildPresets, type Preset } from './viewer/presets';
import type { MeasureSummary } from './viewer/measure';
import { Viewer, type Context, type Layout, type Tool, type ViewMode } from './viewer/viewer';
import type { NerveStatus } from './viewer/nerve';

declare const __BUILT__: string;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const stage = $('stage');
const empty = $('empty');
const controls = $('controls');
const rail = $('rail');
const info = $('info');
const infoPatient = $('info-patient');
const infoStudy = $('info-study');
const details = $('details');
const seriesSelect = $<HTMLSelectElement>('series');
const presetChips = $('presets');
const wl = $('wl');
const emptyOpen = $('empty-open');
const emptyLoad = $('empty-load');
const ringFill = $('ring-fill');
const ringPercent = $('ring-percent');
const ringText = $('ring-text');
const notices = $('notices');
const dropzone = $('dropzone');
const pickFolder = $<HTMLInputElement>('pick-folder');
const pickFiles = $<HTMLInputElement>('pick-files');
const helpDialog = $<HTMLDialogElement>('help-dialog');
const leaveDialog = $<HTMLDialogElement>('leave-dialog');
/** Whether a dialog is up, and the keys are its own. */
const dialogOpen = () => helpDialog.open || leaveDialog.open;
const toolButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#tools [data-tool]'));
const layoutButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#layouts [data-layout]'));
const viewButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#views [data-view]'));
const moreButton = $('more-tools');
const moreGroup = $('tools-more');
const tip = $('tip');
const hint = $('hint');
const brightButton = $('bright');
let currentTool: Tool = 'crosshair';
let context: Context = { over: null, selected: false, pendingAngle: false, hasCut: false, picking: false, cutThroughPoints: false, implant: false, alongImplant: false, placing: false, fixingJaws: false };

const params = new URLSearchParams(location.search);
const forceHalf = params.has('half') ? params.get('half') !== '0' : undefined;

let pool: WorkerPool | null = null;
let study: Study | null = null;
let volume: Volume | null = null;
let header: SliceHeader | null = null;
let presets: Preset[] = [];
let current: [number, number] | null = null;
let loadToken = 0;
/** True from opening a scan until its last slice is in. */
let loading = false;
const timings = { scanMs: 0, loadMs: 0 };

// ---- remembered settings ----------------------------------------------------------------
// Storage can be unavailable (private browsing, embedded frames); settings are only a convenience.

function recall(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* not saved; nothing depends on it */
  }
}

type SwitchId = 'lines' | 'smooth' | 'invert' | 'link' | 'privacy' | 'tips' | 'recent' | 'sinus';
const SWITCH_KEYS: Record<SwitchId, string> = {
  lines: 'ctv.lines',
  sinus: 'ctv.sinusOutline',
  smooth: 'ctv.smooth',
  invert: 'ctv.invert',
  link: 'ctv.linkZoom',
  privacy: 'ctv.hidePatient',
  tips: 'ctv.tips',
  recent: 'ctv.rememberScan',
};
const switches: Record<SwitchId, boolean> = { sinus: false, lines: true, smooth: true, invert: false, link: true, privacy: false, tips: true, recent: false };
for (const id of Object.keys(switches) as SwitchId[]) {
  const saved = recall(SWITCH_KEYS[id]);
  // Invert is a momentary look, not a preference, so it always starts off.
  if (saved !== null && id !== 'invert') switches[id] = saved === '1';
}

// ---- help on hover ----------------------------------------------------------------------
//
// Instructions do not sit on the screen: a small ? beside a thing says how it is used when it is
// pointed at, focused or pressed.

const helpCard = $('help-card');
const helps = new WeakMap<Element, { title: string; lines: string[] }>();
let helpFor: Element | null = null;

function showHelp(chip: Element): void {
  const help = helps.get(chip);
  if (!help) return;
  helpFor = chip;
  const title = document.createElement('b');
  title.textContent = help.title;
  helpCard.replaceChildren(
    title,
    ...help.lines.map((line) => {
      const row = document.createElement('div');
      row.textContent = line;
      return row;
    }),
  );
  helpCard.hidden = false;
  // Under the ?, or over it where there is no room under; kept on the screen.
  const at = chip.getBoundingClientRect();
  const w = helpCard.offsetWidth;
  const h = helpCard.offsetHeight;
  const top = at.bottom + 8 + h > window.innerHeight - 8 ? at.top - h - 8 : at.bottom + 8;
  helpCard.style.left = `${Math.round(Math.max(8, Math.min(window.innerWidth - w - 8, at.left + at.width / 2 - w / 2)))}px`;
  helpCard.style.top = `${Math.round(Math.max(8, top))}px`;
}

function hideHelp(): void {
  helpFor = null;
  helpCard.hidden = true;
}

/** Gives a ? what it says. */
function setHelp(chip: HTMLElement, title: string, lines: string[]): void {
  helps.set(chip, { title, lines });
  if (helpFor === chip) showHelp(chip);
}

/** A ? to put beside something. */
function helpChip(title: string, lines: string[]): HTMLButtonElement {
  const chip = document.createElement('button');
  chip.className = 'help-q';
  chip.type = 'button';
  chip.textContent = '?';
  chip.setAttribute('aria-label', title);
  setHelp(chip, title, lines);
  return chip;
}

const helpUnder = (target: EventTarget | null) => (target instanceof Element ? target.closest('.help-q') : null);
document.addEventListener('pointerover', (e) => {
  const chip = helpUnder(e.target);
  if (chip) showHelp(chip);
  else if (helpFor && document.activeElement !== helpFor) hideHelp();
});
document.addEventListener('focusin', (e) => {
  const chip = helpUnder(e.target);
  if (chip) showHelp(chip);
});
document.addEventListener('focusout', (e) => {
  if (helpUnder(e.target)) hideHelp();
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && helpFor) hideHelp();
});

// ---- viewer -----------------------------------------------------------------------------

let viewer: Viewer | null = null;
/** Whether a missing nerve canal is being drawn, and how the canals stand, as the viewer last said. */
let nerveDrawing = false;
let nerve: NerveStatus | null = null;
const nerveButton = document.querySelector<HTMLButtonElement>('.rail-btn[data-tool="nerve"]')!;
const nerveMenu = $('nerve-menu');

try {
  viewer = new Viewer(stage, {
    onWindow(center, width) {
      wl.textContent = `L ${center}  W ${width}`;
      current = [center, width];
      markPresets();
    },
    onPrint: openPrintMenu,
    onNerve(status) {
      nerve = status;
      const text = $('nerve-text');
      const one = status.sides.filter((x) => x.editing);
      const which = one.length === 1 && status.sides.length > 1 ? `${one[0].name[0].toUpperCase()}${one[0].name.slice(1)} canal: ` : '';
      const side = status.side ? ` ${status.side} side` : '';
      const canals = which ? 'the canal' : status.canals > 1 ? 'the canals' : 'the canal';
      text.textContent = status.busy
        ? 'Looking for the nerve canals…'
        : status.drawing
          ? `${which}Click along the canal, front to back`
          : one.some((x) => x.has)
            ? `${which}${!which && status.missing ? 'One canal found. ' : ''}${which ? 'Adjust it' : `Adjust ${canals}`}, then confirm`
            : 'No canal was found here.';
      const help = $('nerve-help');
      help.hidden = status.busy || (!status.drawing && !one.some((x) => x.has));
      if (status.drawing) setHelp(help, 'Drawing a nerve canal', ['Click along the canal on the panoramic, from the mental foramen back to the lingula', 'Then set its depth in the cross-sections', 'Stop drawing when the points are down']);
      else setHelp(help, 'Adjusting a nerve canal', ['Drag a point to move it', 'Drag the canal itself to add a point (the cursor shows +)', 'Diamonds are its two ends', 'Delete or right-click removes a point', 'Ctrl+Z undoes', 'Set the depth in the cross-sections']);
      const draw = $('nerve-draw') as HTMLButtonElement;
      draw.hidden = status.busy;
      draw.textContent = status.drawing ? 'Stop drawing' : one.length && !one.some((x) => x.has) ? 'Draw canal' : `Redraw${side}`;
      draw.title = status.drawing ? 'Stop putting points down' : 'Clear this canal and click it in yourself';
      draw.setAttribute('aria-pressed', String(status.drawing));
      const clear = $('nerve-clear') as HTMLButtonElement;
      clear.hidden = !status.changed;
      clear.textContent = `Back to proposal${status.side ? `: ${status.side}` : ''}`;
      ($('nerve-confirm') as HTMLButtonElement).hidden = status.busy || !one.some((x) => x.has);
      nerveDrawing = status.drawing;
      // Once opened, the Nerve button is a menu: canals on or off, and each one to be changed on its own.
      nerveButton.classList.toggle('has-menu', status.opened);
      $('nerve-show').setAttribute('aria-checked', String(status.shown));
      for (const name of ['right', 'left']) {
        const item = $(`nerve-edit-${name}`) as HTMLButtonElement;
        const at = status.sides.find((x) => x.name === name);
        item.hidden = !at;
        if (at) item.querySelector('span')!.textContent = `${at.has ? 'Edit' : 'Draw'} ${name} canal${at.editing ? '  (now)' : at.has && !at.confirmed ? '  (not confirmed)' : ''}`;
      }
      if (!status.opened) nerveMenu.hidden = true;
    },
    onSinus(found) {
      // The Sinus button says what was found, so a scan with no sinus in it is not a silent blank.
      const button = document.querySelector<HTMLElement>('.rail-btn[data-switch="sinus"]');
      if (!button) return;
      const none = !!found && !found[0] && !found[1];
      button.querySelector('span')!.textContent = none ? 'No sinus' : 'Sinus';
      button.classList.toggle('nothing', none);
      const said = !found ? '' : found[0] && found[1] ? ' Both sinuses found.' : none ? ' No sinus was found in this scan.' : ' One sinus found.';
      button.title = `Sinus: shows or hides the outline of the maxillary sinuses, and how far implants are from them.${said}`;
    },
    onAngleLimit(degrees) {
      remember('ctv.angleLimit', String(degrees));
    },
    onTool(tool) {
      currentTool = tool;
      for (const b of toolButtons) b.setAttribute('aria-checked', String(b.dataset.tool === tool));
      // A tool from the More menu: the button that opens it lights up and takes the tool's name.
      const inside = moreGroup.querySelector(`[data-tool="${tool}"] span`);
      moreButton.classList.toggle('holds-tool', !!inside);
      $('more-label').textContent = inside?.textContent ?? 'More';
      moreGroup.hidden = true;
      moreButton.setAttribute('aria-expanded', 'false');
      $('nerve-bar').hidden = tool !== 'nerve';
      showTip();
    },
    onLayout(layout) {
      for (const b of layoutButtons) b.setAttribute('aria-checked', String(b.dataset.layout === layout));
    },
    onMeasurements: listMeasurements,
    onView(mode, slicesVisible) {
      for (const b of viewButtons) b.setAttribute('aria-checked', String(b.dataset.view === mode));
      // Brightness presets act on the slice views; dim them when none is on screen.
      brightButton.classList.toggle('is-dim', !slicesVisible);
      brightButton.title = slicesVisible ? 'Brightness of the slice views' : 'Applies to the slice views. The panoramic and 3D views have their own.';
    },
    onContext(c) {
      context = c;
      showTip();
    },
  });
  viewer.setTool('crosshair');
  viewer.setLayout(recall('ctv.layout') === 'row' ? 'row' : 'focus');
  const angleLimit = Number(recall('ctv.angleLimit'));
  if (recall('ctv.angleLimit') !== null && angleLimit >= 0 && angleLimit <= 90) viewer.setAngleLimit(angleLimit);
  viewer.setCrosshairVisible(switches.lines);
  viewer.setSmooth(switches.smooth);
  viewer.setLinkZoom(switches.link);
  viewer.setSinusShown(switches.sinus);
} catch (e) {
  notify(e instanceof Error ? e.message : String(e), 'error');
}

// The workers that read scans are started now, while the home screen sits idle, so that the first
// scan does not have to wait for them.
window.setTimeout(() => {
  pool ??= new WorkerPool();
}, 150);

// ---- the tip line -----------------------------------------------------------------------

const TOOL_TIPS: Record<Tool, string> = {
  nerve: 'Drag a point; drag the canal to add one  ·  diamonds are its two ends  ·  Delete or right-click removes a point  ·  Ctrl+Z undoes  ·  click elsewhere to move the views',
  crosshair: 'Click to move all views  ·  wheel scrolls slices  ·  right-drag changes brightness  ·  double-click enlarges a view',
  ruler: 'Click one point, then the other  ·  or drag between them  ·  the magnifier shows the exact spot',
  angle: 'Click the end of the first arm, then the corner, then the end of the second arm',
  roi: 'Click one corner of the area, then the opposite corner  ·  or drag across it',
  cut: 'Click the two ends of what you want to see, on any view or the 3D model  ·  or drag a line across a slice',
  implant: 'Click where the top of the implant goes, on any view or the 3D model  ·  then click where its tip goes  ·  double-click for a standard upright one',
  scroll: 'Drag up or down to move through slices',
  window: 'Drag up or down for brightness, left or right for contrast',
  pan: 'Drag to move the image',
  zoom: 'Drag up or down to zoom',
};

const TOOL_NAMES: Record<Tool, string> = {
  nerve: 'Nerve canals', crosshair: 'Browse', ruler: 'Distance', angle: 'Angle', roi: 'Region', cut: 'Cut', implant: 'Implant',
  scroll: 'Scroll', window: 'Contrast', pan: 'Pan', zoom: 'Zoom',
};
/** What the ? last said, kept while the pointer is over no view (it leaves the view on its way to the ?). */
let lastTip: { tool: Tool; title: string; text: string } | null = null;

/**
 * What the pointer will do right now, most specific case first. It is said by the ? in the
 * corner when that is pointed at; only a step that is under way, or a tool that does nothing
 * where the pointer is, is said on the screen itself.
 */
function showTip(): void {
  const on = switches.tips && !!volume;
  tip.hidden = !on;
  if (!on) {
    hint.hidden = true;
    return;
  }
  const measuring = currentTool === 'ruler' || currentTool === 'angle' || currentTool === 'roi';
  let text = TOOL_TIPS[currentTool];
  if (context.placing) text = 'Now click where the tip goes, on any view or the 3D model  ·  double-click for a standard upright implant  ·  Esc cancels';
  else if (context.pendingAngle) text = 'Click to place the next point  ·  Esc cancels';
  else if (context.over === 'pano') {
    text = measuring || currentTool === 'cut'
      ? 'This tool does not work on the panoramic  ·  click a spot, then use it on the cross-sections below'
      : currentTool === 'implant'
        ? TOOL_TIPS.implant
        : context.implant
          ? 'Drag the implant to slide it along the jaw  ·  drag the round handle at its tip to tilt it  ·  click elsewhere to move the cross-sections'
          : 'Click a spot to bring the cross-sections there  ·  wheel steps them along the jaw  ·  Ctrl-wheel zooms  ·  right-drag changes its brightness';
  } else if (context.picking) text = 'Now click the other end, on any view or the 3D model  ·  Esc cancels';
  else if (context.over === 'three' && context.fixingJaws && currentTool === 'crosshair') {
    text = 'Right-drag to paint what does not belong: what is red is what goes  ·  start on red to rub paint out  ·  Apply or Enter  ·  left-drag turns the model  ·  Ctrl+Z undoes  ·  Esc clears the paint';
  } else if (context.over === 'three' && context.implant && currentTool === 'crosshair') {
    text = 'Drag the implant to slide it across the picture  ·  drag the round handle at its tip to tilt it  ·  turn the model to move it the other way  ·  check it on the cross-sections';
  } else if (context.over === 'three') {
    text = measuring
      ? 'This tool does not work on the 3D view  ·  click a point to bring the slice views there'
      : currentTool === 'cut'
        ? 'Click one end on the model, then the other  ·  drag still turns it'
        : currentTool === 'implant'
        ? 'Click where the top goes on the model, then where the tip goes  ·  drag still turns it'
        : 'Drag to turn  ·  wheel zooms  ·  click a point to bring the slice views there  ·  right-drag shows more or less';
  } else if (context.implant && currentTool === 'crosshair') {
    text = context.alongImplant && context.over === 'cut'
      ? 'Wheel turns the view about the implant  ·  drag the implant to move it, its tip to tilt it  ·  Delete removes it'
      : 'Drag the implant to move it  ·  drag the round handle at its tip to tilt it  ·  click the label on it for its size, abutment and name  ·  Delete removes it';
  } else if (context.selected) text = 'Drag a point to adjust  ·  arrow keys nudge it 0.1 mm  ·  Delete removes  ·  Esc lets go';
  else if (context.over === 'sections' && currentTool === 'crosshair') {
    text = 'Wheel steps along the jaw  ·  Ctrl-wheel zooms  ·  click to bring the other views here  ·  Distance measures true size';
  } else if (context.over === 'cut' && currentTool === 'crosshair') {
    text = context.alongImplant
      ? 'Wheel turns the view about the implant  ·  Ctrl-wheel zooms  ·  click the implant to adjust it'
      : context.cutThroughPoints
      ? 'Wheel turns the cut about the line  ·  Ctrl-wheel zooms  ·  drag the orange squares to set the ends'
      : 'Wheel slides the cut sideways  ·  Ctrl-wheel zooms  ·  click to bring the slice views here';
  }
  else if (context.hasCut && !context.alongImplant && currentTool === 'crosshair') text = context.cutThroughPoints
    ? 'Click an orange circle to bring the slices to that end, or drag it to move the end  ·  the magnifier shows the exact spot'
    : 'Drag the orange squares to adjust the cut';
  const step = context.placing || context.pendingAngle || context.picking || text.startsWith('This tool does not work');
  hint.hidden = !step;
  if (step) hint.textContent = text.split('  ·  ').slice(0, 2).join('  ·  ');
  const title = context.placing
    ? 'Placing an implant'
    : context.over === 'three'
      ? '3D view'
      : context.over === 'pano'
        ? 'Panoramic'
        : context.over === 'sections'
          ? 'Cross-sections'
          : context.over === 'cut'
            ? context.alongImplant ? 'Along the implant' : 'Cut view'
            : context.implant && currentTool === 'crosshair'
              ? 'Implant'
              : TOOL_NAMES[currentTool];
  if (context.over !== null || step || !lastTip || lastTip.tool !== currentTool) lastTip = { tool: currentTool, title, text };
  setHelp(tip, lastTip.title, lastTip.text.split('  ·  ').map((line) => line[0].toUpperCase() + line.slice(1)));
}

// ---- notices and progress ---------------------------------------------------------------

function notify(text: string, kind: 'error' | 'warning' = 'warning'): void {
  const box = document.createElement('div');
  box.className = `notice ${kind}`;
  const span = document.createElement('span');
  span.className = 'notice-text';
  span.textContent = text;
  const close = document.createElement('button');
  close.textContent = '✕';
  close.setAttribute('aria-label', 'Dismiss');
  close.onclick = () => box.remove();
  box.append(span, close);
  notices.appendChild(box);
}

/** The length of the loading ring's line: the circumference of a circle of radius 52. */
const RING = 2 * Math.PI * 52;
let progressShown = false;

/**
 * While a scan is being read, the home screen shows a ring that closes as the work is done, with
 * the percentage in its middle. With null, the ring goes: the scan is shown if there is one, the
 * home screen's own buttons if not.
 */
function setProgress(text: string | null, fraction = 0): void {
  progressShown = text !== null;
  emptyLoad.hidden = !progressShown;
  emptyOpen.hidden = progressShown;
  empty.hidden = !progressShown && volume !== null;
  if (text === null) return;
  const done = Math.min(1, Math.max(0, fraction));
  // Until there is something to count, the ring turns, so that it is plain at once that the scan was taken.
  emptyLoad.classList.toggle('waiting', done === 0);
  ringText.textContent = text;
  ringPercent.textContent = `${Math.round(done * 100)}%`;
  ringFill.style.strokeDasharray = String(RING);
  ringFill.style.strokeDashoffset = String(RING * (1 - done));
}

/** The view switch is unavailable until the whole scan is in. */
function setLoading(on: boolean): void {
  loading = on;
  for (const b of viewButtons) {
    const other = b.dataset.view !== 'slices';
    (b as HTMLButtonElement).disabled = on && other;
  }
}

function fail(e: unknown, token: number): void {
  if (e instanceof Cancelled || token !== loadToken) return;
  setLoading(false);
  pool?.cancelQueued();
  viewer?.setCovered(false);
  setProgress(null);
  notify(e instanceof Error ? e.message : String(e), 'error');
}

// ---- opening a scan ---------------------------------------------------------------------

/**
 * Opens what the user picked or dropped. The loading ring is put up and given the chance to be
 * drawn before any file is looked at, so the response to the pick is immediate: `pending` is
 * either the sources already being gathered (a drop, which has to start at once) or a function
 * that starts gathering them.
 */
async function open(pending: Promise<FileSource[]> | (() => Promise<FileSource[]>)): Promise<void> {
  if (!viewer) return;
  // Another scan takes this one's place, and what was marked on it goes: said first.
  if (volume && !loading && !(await askLeave('Open the new scan'))) return;
  const token = ++loadToken;
  // The ring first, before anything that takes time.
  notices.replaceChildren();
  setProgress('Reading files…');
  setLoading(true);
  pool ??= new WorkerPool();
  pool.cancelQueued();
  try {
    const t0 = performance.now();
    if (typeof pending === 'function') {
      await new Promise<void>((resolve) => requestAnimationFrame(() => window.setTimeout(resolve, 0)));
      if (token !== loadToken) return;
    }
    const sources = await (typeof pending === 'function' ? pending() : pending);
    if (token !== loadToken) return;
    if (sources.length === 0) throw new Error('No DICOM files were found in what you opened.');

    const found = await scanStudy(sources, pool, (done, total) => {
      if (token === loadToken) setProgress(`Reading headers  ${done} / ${total}`, (done / total) * 0.15);
    });
    if (token !== loadToken) return;
    timings.scanMs = Math.round(performance.now() - t0);
    if (found.series.length === 0) throw new Error('None of the files are CT images this viewer can read.');

    study = found;
    seriesSelect.replaceChildren(
      ...found.series.map((s, i) => {
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = s.label;
        return opt;
      }),
    );
    seriesSelect.hidden = found.series.filter((s) => s.slices.length > 1).length < 2;
    await show(found.series[0], token);
  } catch (e) {
    fail(e, token);
  }
}

async function show(series: Series, token: number): Promise<void> {
  if (!viewer || !pool) return;
  const total = series.slices.length;
  const loaded = loadSeries(series, pool, {
    half: forceHalf,
    onProgress: (done) => {
      if (token === loadToken) setProgress(`Loading slices  ${done} / ${total}`, 0.15 + (done / total) * 0.85);
    },
    onSlice: (k) => {
      if (token === loadToken) viewer!.sliceLoaded(k);
    },
  });

  volume = loaded.volume;
  header = series.header;
  const h = series.header;
  const fileWindow: [number, number] | null =
    h.windowCenter !== null && h.windowWidth !== null && !Number.isNaN(h.windowCenter) && !Number.isNaN(h.windowWidth) && h.windowWidth > 1
      ? [Math.round(h.windowCenter), Math.round(h.windowWidth)]
      : null;
  presets = buildPresets(fileWindow);
  fillPresets();

  viewer.setCovered(true);
  viewer.setVolume(loaded.volume, [presets[0].center, presets[0].width]);
  showTip();
  updateInfo();
  for (const w of loaded.warnings) notify(w);

  const t0 = performance.now();
  await loaded.done;
  if (token !== loadToken) return;
  timings.loadMs = Math.round(performance.now() - t0);
  // Every slice is in: the loading ring gives way to the scan.
  viewer.setCovered(false);
  setProgress(null);
  controls.hidden = rail.hidden = $('views').hidden = false;
  document.querySelector<HTMLElement>('[data-act="close"]')!.hidden = false;
  setLoading(false);
  // Get the panoramic and 3D view ready now, quietly, so switching to them is immediate.
  void viewer.prepareViews();

  // Now that every slice is in: frame the anatomy and offer a window fitted to this scan.
  viewer.setContentBounds(contentBounds(loaded.volume));
  const [center, width] = autoWindow(loaded.volume);
  presets.push({ id: 'auto', label: 'Auto', center, width });
  fillPresets();
}

function fillPresets(): void {
  presetChips.replaceChildren(
    ...presets.map((p, i) => {
      const item = document.createElement('button');
      item.dataset.preset = p.id;
      item.setAttribute('role', 'menuitemradio');
      const label = document.createElement('span');
      label.textContent = p.label;
      const key = document.createElement('kbd');
      key.textContent = String(i + 1);
      item.append(label, key);
      item.title = `Level ${p.center}, width ${p.width}`;
      item.addEventListener('click', () => {
        applyPreset(i);
        closeMenus();
      });
      return item;
    }),
  );
  markPresets();
}

/** Marks the preset whose values match the current brightness window, if any, and names it on the button. */
function markPresets(): void {
  let now = 'Custom';
  for (const item of Array.from(presetChips.children) as HTMLElement[]) {
    const p = presets.find((x) => x.id === item.dataset.preset);
    const on = !!p && !!current && p.center === current[0] && p.width === current[1];
    item.setAttribute('aria-checked', String(on));
    if (on && now === 'Custom') now = p!.label;
  }
  $('bright-now').textContent = now;
}

function applyPreset(index: number): void {
  const p = presets[index];
  if (p && viewer) viewer.setWindow(p.center, p.width);
}

// ---- header text ------------------------------------------------------------------------

function formatDate(d: string): string {
  if (!/^\d{8}$/.test(d)) return '';
  const date = new Date(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)));
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatName(pn: string): string {
  const [family, given] = pn.split('^');
  return [family, given].filter(Boolean).join(', ');
}

function updateInfo(): void {
  if (!header || !volume) return;
  info.hidden = false;
  const birth = formatDate(header.patientBirthDate);
  const name = formatName(header.patientName) || 'Unnamed patient';
  infoPatient.textContent = switches.privacy ? 'Patient hidden' : birth ? `${name} · born ${birth}` : name;
  infoStudy.textContent = formatDate(header.studyDate);

  const [nx, ny, nz] = volume.dims;
  const voxel = volume.spacing.map((s) => +s.toFixed(3));
  const size = voxel[0] === voxel[1] && voxel[1] === voxel[2] ? `${voxel[0]} mm` : `${voxel.join(' × ')} mm`;
  const extent = volume.dims.map((n, a) => Math.round(n * volume!.spacing[a]));
  details.textContent = [
    [header.manufacturer, header.model].filter(Boolean).join(' '),
    header.protocol,
    `${nx} × ${ny} × ${nz} voxels of ${size}`,
    `${extent.join(' × ')} mm field of view`,
    header.kvp ? `${header.kvp} kV` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

// ---- measurements list ------------------------------------------------------------------

const PLANE_COLORS = { axial: '#ff6b6b', coronal: '#51cf66', sagittal: '#fcc419', cut: '#ffa94d', section: '#74c0fc', implant: '#ff8cc6' } as const;
const KIND_NAMES = { ruler: 'Distance', angle: 'Angle', roi: 'Region', implant: 'Implant' } as const;
let measurements: MeasureSummary[] = [];

let listed = '';

function listMeasurements(list: MeasureSummary[]): void {
  // This fires on every pointer move while a measurement is dragged; only rebuild on real change.
  const key = JSON.stringify(list);
  if (key === listed) return;
  listed = key;
  measurements = list;
  const wrap = $('marks-wrap');
  wrap.hidden = list.length === 0;
  if (list.length === 0) {
    dockMarks();
    $('marks-menu').hidden = true;
  }
  $('marks-count').textContent = String(list.length);
  // Lengths cannot be truer than the scan's own grain, so say what that is.
  $('marks-voxel').textContent = volume ? `voxel ${+Math.max(...volume.spacing).toFixed(2)} mm` : '';
  $('marks-list').replaceChildren(...list.map((m) => (m.implant ? implantRow(m) : measureRow(m))));
  // While an implant's bone height is being changed, a bar over the views says how, with Reset and Done:
  // the list itself may be closed.
  const editing = list.find((m) => m.implant?.bone?.editing);
  $('bone-bar').hidden = !editing;
  if (editing) {
    boneEditing = editing.implant!.id;
    $('bone-text').textContent = `${editing.label}  ·  ${editing.implant!.bone!.text}`;
    $('bone-reset').hidden = !editing.implant!.bone!.edited;
  }
}

function measureRow(m: MeasureSummary): HTMLElement {
  const row = document.createElement('div');
  row.className = `mark${m.selected ? ' is-selected' : ''}`;
  row.style.setProperty('--plane', PLANE_COLORS[m.color]);
  const go = document.createElement('button');
  go.className = 'mark-go';
  go.title = 'Show this measurement';
  const where = document.createElement('span');
  where.className = 'mark-where';
  where.textContent = `${KIND_NAMES[m.kind]} · ${m.label}`;
  const value = document.createElement('span');
  value.className = 'mark-value';
  value.textContent = m.text;
  go.append(where, value);
  go.addEventListener('click', () => viewer?.showMeasurement(m.id));
  row.append(go, rowButton('✕', 'mark-del', 'Delete this measurement', () => viewer?.removeMeasurement(m.id)));
  return row;
}

function rowButton(text: string, cls: string, title: string, act: (b: HTMLButtonElement) => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.className = cls;
  b.textContent = text;
  b.title = title;
  b.setAttribute('aria-label', title);
  b.addEventListener('click', () => act(b));
  return b;
}

/** An implant's row: its label (which can be changed here), its size, what its abutment says, its menu, and a way to delete it. */
function implantRow(m: MeasureSummary): HTMLElement {
  const im = m.implant!;
  const row = document.createElement('div');
  row.className = `mark mark-implant${m.selected ? ' is-selected' : ''}`;
  row.style.setProperty('--plane', PLANE_COLORS[m.color]);
  const name = document.createElement('input');
  name.className = 'mark-name';
  name.type = 'text';
  name.maxLength = 24;
  name.value = im.name;
  name.placeholder = `No. ${im.id}`;
  name.title = 'Your own label for this implant, such as a tooth number. Its first three characters show on the implant.';
  name.setAttribute('aria-label', `Label for implant No. ${im.id}`);
  name.addEventListener('change', () => viewer?.renameImplant(im.id, name.value));
  name.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'Escape') name.blur();
    e.stopPropagation();
  });
  const go = document.createElement('button');
  go.className = 'mark-go';
  go.title = 'Show this implant';
  const size = document.createElement('span');
  size.className = 'mark-value';
  size.textContent = im.size;
  go.append(size);
  if (im.abutment) {
    const fit = document.createElement('span');
    fit.className = 'mark-where';
    fit.textContent = im.abutment.join('  ·  ');
    go.append(fit);
  }
  if (im.sinus || im.nerve) {
    // How much bone lies between it and the sinus, and the nerve canal once that is confirmed, on
    // one line; in red when that is little, or none.
    const near = document.createElement('span');
    near.className = 'mark-where mark-near';
    for (const [kind, what] of [['mark-nerve', im.nerve], ['mark-sinus', im.sinus]] as const) {
      if (!what) continue;
      const part = document.createElement('span');
      part.className = what.near ? `${kind} near` : kind;
      part.textContent = what.text;
      near.append(part);
    }
    go.append(near);
  }
  go.addEventListener('click', () => viewer?.showMeasurement(m.id));
  const menu = rowButton('▾', 'mark-menu', 'Size, abutment and views for this implant', (b) => {
    // The menu opens over the views, beside this row.
    const at = b.getBoundingClientRect();
    const stage = $('stage').getBoundingClientRect();
    viewer?.implantMenuAt(im.id, at.left - stage.left - 340, at.bottom - stage.top + 34);
  });
  row.append(name, go);
  if (!im.abutment) row.append(rowButton('+ Abutment', 'mark-add', 'Add the abutment that fits best', () => viewer?.addAbutment(im.id)));
  row.append(menu, rowButton('✕', 'mark-del', 'Delete this implant', () => viewer?.removeMeasurement(m.id)));
  if (im.bone) {
    // Its bone height, with a way to correct the line it was measured on.
    const bone = document.createElement('div');
    bone.className = 'mark-bone';
    const text = document.createElement('span');
    text.textContent = im.bone.text;
    bone.append(text);
    if (!im.bone.found) {
      bone.append(helpChip('No bone height', ['Nothing was found on this implant’s line to measure to', 'Lower jaw: confirm the nerve canals first', 'Front of either jaw: there is no canal or sinus on the line']));
    } else if (im.bone.check) {
      // The crest is not where the implant's top says it should be: worth a look with Edit.
      const tag = document.createElement('span');
      tag.className = 'mark-check';
      tag.textContent = 'check';
      bone.append(tag, helpChip('Check the crest', ['The crest was found further from the implant’s top than expected, or not found near it', 'Press Edit to see the line and slide the crest mark']));
    }
    const gap = document.createElement('span');
    gap.className = 'mark-gap';
    bone.append(gap);
    if (im.bone.found) {
      if (im.bone.edited) bone.append(rowButton('Reset', 'mark-add', 'Back to what the viewer measures', () => viewer?.resetBone(im.id)));
      bone.append(
        im.bone.editing
          ? rowButton('Done', 'mark-add is-on', 'Finish changing this line', () => viewer?.editBone(null))
          : rowButton('Edit', 'mark-add', 'Show the line this was measured on, along the implant, and slide its two ends: the crest, and the top of the canal or the sinus floor', () => viewer?.editBone(im.id)),
      );
    }
    // (On a line of its own under the row, the two kept together.)
    const both = document.createElement('div');
    both.className = 'mark-group';
    both.append(row, bone);
    return both;
  }
  return row;
}

function copyMeasurements(): void {
  const text = measurements
    .map((m) => `${KIND_NAMES[m.kind]}\t${m.label}\t${m.text}`)
    .join('\n');
  navigator.clipboard.writeText(text).then(
    () => notify(`Copied ${measurements.length} measurement${measurements.length === 1 ? '' : 's'}.`),
    () => notify('Copying is not available here.'),
  );
}

// ---- menus ------------------------------------------------------------------------------

const menus: { button: HTMLElement; menu: HTMLElement }[] = [
  { button: $('open'), menu: $('open-menu') },
  { button: $('bright'), menu: $('bright-menu') },
  { button: $('marks'), menu: $('marks-menu') },
  { button: $('view'), menu: $('view-menu') },
];

function closeMenus(except?: HTMLElement): void {
  for (const m of menus) {
    // The list of implants and measurements stays open while it is floating over the views.
    if (m.menu === except || m.menu.classList.contains('floating')) continue;
    m.menu.hidden = true;
    m.button.setAttribute('aria-expanded', 'false');
  }
}

for (const m of menus) {
  m.button.addEventListener('click', () => {
    // Floating, the list goes back to the top bar and stays open there.
    if (m.menu.classList.contains('floating')) {
      dockMarks();
      closeMenus();
      m.menu.hidden = false;
      m.button.setAttribute('aria-expanded', 'true');
      return;
    }
    const opening = m.menu.hidden;
    closeMenus();
    m.menu.hidden = !opening;
    m.button.setAttribute('aria-expanded', String(opening));
  });
}

window.addEventListener('pointerdown', (e) => {
  if (!(e.target as HTMLElement).closest('.menu-wrap')) closeMenus();
});

// The list of implants and measurements can be dragged out of the top bar by its heading, to
// float over the views and stay open; its cross, or the button in the top bar, puts it back.
const marksMenu = $('marks-menu');

function dockMarks(): void {
  marksMenu.classList.remove('floating');
  marksMenu.style.left = marksMenu.style.top = '';
  $('marks-dock').hidden = true;
  $('marks-head').title = 'Drag this bar to float the list over the views';
}

$('marks-dock').addEventListener('click', () => {
  dockMarks();
  marksMenu.hidden = true;
  $('marks').setAttribute('aria-expanded', 'false');
});

{
  const head = $('marks-head');
  let grab: { x: number; y: number; left: number; top: number } | null = null;
  head.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const r = marksMenu.getBoundingClientRect();
    grab = { x: e.clientX, y: e.clientY, left: r.left, top: r.top };
    head.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  head.addEventListener('pointermove', (e) => {
    if (!grab) return;
    if (!marksMenu.classList.contains('floating')) {
      if (Math.hypot(e.clientX - grab.x, e.clientY - grab.y) < 4) return;
      marksMenu.classList.add('floating');
      $('marks-dock').hidden = false;
      head.title = 'Drag to move the list';
    }
    const left = Math.max(0, Math.min(window.innerWidth - marksMenu.offsetWidth, grab.left + e.clientX - grab.x));
    const top = Math.max(0, Math.min(window.innerHeight - 40, grab.top + e.clientY - grab.y));
    marksMenu.style.left = `${left}px`;
    marksMenu.style.top = `${top}px`;
  });
  const drop = () => (grab = null);
  head.addEventListener('pointerup', drop);
  head.addEventListener('pointercancel', drop);
}

// ---- controls ---------------------------------------------------------------------------

function setSwitch(id: SwitchId, on: boolean): void {
  switches[id] = on;
  document.querySelector(`[data-switch="${id}"]`)?.setAttribute('aria-checked', String(on));
  if (id !== 'invert') remember(SWITCH_KEYS[id], on ? '1' : '0');
  if (id === 'lines') viewer?.setCrosshairVisible(on);
  else if (id === 'smooth') viewer?.setSmooth(on);
  else if (id === 'sinus') viewer?.setSinusShown(on);
  else if (id === 'invert') viewer?.setInvert(on);
  else if (id === 'link') viewer?.setLinkZoom(on);
  else if (id === 'tips') showTip();
  else if (id === 'recent') setRemember(on);
  else updateInfo();
}

for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-switch]'))) {
  const id = b.dataset.switch as SwitchId;
  b.setAttribute('aria-checked', String(switches[id]));
  b.addEventListener('click', () => setSwitch(id, !switches[id]));
}

function setLayout(layout: Layout): void {
  viewer?.setLayout(layout);
  remember('ctv.layout', layout);
}

for (const b of layoutButtons) b.addEventListener('click', () => setLayout(b.dataset.layout as Layout));
/**
 * Takes up the Nerve tool, for both canals or for the patient's right or left one, going to the
 * panoramic view first: that is the only view the canals are changed in.
 */
async function startNerve(side: string | null): Promise<void> {
  nerveMenu.hidden = true;
  if (!viewer || !volume) return;
  if (viewer.viewMode() !== 'pano') await setView('pano');
  if (viewer.viewMode() !== 'pano') return;
  viewer.startNerve(side);
  // A side with no canal found is there to be drawn.
  if (side && nerve && nerve.sides.some((x) => x.name === side && !x.has)) viewer.drawNerve(true);
}

for (const b of toolButtons) {
  if (b === nerveButton) {
    // The first click opens the tool on both canals; after that the button is a menu.
    b.addEventListener('click', (e) => {
      if (!nerve?.opened) void startNerve(null);
      else {
        nerveMenu.hidden = !nerveMenu.hidden;
        // Beside the button, to its right.
        const at = b.getBoundingClientRect();
        nerveMenu.style.left = `${Math.round(at.right + 8)}px`;
        nerveMenu.style.top = `${Math.round(at.top)}px`;
      }
      if (e.detail > 0) b.blur();
    });
    continue;
  }
  b.addEventListener('click', (e) => {
    viewer?.setTool(b.dataset.tool as Tool);
    // After a mouse click, drop focus so a later keyboard shortcut does not leave a focus ring on
    // a tool that is no longer the selected one.
    if (e.detail > 0) b.blur();
  });
}

function toggleFullscreen(): void {
  const done = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  done.catch(() => notify('Full screen is not available here.'));
}

const fullscreenButton = $('fullscreen');
fullscreenButton.hidden = !document.fullscreenEnabled;
fullscreenButton.addEventListener('click', () => {
  closeMenus();
  toggleFullscreen();
});
document.addEventListener('fullscreenchange', () => {
  $('fullscreen-label').textContent = document.fullscreenElement ? 'Leave full screen' : 'Full screen';
});

$('help').addEventListener('click', () => helpDialog.showModal());

// ---- switching views --------------------------------------------------------------------

let switching = false;

async function setView(mode: ViewMode): Promise<void> {
  if (!viewer || !volume || switching || loading) return;
  switching = true;
  const name = mode === 'three' ? 'Preparing 3D' : 'Building panoramic';
  try {
    // Both are prepared in the background after loading, so this is normally immediate.
    await viewer.setView(mode, (fraction) => {
      if (fraction === null) setProgress(null);
      else setProgress(`${name}  ${Math.round(fraction * 100)}%`, fraction);
    });
  } catch (e) {
    setProgress(null);
    notify(e instanceof Error ? e.message : String(e));
  } finally {
    switching = false;
  }
}

/** A view's own key toggles it: pressing it again goes back to the slices. */
const toggleView = (mode: ViewMode) => void setView(viewer?.viewMode() === mode ? 'slices' : mode);

for (const b of viewButtons) {
  b.addEventListener('click', (e) => {
    void setView(b.dataset.view as ViewMode);
    // Drop focus after a mouse click so a later key press leaves no stray focus ring.
    if (e.detail > 0) b.blur();
  });
}

// The less used tools open as a menu beside the rail, which then never grows past the screen.
moreButton.addEventListener('click', (e) => {
  moreGroup.hidden = !moreGroup.hidden;
  moreButton.setAttribute('aria-expanded', String(!moreGroup.hidden));
  const at = moreButton.getBoundingClientRect();
  moreGroup.style.left = `${Math.round(at.right + 8)}px`;
  moreGroup.style.top = `${Math.round(Math.max(8, Math.min(at.top, window.innerHeight - moreGroup.offsetHeight - 8)))}px`;
  if (e.detail > 0) moreButton.blur();
});
window.addEventListener('pointerdown', (e) => {
  if (!moreGroup.hidden && !(e.target as HTMLElement).closest?.('#more-tools, #tools-more')) {
    moreGroup.hidden = true;
    moreButton.setAttribute('aria-expanded', 'false');
  }
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !moreGroup.hidden) {
    moreGroup.hidden = true;
    moreButton.setAttribute('aria-expanded', 'false');
  }
});

// ---- choosing what to open --------------------------------------------------------------

let remembered: ScanHandle | null = null;

function offerReopen(handle: ScanHandle | null): void {
  remembered = handle;
  for (const b of [$('empty-reopen'), document.querySelector<HTMLElement>('[data-act="reopen"]')!]) b.hidden = !handle;
}

/** The scan now open, if the browser gave a handle to it. Held in memory only. */
let openHandle: ScanHandle | null = null;

/** Notes where the open scan came from; it is stored only if "Remember last scan" is on. */
function keep(handle: ScanHandle): void {
  openHandle = handle;
  if (switches.recent) void rememberScan(handle).then((saved) => saved && offerReopen(handle));
}

function setRemember(on: boolean): void {
  if (on) {
    if (openHandle) keep(openHandle);
  } else {
    void forgetScan();
    offerReopen(null);
  }
}

async function chooseFolder(): Promise<void> {
  if (canPickHandles()) {
    try {
      const handle = await pickFolderHandle();
      keep(handle);
      void open(() => filesFromHandle(handle).then(sourcesFromFiles));
      return;
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return;
      // Otherwise fall back to the plain folder input below.
    }
  }
  pickFolder.click();
}

async function reopen(): Promise<void> {
  const handle = remembered;
  if (!handle) return;
  try {
    if (!(await allowRead(handle))) return;
    await open(() => filesFromHandle(handle).then(sourcesFromFiles));
  } catch {
    notify('The last scan could not be found. It may have been moved or deleted.');
    void forgetScan();
    offerReopen(null);
  }
}

const chooseFiles = () => pickFiles.click();
$('empty-folder').addEventListener('click', () => void chooseFolder());
$('empty-files').addEventListener('click', chooseFiles);
$('empty-reopen').addEventListener('click', () => void reopen());

const actions: Record<string, () => void> = {
  folder: () => void chooseFolder(),
  files: chooseFiles,
  reopen: () => void reopen(),
  close: () => closeScan(),
  reset: () => viewer?.reset(),
  'copy-marks': copyMeasurements,
  'clear-marks': () => viewer?.clearMeasurements(),
};
for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>('.menu [data-act]'))) {
  b.addEventListener('click', () => {
    closeMenus();
    actions[b.dataset.act!]?.();
  });
}

for (const input of [pickFolder, pickFiles]) {
  input.addEventListener('change', () => {
    if (input.files?.length) openHandle = null;
    if (input.files?.length) {
      const files = Array.from(input.files);
      void open(() => sourcesFromFiles(files));
    }
    input.value = '';
  });
}

seriesSelect.addEventListener('change', () => {
  const s = study?.series[Number(seriesSelect.value)];
  if (!s || !pool) return;
  const token = ++loadToken;
  pool.cancelQueued();
  notices.replaceChildren();
  setLoading(true);
  show(s, token).catch((e) => fail(e, token));
});

// Only browsers that hand out file handles can remember a scan.
document.querySelector<HTMLElement>('[data-switch="recent"]')!.hidden = !canPickHandles();
if (switches.recent) void lastScan().then(offerReopen);
else void forgetScan();

// ---- closing a scan ---------------------------------------------------------------------

/**
 * Closes the scan by reloading the page: the one way to be sure that every copy of it, in memory,
 * in the workers and on the graphics card, is let go.
 */
async function closeScan(): Promise<void> {
  if (volume && !(await askLeave('Close scan'))) return;
  leaving = true;
  document.getElementById('app')!.hidden = true;
  location.reload();
}

// ---- printing the panoramic --------------------------------------------------------------

const sheet = $('print-sheet');

/**
 * Lays the page out for the printer: the whole panoramic as large as the page allows, with any
 * implants on it, and under it a box that says what each implant is. False when there is no
 * panoramic to print.
 */
function preparePrint(): boolean {
  const made = viewer?.printable(printShow);
  if (!made) return false;
  const el = (tag: string, cls: string, parent: HTMLElement, text?: string) => {
    const e = document.createElement(tag);
    e.className = cls;
    if (text !== undefined) e.textContent = text;
    parent.appendChild(e);
    return e;
  };
  sheet.replaceChildren();
  const head = el('div', 'print-head', sheet);
  el('strong', '', head, 'Panoramic');
  el('span', '', head, [switches.privacy ? '' : infoPatient.textContent, infoStudy.textContent ? `scan of ${infoStudy.textContent}` : ''].filter(Boolean).join('  ·  '));
  el('span', 'print-when', head, `Printed ${new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`);
  el('div', 'print-figure', sheet).appendChild(made.picture);
  if (made.implants.length) {
    const box = el('div', 'print-implants', sheet);
    el('div', 'print-title', box, made.implants.length === 1 ? 'Implant' : `Implants (${made.implants.length})`);
    const grid = el('div', 'print-grid', box);
    for (const im of made.implants) {
      const row = el('div', 'print-implant', grid);
      el('span', 'print-tag', row, im.tag);
      const text = el('div', '', row);
      el('div', 'print-size', text, im.name && im.name !== im.tag ? `${im.name}  ·  ${im.size}` : im.size);
      if (im.abutment) el('div', '', text, im.abutment);
      if (im.bone) el('div', '', text, im.bone);
    }
  }
  el('div', 'print-foot', sheet, 'Reconstructed from the CT scan with CT viewer (© 2026 acruzwalma). The bar on the picture is 20 mm. A planning aid: the clinician remains responsible.');
  document.documentElement.classList.add('printing');
  return true;
}

/** What the print-out is to show, as last chosen: implants when there are any, and nothing else, until the user says otherwise. */
const printShow = { implants: true, nerves: false, sinus: false, bone: false };
const printMenu = $('print-menu');
const printItems: [keyof typeof printShow, string, string, string][] = [
  ['implants', 'print-implants', 'Implants and labels', 'none placed'],
  ['nerves', 'print-nerves', 'Nerve canals', 'open Nerve first'],
  ['sinus', 'print-sinus', 'Sinus outline', 'none found'],
  ['bone', 'print-bone', 'Bone height', 'none measured'],
];

/** Print on the panoramic: a small menu under the button, of what the page is to show, and Print. */
function openPrintMenu(at: DOMRect): void {
  if (!viewer) return;
  if (!printMenu.hidden) {
    printMenu.hidden = true;
    return;
  }
  const can = viewer.printChoices();
  for (const [key, id, label, none] of printItems) {
    const item = $(id) as HTMLButtonElement;
    const there = key === 'implants' ? can.implants > 0 : can[key];
    item.disabled = !there;
    item.setAttribute('aria-checked', String(there && printShow[key]));
    item.querySelector('span')!.textContent = there ? label : `${label}  (${none})`;
  }
  closeMenus();
  printMenu.hidden = false;
  printMenu.style.left = `${Math.round(Math.max(8, at.right - printMenu.offsetWidth))}px`;
  printMenu.style.top = `${Math.round(at.bottom + 6)}px`;
}

for (const [key, id] of printItems) {
  $(id).addEventListener('click', () => {
    printShow[key] = !printShow[key];
    $(id).setAttribute('aria-checked', String(printShow[key]));
  });
}
let boneEditing = 0;
setHelp($('bone-help'), 'Changing a bone height', ['Slide either mark along the line', 'The wheel turns the view about the implant', 'Reset goes back to the measured line']);
$('bone-done').addEventListener('click', () => viewer?.editBone(null));
$('bone-reset').addEventListener('click', () => viewer?.resetBone(boneEditing));

// Bone height: a switch in the implants window, kept for the next scan.
let boneShown = recall('ctv.boneHeight') === '1';
$('bone-switch').addEventListener('click', () => {
  boneShown = !boneShown;
  remember('ctv.boneHeight', boneShown ? '1' : '0');
  $('bone-switch').setAttribute('aria-checked', String(boneShown));
  viewer?.setBoneShown(boneShown);
});
$('bone-switch').setAttribute('aria-checked', String(boneShown));
viewer?.setBoneShown(boneShown);

$('print-go').addEventListener('click', () => {
  printMenu.hidden = true;
  if (preparePrint()) window.print();
});
// A press anywhere else, or Escape, closes it.
window.addEventListener('pointerdown', (e) => {
  if (!printMenu.hidden && !(e.target as HTMLElement).closest?.('#print-menu, .pane-btn-text')) printMenu.hidden = true;
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') printMenu.hidden = true;
});

// Print asked for from the browser's own menu, or with Ctrl+P, while the panoramic is on screen: the same page.
window.addEventListener('beforeprint', () => {
  if (!document.documentElement.classList.contains('printing') && viewer?.viewMode() === 'pano') preparePrint();
});
window.addEventListener('afterprint', () => {
  document.documentElement.classList.remove('printing');
  sheet.replaceChildren();
});

// ---- nothing is saved: say so before a scan is let go -----------------------------------

/** The user has agreed to let the scan go: the browser need not ask again. */
let leaving = false;
let answerLeave: ((go: boolean) => void) | null = null;

/**
 * Says that nothing is saved, and asks whether to go on. `go` names the button that goes on; with
 * null there is nothing to decide, only the reminder and a button to put it away. Resolves true
 * to go on.
 */
function askLeave(go: string | null): Promise<boolean> {
  if (leaveDialog.open) return Promise.resolve(false);
  const on = $('leave-go') as HTMLButtonElement;
  on.hidden = go === null;
  if (go) on.textContent = go;
  $('leave-stay').textContent = go === null ? 'OK' : 'Go back';
  closeMenus();
  leaveDialog.showModal();
  $('leave-stay').focus();
  return new Promise((resolve) => (answerLeave = resolve));
}

$('leave-go').addEventListener('click', () => leaveDialog.close('go'));
$('leave-stay').addEventListener('click', () => leaveDialog.close());
// (Escape closes it too, as "go back".)
leaveDialog.addEventListener('close', () => {
  answerLeave?.(leaveDialog.returnValue === 'go');
  answerLeave = null;
  leaveDialog.returnValue = '';
});

// Closing the window or the tab with a scan open. The browser asks in its own words, which a page
// cannot change; ours are put on the page as well, for whoever stays to read.
window.addEventListener('beforeunload', (e) => {
  if (!volume || leaving) return;
  e.preventDefault();
  e.returnValue = '';
  void askLeave(null);
});

$('built').textContent = `Version of ${__BUILT__}`;

// ---- keyboard ---------------------------------------------------------------------------

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeMenus();
    viewer?.cancelMeasurement();
  }
  // Ctrl+Z (Cmd+Z on a Mac) takes back the last change to an implant, or the last piece moved between the jaws.
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && !dialogOpen()) {
    if (viewer?.undo()) e.preventDefault();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey || dialogOpen()) return;
  const target = e.target as HTMLElement;
  // Enter applies what has been painted while the separation of the jaws is being adjusted.
  if (e.key === 'Enter' && target.tagName !== 'BUTTON' && viewer?.applyAdjust()) {
    e.preventDefault();
    return;
  }
  if (target.tagName === 'SELECT' || target.tagName === 'INPUT') return;
  const tools: Record<string, Tool> = { c: 'crosshair', s: 'scroll', w: 'window', p: 'pan', z: 'zoom', d: 'ruler', a: 'angle', e: 'roi', q: 'cut' };
  const flips: Record<string, SwitchId> = { x: 'lines', m: 'smooth', i: 'invert', k: 'link', h: 'privacy' };
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  let handled = true;
  if (tools[key]) viewer?.setTool(tools[key]);
  else if (flips[key]) setSwitch(flips[key], !switches[flips[key]]);
  else if (key >= '1' && key <= '9') applyPreset(Number(key) - 1);
  else if (key === 'Delete' || key === 'Backspace') handled = viewer?.removeSelectedMeasurement() ?? false;
  else if (key.startsWith('Arrow')) {
    // With a measurement selected the arrows nudge its point; otherwise up and down step slices.
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
    if (dir && viewer?.nudgeMeasurement(dir[0], dir[1], e.shiftKey ? 1 : 0.1)) handled = true;
    else if (key === 'ArrowDown') viewer?.scrollActive(1);
    else if (key === 'ArrowUp') viewer?.scrollActive(-1);
    else handled = false;
  }
  else if (key === 'PageDown') viewer?.scrollActive(10);
  else if (key === 'PageUp') viewer?.scrollActive(-10);
  else if (key === 'l') setLayout(viewer?.getLayout() === 'row' ? 'focus' : 'row');
  else if (key === 'n') toggleView('pano');
  else if (key === 't') toggleView('three');
  else if (key === 'v') {
    const order: ViewMode[] = ['slices', 'pano', 'three'];
    void setView(order[(order.indexOf(viewer?.viewMode() ?? 'slices') + 1) % 3]);
  }
  else if (key === 'r') viewer?.reset();
  else if (key === 'f') toggleFullscreen();
  else if (key === 'o') void chooseFolder();
  else if (key === '?') helpDialog.showModal();
  else handled = false;
  if (handled) e.preventDefault();
});

// ---- drag and drop ----------------------------------------------------------------------

let dragDepth = 0;
const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  dropzone.hidden = false;
});
window.addEventListener('dragover', (e) => {
  if (hasFiles(e)) e.preventDefault();
});
window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  if (--dragDepth <= 0) {
    dragDepth = 0;
    dropzone.hidden = true;
  }
});
window.addEventListener('drop', (e) => {
  if (!hasFiles(e) || !e.dataTransfer) return;
  e.preventDefault();
  dragDepth = 0;
  dropzone.hidden = true;

  openHandle = null;
  // A single dropped folder or file can be remembered for "Reopen last scan" where supported.
  const items = Array.from(e.dataTransfer.items).filter((i) => i.kind === 'file');
  const asHandle = (items[0] as DataTransferItem & { getAsFileSystemHandle?(): Promise<ScanHandle | null> } | undefined)?.getAsFileSystemHandle;
  if (items.length === 1 && asHandle) {
    asHandle.call(items[0]).then((h) => h && keep(h)).catch(() => {});
  }
  void open(sourcesFromDrop(e.dataTransfer));
});

// Handle for automated checks and for poking at the viewer from the browser console.
(window as unknown as { ctv: unknown }).ctv = {
  viewer,
  timings,
  keep,
  get volume() {
    return volume;
  },
  get loading() {
    return progressShown;
  },
};

$('nerve-confirm').addEventListener('click', () => viewer?.confirmNerves());
$('nerve-show').addEventListener('click', () => {
  viewer?.setNerveShown(!(nerve?.shown ?? true));
  nerveMenu.hidden = true;
});
$('nerve-edit-right').addEventListener('click', () => void startNerve('right'));
$('nerve-edit-left').addEventListener('click', () => void startNerve('left'));
// A press anywhere else closes the Nerve menu.
window.addEventListener('pointerdown', (e) => {
  if (!nerveMenu.hidden && !(e.target as HTMLElement).closest?.('.rail-wrap')) nerveMenu.hidden = true;
});
$('nerve-draw').addEventListener('click', () => viewer?.drawNerve(!nerveDrawing));
$('nerve-clear').addEventListener('click', () => viewer?.clearNerves());
