# The tracer's line against the canal a clinician marked in 3D. Distances in mm, in three dimensions.
import sys, json, os, numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree
S = '/tmp/claude-0/s/353964238383/scratchpad/tf2/'
def score(case, tag='trace'):
    p = f'{S}{tag}/{case}.json'
    if not os.path.exists(p): return []
    t = json.load(open(p)); sp = np.array(t['spacing']); lab = np.load(f'{S}lab/{case}.npy'); out = []
    canals = {}
    for v in (3, 4):
        z, y, x = np.nonzero(lab == v)
        if len(x) < 200: continue
        pts = np.stack([x, y, z], 1) * sp
        # the canal's middle line: the label thinned to one point per 1 mm along its longest direction (front to back)
        order = np.argsort(pts[:, 1]); pts = pts[order]
        canals[v] = pts
    for si, s in enumerate(t['sides']):
        P = np.array(s['points']).reshape(-1, 3)[s['first']:s['last'] + 1] * sp
        if not canals: continue
        best = None
        for v, pts in canals.items():
            tree = cKDTree(pts); d, _ = tree.query(P)
            if best is None or np.median(d) < np.median(best[1]): best = (v, d, pts)
        v, d, pts = best
        # the middle of the marked canal near each traced point: the mean of the marked voxels within 2.5 mm of the nearest one
        tree = cKDTree(pts); _, idx = tree.query(P); mids = np.array([pts[tree.query_ball_point(pts[i], 2.5)].mean(0) for i in idx]); dm = np.linalg.norm(P - mids, axis=1)
        back = cKDTree(P).query(pts)[0]
        # the two ends of the marked canal: its front end (the foremost tenth, lowest y) and its top end (the highest tenth)
        front = pts[np.argsort(pts[:, 1])[:max(30, len(pts) // 40)]].mean(0); top = pts[np.argsort(-pts[:, 2])[:max(30, len(pts) // 40)]].mean(0)
        up = np.abs(P[:, 2] - mids[:, 2])
        out.append(dict(case=case, side=si, state=s['state'], foramen=bool(s['foramen']), mean=float(dm.mean()), median=float(np.median(dm)), p90=float(np.percentile(dm, 90)), within2=float((dm <= 2).mean()), within1=float((dm <= 1).mean()), inside=float((d <= 0.31).mean()), covered=float((back <= 3).mean()), startOff=float(np.linalg.norm(P[0] - front)), endOff=float(np.linalg.norm(P[-1] - top)), updown=float(np.median(up)), canalLen=float(len(pts))))
    return out
if __name__ == '__main__':
    tag = os.environ.get('TAG', 'trace'); rows = []
    for c in sys.argv[1:]: rows += score(c, tag)
    for r in rows: print(f"{r['case'][11:]} side {r['side']} {r['state']:8s}{' F' if r['foramen'] else '  '} | to the canal's middle: median {r['median']:.1f} mean {r['mean']:.1f} worst-tenth {r['p90']:.1f} mm | within 1 mm {100*r['within1']:.0f}% within 2 mm {100*r['within2']:.0f}% inside the canal {100*r['inside']:.0f}% | canal covered {100*r['covered']:.0f}% | start off {r['startOff']:.0f} end off {r['endOff']:.0f} mm")
    if rows:
        g = lambda k: np.array([r[k] for r in rows])
        print(f"ALL {len(rows)} sides: median distance {np.median(g('median')):.1f} mm (mean of means {g('mean').mean():.1f}) | traced points within 1 mm {100*g('within1').mean():.0f}%, within 2 mm {100*g('within2').mean():.0f}%, inside the marked canal {100*g('inside').mean():.0f}% | marked canal covered {100*g('covered').mean():.0f}% | sides with median under 1.5 mm: {(g('median')<1.5).sum()}, under 3: {(g('median')<3).sum()}")
        json.dump(rows, open(f'{S}{tag}/scores.json', 'w'))
