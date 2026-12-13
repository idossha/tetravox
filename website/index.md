---
title: Tetravox
---

# Tetravox

A fast desktop viewer for medical volumes and meshes: MRI, CT, segmentations and simulation meshes.

Built for the brain: head models, atlases, cortical surfaces, tractograms, electrodes and simulated tES and
TMS fields, all on the anatomy they belong to. Its own Rust-and-WebGL2 engine opens large tetrahedral meshes
and 4D volumes quickly. It reads [other body regions](/guide/beyond-the-brain) too.

## Key features

- **One crosshair, every pane** — a 3D view beside sagittal, axial and coronal slices, all following one
  crosshair.
- **Reading CT and MRI** — CT window presets, thick-slab MIP / MinIP / mean, and a **Compare** layout with
  two independent panes.
- **Volumes** — colour maps, window/level, thresholds, 4D frames, a 3D surface and a volume render.
- **Atlases** — label maps as fill or outline, with a searchable region panel.
- **Tractography** — TRX, TCK and TRK streamlines over the anatomy, coloured by direction or by any value
  sampled along them.
- **Meshes** — tissue surfaces, field colouring, clip planes with caps, and a cross-section in the 2D panes.
- **Fields** — simulated fields on a volume or a mesh, thresholded over the anatomy, plus vector glyphs.
- **Coordinates, measurements & annotations** — world, voxel, MNI and surface read-outs; distances, angles,
  arrows, pen and lasso.
- **Scenes & automation** — save the view as a scene file; reproduce it from the command line or Python.

## Get started

[Install](/install) the app, then drag files onto the window or press **⌘O / Ctrl+O**.
[Get started](/get-started) walks through the window; the [Wiki](/guide/opening-data) covers formats and
every control.

Tetravox is MIT licensed. To contribute, see [Contributing](/developers/contributing).
