---
title: Get started
---

# Get started

[Install](/install) the app first.

## The window

![The Tetravox window in its dark theme: layer panel, view grid and region panel](/shots/ui/ui-window-dark.webp)

- **Centre** — the view grid: 2D panes and a 3D pane. `x` cycles the layout.
- **Left** — your layers (volumes, meshes, points, isosurfaces), each with its own editor.
- **Right** — regions and measurements.
- **Top** — the toolbar, and a read-out of what is under the crosshair and the pointer. **⚙** opens
  Settings; **?** lists every key binding.

![The key-map dialog, bindings grouped in tabs](/shots/ui/ui-keymap-tabs.webp)

## Open data

Drag files onto the window, use **Open…** (**⌘O / Ctrl+O**), or name them on the command line. Tetravox
reads NIfTI, FreeSurfer, NRRD and MetaImage volumes; Gmsh, VTK, MEDIT, GIfTI, FreeSurfer, STL, PLY, OBJ and
OFF meshes and surfaces; TRX, TCK and TRK tractograms; and its own scenes (`*.tetravox.json`). DICOM is not supported: convert it with
`dcm2niix` first. [Opening data & formats](/guide/opening-data) has the details.

No data to hand? **File ▸ Sample Data…** downloads a ready-made scene; see [Sample data](/sample-data).

## Read a scan

Open a CT or MRI and expand its layer. The **2D** part has CT window **Presets** and a slab **Thickness**;
the **3D** part turns on a **Surface** or a **Volume render**. **Compare** in the toolbar puts two panes side
by side. **Annotate ▾** holds distances, angles, arrows, the pen and the lasso.

![Compare: one head CT in the Brain look and the Bone look side by side](/shots/features/feat-compare-ct-looks.webp)

## Next

- **[Wiki](/guide/opening-data)** — every control, one topic per page.
- **[Gallery](/gallery)** — what Tetravox renders.
- **[Automation & Python](/automation)** — screenshots, sweeps and turntables from a script.
