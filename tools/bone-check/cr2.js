// The crest finder as built into the viewer, on the clinicians' sites: the implant's top on the true crest and 1 and 2 mm under it.
const { chromium } = require('playwright'); const fs = require('fs'); const S = '/tmp/claude-0/s/353964238383/scratchpad'; const tag = process.env.TAG || 'v';
(async () => { const b = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
  for (const scan of process.argv.slice(2)) { const sf = `${S}/tfc/${scan}.sites.json`; const of = `${S}/tfc/${scan}.${tag}.json`; if (!fs.existsSync(sf) || fs.existsSync(of)) continue; const meta = JSON.parse(fs.readFileSync(sf, 'utf8')); if (!meta.sites.length) { fs.writeFileSync(of, '[]'); continue; }
    const p = await (await b.newContext({ viewport: { width: 1280, height: 720 } })).newPage(); p.on('pageerror', (e) => console.log('[pageerror]', e.message));
    try { await p.goto('http://localhost:4173/'); await p.setInputFiles('#pick-folder', S + '/tf2/dicom/' + scan); await p.waitForFunction(() => window.ctv.volume && !window.ctv.loading && window.ctv.viewer.vol3d, null, { timeout: 80000 });
      const out = await p.evaluate((meta) => { const v = window.ctv.viewer, sp = v.vol.spacing; return meta.sites.map((s) => [0, 1, 2].map((under) => { const top = [s.i * sp[0], s.j * sp[1], s.crestK * sp[2] + s.dirK * under]; const c = v.crestOn(top, [0, 0, s.dirK]); return c ? { e: +(under + c.t).toFixed(2), fromTop: c.fromTop, check: c.check } : null; })); }, meta);
      fs.writeFileSync(of, JSON.stringify(out)); console.log(scan, out.length); } catch (e) { console.log(scan, 'FAILED', String(e).slice(0, 120)); }
    await p.context().close(); }
  await b.close(); })();
