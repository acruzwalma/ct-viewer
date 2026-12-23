# The clinicians' two maxillary sinuses for a case, laid on the viewer's reduced copy of the scan.
import sys, os, zlib, json, subprocess, numpy as np
S = '/tmp/claude-0/s/353964238383/scratchpad/'
def mha(path):
    f = open(path, 'rb'); h = {}
    while True:
        k, v = [x.strip() for x in f.readline().decode('latin1').split('=', 1)]; h[k] = v
        if k == 'ElementDataFile': break
    raw = f.read()
    if h.get('CompressedData', 'False') == 'True': raw = zlib.decompress(raw)
    dt = {'MET_SHORT': '<i2', 'MET_USHORT': '<u2', 'MET_UCHAR': 'u1', 'MET_CHAR': 'i1', 'MET_INT': '<i4', 'MET_UINT': '<u4', 'MET_FLOAT': '<f4', 'MET_DOUBLE': '<f8'}[h['ElementType']]
    dims = list(map(int, h['DimSize'].split())); return np.frombuffer(raw, dt).reshape(dims[::-1])
for case in sys.argv[1:]:
    out = f'{S}tfs/{case}/truth.npy'
    if os.path.exists(out) or not os.path.exists(f'{S}tfs/{case}/init.json'): continue
    m = json.load(open(f'{S}tfs/{case}/init.json')); src = f'{S}tf2/data/{case}.mha'
    if not os.path.exists(src): subprocess.run(['python3', '-I', S + 'tf2tools/rget.py', S + 'tf2/data', f'Dataset112_ToothFairy2/labelsTr/{case}.mha'], check=True)
    l = mha(src)[::-1]; nk, nj, ni = l.shape; mi, mj, mk = m['dims']; f = max(1, round(ni / mi)); assert ni // f == mi and nk // f == mk, (l.shape, m['dims'], f)
    truth = np.zeros((mk, mj, mi), np.uint8)
    for v in (5, 6):
        b = (l[:mk * f, :mj * f, :mi * f] == v).reshape(mk, f, mj, f, mi, f).mean((1, 3, 5)) >= 0.5; truth[b] = v
    np.save(out, truth); os.remove(src); print(case, 'f', f, 'sinus cm3 in the scan:', [round(float((truth == v).sum()) * np.prod(m['voxelMm']) / 1000, 1) for v in (5, 6)], flush=True)
