// Drawing a canal the viewer did not find: made to happen here by telling one side it has none.
const { chromium } = require('playwright'); const S = '/tmp/claude-0/s/353964238383/scratchpad'; const scan = process.argv[2] || 'N01'; const L = (...a) => console.log(scan, ...a);
(async () => {
  const b = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
  const p = await (await b.newContext({ viewport: { width: 1440, height: 810 }, deviceScaleFactor: 2 })).newPage(); const bad = [];
  p.on('console', (m) => { if (!/GL Driver|GPU stall/.test(m.text())) { bad.push(m.text()); L('[console]', m.text().slice(0, 200)); } }); p.on('pageerror', (e) => { bad.push(e.message); L('[pageerror]', e.message); });
  await p.goto('http://localhost:4173/'); await p.setInputFiles('#pick-folder', S + '/public/' + scan); await p.waitForFunction(() => window.ctv.volume && !window.ctv.loading, null, { timeout: 60000 });
  await p.waitForFunction(() => { const s = window.ctv.viewer.nerve.sides; return s.length && s.every((x) => x.line); }, null, { timeout: 80000 }); const E = (f, a) => p.evaluate(f, a); const tick = (ms = 250) => p.waitForTimeout(ms);
  await p.click('#views [data-view=pano]'); await tick(900);
  // where the true line runs on the page, to click along; then the side is told it has no canal
  const path = await E(() => { const v = window.ctv.viewer, pn = v.panoPane, im = pn.image, s = v.nerve.sides[0]; const r = pn.el.getBoundingClientRect(); const out = []; for (const f of [0, 0.3, 0.6, 1]) { const q = Math.round(s.first + f * (s.last - s.first)); const c = im.fromVoxel([s.points[3 * q], s.points[3 * q + 1], s.points[3 * q + 2]]); const [x, y] = pn.toScreen(c.col * im.mmPerCol, c.row * im.mmPerRow); out.push({ x: r.left + x, y: r.top + y, q, h: s.line[2 * q] }); } s.keep = { first: s.first, last: s.last, line: Array.from(s.line) }; s.state = 'none'; return out; });
  await p.click('.rail-btn[data-tool=nerve]'); await tick(300);
  const bar = () => E(() => ({ text: document.getElementById('nerve-text').textContent, draw: document.getElementById('nerve-draw').hidden ? null : document.getElementById('nerve-draw').textContent, confirm: !document.getElementById('nerve-confirm').hidden }));
  L('one side has no canal:', JSON.stringify(await bar()), '| canals drawn', await E(() => window.ctv.viewer.nerve.lines().filter((l) => l.points).length));
  await p.mouse.click(path[1].x, path[1].y); await tick(400); L('a click on the panoramic before Draw canal is pressed puts down', await E(() => window.ctv.viewer.nerve.sides[0].anchors.length / 4), 'points');
  await p.click('#nerve-draw'); await tick(200); L('Draw canal pressed:', JSON.stringify(await bar()));
  for (const pt of path) { await p.mouse.click(pt.x, pt.y); await tick(500); }
  const got = await E((path) => { const s = window.ctv.viewer.nerve.sides[0]; const kinds = []; for (let a = 0; a < s.anchors.length; a += 4) kinds.push(s.anchors[a + 3]); let worst = 0; for (let q = s.first; q <= s.last; q++) worst = Math.max(worst, Math.hypot(s.line[2 * q] - s.keep.line[2 * q], s.line[2 * q + 1] - s.keep.line[2 * q + 1]) * 0.3); return { state: s.state, drawn: s.drawn, points: s.anchors.length / 4, kinds, first: s.first, last: s.last, was: [s.keep.first, s.keep.last], worstFromTheViewersOwnLineMm: +worst.toFixed(1) }; }, path);
  L('four clicks along the canal, front to back:', JSON.stringify(got));
  await p.mouse.move(700, 790); await tick(200); await p.screenshot({ path: `${S}/shots/nerve-tool-4-drawn.png` });
  await p.click('#nerve-confirm'); await tick(300); L('Confirm:', JSON.stringify(await E(() => window.ctv.viewer.nerve.status)), '| messages in the console:', bad.length);
  await b.close();
})();
