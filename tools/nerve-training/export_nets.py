# Writes the trained networks into the viewer's source as one block of numbers.
import sys, os, base64, numpy as np
sys.path.insert(0, '/tmp/claude-0/s/353964238383/scratchpad/tf2tools'); import nlab3 as M
TAG = sys.argv[1]; C = M.CFG; n1, n2, n3, n4 = (M.Net.read(M.S + f'n{k}_{TAG}.npz') for k in (1, 2, 3, 4)); thr = float(np.load(M.S + f'thr_{TAG}.npy')); nf = C['KF'][0] * C['KF'][1] * C['KF'][2]
N = (n1, n2, n3, n4); out = [np.array([1, *C['KF'], *C['KC'], C['CO'], *[n.W1.shape[1] for n in N], *[(n.Wm.shape[1] if n.Wm is not None else 0) for n in N], thr, C['STRIDE'], C['BEND'], C['TH'], C['TH3'], C['TH4'], C['LEAST'], C['NEAR']], np.float32)]
assert len(out[0]) == 24
def net(n, close):
    if close: out.append(n.W1[:nf].T.ravel()); out.append(n.W1[nf:].T.ravel())
    else: out.append(n.W1.T.ravel())
    out.append(n.b1)
    if n.Wm is not None: out.append(n.Wm.T.ravel()); out.append(n.bm)
    out.append(n.W2[:, 0]); out.append(n.b2)
net(n1, False); net(n2, True); net(n3, True); net(n4, True); blob = np.concatenate([np.asarray(a, np.float32).ravel() for a in out]).astype('<f4').tobytes(); b64 = base64.b64encode(blob).decode()
dst = sys.argv[2] if len(sys.argv) > 2 else '/home/user/ct-viewer/src/viewer/nerve.nets.ts'
open(dst, 'w').write("// The four small networks of the nerve canal tracer (see nerve.worker.ts), as 32-bit numbers in base64.\n// Learned from the ToothFairy2 set of cone-beam scans with clinician-marked canals (University of Modena and\n// Reggio Emilia, CC BY-SA 4.0). Written by a script, not by hand.\nexport const NERVE_NETS =\n  '" + b64 + "';\n")
print('wrote', dst, len(blob) // 4, 'numbers,', len(b64) // 1024, 'KB of text')
