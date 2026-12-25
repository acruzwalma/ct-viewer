// How long the panoramic takes from the moment the scan is in, old build against new, turn about.
const { chromium } = require('playwright'); const S = '/tmp/claude-0/s/353964238383/scratchpad';
(async () => { const b = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] }); const res = { old: [], new: [] };
  for (let run = 0; run < 4; run++) for (const [tag, url] of [['old', 'http://localhost:4176/'], ['new', 'http://localhost:4173/']]) { const p = await (await b.newContext({ viewport: { width: 1280, height: 720 } })).newPage(); await p.goto(url); await p.setInputFiles('#pick-folder', S + '/public/' + (process.argv[2] || 'N09'));
    await p.waitForFunction(() => window.ctv.volume && !window.ctv.loading, null, { timeout: 90000, polling: 20 }); const t0 = Date.now(); await p.waitForFunction(() => window.ctv.viewer.pano, null, { timeout: 90000, polling: 20 }); res[tag].push(Date.now() - t0); await p.context().close(); }
  console.log(process.argv[2] || 'N09', 'panoramic ready after the scan is in, ms: old', JSON.stringify(res.old), 'new', JSON.stringify(res.new)); await b.close(); })();
