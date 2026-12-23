# How bone height was checked

The scripts as they were run; nothing in the build uses them, and the paths in them point at a
scratch folder.

- `bh3.js` places a test implant at toothless sites chosen by eye on public scans, confirms the
  nerve canals, and saves the view along each implant at two turns with the measured line on it.
- `bh4.js` prints the scan's values along those lines against the scan's bone level.
- `bh1.js` drives the feature with a real mouse: the switch, Edit, sliding each mark, Reset,
  Done, an implant moved after an edit, and the print-out.

## The crest, against clinicians' outlines

- `crest_get.py` fetches the ToothFairy2 label volumes (CC BY-SA 4.0) for the held-back scans;
  `crest_sites.py` finds toothless ridge sites over the canal (and under the sinuses) and where
  the clinicians' jaw ends on an upright line through each: the true crest.
- `cr1.js` opens each scan in the viewer and records the scan's values and the viewer's jaw
  separation along each line; `crest_score3.py`, `crest_score4.py` and `crest_score5.py` score
  trial finders on those records (one level for the scan, a local level, the jaw separation as
  a filter and as a check, the implant's top as the expected place).
- `cr2.js` runs the finder as built into the viewer (`viewer.crestOn`) on the same sites, and
  `crest_built.py` gives its numbers: the ones quoted in the main README.
