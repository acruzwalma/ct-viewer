# CT Viewer

A fast browser viewer for CT and cone-beam CT scans stored as DICOM. Scans are read on the
device and never uploaded. Not a medical device; not for diagnostic use.

## What it does

- Opens a folder of DICOM slices, loose files, or a zip (drag and drop or the Open menu). While
  a scan is read, the home screen shows a ring that closes as the work is done, with the
  percentage in its middle; the scan appears when all of it is in.
  On Chrome and Edge it can reopen the last scan; only a pointer to the folder is kept, on the device.
- Shows linked axial, coronal and sagittal views, one large and two small by default, framed
  on the anatomy rather than the surrounding air.
- Each view has a slice slider, an enlarge button and a reset button. Crosshair lines can be
  dragged one plane at a time.
- Tools: crosshair, scroll, contrast, pan, zoom. Zoom is linked across views unless switched off.
- Brightness presets in one menu, with the values shown beside the pointer while adjusting.
- One-click panoramic: finds the jaws automatically, with or without teeth, and unrolls a
  curved slab that follows the bone at every height from the chin to the condyles. Click a
  point on it to bring every view there. Teeth that stand to one side of the bone's middle (a
  third molar inside the front of the ramus or out in the tuberosity, a canine in the palate)
  are brought in: at the heights where teeth are, the slab moves over to enamel standing alone
  to one side, and is made thicker, there only, where enamel still reaches past it. Measured on
  the 1979 teeth clinicians labelled in 94 held-back ToothFairy2 scans, by how much of each
  tooth the slab takes in: third molars shown faintly went from 7 of 158 to 2 (both cut off by
  the top of their scan), incisors from 12 to 7, 61 teeth are taken in better and none worse.
  Every panoramic changes a little with it (on the 28 public scans, at most 2% of the picture by
  more than 2% of its brightness range), and it takes about 0.05 s longer to make. Teeth are
  known by enamel alone, so a tooth with no enamel in the scan is not brought in.
- Cross-sections along the jaw, beside the panoramic: five upright slices, 2 mm apart and 1 mm
  thick, standing square to the arch at the spot clicked on the panoramic or the axial view,
  cheek side on the left. The wheel, over them or over the panoramic,
  steps them 1 mm along the jaw (Ctrl-wheel zooms), and lines on the panoramic
  and the axial view show where they are. They are flat planes, so distances and angles
  measured on them are true. Nothing is computed for them until the Panoramic view is opened.
- 3D view: the scan ray cast on the graphics card as shaded bone, skin, teeth and metal, or an
  X-ray-like projection. Drag to turn it, and click a point on it to bring the slice views there.
- Occlusal view: with one jaw showing, a button snaps the 3D model square onto the occlusal
  plane, the lower jaw from above and the upper from below. The plane is fitted through the
  middle of where the jaws meet at each step along the jaw curve (the tooth contacts, or the gap
  where there are none), leaving out steps that lie well off it. With no teeth of both jaws
  meeting it is only the middle of the gap, and is labelled as estimated.
- Abutment angles: a small floating window lists the angle between the selected implant's path
  of draw and each other implant's in the same jaw, and the two furthest apart, live while
  implants and abutments are adjusted. Angles up to a limit the user sets show green, larger
  ones red. The limit is the user's to choose for their abutment system; 10° is only where the
  box starts.
- The jaws as separate parts: three buttons on the 3D view show the whole scan, the upper jaw and
  skull alone, or the lower jaw alone, each with the implants in it (the selected implant always
  shows, and “All implants” brings back the others, so a path of draw can be seen against the
  opposing teeth); everything that works on the
  whole model works on one jaw. “Look down the path of draw” in an implant's menu turns the model
  to look straight down its path with only its own jaw showing; choosing the other jaw from there
  turns the view round to look along the same path at the opposing teeth. The two jaws are separated in the
  background shortly after the 3D view first opens, in about half a second to a second: marks for each jaw are grown through the bone, thickest
  bone first, so they meet at the jaw joints and at the contacts between teeth. Each ramus is
  found for what it is (bone to the side of the head, behind the teeth, standing unbroken through
  the occlusal plane), followed through the bone up to its joint, and given to the lower jaw
  first; and bone above the occlusal plane well away from the jaws is skull from the start, so
  the lower jaw cannot pass the joint. That holds where a scan stops short of the joints, or a
  metal crown sits beside the ramus. Where a piece ends
  up with the wrong jaw, “Adjust segmentation” lets it be painted over (right-drag) and moved to
  the other jaw, or removed from both (for streaks from metal). The brush takes the voxels of
  the jaw on show that lie under its circle, from the surface to a depth equal to the circle's
  width, and no others; they are shown in red until Apply gives them away. A stroke or click that
  starts on paint rubs out the paint under the brush, and Ctrl+Z or Undo takes a stroke or a
  change back. The spine and the other bones of the neck are a part of their own, shown
  with neither jaw, so the back of the upper jaw is clear to look at. Picking any tool other than Browse leaves the adjusting by itself (paint not yet applied is dropped; changes already applied stay).
