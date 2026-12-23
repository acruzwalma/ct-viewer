// Bone height: the switch, the values, Edit (the view along the implant with two marks), sliding a mark, Reset, print.
const { chromium } = require('playwright'); const S = '/tmp/claude-0/s/353964238383/scratchpad'; const L = (...a) => console.log(...a); const scan = process.argv[2] || 'K09';
(async () => {
  const b = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
  const p = await (await b.newContext({ viewport: { width: 1440, height: 810 }, deviceScaleFactor: 2 })).newPage(); const bad = []; p.on('pageerror', (e) => { bad.push(e.message); L('[pageerror]', e.message); });
  await p.addInitScript(() => { window.print = () => {}; });
  await p.goto('http://localhost:4173/'); await p.setInputFiles('#pick-folder', S + '/public/' + scan); await p.waitForFunction(() => window.ctv.volume && !window.ctv.loading && window.ctv.viewer.pano && window.ctv.viewer.sinus.found != null && window.ctv.viewer.vol3d, null, { timeout: 90000 });
  await p.waitForFunction(() => { const s = window.ctv.viewer.nerve.sides; return s.length && s.every((x) => x.line); }, null, { timeout: 90000 }); const tick = (ms = 300) => p.waitForTimeout(ms);
  await p.click('#views [data-view=pano]'); await tick(900);
  const at = (fx, fy) => p.evaluate(([fx, fy]) => { const pn = window.ctv.viewer.panoPane, im = pn.image; const [x, y] = pn.toScreen(fx * im.width * im.mmPerCol, fy * im.height * im.mmPerRow); const r = pn.el.getBoundingClientRect(); return { x: r.left + x, y: r.top + y }; }, [fx, fy]);
  // two lower implants over the canals, one in the front of the lower jaw, two upper under the sinuses
  for (const [fx, top, tip] of [[0.30, 0.60, 0.70], [0.70, 0.60, 0.70], [0.5, 0.66, 0.78], [0.33, 0.47, 0.38], [0.67, 0.47, 0.38]]) { await p.click('.rail-btn[data-tool=implant]'); await tick(150); const a = await at(fx, top), c = await at(fx, tip); await p.mouse.click(a.x, a.y); await tick(250); await p.mouse.click(c.x, c.y); await tick(350); }
  const rows = () => p.evaluate(() => Array.from(document.querySelectorAll('.mark-implant')).map((r) => (r.querySelector('.mark-name').placeholder + ': ' + (r.nextElementSibling?.classList.contains('mark-bone') ? r.nextElementSibling.innerText.replace(/\n/g, ' ') : '(no bone line)'))));
  await p.click('#marks'); await tick(300); L('1 switch off:', JSON.stringify(await rows()));
  await p.click('#bone-switch'); await tick(400); L('2 Bone height on, canals not confirmed:', JSON.stringify(await rows()));
  await p.click('.rail-btn[data-tool=nerve]'); await tick(500); await p.click('#nerve-confirm'); await tick(500); await p.click('#marks'); await tick(300); L('3 canals confirmed:', JSON.stringify(await rows()));
  // Edit the first implant's
  await p.click('.mark-group:nth-child(1) .mark-bone button:last-child'); await tick(1500);
  const st = () => p.evaluate(() => { const v = window.ctv.viewer; const im = v.implants.items[0]; const h = v.boneOf(im); return { view: v.viewMode(), along: v.alongImplant, editing: v.boneEdit, crest: +h.crest.toFixed(2), limit: +h.limit.toFixed(2), mm: +h.mm.toFixed(2), edited: h.edited, fromTop: h.fromTop }; });
  const s0 = await st(); L('4 Edit:', JSON.stringify(s0)); await p.mouse.move(700, 795); await p.screenshot({ path: `${S}/shots/bone-edit.png` });
  // slide the crest mark 2 mm towards the tip, with the mouse, in the view along the implant
  const mark = (which, dt) => p.evaluate(([which, dt]) => { const v = window.ctv.viewer, im = v.implants.items[0], h = v.boneOf(im), view = v.cutPane.view(), sp = v.vol.spacing, f = view.frame; const t = h[which] + dt; const P = [0, 1, 2].map((a) => im.top[a] + im.dir[a] * t); const um = f.eu.map((e, a) => e * sp[a]), vm = f.ev.map((e, a) => e * sp[a]); const d = P.map((c, a) => c - f.o[a] * sp[a]); const uu = um.reduce((q, c) => q + c * c, 0), vv = vm.reduce((q, c) => q + c * c, 0); const [x, y] = view.toScreen(d.reduce((q, c, a) => q + c * um[a], 0) / uu, d.reduce((q, c, a) => q + c * vm[a], 0) / vv); const r = v.cutPane.el.getBoundingClientRect(); return { x: r.left + x, y: r.top + y }; }, [which, dt]);
  const a = await mark('crest', 0), c = await mark('crest', 2); await p.mouse.move(a.x + 14, a.y); await tick(150); const cur = await p.evaluate(() => getComputedStyle(document.querySelector('.cut-pane, .pane.cut') || document.body).cursor); await p.mouse.down(); await p.mouse.move(c.x + 14, c.y, { steps: 6 }); await tick(200); await p.mouse.up(); await tick(400);
  const s1 = await st(); L('5 crest mark dragged 2 mm towards the tip:', JSON.stringify(s1), '| crest moved', (s1.crest - s0.crest).toFixed(2), 'mm, height changed', (s1.mm - s0.mm).toFixed(2)); L('  row:', JSON.stringify((await rows())[0]));
  const d0 = await mark('limit', 0), d1 = await mark('limit', -1.5); await p.mouse.move(d0.x - 14, d0.y); await p.mouse.down(); await p.mouse.move(d1.x - 14, d1.y, { steps: 6 }); await tick(200); await p.mouse.up(); await tick(400); const s2 = await st(); L('6 other mark dragged 1.5 mm back:', JSON.stringify(s2));
  await p.screenshot({ path: `${S}/shots/bone-edit2.png` });
  // Done, Reset
  const bar = await p.evaluate(() => ({ shown: !document.getElementById('bone-bar').hidden, text: document.getElementById('bone-text').textContent.slice(0, 70), reset: !document.getElementById('bone-reset').hidden })); L('  bar over the views:', JSON.stringify(bar)); await p.click('#bone-reset'); await tick(400); L('8 Reset (on the bar):', JSON.stringify(await st())); await p.click('#bone-done'); await tick(700); const s3 = await st(); L('7 Done:', JSON.stringify(s3));
  L('  bar hidden', await p.evaluate(() => document.getElementById('bone-bar').hidden), '| cut view open', await p.evaluate(() => window.ctv.viewer.cutOn));
  // an edited line is dropped when the implant is moved
  await p.evaluate(() => { const v = window.ctv.viewer, im = v.implants.items[0]; im.bone = { crest: 1, at: [...im.top, ...im.dir].map((x) => x.toFixed(3)).join(',') }; v.setBoneShown(true); }); const e1 = (await st()).edited; await p.evaluate(() => { const v = window.ctv.viewer, im = v.implants.items[0]; im.top = [im.top[0] + 1, im.top[1], im.top[2]]; v.setBoneShown(true); }); L('9 edited', e1, '-> implant moved 1 mm: edited', (await st()).edited);
  // print
  await p.click('#views [data-view=pano]'); await tick(900); await p.click('.pano-pane .pane-btn-text'); await tick(250); const items = await p.evaluate(() => Array.from(document.querySelectorAll('#print-menu [role=menuitemcheckbox]')).map((x) => `${x.textContent.trim()}[${x.disabled ? 'off' : x.getAttribute('aria-checked')}]`)); await p.click('#print-bone'); await p.click('#print-go'); await tick(300);
  L('10 print menu:', JSON.stringify(items)); L('  box:', JSON.stringify(await p.evaluate(() => Array.from(document.querySelectorAll('.print-implant')).map((x) => x.innerText.replace(/\n/g, ' | ')))));
  L('page errors', bad.length, '| notices', JSON.stringify(await p.evaluate(() => document.getElementById('notices').innerText)));
  await b.close();
})();
