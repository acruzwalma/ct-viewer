# How the sinus finder was checked

The scripts as they were run, kept so the checks can be made again. Nothing in the build uses
them, and the paths inside them point at a scratch folder.

- `scrop.mjs` runs a sinus finder (the worker's source, or another file named by `SRC`) on saved
  inputs from the 28 public scans: whole, with the top cut off at several heights above the sinus
  floor, and with the cheek emptied to air. The truth is what the finder in the viewer finds on the
  whole scan, which was checked by eye.
- `scap.js` captures what the finder's worker is given for a scan opened in the viewer;
  `sinlab.py` lays the ToothFairy2 clinicians' sinus labels on the same grid; `srun2.mjs` runs a
  finder on the captured inputs; `sinscore.py` scores it against those labels.