- What is got ready after a scan appears, and in what order: the panoramic, then the 3D copy,
  then the jaws, the sinuses and the nerve canals. The first two are made on the page's own
  thread in pieces of about 10 ms, shorter and further apart while the user is scrolling or
  dragging, so the slices stay smooth meanwhile; a view the user switches to is made ahead of
  the other; and the nerve canals' preparation waits while the user is busy. (On a computer with
  two cores or fewer the two nerve canals share one worker.)
- A scan opens at its middle height; a moment later the views go to the occlusal plane instead
  (first to the panoramic's quick estimate of the bite, then to the plane fitted when the jaws
  are separated; not if the user has moved the height themselves), so that the cross-sections
  start on the teeth and not, in a tall scan, up in the sinuses. On 28 public scans that
  starting height is within 0.6 mm of the fitted plane.
- The maxillary sinuses, found in the background a few seconds after a scan opens: each is
  outlined where a slice or cross-section cuts it, and its floor is a line on the panoramic. An
  implant near one says how much bone lies between them in the “Implants & measurements” list
  (“sinus 1.8 mm”), in red under 2 mm, or how far its tip has gone in (“0.5 mm into the
  sinus”). Sinus, on the tool rail, turns the outlines and those distances on and off (off when the
  viewer is first used; it remembers the choice), and says whether both, one or none were found. What is found is the air of the sinus and whatever lines its floor, down
  to the bone.
- The nerve canals of the lower jaw (Nerve, on the tool rail). A few seconds after a scan opens
  the viewer has worked out each canal, from the mental foramen to the lingula: it straightens that side
  of the jaw along the jaw curve at the scan's full detail, and four small networks look at it.
  One says where canal could be at all; one says how much each place looks like canal, seeing it
  closely and with the jaw around it; one finds the mental foramen and one the lingula. The line
  is the cheapest unbroken one through the second network's answer, begun at the foramen and
  ended at the lingula. The networks were learned from cone-beam scans in which clinicians had
  marked the canals in three dimensions (see Credits). Nothing is drawn until Nerve is clicked.
  Then both canals appear in amber, dashed, at their own width (3 mm), with handles: a diamond at
  each end (the mental foramen and the lingula) and round ones between. The pointer shows what a
  press will do: over a point it becomes a hand and the point grows (it will be moved); over the
  canal away from any point a faint “+” appears (a point will be added). A press within 3 mm of
  one of the user's points takes that point, so points do not pile up. Dragging on the panoramic
  moves a point along the jaw and in height, and leaves its depth to the networks; dragging in a
  cross-section sets height and depth (an end keeps its place along the jaw there, and is moved
  along it on the panoramic). The user's points always win: the line passes through each of them
  however steep that makes it, between two of them less than 15 mm apart it is a smooth curve of
  their own with no say for the networks, and a point dragged past an end carries the canal on to
  it. Delete, or a right-click on the panoramic, removes the point last touched; Ctrl+Z takes back
  the last change. “Redraw”, for the side last touched, clears that canal to be put down by
  clicks along it on the panoramic, from the mental foramen to the lingula (the line then follows
  those points alone), which is the quick way where a lesion has thrown the proposal off; “Back
  to proposal” gives that side its proposal back.
  Confirm makes the canals being changed the user's: green,
  solid, locked, and measured. Only then does an implant near one say “nerve 2.4 mm” in the list
  (red under 2 mm, or how far it is into the canal), with a line from the selected implant to the
  canal where a view holds both ends. The first click on Nerve opens both canals like this (going
  to the panoramic view if another is showing); after that the button opens a small menu: the
  canals on or off (off, they are neither drawn nor measured against), and “Edit right canal” or
  “Edit left canal”, which makes that one amber and changeable again while the other stays
  green and measured. The canals are changed only in the panoramic view, on the panoramic itself
  and in its cross-sections: in the slice views and the 3D view they are shown but cannot be
  moved, and switching to one of those while changing a canal puts the tool down, the changes
  kept and that canal left amber, unmeasured, until it is confirmed.
