# After the capture: lay the clinicians' canal labels into the tracer's own block, and keep one compact file per side.
import sys, os, json, numpy as np
S = '/tmp/claude-0/s/353964238383/scratchpad/tf2/'
case = sys.argv[1]; m = json.load(open(f'{S}cap/{case}.json')); lab = np.load(f'{S}lab/{case}.npy'); nk, nj, ni = lab.shape
for si, s in enumerate(m['sides']):
    ns, nh, nd = s['ns'], s['nh'], s['nd']
    values = np.fromfile(f'{S}cap/{case}.s{si}.i16', np.int16).reshape(ns, nh, nd); jaw = np.fromfile(f'{S}cap/{case}.s{si}.u8', np.uint8)
    geo = np.fromfile(f'{S}cap/{case}.s{si}.f32', np.float32).reshape(ns, nh, 2, 3); t = (np.arange(nd, dtype=np.float32) / (nd - 1))[None, None, :, None]
    P = geo[:, :, None, 0, :] * (1 - t) + geo[:, :, None, 1, :] * t
    i = np.clip(np.rint(P[..., 0]), 0, ni - 1).astype(np.int32); j = np.clip(np.rint(P[..., 1]), 0, nj - 1).astype(np.int32); k = np.clip(np.rint(P[..., 2]), 0, nk - 1).astype(np.int32)
    canal = lab[k, j, i]; n3, n4 = int((canal == 3).sum()), int((canal == 4).sum()); canal = canal == (3 if n3 >= n4 else 4)
    meta = {k2: v for k2, v in s.items()}; meta['case'] = case; meta['side'] = si; meta['canalSamples'] = int(canal.sum()); meta['spacing'] = m['spacing']
    np.savez_compressed(f'{S}blocks/{case}.s{si}.npz', values=values, jaw=jaw, canal=np.packbits(canal), geo=geo.astype(np.float32), meta=json.dumps(meta))
    os.remove(f'{S}cap/{case}.s{si}.i16'); os.remove(f'{S}cap/{case}.s{si}.u8'); os.remove(f'{S}cap/{case}.s{si}.f32')
    print(case, si, 'canal samples in block', meta['canalSamples'], s['state'], flush=True)
