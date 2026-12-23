// A sinus finder tried on the 28 public scans, whole and cropped the way a small field of view crops them:
// the top cut off a little above the sinus floor (or below it: no sinus left), and the corners outside a cylinder emptied.
// The truth is what the finder already in the viewer finds on the whole scan, which was checked by eye.
import fs from 'node:fs'; import { performance } from 'node:perf_hooks';
const S = '/tmp/claude-0/s/353964238383/scratchpad'; let answer = null; globalThis.self = { postMessage: (m) => { answer = m; } }; const tag = process.env.TAG || 'cur';
await import(process.env.SRC || '/home/user/ct-viewer/src/viewer/sinus.worker.ts');
const scans = process.argv.length > 2 ? process.argv.slice(2) : fs.readFileSync(S + '/seg/all.txt', 'utf8').split(/\s+/).filter(Boolean); const rows = []; let ms = 0, runs = 0;
for (const scan of scans) { const dir = `${S}/seg/${scan}`; const meta = JSON.parse(fs.readFileSync(dir + '/init.json', 'utf8')); const data = new Uint8Array(fs.readFileSync(dir + '/data.u8')); const raw = fs.readFileSync(dir + '/lines.f32'); const all = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)); const lines = []; let o = 0; for (const n of meta.lineLengths) { lines.push(all.slice(o, o + n)); o += n; }
  const plane = JSON.parse(fs.readFileSync(dir + '/v8.json', 'utf8')).plane; const tj = JSON.parse(fs.readFileSync(dir + '/sinus.json', 'utf8')); const tl = new Uint8Array(fs.readFileSync(dir + '/sinus.label.u8'));
  const [ni, nj, nk] = meta.dims; const wAx = meta.axes[2], uAx = meta.axes[0], vAx = meta.axes[1]; const nw = meta.dims[wAx]; const mm = meta.voxelMm; const vox = mm[0] * mm[1] * mm[2] / 1000;
  // the truth on the whole copy, as 1 and 2 for the air of each sinus
  const truth = new Uint8Array(ni * nj * nk); for (let k = 0; k < tj.size[2]; k++) for (let j = 0; j < tj.size[1]; j++) for (let i = 0; i < tj.size[0]; i++) { const v = tl[i + tj.size[0] * (j + tj.size[1] * k)]; if (v === 1 || v === 2) truth[(i + tj.origin[0]) + ni * ((j + tj.origin[1]) + nj * (k + tj.origin[2]))] = v; }
  const st = [1, ni, ni * nj]; const idx3 = (l) => [l % ni, Math.floor(l / ni) % nj, Math.floor(l / (ni * nj))];
  // the floor of the sinuses: the lowest slice with any truth
  let floor = null; for (let l = 0; l < truth.length; l++) if (truth[l]) { const w = idx3(l)[wAx]; if (floor === null || meta.up * (w - floor) < 0) floor = w; }
  if (floor === null) continue;
  // which way is sideways: across the line from the front of the jaw curve to the middle of its two ends
  const cen = lines[Math.min(lines.length - 1, Math.max(0, Math.round(meta.bite) - meta.w0))]; const npc = cen.length / 2; let apex = 0, far = -1; const spn = Math.hypot(cen[2 * npc - 2] - cen[0], cen[2 * npc - 1] - cen[1]) || 1;
  for (let q = 0; q < npc; q++) { const d = Math.abs((cen[2 * q] - cen[0]) * (cen[2 * npc - 1] - cen[1]) - (cen[2 * q + 1] - cen[1]) * (cen[2 * npc - 2] - cen[0])) / spn; if (d > far) { far = d; apex = q; } }
  const axU = cen[2 * apex], axV = cen[2 * apex + 1]; let bU = (cen[0] + cen[2 * npc - 2]) / 2 - axU, bV = (cen[1] + cen[2 * npc - 1]) / 2 - axV; const bl = Math.hypot(bU, bV) || 1; bU /= bl; bV /= bl;
  const sideMm = (c) => Math.abs((c[uAx] - axU) * bV - (c[vAx] - axV) * bU) * mm[uAx];
  const run = (name, cutMm, radius, cheekless) => {
    // keep the slices up to cutMm above the floor (null: all of them)
    const cutW = cutMm === null ? (meta.up > 0 ? nw - 1 : 0) : Math.min(nw - 1, Math.max(0, floor + meta.up * Math.round(cutMm / mm[wAx]))); const lo = meta.up > 0 ? 0 : cutW, hi = meta.up > 0 ? cutW : nw - 1; const dims = [...meta.dims]; dims[wAx] = hi - lo + 1; if (dims[wAx] < 8) return;
    const d2 = new Uint8Array(dims[0] * dims[1] * dims[2]); const t2 = new Uint8Array(d2.length); const st2 = [1, dims[0], dims[0] * dims[1]];
    // the middle of the cylinder: the middle of the head as the jaw curve gives it
    const centre = lines[Math.min(lines.length - 1, Math.max(0, Math.round(meta.bite) - meta.w0))]; let cu = 0, cv = 0; const np = centre.length / 2; for (let q = 0; q < np; q++) { cu += centre[2 * q]; cv += centre[2 * q + 1]; } cu /= np; cv /= np;
    for (let l = 0; l < truth.length; l++) { const c = idx3(l); if (c[wAx] < lo || c[wAx] > hi) continue; const c2 = [...c]; c2[wAx] -= lo; const m = c2[0] * st2[0] + c2[1] * st2[1] + c2[2] * st2[2]; const out = radius && Math.hypot((c[uAx] - cu) * mm[uAx], (c[vAx] - cv) * mm[vAx]) > radius; d2[m] = out ? 0 : cheekless && data[l] < meta.bone && !truth[l] && sideMm(c) > cheekless ? 0 : data[l]; t2[m] = out ? 0 : truth[l]; }
    const pl = { ...plane, point: [...plane.point] }; pl.point[wAx] -= lo * mm[wAx]; const t0 = performance.now(); answer = null;
    globalThis.self.onmessage({ data: { plane: pl, data: d2, dims, voxelMm: mm, bone: meta.bone, axes: meta.axes, up: meta.up, bite: meta.bite - lo, w0: meta.w0 - lo, lines } }); ms += performance.now() - t0; runs++;
    const got = new Uint8Array(d2.length); const { origin: og, size: sz, label } = answer; for (let k = 0; k < sz[2]; k++) for (let j = 0; j < sz[1]; j++) for (let i = 0; i < sz[0]; i++) { const v = label[i + sz[0] * (j + sz[1] * k)]; if (v === 1 || v === 2) { const a = i + og[0], b = j + og[1], c = k + og[2]; if (a >= 0 && b >= 0 && c >= 0 && a < dims[0] && b < dims[1] && c < dims[2]) got[a + dims[0] * (b + dims[1] * c)] = v; } }
    { const hit = [0, 0, 0], gAll = [0, 0, 0]; for (let l = 0; l < d2.length; l++) if (got[l]) { gAll[got[l]]++; if (t2[l]) hit[got[l]]++; } const stray = (hit[1] ? 0 : gAll[1]) + (hit[2] ? 0 : gAll[2]); rows.push({ scan, crop: name, side: 0, trueCm3: 0, foundCm3: 0, dice: 0, strayCm3: stray * vox }); }
    for (const tv of [1, 2]) { let tN = 0; const inter = [0, 0, 0]; const gN = [0, 0, 0]; for (let l = 0; l < d2.length; l++) { if (got[l]) gN[got[l]]++; if (t2[l] === tv) { tN++; if (got[l]) inter[got[l]]++; } } const g = inter[1] >= inter[2] ? 1 : 2; const dice = tN + gN[g] ? 2 * inter[g] / (tN + gN[g]) : 0;
      rows.push({ scan, crop: name, side: tv, trueCm3: tN * vox, foundCm3: inter[g] ? gN[g] * vox : 0, dice: inter[g] ? dice : 0, strayCm3: 0 }); } };
  run('whole', null, 0); for (const c of [-4, 0, 2, 5, 7, 10, 18]) run(`top ${c >= 0 ? '+' : ''}${c} mm`, c, 0); run('no cheek, top -4', -4, 0, 34); run('no cheek, top +10', 10, 0, 34); run('no cheek, whole', null, 0, 34); run('cylinder 45, top -4', -4, 45); }
fs.writeFileSync(`${S}/seg/crop_${tag}.json`, JSON.stringify(rows)); const kinds = [...new Set(rows.map((r) => r.crop))];
console.log(`[${tag}] ${runs} runs, mean ${Math.round(ms / runs)} ms each`);
for (const k of kinds) { const R = rows.filter((r) => r.crop === k); const real = R.filter((r) => r.side && r.trueCm3 >= 0.5); const well = real.filter((r) => r.dice >= 0.7).length; const poor = real.filter((r) => r.dice > 0 && r.dice < 0.7).length; const missed = real.filter((r) => r.dice === 0).length; const med = real.filter((r) => r.dice > 0).map((r) => r.dice).sort((a, b) => a - b); const scansWithStray = new Set(R.filter((r) => r.strayCm3 > 0.05).map((r) => r.scan)).size;
  console.log(`  ${k.padEnd(22)} sinuses in view ${String(real.length).padStart(2)}: found well ${String(well).padStart(2)}, poorly ${poor}, missed ${String(missed).padStart(2)}${med.length ? `, typical overlap ${med[med.length >> 1].toFixed(2)}` : ''} | scans where something else was called a sinus: ${scansWithStray} of ${new Set(R.map((r) => r.scan)).size}`); }