- Cut: click the two ends of something, on any view or on the 3D model, to get the true distance
  between them and a slice through both, in which angled structures such as zygomatic implants
  appear straight. The cut is shown large with the three slice views beside it. The wheel or a
  slider turns it about the line, which stays put on screen. Click an end's circle on a slice view
  to bring the slices to it, or drag it to adjust it. Dragging a line on a slice view gives a slice
  standing square to that view.
- Virtual implants: click where the top goes, then where the tip goes, on any view, the
  panoramic or the 3D model; the implant follows the pointer between the clicks and its length
  snaps to the nearest size. A double-click gives a standard upright 4.0 × 10 mm. Afterwards it
  moves in the directions of the picture it is dragged on (along the jaw on the panoramic, cheek
  to tongue on a cross-section), the round handle at its tip tilts it about its top. Each
  implant carries a short label on itself and nothing beside it, so the bone round it stays
  clear: the first three characters of a name the user can give it (a tooth number, say), or its
  number. A click on the selected implant's label opens its menu: name, diameters and lengths,
  abutment and views. Its size and what its abutment says are in the “Implants & measurements”
  list in the top bar, which can be dragged out by its heading to float over the views. Each implant is an object in the scan, so every view
  shows exactly where its own plane cuts it. A dashed line marks 1.5 mm of clearance. A click on
  an implant selects it without moving it (it only moves once dragged 3 pixels), and Ctrl+Z takes
  back the last change to an implant, step by step. A button on
  the cross-sections brings them to the implant, going to the next one with each click. A view along
  the implant, which the wheel turns about it, is there for implants set at an angle.
- Angled abutments on an implant: none, a chosen standard angle (0, 17, 30, 45, 60°) or the best
  fit. The path of draw shows as a see-through blue shadow that fades with distance. It is aimed
  at the middle of the teeth beside the implant (taken from the jaw curve at crown height), or
  upright, and the list says how far off it is. A handle turns the abutment about the implant,
  and one click makes every other implant's abutment parallel to the chosen one.
- Measurements: distance, angle, and an ellipse region giving mean, spread, range and area.
  Each stays on its slice, can be adjusted or moved, and is listed in the top bar to jump back
  to or copy as text. Points are placed by clicking or dragging.
  A magnifier follows the pointer from choosing the tool until the measurement is placed, and
  arrow keys nudge the last point by 0.1 mm.
- Grey value and millimetre position under the pointer (hold a finger still on touch screens).
- One switch between Slices, Panoramic and 3D (also V, N and T). Both extra views are prepared
  in the background after loading, so switching is immediate.
- The tool rail is in order of use: Browse, Implant, Nerve (a tool the first time, then a menu),
  the Sinus switch, Distance, and More, which opens the rest (Angle, Region, Cut, and the tools
  that stand in for the wheel and mouse buttons) as a menu beside the rail with each tool's key;
  the More button takes the name of a tool chosen from it. The switch between Slices, Panoramic
  and 3D is the largest thing in the top bar. Brightness is one button there that names the
  preset in use (or “Custom”) and opens the presets; keys 1 to 5 still choose them. Full screen
  is in the View menu (and on F).
- Instructions are not kept on the screen. A small ? beside a thing says how it is used when it
  is pointed at, focused or pressed: one in the corner of the views for the tool in hand and the
  view last pointed at, one on the bar while a nerve canal or a bone height is being changed, one
  beside a bone height marked “check” or missing. Only a step that is under way (“now click
  where the tip goes”) or a tool that does nothing where the pointer is, is said on the screen,
  in a small strip over the bottom of the views. “Hints and the ? button” in the View menu
  turns both off.
