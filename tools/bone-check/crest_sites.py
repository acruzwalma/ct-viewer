# Toothless sites over the nerve canal in a case, with where the clinicians' mandible ends on an upright line through each: the true crest.
import sys, os, json, numpy as np
S = '/tmp/claude-0/s/353964238383/scratchpad/'
for case in sys.argv[1:]:
    src = f'{S}tfc/{case}.npz'
    if not os.path.exists(src): continue
    z = np.load(src); l = z['l']; sx, sy, sz = z['sp']; nk, nj, ni = l.shape
    M = l == 1; T = l >= 8; sites = []
    for c in (3, 4):
        kk, jj, ii = np.nonzero(l == c)
        if len(kk) < 50: continue
        j0 = jj.min()
        for n, mm in enumerate(np.arange(3, 46, 3)):
            j = int(round(j0 + mm / sy)); sel = np.abs(jj - j) <= max(1, round(0.5 / sy))
            if sel.sum() < 3: continue
            ck, ci = int(round(kk[sel].max())), int(round(ii[sel].mean()))   # the canal's top here
            # the middle of the ridge 8 mm above the canal, to stand the line in
            k8 = min(nk - 1, ck + int(round(8 / sz))); w = int(round(8 / sx)); row = M[k8, j, max(0, ci - w):ci + w + 1]
            il = int(round(np.median(np.nonzero(row)[0]) + max(0, ci - w))) if row.sum() >= 3 else ci
            col = M[:, j, il]; k = ck
            while k < nk and not col[k] and (k - ck) * sz < 6: k += 1
            if k >= nk or not col[k]: continue
            top = k; gap = 0
            while k < nk - 1:
                k += 1
                if col[k]: top = k; gap = 0
                else:
                    gap += 1
                    if gap * sz > 1.0: break
            height = (top - ck) * sz
            if height < 3 or height > 30: continue
            r = int(round(2.0 / sx)); k1 = min(nk, top + int(round(4 / sz)))
            if T[ck:k1, max(0, j - r):j + r + 1, max(0, il - r):il + r + 1].any(): continue      # a tooth, crown or implant in the way: not a toothless site
            if l[top + 1:k1, j, il].any(): continue                                               # something else labelled just above (the other jaw)
            if top + int(round(3 / sz)) >= nk: continue
            # a real ridge of the jaw's body: bone under the canal, the jaw at least 6 mm wide half way up, and bone to both sides 2 mm under the crest
            cb = int(kk[sel].min()); under = 0; k = cb - 1
            while k >= 0 and (col[k] or under * sz < 1.0) and (cb - k) * sz < 12:
                under += 1 if col[k] else 0; k -= 1
            if under * sz < 4: continue
            mid = M[(ck + top) // 2, j, :]; a = il
            while a > 0 and mid[a - 1]: a -= 1
            b = il
            while b < ni - 1 and mid[b + 1]: b += 1
            if not mid[il] or (b - a) * sx < 6: continue
            k2 = top - int(round(2 / sz)); e = int(round(1.5 / sx))
            if not (M[k2, j, il - e] and M[k2, j, il + e]): continue
            # what hangs over it: the nearest tooth, crown, bridge or implant label on the line within 14 mm above the crest
            kb = min(nk, top + 1 + int(round(14 / sz))); r1 = int(round(1.0 / sx)); over = np.nonzero(T[top + 1:kb, j - r1:j + r1 + 1, il - r1:il + r1 + 1].any((1, 2)))[0]
            # how flat the ridge is here: the crest's height 1.5 mm to each side, for telling slopes from tops
            sites.append({'jaw': 'lower', 'want': 1, 'dirK': -1, 'side': c, 'i': il, 'j': j, 'crestK': top + 0.5, 'heightMm': round(float(height), 2), 'over': None if len(over) == 0 else round(float(over[0] * sz), 1)})
    # the upper jaw: under each sinus, on a grid 4 mm apart, upright lines from the sinus floor down through the jaw to its crest
    U = l == 2
    for c in (5, 6):
        kk, jj, ii = np.nonzero(l == c)
        if len(kk) < 200: continue
        for j in range(jj.min(), jj.max() + 1, max(1, int(round(4 / sy)))):
            for i in range(ii.min(), ii.max() + 1, max(1, int(round(4 / sx)))):
                col = l[:, j, i]; ks = np.nonzero(col == c)[0]
                if len(ks) < 3: continue
                fk = int(ks.min()); k = fk - 1
                while k > 0 and not U[k, j, i] and (fk - k) * sz < 3: k -= 1
                if k <= 0 or not U[k, j, i]: continue
                bottom = k; gap = 0
                while k > 0:
                    k -= 1
                    if U[k, j, i]: bottom = k; gap = 0
                    else:
                        gap += 1
                        if gap * sz > 1.0: break
                height = (fk - bottom) * sz
                if height < 1.5 or height > 25 or bottom - int(round(4 / sz)) < 0: continue
                r = int(round(2.0 / sx)); k0 = max(0, bottom - int(round(4 / sz)))
                if T[k0:fk, max(0, j - r):j + r + 1, max(0, i - r):i + r + 1].any(): continue
                if l[k0:bottom, j, i].any(): continue
                sites.append({'jaw': 'upper', 'want': 2, 'dirK': 1, 'side': c, 'i': i, 'j': j, 'crestK': bottom - 0.5, 'heightMm': round(float(height), 2)})
    json.dump({'dims': [ni, nj, nk], 'spacing': [float(sx), float(sy), float(sz)], 'sites': sites}, open(f'{S}tfc/{case}.sites.json', 'w'))
    print(case, sum(x['jaw'] == 'lower' for x in sites), 'lower and', sum(x['jaw'] == 'upper' for x in sites), 'upper toothless sites', flush=True)
