import sys, os, json, numpy as np
sys.path.insert(0, '/tmp/claude-0/s/353964238383/scratchpad/tf2tools'); import nlab3 as M, tune as T
s, R = T.summary(dict(M.CFG)); json.dump(R, open(M.S + f"rows_{os.environ.get('TAG', 'f2')}_{os.environ.get('HALF', 'dev')}.json", 'w')); M.report(R, f"{os.environ.get('HALF', 'dev').upper()} half")
G = [r for r in R if not r['none']]; F = [r for r in G if r['name'].startswith('F')]; P = [r for r in G if r['name'].startswith('P')]
for n, g in (('large field of view', F), ('small field of view', P)): print(f"   {n}: {len(g)} sides, typical {np.median([r['med'] for r in g]):.2f} mm, mean {np.mean([r['mean'] for r in g]):.2f}, within 2 mm {100 * np.mean([r['w2'] for r in g]):.0f}%")
