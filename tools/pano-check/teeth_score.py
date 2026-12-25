# How well the slab takes in each kind of tooth, from the viewer's own panoramic: the share of teeth it shows faintly (weight under 0.35) or loses (under 0.15).
import os, sys, json, glob, numpy as np, collections
S = '/tmp/claude-0/s/353964238383/scratchpad/'; tag = os.environ.get('TAG', 'old'); NAMES = {1: 'central', 2: 'lateral', 3: 'canine', 4: 'premolar 1', 5: 'premolar 2', 6: 'molar 1', 7: 'molar 2', 8: 'third molar'}
by = collections.defaultdict(list); worst = []
for f in sorted(glob.glob(f'{S}tfc/*.pw.{tag}.json')):
    d = json.load(open(f)); case = os.path.basename(f).split('.')[0].replace('ToothFairy2', '')
    if 'error' in d: continue
    for t, r in d.items():
        by[int(t) % 10].append(r['w'])
        if int(t) % 10 == 8: worst.append((r['w'], case, int(t), r['off'], r['col']))
print(f'[{tag}]')
for k in sorted(by):
    w = np.array(by[k]); print(f"  {NAMES[k]:12s} {len(w):4d} teeth | typical weight {np.median(w):.2f} | faint (under 0.35): {np.sum(w < 0.35):3d} ({np.mean(w < 0.35) * 100:4.1f}%) | lost (under 0.15): {np.sum(w < 0.15):3d}")
worst.sort(); print('  the third molars taken in worst:', [(c, t, w, f'{off} mm off') for w, c, t, off, col in worst[:14]])
