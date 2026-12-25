# For each case: a few hundred places inside every labelled tooth (voxels of the scan as the viewer holds it), for asking how well the panoramic's slab takes each tooth in.
import sys, os, json, glob, numpy as np
S = '/tmp/claude-0/s/353964238383/scratchpad/'; rng = np.random.default_rng(7)
for f in sorted(glob.glob(S + 'tfc/*.npz')):
    case = os.path.basename(f)[:-4]; out = f'{S}tfc/{case}.teeth.json'
    if os.path.exists(out): continue
    z = np.load(f); l = z['l']; teeth = {}
    for t in np.unique(l):
        if t < 11 or t > 48: continue
        kk, jj, ii = np.nonzero(l == t)
        if len(kk) < 200: continue
        pick = rng.choice(len(kk), min(300, len(kk)), replace=False)
        teeth[int(t)] = {'n': int(len(kk)), 'pts': np.stack([ii[pick], jj[pick], kk[pick]], 1).tolist()}
    json.dump({'dims': [int(l.shape[2]), int(l.shape[1]), int(l.shape[0])], 'teeth': teeth}, open(out, 'w')); print(case, sorted(teeth), flush=True)
