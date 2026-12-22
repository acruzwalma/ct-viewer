// Runs the viewer's own nerve worker (its source file) on a saved block, outside the browser, and saves what it answers.
import fs from 'node:fs'; import { performance } from 'node:perf_hooks';
const S = '/tmp/claude-0/s/353964238383/scratchpad'; let answer = null; globalThis.self = { postMessage: (m) => { answer = m; } };
const src = fs.readFileSync('/home/user/ct-viewer/src/viewer/nerve.worker.ts', 'utf8').replace("from './nerve.nets'", `from '${process.env.NETS || '/home/user/ct-viewer/src/viewer/nerve.nets.ts'}'`); fs.writeFileSync(S + '/tf2/worker.run.ts', src);
await import(S + '/tf2/worker.run.ts'); const out = {};
for (const name of process.argv.slice(2)) { const meta = JSON.parse(fs.readFileSync(`${S}/tf2/raw/${name}.json`, 'utf8')); const values = new Float32Array(new Int16Array(fs.readFileSync(`${S}/tf2/raw/${name}.i16`).buffer.slice(0))); const jaw = new Uint8Array(fs.readFileSync(`${S}/tf2/raw/${name}.u8`));
  const t = performance.now(); globalThis.self.onmessage({ data: { type: 'block', side: 0, ns: meta.ns, nh: meta.nh, nd: meta.nd, step: 0.3, values, jaw, bone: meta.bone, from: meta.from, cheek: meta.cheek, floor: meta.floor, anchors: [] } });
  out[name] = { ms: Math.round(performance.now() - t), first: answer.first, last: answer.last, foramen: answer.foramen, line: Array.from(answer.line), clear: Array.from(answer.clear) }; console.log(name, out[name].ms, 'ms', 'first', answer.first, 'last', answer.last, 'foramen', JSON.stringify(answer.foramen)); }
fs.writeFileSync(S + '/tf2/nrun.json', JSON.stringify(out));
