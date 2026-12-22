// The Nerve tool as redesigned: nothing until it is opened; amber with handles; drag on the panoramic and in a cross-section; Confirm; reopen.
const { chromium } = require('playwright'); const S = '/tmp/claude-0/s/353964238383/scratchpad'; const scan = process.argv[2] || 'K09'; const L = (...a) => console.log(scan, ...a);
(async () => {
  const b = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
  const p = await (await b.newContext({ viewport: { width: 1440, height: 810 }, deviceScaleFactor: 2 })).newPage(); const bad = [];
  p.on('console', (m) => { if (!/GL Driver|GPU stall/.test(m.text())) { bad.push(m.text()); L('[console]', m.text().slice(0, 200)); } }); p.on('pageerror', (e) => { bad.push(e.message); L('[pageerror]', e.message); });
  await p.goto(process.argv[3] || 'http://localhost:4173/'); await p.setInputFiles('#pick-folder', S + '/public/' + scan);
  await p.waitForFunction(() => window.ctv.volume && !window.ctv.loading, null, { timeout: 60000 });
  await p.waitForFunction(() => { const s = window.ctv.viewer.nerve.sides; return s.length && s.every((x) => x.line); }, null, { timeout: 80000 }); const E = (f, a) => p.evaluate(f, a); const tick = (ms = 250) => p.waitForTimeout(ms);
  await p.click('#views [data-view=pano]'); await tick(900);
  const gapNow = () => E(() => { const v = window.ctv.viewer, n = v.nerve, s = n.sides[0], sp = v.vol.spacing, w = v.jawWhere(); const q = Math.round((s.first + s.last) / 2); const c = [s.points[3 * q] * sp[0], s.points[3 * q + 1] * sp[1], s.points[3 * q + 2] * sp[2]]; const g = n.forImplant([c[0], c[1], c[2] + w.up * 14], [0, 0, -w.up], 10, () => 2); return g ? +g.mm.toFixed(2) : null; });
  const state = () => E(() => { const n = window.ctv.viewer.nerve; return { tool: window.ctv.viewer.tool, lines: n.lines().map((l) => ({ line: !!l.points, confirmed: l.confirmed, handles: l.handles.length })), status: n.status, barShown: !document.getElementById('nerve-bar').hidden, confirmBtn: !document.getElementById('nerve-confirm').hidden, backBtn: !document.getElementById('nerve-clear').hidden }; });
  L('1 before the Nerve button:', JSON.stringify(await state()), '| implant-to-nerve distance:', await gapNow());
  await p.click('.rail-btn[data-tool=nerve]'); await tick(300);
  L('2 Nerve clicked:', JSON.stringify(await state()), '| distance:', await gapNow(), '| bar:', JSON.stringify(await p.$eval('#nerve-text', (e) => e.textContent)));
  await p.mouse.move(700, 790); await tick(200); await p.screenshot({ path: `${S}/shots/nerve-tool-1-amber.png` });
  // where a handle is on the page
  const handle = (id, k) => E(([id, k]) => { const v = window.ctv.viewer, pn = v.panoPane, im = pn.image, l = v.nerve.lines().find((x) => x.id === id); const q = im.fromVoxel(l.handles[k]); const [x, y] = pn.toScreen(q.col * im.mmPerCol, q.row * im.mmPerRow); const r = pn.el.getBoundingClientRect(); return { x: r.left + x, y: r.top + y }; }, [id, k]);
  const drag = async (from, dx, dy) => { await p.mouse.move(from.x, from.y); await p.mouse.down(); await p.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 4 }); await p.mouse.move(from.x + dx, from.y + dy, { steps: 4 }); await tick(350); await p.mouse.up(); await tick(500); };
  const side = (i) => E((i) => { const s = window.ctv.viewer.nerve.sides[i]; return { first: s.first, last: s.last, anchors: Array.from(s.anchors).map((x) => +x.toFixed(1)), state: s.state }; }, i);
  // 3: a middle handle (the list is: front end, back end, three between) dragged 24 px up
  const before = await E(() => { const s = window.ctv.viewer.nerve.sides[0]; const q = Math.round(s.first + 0.5 * (s.last - s.first)); return { q, h: s.line[2 * q] }; }); const mid = await handle(0, 3); const pxPerMm = await E(() => window.ctv.viewer.panoPane.scale());
  await drag(mid, 0, -24); const s3 = await side(0); const after = await E((q) => { const s = window.ctv.viewer.nerve.sides[0]; return s.line[2 * q]; }, before.q);
  L(`3 middle handle dragged 24 px up on the panoramic (${(24 / pxPerMm).toFixed(1)} mm): line there rose ${((after - before.h) * 0.3).toFixed(1)} mm | the user's points now`, JSON.stringify(s3.anchors), '(depth -1: left to the detector) | status', JSON.stringify((await state()).status));
  // 4: the front end dragged back along the canal by 40 px
  const f0 = await side(0); const front = await handle(0, (await E(() => { const v = window.ctv.viewer; const hs = v.nerve.handles(v.nerve.sides[0]); return hs.findIndex((h) => h.kind === 1); })));
  const toward = await E(() => { const v = window.ctv.viewer, pn = v.panoPane, im = pn.image, s = v.nerve.sides[0]; const at = (q) => { const c = im.fromVoxel([s.points[3 * q], s.points[3 * q + 1], s.points[3 * q + 2]]); return pn.toScreen(c.col * im.mmPerCol, c.row * im.mmPerRow); }; const a = at(s.first), b = at(s.first + 40); const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; });
  await drag(front, toward[0] * 40, toward[1] * 40); const f1 = await side(0);
  L(`4 front end dragged 40 px back along the canal (${(40 / pxPerMm).toFixed(1)} mm): canal now starts ${((f1.first - f0.first) * 0.3).toFixed(1)} mm further back | points`, JSON.stringify(f1.anchors));
  await p.mouse.move(700, 790); await tick(200); await p.screenshot({ path: `${S}/shots/nerve-tool-2-edited.png` });
  // 5: Back to proposal
  await p.click('#nerve-clear'); await tick(700); const s5 = await side(0); L('5 Back to proposal: points', JSON.stringify(s5.anchors), '| first', s5.first, 'was', f0.first, '| back button shown:', (await state()).backBtn);
  // 6: the ring in a cross-section dragged 15 px towards one side
  const ring = await E(() => { const v = window.ctv.viewer, n = v.nerve, s = n.sides[1]; const q = Math.round(s.first + 0.4 * (s.last - s.first)); const target = [s.points[3 * q], s.points[3 * q + 1], s.points[3 * q + 2]]; v.moveCross(target); return { q, target, d: s.line[2 * q + 1], h: s.line[2 * q] }; }); await tick(900);
  const at = await E((voxel) => { const v = window.ctv.viewer, sec = v.sectionPane; let best = null; for (const c of sec.cells) { const view = sec.view(c); const a = v.nerve.seen(view).at(voxel, 0); if (!best || Math.abs(a[2]) < best.off) { const [x, y] = view.toScreen(a[0], a[1]); best = { off: Math.abs(a[2]), x: 68 + view.left + x, y: 44 + view.top + y }; } } return best; }, ring.target);
  await drag(at, 15, -9); const s6 = await side(1); const moved = await E((q) => { const s = window.ctv.viewer.nerve.sides[1]; let best = null; for (let a = 0; a < s.anchors.length; a += 4) { const e = Math.round(s.anchors[a]); if (!best || Math.abs(e - q) < Math.abs(best.e - q)) best = { e, h: s.line[2 * e], d: s.line[2 * e + 1], ah: s.anchors[a + 1], ad: s.anchors[a + 2] }; } return best; }, ring.q);
  L('6 ring dragged in a cross-section (15 px across, 9 px up):', JSON.stringify(s6.anchors), '| line at that step now h,d', moved && [moved.h, moved.d], 'was', [ring.h, ring.d], '| line passes the point within', moved && (Math.hypot(moved.h - moved.ah, moved.d - moved.ad) * 0.3).toFixed(2), 'mm');
  // 7: Confirm
  await p.click('#nerve-confirm'); await tick(400); L('7 Confirm:', JSON.stringify(await state()), '| distance:', await gapNow());
  await p.mouse.move(700, 790); await tick(200); await p.screenshot({ path: `${S}/shots/nerve-tool-3-green.png` });
  // locked: a drag where a handle was does not move the canal
  const lockedBefore = await side(0); await drag(mid, 0, -24); const lockedAfter = await side(0); L('8 dragging where a handle was, after Confirm: points', JSON.stringify(lockedAfter.anchors), '| canal unchanged:', JSON.stringify(lockedBefore) === JSON.stringify(lockedAfter));
  await p.click('.rail-btn[data-tool=nerve]'); await tick(300); const s9 = await state(); L('9 Nerve again:', JSON.stringify(s9.status), '| handles', s9.lines.map((l) => l.handles), '| distance:', await gapNow(), '| the cross-section change kept:', (await side(1)).anchors.length / 4, 'point');
  await p.click('.rail-btn[data-tool=crosshair]'); await tick(300); const s10 = await state(); L('10 left without confirming:', JSON.stringify(s10.lines), '| confirmed', s10.status.confirmed, '| distance:', await gapNow());
  await p.click('.rail-btn[data-tool=nerve]'); await tick(200); await p.click('#nerve-confirm'); await tick(300);
  const t = await E(() => { const v = window.ctv.viewer; const ts = []; for (let i = 0; i < 40; i++) { const t0 = performance.now(); v.frame(); ts.push(performance.now() - t0); } ts.sort((a, b) => a - b); return [ts[20].toFixed(2), ts[39].toFixed(2)]; }); L('redraw of the panoramic view with both canals confirmed: typical', t[0], 'ms, slowest', t[1], 'ms');
  await E(() => window.ctv.viewer.setSinusShown(false)); await tick(200); L('switched off in the View menu: canals drawn', (await state()).lines.length, '| messages in the console:', bad.length);
  await b.close();
})();
