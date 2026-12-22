# The canal detector as it will run in the viewer: three small networks over the straightened block.
#   1 "where to look"  on the block at 2.4 mm
#   2 "canal"          on the block at 0.6 mm, a close view and a wide view, only where 1 passes
#   3 "mental foramen" the same views, for the canal's front tip
#   4 "lingula"        the same views, for the canal's back tip (where it enters the ramus, or leaves the scan)
# then the cheapest unbroken line through 2's answer, started at 3's foramen, ended where 2 loses the canal.
import os, sys, json, glob, time, numpy as np
from scipy.signal import fftconvolve
from scipy import ndimage
S = '/tmp/claude-0/s/353964238383/scratchpad/tf2/'; MM = 0.6
def env(k, d): return type(d)(os.environ.get(k, d))
CFG = dict(KF=tuple(int(c) for c in env('KF', '377')), KC=(5, 9, 9), CO=4, H1=env('H1', 16), H2=env('H2', 32), H3=env('H3', 16), H4=env('H4', 16), TH4=env('TH4', 0.0), STRIDE=env('STRIDE', 2), RECALL=env('RECALL', 0.997), BEND=env('BEND', 0.3), TH=env('TH', 0.0), TH3=env('TH3', 0.0), LEAST=env('LEAST', 8.0), NEAR=env('NEAR', -3.0), H1B=env('H1B', 0), H2B=env('H2B', 16), H3B=env('H3B', 0), H4B=env('H4B', 0))
def is_test(case): return int(case.split('_')[-1]) % 5 == 0
def is_final(name): return int(''.join(ch for ch in name.split('_')[-1][:3] if ch.isdigit())) % 10 == 0
def sides(kind):
    out = []
    for p in sorted(glob.glob(S + 'feat/*.npz')):
        if (kind == 'test') == is_test(os.path.basename(p).split('.')[0]): out.append(p)
    return out
def load(path):
    z = np.load(path); m = json.loads(str(z['meta'])); x = z['x'].astype(np.float32); canal = z['canal'].astype(np.float32)
    w = canal.sum((1, 2)); hh = np.arange(x.shape[1])[None, :, None]; dd = np.arange(x.shape[2])[None, None, :]
    with np.errstate(invalid='ignore', divide='ignore'): cl = np.stack([(canal * hh).sum((1, 2)) / w, (canal * dd).sum((1, 2)) / w], 1)
    cl[w < 1.5] = np.nan; line = np.array(m['line'], np.float32).reshape(-1, 2)[: x.shape[0] * 2: 2] / 2
    if m['cheek'] < 0: line[:, 1] = (m['nd'] - 1) / 2 - line[:, 1]
    c = canal >= 0.5; have = np.nonzero(c.any((1, 2)))[0]; tip = None; tipb = None
    if len(have) >= 30:
        p = np.argwhere(c[have[0]:have[0] + 3]); p[:, 0] += have[0]; tip = p.mean(0); p = np.argwhere(c[have[-1] - 2:have[-1] + 1]); p[:, 0] += have[-1] - 2; tipb = p.mean(0)
    return dict(x=x, canal=canal, cl=cl, m=m, case=m['case'], side=m['side'], line=line, tip=tip, tipb=tipb)
