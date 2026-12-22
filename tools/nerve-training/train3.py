import sys, time, os, numpy as np
sys.path.insert(0, '/tmp/claude-0/s/353964238383/scratchpad/tf2tools'); import nlab3 as M
C = M.CFG; rng = np.random.default_rng(int(os.environ.get('SEED', 1))); TAG = os.environ.get('TAG', 'c'); MAXTRAIN = int(os.environ.get('MAXTRAIN', 99999)); MAXTEST = int(os.environ.get('MAXTEST', 99999)); t0 = time.time(); print('config', C, flush=True)
tr = M.sides('train'); rng.shuffle(tr); tr = tr[:MAXTRAIN]; te = M.sides('test')[:MAXTEST]; print('train sides', len(tr), 'test sides', len(te), flush=True)
def slim(b):
    # only what training needs, in half the room
    return dict(x=b['x'].astype(np.float16), canal=b['canal'].astype(np.float16), tip=b['tip'], tipb=b['tipb'])
B = [slim(b) for b in (M.load(p) for p in tr) if b['tip'] is not None]; print('usable train sides', len(B), f'({time.time() - t0:.0f} s)', flush=True)
# 1: where to look
Xs, ys = [], []
for b in B:
    xc = M.coarse(b['x'].astype(np.float32)); cc = M.coarse((b['canal'] >= 0.5).astype(np.float32), 'max') > 0; pos = np.argwhere(cc); neg = np.argwhere(~cc); neg = neg[rng.choice(len(neg), min(350, len(neg)), replace=False)]; idx = np.concatenate([pos, neg])
    Xs.append(M.grab(M.padded(xc, C['KC']), idx, C['KC'])); ys.append(np.concatenate([np.ones(len(pos)), np.zeros(len(neg))]).astype(np.float32)); b['cc'] = cc
X = np.concatenate(Xs); y = np.concatenate(ys); n1 = M.Net(X.shape[1], C['H1'], rng, C['H1B']); n1.train(X, y, epochs=24, rng=rng, posw=3.0)
G = [M.gate_logit(n1, M.coarse(b['x'].astype(np.float32))) for b in B]; thr = float(np.quantile(np.concatenate([g[b['cc']] for g, b in zip(G, B)]), 1 - C['RECALL']))
for g, b in zip(G, B): b['gate'] = M.up(g > thr, b['x'].shape)
print(f"1 where to look: {len(X)} cells; threshold {thr:.2f}; looked-at region {100 * np.mean([b['gate'].mean() for b in B]):.1f}% of block; canal inside it {100 * np.mean([((b['canal'] >= 0.5) & b['gate']).sum() / (b['canal'] >= 0.5).sum() for b in B]):.2f}% ({time.time() - t0:.0f} s)", flush=True)
# 2: the canal; 3: the foramen. Two rounds each: the second adds the places the first gets wrong.
def round_of(kind, net, npos, nneg, nhard):
    Xs, ys = [], []
    for b in B:
        gidx = np.argwhere(b['gate'] if kind == 2 else b['near']); canal = b['canal'][gidx[:, 0], gidx[:, 1], gidx[:, 2]]
        if kind == 2: is_pos = canal >= 0.5; is_neg = canal < 0.02
        else: dist = np.linalg.norm(gidx - (b['tip'] if kind == 3 else b['tipb']), axis=1); is_pos = dist <= 2.5; is_neg = dist > 5
        pos = gidx[is_pos]; neg = gidx[is_neg]
        if len(pos) < 5 or len(neg) < 50: continue
        pos = pos[rng.choice(len(pos), min(npos, len(pos)), replace=False)]; pick = [neg[rng.choice(len(neg), min(nneg, len(neg)), replace=False)]]
        if net is not None:
            cand = neg[rng.choice(len(neg), min(8000, len(neg)), replace=False)]; z = net.forward(M.views(b, cand)); hard = cand[np.argsort(-z)[:nhard]]; pick.append(hard[z[np.argsort(-z)[:nhard]] > -2])
        idx = np.concatenate([pos] + pick); Xs.append(M.views(b, idx).astype(np.float16)); ys.append(np.concatenate([np.ones(len(pos)), np.zeros(len(idx) - len(pos))]).astype(np.float32))
    return np.concatenate(Xs), np.concatenate(ys)
nets = {}; NPOS = int(os.environ.get('NPOS', 220)); ROUNDS = int(os.environ.get('ROUNDS', 3))
for kind, H, HB, posw in ((2, C['H2'], C['H2B'], 1.0), (3, C['H3'], C['H3B'], 3.0), (4, C['H4'], C['H4B'], 3.0)):
    if kind == 3:
        # the two tips are looked for only where the canal network sees something: so they learn there
        for b in B:
            gi = np.argwhere(b['gate']); z = nets[2].forward(M.views(b, gi)); near = np.zeros(b['x'].shape, bool); near[gi[:, 0], gi[:, 1], gi[:, 2]] = z > C['NEAR']; b['near'] = near
        print(f"   near the canal as the network sees it: {100 * np.mean([b['near'].mean() for b in B]):.1f}% of block ({time.time() - t0:.0f} s)", flush=True)
    X, y = round_of(kind, None, NPOS, 3 * NPOS, 0); net = M.Net(X.shape[1], H, rng, HB); net.train(X, y, epochs=14, rng=rng, posw=posw); print(f'{kind} round 0: {len(X)} places, {int(y.sum())} positive ({time.time() - t0:.0f} s)', flush=True)
    for rnd in range(1, ROUNDS if kind == 2 else 2):
        X2, y2 = round_of(kind, net, 60, 150, 250); X = np.concatenate([X, X2]); y = np.concatenate([y, y2]); X2 = None; net = M.Net(X.shape[1], H, rng, HB); net.train(X, y, epochs=16, rng=rng, posw=posw); print(f'{kind} round {rnd}: {len(X)} places, {int(y.sum())} positive ({time.time() - t0:.0f} s)', flush=True)
    nets[kind] = net; X = None
n1.save(M.S + f'n1_{TAG}.npz'); nets[2].save(M.S + f'n2_{TAG}.npz'); nets[3].save(M.S + f'n3_{TAG}.npz'); nets[4].save(M.S + f'n4_{TAG}.npz'); np.save(M.S + f'thr_{TAG}.npy', thr); B = None
rows = []
for p in te:
    b = M.load(p)
    if b['tip'] is None: continue
    rows.append(M.score(b, M.run(b, (n1, nets[2], nets[3], nets[4]), thr)))
import json; json.dump(rows, open(M.S + f'rows_{TAG}.json', 'w')); M.report([r for r in rows if not M.is_final(r['name'])], f'DEV half [{TAG}]'); print(f'done in {time.time() - t0:.0f} s')
