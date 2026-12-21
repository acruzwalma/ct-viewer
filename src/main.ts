import './style.css';
import { loadSeries, scanStudy, type Series, type Study } from './dicom/loadStudy';
import { Cancelled, WorkerPool } from './dicom/pool';
import { sourcesFromDrop, sourcesFromFiles, type FileSource } from './dicom/sources';
import type { SliceHeader } from './dicom/parse';
import { allowRead, canPickHandles, filesFromHandle, forgetScan, lastScan, pickFolderHandle, rememberScan, type ScanHandle } from './recent';
import { contentBounds, type Volume } from './volume';
import { autoWindow, buildPresets, type Preset } from './viewer/presets';
import type { MeasureSummary } from './viewer/measure';
import { Viewer, type Layout, type Tool } from './viewer/viewer';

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
const progress = $('progress');
const progressFill = $('progress-fill');
const progressText = $('progress-text');
const notices = $('notices');
const dropzone = $('dropzone');
const pickFolder = $<HTMLInputElement>('pick-folder');
const pickFiles = $<HTMLInputElement>('pick-files');
const helpDialog = $<HTMLDialogElement>('help-dialog');
const toolButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#tools [data-tool]'));
const layoutButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#layouts [data-layout]'));

const params = new URLSearchParams(location.search);
const forceHalf = params.has('half') ? params.get('half') !== '0' : undefined;

let pool: WorkerPool | null = null;
let study: Study | null = null;
let volume: Volume | null = null;
let header: SliceHeader | null = null;
let presets: Preset[] = [];
let current: [number, number] | null = null;
let loadToken = 0;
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

type SwitchId = 'lines' | 'smooth' | 'invert' | 'link' | 'privacy';
const SWITCH_KEYS: Record<SwitchId, string> = {
  lines: 'ctv.lines',
  smooth: 'ctv.smooth',
  invert: 'ctv.invert',
  link: 'ctv.linkZoom',
  privacy: 'ctv.hidePatient',
};
const switches: Record<SwitchId, boolean> = { lines: true, smooth: true, invert: false, link: true, privacy: false };
for (const id of Object.keys(switches) as SwitchId[]) {
  const saved = recall(SWITCH_KEYS[id]);
  // Invert is a momentary look, not a preference, so it always starts off.
  if (saved !== null && id !== 'invert') switches[id] = saved === '1';
}

// ---- viewer -----------------------------------------------------------------------------

