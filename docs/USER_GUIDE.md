---
layout: page
title: User Guide
permalink: /USER_GUIDE.html
nav_order: 3
---

# Tetravox — user guide

A viewer for voxel volumes (MRI, CT, label maps), finite-element and surface meshes, and tractograms, with a
3D view and sagittal / axial / coronal slices that all follow one crosshair. It is built for the brain: head
models, atlases, cortical surfaces, tractography and simulated stimulation fields. Other body regions are
covered in [Beyond the brain]({{ site.baseurl }}/guide/beyond-the-brain.html). To install the app see the
website's [Install](https://idossha.github.io/tetravox/install) and [Get
started](https://idossha.github.io/tetravox/get-started) pages.

Reading a scan: [Compare]({{ site.baseurl }}/guide/compare.html) shows two scans, or one scan in two windows,
side by side; a volume's [editor]({{ site.baseurl }}/guide/volume-layers.html) has the CT window presets, slab
MIP and the 3D volume render; [Measurements & annotations]({{ site.baseurl }}/guide/measurements.html) covers
distances, arrows with labels, the pen and the lasso.

![The 2×2 layout: three linked T1 slices and the 3D pane](screenshots/2026-08-29/brain/brain-t1-2x2.png)

## Opening data & formats

Drag files onto the window, press **⌘O / Ctrl+O** (File ▸ Open…), or name them on the command line
(`Tetravox T1.nii.gz ernie.msh`). Opening data **adds** to what is on screen; opening a scene **replaces** it.

**No data to hand?** File ▸ **Sample Data…** lists public datasets — a SimNIBS head with tissues, pial
surfaces, an EEG net and a TI field, plus scans of other body regions — each with its source and licence. One click downloads it (once, into the app's cache) and opens a ready-made scene,
replacing what is on screen. File ▸ Save Scene As… keeps your changes to it.

| Kind | Formats |
|---|---|
| Volumes | NIfTI-1/2 (`.nii`, `.nii.gz`, including 4D), FreeSurfer `.mgh` / `.mgz`, NRRD (`.nrrd`), MetaImage (`.mha`) |
| Meshes | Gmsh `.msh` (v2.2, v4.1), VTK (`.vtk`, `.vtu`, `.vtp`), MEDIT `.mesh`, STL, PLY, OBJ, OFF |
| Surfaces | GIfTI (`.gii`, `.func.gii`, `.shape.gii`, `.label.gii`), FreeSurfer surfaces, `curv`, `.annot` |
| Points | Gmsh parsed views (`.geo` / `.pos` — SimNIBS electrode nets), CSV positions |
| Tractograms | `.trx`, `.tck`, `.trk` — see [Tractograms]({{ site.baseurl }}/guide/tractograms.html) |

NRRD and MetaImage must carry their data in the same file (a detached `.nhdr` / `.mhd` is reported, not read).
DICOM is not read: convert with `dcm2niix` first.

Sidecars beside a file are picked up automatically:

| Sidecar | Gives you |
|---|---|
| `<mesh>.msh.opt` | tissue names (WM, GM, CSF …), their colours, and the field range to open at |
| `<volume>_LUT.txt` | region names and colours for an atlas or a tissue map |

Without a `.msh.opt`, a mesh with no named tissues (SimNIBS's `ernie.msh`, for one) lists `tag 1`, `tag 2`, …
in a fallback palette.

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

In the **3D pane** left-drag orbits, right-drag pans and the wheel dollies. A **click** (without dragging)
puts the crosshair on what you clicked — a surface, a volume render, a slice plane or a streamline — and every
slice pane re-cuts through it, panning if the point would be out of view. A click on empty space does nothing.
The 3D pane draws the crosshair as two amber lines on top, so you can find it inside a surface.

| Control | Does |
|---|---|
| Toolbar layout, or `x` | **2×2**, **1+3**, **3D**, **Compare**, or one slice pane |
| `r` / `Home` | reset the active view / reset every pane and send the crosshair to world origin |
| `c` | hide or show the crosshair |
| `o` | orthographic or perspective in the 3D pane |
| **RAD** / **NEU** toggle | radiological or neurological convention; the badge is always shown on each 2D pane |
| **Scale** | a millimetre scale bar |
| **Cube** | an orientation cube in the 3D pane; click a face, or press `1`–`6` for A/P/L/R/S/I |

Each 2D pane shows orientation letters on all four edges and a corner block (view, slice index, world RAS).
Zoom is per pane. The background is black in both themes, as on a reading workstation.

### Unlinking a pane

To hold one slice still while you move through the others — the CT slice that shows a contact, say, while you
hunt for it in the MRI — unlink that pane: click the chain-link button in its top-left corner (in Compare,
beside the orientation picker), or press `k` for the active pane. Its button turns amber and reads
**Unlinked**; clicks, the wheel, the arrows and a typed coordinate in that pane move only it, and moving the
crosshair elsewhere leaves it alone. Click again or press `k` to relink (it snaps back to the shared
crosshair); `Shift+K` relinks every pane. The 3D pane always shows the shared crosshair. The link state is
saved with the scene.

![Coordinate read-out in four spaces at once](screenshots/2026-08-29/features/feat-coordinates.png)

The **info panel** near the coordinate bar has two blocks: `Cursor` (the last click) and `Mouse` (live). Each
names its layer and gives the voxel index and value, the region name, or the element id, tissue tag and every
field value at that point.

## Compare

**Compare** (toolbar) puts two slice panes side by side, each with its own orientation, layers and look: a
sagittal CT beside a coronal MRI, or the same CT in a brain window and a bone window.

![The same head CT in the Brain and Bone looks](screenshots/2026-08-29/features/feat-compare-ct-looks.png)

**Putting a layer in a pane.** The strip above the panes holds a picture of every open layer. Drag a picture
onto a pane to show that layer there **instead of** what it showed; hold **Shift** while dropping to **add**
it on top (electrodes over a CT, say) — an added scan gets an opacity slider in the pane's header. From the
keyboard, focus a picture (Tab) and press **1** / **2**, or **Shift+1** / **Shift+2** to add. A layer you open
later stays out of both panes until you put it there.

**Which pane is which.** Pane **1** is left, **2** right. The active pane has a thicker outline and a filled
number, and each picture in the strip shows the numbers of the panes that use it. Pick a pane's orientation in
its header. Zoom and pan are per pane; the crosshair is shared unless you
[unlink]({{ site.baseurl }}/guide/panes.html#unlinking-a-pane) a pane.

**Looks.** Hover a scan's picture, or click its **Looks ▾** (Enter), to see its ready-made looks:

| Row | Looks |
|---|---|
| **CT windows** | **Brain**, **Soft tissue**, **Bone**, and **Bone MIP** — the bone window with the brightest voxel over 6 mm, so electrode shafts read as lines |
| **Auto windows** | **Contrast** (the upper half of the intensities) and **Hot spots** (the brightest 5 % in colour) |

Drag a look onto a pane (or focus it and press **1** / **2**) to show the scan in that look **in that pane
only**; the layer and the other pane are unchanged. `Esc` closes the looks.

Each pane also has a numbered **Look** menu in its top-right corner. In Compare, **1**–**6** pick from the
active pane's menu and **0** returns to the scan's own look; so does the **×** in the pane header. Right-drag
in a pane fine-tunes that pane's look only. A scene saved in Compare reopens in Compare, with each pane's
layers and looks.

## Volume layers

One row per volume layer, bottom to top, each with an eye, an opacity slider and a triangle that opens its
editor. **Settings ▸ Appearance ▸ Show one layer at a time** keeps only one editor open. The active layer has
an accent border and is what right-drag, `Shift+drag` and the keys act on: `[` / `]` change the active layer,
`v` toggles its visibility, `Ctrl+↑/↓` reorders it.

A scan's editor has a **2D** part (how it looks in the slice panes) and a **3D** part (what it adds to the 3D
pane). Rarely needed settings sit behind each part's **Advanced**.

### The 2D part — window, presets and slab

**Colormap**, the **histogram** with draggable window and threshold handles, and a **Presets** menu:

| Group | Presets |
|---|---|
| **CT (HU)** | **Brain** (W 80 L 40), **Subdural** (W 200 L 75), **Stroke** (W 40 L 40), **Soft tissue** (W 400 L 40), **Bone** (W 2800 L 600) |
| **Percentiles** | **1–99%**, **50–99.9%**, **95–99.9%** — from the volume's own distribution |

Nothing is applied on its own when a file opens. The window reads `W <width> L <level>`; you can also type
**Low** and **High**.

**Thickness** turns the slice into a slab, centred on the slice, in every slice pane:

| | Use it for |
|---|---|
| **Off** | the plain slice |
| **MIP** | the brightest voxel through the slab — vessels, contrast, electrode shafts crossing the plane |
| **MinIP** | the darkest voxel — airways, dark veins |
| **Mean** | the average — quieter noise |

Set the thickness in millimetres (one voxel up to the maximum the field shows). The info panel still reads the
single voxel under the crosshair and notes that a slab is on.

Under **Advanced**: **Clear background** hides every voxel at or below a value, so the padding around a scan
drops away (on by default when a volume has a padded background; raise it to hide low noise too). **Sampling**
is **Smooth** or **Voxels** (hard edges). **Threshold** hides values outside a range.

A **simulated field** — tES (`TI_max`, a tDCS or tACS magnitude) or a TMS E-field — is an ordinary volume
layer on a `hot` scale, thresholded from its own percentiles, with a colour bar.

![A field thresholded over a T1, and on the grey-matter mesh](screenshots/2026-08-29/hero/hero-field-on-mesh.png)

A label volume gets **Labels** — **Fill**, **Outline** or **Both** — and an outline width instead of a window;
see [Atlases & regions]({{ site.baseurl }}/guide/atlases-regions.html). A 4D volume gets a frame stepper; `,`
/ `.` step it too.

### The 3D part — slice planes, surface and volume render

Three switches, each with its settings underneath while it is on.

**Slice planes** shows the three slice planes through the crosshair in the 3D pane.

**Surface** builds a solid surface at one **Level** of the scan, with its own **Colour** and **Opacity**. It
starts at the outer boundary — skin against air on a head MRI or CT. Move **Level** for another boundary: on a
CT, bone from about 300 HU, metal from about 2000 HU. A level that would be too detailed to draw is built
coarser, and a line under the controls says **Simplified 2×** (or 3×, …); if it cannot be built at all, **Use
suggested level** goes back to the boundary. A label volume gives one surface per visible region in its own
colour. Click the surface to bring the slices there. For a surface of a field on a mesh, see
[Isosurfaces]({{ site.baseurl }}/guide/isosurfaces.html).

**Volume render** draws the scan itself in the 3D pane, with its own window, so the slices can stay on a brain
window while the 3D pane shows the skull.

| Setting | What it does |
|---|---|
| **Mode** | **MIP** shows the brightest voxel along each line of sight — vessels, bone, contrast, metal. **Translucent** builds the volume up like fog |
| **Look** | **Bone (CT)**, **Skin (CT)** or **Metal (CT)** for a CT, **Auto** for anything else. **Slice window** colours it through the slices' window |
| **Density** | Translucent only: how opaque one millimetre of the densest material is |

The exact **Range** and **Ramp** are under **Advanced**. **Click the render to move the crosshair there** (in
MIP to the brightest point, in Translucent to where it turns solid). A MIP render hides the scan's own
Surface; **Show both** switches the render to Translucent so the surface shows inside it. Label volumes have
no volume render.

![A head CT rendered Translucent in the Bone look](screenshots/2026-08-29/features/feat-volume-render-ct.png)

### Diffusion tensors

Open the T1 and the tensor NIfTI (six components, e.g. SimNIBS `DTI_coregT1_tensor.nii.gz` or FSL
`dtifit --save_tensor`). In the tensor layer's properties choose **Display ▸ Tensor · FSL / SimNIBS**; NIfTI
symmetric-matrix files use the other component-order option.

Ellipsoids appear on the slices, coloured by principal direction: red left/right, green anterior/posterior,
blue superior/inferior. Zoom in to see their shapes; lengths show relative eigenvalues, not absolute
diffusivity.

| Control | Does |
|---|---|
| **Spacing** | sample every 1, 2, 4 or 8 voxels; raise it if the grid is too large to draw |
| **Min FA** | hide less-anisotropic tensors (isotropic ones are grey; invalid ones are hidden) |
| **Axes** | the frame the producer stored components in: FSL (default for FSL data), voxel axes or world RAS |
| **Show tensor slices in 3D** | the same glyph slices in the 3D pane |

A sheared voxel-axis affine needs resampling first. **Display ▸ Scalar frames** goes back to the individual
components. Tensor settings are saved with the scene.

## Atlases & regions

A label volume (an atlas such as FreeSurfer's aseg, or a tissue segmentation) loads like any other volume and reads names and colours from a `<volume>_LUT.txt` beside it. Its editor draws it as **fill**,
**outline**, or both.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-t1-thalamus.png" alt="Two atlas regions soloed on the T1, and as a surface in 3D" loading="lazy">
    <figcaption>Two atlas regions soloed on the T1</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/ui/ui-region-panel.png" alt="The region panel listing atlas regions" loading="lazy">
    <figcaption>The region panel</figcaption>
  </figure>
</div>

The **region panel** lists everything labelled — atlas and tissue-map regions, mesh tissue tags, surface
annotations — with an eye, colour swatch, name, id and count. Search as you type.

| Action | Does |
|---|---|
| Click / ⇧- or ⌘-click | select and emphasise one / several |
| **Alt-click** | solo: hide every other region |
| Double-click | move the crosshair to the region's centroid |
| **Show all** / **Hide all** / **Invert** | at the top of the panel |
| Click a labelled voxel or tissue in a pane | selects its row |

**Names by default.** A file with no lookup table but FreeSurfer's numbering (an aseg or aparc) gets
FreeSurfer's names and colours, and the panel says *Names: FreeSurfer, assumed from label ids*. This only
happens when the ids look like FreeSurfer's (left/right pairs, not simply 1 to N), so a tissue map or a mask
keeps its numbers. **Use numbers** turns it off for this scene; **Load names…** takes your own table, which
always wins.

![One region soloed, and the same region as a 3D surface](screenshots/2026-08-29/brain/brain-t1-thalamus.png)

Colours you override and regions you hide are saved with the scene. A per-row **Reset** restores the file's
colour; **Save LUT…** writes the merged table out.

## Meshes

Each mesh has a tissue table (name, colour swatch, eye, opacity). Colour by tag, a solid colour, a node or
element field (with a component selector), or a `.annot` label.

![A head mesh: tissue cross-sections in the slices, scalp in 3D](screenshots/2026-08-29/brain/brain-tissues-2x2.png)

Opacity is per tissue: one tissue can carry a field's colours while the others keep their own, and an outer
surface can be made translucent without washing out what it covers.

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

| Tool | Does |
|---|---|
| **Element edges** | draw the element boundaries, including on cut faces |
| **Clip planes** | up to six, with a drag gizmo and a *follow cursor* option; cut faces are capped solid, not hollow |
| **Isolation** | keep only elements matching tags, a field range, a sphere, a box, or the regions of a label volume |

![The skull through a translucent scalp](screenshots/2026-08-29/brain/brain-mesh-skull-3d.png)

A scalar field on the mesh — `TI_max`, a tDCS `E` magnitude, a TMS E-field — colours the surface directly,
with a colour bar. A mesh with several fields (a TI-Toolbox `<montage>_TI.msh` carries `TI_max`, `hf_peak` and
`hf_sar`) shows them as buttons under **Field** (a dropdown past six); `,` / `.` step through them. Each field
keeps its own colormap, range and threshold. A `.msh` carries no units, so the colour bar shows units only
when the app that opened the file supplied them.

![TI_max above its 90th percentile, over the T1 and on the cortex](screenshots/2026-08-29/brain/brain-mesh-ti-max-2x2.png)

**In the 2D panes** a tet mesh shows its cross-section — filled tissue polygons and boundary contours — and
sweeps with the slice, with or without a volume loaded. Surface meshes appear as outlines; see [Surfaces &
annotations]({{ site.baseurl }}/guide/surfaces-annotations.html).

![A mesh cross-section filled by its field, tissues outlined](screenshots/2026-08-29/brain/brain-mesh-tdcs-magne-2x2.png)

## Tractograms

Open a **TRX**, **MRtrix TCK** or **TrackVis TRK** file like any other. Streamlines are drawn in world
millimetres, so they overlay any open volume or mesh. A TRK without a usable `vox_to_ras` is refused (its
points have no known position). Tracking, editing streamlines and computing connectomes are out of scope.

![A whole-brain tractogram coloured by direction, over FA](screenshots/2026-08-29/hero/hero-tracts.png)

**Large files** open as a uniform subset, labelled e.g. "displaying 48,300 of 200,000 streamlines"; the same
scene reopens to the same subset. **Load full** reads as much as graphics memory allows (about 25 million
points); a larger file stays a subset.

| Control | Does |
|---|---|
| **Colour** | by direction (red left-right, green front-back, blue up-down) by default; or a solid colour, a per-vertex or per-streamline field, or a group. A field threshold hides parts of streamlines |
| **Filter streamlines** | hide whole streamlines by a per-streamline field, including `length_mm` |
| **Groups** | from a TRX's `groups/` or any whole-number per-streamline field (a bundle id); each has a show box and *only* |
| **Width** | in pixels; 1 px is by far the fastest |
| **2D slab** | how far from a slice a streamline still draws |

![Only streamlines of 140 mm and over, coloured by length](screenshots/2026-08-29/brain/brain-tracts-2x2.png)

**Coming from MRtrix3.** Open a `.tsf` from File ▸ Open, or use **Attach file…** for a `.txt` or `.csv` such
as `tcksift2` weights or `tck2connectome -out_assignments`. Values line up even when only a subset is shown; a
file from a different tractogram is refused. **End to end** colours a whole streamline by its overall
direction. Selecting by region and connectome browsing are in the
[Tract tools](https://idossha.github.io/tetravox/extensions/tract-tools) extension (File ▸ Extensions…).

**Sample onto tracts** makes a per-vertex field from anything open: a volume (nearest voxel for a label
volume), a 3-frame volume as a vector, or a tet mesh's element or node field. For a vector choose magnitude,
`v·t`, `|v·t|` or `|v×t|` (`t` is the streamline tangent); for the `t` choices **Stored in** must say how the
vectors were saved — *world* for MRtrix `tensor2metric`, *FSL* for `dtifit`'s `V1` (wrong numbers under
*world*), or *voxel axes*. Points outside the source draw grey and are left out of statistics; the panel says
how many. A saved scene re-samples on open.

Click a streamline in 3D, or put the cursor on one in any pane, to read its index in the file, the nearest
vertex, every per-vertex and per-streamline value, and its groups.

## Surfaces & annotations

A surface (GIfTI, FreeSurfer, STL/PLY/OBJ, OFF, `.vtp`) draws its intersection with each slice as a coloured
outline that sweeps with the slice; clicking an outline selects that surface. In 3D it is a shaded surface.

A FreeSurfer `.annot` colours a surface by its region labels: pick it from the same *colour by* control as
mesh layers. Its regions appear in the [region panel]({{ site.baseurl }}/guide/atlases-regions.html).

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-t1-pial-left.png" alt="Left pial surface as slice contours and shaded in 3D" loading="lazy">
    <figcaption>Left pial surface as slice contours and shaded in 3D</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-t1-cortex-both.png" alt="Both hemispheres' cortical surfaces, each in its own colour" loading="lazy">
    <figcaption>Both hemispheres' cortical surfaces, each in its own colour</figcaption>
  </figure>
</div>

## Isosurfaces

An isosurface layer extracts a level surface from a volume or a scalar field on a mesh, at a level set with a
slider ranged to that source's data. On a mesh the surface is exact, not resampled. Controls: source, level,
colour, opacity, smoothing, and flat or smooth shading. A label volume gives one isosurface per visible region
in its own colour.

![The brain stem from the atlas as an isosurface](screenshots/2026-08-29/features/feat-labels-iso-brainstem.png)

## Vector fields

A mesh field with three components (a SimNIBS `E` field, per node or element) can be drawn as **glyphs** —
arrows at vertices, element centroids or tetrahedron centroids — with `fixed`, `linear`, `sqrt` or `log`
length scaling. The line under the colour bar states the scaling in words. Scalar fields are not offered.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-mesh-e-glyphs-2x2.png" alt="E-field arrows on the cortex in the 3D pane of a 2×2" loading="lazy">
    <figcaption>E-field arrows on the cortex in the 3D pane of a 2×2</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-mesh-e-glyphs-3d.png" alt="The same arrows filling a single 3D pane" loading="lazy">
    <figcaption>The same arrows filling a single 3D pane</figcaption>
  </figure>
</div>

## Points & electrodes

A points layer holds electrodes, ROI spheres or any labelled 3D locations, read from a Gmsh parsed view
(`.geo` / `.pos`, e.g. a SimNIBS EEG net) or a CSV of positions such as `eeg_positions/*.csv`. Its editor sets
shape (sphere or dot), radius in mm, colour, opacity and labels. A searchable list shows every point with a
jump-to button and a per-point colour/radius override. Points with values can be coloured by value; a
label-size control appears when the points have labels.

A points layer owned by an [extension]({{ site.baseurl }}/guide/extensions.html) — such as [sEEG
contacts]({{ site.baseurl }}/guide/seeg-contacts.html) — shows a read-only summary instead; edit it in the
extension's panel. Visibility, opacity and stacking order stay on the row.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/features/feat-points-eeg-3d.png" alt="An EEG net as labelled points in 3D" loading="lazy">
    <figcaption>An EEG net as labelled points in 3D</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-t1-eeg.png" alt="The same net on the slices and over the head" loading="lazy">
    <figcaption>The same net on the slices and over the head</figcaption>
  </figure>
</div>

## Measurements & annotations

Everything you measure or draw is under the toolbar's **Annotate ▾** menu. While a tool is on, the button is
filled and names it.

| Tool | Key | What you do |
|---|---|---|
| **Distance / angle** | `m` | click two points for a length, a third for an angle |
| **Arrow + label** | `w` | drag from tail to head in a slice pane, then type the label |
| **Pen** | `b` | drag to draw freehand in a slice pane |
| **Lasso** | `l` | drag a closed outline in a slice pane; it shows the enclosed area in mm² |

**Measuring.** Click a point (in 2D it lands on that plane; in 3D on the surface you clicked), click a second
for a **distance** in mm, a third to turn it into an **angle** about the second point. A fourth click starts a
new one; `Esc` drops a half-placed one. Lengths are world millimetres, the same at any zoom.

![Distance and angle measurements across the panes](screenshots/2026-08-29/features/feat-measure.png)

**Drawing.** An arrow asks for its label when you let go: Enter keeps it, `Esc` drops it. A mark shows on the
slice it was drawn on, always in the 3D pane, and in screenshots.

![An arrow with label, a lasso with area, and a pen stroke](screenshots/2026-08-29/features/feat-annotations.png)

| Key | Does |
|---|---|
| `e` | drawing on or off, with the last tool used |
| `h` (or **Annotate ▸ Hide all**) | hide every mark and measurement, in panes and screenshots, without deleting |
| `Delete` / `Backspace` | remove the selected mark (with no tool on, click it in a pane or its row in the right panel) |
| `Shift+Delete` / `Shift+Backspace` | remove the newest mark, selected or not |
| **Annotate ▸ Clear all…** | remove everything, after asking |

The right panel lists every mark and measurement with jump-to and delete buttons. Marks, measurements and
whether they are hidden are saved with the scene.

## Beyond the brain

Nothing in Tetravox is specific to the head. CT and MRI of the chest, abdomen, spine and pelvis open the same
way, and their segmentations behave like any label volume: outlines or fill in the slices, one surface per
label in 3D. The **Soft tissue** and **Bone** CT presets suit them, and File ▸ Sample Data… has abdominal,
chest and spine scans to try.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/modalities/mod-abdomen-ct-labels-axial.png" alt="Organ labels as outlines over an abdominal CT" loading="lazy">
    <figcaption>Organ labels as outlines over an abdominal CT</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/modalities/mod-spine-ct-labels-sagittal.png" alt="Vertebra labels as fill plus outline" loading="lazy">
    <figcaption>Vertebra labels as fill plus outline</figcaption>
  </figure>
</div>

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/features/feat-isosurface-organs-abdomen.png" alt="Abdominal organs as one surface per label" loading="lazy">
    <figcaption>Abdominal organs, one surface per label</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/modalities/mod-wholebody-mri-coronal.png" alt="A whole-body MRI with 49 labelled structures" loading="lazy">
    <figcaption>A whole-body MRI with 49 structures</figcaption>
  </figure>
</div>

More in the [Gallery](https://idossha.github.io/tetravox/gallery#beyond-the-brain).

## Extensions

An **extension** is a first-party tool — an editor for one kind of data, with its own panel, keys and file
formats — that you download and turn on yourself. None is built in; all arrive through **File ▸ Extensions…**.

**Opening one.** The `▾` switcher in the toolbar's right cluster (beside `?` and `⚙`) lists the extensions on
this machine; pick one to open its panel, pick it again to close it. With an extension open, its tabs run
across the top of the right panel, and an **Inspect** button in the toolbar flips between the extension and
the usual Inspect panel (coordinates, measurements, read-out, file header) without losing anything. Drag the
panel's edge to resize it.

**Its own window.** The `⧉` in the panel (or beside a row in the switcher) moves the extension to a window of
its own — same editor, same undo history, same unsaved edits; closing the window brings it back to the panel.
That is how several extensions are open at once: one in the panel, the rest in windows. Opening a second
extension into the panel moves the first to a window.

**Keys.** An active extension may bind a few letter keys (see [Keyboard
shortcuts]({{ site.baseurl }}/guide/keyboard-shortcuts.html)); they never override a built-in key, and the `?`
sheet lists them under **Extensions**.

**Unsaved work.** The extension's status is the leftmost cell of the status bar. It saves its own files from
its panel: while it has unsaved work the title shows `•`, and New, opening a scene or closing a dataset ask
first. `⌘S` saves the scene, not the extension's files.

**Scenes and layers.** A scene records what the extension needs to reopen, not the data. Layers an extension
owns show a read-only summary in the layer panel.

**Installing.** File ▸ Extensions… (or *Manage extensions…* in the switcher) shows one card per extension:

| The card says | What it means |
|---|---|
| **Download & enable** | In the catalogue, not on this machine |
| **Enable** | Its files are here; it is not allowed to run |
| **Enabled ✓**, with **Disable** | It is running |
| **Update to 1.1.0** | A newer version this build can run is available |
| Greyed, *needs Tetravox host API 2* | Written for a newer Tetravox; update the app |

**Downloading is not turning on.** Files land in `~/.tetravox/modules/` and do nothing until you enable them.
The first time, a sheet names the extension, its version and repository, and everything it will be able to do:

- read the file types it declares, from files *you* choose;
- write the file types it declares, to files *you* name, plus declared sidecars (a timestamped `.bak`, an edit
  log);
- bind its keys while active;
- run its operations from a job file;
- keep its own record in a saved scene.

**Enable it only if you trust where it came from.** An enabled extension has the same access to your files as
the app. Tetravox checks that the files are exactly the ones the catalogue lists, at download and every time
the extension is enabled — that guards against tampering, not against a bad author. Catalogue extensions are
reviewed before they are listed.

**Disable** stops it at once and keeps its files; **Remove** deletes them; **Show folder** opens
`~/.tetravox/modules/`. An **update** asks for consent again. The catalogue refreshes at launch (unless
Settings ▸ Startup ▸ *Check for updates on launch* is off) and whenever the dialog opens. Offline, the dialog
still lists what is installed and what the app shipped with.

A job file may use an enabled extension's operations; a job naming one that is installed but not enabled stops
and says which to turn on. See [Automation & Python]({{ site.baseurl }}/AUTOMATION.html).

## sEEG contacts

The **sEEG contacts** extension edits stereo-EEG depth-electrode contacts: open a registered CT and the BIDS
`electrodes.tsv` localised on it, fix what the localiser got wrong, and write the table back with a backup and
an edit log. It reads and writes the same files as the 3D Slicer *SEEG Contact Editor* (`seegprep`), so the
two can be used on the same subject.

Install it from **File ▸ Extensions…** (see [Extensions]({{ site.baseurl }}/guide/extensions.html)); opening
one of its files then brings it up. Full reference:
[github.com/idossha/tetravox-seeg](https://github.com/idossha/tetravox-seeg).

### Opening a subject

Open either file and the extension finds the other beside it:

| File | Where |
|---|---|
| the registered CT | `derivatives/seegprep/sub-<id>/ct/sub-<id>_acq-bone_space-T1w_ct.nii.gz` |
| the electrodes table | `derivatives/seegprep/sub-<id>/ieeg/sub-<id>_space-T1w_electrodes.tsv` |

It also picks up the `_coordsystem.json`, an existing `_editlog.json`, and the T1 at
`derivatives/SimNIBS/sub-<id>/m2m_<id>/T1.nii.gz`. Opening the table first is fine; Snap needs the CT open.

Delimited tables with the usual column names (`name`/`label`, `x`/`y`/`z` or `R`/`A`/`S`) and 3D Slicer
`.fcsv` files are read; without an electrode column the electrode comes from the contact name (`LHIP8` →
`LHIP`). A missing required column is refused with a message naming the columns found.

On load the CT is shown grey with everything below **150 HU** hidden, leaving bone and metal; change that in
the volume editor. If a T1 sits above the CT in the layer list, move the CT up. An existing `_editlog.json`
shows a banner: the table was hand-edited before.

### Editing

The contacts are one points layer, `Contacts · <table stem>`: a dot per contact, a line along each shaft, and
each name — all in the electrode's own colour. Contacts off the current slice are drawn faintly (**ghosts**).

| Switch | Does |
|---|---|
| **Ghost** (`g`) | draw the contacts that are not on this slice, faintly |
| **Wire** (`d`) | draw the shaft lines |
| **size − / +** | contact size, 2–12 px (also the click target) |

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

**Clicking a contact selects it**: the electrode dropdown follows, the crosshair moves onto it and a ring
marks it. Clicking a **ghost** brings the slice to that contact; click again to drag it. A click off any
contact moves the crosshair as usual; `Esc` returns to selecting.

**Snap** moves a contact to the brightest metal within the panel's radius (0.5–5 mm, default 1.5 mm); a
contact with nothing bright nearby stays put. *Snap all* asks first. Each snap is one undo step.

**Re-fit shaft** straightens the electrode, spaces its contacts evenly and relabels them from the tip; the
reported RMS and spacing CV say how straight and even it was.

**Numbering changes only when you ask.** Placing, dragging, snapping and deleting never renumber — a clinical
table's numbering maps to the recording system. Only *Re-fit* and *Renumber tip-first* relabel; new names keep
the file's zero-padding (`LINS01`).

**The tip** is guessed as the end nearer the centre of the volume. That can be wrong (e.g. a shaft entering
near the midline): the tip contact is marked in the list, and `t` flips it. Flips are saved with the scene.

### Saving

**Save** overwrites the table it came from; **Save as…** picks a new file. Either way:

1. the previous table is copied to `<name>.<YYYYMMDD-HHMMSS>.bak`;
2. the table is written with **your original columns in their original order**, plus `electrode`, `contact`
   and `status` if missing (`status` is `kept`, `edited` or `added`; an unmoved row keeps the localiser's
   status, such as `located` or `gapfilled`);
3. `<stem>_editlog.json` is written beside it, listing every contact added, moved, renamed or deleted.

`seegprep` refuses to re-run over a subject with a `*_electrodes_editlog.json` in its `ieeg/` folder unless
you pass `--force`. If you save under a name not ending in `_electrodes`, or outside `ieeg/`, the extension
warns that this guard will not see it.

**Revert to loaded positions** undoes everything in the session; the `.bak` is the on-disk undo. ⌘S saves the
**scene**, not the table; with unsaved contacts the title shows `•` and closing asks first.

### Scenes, and a build without the extension

Contacts are ordinary scene layers, so a scene opens in a build without the extension and still shows every
contact with its name and electrode. Re-opened here, such a scene has lost the link to its table: the
extension says so, and Save becomes Save as….

Every panel action is also a job-file operation; see [Automation]({{ site.baseurl }}/AUTOMATION.html).

## Coordinates

The **coordinate bar** shows the crosshair and lets you type one in (Enter). Spaces: World RAS, per-volume
voxel and tkr-RAS, and — with a SimNIBS `toMNI/` folder beside the subject — MNI152 **affine** and
**nonlinear**, which give different numbers. A surface adds its vertex index; fsaverage vertex read-out needs
a FreeSurfer subjects directory in [Settings]({{ site.baseurl }}/guide/themes-settings.html). An unavailable
space is listed greyed out with the reason. Copy gives the triple in the selected space.

## Themes & settings

`⚙` in the toolbar opens Settings. **System / Light / Dark** applies at once and is remembered; System follows
the operating system. The view panes stay black in every theme, so a scan looks the same in each.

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

Settings belong to the machine, not the scene: the **FreeSurfer subjects directory** (turns on fsaverage
vertex read-out), **reopen last scene on launch**, **show one layer at a time**, and checking for extension
updates on launch.

## Scenes

A **scene** (`something.tetravox.json`) remembers what you were looking at: the open files, every layer's
settings, the crosshair, the layout, each camera, region edits, measurements and the theme. It is a small text
file that points at your data on disk; it does **not** contain the data.

| | |
|---|---|
| **⌘S / Ctrl+S** | Save. A sheet the first time, then the same file with no dialog |
| **⇧⌘S / Ctrl+Shift+S** | Save As… |
| **⌘O**, a drop, **File ▸ Open Recent**, or a double-click in the file manager | Open one |

The first Save offers `<first dataset's folder>/<its name>.tetravox.json`. The title bar shows the scene name
and a `•` for unsaved changes — including a camera you moved and put back.

Opening a scene **replaces** what is on screen. Do not drop a scene and other files together: the scene loads
and the other files land on top of it.

**When the data has moved**, Tetravox looks relative to the scene file (so copying the whole folder works),
then at the original absolute path, then for the file's name beside the scene. If a file is still missing, the
**Locate** dialog lists it with the paths tried; point it at the file (a fingerprint confirms it is the same
file — not a security check) or **Skip** it to open the rest without its layers.

**Reopen last scene on launch** (Settings ▸ Scenes) is off by default, because a scene can reload hundreds of
megabytes. A file named on the command line always wins.

## Screenshots & video

The toolbar's screenshot button saves one pane or the whole grid as a PNG at a size or scale you choose, with
the DPI written into the file. Choose which overlays to include — colour bar, orientation letters, crosshair,
corner info, scale bar, cube — and a background (the scene's, white, black or transparent). The **figure**
presets make a labelled multi-panel export on white, sized in millimetres at a journal's DPI.

For batches of figures or a video, drive the app from a script: it runs without a window and never takes
focus. See [Automation & Python]({{ site.baseurl }}/AUTOMATION.html).

## Keyboard shortcuts

Shortcuts are ignored while a text field has focus. The toolbar's **?** button shows this list in the app,
grouped in tabs.

![The key-map dialog, bindings grouped in tabs](screenshots/2026-08-29/ui/ui-keymap-tabs.png)

**File**: `⌘O` / `Ctrl+O` open, `⌘S` / `Ctrl+S` save the scene, `⇧⌘S` / `Ctrl+Shift+S` save as.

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

Drag the gizmo's ring handles to rotate the plane and its stem to slide it along the normal.
Plane-from-3-points takes the next three clicks in any 2D pane. A camera preset puts the pane back on axial /
coronal / sagittal.

**Extension keys** — `a s d f g n p t z Delete Backspace` — belong to whichever
[extension]({{ site.baseurl }}/guide/extensions.html) is open and do nothing otherwise (plain `Delete` /
`Backspace` still delete a selected mark first). They never override a key above. The [sEEG
contacts]({{ site.baseurl }}/guide/seeg-contacts.html) extension binds:

| Key | Action |
|---|---|
| `a` | Add contacts (place mode) |
| `s` | Snap the selected contact to the metal |
| `⇧S` | Snap the whole electrode |
| `n` / `p` | Next / previous contact |
| `f` | Re-fit the shaft |
| `t` | Flip which end is the tip |
| `g` | Contacts visible through slices |
| `d` | Shaft lines on or off |
| `Delete` / `⌫` | Delete the selected contact |
| `z` / `⇧Z` | Undo / redo |

## Troubleshooting

* **"No WebGL2 context"** — the GPU or its driver was refused. Update your GPU drivers; `chrome://gpu` in any
  Chromium browser says what was blocked.
* **A slow, software renderer** — the status bar names the renderer; `chrome://gpu` says why the GPU was
  refused.
* **"Reduced precision" in the status bar** — your GPU cannot display 16-bit volumes at full precision, so the
  picture is 8-bit. Probed values are unaffected.
* **A black or empty 3D view with a mesh loaded** — check the tissue table for everything switched off.
  (Meshes with no surface of their own, such as SimNIBS `grey_*.msh`, get one extracted automatically.)
* **The window opens black on a light theme** — please report it.
* **A large mesh is slow to load, or the app feels sluggish** — a head mesh can be over 100 MB. Keep *reopen
  last scene on launch* off unless you want it, and open one heavy dataset at a time when memory is tight.
* **macOS: "Tetravox is damaged and can't be opened"** — official releases are signed and open directly; this
  message means an unsigned local build. Clear it once with `xattr -dr com.apple.quarantine
  /Applications/Tetravox.app`.
* **A "Locate" dialog when opening a scene** — some files were not found; see
  [Scenes]({{ site.baseurl }}/guide/scenes.html). Point Locate at each file, or Skip it.
