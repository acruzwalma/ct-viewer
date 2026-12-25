# How the panoramic's handling of teeth was checked

The scripts as they were run; nothing in the build uses them, and the paths point at a scratch
folder.

- `teeth_pts.py` samples places inside every tooth the ToothFairy2 clinicians labelled;
  `tm3.js` opens each scan in the viewer and averages the slab's weight at those places (1 at
  the slab's middle, 0 outside it); `teeth_score.py` gives the share of each kind of tooth
  shown faintly or lost.
- `ph.js` records a fingerprint, the values and a picture of each scan's panoramic under a tag,
  for comparing one build with another; `pt.js` times the panoramic in two builds.
