# From each captured block: what the detector will see (the block at 0.6 mm, values put on a common scale, cheek side always last)
# and the answer (where the clinician's canal is in it).
import sys, os, json, glob, numpy as np
S = '/tmp/claude-0/s/353964238383/scratchpad/tf2/'
def pool(a):
    ns, nh, nd = a.shape; a = a[:ns // 2 * 2, :nh // 2 * 2, :nd // 2 * 2].astype(np.float32)
    return a.reshape(ns // 2, 2, nh // 2, 2, nd // 2, 2).mean((1, 3, 5))
def prep(path):
    z = np.load(path); m = json.loads(str(z['meta'])); ns, nh, nd = m['ns'], m['nh'], m['nd']
    v = z['values'].astype(np.float32); jaw = np.unpackbits(z['jaw'])[:ns * nh * nd].reshape(ns, nh, nd).astype(bool); canal = np.unpackbits(z['canal'])[:ns * nh * nd].reshape(ns, nh, nd).astype(bool)
    if m['cheek'] < 0: v = v[:, :, ::-1]; jaw = jaw[:, :, ::-1]; canal = canal[:, :, ::-1]
    sample = v[jaw][::7]
    if len(sample) < 2000: return None
    lo, hi = np.percentile(sample, [25, 95]); x = np.clip((pool(v) - lo) / max(1.0, hi - lo), -3, 3).astype(np.float16)
    return dict(x=x, jaw=(pool(jaw & (v >= m['bone'])) >= 0.25), canal=pool(canal).astype(np.float16), meta=m, lo=float(lo), hi=float(hi))
if __name__ == '__main__':
    done = 0
    for p in sorted(glob.glob(S + 'blocks/*.npz')):
        out = S + 'feat/' + os.path.basename(p)
        if os.path.exists(out): continue
        try: r = prep(p)
        except Exception as e: print('bad', p, e); continue
        if r is None: continue
        np.savez_compressed(out, x=r['x'], jaw=np.packbits(r['jaw']), canal=r['canal'], meta=json.dumps(r['meta']), lohi=[r['lo'], r['hi']]); done += 1
    print('prepared', done, 'now', len(glob.glob(S + 'feat/*.npz')))
