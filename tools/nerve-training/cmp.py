# The worker's answer against the Python reference on the same blocks.
import sys, os, json, numpy as np
sys.path.insert(0, '/tmp/claude-0/s/353964238383/scratchpad/tf2tools'); import nlab3 as M
TAG = sys.argv[1]; nets = tuple(M.Net.read(M.S + f'n{k}_{TAG}.npz') for k in (1, 2, 3, 4)); thr = float(np.load(M.S + f'thr_{TAG}.npy')); J = json.load(open(M.S + 'nrun.json'))
for name, j in J.items():
    b = M.load(M.S + f'feat/{name}.npz'); r = M.run(b, nets, thr); m = b['m']; ns, nd = m['ns'], m['nd']; line = np.array(j['line']).reshape(-1, 2)
    if r is None: print(name, 'reference offers no line; worker first/last', j['first'], j['last']); continue
    s = np.arange(ns); t = np.clip((s - 0.5) / 2, 0, len(r['line']) - 1); h = 2 * np.interp(t, np.arange(len(r['line'])), r['line'][:, 0]) + 0.5; d = 2 * np.interp(t, np.arange(len(r['line'])), r['line'][:, 1]) + 0.5
    if m['cheek'] < 0: d = nd - 1 - d
    a, z = 2 * r['first'], 2 * r['last']; sel = slice(max(a, j['first']), min(z, j['last']) + 1)
    print(name, '| worker', j['ms'], 'ms | first', j['first'], 'reference', a + 0.5, '| last', j['last'], 'reference', z + 0.5, '| line differs by at most', round(float(np.max(np.abs(line[sel, 0] - h[sel]))) * 0.3, 2), 'mm up-down and', round(float(np.max(np.abs(line[sel, 1] - d[sel]))) * 0.3, 2), 'mm across | foramen', j['foramen'], 'reference', None if r['foramen'] is None else (2 * int(r['foramen'][0]) + 0.5))
