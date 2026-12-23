// Runs a sinus finder (the worker's source file, or another named by SRC) on captured inputs, outside the browser.
import fs from 'node:fs'; import { performance } from 'node:perf_hooks';
const S = '/tmp/claude-0/s/353964238383/scratchpad'; let answer = null; globalThis.self = { postMessage: (m) => { answer = m; } }; const tag = process.env.TAG || 'cur';
await import(process.env.SRC || '/home/user/ct-viewer/src/viewer/sinus.worker.ts'); let total = 0, n = 0;
for (const scan of process.argv.slice(2)) { const dir = `${S}/tfs/${scan}`; if (!fs.existsSync(dir + '/init.json')) continue; const meta = JSON.parse(fs.readFileSync(dir + '/init.json', 'utf8')); const data = new Uint8Array(fs.readFileSync(dir + '/data.u8')); const raw = fs.readFileSync(dir + '/lines.f32'); const all = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)); const lines = []; let o = 0; for (const len of meta.lineLengths) { lines.push(all.slice(o, o + len)); o += len; }
  const t = performance.now(); answer = null; globalThis.self.onmessage({ data: { plane: meta.plane, data, dims: meta.dims, voxelMm: meta.voxelMm, bone: meta.bone, axes: meta.axes, up: meta.up, bite: meta.bite, w0: meta.w0, lines } }); const ms = performance.now() - t; total += ms; n++;
  fs.writeFileSync(`${dir}/${tag}.label.u8`, answer.label); fs.writeFileSync(`${dir}/${tag}.json`, JSON.stringify({ origin: answer.origin, size: answer.size, sides: answer.sides, ms: Math.round(ms) })); }
console.log(tag, n, 'scans, mean', Math.round(total / Math.max(1, n)), 'ms each');
