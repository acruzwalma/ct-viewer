# CT Viewer

A fast browser viewer for CT and cone-beam CT scans stored as DICOM. Scans are read on the
device and never uploaded. Not a medical device; not for diagnostic use.

## What it does

- Opens a folder of DICOM slices, loose files, or a zip (drag and drop or the Open buttons).
- Shows linked axial, coronal and sagittal views with crosshairs.
- Scroll, zoom, pan, brightness/contrast with presets, pixel value and position under the pointer.
- Works with mouse, trackpad and touch.

## Run it

```bash
npm install
npm run dev
```

`npm run build` writes a static site to `dist/` that can be hosted anywhere.

## How it is put together

| Path | Role |
| --- | --- |
| `src/dicom/sources.ts`, `zip.ts` | Turn a drop, folder or zip into a list of readable files |
| `src/dicom/parse.ts`, `loader.worker.ts`, `pool.ts` | Read headers and decode pixels in background workers |
| `src/dicom/loadStudy.ts` | Group files into series, work out geometry, fill the volume |
| `src/volume.ts` | The voxel block, patient-space geometry (mm, DICOM LPS), slice extraction |
| `src/viewer/renderer.ts` | WebGL2 drawing: 16-bit slice textures, shader interpolation and windowing |
| `src/viewer/viewer.ts` | The three views, layout and all pointer, wheel, touch input |
| `src/main.ts` | Page wiring: toolbar, progress, messages, shortcuts |

## Current limits

- Uncompressed DICOM only (JPEG Lossless, JPEG 2000 and RLE scans are reported, not opened).
- One file per slice; single-file multi-frame scans are not read yet.
- Views are the three standard planes; oblique slicing, measurements, 3D rendering and
  intraoral scan overlay are planned.
- Add `?half=1` to the address to force half resolution, `?half=0` to force full.
