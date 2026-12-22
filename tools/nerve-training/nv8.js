// Correcting a canal by hand: what the pointer shows, reusing points, removing, undoing, the ends, steep points, redrawing one side.
const { chromium } = require('playwright'); const S = '/tmp/claude-0/s/353964238383/scratchpad'; const scan = process.argv[2] || 'K09'; const L = (...a) => console.log(...a);
(async () => {
  const b = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
  const p = await (await b.newContext({ viewport: { width: 1440, height: 810 }, deviceScaleFactor: 2 })).newPage(); const bad = []; p.on('pageerror', (e) => { bad.push(e.message); L('[pageerror]', e.message); });
  await p.goto('http://localhost:4173/'); await p.setInputFiles('#pick-folder', S + '/public/' + scan); await p.waitForFunction(() => window.ctv.volume && !window.ctv.loading, null, { timeout: 60000 });
  await p.waitForFunction(() => { const s = window.ctv.viewer.nerve.sides; return s.length && s.every((x) => x.line); }, null, { timeout: 80000 }); const E = (f, a) => p.evaluate(f, a); const tick = (ms = 300) => p.waitForTimeout(ms);
  await p.click('#views [data-view=pano]'); await tick(900); await p.click('.rail-btn[data-tool=nerve]'); await tick(300);
  // a step of a side's line, on the page
  const at = (side, s, dh = 0) => E(([side, s, dh]) => { const v = window.ctv.viewer, pn = v.panoPane, im = pn.image, n = v.nerve, sd = n.sides[side]; const q = im.fromVoxel(n.place(sd, s, sd.line[2 * s] + dh, sd.line[2 * s + 1])); const [x, y] = pn.toScreen(q.col * im.mmPerCol, q.row * im.mmPerRow); const r = pn.el.getBoundingClientRect(); return { x: r.left + x, y: r.top + y }; }, [side, s, dh]);
  const side = (i) => E((i) => { const s = window.ctv.viewer.nerve.sides[i]; const pts = []; for (let q = 0; q < s.anchors.length; q += 4) pts.push([Math.round(s.anchors[q]), +s.anchors[q + 1].toFixed(1), +s.anchors[q + 2].toFixed(1), s.anchors[q + 3]]); return { first: s.first, last: s.last, state: s.state, drawn: s.drawn, pts }; }, i);
  const look = () => E(() => { const v = window.ctv.viewer; const l = v.nerve.lines(); return { cursor: v.panoPane.el.style.cursor, hot: l.flatMap((x) => x.handles.filter((h) => h.hot).map((h) => (h.end ? 'end' : 'point'))), ghost: l.some((x) => x.ghost) }; });
  const s0 = await side(0); const mid = Math.round((s0.first + s0.last) / 2);
  // 1 what the pointer shows
  const ends = await E(() => window.ctv.viewer.nerve.lines()[0].handles.map((h) => h.end)); const onMid = await at(0, mid); await p.mouse.move(onMid.x, onMid.y); await tick(150); const overHandle = await look();
  const between = await at(0, mid + 25); await p.mouse.move(between.x, between.y); await tick(150); const overCanal = await look(); await p.mouse.move(between.x, between.y - 80); await tick(150); const off = await look();
  L('1 handles offered (true = an end, drawn as a diamond):', JSON.stringify(ends), '| over a handle:', JSON.stringify(overHandle), '| over the canal between handles:', JSON.stringify(overCanal), '| off the canal:', JSON.stringify(off));
  // 2 two presses 2 mm apart along the canal make one point, not two
  const drag = async (from, dx, dy) => { await p.mouse.move(from.x, from.y); await p.mouse.down(); await p.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 3 }); await p.mouse.move(from.x + dx, from.y + dy, { steps: 3 }); await tick(250); await p.mouse.up(); await tick(450); };
  await drag(between, 0, -12); const a1 = await side(0); const again = await at(0, a1.pts[0][0] + 6); await p.mouse.move(again.x, again.y); await tick(150); const cur = await look(); await drag(again, 0, -6); const a2 = await side(0);
  L('2 dragged the canal up 12 px: points', a1.pts.length, '| then pressed 1.8 mm further along (cursor', JSON.stringify(cur.cursor), ') and dragged: points', a2.pts.length, JSON.stringify(a2.pts));
  // 3 Delete, right-click, Ctrl+Z
  await p.keyboard.press('Delete'); await tick(400); const d1 = await side(0); await p.keyboard.press('Control+z'); await tick(400); const d2 = await side(0);
  const pt = await at(0, d2.pts[0][0]); await p.mouse.click(pt.x, pt.y, { button: 'right' }); await tick(400); const d3 = await side(0); await p.keyboard.press('Control+z'); await tick(400); const d4 = await side(0);
  L('3 Delete: points', d1.pts.length, '| Ctrl+Z:', d2.pts.length, '| right-click on it:', d3.pts.length, '| Ctrl+Z:', d4.pts.length);
  await p.click('#nerve-clear'); await tick(600);
  // 4 steep: two points 3 mm apart along the canal, 7 mm apart in height, in depth as the line has it
  const steep = await E((mid) => { const n = window.ctv.viewer.nerve, s = n.sides[0]; const h = s.line[2 * mid], d = s.line[2 * mid + 1]; s.anchors = [mid, h + 12, d, 0, mid + 10, h - 12, d, 0]; n.retrace(0); return [h + 12, h - 12]; }, mid); await tick(700);
  const got = await E((mid) => { const s = window.ctv.viewer.nerve.sides[0]; return [s.line[2 * mid], s.line[2 * (mid + 10)], s.line[2 * (mid + 5)], s.state]; }, mid);
  L('4 two points 3 mm apart along the canal and 7.2 mm apart in height (steeper than the line may run by itself): asked heights', JSON.stringify(steep), '| line there', JSON.stringify(got.slice(0, 2)), '| halfway between', got[2], '(straight between them would be', (steep[0] + steep[1]) / 2, ') | canal still shown:', got[3]);
  await p.click('#nerve-clear'); await tick(600);
  // 5 a point dragged past the canal's back end carries the canal on to it
  const e0 = await side(0); const nearEnd = await at(0, e0.last - 12); const beyond = await at(0, Math.min(280, e0.last)); await drag(nearEnd, (beyond.x - nearEnd.x) * 2.2, (beyond.y - nearEnd.y) * 2.2); const e1 = await side(0);
  L('5 a point near the back end dragged on past it: canal ended at step', e0.last, 'now', e1.last, '| the point', JSON.stringify(e1.pts));
  await p.keyboard.press('Control+z'); await tick(500);
  // 6 the back end (lingula): moved along the jaw on the panoramic; in a cross-section only its height and depth
  const hIdx = await E(() => { const v = window.ctv.viewer; return v.nerve.handles(v.nerve.sides[0]).findIndex((h) => h.kind === 2); }); const endAt = await E((k) => { const v = window.ctv.viewer, pn = v.panoPane, im = pn.image, h = v.nerve.handles(v.nerve.sides[0])[k]; const q = im.fromVoxel(h.voxel); const [x, y] = pn.toScreen(q.col * im.mmPerCol, q.row * im.mmPerRow); const r = pn.el.getBoundingClientRect(); return { x: r.left + x, y: r.top + y, s: h.s }; }, hIdx);
  const inward = await at(0, endAt.s - 30); await drag(endAt, inward.x - endAt.x, inward.y - endAt.y); const l1 = await side(0);
  L('6 lingula dragged 9 mm forward along the canal on the panoramic: canal ended at', endAt.s, 'now', l1.last, '| its point', JSON.stringify(l1.pts.find((q) => q[3] === 2)));
  const endPt = l1.pts.find((q) => q[3] === 2); const sec = await E((s) => { const v = window.ctv.viewer, n = v.nerve, sd = n.sides[0]; const target = n.place(sd, s, sd.line[2 * s], sd.line[2 * s + 1]); v.moveCross(target); return target; }, endPt[0]); await tick(900);
  const onSec = await E((voxel) => { const v = window.ctv.viewer, sc = v.sectionPane; let best = null; for (const c of sc.cells) { const view = sc.view(c); const a = v.nerve.seen(view).at(voxel, 0); if (!best || Math.abs(a[2]) < best.off) { const [x, y] = view.toScreen(a[0], a[1]); best = { off: Math.abs(a[2]), x: 68 + view.left + x, y: 44 + view.top + y }; } } return best; }, sec);
  await drag(onSec, 14, -10); const l2 = await side(0); const endPt2 = l2.pts.find((q) => q[3] === 2);
  L('  the same lingula dragged in a cross-section (14 px across, 10 px up): step', endPt[0], '->', endPt2[0], '(unchanged:', endPt[0] === endPt2[0], ') | height', endPt[1], '->', endPt2[1], '| depth', endPt[2], '->', endPt2[2]);
  await p.mouse.move(700, 795); await tick(200); await p.screenshot({ path: `${S}/shots/nerve-edit-1.png` });
  // 7 redraw one side by clicks on the panoramic; the other side untouched; then back to proposal for that side only
  const other0 = await side(1); const bar = () => E(() => ({ draw: document.getElementById('nerve-draw').textContent, clear: document.getElementById('nerve-clear').hidden ? null : document.getElementById('nerve-clear').textContent, text: document.getElementById('nerve-text').textContent.slice(0, 60) }));
  const before = await E(() => { const s = window.ctv.viewer.nerve.sides[0]; return { first: s.first, last: s.last, line: Array.from(s.line) }; }); const wayPts = []; for (const f of [0, 0.25, 0.5, 0.75, 1]) wayPts.push(await at(0, Math.round(s0.first + f * (s0.last - s0.first)), 14));
  L('7 bar with the right side last touched:', JSON.stringify(await bar())); await p.click('#nerve-draw'); await tick(300); const cleared = await side(0); L('  Redraw clicked:', JSON.stringify({ state: cleared.state, drawn: cleared.drawn, pts: cleared.pts.length }), '| bar:', JSON.stringify(await bar()));
  for (const w of wayPts) { await p.mouse.click(w.x, w.y); await tick(450); } await tick(500);
  const drawn = await E(([first, last, lineWas]) => { const s = window.ctv.viewer.nerve.sides[0]; let worst = 0, sum = 0, n = 0; const ss = []; for (let a = 0; a < s.anchors.length; a += 4) ss.push(Math.round(s.anchors[a])); for (let q = Math.min(...ss); q <= Math.max(...ss); q++) { const off = (s.line[2 * q] - (lineWas[2 * q] + 14)) * 0.3; worst = Math.max(worst, Math.abs(off)); sum += Math.abs(off); n++; } return { state: s.state, first: s.first, last: s.last, points: s.anchors.length / 4, meanOffMm: +(sum / n).toFixed(2), worstOffMm: +worst.toFixed(2) }; }, [s0.first, s0.last, before.line]);
  L('  five clicks along a course 4.2 mm above the viewer\'s line:', JSON.stringify(drawn), '(how far the drawn line is from that course) | other side unchanged:', JSON.stringify(await side(1)) === JSON.stringify(other0));
  await p.mouse.move(700, 795); await tick(200); await p.screenshot({ path: `${S}/shots/nerve-edit-2.png` });
  await p.click('#nerve-draw'); await tick(200); await p.click('#nerve-clear'); await tick(700); const back = await side(0); L('  Stop drawing, then Back to proposal for that side:', JSON.stringify({ state: back.state, drawn: back.drawn, pts: back.pts.length, first: back.first, last: back.last }), 'was', s0.first, s0.last);
  await p.click('#nerve-confirm'); await tick(300); L('8 Confirm:', JSON.stringify(await E(() => window.ctv.viewer.nerve.status)), '| page errors:', bad.length, '| notices:', JSON.stringify(await E(() => document.getElementById('notices').innerText)));
  await b.close();
})();