- In the implants window an implant takes two lines: its size, what it lies near (in red when
  too near), and with Bone height on, “Bone 15.9 mm to nerve” with Edit. The implant's size
  menu keeps the long lengths behind “Longer”, and shows the abutment comparisons only for an
  implant that has an abutment.
- Finger-sized controls on touch screens; tools move to a bottom bar on narrow screens.

## Run it

```bash
npm install
npm run dev
```

`npm run build` writes two self-contained files to `dist/`:

- `CT Viewer.html`, the office copy. Save it on a computer and double-click it; no server or
  installation is needed. Its content security policy forbids every connection, so the browser
  refuses any attempt by the page to send or fetch data.
- `index.html`, the same viewer for hosting on a website.

## Privacy

- Scans are read on the computer and held in memory only. The page has no code that sends data.
- *Close this scan* in the Open menu closes a scan at once, by reloading the page, so every copy
  in memory is dropped. A scan otherwise stays up until it is closed; locking an unattended
  screen is left to the computer.
- *Remember last scan* in the Open menu is off by default. When on, the browser keeps a pointer to
  the last folder or file, including its name.
- The viewer has no accounts and no access log, and does not encrypt anything. Those are left to
  the computer it runs on. Software alone does not make a practice HIPAA compliant.

## How it is put together

| Path | Role |
| --- | --- |
| `src/dicom/sources.ts`, `zip.ts` | Turn a drop, folder or zip into a list of readable files |
| `src/dicom/parse.ts`, `loader.worker.ts`, `pool.ts` | Read headers and decode pixels in background workers |
| `src/dicom/loadStudy.ts` | Group files into series, work out geometry, fill the volume |
| `src/volume.ts` | The voxel block, patient-space geometry (mm, DICOM LPS), slice extraction |
| `src/pano.ts` | Arch detection and panoramic reconstruction |
| `src/viewer/panoPane.ts` | The panoramic view: zoom, pan, brightness, link to the slice views |
| `src/viewer/sectionPane.ts` | The cross-sections along the jaw shown beside the panoramic |
| `src/viewer/volume3d.ts` | The reduced GPU copy of the scan and the ray-casting shader |
| `src/viewer/pane3d.ts` | The 3D view: camera, styles, picking a point on the model |
| `src/viewer/renderer.ts` | WebGL2 drawing: 16-bit slice textures, shader interpolation and windowing |
| `src/viewer/viewer.ts` | The three views, layout and all pointer, wheel, touch input |
| `src/viewer/measure.ts` | Distance, angle and region measurements on any plane: maths, drawing, editing |
| `src/viewer/implants.ts` | Virtual implants: the object, where a plane cuts it, dragging and drawing |
| `src/viewer/nerve.ts`, `nerve.worker.ts`, `nerve.nets.ts` | Proposing the nerve canals (the learned networks are the numbers in `nerve.nets.ts`), the user's corrections, and measuring implants against them |
| `src/viewer/sinus.ts`, `sinus.worker.ts` | Finding the maxillary sinuses, outlining them and measuring implants against them |
| `src/viewer/jaws.ts`, `jaws.worker.ts` | Separating the lower jaw from the rest of the skull, and the corrections to it |
| `src/dicom/jpegLossless.ts` | Decoder for JPEG Lossless scans |
| `src/viewer/angles.ts` | The floating window that compares paths of draw |
| `src/viewer/implant3d.ts` | How an implant and its abutment are drawn on the 3D model: a tapered, threaded metal shape |
| `src/viewer/cutPane.ts` | The cut view: a slice along a drawn line |
| `src/recent.ts` | Remembers the last opened folder, if asked to (file-system handle in IndexedDB) |
| `vite.config.ts` | Folds each build into one file and writes the office copy's security policy |
| `src/main.ts` | Page wiring: toolbar, menus, progress, messages, shortcuts |

## Current limits

- Uncompressed and JPEG Lossless DICOM are read. JPEG 2000, JPEG-LS, lossy JPEG and RLE scans
  are reported, not opened. JPEG Lossless is checked against an uncompressed copy of the same
  scan for both of its forms and all seven predictors; restart intervals and a point transform
  are handled in the decoder but no test file had them.
