# How the nerve canal networks were made

These are the scripts as they were run, kept so the networks in `src/viewer/nerve.nets.ts` can be
made again. They are not part of the viewer and nothing in the build uses them. The paths inside
them point at a scratch folder and need changing before a re-run.

1. `pipe.sh` for each scan of the ToothFairy2 set: `rget.py` fetches it, `conv.py` turns it into
   DICOM slices, `cap.js` opens it in the viewer and captures exactly what the nerve worker is
   handed for each side (the straightened block), and `post.py` lays the clinician's canal labels
   into that block.
2. `prep.py` puts each block on the scale the worker uses (0.6 mm, values from the jaw's own bone).
3. `train3.py` trains the four networks (`nlab3.py` holds them and the line-finding) on the scans
   whose number is not divisible by 5, and scores the rest.
4. `tune.py` tries the line-finding's few settings on the held-back scans whose number ends in 5;
   `final.py` scores the ones ending in 0, once.
5. `export_nets.py` writes the networks into `src/viewer/nerve.nets.ts`. `nrun.mjs` and `cmp.py`
   check that the worker and `nlab3.py` give the same line on the same block; `tf1.js` and
   `score.py` score the viewer itself in three dimensions.

As run for the networks in the viewer: `KF=577 H2=64 H2B=16 NPOS=300 ROUNDS=3` for training, then
`BEND=0.03 TH3=-6` for the line.
