# The local crest finder against the one-level finder, with the implant's top on the true crest or 1 to 2 mm under it (the usual), and further off.
import os, sys, json, glob, numpy as np
sys.path.insert(0, '/tmp/claude-0/s/353964238383/scratchpad/tf2tools'); import crest_score3 as c
STEP = 0.1; Q0 = 140
softs = {}
for f in glob.glob(c.S + 'tfc/*.a.json'):
    d = json.load(open(f))
    if not isinstance(d, list): softs[os.path.basename(f).split('.')[0]] = d.get('soft')
def local(r, top, k=0.55, run=0.5, aim=-1.0, seg=False, cmin=0.25, cap=0.8, back=5.0, fwd=3.0):
    """Returns (crest, how, flags)."""
    val = r['val']; soft = softs[r['case']]; s = np.convolve(val, np.ones(3) / 3, mode='same')
    a = max(0, int(round((top - 4) / STEP)) + Q0); b = min(len(s), int(round((top + 5) / STEP)) + Q0)
    peak = s[a:b].max(); contrast = peak - soft; glob_lv = r['skin'] + (r['level'] - r['skin']) * cap
    if contrast < cmin * (soft - r['skin']) * 2: return top, 'top', ['weak']
    lv = min(glob_lv, soft + k * contrast); e = c.entries(val, lv, run); low = r['low']
    if seg and (low == 1).any() and low[0] != 1: e = [t for t in e if c.lowerAt(low, t)] or e
    want = top + aim; near = [t for t in e if top - back <= t <= top + fwd]
    if near: return min(near, key=lambda t: abs(t - want)), 'edge', []
    if val[int(round(top / STEP)) + Q0] < lv:
        later = [t for t in e if t > top]
        return (later[0], 'ahead', ['far']) if later else (None, 'none', [])
    return top, 'top', ['inbone']
def show(name, rows, tops, fn):
    E = []; n = 0; how = {}
    for r in rows:
        for top in tops:
            t = fn(r, top); n += 1; how[t[1]] = how.get(t[1], 0) + 1
            if t[0] is not None: E.append(t[0])
    E = np.array(E)
    print(f"  {name:44s} given {len(E) / n * 100:3.0f}% | typical miss {np.median(np.abs(E)):.2f} | within 0.5: {np.mean(np.abs(E) <= 0.5) * 100:3.0f}%  1.0: {np.mean(np.abs(E) <= 1) * 100:3.0f}%  2.0: {np.mean(np.abs(E) <= 2) * 100:3.0f}% | over 3 mm: {np.mean(np.abs(E) > 3) * 100:4.1f}% | leans {np.mean(E):+.2f} | from top {how.get('top', 0) / n * 100:2.0f}%")
if __name__ == '__main__':
    rows = [r for r in c.load(os.environ.get('SET', 'tune')) if softs.get(r['case']) is not None]
    print(len(rows), 'ridge sites in', len(set(r['case'] for r in rows)), 'scans')
    for label, tops in (('implant top on the crest or 1 to 2 mm under it', (0, 1, 2)), ('implant top 2 mm above to 4 mm under the crest', (-2, 0, 2, 4))):
        print(label)
        show('as shipped (one level for the scan)', rows, tops, lambda r, top: c.crest(r, top, 1.0, 0.8) + ([],))
        show('one level, x0.8', rows, tops, lambda r, top: c.crest(r, top, 0.8, 0.8) + ([],))
        for k in (0.45, 0.55, 0.65):
            for run in (0.5, 0.8):
                show(f'local, half-way x{k}, run {run}, aim 1 mm up', rows, tops, lambda r, top: local(r, top, k, run))
        show('local x0.55 run 0.5, aim at the top itself', rows, tops, lambda r, top: local(r, top, 0.55, 0.5, aim=0.0))
        show('local x0.55 run 0.5, lower-jaw edges only', rows, tops, lambda r, top: local(r, top, 0.55, 0.5, seg=True))
        show('local x0.55 run 0.5, no cap by the scan level', rows, tops, lambda r, top: local(r, top, 0.55, 0.5, cap=9))
