---
title: Get started
---

# Get started

Install the app first — the [Install](/install) page has the official macOS, Linux and Windows instructions.

## A first look

![The Tetravox window in its dark theme: layer panel, view grid and region panel](/shots/ui/ui-window-dark.webp)

The window is three areas: the view grid in the centre (2D panes plus a 3D pane, in a layout you cycle with
`x`), a left panel listing your layers — volumes, meshes, points, isosurfaces — each with its own editor, and
a right panel for regions and measurements. A coordinate bar and an info panel along the top report what is
under the crosshair and under the pointer, in every coordinate space that data supports.

The toolbar along the top holds the layouts and view controls; **⚙** opens **Settings** (the FreeSurfer subjects
directory that turns on fsaverage vertex read-out, and "reopen last scene on launch" — machine preferences,
not scene state), and **?** opens the key-map dialog, whose tabs group every binding by what it acts on.

![The key-map dialog, bindings grouped in tabs](/shots/ui/ui-keymap-tabs.webp)

## Reading a scan

Open a CT or an MRI and expand its layer: the **2D** part has a **Presets** menu with CT windows (Brain,
Subdural, Stroke, Soft tissue, Bone) and **Thickness** for a slab MIP; the **3D** part turns on a
**Surface** or a **Volume render**. Pick **Compare** in the toolbar to put two panes side by side and drag a
scan, or one of its looks, onto each. **Annotate ▾** holds the distance/angle tool, arrows with labels, the
pen and the lasso. [Compare](/guide/compare), [Volume layers](/guide/volume-layers) and
[Measurements & annotations](/guide/measurements) have the details.

![Compare: one head CT in the Brain look and the Bone look side by side](/shots/features/feat-compare-ct-looks.webp)

## File formats and file associations

Tetravox opens NIfTI (`.nii`, `.nii.gz`), FreeSurfer (`.mgh`, `.mgz`), NRRD (`.nrrd`) and MetaImage
(`.mha`) volumes; Gmsh (`.msh`), VTK (`.vtk`, `.vtu`, `.vtp`), MEDIT (`.mesh`), GIfTI and FreeSurfer
surfaces, STL/PLY/OBJ/OFF; and its own scene format (`*.tetravox.json`) — drag a file onto the window,
use **Open…**, or pass a path on the command line. NRRD and MetaImage must carry their data in the same
file: a detached `.nhdr` / `.mhd` header is reported, not read. DICOM is out of scope — convert with
`dcm2niix` first.

## Where to go next

- **[Wiki](/guide/opening-data)** — opening data, the panes, Compare, layers, regions, meshes, measuring,
  coordinates, scenes, themes, keyboard shortcuts and troubleshooting, one topic per page.
- **[Gallery](/gallery)** — the film, the same viewer across CT and MRI of the head, chest, abdomen and
  spine, and every captured plate.
- **[Automation & Python](/automation)** — driving the same engine headlessly from a script.
- **[Developers](/developers/building)** — building from source, the architecture and how releases are
  cut, if you're contributing.