- One file per slice; single-file multi-frame scans are not read yet.
- A point picked on the 3D model lands on the surface it hits, so the ends of a cut picked there
  should be fine-tuned on the cut view.
- The panoramic has been checked on three real scans from two machines. Implants that angle
  away from the arch (zygomatic, pterygoid) are only partly shown on it; use the slice views. Its curve cannot be adjusted by hand, and distances cannot be measured on it.
- Cross-sections stand upright and follow the curve the panoramic found; they do not tilt with a
  leaning tooth or ridge (the Cut tool does). Their spacing and thickness are fixed. A region's
  grey values are read from the plane's middle, not averaged over its 1 mm thickness.
- Bone height (a switch in the implants window, off to begin with) gives for each implant the
  bone from the crest of the ridge to the top of the nerve canal (lower jaw) or to the floor of
  the sinus (upper jaw), along the implant's own middle line: “Bone 15.7 mm to nerve”.
  The line, a mark across it at each end and the length are drawn on the slices, cross-sections
  and the view along the implant. Edit on an implant's line brings up the view along that
  implant, which holds the whole line, with a knobbed mark at each end to slide along it; Reset
  goes back to what the viewer measures, Done closes it (both are also on a bar over the views).
  The user's marks stand until the implant is moved or turned. How it is measured: the crest is
  where the line goes from soft tissue into bone at or a little above the implant's top (an
  implant is set with its top on the crest or 1 to 2 mm under it, so the way into bone nearest
  1 mm above the top is taken, from 5 mm above the top to 3 mm under it). What counts as bone is
  judged on the line itself: half way between the scan's soft tissue and the brightest bone on
  the line near the top, for half a millimetre in a row. With no such place and the top in soft
  tissue, the first bone within 14 mm along the line is taken; with the top in bone or a tooth,
  the top itself, and the line then ends “from implant top”. A crest that is not where the
  implant's top says it should be (over 3.5 mm above the top or over 1 mm under it), or that
  was not found near the top, carries an amber “check” tag. The canal's top is taken
  where the line comes nearest a canal's middle, less the canal's half width (1.5 mm), and only
  for a canal that has been confirmed and that the line passes within 8 mm of; the sinus floor
  is where the line reaches the sinus the viewer found, set back to the last bone before it.
  With neither on the line (the front of either jaw, or canals not yet confirmed) there is no
  number. The crest was scored against the jaws clinicians outlined on ToothFairy2 scans the
  viewer was never tuned on for anything else: 607 toothless ridge sites over the canal in 89
  scans, with the implant's top stood on the true crest and 1 and 2 mm under it. A crest is
  given at 92 in 100; of those 94 in 100 are within 1 mm, 96 within 2 mm, and 2 more than 3 mm
  off (on the 45 scans kept back from choosing the settings: 93, 94, 98 and 1.6). The first
  version, which used one bone level for the whole scan, gave 86, 89, 92 and 6: that level is
  far too high for some machines' scans, where it found no bone at all. “Check the crest”
  comes up on 57 of the 80 crests more than 1.5 mm off and on 9 of the 1573 within 1 mm. Two
  other checks were tried and left out: taking only bone that the jaw separation calls lower
  jaw changed nothing (and that separation is missing or wrong on the lower jaw at about a
  fifth of these sites), and marking crests more than 1.5 mm from the separation's own edge
  caught 3 more misses for 52 more false marks. Not scored: the upper jaw beyond 33 sites in 7
  scans (86 in 100 within 1 mm), the canal's top and the sinus floor, and implants set far
  from the crest. Healing sockets read low: bone that has not mineralised is not seen.
