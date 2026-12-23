# What the finder built into the viewer does on the clinicians' ridge sites (the same sites and filters as the scoring of the trials).
import os, json, glob, numpy as np
S = '/tmp/claude-0/s/353964238383/scratchpad/'
for which in ('tuning scans', 'scans kept back', 'all'):
    for jaw in ('lower', 'upper'):
        E = []; n = 0; flagsBad = flagsGood = bad = good = fromTop = 0; scans = set(); sites = 0
        for f in sorted(glob.glob(S + 'tfc/*.v.json')):
            case = os.path.basename(f).split('.')[0]; num = int(case.split('_')[-1]); v = json.load(open(f))
            if not os.path.exists(f.replace('.v.json', '.a.json')): continue
            a = json.load(open(f.replace('.v.json', '.a.json')))
            if isinstance(a, list) or not v: continue
            if which == 'tuning scans' and num % 10 == 0: continue
            if which == 'scans kept back' and num % 10 != 0: continue
            for s, r in zip(a['sites'], v):
                val = np.array(s['val'], float)
                if s['jaw'] != jaw or (val[80:201] < -30000).any() or np.std(val[60:130]) < 5: continue
                sites += 1; scans.add(case)
                for x in r:
                    n += 1
                    if x is None: continue
                    E.append(x['e']); fromTop += x['fromTop']
                    if abs(x['e']) > 1.5: bad += 1; flagsBad += x['check']
                    elif abs(x['e']) <= 1: good += 1; flagsGood += x['check']
        if not E: continue
        E = np.array(E)
        print(f"{which}, {jaw} jaw: {sites} sites in {len(scans)} scans | given a crest {len(E) / n * 100:.0f}% | typical miss {np.median(np.abs(E)):.2f} mm | within 0.5: {np.mean(np.abs(E) <= 0.5) * 100:.0f}%  1.0: {np.mean(np.abs(E) <= 1) * 100:.0f}%  2.0: {np.mean(np.abs(E) <= 2) * 100:.0f}% | over 3 mm: {np.mean(np.abs(E) > 3) * 100:.1f}% | leans {np.mean(E):+.2f} | from top {fromTop / n * 100:.1f}% | 'check': on {flagsBad} of {bad} that are over 1.5 mm off, on {flagsGood} of {good} within 1 mm")
