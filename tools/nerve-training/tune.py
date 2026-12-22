# On the tuning half only: keep the networks' answers, then try settings of the line-finding quickly.
import sys, os, json, pickle, itertools, numpy as np
sys.path.insert(0, '/tmp/claude-0/s/353964238383/scratchpad/tf2tools'); import nlab3 as M
TAG = os.environ.get('TAG', 'f2'); cache = M.S + f'maps_{TAG}_{os.environ.get("HALF", "dev")}.pkl'
if not os.path.exists(cache):
    nets = tuple(M.Net.read(M.S + f'n{k}_{TAG}.npz') for k in (1, 2, 3, 4)); thr = float(np.load(M.S + f'thr_{TAG}.npy')); D = []
    for p in M.sides('test'):
        name = os.path.basename(p).split('.')[0]
        if (int(name.split('_')[-1]) % 10 == 0) != (os.environ.get('HALF', 'dev') == 'final'): continue
        b = M.load(p)
        if b['tip'] is None: continue
        D.append((dict(cl=b['cl'], line=b['line'], case=b['case'], side=b['side'], tip=b['tip'], tipb=b['tipb']), M.maps(b, nets, thr)))
    pickle.dump(D, open(cache, 'wb'))
D = pickle.load(open(cache, 'rb')); print(len(D), 'sides')
def summary(cfg):
    R = [M.score(b, M.decide(mp, cfg)) for b, mp in D]; G = [r for r in R if not r['none']]; g = lambda k: np.array([r[k] for r in G])
    return dict(none=len(R) - len(G), med=float(np.median(g('med'))), mean=float(g('mean').mean()), w2=float(g('w2').mean()), over3=int((g('med') > 3).sum()), front3=int((np.abs(g('front')) <= 3).sum()), front8=int((np.abs(g('front')) > 8).sum()), back3=int((np.abs(g('back')) <= 3).sum()), back8=int((np.abs(g('back')) > 8).sum()), cov=float(g('shared').mean())), R
if __name__ == '__main__':
    base = dict(M.CFG); grid = json.loads(os.environ.get('GRID', '{"TH3": [-1, 0, 1], "TH4": [-1, 0, 1]}')); keys = list(grid)
    for combo in itertools.product(*[grid[k] for k in keys]):
        cfg = dict(base); cfg.update(dict(zip(keys, combo))); s, _ = summary(cfg)
        print(dict(zip(keys, combo)), f"none {s['none']} | typical {s['med']:.2f} mean {s['mean']:.2f} within2 {100 * s['w2']:.0f}% over3 {s['over3']} | front within 3: {s['front3']}, over 8: {s['front8']} | back within 3: {s['back3']}, over 8: {s['back8']} | covered {100 * s['cov']:.0f}%", flush=True)