let viewer: Viewer | null = null;
try {
  viewer = new Viewer(stage, {
    onWindow(center, width) {
      wl.textContent = `L ${center}  W ${width}`;
      current = [center, width];
      markPresets();
    },
    onTool(tool) {
      for (const b of toolButtons) b.setAttribute('aria-checked', String(b.dataset.tool === tool));
    },
    onLayout(layout) {
      for (const b of layoutButtons) b.setAttribute('aria-checked', String(b.dataset.layout === layout));
    },
    onMeasurements: listMeasurements,
    onPanoramic(on) {
      $('pano').setAttribute('aria-pressed', String(on));
    },
    on3D(on) {
      $('three').setAttribute('aria-pressed', String(on));
    },
  });
  viewer.setTool('crosshair');
  viewer.setLayout(recall('ctv.layout') === 'row' ? 'row' : 'focus');
  viewer.setCrosshairVisible(switches.lines);
  viewer.setSmooth(switches.smooth);
  viewer.setLinkZoom(switches.link);
} catch (e) {
  notify(e instanceof Error ? e.message : String(e), 'error');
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

function setProgress(text: string | null, fraction = 0): void {
  progress.hidden = progressText.hidden = text === null;
  if (text === null) return;
  progressText.textContent = text;
  progressFill.style.width = `${Math.round(fraction * 100)}%`;
}

function fail(e: unknown, token: number): void {
  if (e instanceof Cancelled || token !== loadToken) return;
  pool?.cancelQueued();
  setProgress(null);
  notify(e instanceof Error ? e.message : String(e), 'error');
}

// ---- opening a scan ---------------------------------------------------------------------

async function open(pending: Promise<FileSource[]>): Promise<void> {
  if (!viewer) return;
  const token = ++loadToken;
  pool ??= new WorkerPool();
  pool.cancelQueued();
  notices.replaceChildren();
  setProgress('Reading files…');
  try {
    const t0 = performance.now();
    const sources = await pending;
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

  empty.hidden = true;
  controls.hidden = rail.hidden = false;
  viewer.setVolume(loaded.volume, [presets[0].center, presets[0].width]);
  updateInfo();
  for (const w of loaded.warnings) notify(w);

  const t0 = performance.now();
  await loaded.done;
  if (token !== loadToken) return;
  timings.loadMs = Math.round(performance.now() - t0);
  setProgress(null);

  // Now that every slice is in: frame the anatomy and offer a window fitted to this scan.
  viewer.setContentBounds(contentBounds(loaded.volume));
  const [center, width] = autoWindow(loaded.volume);
  presets.push({ id: 'auto', label: 'Auto', center, width });
  fillPresets();
}

function fillPresets(): void {
  presetChips.replaceChildren(
    ...presets.map((p, i) => {
      const chip = document.createElement('button');
      chip.className = 'chip';
      chip.dataset.preset = p.id;
      chip.setAttribute('role', 'radio');
      chip.textContent = p.label;
      chip.title = `${p.label}: level ${p.center}, width ${p.width} (${i + 1})`;
      chip.addEventListener('click', () => applyPreset(i));
      return chip;
    }),
  );
  markPresets();
}

/** Lights the chip whose values match the current brightness window, if any. */
function markPresets(): void {
  for (const chip of Array.from(presetChips.children) as HTMLElement[]) {
    const p = presets.find((x) => x.id === chip.dataset.preset);
    chip.setAttribute('aria-checked', String(!!p && !!current && p.center === current[0] && p.width === current[1]));
  }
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

const PLANE_COLORS = { axial: '#ff6b6b', coronal: '#51cf66', sagittal: '#fcc419', cut: '#ffa94d' } as const;
const KIND_NAMES = { ruler: 'Distance', angle: 'Angle', roi: 'Region' } as const;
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
  if (list.length === 0) $('marks-menu').hidden = true;
  $('marks-count').textContent = String(list.length);
  // Lengths cannot be truer than the scan's own grain, so say what that is.
  $('marks-voxel').textContent = volume ? `voxel ${+Math.max(...volume.spacing).toFixed(2)} mm` : '';
  $('marks-list').replaceChildren(
    ...list.map((m) => {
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
      const del = document.createElement('button');
      del.className = 'mark-del';
      del.textContent = '✕';
      del.title = 'Delete this measurement';
      del.setAttribute('aria-label', del.title);
      del.addEventListener('click', () => viewer?.removeMeasurement(m.id));
      row.append(go, del);
      return row;
    }),
  );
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
  { button: $('marks'), menu: $('marks-menu') },
  { button: $('view'), menu: $('view-menu') },
];

function closeMenus(except?: HTMLElement): void {
  for (const m of menus) {
    if (m.menu === except) continue;
    m.menu.hidden = true;
    m.button.setAttribute('aria-expanded', 'false');
  }
}

for (const m of menus) {
  m.button.addEventListener('click', () => {
    const opening = m.menu.hidden;
    closeMenus();
    m.menu.hidden = !opening;
    m.button.setAttribute('aria-expanded', String(opening));
  });
}

window.addEventListener('pointerdown', (e) => {
  if (!(e.target as HTMLElement).closest('.menu-wrap')) closeMenus();
});

// ---- controls ---------------------------------------------------------------------------

function setSwitch(id: SwitchId, on: boolean): void {
  switches[id] = on;
  document.querySelector(`[data-switch="${id}"]`)?.setAttribute('aria-checked', String(on));
  if (id !== 'invert') remember(SWITCH_KEYS[id], on ? '1' : '0');
  if (id === 'lines') viewer?.setCrosshairVisible(on);
  else if (id === 'smooth') viewer?.setSmooth(on);
  else if (id === 'invert') viewer?.setInvert(on);
  else if (id === 'link') viewer?.setLinkZoom(on);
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
for (const b of toolButtons) {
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
fullscreenButton.addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', () => {
  fullscreenButton.setAttribute('aria-pressed', String(!!document.fullscreenElement));
  fullscreenButton.lastElementChild!.textContent = document.fullscreenElement ? 'Exit full' : 'Full screen';
});

$('help').addEventListener('click', () => helpDialog.showModal());

// ---- panoramic --------------------------------------------------------------------------

let panoBusy = false;

async function togglePanoramic(): Promise<void> {
  if (!viewer || !volume || panoBusy) return;
  if (!progress.hidden) {
    notify('The panoramic can be built once the scan has finished loading.');
    return;
  }
  panoBusy = true;
  try {
    await viewer.showPanoramic(!viewer.isPanoramic(), (fraction) => {
      if (fraction === null) setProgress(null);
      else setProgress(`Building panoramic  ${Math.round(fraction * 100)}%`, fraction);
    });
  } catch (e) {
    setProgress(null);
    notify(e instanceof Error ? e.message : String(e));
  } finally {
    panoBusy = false;
  }
}

$('pano').addEventListener('click', () => void togglePanoramic());

async function toggle3D(): Promise<void> {
  if (!viewer || !volume || panoBusy) return;
  if (!progress.hidden) {
    notify('The 3D view can be built once the scan has finished loading.');
    return;
  }
  panoBusy = true;
  try {
    await viewer.show3D(!viewer.is3D(), (fraction) => {
      if (fraction === null) setProgress(null);
      else setProgress(`Preparing 3D  ${Math.round(fraction * 100)}%`, fraction);
    });
  } catch (e) {
    setProgress(null);
    notify(e instanceof Error ? e.message : String(e));
  } finally {
    panoBusy = false;
  }
}

$('three').addEventListener('click', () => void toggle3D());

// ---- choosing what to open --------------------------------------------------------------

let remembered: ScanHandle | null = null;

function offerReopen(handle: ScanHandle | null): void {
  remembered = handle;
  for (const b of [$('empty-reopen'), document.querySelector<HTMLElement>('[data-act="reopen"]')!]) b.hidden = !handle;
}

function keep(handle: ScanHandle): void {
  void rememberScan(handle).then((saved) => saved && offerReopen(handle));
}

async function chooseFolder(): Promise<void> {
  if (canPickHandles()) {
    try {
      const handle = await pickFolderHandle();
      keep(handle);
      void open(filesFromHandle(handle).then(sourcesFromFiles));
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
    await open(filesFromHandle(handle).then(sourcesFromFiles));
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
    if (input.files?.length) void open(sourcesFromFiles(Array.from(input.files)));
    input.value = '';
  });
}

seriesSelect.addEventListener('change', () => {
  const s = study?.series[Number(seriesSelect.value)];
  if (!s || !pool) return;
  const token = ++loadToken;
  pool.cancelQueued();
  notices.replaceChildren();
  show(s, token).catch((e) => fail(e, token));
});

void lastScan().then(offerReopen);

// ---- keyboard ---------------------------------------------------------------------------

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeMenus();
    viewer?.cancelMeasurement();
  }
  if (e.ctrlKey || e.metaKey || e.altKey || helpDialog.open) return;
  const target = e.target as HTMLElement;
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
  else if (key === 'n') void togglePanoramic();
  else if (key === 't') void toggle3D();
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
    return !progress.hidden;
  },
};
