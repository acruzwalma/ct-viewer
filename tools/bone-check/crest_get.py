# The clinicians' full label volume for a case (jaws, canals, teeth and the rest), kept compressed, in the viewer's slice order.
import sys, os, zlib, subprocess, numpy as np
S = '/tmp/claude-0/s/353964238383/scratchpad/'
def mha(path):
    f = open(path, 'rb'); h = {}
    while True:
        k, v = [x.strip() for x in f.readline().decode('latin1').split('=', 1)]; h[k] = v
        if k == 'ElementDataFile': break
    raw = f.read()
    if h.get('CompressedData', 'False') == 'True': raw = zlib.decompress(raw)
    dt = {'MET_SHORT': '<i2', 'MET_USHORT': '<u2', 'MET_UCHAR': 'u1', 'MET_CHAR': 'i1', 'MET_INT': '<i4', 'MET_UINT': '<u4', 'MET_FLOAT': '<f4', 'MET_DOUBLE': '<f8'}[h['ElementType']]
    dims = list(map(int, h['DimSize'].split())); return h, np.frombuffer(raw, dt).reshape(dims[::-1])
for case in sys.argv[1:]:
    out = f'{S}tfc/{case}.npz'
    if os.path.exists(out): continue
    src = f'{S}tf2/data/{case}.mha'
    try:
        if not os.path.exists(src): subprocess.run(['python3', '-I', S + 'tf2tools/rget.py', S + 'tf2/data', f'Dataset112_ToothFairy2/labelsTr/{case}.mha'], check=True)
        h, l = mha(src); np.savez_compressed(out, l=l[::-1].astype(np.uint8), sp=np.array(list(map(float, h['ElementSpacing'].split())))); os.remove(src); print(case, l.shape, flush=True)
    except Exception as e: print(case, 'FAILED', e, flush=True)