def coarse(x, how='mean'):
    CO = CFG['CO']; ns, nh, nd = x.shape; xp = np.pad(x, ((0, (-ns) % CO), (0, (-nh) % CO), (0, (-nd) % CO)), mode='edge'); r = xp.reshape(xp.shape[0] // CO, CO, xp.shape[1] // CO, CO, xp.shape[2] // CO, CO)
    return r.mean((1, 3, 5)) if how == 'mean' else r.max((1, 3, 5))
def padded(vol, K): return np.pad(vol, tuple((k // 2, k // 2) for k in K), mode='edge')
def grab(vp, idx, K):
    out = np.empty((len(idx), K[0] * K[1] * K[2]), np.float32)
    for q, (s, h, d) in enumerate(idx): out[q] = vp[s:s + K[0], h:h + K[1], d:d + K[2]].ravel()
    return out
def views(b, idx):
    # what networks 2 and 3 see at each place: the close view then the wide view
    x = b['x'].astype(np.float32); return np.concatenate([grab(padded(x, CFG['KF']), idx, CFG['KF']), grab(padded(coarse(x), CFG['KC']), idx // CFG['CO'], CFG['KC'])], 1)
class Net:
    # one hidden layer, or two when h2 > 0
    def __init__(self, nin, hidden, rng, h2=0):
        he = lambda a, b: (rng.normal(0, 1, (a, b)) * np.sqrt(2 / a)).astype(np.float32)
        self.W1 = he(nin, hidden); self.b1 = np.zeros(hidden, np.float32); self.Wm = he(hidden, h2) if h2 else None; self.bm = np.zeros(h2, np.float32) if h2 else None
        last = h2 or hidden; self.W2 = (rng.normal(0, 1, (last, 1)) * np.sqrt(1 / last)).astype(np.float32); self.b2 = np.zeros(1, np.float32)
    def params(self): return [self.W1, self.b1, self.W2, self.b2] + ([self.Wm, self.bm] if self.Wm is not None else [])
    def head(self, H):
        # from the first hidden layer's sums (before the bend) to the answer; H has the units last
        A = np.maximum(0, H)
        if self.Wm is not None: A = np.maximum(0, A @ self.Wm + self.bm)
        return (A @ self.W2)[..., 0] + self.b2[0]
    def forward(self, X):
        self.A1 = np.maximum(0, X @ self.W1 + self.b1); self.A2 = np.maximum(0, self.A1 @ self.Wm + self.bm) if self.Wm is not None else self.A1; return (self.A2 @ self.W2 + self.b2)[:, 0]
    def train(self, X, y, epochs=14, batch=512, lr=1e-3, wd=1e-4, rng=None, posw=1.0):
        P = self.params(); m = [np.zeros_like(p) for p in P]; v = [np.zeros_like(p) for p in P]; t = 0; n = len(X)
        for ep in range(epochs):
            order = rng.permutation(n)
            for a in range(0, n, batch):
                i = np.sort(order[a:a + batch]); xb, yb = X[i].astype(np.float32), y[i]; z = self.forward(xb); p = 1 / (1 + np.exp(-np.clip(z, -30, 30)))
                g = ((p - yb) * np.where(yb > 0.5, posw, 1.0) / len(i))[:, None].astype(np.float32); gW2 = self.A2.T @ g; gb2 = g.sum(0); g2 = g @ self.W2.T; grads = None
                if self.Wm is not None:
                    g2 = g2 * (self.A2 > 0); gWm = self.A1.T @ g2 + wd * self.Wm; gbm = g2.sum(0); g1 = (g2 @ self.Wm.T) * (self.A1 > 0)
                else: g1 = g2 * (self.A1 > 0)
                gW1 = xb.T @ g1 + wd * self.W1; gb1 = g1.sum(0); grads = [gW1, gb1, gW2, gb2] + ([gWm, gbm] if self.Wm is not None else [])
                t += 1; step = lr * (0.5 ** (ep // 5))
                for k, (p_, g_) in enumerate(zip(P, grads)):
                    m[k] = 0.9 * m[k] + 0.1 * g_; v[k] = 0.999 * v[k] + 0.001 * g_ * g_; p_ -= step * (m[k] / (1 - 0.9 ** t)) / (np.sqrt(v[k] / (1 - 0.999 ** t)) + 1e-8)
    def save(self, path):
        d = dict(W1=self.W1, b1=self.b1, W2=self.W2, b2=self.b2)
        if self.Wm is not None: d.update(Wm=self.Wm, bm=self.bm)
        np.savez(path, **d)
    @staticmethod
    def read(path):
        z = np.load(path); n = Net.__new__(Net); n.W1, n.b1, n.W2, n.b2 = z['W1'], z['b1'], z['W2'], z['b2']; n.Wm = z['Wm'] if 'Wm' in z else None; n.bm = z['bm'] if 'bm' in z else None; return n
def conv_all(vol, W, b, K):
    vp = padded(vol, K); return np.stack([fftconvolve(vp, W[:, k].reshape(K)[::-1, ::-1, ::-1], mode='valid') + b[k] for k in range(W.shape[1])])
def up(a, shape):
    CO = CFG['CO']; return np.repeat(np.repeat(np.repeat(a, CO, -3), CO, -2), CO, -1)[..., :shape[0], :shape[1], :shape[2]]
def gate_logit(n1, xc): return n1.head(np.moveaxis(conv_all(xc, n1.W1, n1.b1, CFG['KC']), 0, -1))
def look(n1, x, thr): return up(gate_logit(n1, coarse(x)) > thr, x.shape)
def logit_all(net, x):
    nf = CFG['KF'][0] * CFG['KF'][1] * CFG['KF'][2]; fine = conv_all(x, net.W1[:nf], net.b1, CFG['KF']); wide = up(conv_all(coarse(x), net.W1[nf:], np.zeros_like(net.b1), CFG['KC']), x.shape)
    return net.head(np.moveaxis(fine + wide, 0, -1))
def trace(cost, bend, start=None, RH=4, RD=2):
    # the cheapest unbroken line through cost[step, h, d]: at most RH up or down and RD across per step
    n, nh, nd = cost.shape; tot = cost[0].copy() if start is None else cost[0] + start; back = np.zeros((n, nh, nd), np.int8); moves = [(dh, dd) for dh in range(-RH, RH + 1) for dd in range(-RD, RD + 1)]
    for e in range(1, n):
        best = np.full((nh, nd), 1e30, np.float32); arg = np.zeros((nh, nd), np.int8); pad = np.pad(tot, ((RH, RH), (RD, RD)), constant_values=1e30)
        for mi, (dh, dd) in enumerate(moves):
            c = pad[RH - dh:RH - dh + nh, RD - dd:RD - dd + nd] + bend * (abs(dh) + abs(dd)); better = c < best; best[better] = c[better]; arg[better] = mi
        tot = best + cost[e]; back[e] = arg
    h, d = np.unravel_index(tot.argmin(), tot.shape); path = np.zeros((n, 2), np.int32)
    for e in range(n - 1, -1, -1):
        path[e] = (h, d); dh, dd = moves[back[e, h, d]]; h -= dh; d -= dd
    return path
def maps(b, nets, thr):
    # the networks' answers over a block, at the line's steps
    n1, n2, n3, n4 = nets; x = b['x']; st = CFG['STRIDE']; gate = look(n1, x, thr); full2 = np.where(gate, logit_all(n2, x), -20.0); near = full2 > CFG['NEAR']
    return dict(logit=full2[::st].astype(np.float32), tip=np.where(near, logit_all(n3, x), -20.0)[::st].astype(np.float32), back=np.where(near, logit_all(n4, x), -20.0)[::st].astype(np.float32), gate=float(gate.mean()), ns=x.shape[0])
def decide(mp, cfg=None):
    C = cfg or CFG; st = C['STRIDE']; logit = mp['logit']; ns = mp['ns']; cost = np.minimum(6, np.log1p(np.exp(-np.clip(logit, -20, 20))))
    def best_place(raw):
        heat = np.where(raw > -20, ndimage.uniform_filter(raw, 3, mode='nearest'), -1e30); at = np.array(np.unravel_index(heat.argmax(), heat.shape)); at[0] *= st; return at, float(heat.max())
    at, conf = best_place(mp['tip']); foramen = at if conf > C['TH3'] else None; at4, conf4 = best_place(mp['back']); lingula = at4 if conf4 > C['TH4'] else None
    e0 = 0; start = None
    if foramen is not None:
        e0 = int(round(foramen[0] / st)); hh, dd = np.mgrid[0:logit.shape[1], 0:logit.shape[2]]; start = np.where((abs(hh - foramen[1]) <= 3) & (abs(dd - foramen[2]) <= 3), 0, 50).astype(np.float32)
    path_e = trace(cost[e0:], C['BEND'] * st, start); n = len(path_e); lp = logit[e0 + np.arange(n), path_e[:, 0], path_e[:, 1]]
    sm = ndimage.median_filter(lp, 2 * max(1, max(3, 9 // st) // 2) + 1, mode='nearest')
    v = np.clip(lp, -3, 3) - C['TH']; first_e = 0; last_e = -1
    if foramen is not None:
        cs = np.cumsum(v)
        if cs.max() > C['LEAST']: last_e = int(cs.argmax())
    if last_e < 0:
        best = C['LEAST']; run = 0.0; a = 0
        for q in range(n):
            if run <= 0: run = 0.0; a = q
            run += v[q]
            if run > best: best = run; first_e, last_e = a, q
        if last_e < 0: return None
    if lingula is not None and lingula[0] / st - (e0 + first_e) >= 20 / MM / st: last_e = int(round(lingula[0] / st)) - e0
    es = (e0 + np.arange(n)) * st; full = np.stack([np.interp(np.arange(ns), es, ndimage.uniform_filter1d(path_e[:, k].astype(np.float32), 3, mode='nearest')) for k in (0, 1)], 1)
    return dict(line=full, first=int((e0 + first_e) * st), last=int(min(ns - 1, (e0 + last_e) * st)), foramen=foramen, lingula=lingula, conf=conf, conf4=conf4, sure=np.interp(np.arange(ns), es, sm), gate=mp['gate'])
def run(b, nets, thr): return decide(maps(b, nets, thr))
def score(b, r):
    cl = b['cl']; have = np.nonzero(~np.isnan(cl[:, 0]))[0]; f, l = have[0], have[-1]
    if r is None: return dict(name=b['case'][11:] + str(b['side']), none=True)
    a, z = r['first'], r['last']; lo, hi = max(a, f), min(z, l)
    if hi - lo < 5: e = np.array([99.0])
    else:
        ok = ~np.isnan(cl[lo:hi + 1, 0]); e = (np.hypot(r['line'][lo:hi + 1, 0] - cl[lo:hi + 1, 0], r['line'][lo:hi + 1, 1] - cl[lo:hi + 1, 1]) * MM)[ok]
    ok2 = ~np.isnan(cl[f:l + 1, 0]); eo = (np.hypot(b['line'][f:l + 1, 0] - cl[f:l + 1, 0], b['line'][f:l + 1, 1] - cl[f:l + 1, 1]) * MM)[ok2]
    return dict(name=b['case'][11:] + str(b['side']), none=False, med=float(np.median(e)), mean=float(e.mean()), p90=float(np.percentile(e, 90)), w1=float((e <= 1).mean()), w2=float((e <= 2).mean()), old=float(np.median(eo)), front=float((a - f) * MM), back=float((z - l) * MM),
                tip=float(np.linalg.norm(r['foramen'] - b['tip']) * MM) if r['foramen'] is not None else np.nan, tipb=float(np.linalg.norm(r['lingula'] - b['tipb']) * MM) if r['lingula'] is not None else np.nan, gate=r['gate'], shared=float(max(0, hi - lo) / max(1, l - f)))
def report(rows, title):
    R = [r for r in rows if not r['none']]; g = lambda k: np.array([r[k] for r in R]); n0 = len(rows) - len(R)
    print(f"{title}: {len(rows)} sides, {n0} with no line offered | old tracer typical miss {np.median(g('old')):.2f} mm")
    print(f"   line: typical side {np.median(g('med')):.2f} mm, mean of side means {g('mean').mean():.2f}, worst-tenth-of-steps typically {np.median(g('p90')):.1f} | steps within 1 mm {100 * g('w1').mean():.0f}%, within 2 mm {100 * g('w2').mean():.0f}% | sides typically under 1 mm: {int((g('med') < 1).sum())}, under 2: {int((g('med') < 2).sum())}, over 3: {int((g('med') > 3).sum())}")
    t = g('tip'); print(f"   front end: {np.median(np.abs(g('front'))):.1f} mm off typically, within 3 mm on {int((np.abs(g('front')) <= 3).sum())}, over 8 mm on {int((np.abs(g('front')) > 8).sum())} | foramen found on {int((~np.isnan(t)).sum())}, typically {np.nanmedian(t):.1f} mm from the marked tip, within 3 mm on {int((t <= 3).sum())}")
    tb = g('tipb'); print(f"   lingula found on {int((~np.isnan(tb)).sum())}, typically {np.nanmedian(tb):.1f} mm from the marked back tip, within 3 mm on {int((tb <= 3).sum())}, over 8 mm on {int((tb > 8).sum())}")
    print(f"   back end: {np.median(np.abs(g('back'))):.1f} mm off typically, within 3 mm on {int((np.abs(g('back')) <= 3).sum())}, over 8 mm on {int((np.abs(g('back')) > 8).sum())} | share of marked canal covered {100 * g('shared').mean():.0f}% | looked-at region {100 * g('gate').mean():.0f}% of block")
    w = np.argsort(-g('mean'))[:6]; print('   worst:', [(R[i]['name'], round(R[i]['mean'], 1)) for i in w], flush=True)
