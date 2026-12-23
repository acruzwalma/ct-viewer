// Crest finders against the clinicians' mandible: for each toothless site, where each method puts the crest on an upright line, less where the clinicians' outline ends.
const { chromium } = require('playwright'); const fs = require('fs'); const S = '/tmp/claude-0/s/353964238383/scratchpad'; const tag = process.env.TAG || 'a';
(async () => { const b = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
  for (const scan of process.argv.slice(2)) { const sf = `${S}/tfc/${scan}.sites.json`; const of = `${S}/tfc/${scan}.${tag}.json`; if (!fs.existsSync(sf) || fs.existsSync(of)) continue; const meta = JSON.parse(fs.readFileSync(sf, 'utf8')); if (!meta.sites.length) { fs.writeFileSync(of, '[]'); continue; }
    const p = await (await b.newContext({ viewport: { width: 1280, height: 720 } })).newPage(); p.on('pageerror', (e) => console.log('[pageerror]', e.message));
    try { await p.goto('http://localhost:4173/'); await p.setInputFiles('#pick-folder', S + '/tf2/dicom/' + scan); await p.waitForFunction(() => window.ctv.volume && !window.ctv.loading && window.ctv.viewer.vol3d && window.ctv.viewer.pane3d.jaws.ready, null, { timeout: 80000 });
      const out = await p.evaluate((meta) => { const v = window.ctv.viewer, vol = v.vol, sp = vol.spacing, [ni, nj, nk] = vol.dims, d = vol.data; const c = v.vol3d, part = v.pane3d.jaws.part, [mi, mj, mk] = c.dims, f = Math.round(ni / mi); const level = Math.round(c.levels.bone * 4096 - 1024), skin = Math.round(c.levels.skin * 4096 - 1024);
        if (meta.dims[0] !== ni || meta.dims[2] !== nk) return { error: 'dims ' + vol.dims + ' vs ' + meta.dims };
        const at = (x, y, z) => { const fx = x / sp[0], fy = y / sp[1], fz = z / sp[2]; if (fx < 0 || fy < 0 || fz < 0 || fx > ni - 1 || fy > nj - 1 || fz > nk - 1) return -32768; const i = Math.min(ni - 2, Math.floor(fx)), j = Math.min(nj - 2, Math.floor(fy)), k = Math.min(nk - 2, Math.floor(fz)), a = fx - i, bb = fy - j, cc = fz - k, o = i + ni * (j + nj * k), s = ni * nj; return ((d[o] * (1 - a) + d[o + 1] * a) * (1 - bb) + (d[o + ni] * (1 - a) + d[o + ni + 1] * a) * bb) * (1 - cc) + ((d[o + s] * (1 - a) + d[o + s + 1] * a) * (1 - bb) + (d[o + s + ni] * (1 - a) + d[o + s + ni + 1] * a) * bb) * cc; };
        const res = [];
        for (const site of meta.sites) { const x = site.i * sp[0], y = site.j * sp[1], zc = site.crestK * sp[2];
          // along the line, t grows downwards from the true crest (t = 0): values every 0.1 mm from 14 mm above to 14 mm below
          const val = [], low = []; for (let q = 0; q <= 280; q++) { const z = zc + site.dirK * (q - 140) * 0.1; const r = 0.5; val.push((at(x, y, z) * 2 + at(x + r, y, z) + at(x - r, y, z) + at(x, y + r, z) + at(x, y - r, z)) / 6); const ci = Math.floor((x / sp[0] + 0.5) / f), cj = Math.floor((y / sp[1] + 0.5) / f), ck = Math.floor((z / sp[2] + 0.5) / f); low.push(ci >= 0 && cj >= 0 && ck >= 0 && ci < mi && cj < mj && ck < mk ? part[ci + mi * (cj + mj * ck)] : 0); }
          res.push({ ...site, val: val.map(Math.round), low }); }
        // the scan's soft tissue: the middle value of what lies between its air/tissue and tissue/bone levels, from the reduced copy
        const lo = Math.round(c.levels.skin * 255), hi = Math.round(c.levels.bone * 255), hist = new Float64Array(256); for (let q = 0; q < c.data.length; q += 7) hist[c.data[q]]++; let n = 0; for (let b2 = lo; b2 < hi; b2++) n += hist[b2]; let acc = 0, med = lo; for (let b2 = lo; b2 < hi; b2++) { acc += hist[b2]; if (acc >= n / 2) { med = b2; break; } }
        return { level, skin, soft: Math.round((med / 255) * 4096 - 1024), f, mm: sp, sites: res }; }, meta);
      fs.writeFileSync(of, JSON.stringify(out)); console.log(scan, out.error || `${out.sites.length} sites, bone level ${out.level}`); } catch (e) { console.log(scan, 'FAILED', String(e).slice(0, 120)); }
    await p.context().close(); }
  await b.close(); })();
