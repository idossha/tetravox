---
layout: page
title: User Guide
permalink: /USER_GUIDE.html
nav_order: 3
---

# Tetravox — user guide

A viewer for **voxel volumes** (NIfTI — MRI, CT, label maps) and **finite-element / surface meshes** (Gmsh
`.msh`, GIfTI, FreeSurfer, STL/PLY/OBJ, VTK `.vtk`/`.vtu`/`.vtp`, OFF, MEDIT `.mesh`), with a 3D view and sagittal / axial / coronal slices that all follow
one crosshair. Head models and neuroimaging are what it was built for first, but every control in this guide
works the same on a chest CT or a lumbar MRI — where that matters, it is said in place. This guide is split
by topic; for installing the app see the website's
[Install](https://idossha.github.io/tetravox/install) and [Get started](https://idossha.github.io/tetravox/get-started) pages.

Reading a scan: [Compare]({{ site.baseurl }}/guide/compare.html) shows two scans, or one scan in two windows,
side by side; a volume's [editor]({{ site.baseurl }}/guide/volume-layers.html) has the CT window presets, slab
MIP and the 3D volume render; [Measurements & annotations]({{ site.baseurl }}/guide/measurements.html) covers
distances, arrows with labels, the pen and the lasso.

![The 2x2 layout: three linked slices of a T1 and the 3D pane](screenshots/2026-08-29/brain/brain-t1-2x2.png)

## Opening data & formats

Any of: drag files onto the window, **⌘O / Ctrl+O**, File ▸ Open…, or name them on the command line
(`Tetravox T1.nii.gz ernie.msh`). Opening data **adds** to what is on screen; opening a scene **replaces** it.

**No data to hand?** File ▸ **Sample Data…** lists public datasets — a SimNIBS head with its tissues, pial
surfaces, an EEG net and a TI field; abdominal and chest CT and MRI with organ and vertebra labels — each
with its source and licence. One click downloads the files (once, into the app's cache, verified by
checksum) and opens a **ready-made scene** — layout, colour maps, thresholds and camera already set, the
TI field on its mesh with a clip plane following the cursor — replacing what is on screen, as Open Scene…
does. The scene file sits beside the data in the cache, so File ▸ Save Scene As… keeps your changes to
it. The same list, with sizes and download links, is on the website's Sample data page.

Formats read: NIfTI-1/2 (`.nii`, `.nii.gz`, including 4D), Gmsh `.msh` v2.2 and v4.1, Gmsh parsed views
(`.geo` / `.pos` — SimNIBS electrode nets), GIfTI (`.gii`, `.func.gii`, `.shape.gii`, `.label.gii`),
FreeSurfer surfaces / `curv` / `.annot`, STL, PLY, OBJ, and tractograms (`.trx`, `.tck`, `.trk`, see
[Tractograms](#tractograms)).

Sidecars beside a file are picked up automatically and matter more than they look:

| Sidecar | Gives you |
|---|---|
| `<mesh>.msh.opt` | tissue names (WM, GM, CSF …), their colours, and the field range to open at |
| `<volume>_LUT.txt` | region names and colours for an atlas or a tissue map |

`ernie.msh` has no `$PhysicalNames` section, so its `.msh.opt` is the *only* source of tissue names. Without
it the tissue table reads `tag 1`, `tag 2`, … and the head is drawn in a fallback palette.

## The panes

**The crosshair is one point in space** and every pane shows it. Move it and all the panes follow.

| | |
|---|---|
| **Left-click / drag** in a 2D pane | move the crosshair. It never pans the image |
| **Wheel** | step one slice |
| **⌘/Ctrl + wheel**, or a trackpad pinch | zoom about the pointer |
| **Middle-drag**, **Space + drag**, or a two-finger trackpad drag | pan |
| **Right-drag** | window / level on the active layer |
| **Shift + drag** | the active layer's opacity |
| **Arrows** | nudge the crosshair in the plane · **PgUp / PgDn** step slices |

In the **3D pane** left-drag orbits, right-drag pans and the wheel dollies. A **click** puts the crosshair on
what you clicked — a surface, a volume render, a slice plane or a streamline — and every slice pane re-cuts
through it. A slice pane where that point would be out of view (or within 24 px of its edge) pans to put it in
the middle, at the same zoom; the others stay where they are. A click only counts if the pointer barely moves:
drag and you orbit instead, and a click on empty space leaves the crosshair where it was. The 3D pane shows the
crosshair the way the slice panes do, as two amber lines across the pane, drawn on top so you can find it
inside a surface.

The toolbar picks the layout — **2×2**, **1+3**, **3D**, **Compare**, or one slice pane — and `x` cycles
through them. `r` resets the active view, `Home` resets every pane and sends the crosshair to world origin,
`c` hides and shows the crosshair in every pane, and `o` toggles orthographic projection in the 3D pane.
Zoom is per pane, and it is real resampling of the volume, not a scaled bitmap.

Every 2D pane carries orientation letters on all four edges, a corner block (view, slice index, world RAS)
and a persistent **RAD** / **NEU** badge — the neurological/radiological convention is never implicit.
Toggle the convention from the toolbar; it mirrors the image about the vertical axis and nothing else. The
**Scale** toggle adds a scale bar in millimetres, and **Cube** adds an orientation cube to the 3D pane whose
faces you can click to snap the camera (also `1`–`6` for A/P/L/R/S/I). The area around the image is black, as
on a reading workstation, in both themes.

### Unlinking a pane

To hold one slice still while you move through the others — the slice of a CT that shows a contact, say, while
you hunt for it in the MRI — unlink that pane. The chain-link button in a slice pane's top-left corner (in
Compare, beside the orientation picker), or `k` for the active pane, unlinks it: it keeps its own position, and
clicks, the wheel, the arrows and a typed coordinate in that pane move only it, while moving the crosshair
anywhere else — another pane, a 3D click — leaves it where it is. Its button turns amber and says
**Unlinked**, and while it is the active pane the coordinate box shows its own point. Click the button or press
`k` again to link it, which snaps it back to the shared crosshair; `Shift+K` links every pane. The 3D pane
always shows the shared crosshair. Marks and measurements drawn in an unlinked pane land where you clicked in
it. The link state is saved with the scene.

![Coordinate read-out in four spaces at once](screenshots/2026-08-29/features/feat-coordinates.png)

The **info panel** near the coordinate bar has two blocks with the same rows: `Cursor` (the last click, it
stays) and `Mouse` (live). Each names its layer and gives the voxel index and value, the region name, or the
element id, tissue tag and every field value at that point.

## Compare

**Compare** puts two slice panes side by side, each with its own orientation, its own layers and its own look:
a sagittal CT beside a coronal MRI, or the same CT in a brain window on the left and a bone window on the
right. Pick **Compare** in the toolbar.

![Compare: the same head CT in the Brain look in pane 1 and the Bone look in pane 2, with the layer strip above](screenshots/2026-08-29/features/feat-compare-ct-looks.png)

**Putting a layer in a pane.** The strip above the panes holds one picture of every open layer, all the same
size. Drag a picture onto a pane to show that layer there **instead of** what the pane showed: the pane zooms to
fit it and keeps its orientation. Hold **Shift** while dropping to **add** the layer on top — electrodes over a
CT, say — without moving the view; an added scan gets an opacity slider in that pane's header. While you drag,
the pane says **Replace pane n** or **Add to pane n**. From the keyboard, focus a picture (Tab) and press
**1** / **2**, or **Shift+1** / **Shift+2** to add. Dropping a layer you had hidden in the layer panel shows
it again; a layer you open afterwards stays out of both panes until you put it there.

**Which pane is which.** The panes are numbered **1** (left) and **2** (right). The active pane has a thicker
outline and a filled number, and each picture in the strip carries the numbers of the panes that show it. Pick
a pane's orientation — sagittal, coronal or axial — in its header. Zoom and pan are per pane; the crosshair is
shared unless you [unlink]({{ site.baseurl }}/guide/panes.html#unlinking-a-pane) a pane.

**Looks.** Hover a scan's picture in the strip, or click its **Looks ▾** (Enter from the keyboard), and its
ready-made looks open underneath in two rows:

| Row | Looks |
|---|---|
| **CT windows** | **Brain**, **Soft tissue**, **Bone**, and **Bone MIP** — the bone window with the brightest voxel over 6 mm, so electrode shafts read as lines |
| **Auto windows** | **Contrast** (the upper half of the intensities) and **Hot spots** (the brightest 5 % in colour) |

The row that suits the scan comes first; a CT cropped to the head still reaches the CT row. Drag a look onto a
pane (or focus it and press **1** / **2**) to show the scan in that look **in that pane only** — the layer
itself, and the other pane, are unchanged. `Esc` closes the looks.

Each pane also has a **Look** menu in its top-right corner for the scan it shows, numbered. In Compare the keys
**1**–**6** pick from the active pane's menu and **0** goes back to the scan's own look (the camera presets
those keys mean elsewhere do nothing here, since Compare has no 3D pane). The pane's header names the look; its
**×**, or dropping the scan's own picture, goes back to the scan's own window. A right-drag in that pane
fine-tunes the pane's look, while the layer panel keeps editing the scan's own window and says when a pane
shows another. The pictures in the strip carry no `RAD`/`NEU` badge — the panes do.

A scene saved in Compare reopens in Compare, with each pane's layers and looks.

## Volume layers

One row per volume layer, bottom to top, each with an eye, an opacity slider and a disclosure triangle for
its editor. To see one layer at a time, turn on **Show one layer at a time** in Settings ▸ Appearance: opening a
layer then closes the others, and turning it off brings back what you had open.
The active layer has an accent border and is what `Shift+drag`, right-drag and the keyboard act
on; `[` / `]` cycle which layer is active, `v` toggles its visibility, `Ctrl+↑/↓` reorders it.

A scan's editor has two parts: **2D** for how it looks in the slice panes, and **3D** for what it adds to the
3D pane. Settings you rarely need sit behind each part's **Advanced**.

### The 2D part — window, presets and slab

**Colormap**, then the **histogram** with draggable window and threshold handles, then one **Presets** menu:

| Group | Presets |
|---|---|
| **CT (HU)** | **Brain** (W 80 L 40), **Subdural** (W 200 L 75), **Stroke** (W 40 L 40), **Soft tissue** (W 400 L 40), **Bone** (W 2800 L 600) |
| **Percentiles** | **1–99%**, **50–99.9%**, **95–99.9%** — read from the volume's own distribution |

The CT windows are listed first on a scan with air in it and are still there on a cropped or masked CT that
has none; nothing is applied on its own when a file opens. The current window always reads as
`W <width> L <level>` beside **Low** and **High**, which you can also type.

**Thickness** turns the slice into a slab, centred on the slice, for every slice pane:

| | Use it for |
|---|---|
| **Off** | the plain slice |
| **MIP** | the brightest voxel through the slab — vessels, contrast, electrode shafts running obliquely through the plane |
| **MinIP** | the darkest voxel — airways, dark veins |
| **Mean** | the average — quieter noise |

Set the thickness in millimetres beside it; it runs from one voxel up to 63 voxels, and the field shows that
ceiling. The 3D pane's slice planes show the same slab. The info panel still reads the single voxel under the
crosshair and says beside the value that a slab is on.

Under **Advanced**: **Clear background** hides every voxel at or below a value, so the black padding around a
scan drops away. It is on by default when a volume has a padded background — most of a SimNIBS `T1.nii.gz`
outside the head is exactly 0 — and the value starts at that background level; raise it to also hide low noise
outside the head. **Sampling** is **Smooth** (linear interpolation) or **Voxels** (nearest voxel, hard edges),
and **Threshold** hides values outside a range, with a soft edge.

An overlay of a **simulated field** — tES (`TI_max`, a tDCS or tACS magnitude) or a TMS E-field — is an
ordinary volume layer on a `hot` scale with its threshold set from its own percentiles, drawn over the
anatomy with a colour bar.

![A simulated field thresholded at its 90th percentile over a T1, and on the grey-matter mesh in 3D](screenshots/2026-08-29/hero/hero-field-on-mesh.png)

A label volume (an atlas or tissue map) gets **Labels** — **Fill**, **Outline** or **Both** — and an outline
width instead of a window; see [Atlases & regions]({{ site.baseurl }}/guide/atlases-regions.html).
A 4D volume gets a frame stepper; `,` / `.` step it too.

### The 3D part — slice planes, surface and volume render

Three switches, each with its few settings right under it while it is on.

**Slice planes** shows the three slice planes through the crosshair in the 3D pane.

**Surface** builds a solid surface at one **Level** of the scan, in a **Colour** and **Opacity** of its own.
It starts at the outer boundary of what was scanned — skin against air on a head MRI or CT — so the first thing
you see is the head. Move **Level** to find another boundary: on a CT, bone from about 300 HU, metal from about
2000 HU. While you drag it the last finished surface stays on screen and a progress row shows the new one
building. A level that would need more triangles than can be drawn (a fine 0.5 mm scan, or a level inside
image noise) is built at a coarser resolution instead, and a quiet line under the controls says
**Simplified 2×** (or 3×, …). If a level still cannot be built, that line says so, and **Use suggested level**
puts the level back on the scan's boundary. A label volume gives one surface per visible region, in each
region's own colour. Click the surface in the 3D pane to bring the slices to that point. For a surface of a
scalar field on a mesh, see [Isosurfaces]({{ site.baseurl }}/guide/isosurfaces.html).

**Volume render** draws the scan itself in the 3D pane, with a window of its own, so the slices can stay on a
brain window while the 3D pane shows the skull.

| Setting | What it does |
|---|---|
| **Mode** | **MIP** shows, along each line of sight, the brightest voxel — vessels, bone, contrast, implanted metal. **Translucent** builds the volume up like fog |
| **Look** | **Bone (CT)**, **Skin (CT)** or **Metal (CT)** for a CT, **Auto** for anything else: the render's own window and see-through ramp in one pick. **Slice window** goes back to colouring through the slices' window |
| **Density** | Translucent only: how opaque one millimetre of the densest material is |

The exact **Range** and **Ramp** are under the 3D part's **Advanced**. **Click the render to move the
crosshair there**: in MIP to the brightest point under the pointer, in Translucent to where the picture becomes
solid. A surface in front of the render wins the click. Meshes, electrodes and surfaces inside the volume hide
what is behind them. A MIP render draws over the scan's own Surface; the Surface then says so, and **Show both**
switches the render to Translucent so the surface shows inside it. Label volumes are not offered a volume
render.

![A head CT rendered Translucent in the Bone look while the slices keep the Brain window; the editor's 2D and 3D parts on the left](screenshots/2026-08-29/features/feat-volume-render-ct.png)

### Diffusion tensors

Open T1 and the tensor NIfTI together. In the tensor layer's properties, choose **Display ▸
Tensor · FSL / SimNIBS** for `DTI_coregT1_tensor.nii.gz` or FSL `dtifit --save_tensor` output.
The option appears for six-component float32/float64 volumes. NIfTI symmetric matrices use the other
component-order option. The header viewer still shows the original metadata; a missing intent does
not prevent explicit tensor interpretation.

Ellipsoids appear on the slices, coloured by principal direction in scanner RAS: red left/right,
green anterior/posterior, blue superior/inferior. Zoom in to see their shapes. **Spacing** samples every
1, 2, 4 or 8 voxels; increase it if the grid exceeds the GPU/memory limit. **Min FA** hides less-anisotropic
tensors. Isotropic tensors are grey; zero, non-finite and non-positive-definite tensors are hidden.
Ellipsoid lengths show relative eigenvalues (with a 2% display floor), not absolute diffusivity.

**Axes** defaults to the FSL convention for FSL data. Other producers may store components along voxel
axes or world RAS; select the convention used by the producer. Component order alone cannot establish
this. Sheared voxel-axis affines require resampling or tensors already expressed in world RAS.
The **Show tensor slices in 3D** toggle displays the same glyph slices in the 3D pane.
Switch **Display** back to **Scalar frames** to inspect individual components with the original controls.
Tensor display settings are saved in the scene; existing scenes retain scalar display.

## Atlases & regions

A label volume (an atlas or a tissue segmentation) is loaded like any other volume, and reads its region
names and colours from a `<volume>_LUT.txt` sidecar when one sits beside it. In the volume layer's own
editor it can be drawn as **fill**, **outline**, or both instead of the usual window/level controls. An
anatomical atlas, a SimNIBS tissue segmentation and an organ or per-vertebra segmentation of a CT are all
the same kind of layer here.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/modalities/mod-abdomen-ct-labels-axial.png" alt="Organ labels drawn as outlines over a CT" loading="lazy">
    <figcaption>Organ labels drawn as outlines over a CT</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/modalities/mod-spine-ct-labels-sagittal.png" alt="Vertebra labels drawn as fill plus outline" loading="lazy">
    <figcaption>Vertebra labels drawn as fill plus outline</figcaption>
  </figure>
</div>

The **region panel** lists everything labelled — atlas and tissue-map regions, mesh tissue tags, and surface
annotations — with the same rows: eye, colour swatch, name, id, count. Search as you type. Click to select
and emphasise, ⇧/⌘-click for several, **Alt-click to solo** (mute all others), and double-click to jump the
crosshair to that region's centroid. Show all / Hide all / Invert are at the top. Clicking a labelled voxel
or tissue in a pane selects its row.

**Names by default.** A file with no lookup table of its own but with FreeSurfer's numbering (an aseg, or an aparc)
shows FreeSurfer's names and colours. Tetravox assumes this only when every id is in FreeSurfer's table, the ids
hold left/right pairs such as 10 and 49, and they do not simply run 1 to N, so a tissue map, a mask or a Schaefer
atlas keeps its numbers. The line at the top of the region panel says so: *Names: FreeSurfer, assumed from label ids*. **Use numbers**
turns it off for this scene, and **Load names…** takes your own table, which always wins.

![One region soloed, every other label muted, and the same region as a 3D surface](screenshots/2026-08-29/brain/brain-t1-thalamus.png)

Colours you override and regions you hide are **saved in the scene**. Your edits sit on top of the file's own
table, so a per-row Reset restores the original, and *Save LUT…* writes the merged result out.

## Meshes

A tissue table (name, colour swatch, eye, opacity) rather than a list of checkboxes. Colour by tag, by a
solid colour, by a node or element field with a component selector, or by a `.annot` label.

![A head mesh: its tissue cross-section in the slice panes and the scalp surface in 3D](screenshots/2026-08-29/brain/brain-tissues-2x2.png)

Per-tissue opacity is a real paint, not a global fade: one tissue can carry a field's colouring while the
others stay in their own fixed colours, so an outer surface can be made translucent without washing out what
it is covering.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/features/feat-mesh-translucent.png" alt="Scalp and skull translucent over the brain" loading="lazy">
    <figcaption>Scalp and skull translucent over the brain</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/features/feat-mesh-per-tissue-paint.png" alt="One tissue coloured by a field, the rest fixed" loading="lazy">
    <figcaption>One tissue coloured by a field, the rest fixed</figcaption>
  </figure>
</div>

**Element edges** draw the real element boundaries — including on cut caps — and stay visible while you
orbit. **Clip planes** — up to six, with a drag gizmo and a "follow cursor" option — cut the mesh and cap it
with exact per-element polygons rather than a hollow shell. **Isolation** keeps only the elements matching
tags, a field range, a sphere, a box, or the regions of a label volume.

![The skull through a translucent scalp, the brain tissues hidden](screenshots/2026-08-29/brain/brain-mesh-skull-3d.png)

A scalar field carried by the mesh — `TI_max`, an `E` magnitude from a tDCS run, a TMS E-field — colours the
surface directly, with the colour bar reading that field's own units.
A mesh with several fields (a TI-Toolbox `<montage>_TI.msh` carries `TI_max`, `hf_peak` and `hf_sar`)
shows them as buttons under **Field** — a dropdown once there are more than six — and `,` / `.` step
through them. Each field keeps its own colormap, range and threshold: switch away and back and the
field returns as you left it, and a field shown for the first time opens at its own min…max. A `.msh`
carries no units, so they appear only when the application that opened the file supplied them.

![TI_max on the grey-matter mesh, cut by the slices in 2D and whole in 3D](screenshots/2026-08-29/brain/brain-mesh-ti-max-2x2.png)

**In the 2D panes**, a tet mesh shows its cross-section — filled tissue polygons and boundary contours — and
it sweeps with the slice, with or without a volume loaded. See [Surfaces & annotations]({{ site.baseurl }}/guide/surfaces-annotations.html)
for how surface meshes appear in the 2D panes.

![A mesh's cross-section in the slice panes, filled by its field with the tissue boundaries outlined](screenshots/2026-08-29/brain/brain-mesh-tdcs-magne-2x2.png)

## Tractograms

Open a precomputed tractogram like any other file: File ▸ Open, drag and drop, or the command line.
Tetravox reads **TRX**, **MRtrix TCK** and **TrackVis TRK** from wherever they are, with no particular
folder layout or field names, and draws them in world millimetres so they overlay any volume or mesh you
have open. A TRK whose header has no usable `vox_to_ras` is refused, because its points have no known
position. Tracking, editing streamlines and computing connectomes are out of scope; bring a tractogram
made elsewhere.

**Large files** open as a labelled subset: "displaying 48,300 of 200,000 streamlines". The subset is
uniform and takes no notice of length or any field, and the same scene reopens to the same streamlines.
**Load full** reads up to 25 million points, which is what the graphics memory budget allows; a larger file
stays a labelled subset.

**Colour** is by direction (red left-right, green front-back, blue up-down) until you choose otherwise:
one solid colour, any per-vertex field, any per-streamline field, or a group. With a field you get the usual
colormap, window and threshold. A threshold hides parts of a streamline.

**Filter streamlines** hides whole streamlines by any per-streamline field, including `length_mm`, which is
always available. **Groups** come from a TRX file's `groups/`, or from any whole-number per-streamline field
such as a bundle id; each has a show box and an *only* button. **Width** is in pixels: 1 px is by far the
fastest. **2D slab** sets how far from a slice a streamline still draws.

**Coming from MRtrix3.** A `.tck` usually keeps its data in separate files, and those attach to it. Open a
`.tsf` from File ▸ Open, or use **Attach file…** in the panel for a `.txt` or `.csv`, such as `tcksift2`
weights or `tck2connectome -out_assignments`. Values line up with the streamlines you are displaying even
when the file is shown as a subset, and a file from a different tractogram is refused. **End to end** colours
a whole streamline by its overall direction, where **direction** follows it point by point. Selecting by
region, and connectome browsing, are in the Tract tools extension (File ▸ Extensions…).

**Sample onto tracts** makes a new per-vertex field from anything open: a NIfTI volume (trilinear, or the
nearest voxel for a label volume), a 3-frame volume as a vector, or a tet mesh's element field (constant per tet) or node field (interpolated).
For a vector, choose its magnitude, `v·t`, `|v·t|` or `|v×t|`, where `t` is the streamline's tangent. A
3-frame volume does not record its frame, so for the `t` choices **Stored in** asks: *world* for MRtrix's
`tensor2metric`, *FSL* for `dtifit`'s `V1`, whose x is flipped on most images and gives wrong numbers under
*world*, or *voxel axes*. A point outside the source
has no value: it draws neutral grey, is left out of every statistic, and the panel reports how many there
were. Fields are named `source:field:op`, and a saved scene records the recipe, not the values, so it samples
again when reopened.

Click a streamline in the 3D pane, or put the cursor on one in any pane, to read the streamline's
index in the file, the nearest vertex, every per-vertex and per-streamline value, and its groups.

## Surfaces & annotations

A surface mesh (GIfTI, FreeSurfer, STL/PLY/OBJ, OFF, `.vtp`) draws its intersection with each 2D plane as a coloured
outline, Freeview-style, and sweeps with the slice. Clicking an outline selects that surface. In 3D it draws
as a shaded surface like any other mesh layer.

A FreeSurfer `.annot` file colours a surface by its own region labels rather than a field or a solid colour
— pick it from the same "colour by" control the tissue table uses for mesh layers, and its regions appear in
the [region panel]({{ site.baseurl }}/guide/atlases-regions.html) alongside atlases and tissue tags.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-t1-pial-left.png" alt="The left pial surface as contours in the slices and shaded in 3D" loading="lazy">
    <figcaption>The left pial surface as contours in the slices and shaded in 3D</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-t1-pial-both.png" alt="Both pial surfaces, each contour in its own colour" loading="lazy">
    <figcaption>Both pial surfaces, each contour in its own colour</figcaption>
  </figure>
</div>

## Isosurfaces

An isosurface layer extracts a level surface from a scalar source — a volume, or a scalar field on a mesh —
at an iso value you set with a slider ranged to that source's own data. Marching cubes runs on a volume,
marching tets on a mesh, so the mesh case gets an exact surface rather than a resampled approximation.
Controls: source, iso level, colour, opacity, smoothing, and flat vs. smooth face shading. A label volume
gives one isosurface per visible region, in that region's own colour — brain structures, or the organs of an
abdominal CT.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/features/feat-labels-iso-brainstem.png" alt="A brainstem label as an isosurface" loading="lazy">
    <figcaption>A brainstem label as an isosurface</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/features/feat-isosurface-organs-abdomen.png" alt="Abdominal organ labels as isosurfaces" loading="lazy">
    <figcaption>Abdominal organ labels as isosurfaces</figcaption>
  </figure>
</div>

## Vector fields

A mesh layer with a vector field (for example a SimNIBS `E` field, three components per node or element) can
draw it as **glyphs** — arrows at each mesh vertex/element centroid or at each tetrahedron's centroid,
scaled by `fixed`, `linear`, `sqrt`, or `log` length scaling. The legend line under the colour bar states the
scaling as a full sentence, so the arrows' lengths mean something specific rather than an unlabelled scale. A
scalar field (no direction) never appears in the glyph selector — only fields with more than one component
can drive an arrow.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-mesh-e-glyphs-2x2.png" alt="Vector-field glyphs drawn as arrows in the 3D pane of a 2x2" loading="lazy">
    <figcaption>Vector-field glyphs drawn as arrows in the 3D pane of a 2x2</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-mesh-e-glyphs-3d.png" alt="The same glyphs filling a single 3D pane" loading="lazy">
    <figcaption>The same glyphs filling a single 3D pane</figcaption>
  </figure>
</div>

## Points & electrodes

A points layer holds electrodes, ROI spheres, or any other set of labelled 3D locations — read from a
parsed Gmsh view (`.geo`/`.pos`, e.g. a SimNIBS EEG net) or a CSV of positions such as
`eeg_positions/*.csv`. Its editor sets a shared shape (sphere or dot), radius in millimetres, colour and
opacity, and whether labels are drawn; a searchable list below shows every point with a jump-to-cursor
button and a per-point colour/radius override (with a reset back to the layer default). When the source
carries per-point values (a parsed Gmsh view with data attached), the layer can colour by value instead of a
solid colour, with the same colormap choices as mesh field colouring, and a label-size control appears for
sources that actually have labels to size.

**A points layer an [extension]({{ site.baseurl }}/guide/extensions.html) owns is different**, and the layer panel says so: it shows a read-only
summary where that editor would be, and the extension's own panel is the only way to change it. Contacts read
from an electrodes table belong to the [sEEG contacts]({{ site.baseurl }}/guide/seeg-contacts.html) extension — its editor is where they are
placed, snapped, re-fitted, renumbered and saved, because the core editor here would rewrite the electrode
colours and the radius it is not allowed to touch, and its edits would go around the extension's own undo. What
stays on the row is what belongs to the panel: visibility, opacity and the stacking order.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/features/feat-points-eeg-3d.png" alt="An EEG net as labelled points in 3D" loading="lazy">
    <figcaption>An EEG net as labelled points in 3D</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-t1-eeg.png" alt="The same net on the slices it touches, and over the head in 3D" loading="lazy">
    <figcaption>The same net on the slices it touches, and over the head in 3D</figcaption>
  </figure>
</div>


## Measurements & annotations

Everything you measure or draw lives behind the toolbar's **Annotate ▾** menu. Each tool has a key, and
whichever tool is on, the **Annotate** button is filled and shows it.

| Tool | Key | What you do |
|---|---|---|
| **Distance / angle** | `m` | click two points for a length, a third for an angle |
| **Arrow + label** | `w` | drag from tail to head in a slice pane, then type the label |
| **Pen** | `b` | drag to draw freehand in a slice pane |
| **Lasso** | `l` | drag a closed outline in a slice pane; it shows the area it encloses in mm² |

**Measuring.** With **Distance / angle** on (the button then reads **Measure ▾**):

1. click a point — in a 2D pane it lands on that plane; in 3D it lands on the surface you clicked;
2. click a second — you have a **distance** in millimetres;
3. click a third — the same measurement becomes an **angle** about the second point.

A fourth click starts a new one. `Esc` drops whatever is half-placed and leaves what is finished. Lengths are
world millimetres, so they are the same number at any zoom and in either convention.

![Distance and angle measurements across the panes](screenshots/2026-08-29/features/feat-measure.png)

**Drawing.** An arrow asks for its label as soon as you let go: Enter keeps it, `Esc` drops the arrow. A mark
shows on the slice it was drawn on and always in the 3D pane, and appears in screenshots.

![An arrow with its label, a lasso with its area, and a pen stroke on an axial T1](screenshots/2026-08-29/features/feat-annotations.png)

**On, off, hidden.** `e` turns drawing on or off with whichever of the four tools you used last. `h` (or
**Annotate ▸ Hide all**) hides every mark and measurement in every pane and in screenshots without deleting
anything — the button then shows a crossed-out eye, and turning a tool on shows them again.

**Selecting and deleting.** Marks and measurements are listed in the right panel, each with a jump-to and a
delete button. With no tool on, click a mark or measurement in a pane, or its row, to select it: it turns the
selection colour and its row is tinted. `Delete` or `Backspace` removes it. `Shift+Delete` /
`Shift+Backspace` removes the newest mark or measurement, selected or not; **Annotate ▸ Clear all…** removes
everything after asking.

Marks, measurements and whether they are hidden are saved with the scene. An older Tetravox opens a scene with
marks but does not show them.

## Extensions

An **extension** is a first-party tool that Tetravox does not ship with: bigger than a toolbar
toggle and smaller than a second application — an editor for one kind of data, with its own panel,
its own keys and its own file formats — downloaded, checked, and turned on by hand. Nothing is built
in: every extension arrives the same way, through **File ▸ Extensions…**. One extension at a time sits
in the panel; any number can be open at once in **their own windows** (below).

**The switcher** is the `▾` button in the toolbar's right cluster, beside `?` and `⚙`. It lists every
extension this machine carries; picking one opens its panel, picking it again closes it (if you were on
**Inspect**, the first pick brings it back instead).

**The right panel shows one tab at a time.** With no extension open it is just **Inspect**: the coordinates,
measurements, the crosshair read-out, and the file header behind its own arrow. With one open, a row across the top
holds the extension's tabs, then its `⧉` and `✕` and the arrow that folds the panel, and an **Inspect** button appears
in the toolbar beside the switcher. Press it for Inspect, and again for the extension's last tab. Switching loses
nothing, and clicking in a pane never changes what is showing. The panel opens at 400 px with an
extension in it, and remembers its own width with and without one: drag its edge to change it.

**Its own window.** The `⧉` in that row — and the `⧉` beside any row in the switcher — opens
that extension in a window of its own, which you can move to a second monitor and make as large as
the work needs. Nothing is unloaded by the move: the same editor, the same undo history, the same
unsaved edits, and closing the window brings it straight back to the panel. It is what makes several
extensions usable at once — one in the panel, the rest in windows — and what gives an extension with
a lot to show more than a side panel. A window's keys belong to the extension in it, and the
panel's keys to the extension in the panel, so two open extensions never fight over a key. Opening a
second extension into the panel moves the first one to a window rather than closing it. (An
extension whose panel only makes sense beside the crosshair read-out can decline the button.)

Below about 1000 px the sidebars normally collapse into overlays that close on the next click in a
pane. While an extension is in the panel the right sidebar stays **in flow** instead, because an extension
asks you to click in the panes and an editor that closed itself on the first click would be unusable.

**Keys.** An extension may bind `a s d f g n p t z Delete Backspace`, on their own or with Shift, and
only while it is active. They resolve **after** the ordinary key map, so no extension can shadow `r`,
`x`, `c`, `v`, `m`, the camera presets or anything else in this guide, and `Esc` is never an
extension key. The toolbar's `?` sheet grows an **Extensions** tab listing the active extension's
chords.

**An extension's status** — how many things it holds, what mode it is in — is one cell at the left of
the status bar, before the dataset cells.

**Unsaved edits.** An extension's own edits are separate from the scene's. While one has unsaved work
the window title carries the same `•` a dirty scene does, and **New**, opening a scene, dropping a
scene on the window and closing a dataset all ask first, offering *Save…*, *Discard* and *Cancel*.
`⌘S` saves the **scene**; when an extension still has unsaved work it says so rather than letting you
believe otherwise — an extension saves its own files from its own panel.

**Scenes carry extensions.** What an extension needs to reopen — never a copy of the data, just its
own small record — is written into the `*.tetravox.json` under the extension's id, and read back when
the scene is opened. A scene written by a build that has an extension you do not is not damaged by
opening and re-saving it here: the block is carried through untouched.

**Layers an extension owns** are marked in the layer panel and show a read-only summary instead of
the usual editor, so the extension's own controls stay the only way to change them; closing such a
layer's dataset closes the extension's layers with it.

**File ▸ Extensions…** opens the list, and so does *Manage extensions…* at the bottom of the
toolbar's switcher. Each card is one extension and one button that says its true state:

| The card says | What it means |
|---|---|
| **Download & enable** | It is in the catalogue and not on this machine. |
| **Enable** | Its files are here and it is not allowed to run. |
| **Enabled ✓**, with **Disable** | It is running. |
| **Update to 1.1.0** | A newer version this build can run is available. |
| Greyed, *needs Tetravox host API 2* | It was written for a newer Tetravox. Update the app. |

**Downloading is not turning on.** The files land in `~/.tetravox/modules/` and can do nothing at all
until you say so. When you enable one for the first time, Tetravox shows a sheet naming the extension,
its version, the repository it came from, and — read out of the extension's own manifest, not out of a
description it wrote about itself — everything it will be able to do:

- read the file types it declares, in files *you* choose from a dialog;
- write the file types it declares, to files *you* name in a Save sheet, plus the sidecars it declares
  beside them (a timestamped `.bak`, an edit log);
- bind its keys while it is active;
- run the operations it declares from a job file;
- keep its own record inside a saved scene.

**Enable it only if you trust where it came from.** An enabled extension runs as part of Tetravox, with
the same access to your files as the app itself. Tetravox verifies that the bytes it downloaded are
exactly the bytes the catalogue promised — every file is checked by its SHA-256 at download **and again
every time it is enabled** — so nobody can substitute different code for the version you agreed to. That
is a guarantee about *tampering*, not about intent: it cannot tell you whether the author is
trustworthy. Extensions in the Tetravox catalogue are reviewed before they are listed.

**Disable** withdraws consent immediately: the extension leaves the switcher, its code stops being
reachable, and any permission a Save sheet had granted it is taken back. Its files stay on disk, so
turning it on again is one click and one sheet. **Remove** disables it and deletes the files. **Show
folder** opens `~/.tetravox/modules/` if you want to look.

**Updates** ask again. A new version is new code with a possibly different list of things it can do, so
consent is recorded per version rather than once per extension.

**The list refreshes itself.** Tetravox re-reads the curated catalogue when it starts and whenever you
open this dialog, so a new version of an extension shows up as **Update to X** without waiting for a new
Tetravox. Switching off "Check for updates on launch" (Settings ▸ Startup) stops the launch refresh;
opening the dialog still asks.

**Offline is normal.** The catalogue Tetravox ships with is used when the registry cannot be reached, so
the dialog always opens and always lists what is already installed. An empty catalogue says so rather
than looking like a failure.

**Automation.** A job file may name an enabled extension's operations. A job naming an
installed-but-not-enabled extension stops before it does anything and tells you which one to turn on.


## sEEG contacts

The **sEEG contacts** extension is a contact editor for stereo-EEG depth electrodes: open a registered CT
and the BIDS `electrodes.tsv` that was localised on it, fix what the localiser got wrong, and write the
table back — reversibly, with a backup and a provenance sidecar. It reproduces the 3D Slicer *SEEG
Contact Editor* workflow (`seegprep`'s `slicer/SEEGContactEditor`) in Tetravox's own panes, and reads
and writes the same files, so the two can be used on the same subject interchangeably.

It is an extension like any other (`tetravox.seeg`): nothing ships inside Tetravox, so you download
it once from **File ▸ Extensions…**, read the permission sheet, and enable it — after which it is in
the toolbar's switcher (`▾`, right of the panes), and opening one of its files is enough to bring it
up. Its own source, and the deeper reference for what it does, live at
[github.com/idossha/tetravox-seeg](https://github.com/idossha/tetravox-seeg).

### Opening a subject

Drop, or **Open…**, either of these and the extension finds the other beside it:

| File | Where |
|---|---|
| the registered CT | `derivatives/seegprep/sub-<id>/ct/sub-<id>_acq-bone_space-T1w_ct.nii.gz` |
| the electrodes table | `derivatives/seegprep/sub-<id>/ieeg/sub-<id>_space-T1w_electrodes.tsv` |

From the CT it also looks for the `_coordsystem.json`, an existing `_editlog.json`, and the subject's
T1 at `derivatives/SimNIBS/sub-<id>/m2m_<id>/T1.nii.gz`. Nothing is searched for: the extension knows those
four names and asks whether each one exists.

Opening the **table first** is fine — it is read and held until a volume arrives, and the panel says so.
The CT has to be open for anything that needs image intensities (that is Snap), because an extension reads
the volume through the app rather than opening files itself.

The reader is deliberately forgiving. It detects tab, comma, semicolon or whitespace; strips a UTF-8
BOM; matches column names case-insensitively (`name`/`label`, `x`/`pos_x`/`x_mm`, or `R`/`A`/`S`);
takes the electrode from `electrode`, `group`, `shaft` or `lead`, or infers it by stripping the trailing
digits off the contact name (`LHIP8` → `LHIP`); and truncates a ragged row rather than refusing the file.
A 3D Slicer `.fcsv` markups file works too, LPS coordinates and all. A missing required column is the one
thing it refuses, and the message names the delimiter it detected and the columns it found.

On load the CT is set the way the Slicer editor sets it — grey, fully opaque, and everything below
**150 HU hidden**, so soft tissue drops away and bone and metal are what is left. Colormap, opacity and
the intensity floor stay in the ordinary volume-layer editor on the left; the extension sets them once and
then leaves them to you. If a T1 is loaded above the CT in the layer list, raise the CT above it — the
floor only reveals what is underneath.

If an `_editlog.json` already sits beside the table, the panel shows a banner saying when it was
hand-edited: somebody has been here before you.

### Editing

The contacts are one points layer named `Contacts · <table stem>`, one dot per contact, with the shaft
drawn as a line between consecutive contacts and each contact's name beside it. **The dot, its shaft
line and its name are all the electrode's own colour**, so on a fifteen-shaft implant you can tell at a
glance which line belongs to which contact. Contacts that are not on the current slice are drawn as
**ghosts** at 0.6 opacity so a shaft reads as a shaft while you scroll; `g` turns that off and on.

Three switches decide how much of that is drawn, and none of them touches the table:

| Switch | Does |
|---|---|
| **Ghost** (`g`) | draw the contacts that are not on this slice, faintly |
| **Wire** (`d`) | draw the shaft lines. Off is for a figure about one slice's contacts |
| **size − / +** | how big a contact is drawn, 2–12 px. The bigger dot is also a bigger click target |

All three are saved with the scene, so a figure reopens looking the way you left it, and all three are job-file
operations (`ghost`, `wire`, `size`) — which of them are on is part of what a figure *is*.

| Do this | With |
|---|---|
| select a contact | click it in a pane — ghosts included — or click its row in the list |
| move one | drag it in a 2D pane, once the slice is on it |
| add contacts | **Add** (`a`) — then every click in a pane drops a new contact on the chosen electrode |
| walk the electrode | `n` / `p`, or the list — the crosshair follows, so every pane slices through the contact |
| snap to the metal | `s` for the selected contact, `⇧S` for the whole electrode, **Snap all…** for every one |
| re-fit the shaft | `f` |
| renumber from the tip | **Renumber tip-first** |
| flip which end is the tip | `t` |
| delete | `Delete` or `⌫` (while a mark or measurement is selected, that is deleted first) |
| undo / redo | `z` / `⇧Z` |

**Clicking a contact selects it**, and everything follows: the electrode dropdown switches to that
contact's shaft, the crosshair moves onto it so every pane slices through it, and a ring is drawn round
the one you have. You do not arm anything first — while the panel is open, clicking contacts is what a
click does, and `Esc` puts you back into selecting rather than turning the tool off. A click that is not
on a contact still moves the crosshair, exactly as it does with no extension open.

**Clicking a ghosted contact jumps the slice to it.** A ghost is a contact that lives on another slice, so
there is no sensible way to *drag* one — it would move in a plane it is not in. Clicking one therefore does
the useful half instead: it selects that contact and takes the crosshair there, so every pane re-cuts through
it. The contact you clicked is now on the slice, and a second click grabs it in the ordinary way. In practice
you click the marker you can see, the view comes to it, and you drag from there — you never have to scroll
onto a contact first to be able to pick it.

**Snap** moves a contact to the intensity-weighted peak of a small box around it — the metal it is
inside — at the radius the panel's field sets (0.5–5 mm, 1.5 mm by default). A contact with nothing
bright near it does not move and is not counted. *Snap all* asks first, because it touches every
electrode at once; one snap of any scope is a single undo step.

**Re-fit shaft** fits a line through the electrode's contacts, projects them onto it, re-spaces them
evenly at the *median* observed gap — median, so one missing contact does not stretch the rest — and
relabels them from the tip. It reports the line RMS and the spacing CV, which are the two numbers that
say whether the shaft is straight and evenly spaced.

**Numbering only ever changes when you ask.** Loading, placing, dragging, snapping and deleting all leave
every contact's number and name exactly as they were — a clinical table's numbering is wired to the
recording system through its `csc` column, and nothing should renumber it behind your back. Only
*Re-fit* and *Renumber tip-first* relabel, and both say so on the button. New names keep the zero-padding
the file used (`LINS01`, not `LINS1`).

**Which end is the tip** is a heuristic, and the panel shows the answer: *contact 1 is the end of the
shaft nearer the centre of the volume*, and the other end is the entry. That is right for nearly every
depth electrode and wrong for some — a shaft entering near the midline can defeat it — so the tip
contact is marked in the list and `t` flips it. A flip is remembered per electrode and saved with the
scene.

### Saving

**Save** writes the table back over the file it came from; **Save as…** picks a new one. Either way three
things happen, in this order:

1. the previous table is copied to `<name>.<YYYYMMDD-HHMMSS>.bak`;
2. the table is written — tab-separated, LF, **your original columns in their original order**, with
   `electrode`, `contact` and `status` appended if they were not already there. `status` is `kept`,
   `edited` (moved by more than 0.001 mm) or `added`; a row that has not moved keeps whatever status the
   localiser gave it, so `located` and `gapfilled` survive;
3. `<stem>_editlog.json` is written beside it, recording what changed — counts, and one entry per
   contact added, moved, **renamed** or deleted, with where it was and where it is now. Renumber and
   Re-fit relabel contacts that may not have moved at all, and those entries carry the name the table
   had (`renamed_from`) beside the name it has now: relabelling is the one edit that changes how the
   `csc` column maps onto your recording system, so an editlog silent about it would be lying.

That editlog name matters: `seegprep` looks for `*_electrodes_editlog.json` in the subject's `ieeg/`
directory and **refuses to re-run over a hand-edited subject unless you pass `--force`**. If you save
under a name whose stem does not end in `_electrodes`, or outside an `ieeg/` directory, the extension warns
you that the guard will not see it.

**Revert to loaded positions** puts every contact back where the file had it and forgets the additions,
which is the in-session undo of everything; the `.bak` is the on-disk one.

⌘S saves the **scene**, not the table. When contacts are unsaved the extension says so, the window title
carries a `•`, and closing the window, starting a new scene, opening another one or closing the CT all
ask first.

### Scenes, and a build without the extension

The contacts are ordinary scene layers, so a `*.tetravox.json` written here opens anywhere — including
in a build that has no sEEG extension, which still draws every contact with its name, its electrode and its
number. What that build cannot carry is the extension's own record: which table the contacts came from,
where that table put each one, and its other columns. Re-open such a scene here and the extension rebuilds
the electrodes from the layer, tells you the provenance is gone, and turns Save into Save as… rather than
writing a table in which everything looks new.

### From a job file

Every button is also a job-file operation, so a batch can do what the panel does — `load`, `snap`,
`refit`, `renumber`, `flip-tip`, `revert`, `delete`, `ghost`, `wire`, `size`, `stats` and `save`. `flip-tip` matters more
than it looks: which end of a shaft is contact 1 comes from a heuristic, `renumber` applies whatever the
tip currently is, and this is how a batch corrects the shaft the heuristic read backwards — the same thing
`t` does in the panel. See [Automation]({{ site.baseurl }}/AUTOMATION.html).


## Coordinates

The **coordinate bar** shows the crosshair and lets you type one in. The space selector offers World RAS,
per-volume voxel and tkr-RAS, and — when a SimNIBS `toMNI/` folder sits beside the subject — MNI152 as two
separate entries, **affine** and **nonlinear**, because they are two different numbers. A surface adds its
own vertex index, and fsaverage vertex read-out turns on once a FreeSurfer subjects directory is set in
[Settings]({{ site.baseurl }}/guide/themes-settings.html). A space that cannot be used is listed and disabled with the reason on it rather
than hidden. Copy yields the triple in the space you selected; Enter converts it back.

## Themes & settings

**System / Light / Dark** under `⚙` Settings, remembered between launches and applied with no reload. `Sys` follows
the operating system live. **The view panes are black in both themes**, as on a reading workstation — that is
deliberate, not an oversight: a light viewport changes what a greyscale scan and a heat overlay look like, and
the chrome drawn over the image (letters, crosshair, colour-bar text) takes its palette from the pane rather
than from the theme name, so its halo inverts to stay legible. A scene saved with another background keeps it.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/ui/ui-window-dark.png" alt="The window in the dark theme" loading="lazy">
    <figcaption>The window in the dark theme</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/ui/ui-settings.png" alt="The Settings dialog" loading="lazy">
    <figcaption>The Settings dialog</figcaption>
  </figure>
</div>

`⚙` in the toolbar opens Settings. These are preferences for the *machine*, not for the scene: the
**FreeSurfer subjects directory** (which is what turns on the fsaverage vertex read-out for surfaces) and
**reopen last scene on launch**.

## Scenes

A **scene** is one file — `something.tetravox.json` — that remembers what you were looking at: which files
were open, how every layer was set up, the crosshair, the panes on screen, each camera, your region edits,
your measurements and the theme. It is a few kilobytes of readable JSON and does **not** contain your data;
it points at the files on disk.

| | |
|---|---|
| **⌘S / Ctrl+S** | Save. A sheet the first time, then the same file with no dialog |
| **⇧⌘S / Ctrl+Shift+S** | Save As… |
| **⌘O**, a drop, **File ▸ Open Recent**, or a double-click in the file manager | Open one |

The first Save sheet opens **beside your data**, offering `<the first dataset's folder>/<its name>.tetravox.json`.
The title bar tells you where you stand: a bare `Tetravox` means nothing open or nothing changed, a `•` means
unsaved changes, and a name means a scene file. The `•` is deliberately eager — it appears for anything that
*could* have changed the scene, including a camera you moved and put back. Saving again costs a keystroke;
not being told costs the work.

Opening a scene **replaces** what is on screen. Dropping a scene and three volumes at once is the one thing
not to do: the scene wins and the volumes land on top of it.

**When the data has moved,** Tetravox looks in three places in order — the path recorded relative to the
scene file (which is what makes "copy the whole folder" work), the absolute path it had when saved, and the
file's own name next to the scene. If a file is in none of them the **Locate** dialog lists what is missing,
what was tried, and the fingerprint recorded for each; point it at the file and confirm. Nothing loads until
you have answered, because half a scene with the wrong files in it is worse than no scene. You can **Skip** a
file — its layers are left out and the rest opens.

The fingerprint (`tvxfp1-…`) identifies a file by its length and a digest of three windows of its bytes. It
tells you whether the file you are pointing at is the one the scene was built on. It is not a security check,
and it will not notice an edit deep inside a large file that missed all three windows.

Two things to know if you edit a scene by hand: a threshold with no bound is written as `null`, not
`Infinity` (JSON has no infinity), and `version` is `2` — files written by older builds say `1` and are
upgraded on load, while a version this build does not know is refused rather than guessed at.

**Reopen last scene on launch** is off by default, in Settings ▸ Scenes. It is off because reopening a scene
reloads every file in it and a head mesh can be well over 100 MB. A file named on launch always wins over the
remembered scene.

## Screenshots & video

The toolbar's screenshot button saves one pane or the whole grid as a PNG, at a size or scale you choose,
with the DPI written into the file so it drops into a manuscript at the right physical size. Choose which
chrome to include — colour bar, orientation letters, crosshair, corner info, scale bar, cube — and whether
the background is the scene's, white, black, or transparent. The **figure** presets go further: a labelled
multi-panel export on white, sized in millimetres at the DPI a journal asks for.


For a batch of figures, or a video, drive the app from a script instead: it runs with no window and never
takes the focus, so a sweep through 200 slices can render while you work. See
[Automation & Python]({{ site.baseurl }}/AUTOMATION.html) and the Python client in [`python/`](../python).

## Keyboard shortcuts

Every shortcut is suppressed while a text field has focus. The toolbar's **?** button shows this list in
the app, grouped in tabs by what each binding acts on.

![The key-map dialog, bindings grouped in tabs](screenshots/2026-08-29/ui/ui-keymap-tabs.png)

**View**

| Key | Action |
|---|---|
| `r` | Reset the active view to fit the scene |
| `x` | Cycle the layout |
| `o` | Toggle the 3D camera between perspective and orthographic |
| `c` | Toggle the crosshair |
| `k` | Link or unlink the active slice pane from the shared cursor |
| `⇧K` | Link every pane again |
| `Home` | Reset: refit every view, send the cursor to world (0, 0, 0), cancel any measurement in progress — layers and loaded datasets are untouched |

**Measure** (and annotate)

| Key | Action |
|---|---|
| `m` | Measure mode: two clicks in a pane give a length in mm, a third an angle |
| `Esc` | Cancel the measurement being placed |
| `⇧⌫` · `⇧Del` | Delete the most recently placed mark or measurement (Clear all is in the Annotate menu) |
| `⌫` · `Del` | Delete the selected mark or measurement (click one with no tool armed, or its row in the panel) |
| `e` | Drawing on or off, with the last tool used (arrow, pen, lasso or distance/angle) |
| `h` | Hide or show every mark and measurement, in every pane and in screenshots |
| `w` | Arrow + label: drag from tail to head in a 2D pane, then type the label |
| `b` | Pen: drag to draw in a 2D pane |
| `l` | Lasso: drag a closed outline in a 2D pane; it shows its area |

**Camera presets**

| Key | Action |
|---|---|
| `1` – `6` | 3D camera preset A, P, L, R, S, I |

**Compare** (the digits mean this instead while the Compare layout is on)

| Key | Action |
|---|---|
| `0` | The active pane shows its scan in the layer's own look |
| `1`–`6` | The active pane shows its scan in that look, as numbered in the pane's Look menu |

**Layers**

| Key | Action |
|---|---|
| `[` / `]` | Previous / next layer becomes active |
| `v` | Toggle the active layer's visibility |
| `⌃↑` / `⌃↓` (or `⌘↑` / `⌘↓`) | Move the active layer up / down the stack |
| `,` / `.` | Previous / next 4D volume, or previous / next field of the active mesh layer |

**Cursor**

| Key | Action |
|---|---|
| `PgUp` / `PgDn` | Step one slice forward / back along the view normal |
| `↑` `↓` `←` `→` | Nudge the cursor |

**Panels**

| Key | Action |
|---|---|
| `⌃[` / `⌃]` (or `⌘[` / `⌘]`) | Collapse/expand the left layer panel / the right info panel (drag a sidebar's inner edge to resize it; double-click the edge to reset) |

**Pointer gestures** (not keys, but part of the same sheet)

| Where | Gesture | Action |
|---|---|---|
| 2D panes | Left-click / drag | Move the crosshair to the point under the pointer |
| | Wheel | Step the slice ±1 |
| | `⌘`/`Ctrl` + wheel, or pinch | Zoom about the pointer |
| | Right-drag | Window/level the active layer |
| | Middle-drag · `Space` + drag | Pan the pane — left-drag never pans |
| | `Shift` + drag | Change the active layer's opacity |
| 3D pane | Left-drag | Orbit (arcball) |
| | Right-drag | Pan |
| | Wheel | Dolly |
| | Click or double-click | Pick, and move the cursor to the hit point |
| Regions list | Click | Select the region (⇧/⌘-click for several) |
| | Alt-click | Solo: hide every other region |
| | Double-click | Move the cursor to the region's centroid |

**Oblique planes**

Drag the gizmo ring handles to rotate the plane; drag its stem to slide it along the normal. Plane-from-3-points
takes the next three clicks in any 2D pane. A camera preset puts the pane back on axial / coronal / sagittal.

**Extension keys** are not in this table, and that is deliberate: `a s d f g n p t z Delete Backspace` are
lent to whichever [extension](#extensions) is open and mean nothing when none is — except that plain `Delete` /
`Backspace` delete a selected mark or measurement first. They are resolved
**after** everything above, so no extension can change what any key on this page does, and `Esc` is
never one of them. The `?` sheet grows an **Extensions** tab listing the active extension's own
chords. The [sEEG contacts]({{ site.baseurl }}/guide/seeg-contacts.html) extension binds these:

| Key | Action |
|---|---|
| `a` | Add contacts (place mode) |
| `s` | Snap the selected contact to the metal |
| `⇧S` | Snap the whole electrode |
| `n` / `p` | Next / previous contact |
| `f` | Re-fit the shaft |
| `t` | Flip which end is the tip |
| `g` | Contacts visible through slices |
| `Delete` / `⌫` | Delete the selected contact |
| `z` / `⇧Z` | Undo / redo |

`⌘O` / `Ctrl+O` (Open…) is bound in the Electron application menu, not in this map, so it is never double-bound.

## Troubleshooting

* **"No WebGL2 context"** — the app checks for a working WebGL2 context at startup and shows this screen
  instead of a blank window when `getContext('webgl2')` returns `null`. Update your GPU drivers, or check
  `chrome://gpu` for what was blocklisted.
* **A black or empty 3D view with a mesh loaded** — the mesh may have no surface triangles of its own
  (SimNIBS `grey_*.msh` files have none). Tetravox extracts the boundary for you; if it is still empty,
  check the tissue table for everything switched off.
* **"Reduced precision" in the status bar** — your GPU lacks `EXT_texture_norm16`, so a 16-bit volume is
  being displayed through an 8-bit texture. Values you probe are unaffected: they are read from the original
  samples, not from the texture.
* **A slow, software renderer** — the status bar names the renderer. `chrome://gpu` in any Chromium says why
  the GPU was refused.
* **The window opens black on a light theme** — please report it; the background colour is meant to be read
  from your saved theme before the first frame.
* **A large mesh is slow to load or the app feels sluggish** — a head mesh can be well over 100 MB; loading
  and re-loading it (for example via "reopen last scene on launch") costs real time and memory. Keep that
  setting off unless you want it, and prefer opening one heavy dataset at a time when memory is tight.
* **macOS refuses to open the app ("Tetravox is damaged and can't be opened")** — the official releases are
  signed and notarised and open directly; this is Gatekeeper's message for an **unsigned local build**
  (`pnpm package` without a certificate), not a corrupted download. `xattr -dr com.apple.quarantine
  /Applications/Tetravox.app` clears it once.
  Clear the quarantine attribute: `xattr -dr com.apple.quarantine /Applications/Tetravox.app`.
* **A scene won't fully load — "Locate" dialog appears** — Tetravox couldn't find one or more files at any
  of the three places it checks (path relative to the scene, the absolute path it had when saved, or the
  file's own name next to the scene file). Point Locate at the real file, or Skip it to open the rest of the
  scene without it.
