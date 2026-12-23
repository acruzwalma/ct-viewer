// The Nerve button: first click opens both canals; then it is a menu (canals on or off, one side to be changed); changes only in the panoramic view.
const { chromium } = require('playwright'); const S = '/tmp/claude-0/s/353964238383/scratchpad'; const scan = process.argv[2] || 'K09'; const L = (...a) => console.log(...a);
(async () => {
  const b = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
  const p = await (await b.newContext({ viewport: { width: 1440, height: 810 }, deviceScaleFactor: 2 })).newPage(); const bad = []; p.on('pageerror', (e) => { bad.push(e.message); L('[pageerror]', e.message); });
  await p.goto(process.argv[3] || 'http://localhost:4173/'); await p.setInputFiles('#pick-folder', S + '/public/' + scan); await p.waitForFunction(() => window.ctv.volume && !window.ctv.loading, null, { timeout: 60000 });
  await p.waitForFunction(() => { const s = window.ctv.viewer.nerve.sides; return s.length && s.every((x) => x.line) && window.ctv.viewer.vol3d; }, null, { timeout: 90000 }); const E = (f, a) => p.evaluate(f, a); const tick = (ms = 300) => p.waitForTimeout(ms);
  const st = () => E(() => { const v = window.ctv.viewer, n = v.nerve.status; return { view: v.viewMode(), tool: v.tool, opened: n.opened, shown: n.shown, sides: n.sides.map((x) => `${x.name}:${x.has ? (x.confirmed ? 'confirmed' : 'amber') : 'none'}${x.editing ? '+editing' : ''}`), lines: v.nerve.lines().map((l) => `${l.confirmed ? 'green' : 'amber'}/${l.handles.length}`), menu: !document.getElementById('nerve-menu').hidden, items: Array.from(document.querySelectorAll('#nerve-menu button')).filter((x) => !x.hidden).map((x) => x.textContent.trim() + (x.getAttribute('aria-checked') ? `[${x.getAttribute('aria-checked')}]` : '')), bar: !document.getElementById('nerve-bar').hidden, hasCaret: document.querySelector('.rail-btn[data-tool=nerve]').classList.contains('has-menu') }; });
  const gap = () => E(() => { const v = window.ctv.viewer, n = v.nerve, sp = v.vol.spacing, w = v.jawWhere(); return n.sides.map((s) => { const q = Math.round((s.first + s.last) / 2); const c = [s.points[3 * q] * sp[0], s.points[3 * q + 1] * sp[1], s.points[3 * q + 2] * sp[2]]; const save = n.sides; const g = n.forImplant([c[0], c[1], c[2] + w.up * 14], [0, 0, -w.up], 10, () => 2); return g ? +g.mm.toFixed(1) : null; }); });
  const nb = '.rail-btn[data-tool=nerve]';
  // 1 first click from the Slices view: goes to the panoramic and opens both
  await p.click(nb); await tick(900); L('1 first click, from Slices:', JSON.stringify(await st()));
  await p.click('#nerve-confirm'); await tick(400); L('2 Confirm:', JSON.stringify(await st()), '| distances', JSON.stringify(await gap()));
  // 3 second click: a menu
  await p.click(nb); await tick(300); const m = await st(); L('3 Nerve again: menu open', m.menu, '| items', JSON.stringify(m.items), '| tool', m.tool, '| caret on the button', m.hasCaret); await p.screenshot({ path: `${S}/shots/nerve-menu-1.png` });
  // 4 edit the right canal only
  await p.click('#nerve-edit-right'); await tick(400); L('4 Edit right canal:', JSON.stringify(await st()), '| distances (right, left side order as sides):', JSON.stringify(await gap()), '| bar:', JSON.stringify(await p.$eval('#nerve-text', (e) => e.textContent.slice(0, 40)))); await p.mouse.move(700, 795); await tick(200); await p.screenshot({ path: `${S}/shots/nerve-menu-2.png` });
  // dragging the other (green) canal does nothing; dragging this one does
  const at = (side, f) => E(([side, f]) => { const v = window.ctv.viewer, pn = v.panoPane, im = pn.image, n = v.nerve, sd = n.sides[side]; const s = Math.round(sd.first + f * (sd.last - sd.first)); const q = im.fromVoxel(n.place(sd, s, sd.line[2 * s], sd.line[2 * s + 1])); const [x, y] = pn.toScreen(q.col * im.mmPerCol, q.row * im.mmPerRow); const r = pn.el.getBoundingClientRect(); return { x: r.left + x, y: r.top + y }; }, [side, f]);
  const drag = async (from, dx, dy) => { await p.mouse.move(from.x, from.y); await p.mouse.down(); await p.mouse.move(from.x + dx, from.y + dy, { steps: 5 }); await tick(250); await p.mouse.up(); await tick(450); };
  const idx = await E(() => ({ right: window.ctv.viewer.nerve.indexOf('right'), left: window.ctv.viewer.nerve.indexOf('left') })); const pts = () => E(() => window.ctv.viewer.nerve.sides.map((s) => s.anchors.length / 4));
  await drag(await at(idx.left, 0.4), 0, -14); const p1 = await pts(); await drag(await at(idx.right, 0.4), 0, -14); const p2 = await pts(); L('5 dragged the left (green) canal: points', JSON.stringify(p1), '| then the right (amber) one:', JSON.stringify(p2), '(sides in the order', JSON.stringify(idx), ')');
  // 6 leaving the panoramic view puts the tool down; the change stays, unconfirmed
  await p.click('#views [data-view=slices]'); await tick(600); const s6 = await st(); L('6 clicked Slices while editing:', JSON.stringify(s6), '| points kept', JSON.stringify(await pts()), '| distances', JSON.stringify(await gap()));
  // in Slices a press on the canal changes nothing
  // 7 the menu from Slices: Edit right canal goes back to the panoramic
  await p.click(nb); await tick(300); L('7 menu from Slices:', JSON.stringify((await st()).items)); await p.click('#nerve-edit-right'); await tick(900); L('  Edit right canal:', JSON.stringify(await st())); await p.click('#nerve-confirm'); await tick(400); L('  Confirm:', JSON.stringify((await st()).sides), '| distances', JSON.stringify(await gap()));
  // 8 3D: canals cannot be changed; menu toggles them off and on
  await p.click('#views [data-view=three]'); await tick(900); await p.click(nb); await tick(300); await p.click('#nerve-show'); await tick(300); const off = await st(); L('8 in 3D, Show nerve canals clicked:', JSON.stringify({ shown: off.shown, lines: off.lines, view: off.view }), '| distances', JSON.stringify(await gap()));
  await p.click(nb); await tick(300); L('  menu now:', JSON.stringify((await st()).items)); await p.click('#nerve-show'); await tick(300); const on = await st(); L('  clicked again:', JSON.stringify({ shown: on.shown, lines: on.lines }), '| distances', JSON.stringify(await gap()));
  // 9 switching off while editing puts the tool down
  await p.click('#views [data-view=pano]'); await tick(800); await p.click(nb); await tick(200); await p.click('#nerve-edit-left'); await tick(400); await p.click(nb); await tick(200); await p.click('#nerve-show'); await tick(300); const s9 = await st(); L('9 editing left, then canals switched off:', JSON.stringify({ tool: s9.tool, shown: s9.shown, sides: s9.sides }));
  // a press outside closes the menu
  await p.click(nb); await tick(200); await p.mouse.click(700, 400); await tick(200); L('10 press elsewhere: menu open', (await st()).menu, '| page errors:', bad.length, '| notices:', JSON.stringify(await E(() => document.getElementById('notices').innerText)));
  await b.close();
})();
