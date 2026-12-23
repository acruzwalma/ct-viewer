# Crest finders scored on real ridge sites. t is mm down the line from the clinicians' crest; the implant's top is tried 4 and 2 mm above it, on it, and 2 and 4 mm below.
import os, json, glob, sys, numpy as np
S = '/tmp/claude-0/s/353964238383/scratchpad/'; STEP = 0.1; Q0 = 140; JAW = os.environ.get('JAW', 'lower')
def entries(val, level, run):
    out = []; op = False; n = 0; st = 0
    for q, v in enumerate(val):
        if v < level: op = True; n = 0; continue
        if not op: continue
        if n == 0: st = q
        n += 1
        if n * STEP >= run - 1e-9: out.append((st - Q0) * STEP); op = False; n = 0
    return out
def load(which='all'):
    rows = []
    for f in sorted(glob.glob(S + 'tfc/*.a.json')):
        d = json.load(open(f)); case = os.path.basename(f).split('.')[0]; num = int(case.split('_')[-1])
        if isinstance(d, list) or 'sites' not in d: continue
        if which == 'tune' and num % 10 == 0: continue
        if which == 'final' and num % 10 != 0: continue
        for s in d['sites']:
            if s['jaw'] != JAW: continue
            val = np.array(s['val'], float)
            if (val[80:201] < -30000).any() or np.std(val[60:130]) < 5: continue      # the line leaves the scan, or runs along its blank edge
            rows.append({'level': d['level'], 'skin': d['skin'], 'val': val, 'low': np.array(s['low']), 'over': s.get('over'), 'case': case, 'h': s['heightMm']})
    return rows
def lowerAt(low, t):
    q = int(round(t / STEP)) + Q0; return (low[min(280, q + 3):min(281, q + 13)] == 1).any()
def crest(r, top, frac=0.8, run=0.8, seg=False, reach=6):
    lv = r['skin'] + (r['level'] - r['skin']) * frac; e = entries(r['val'], lv, run); low = r['low']
    if seg and (low == 1).any() and low[0] != 1: e = [t for t in e if lowerAt(low, t)]
    near = [t for t in e if abs(t - top) <= reach]
    if near: return min(near, key=lambda t: abs(t - top)), 'edge'
    if r['val'][int(round(top / STEP)) + Q0] < lv:
        later = [t for t in e if t > top]
        return (later[0], 'ahead') if later else (None, 'none')
    return top, 'top'
def line(name, E, n, extra=''):
    E = np.array([e for e in E if e is not None]); 
    print(f"  {name:40s} given {len(E) / n * 100:3.0f}% | typical miss {np.median(np.abs(E)):.2f} | within 0.5: {np.mean(np.abs(E) <= 0.5) * 100:3.0f}%  1.0: {np.mean(np.abs(E) <= 1) * 100:3.0f}%  2.0: {np.mean(np.abs(E) <= 2) * 100:3.0f}% | over 3 mm: {np.mean(np.abs(E) > 3) * 100:4.1f}% | leans {np.mean(E):+.2f} {extra}")
if __name__ == '__main__':
    rows = load(os.environ.get('SET', 'all')); print(len(rows), 'ridge sites in', len(set(r['case'] for r in rows)), 'scans;', sum(r['over'] is not None for r in rows), 'with a tooth, crown or pontic over the ridge')
    for seg in (False, True):
        for frac in (1.0, 0.9, 0.8, 0.7, 0.6):
            for run in ((0.8,) if frac in (1.0, 0.9) else (0.8, 0.4)):
                E = []; n = 0
                for r in rows:
                    for top in (-4, -2, 0, 2, 4): E.append(crest(r, top, frac, run, seg)[0]); n += 1
                line(f"{'lower-jaw edges' if seg else 'any edge':16s} level x{frac} run {run}", E, n)
