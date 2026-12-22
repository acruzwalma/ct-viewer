// One case in the viewer: capture exactly what the nerve tracer's worker is given for each side (the straightened block and the jaw mask),
// where every sample of it lies in the scan, and the line the present tracer draws.
const { chromium } = require('playwright'); const fs = require('fs'); const S = '/tmp/claude-0/s/353964238383/scratchpad';
(async () => { const scan = process.argv[2]; const b = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
  const p = await (await b.newContext({ viewport: { width: 1280, height: 720 } })).newPage(); p.on('pageerror', (e) => console.log(scan, '[pageerror]', e.message));
  await p.addInitScript(() => { const post = Worker.prototype.postMessage; window.__blocks = [];
    Worker.prototype.postMessage = function (m, ...rest) { try { if (m && m.type === 'block' && m.values && m.jaw) { const v = new Int16Array(m.values.length); for (let i = 0; i < v.length; i++) v[i] = Math.max(-32768, Math.min(32767, Math.round(m.values[i]))); window.__blocks.push({ side: m.side, ns: m.ns, nh: m.nh, nd: m.nd, step: m.step, bone: m.bone, from: m.from, cheek: m.cheek, floor: m.floor, values: v, jaw: new Uint8Array(m.jaw) }); } } catch (e) {} return post.call(this, m, ...rest); }; });
  let code = 1;
  try { await p.goto('http://localhost:4174/'); await p.setInputFiles('#pick-folder', S + '/tf2/dicom/' + scan); await p.waitForFunction(() => window.ctv.volume && !window.ctv.loading, null, { timeout: 70000 });
    await p.waitForFunction(() => { const n = window.ctv.viewer.nerve; return n.sides.length && n.sides.every((x) => x.line); }, null, { timeout: 80000 });
    const n = await p.evaluate(() => window.ctv.viewer.nerve.sides.length); const meta = { dims: null, spacing: null, sides: [] };
    for (let si = 0; si < n; si++) { const r = await p.evaluate((si) => { const v = window.ctv.viewer, n = v.nerve, s = n.sides[si]; const blk = window.__blocks.filter((x) => x.side === si).pop(); if (!blk) return null;
        const geo = new Float32Array(s.ns * s.nh * 6); let l = 0; for (let i = 0; i < s.ns; i++) for (let h = 0; h < s.nh; h++) { const a = n.place(s, i, h, 0), c = n.place(s, i, h, s.nd - 1); geo[l++] = a[0]; geo[l++] = a[1]; geo[l++] = a[2]; geo[l++] = c[0]; geo[l++] = c[1]; geo[l++] = c[2]; }
        const b64 = (arr) => { const u = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength); let bin = ''; for (let q = 0; q < u.length; q += 32768) bin += String.fromCharCode.apply(null, u.subarray(q, q + 32768)); return btoa(bin); };
        const jaw = new Uint8Array(Math.ceil(blk.jaw.length / 8)); for (let i = 0; i < blk.jaw.length; i++) if (blk.jaw[i]) jaw[i >> 3] |= 128 >> (i & 7);
        return { meta: { ns: blk.ns, nh: blk.nh, nd: blk.nd, step: blk.step, bone: blk.bone, from: blk.from, cheek: blk.cheek, floor: blk.floor, state: s.state, first: s.first, last: s.last, foramen: !!s.foramen, line: Array.from(s.line), dims: Array.from(window.ctv.volume.dims), spacing: Array.from(window.ctv.volume.spacing) }, values: b64(blk.values), jaw: b64(jaw), geo: b64(geo) }; }, si);
      if (!r) throw new Error('no block captured for side ' + si);
      meta.dims = r.meta.dims; meta.spacing = r.meta.spacing; meta.sides.push(r.meta);
      for (const [k, ext] of [['values', 'i16'], ['jaw', 'u8'], ['geo', 'f32']]) fs.writeFileSync(`${S}/tf2/cap/${scan}.s${si}.${ext}`, Buffer.from(r[k], 'base64')); }
    fs.writeFileSync(`${S}/tf2/cap/${scan}.json`, JSON.stringify(meta)); code = 0;
  } catch (e) { console.log(scan, 'FAILED', e.message.slice(0, 140)); }
  await b.close(); process.exit(code); })();