- Print, on the panoramic, opens a small menu of what the page is to show, and a Print button:
  “Implants and labels” (on when implants are placed), “Nerve canals” (off; offered once the
  Nerve tool has been opened, and drawn as they stand, green where confirmed and amber where
  not, even while they are switched off in the viewer), “Sinus outline” (off; offered when a
  sinus was found) and “Bone height” (off; adds each implant's bone height to the box). The choices are kept until the page is closed. The page is one landscape
  sheet: the panoramic across it (drawn again about 3000 pixels wide, at the brightness the view
  is set to, whatever part the view is zoomed to, less any empty black at its left and right,
  which makes it up to a fifth larger on the public scans), with R, L and a 20 mm bar; and, with
  implants on it, a box under it that lists each implant by its short label with its size and
  the angle of its abutment. The patient's name is left off while “hide patient” is on. The browser's own Print
  (Ctrl+P) gives the same page while the panoramic view is showing. Measurements and the
  cross-section marks are not printed. The page is not life-size: the bar gives its scale.
- Measurements and implants are not saved; they are cleared when another scan is opened or the page closes. The viewer
  says so first: “Close this scan”, and opening another scan over one, bring up “Nothing is
  saved: this program does not save any data. Please take any screenshots you need before
  closing”, with Go back as the first choice. Closing the window or the tab with a scan open
  brings up the browser's own question instead (“Leave site? Changes you made may not be
  saved”, or the like): a page cannot change those words, so the viewer's own reminder is on the
  page for whoever chooses to stay. Nothing is asked on the start screen.
- The "middle of the teeth" an abutment aims at is an estimate: the jaw curve the panoramic found,
  3.5 mm from the bite. It ran within 1 to 2 mm of the middle of the molar crowns on the test
  scans; it has not been checked against the cingulum of front teeth or in a jaw with no teeth.
  "Upright" is the scan's own vertical, so a tilted head tilts it. Abutments are one generic 3 mm shape.
- The jaw separation works on the reduced copy of the scan the 3D model is drawn from (about
  0.5 mm), and it follows bone and tooth as the Bone level sees them. Where upper and lower
  teeth bite tightly together the surface between them is stepped, and part of a crown can end
  up with the wrong jaw; metal fillings and crowns add streaks there. Third molars beyond the
  tooth-bearing part of the jaw curve are the other place to check; and where a scan is cut off
  at the top of a joint, a few millimetres of skull can stay on the head of the condyle.
  “Adjust segmentation” is for those. The separation was checked by eye, slice and model, on 28
  public scans from three makes of machine (25 of them never used while it was being written);
  none had a jaw with no teeth at all. It needs the jaw curve the panoramic finds, so a scan with no jaws in
  it has no jaw menu. The separation and its corrections are not kept when the scan is closed.
- The sinuses are found on the reduced copy of the scan (about 0.5 mm), so the edge of a sinus,
  and with it the distance to an implant, is known to about half a millimetre; the figure errs
  on the small side. A sinus with no air in it (filled completely, or mostly) is not found. Where the scan
  stops at the top within a sinus, what shows of it is found once about 7 to 10 mm of it is in
  view: on the 28 public scans cropped that way, 43 of 45 sinuses with the top cut 10 mm above
  the sinus floor, 30 of 37 at 7 mm and 12 of 23 at 5 mm (before: 14, then none); against the
  sinuses clinicians marked on the large-field scans of the ToothFairy2 set, all of which are cut
  off like that, 8 of 9 on held-back scans and 30 of 45 on the others (before: none and 2), most
  of the rest being sinuses largely filled with soft tissue. Air that reaches the side of the scan
  is the open air round the head and is never called a sinus: with the cheek taken away from the
  public scans the finder used to call such air a sinus on up to 19 of 25 scans, and now on none.
  One thing else was called a sinus in those tests (about 1 cm³, on one scan, with the top cut
  exactly at the sinus floor). The finder was checked by eye on 28 public scans: it found 47 of the
  48 sinuses in view. It needs the jaw separation, which runs in the background as soon as a
  scan is in.
- The nerve canal proposal is a guess to be checked, not a finding, which is why nothing is
  measured against it until the user has made it theirs. How good a guess: the networks were
  learned from 379 scans of the ToothFairy2 set and scored on 95 others they never saw. On the
  49 of those kept untouched until the end (98 canals), the line lies 0.7 mm from the middle of
  the clinician's canal on a typical side (the tracer before it: 5.1 mm), 87% of its length is
  within 2 mm, 2 sides of 98 are more than 3 mm out, and each end is about 1.2 mm from the
  marked end (within 3 mm on about nine sides in ten). Run in the viewer itself on 24 of those
  scans and measured in three dimensions: 0.6 mm on a typical side, 82% of the line inside the
  marked canal. Against the owner's own rough marks on sixteen canals from other machines
  (clicked on the panoramic, so up and down only): 1.4 mm on average, under 2 mm on all sixteen.
  It still goes wrong on some jaws, most often high in the ramus and where the canal is faint,
  and it has seen few scans from machines other than the set's own. On 6 of the set's 480 scans
  the viewer could not straighten the jaw at all, and proposes nothing. The canal's own width is
  not measured: distances assume a 3 mm tube. It follows the panoramic's jaw curve, so it fails
  where that curve leaves the jaw. It adds about 0.4 MB to the page and about a second and a
  half of background work per side. Not shown on the 3D model yet.
