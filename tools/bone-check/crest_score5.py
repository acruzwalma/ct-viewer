# The finder as it will ship (local level, tried again higher when nothing is found; the crest expected at or a little above the implant's top), and what its "check" flag catches.
import os, sys, numpy as np
sys.path.insert(0, '/tmp/claude-0/s/353964238383/scratchpad/tf2tools'); import crest_score3 as c, crest_score4 as d
STEP = 0.1; Q0 = 140
def segEdges(low):
    return [(q - Q0) * STEP for q in range(1, len(low)) if low[q] == 1 and low[q - 1] != 1]
def final(r, top, ks=(0.5, 0.7, 0.85), run=0.5, aim=-1.0, back=5.0, fwd=3.0, cmin=0.25, useSegCheck=True, expect=(-3.5, 1.0)):
    val = r['val']; soft = d.softs[r['case']]; s = np.convolve(val, np.ones(3) / 3, mode='same')
    a = max(0, int(round((top - 4) / STEP)) + Q0); b = min(len(s), int(round((top + 5) / STEP)) + Q0)
    contrast = s[a:b].max() - soft; glob_lv = r['skin'] + (r['level'] - r['skin']) * 0.8; t = None; how = 'top'
    if contrast >= cmin * (soft - r['skin']) * 2:
        for k in ks:
            lv = min(glob_lv, soft + k * contrast) if k == ks[0] else soft + k * contrast
            near = [x for x in c.entries(val, lv, run) if top - back <= x <= top + fwd]
            if near: t = min(near, key=lambda x: abs(x - (top + aim))); how = 'edge'; break
    if t is None: t = top
    flags = []
    if how == 'top': flags.append('top')
    elif not (expect[0] <= t - top <= expect[1]): flags.append('place')
    if useSegCheck and how == 'edge':
        se = segEdges(r['low'])
        if se and min(abs(x - t) for x in se) > 1.5: flags.append('seg')
    return t, how, flags
if __name__ == '__main__':
    rows = [r for r in c.load(os.environ.get('SET', 'tune')) if d.softs.get(r['case']) is not None]
    print(len(rows), 'ridge sites in', len(set(r['case'] for r in rows)), 'scans')
    for label, tops in (('implant top on the crest or 1 to 2 mm under it', (0, 1, 2)), ('implant top 2 mm above to 4 mm under the crest', (-2, 0, 2, 4))):
        print(label)
        d.show('as shipped', rows, tops, lambda r, top: c.crest(r, top, 1.0, 0.8) + ([],))
        d.show('new', rows, tops, final)
        d.show('new, aim at the top itself', rows, tops, lambda r, top: final(r, top, aim=0.0))
        d.show('new, single try', rows, tops, lambda r, top: final(r, top, ks=(0.5,)))
        for name, kw in (('flag: fallback, or outside the expected place', dict(useSegCheck=False)), ('flag: those, or 1.5 mm from the jaw separation', dict())):
            good = bad = gf = bf = 0
            for r in rows:
                for top in tops:
                    t, how, fl = final(r, top, **kw)
                    if abs(t) > 1.5: bad += 1; bf += bool(fl)
                    elif abs(t) <= 1.0: good += 1; gf += bool(fl)
            print(f"    {name:50s} of the {bad} more than 1.5 mm off, flagged {bf} ({bf / max(1, bad) * 100:.0f}%) | of the {good} within 1 mm, flagged {gf} ({gf / good * 100:.0f}%)")
