import './style.css';
import { loadSeries, scanStudy, type Series, type Study } from './dicom/loadStudy';
import { Cancelled, WorkerPool } from './dicom/pool';
import { sourcesFromDrop, sourcesFromFiles, type FileSource } from './dicom/sources';
import type { SliceHeader } from './dicom/parse';
import type { Volume } from './volume';
import { autoWindow, buildPresets, type Preset } from './viewer/presets';
import { Viewer, type Tool } from './viewer/viewer';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const stage = $('stage');
const empty = $('empty');
const controls = $('controls');
const info = $('info');
const infoPatient = $('info-patient');
const infoStudy = $('info-study');
const seriesSelect = $<HTMLSelectElement>('series');
const presetSelect = $<HTMLSelectElement>('preset');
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

const params = new URLSearchParams(location.search);
const forceHalf = params.has('half') ? params.get('half') !== '0' : undefined;

let pool: WorkerPool | null = null;
let study: Study | null = null;
let volume: Volume | null = null;
let header: SliceHeader | null = null;
let presets: Preset[] = [];
let loadToken = 0;
const timings = { scanMs: 0, loadMs: 0 };
// Storage can be unavailable (private browsing, sandboxed frames); the setting is only a convenience.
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

let hidePatient = recall('ctv.hidePatient') === '1';

// ---- viewer -----------------------------------------------------------------------------

let viewer: Viewer | null = null;
try {
  viewer = new Viewer(stage, {
    onWindow(center, width) {
      wl.textContent = `L ${center}  W ${width}`;
      const match = presets.find((p) => p.center === center && p.width === width);
      presetSelect.value = match ? match.id : 'custom';
    },
    onTool(tool) {
      for (const b of toolButtons) b.setAttribute('aria-checked', String(b.dataset.tool === tool));
    },
  });
  viewer.setTool('crosshair');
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
    if (e instanceof Cancelled || token !== loadToken) return;
    pool.cancelQueued();
    setProgress(null);
    notify(e instanceof Error ? e.message : String(e), 'error');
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
  controls.hidden = false;
  viewer.setVolume(loaded.volume, [presets[0].center, presets[0].width]);
  updateInfo();
  for (const w of loaded.warnings) notify(w);

  const t0 = performance.now();
  await loaded.done;
  if (token !== loadToken) return;
  timings.loadMs = Math.round(performance.now() - t0);
  setProgress(null);

  const [center, width] = autoWindow(loaded.volume);
  presets.push({ id: 'auto', label: 'Auto', center, width });
  const current = presetSelect.value;
  fillPresets();
  presetSelect.value = current;
}

function fillPresets(): void {
  presetSelect.replaceChildren(
    ...presets.map((p) => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.label;
      return opt;
    }),
  );
  const custom = document.createElement('option');
  custom.value = 'custom';
  custom.textContent = 'Custom';
  custom.hidden = true;
  presetSelect.appendChild(custom);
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
  infoPatient.textContent = hidePatient ? 'Patient hidden' : birth ? `${name} · born ${birth}` : name;
  const [nx, ny, nz] = volume.dims;
  const voxel = volume.spacing.map((s) => +s.toFixed(3));
  const size = voxel[0] === voxel[1] && voxel[1] === voxel[2] ? `${voxel[0]} mm` : `${voxel.join(' × ')} mm`;
  infoStudy.textContent = [
    formatDate(header.studyDate),
    [header.manufacturer, header.model].filter(Boolean).join(' '),
    `${nx} × ${ny} × ${nz}`,
    `${size} voxels`,
  ]
    .filter(Boolean)
    .join('  ·  ');
  $('privacy').classList.toggle('is-on', hidePatient);
}

// ---- controls ---------------------------------------------------------------------------

function toggle(id: string, apply: (on: boolean) => void): () => void {
  const btn = $(id);
  const flip = () => {
    const on = !btn.classList.contains('is-on');
    btn.classList.toggle('is-on', on);
    apply(on);
  };
  btn.addEventListener('click', flip);
  return flip;
}

const chooseFolder = () => pickFolder.click();
const chooseFiles = () => pickFiles.click();
$('open-folder').addEventListener('click', chooseFolder);
$('empty-folder').addEventListener('click', chooseFolder);
$('open-files').addEventListener('click', chooseFiles);
$('empty-files').addEventListener('click', chooseFiles);

for (const input of [pickFolder, pickFiles]) {
  input.addEventListener('change', () => {
    if (input.files?.length) void open(sourcesFromFiles(Array.from(input.files)));
    input.value = '';
  });
}

for (const b of toolButtons) b.addEventListener('click', () => viewer?.setTool(b.dataset.tool as Tool));

presetSelect.addEventListener('change', () => applyPreset(presets.findIndex((p) => p.id === presetSelect.value)));

seriesSelect.addEventListener('change', () => {
  const s = study?.series[Number(seriesSelect.value)];
  if (!s || !pool) return;
  const token = ++loadToken;
  pool.cancelQueued();
  notices.replaceChildren();
  show(s, token).catch((e) => {
    if (e instanceof Cancelled || token !== loadToken) return;
    pool?.cancelQueued();
    setProgress(null);
    notify(e instanceof Error ? e.message : String(e), 'error');
  });
});

const flipLayout = () => viewer?.setLayout(viewer.getLayout() === 'row' ? 'focus' : 'row');
$('layout').addEventListener('click', flipLayout);
const flipLines = toggle('lines', (on) => viewer?.setCrosshairVisible(on));
const flipSmooth = toggle('smooth', (on) => viewer?.setSmooth(on));
$('reset').addEventListener('click', () => viewer?.reset());
$('help').addEventListener('click', () => helpDialog.showModal());

const flipPrivacy = () => {
  hidePatient = !hidePatient;
  remember('ctv.hidePatient', hidePatient ? '1' : '0');
  updateInfo();
};
$('privacy').addEventListener('click', flipPrivacy);
$('privacy').classList.toggle('is-on', hidePatient);

let inverted = false;

window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || helpDialog.open) return;
  const target = e.target as HTMLElement;
  if (target.tagName === 'SELECT' || target.tagName === 'INPUT') return;
  const tools: Record<string, Tool> = { c: 'crosshair', s: 'scroll', w: 'window', p: 'pan', z: 'zoom' };
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  let handled = true;
  if (tools[key]) viewer?.setTool(tools[key]);
  else if (key >= '1' && key <= '9') applyPreset(Number(key) - 1);
  else if (key === 'ArrowDown') viewer?.scrollActive(1);
  else if (key === 'ArrowUp') viewer?.scrollActive(-1);
  else if (key === 'PageDown') viewer?.scrollActive(10);
  else if (key === 'PageUp') viewer?.scrollActive(-10);
  else if (key === 'l') flipLayout();
  else if (key === 'x') flipLines();
  else if (key === 'm') flipSmooth();
  else if (key === 'i') viewer?.setInvert((inverted = !inverted));
  else if (key === 'r') viewer?.reset();
  else if (key === 'h') flipPrivacy();
  else if (key === 'o') chooseFolder();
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
  void open(sourcesFromDrop(e.dataTransfer));
});

// Handle for automated checks and for poking at the viewer from the browser console.
(window as unknown as { ctv: unknown }).ctv = {
  viewer,
  timings,
  get volume() {
    return volume;
  },
  get loading() {
    return !progress.hidden;
  },
};