- Implants are one generic shape in the style of current tapered designs (a tapered core, a
  deepening spiral thread, a collar), not any manufacturer's; the slices draw its thread where
  they run along it. On the 3D model an implant is dragged
  across the picture, at the depth it is at, so it takes a turn of the model to move it the other
  way; bone thickness cannot be judged there, only on the slices. On the model the
  parts with bone between them and the viewer are drawn faintly and the parts out in soft tissue
  or air solid; that test uses the reduced copy of the scan the model is drawn from, so it is a
  guide to what is covered, not a measurement of bone thickness. A
  point placed on the panoramic lands in the middle of the jaw, one placed on the model on the
  bone surface: both are starting points to refine on the slices.
- In a view along an implant that has been turned, the picture may re-level a little when a tilt
  is let go: it stays on the same plane and the same way round, redrawn for the implant's new line.
- Add `?half=1` to the address to force half resolution, `?half=0` to force full.

## Planned

The owner's list of future features, in the order they were asked for:

1. Intraoral scan overlay: load an IOS file and overlay it on the CT
2. Assisted interpretation of each image
3. Automatic placement of virtual implants in the ideal surgical position
4. Lateral ceph: upload, tracing and measurements
5. Comparing two scans of the same patient from different dates, aligned and overlaid to show
   change, such as bone height around an implant
6. Viewing the scan in 3D in XR glasses (Xreal Aura)
7. 3D: separating the mandible from the rest of the skull automatically: built (see above)
8. Implant outline placed by hand: built (see above). It is stored as a 3D object (position,
   direction, diameter, length) so that items 1, 3 and 5 can build on it
9. Segmenting out the teeth, then working out the ideal positions for implants in the bone that
   remains once a stated amount of alveoplasty has been taken off for the patient's vertical
   dimension of occlusion (VDO)
10. Automatic detection of the nerve canals and the sinuses: both built (see above); the nerve canals as a
    proposal the user confirms or corrects
11. Bone height at each implant site: built (see above)

Smaller ideas, not on that list: a magnifier while picking a cut's ends, the other kinds of compressed DICOM,
measuring and cutting planes on the 3D model, adjusting the panoramic curve by hand.

## Licence

Copyright (c) 2026 acruzwalma. All rights reserved: see [LICENSE](LICENSE). In short, a copy is
for the person or practice it was given to and may not be copied, shared, published or changed
without the owner's written permission; the nerve canal networks alone are under CC BY-SA 4.0;
and the program comes with no warranty and is not a cleared medical device. The same notice is
in the Help window, at the top of each built file, on the start screen and on the print-out.

## Credits

The nerve canal networks in `src/viewer/nerve.nets.ts` were learned from the ToothFairy2 set of
cone-beam scans with canals marked by clinicians (AImageLab, University of Modena and Reggio
Emilia; released for the ToothFairy challenges at MICCAI), which is shared under the Creative
Commons Attribution-ShareAlike 4.0 licence (CC BY-SA 4.0). No scan from the set is in this
repository; only the numbers learned from them are, and that file is offered under the same
licence. The work to cite:

- F. Bolelli et al., “Segmenting Maxillofacial Structures in CBCT Volumes”, CVPR 2025.
- F. Bolelli et al., “Segmenting the Inferior Alveolar Canal in CBCTs Volumes: the ToothFairy
  Challenge”, IEEE Transactions on Medical Imaging, 2025.
- M. Cipriano et al., “Deep Segmentation of the Mandibular Canal: a New 3D Annotated Dataset of
  CBCT Volumes”, IEEE Access, 2022.
