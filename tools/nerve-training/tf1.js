// Open converted ToothFairy2 cases in the viewer, wait for the canals, and save the traced lines (in scan voxels) with a panoramic picture.
const { chromium } = require('playwright'); const fs = require('fs'); const S = '/tmp/claude-0/s/353964238383/scratchpad';
(async () => { const b = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
  for (const scan of process.argv.slice(2)) { const p = await (await b.newContext({ viewport: { width: 1440, height: 810 } })).newPage(); p.on('pageerror', (e) => console.log(scan, '[pageerror]', e.message));
    try { await p.goto('http://localhost:4173/'); await p.setInputFiles('#pick-folder', S + '/tf2/dicom/' + scan); await p.waitForFunction(() => window.ctv.volume && !window.ctv.loading, null, { timeout: 60000 });
      await p.waitForFunction(() => { const n = window.ctv.viewer.nerve; return n.sides.length && n.sides.every((x) => x.line); }, null, { timeout: 70000 });
      const out = await p.evaluate(() => { const v = window.ctv.viewer, n = v.nerve; return { dims: Array.from(window.ctv.volume.dims), spacing: Array.from(window.ctv.volume.spacing), sides: n.sides.map((s) => ({ state: s.state, first: s.first, last: s.last, line: Array.from(s.line), kind: s.kind ? Array.from(s.kind) : null, foramen: s.foramen ? Array.from(s.foramen) : null, cheek: s.cheek, points: Array.from(s.points).map((x) => +x.toFixed(2)) })) }; });
      fs.writeFileSync(`${S}/tf2/${process.env.OUT || 'trace'}/${scan}.json`, JSON.stringify(out));
      if (process.env.SHOT) { await p.click('#views [data-view=pano]'); await p.waitForTimeout(1200); await p.screenshot({ path: `${S}/tf2/${process.env.OUT || 'trace'}/${scan}.png` }); }
      console.log(scan, 'dims', out.dims.join('x'), out.sides.map((s) => `${s.state} ${s.first}-${s.last}${s.foramen ? ' foramen' : ''}`).join(' | '));
    } catch (e) { console.log(scan, 'FAILED', e.message.slice(0, 160)); }
    await p.context().close(); }
  await b.close(); })();
