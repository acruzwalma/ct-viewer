# How bone height was checked

The scripts as they were run; nothing in the build uses them, and the paths in them point at a
scratch folder.

- `bh3.js` places a test implant at toothless sites chosen by eye on public scans, confirms the
  nerve canals, and saves the view along each implant at two turns with the measured line on it.
- `bh4.js` prints the scan's values along those lines against the scan's bone level.
- `bh1.js` drives the feature with a real mouse: the switch, Edit, sliding each mark, Reset,
  Done, an implant moved after an edit, and the print-out.
