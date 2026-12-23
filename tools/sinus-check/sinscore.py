# The sinus finder against the clinicians' sinuses, on the viewer's reduced copy.
import sys, os, json, numpy as np
S = '/tmp/claude-0/s/353964238383/scratchpad/tfs/'; tag = os.environ.get('TAG', 'cur'); rows = []
import re
which = os.environ.get('SET', 'all')
keep = lambda c: which == 'all' or (which == 'held' and int(c.split('_')[-1]) % 5 == 0) or (which == 'tune' and int(c.split('_')[-1]) % 5 != 0)
for case in [c for c in open(S + 'all.txt').read().split() if keep(c) and os.path.exists(S + c + '/truth.npy') and os.path.exists(f'{S}{c}/{tag}.json')]:
    m = json.load(open(S + case + '/init.json')); r = json.load(open(f'{S}{case}/{tag}.json')); truth = np.load(S + case + '/truth.npy'); mi, mj, mk = m['dims']; vox = float(np.prod(m['voxelMm'])) / 1000
    lab = np.zeros((mk, mj, mi), np.uint8); o, sz = r['origin'], r['size']
    if sz[0] * sz[1] * sz[2]: lab[o[2]:o[2] + sz[2], o[1]:o[1] + sz[1], o[0]:o[0] + sz[0]] = np.fromfile(f'{S}{case}/{tag}.label.u8', np.uint8).reshape(sz[2], sz[1], sz[0])
    found = [(lab == v) for v in (1, 2)]; true = [(truth == v) for v in (5, 6)]
    # each true sinus against the found one that shares most with it, and found ones that share with none
    used = set()
    for t in true:
        tv = t.sum() * vox; best = None
        for fi, f in enumerate(found):
            inter = (t & f).sum()
            if f.any() and (best is None or inter > best[1]): best = (fi, inter)
        if best and best[1] > 0:
            f = found[best[0]]; used.add(best[0]); dice = 2 * best[1] / (t.sum() + f.sum()); rows.append(dict(case=case[11:], true=tv, found=float(f.sum() * vox), dice=float(dice), over=float((f & ~t).sum() * vox)))
        else: rows.append(dict(case=case[11:], true=tv, found=0.0, dice=0.0, over=0.0))
    for fi, f in enumerate(found):
        if f.any() and fi not in used: rows.append(dict(case=case[11:], true=0.0, found=float(f.sum() * vox), dice=0.0, over=float(f.sum() * vox), stray=True))
real = [r for r in rows if r['true'] >= 1.0 and not r.get('stray')]; none = [r for r in rows if r['true'] < 1.0 and not r.get('stray')]; stray = [r for r in rows if r.get('stray')]
good = [r for r in real if r['dice'] >= 0.7]; poor = [r for r in real if 0 < r['dice'] < 0.7]; missed = [r for r in real if r['found'] == 0 or r['dice'] == 0]
falsepos = stray + [r for r in none if r['found'] > 0]
print(f"[{tag}, {which}] sinuses with 1 cm3 or more in the scan: {len(real)} | found well (overlap 0.7 or more): {len(good)} | found poorly: {len(poor)} | missed: {len(missed)} | typical overlap of those found: {np.median([r['dice'] for r in real if r['dice'] > 0]):.2f}")
print(f"   sides with under 1 cm3 of sinus in the scan: {len(none)} | something called a sinus that is not one: {len(falsepos)} (of them with nothing of a sinus near: {len(stray)})")
print('   poor:', [(r['case'], round(r['dice'], 2), round(r['true'], 1), round(r['found'], 1)) for r in sorted(poor, key=lambda r: r['dice'])[:10]])
print('   missed:', [(r['case'], round(r['true'], 1)) for r in missed[:12]])
print('   false:', [(r['case'], round(r['found'], 1)) for r in falsepos[:12]])
json.dump(rows, open(f'{S}score_{tag}.json', 'w'))
