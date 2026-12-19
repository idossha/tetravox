---
layout: page
title: User Guide
permalink: /USER_GUIDE.html
nav_order: 3
---

# Tetravox — user guide

Tetravox shows MRI and CT scans, label maps and atlases, head meshes, cortical surfaces, tractograms and
simulated stimulation fields together: three slices and a 3D view, all following one crosshair. This guide
is organised by task. To install the app see [Install](https://idossha.github.io/tetravox/install); for a
first walk-through on sample data see [First steps](https://idossha.github.io/tetravox/get-started); to
find which of your own files to open see [Start from what you have](https://idossha.github.io/tetravox/your-data).
Other body regions are covered in [Beyond the brain]({{ site.baseurl }}/guide/beyond-the-brain.html).

![The 2×2 layout: three linked T1 slices and the head's surface in 3D](screenshots/2026-08-29/brain/brain-t1-2x2.png)

## Opening data & formats

This page says how to open files, which formats Tetravox reads, and which files beside them it picks up on
its own.

**To open files**, do any of these:

- drag them onto the window;
- choose **File ▸ Open…** (**⌘O** / **Ctrl+O**);
- name them on the command line: `Tetravox T1.nii.gz ernie.msh`.

Opening data **adds** it to what is on screen, so open the scan first and the rest lands on top of it.
Opening a scene, or a sample, **replaces** what is on screen.

**No data to hand?** **File ▸ Sample Data…** lists public datasets: a SimNIBS head with tissues, pial
surfaces, an EEG net and a TI field, plus scans of other body regions, each with its source and licence. The
first click on **Download & open** downloads one into the app's cache; after that the button reads **Open**.
A sample opens as a ready-made scene; **File ▸ Save Scene As…** keeps your changes to it.

### Formats

| Kind | Formats |
|---|---|
| Volumes | NIfTI-1/2 (`.nii`, `.nii.gz`, including 4D), FreeSurfer `.mgh` / `.mgz`, NRRD (`.nrrd`), MetaImage (`.mha`) |
| Meshes and surfaces | Gmsh `.msh` (v2.2, v4.1), VTK (`.vtk`, `.vtu`, `.vtp`), MEDIT `.mesh`, GIfTI `.gii`, FreeSurfer surfaces (`lh.pial`, `lh.white`, …), STL, PLY, OBJ, OFF |
| Data for an open surface | FreeSurfer `.annot`, `curv`, `sulc`, `thickness`, `area`, `volume`; GIfTI `.func.gii`, `.shape.gii`, `.label.gii` |
| Points | Gmsh parsed views (`.geo` / `.pos`), such as SimNIBS electrode nets |
| Tractograms | `.trx`, `.tck`, `.trk` (also gzipped); MRtrix `.tsf` attaches to an open tractogram. See [Tractograms]({{ site.baseurl }}/guide/tractograms.html) |
| Scenes | `*.tetravox.json`. See [Scenes]({{ site.baseurl }}/guide/scenes.html) |

### Files picked up beside your data

| Beside the file | Gives you |
|---|---|
| `<mesh>.msh.opt` | tissue names (WM, GM, CSF …), their colours, and the field range to open at |
| `<volume>_LUT.txt` (or `<volume>.txt`) | region names and colours for an atlas or a tissue map |

### Good to know

- **Data for a surface needs its surface open first.** A `.annot`, a morph file or a `.func.gii` opened on
  its own is refused with "open the surface it belongs to first". It attaches to the open surface of the same
  hemisphere (`lh.` or `rh.` in the name).
- **FreeSurfer surface files have no extension.** Drag them onto the window, or choose **All files** in the
  Open dialog.
- **A mesh without a `.msh.opt`** lists its tissues as `tag 1`, `tag 2`, … in a fallback palette.
- **NRRD and MetaImage** must carry their data in the same file; a detached `.nhdr` / `.mhd` is reported,
  not read.
- **DICOM is not read.** Convert the series to NIfTI with `dcm2niix` first.
- **A CSV of point positions is not read as points.** Use the Gmsh `.geo` / `.pos` view of the same net.
  Electrode tables (`.tsv`, `.csv`, `.fcsv`) are opened by the [sEEG contacts]({{ site.baseurl }}/guide/seeg-contacts.html)
  extension when it is installed.

## The panes

This page covers moving through your data: the crosshair, the layouts, zoom and pan, and the info panel's
account of what is under the pointer.

![The window: the toolbar above, the layers on the left, the panes in the middle, the info panel on the right and the status bar below](screenshots/2026-08-29/ui/ui-window-areas.png)

**The crosshair is one point in space, and every pane shows it.** Click in any slice and the other slices
re-cut through that point.

### Move around

| In a 2D pane | Does |
|---|---|
| **Left-click** or **drag** | move the crosshair; left-drag never pans |
| **Wheel**, or `PgUp` / `PgDn` | step one slice |
| **Arrow keys** | nudge the crosshair within the slice |
| **⌘/Ctrl + wheel**, a trackpad pinch, or `+` / `-` | zoom about the pointer |
| **Middle-drag**, **Space + drag**, or a two-finger trackpad drag | pan |
| **Right-drag** | contrast of the active layer: sideways for width, up and down for level |
| **Shift + drag** | opacity of the active layer |
| **Alt + double-click** | reset that pane |

| In the 3D pane | Does |
|---|---|
| **Left-drag** | orbit |
| **Right-drag** (or middle-drag) | pan |
| **Wheel** | move closer or further |
| **Click** | put the crosshair on what you clicked: a surface, a volume render, a slice plane or a streamline |

A click in 3D re-cuts every slice through the point, panning a slice if the point is out of its view. A
click on empty space does nothing. The 3D pane draws the crosshair as two amber lines on top, so you can
find it inside a surface.

### Layouts and the toolbar

| Control | Does |
|---|---|
| **2×2**, **1+3**, **3D**, **Compare** | the layouts; `x` cycles 2×2, 1+3 and 3D. See [Compare]({{ site.baseurl }}/guide/compare.html) |
| **Sagittal**, **Coronal**, **Axial** | one slice pane filling the grid |
| **NEU** / **RAD** | neurological or radiological convention; the badge is always shown on each 2D pane |
| **Reset** (or `Home`) | refit every pane and send the crosshair to world (0, 0, 0); layers are untouched |
| **Crosshair** (or `c`) | hide or show the crosshair |
| **Bars** | colour bars on or off |
| **Scale** | a millimetre scale bar in each 2D pane |
| **Cube** | an orientation cube in the 3D pane; click a face for that view |

`r` refits the active pane; `o` switches the 3D pane between perspective and orthographic; keys `1` to `6`
show the head from the front, back, left, right, above and below.

Each 2D pane shows orientation letters on all four edges and a corner block (view, slice index, world RAS).
Zoom is per pane. The background is black in both themes, as on a reading workstation.

### What is under the pointer

![The coordinate bar: the crosshair in World RAS, with its tkr-RAS position for each open volume](screenshots/2026-08-29/features/feat-coordinates.png)

The **info panel** is the column on the right (`⌃]` hides and shows it; with an extension open, the
**Inspect** button in the toolbar brings it back). It starts with the coordinate bar (see
[Coordinates]({{ site.baseurl }}/guide/coordinates.html)). Below that are two blocks: **Cursor** (the last click) and **Mouse** (live). Each names its
layer and gives the voxel index and value, the region name, or the element id, tissue tag and every field
value at that point; a surface adds its vertex. The **Header** block below shows the file header of the
active layer.

### Unlinking a pane

To hold one slice still while you move through the others (the CT slice that shows a contact, say, while
you hunt for it in the MRI):

1. Click the chain-link button in the pane's top-left corner (in Compare, beside the orientation picker), or
   press `k` with the pane active.
2. The button turns amber and reads **Unlinked**. Clicks, the wheel, the arrows and a typed coordinate in
   that pane move only it, and moving the crosshair elsewhere leaves it alone.
3. Click again or press `k` to relink; it snaps back to the shared crosshair. `Shift+K` relinks every pane.

The 3D pane always shows the shared crosshair. The link state is saved with the scene.

## Compare

Compare puts two slice panes side by side, each with its own orientation, layers and look: one slice under
two stimulation montages, a scan beside its segmentation, or the same CT in a brain window and a bone window.

![One slice under two temporal-interference montages, on one colour scale (0.04 to 0.16 V/m, hidden below 0.07). At the crosshair, in the left thalamus, the insula montage gives 0.05 V/m and the thalamus montage 0.13 V/m.](screenshots/2026-08-29/features/feat-compare-montages.png)

### Put a layer in a pane

1. Press **Compare** in the toolbar. A strip above the panes shows a picture of every open layer.
2. Drag a picture onto a pane. That pane now shows that layer **instead of** what it showed.
3. To **add** a layer on top (a field over the T1, say), hold **Shift** while you drop. An added scan gets
   an opacity slider in the pane's header.
4. Pick each pane's orientation in its header.

From the keyboard: focus a picture with Tab and press **1** or **2** (or **Shift+1** / **Shift+2** to add).

### Show a scan in a ready-made look

Hover a scan's picture, or click its **Looks ▾** (Enter), to see its looks:

| Row | Looks |
|---|---|
| **CT windows** | **Brain**, **Soft tissue**, **Bone**, and **Bone MIP**: the bone window with the brightest voxel over 6 mm, so electrode shafts read as lines |
| **Auto windows** | **Contrast** (the upper half of the intensities) and **Hot spots** (the brightest 5% in colour) |

Drag a look onto a pane (or focus it and press **1** / **2**). The scan takes that look **in that pane
only**; the layer itself and the other pane are unchanged. `Esc` closes the looks.

Each pane also has a numbered **Look** menu in its top-right corner. With Compare on, keys `1` to `6` pick
from the active pane's menu, and `0` (or the **×** in the pane header) returns to the scan's own look.
Right-drag in a pane fine-tunes that pane's look only.

### Good to know

- To compare two fields, give both layers the same **Low** and **High**
  ([Fix the contrast]({{ site.baseurl }}/guide/volume-layers.html#fix-the-contrast)). A colour then means the same
  value in both panes.
- Pane **1** is left, **2** right. The active pane has a thicker outline and a filled number, and each
  picture in the strip shows the numbers of the panes that use it.
- A layer you open later stays out of both panes until you put it there.
- Zoom and pan are per pane; the crosshair is shared unless you
  [unlink]({{ site.baseurl }}/guide/panes.html#unlinking-a-pane) a pane.
- A scene saved in Compare reopens in Compare, with each pane's layers and looks.

## Volume layers

This page covers how a scan or a label map looks: contrast and colour, slabs, thresholds, and the surface
and volume render it can add to the 3D pane.

![A left-insula TI field in V/m, shown above 0.065 V/m: over the T1 in the three slices, cut through the hot spot, and on the left cortical surface in 3D, seen from the front left](screenshots/2026-08-29/hero/hero-field-on-mesh.png)

### The layer list

The left panel has one row per layer, bottom to top, each with an eye, an opacity slider, buttons to move
it up or down or close it, and a triangle that opens its editor. Click a row to make that layer **active**:
right-drag, `Shift+drag` and the layer keys act on it.

| Key | Does |
|---|---|
| `[` / `]` | make the previous / next layer active |
| `v` | hide or show the active layer |
| `Ctrl+↑` / `Ctrl+↓` (or `⌘↑` / `⌘↓`) | move the active layer up or down |
| `,` / `.` | step through the frames of the active 4D volume; if the active layer is a 3D scan or drawn as tensors, of the topmost visible 4D volume |

**Settings ▸ Appearance ▸ Show one layer at a time** keeps only one editor open.

A scan's editor has a **2D** part (how it looks in the slice panes) and a **3D** part (what it adds to the
3D pane). Rarely needed settings sit behind each part's **Advanced**.

### Fix the contrast

- **Right-drag** in a slice pane, or
- choose from **Presets…** above the histogram, or
- drag the window handles on the histogram, or type **Low** and **High**.

| Presets | |
|---|---|
| **Percentiles** | **1–99%**, **50–99.9%**, **95–99.9%**, from the volume's own distribution |
| **CT (HU)** | **Brain** (W 80 L 40), **Subdural** (W 200 L 75), **Stroke** (W 40 L 40), **Soft tissue** (W 400 L 40), **Bone** (W 2800 L 600) |

The window reads `W <width> L <level>`. Nothing is applied on its own when a file opens. **Colormap** is
above the histogram.

### Show only part of the range

**Threshold** hides values outside a range. Type **Low** and **High** as values or, with the units menu set
to **Percentiles (%)**, as percentiles: `95` in **Low** keeps the strongest 5% of all voxels.

Percentiles count every voxel of the volume, the empty background included, so on a field that fills only
the brain they sit lower than you might expect. They are exact at 0.1, 1, 2, 5, 50, 95, 98, 99 and 99.9;
any other number is estimated between its two neighbours, so `90` does not keep exactly the top tenth.

A **simulated field** (tES `TI_max`, a tDCS or tACS magnitude, a TMS E-field) is an ordinary volume layer
with a colour bar: threshold it this way and pick an even colormap such as **inferno**.

### Look through a slab

**Thickness** turns the slice into a slab, centred on the slice, in every slice pane:

| | Use it for |
|---|---|
| **Off** | the plain slice |
| **MIP** | the brightest voxel through the slab: vessels, contrast, electrode shafts crossing the plane |
| **MinIP** | the darkest voxel: airways, dark veins |
| **Mean** | the average: quieter noise |

Set the thickness in millimetres, from one voxel up to the maximum the field shows. The info panel still
reads the single voxel under the crosshair and notes that a slab is on.

### 2D Advanced

- **Clear background** hides every voxel at or below a value, so the padding around a scan drops away. It
  is on by default when a volume has a padded background; raise it to hide low noise too.
- **Sampling** is **Smooth** or **Voxels** (hard edges).

A label volume gets **Labels** (**Fill**, **Outline** or **Both**) and an outline width instead of a window;
see [Atlases & regions]({{ site.baseurl }}/guide/atlases-regions.html). A 4D volume gets a frame stepper.

### Add a surface or a volume render in 3D

The **3D** part has three switches, each with its settings underneath while it is on.

**Slice planes** shows the three slice planes through the crosshair in the 3D pane.

**Surface** builds a solid surface at one **Level** of the scan, with its own **Colour** and **Opacity**:

- It starts at the outer boundary: skin against air on a head MRI or CT.
- Move **Level** for another boundary: on a CT, bone from about 300 HU, metal from about 2000 HU.
- A label volume gives one surface per visible region, in its own colour.
- Click the surface to bring the slices there.

**Volume render** draws the scan itself in the 3D pane, with its own window, so the slices can stay on a
brain window while the 3D pane shows the skull.

| Setting | Does |
|---|---|
| **Mode** | **MIP** shows the brightest voxel along each line of sight (vessels, bone, contrast, metal). **Translucent** builds the volume up like fog |
| **Look** | **Bone (CT)**, **Skin (CT)**, **Metal (CT)** or **Auto**; **Slice window** colours it through the slices' window |
| **Density** | Translucent only: how opaque one millimetre of the densest material is |

The exact **Range** and **Ramp** are under **Advanced**. **Click the render to move the crosshair there**:
in MIP to the brightest point, in Translucent to where it turns solid.

![A head CT rendered Translucent in the Bone look](screenshots/2026-08-29/features/feat-volume-render-ct.png)

### Isosurfaces

![Fifteen deep regions of the atlas, each its own surface in its atlas colour, inside a faint cortex](screenshots/2026-08-29/features/feat-labels-iso-deep.png)

To get a surface from a scan, use the **Surface** switch above: it is the volume's isosurface. A label volume
gives one surface per visible region in its own colour, so solo a region in the region panel to get just
that structure.

A scene or a script can also carry a separate **isosurface layer** (of a volume, or of a scalar field on a
mesh, where the surface is exact rather than resampled). Its editor has **Source**, the **Iso level** slider
ranged to that source's data, **Colour** and opacity, smooth or flat **Shading**, and whether back faces are
drawn. The app has no button to create one; it arrives with the scene that holds it.

### Diffusion tensors

1. Open the T1 and the tensor NIfTI (six components, such as SimNIBS `DTI_coregT1_tensor.nii.gz` or FSL
   `dtifit --save_tensor`).
2. In the tensor layer's editor choose **Display ▸ Tensor · FSL / SimNIBS**. MRtrix3 `dwi2tensor` files use
   **Tensor · MRtrix**, and NIfTI symmetric-matrix files **Tensor · NIfTI symmetric matrix**.

Ellipsoids appear on the slices, coloured by principal direction: red left/right, green anterior/posterior,
blue superior/inferior. Zoom in to see their shapes; lengths show relative eigenvalues, not absolute
diffusivity.

| Control | Does |
|---|---|
| **Spacing** | sample every 1, 2, 4 or 8 voxels; raise it if the grid is too large to draw |
| **Min FA** | hide less-anisotropic tensors (isotropic ones are grey; invalid ones are hidden) |
| **Axes** | the frame the producer stored components in: FSL (chosen with FSL data), voxel axes or world RAS (chosen with MRtrix3 data) |
| **Show tensor slices in 3D** | the same glyph slices in the 3D pane |

**Display ▸ Scalar frames** goes back to the individual components. Tensor settings are saved with the scene.

### Good to know

- A surface level too detailed to draw is built coarser, and a line under the controls says
  **Simplified 2×** (or 3×, …). If it cannot be built at all, **Use suggested level** goes back to the
  boundary.
- A MIP render hides the scan's own surface; **Show both** switches the render to Translucent so the surface
  shows inside it.
- Label volumes have no volume render.
- A sheared voxel-axis tensor affine needs resampling first.
- For a surface of a field on a mesh, use the mesh's [Isolation]({{ site.baseurl }}/guide/meshes.html) with a
  field range.

## Atlases & regions

This page shows how to put an atlas or a tissue map over a scan, find a structure in it and show only the
regions you want.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-t1-thalamus.png" alt="Left and right thalamus soloed from the atlas: filled on the T1 slices, and as surfaces inside a faint cortex in 3D" loading="lazy">
    <figcaption>Left and right thalamus soloed, in the slices and in 3D</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/ui/ui-region-panel.png" alt="The region panel listing atlas regions" loading="lazy">
    <figcaption>The region panel</figcaption>
  </figure>
</div>

### Find a region

1. Open the scan, then the label volume (FreeSurfer's `aseg`, a SimNIBS `labeling.nii.gz`, any atlas). It
   opens on top, coloured by region; names and colours come from a `<volume>_LUT.txt` beside it.
2. Open the label layer's editor. Its **region panel** lists every labelled region with an eye, a colour
   swatch, the name, the id and a voxel count.
3. Type part of a name or an id in **Search name or id…**.
4. **Alt-click** a row to solo it: every other region is hidden.
5. **Double-click** a row: the crosshair moves to the region's centre. In version 0.9.1 and earlier this
   jump lands in the wrong place; click the region in a slice instead.

| In the region panel | Does |
|---|---|
| Click / ⇧- or ⌘-click | select and emphasise one / several |
| **Alt-click** | solo: hide every other region |
| Double-click | move the crosshair to the region's centroid |
| **Show all** / **Hide all** / **Invert** | at the top of the panel |
| Click a labelled voxel or tissue in a pane | selects its row |

Under **Labels** in the 2D part, choose **Fill**, **Outline** or **Both**; outlines let the scan show
through. To see regions as solid shapes in 3D, turn on the label volume's **Surface**
([Volume layers]({{ site.baseurl }}/guide/volume-layers.html#add-a-surface-or-a-volume-render-in-3d)).

The same panel lists a mesh's tissues and a surface's annotation regions; see
[Meshes]({{ site.baseurl }}/guide/meshes.html) and
[Surfaces & annotations]({{ site.baseurl }}/guide/surfaces-annotations.html).

### Names without a lookup table

A file with no lookup table but FreeSurfer's numbering (an `aseg` or `aparc+aseg`) gets FreeSurfer's names and
colours, and the panel says *Names: FreeSurfer, assumed from label ids*. This happens only when the ids look
like FreeSurfer's (left/right pairs, not simply 1 to N), so a tissue map or a mask keeps its numbers.
**Use numbers** turns it off for this scene; **Load names…** takes your own table, which always wins.

### Good to know

- Colours you change and regions you hide are saved with the scene. A **↺** on a row whose colour you
  changed restores the file's colour.

## Meshes

This page covers head meshes and other finite-element meshes: showing tissues, colouring by a simulated
field, thresholding it, cutting the mesh open and drawing field arrows.

![The head mesh cut by each slice plane, every tissue filled and outlined, and the head cut open in 3D in the same tissue colours](screenshots/2026-08-29/brain/brain-tissues-2x2.png)

### Show and hide tissues

Open the mesh (a SimNIBS `m2m_<id>/<id>.msh`, say) over its T1. In 3D you see the outermost tissue; in the
slices, the filled cross-section of every tissue with its boundary drawn, sweeping with the slice.

The mesh editor's region panel lists the tissues. Each row has an eye, a colour, a chip that decides whether
that tissue takes the field's colours or keeps its own, the name, separate **Vol** and **Surf** switches
(the tissue's volume elements and its surface), a count and an opacity slider. Opacity is per tissue, so
an outer surface can be made translucent without washing out what it covers.

![The head mesh in 3D with a translucent scalp over the skull](screenshots/2026-08-29/brain/brain-mesh-skull-3d.png)

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/features/feat-mesh-translucent.png" alt="Scalp and skull translucent over the brain" loading="lazy">
    <figcaption>Scalp and skull translucent over the brain</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/features/feat-mesh-per-tissue-paint.png" alt="The brain cut 20 mm left of the midline: grey matter coloured by |E|, white matter and brain stem in their tissue colours" loading="lazy">
    <figcaption>Grey matter coloured by |E|, white matter and brain stem in their tissue colours</figcaption>
  </figure>
</div>

### Colour by a field and threshold it

A simulation mesh (`TI_max`, a tDCS `E` magnitude, a TMS E-field) colours the surface by its field at once,
with a colour bar.

1. In the mesh editor, **Colour by** offers **Tissue**, **Field**, **Solid color**, and **label** once an
   annotation is attached. Choose **Field**.
2. A mesh with several fields (a SimNIBS `_scalar.msh` carries `E` and `magnE`; a TI-Toolbox
   `<montage>_TI.msh` has just `TI_max`) shows one button per field (a dropdown past six); `,` / `.`
   step through them. Pick the **Component** of a vector field.
3. Set **Colormap** to an even map such as **inferno**.
4. Tick **Threshold**, set the units to **Percentiles (%)** and type `95` in **Low**: in the 3D pane only
   the elements with the strongest 5% of the values stay. Which percentiles are exact is explained in
   [Volume layers]({{ site.baseurl }}/guide/volume-layers.html#show-only-part-of-the-range).

The threshold hides elements in the 3D pane only. The cross-section in the slice panes keeps the whole
field, so you can still read every value there. To hide the weak part in the slices too, open the field as a
volume over the T1 and threshold that layer as well: SimNIBS writes one into `subject_volumes/` with
`map_to_vol`, and TI-Toolbox into `niftis/`.

On a grey-matter mesh a threshold leaves separate fragments floating in 3D; to see the strongest part on a
smooth cortex, open the field's central-surface mesh (SimNIBS `*_central.msh`) and threshold that.

Each field keeps its own colormap, range and threshold.

![TI_max in V/m, hidden below 0.065 V/m (its 90th percentile): as a volume over the T1 in the slices, and on the smooth cortical surface in 3D](screenshots/2026-08-29/brain/brain-mesh-ti-max-2x2.png)

In the slice panes a tet mesh shows its cross-section filled by the field, with tissues outlined. The
**2D cross-section** section sets **Fill**, **Outline**, the outline width and its colour. Surface meshes
appear as outlines only; see [Surfaces & annotations]({{ site.baseurl }}/guide/surfaces-annotations.html).

![|E| of a forehead tDCS montage in V/m, hidden below 0.073 V/m (its 90th percentile): as a volume over the T1 in the slices, and on the grey-matter mesh in 3D](screenshots/2026-08-29/brain/brain-mesh-tdcs-magne-2x2.png)

### Cut it open

**Clip planes (n/6)** holds up to six planes.

1. Press **+ plane**: a plane through the crosshair, facing up.
2. Choose its direction with **axi**, **cor** or **sag**, or set **Normal** yourself; slide it with
   **Offset**.
3. **Follow ▸ cursor** keeps the plane through the crosshair as it moves; **to cursor** moves it there once.

Cut faces are capped solid, not hollow; turn on **Edges ▸ Show mesh edges** to see the elements on the cut,
as in the picture. Each plane has its own on/off switch.

![A head mesh cut open at a sagittal plane, seen from the front left: the cut faces are filled by tissue, with every element edge drawn](screenshots/2026-08-29/home/story-3-mesh.png)

### Keep only part of the mesh

**Isolation** keeps only the elements that match: **Tags**, a **Field range**, a **Sphere** or a **Box**
(each can be centred **Around cursor**), or the regions of a **Label volume**. With several criteria,
**Combine** takes **all (∩)** or **any (∪)**.

### Vector fields

A mesh field with three components (a SimNIBS `E` field, per node or element) can be drawn as arrows, called
**glyphs**. Scalar fields are not offered.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-mesh-e-glyphs-2x2.png" alt="The E-field of a forehead tDCS montage as arrows in slices through the left frontal lobe and on the cortex in 3D, coloured by |E| in V/m, with log-scaled length" loading="lazy">
    <figcaption>The E-field of a forehead tDCS montage as arrows, coloured by |E| in V/m, with log-scaled length; none below 0.035 V/m</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-mesh-e-glyphs-3d.png" alt="The same arrows on the cortex seen from the front, running from the left forehead electrode to the right one" loading="lazy">
    <figcaption>The same field from the front, running from the left electrode to the right one (blue)</figcaption>
  </figure>
</div>

| Control | Does |
|---|---|
| **Origins** | **surface** (one per surface triangle) or **volume** (one per tetrahedron) |
| **Shape** | arrow or line |
| **Stride** | every Nth element, or a maximum count |
| **Scale** | length by `fixed`, `linear`, `sqrt` or `log10` of the magnitude, normalised to p99, the maximum, a value, or per unit, with a **Length** in mm |
| **Colour** | by magnitude, or solid |
| **Restrict to cut plane** | only the arrows on a clip plane |
| **Slices** | draw the arrows in the 2D panes too |

The line under the colour bar states the scaling in words.

### Good to know

- **Edges ▸ Show mesh edges** draws element boundaries, on the surface and on cut faces, with its own width
  and colour.
- A `.msh` carries no units, so the colour bar shows units only when the app that wrote the file supplied
  them.
- **More options ▸ Attach data…** adds a field from another file to an open mesh.
- A mesh with no surface of its own, such as SimNIBS `grey_*.msh`, gets one extracted automatically.
- Mesh tags are not always 1 to 10: SimNIBS simulation meshes add electrode and gel tags in the 101, 501,
  1101 and 2101 ranges.

## Diffusion MRI

This page follows diffusion data from the raw series to tensors and streamlines: what to open at each step,
which option matches the tool that made the file, what Tetravox does when a file cannot be read, and how its
reading was checked against FSL and MRtrix3.

### Open a diffusion series

Open the 4D NIfTI as it came from `dcm2niix` or a pipeline (`*_dwi.nii.gz`). It opens on its first volume,
which is normally a b = 0 image; `,` and `.` step through the others, and the frame stepper in its editor
shows which one is on screen. Tetravox does not read the `.bval` / `.bvec` beside it, so the stepper counts
volumes, not b-values: the `.bval` file says which volume is which.

- **The window stays put when you step**, so volumes compare: a b = 1000 image is darker than the b = 0 image
  before it, as it should be. The histogram always shows the volume on screen, and **Presets ▸ 1–99%** fits the
  window to it.
- **A skull-stripped series** (zeros outside the brain) opens with **Clear background** on, so the brain
  sits on the pane background instead of a black box.
- **Integer series** (`int16`, `uint16`) open as scans, not as label maps, even when they hold few distinct
  values.
- **A series over 2 GiB once decompressed** (a high-resolution multi-shell run, or a float64 file from a Python
  pipeline) opens too, up to 16 GiB: Tetravox keeps the file in memory and reads one volume at a time, so each
  step to a new volume takes a moment. Tensor ellipsoids are not drawn from a tensor file that large.

### Derived maps: FA, MD, the principal direction

| File | Opens as |
|---|---|
| FA, MD, AD, RD (`dtifit` `_FA`, `_MD`; `tensor2metric -fa`, `-adc`) | a scan; FA is 0 to 1 |
| FSL `dtifit` `_V1`, MRtrix `tensor2metric -vector` | a 3-frame volume. It does not open as an RGB direction map; use it as a vector for [sampling along streamlines]({{ site.baseurl }}/guide/tractograms.html#sample-a-scan-or-a-field-along-the-streamlines) |
| a tensor: FSL `dtifit --save_tensor`, MRtrix `dwi2tensor`, SimNIBS `DTI_coregT1_tensor` | a 6-frame volume; draw it as ellipsoids (below) |
| MRtrix FODs (`dwi2fod`) | a many-frame scan of spherical-harmonic coefficients; FOD glyphs are not drawn |

### Tensors from FSL, MRtrix3 or SimNIBS

Open the tensor file over the scan it was fitted on and choose its producer under **Display** in its editor;
[Diffusion tensors]({{ site.baseurl }}/guide/volume-layers.html#diffusion-tensors) describes the glyphs and
their controls.

| Made by | **Display** | **Axes** |
|---|---|---|
| FSL `dtifit --save_tensor`, SimNIBS `DTI_coregT1_tensor.nii.gz` | **Tensor · FSL / SimNIBS** | **FSL** |
| MRtrix3 `dwi2tensor` | **Tensor · MRtrix** | **World** (chosen with it) |
| a NIfTI symmetric-matrix file (`intent` SYMMATRIX) | **Tensor · NIfTI symmetric matrix** | as its producer says |

A wrong order is visible: tensors read in the wrong component order are not positive definite, so they are
hidden, and Tetravox says so in a message that names the order each tool writes. The wrong **Axes** is subtler — glyphs still draw, tilted by tens of degrees
in an oblique slice (see the table at the end of this page) — so set it from the table, not by eye.

### Streamlines

Tracking is done by MRtrix3 (`tckgen`), DSI Studio, DIPY or TRX tools; Tetravox opens the result. See
[Tractograms]({{ site.baseurl }}/guide/tractograms.html).

### When a file will not open

Tetravox refuses a file it cannot place or read correctly, and the message says what to run. It never draws
one at a guess.

| Message starts with | Why | What to do |
|---|---|---|
| "… needs 16.35 GiB once decompressed … 587 of its 600 volumes would fit" | a series over 2 GiB opens one volume at a time, up to 16 GiB; one volume, or a `.mgz`, can be at most 2 GiB | extract fewer volumes: the message gives the `fslroi` and `mrconvert` commands; for diffusion, the b = 0 volumes and one shell (`dwiextract -shells`) |
| "tensor glyphs need all six components at once …" | a tensor file over 2 GiB is read one volume at a time | show it as Scalar, or crop it (`mrgrid … crop`) below 2 GiB |
| "two-file NIfTI (.hdr/.img)" or "ANALYZE 7.5" | the pair format is not read | `fslchfiletype NIFTI_GZ x.hdr` or `mrconvert x.hdr x.nii.gz` |
| "… is incomplete: its gzip data ends early" or "truncated: the header describes …" | the file was cut short | download or copy it again |
| "NIfTI datatype complex64" / "int64" | complex or 64-bit integer voxels | `fslcomplex -realabs` / `fslmaths in out -odt float` (or `mrcalc -abs`, `mrconvert -datatype float32`) |
| "no usable voxel-to-world transform" | neither matrix in the header can place a voxel, and the voxel sizes are zero | repair the header (`fslorient`, or `mrtransform` with a known transform) |
| "dim[1] is 0" | the header describes no voxels | the file is damaged; export it again |

A `.nii.gz` made of several gzip members (`cat a.gz b.gz`, `bgzip`) opens as one file.

### Checked against FSL and MRtrix3

Tetravox was checked on 26 diffusion files from 21 OpenNeuro datasets: Siemens, GE, Philips and Bruker
scanners from 3 T to 9.4 T; adults, a child, a tumour patient, spinal cord, macaque, rat and mouse; LAS,
RAS and oblique storage; `int16`, `uint16`, `int32`, `float32` and `float64`, scaled and unscaled. Every
file drew where nibabel places it: the marker voxel was within 0.1 mm of nibabel's position, the grey level
within 0.63 of 255 of nibabel's values, and the default window at nibabel's 2nd and 98th percentiles.

**Orientation of damaged or unusual headers**, against nibabel, FSLeyes's reader (fslpy) and MRtrix3:

| Header | nibabel | FSLeyes | MRtrix3 | Tetravox |
|---|---|---|---|---|
| sform and qform disagree; sform code 2, qform code 1; sform only | sform | sform | sform | sform |
| qform only, with `qfac` −1, 0 or 3 | qform | qform | qform | qform |
| both codes 0 | voxel sizes, x flipped, centred | voxel sizes, from voxel 0 | voxel sizes, centred | voxel sizes, from voxel 0 |
| sform all zeros (code 1) | the singular sform | refused | the singular sform | qform |
| a NaN in the sform | not finite | not finite | qform | qform |
| `vox_offset` 0 in a `.nii` | the header as voxels | the header as voxels | the header as voxels | data from byte 352, as FSL's command-line tools read it |

**Tensor directions.** On nine files from seven datasets each series was fitted with FSL `dtifit` and with
MRtrix3 `dwi2tensor` (b = 0 plus the shell nearest 1000). Two series were also stored the other way round
(RAS), which flips the sign that FSL's convention depends on. The principal directions of the two tools
agree to a median of 1.0–2.5°, and their FA to a median of 0.008–0.018. Tetravox then drew the `dtifit`
tensors, and the angle of each glyph in the axial slice was measured against MRtrix3's direction in that
voxel:

| Dataset | Scanner, species | Storage | dtifit vs MRtrix3 | Tetravox, **Axes ▸ FSL** | Tetravox, wrong **Axes** (voxel) |
|---|---|---|---|---|---|
| ds000206 | Siemens Trio, human | LAS | 1.6° | 1.4° (99.6 % within 15°) | |
| ds000206, flipped | | RAS | 1.6° | 1.5° | 39.6° |
| ds001226 | Siemens Trio, human | LAS | 2.2° | 3.1° (90.6 %) | |
| ds001226, flipped | | RAS | 2.2° | 3.1° | 43.1° |
| ds003989 | Philips, macaque | LSP | 1.1° | 1.0° (100 %) | |
| ds004305 | Bruker 9.4 T, rat | LSA (det > 0) | 1.1° | 1.5° (100 %) | 33.0° |
| ds004910 | Philips Ingenia, human | LAS | 2.5° | 2.4° (96.5 %) | |
| ds005664 | GE MR750, human | LAS | 1.6° | 1.8° (97.9 %) | |
| ds006445 | Siemens Prisma, human, 6 directions | LAS | 0.0° | 1.3° (96.8 %) | |

Medians, in degrees. With MRtrix3's own `dwi2tensor` files and **Tensor · MRtrix** the medians are 0.8–1.5°;
read as **Tensor · FSL / SimNIBS** instead, those files draw almost no glyphs (0.0 % of them on all nine). A
six-direction series is fitted exactly by both tools, which is why they agree to 0.0° there.

**Beside FSLeyes.** The same tensor file was opened in Tetravox and in FSLeyes 1.20.2 (FSL's viewer), over
the same background image, at the same crosshair, field of view and orientation, and every tensor drawn (no FA
cutoff). The crosshair sits on the corpus callosum in the axial slice, the brainstem in the coronal and the left
cingulum in the sagittal. FSLeyes draws tensors in 2D views only, and sizes each ellipsoid against the
largest tensor in the image, so CSF draws large there; Tetravox fits each ellipsoid to its voxel.

![Tetravox (left) and FSLeyes (right) showing the same FSL dtifit tensor of OpenNeuro ds000206 over its b = 0 volume, in axial, coronal and sagittal slices: the same ellipsoids in the same colours, the corpus callosum red, the corticospinal tract blue and the cingulum green](screenshots/2026-08-29/features/feat-dti-vs-fsleyes-ds000206.jpg)

The two disagree on colour only where they mean different things by it. Tetravox colours by direction in the
world (red left–right, green front–back, blue up–down); FSLeyes colours by the file's voxel axes. In a file
stored close to RAS or LAS, as most scanner output is, the two are the same. The SimNIBS ernie tensor is stored
P–S–R (its voxel axes run posterior, superior and right), so in FSLeyes the brainstem is green and the corpus
callosum blue, though every ellipsoid has the same shape and direction as in Tetravox:

![Tetravox (left) and FSLeyes (right) showing the SimNIBS ernie tensor over its T1, to which it was registered: the same ellipsoids, but FSLeyes colours the brainstem green and Tetravox blue, because the file's voxel axes run posterior, superior and right](screenshots/2026-08-29/features/feat-dti-vs-fsleyes-ernie.jpg)

Measured on every voxel with FA > 0.4 in the axial slice: the colour each viewer drew at the voxel's centre
against the direction NumPy computes from the same file.

| Scan | Storage | Voxels | Tetravox = world direction | FSLeyes = voxel direction | Same colour in both | After mapping FSLeyes's axes to the world |
|---|---|---|---|---|---|---|
| ds000206, Siemens Trio | LAS | 834 | 99.5 % | 97.0 % | 96.5 % | 96.5 % |
| ds005664, GE MR750 | LAS | 2,869 | 98.5 % | 98.5 % | 97.5 % | 97.5 % |
| SimNIBS ernie | P–S–R | 2,133 | 99.0 % | 98.5 % | 0.4 % | 97.7 % |

Sampled three voxels off target (ds000206 and ernie), the match to the computed direction falls to 55–72 %, so the figures measure
the voxel itself. `scripts/refvalues/dwi_fsleyes_compare.py` regenerates them.

Not yet compared: DIPY's tensor files.

## Tractograms

This page covers streamlines from MRtrix, TrackVis or TRX files: colouring, filtering by length or bundle,
and sampling a scan or a field along them.

![A whole-brain tractogram of 200,000 streamlines coloured by direction (red left-right, green front-back, blue up-down), seen from the front left, with the streamlines near each slice drawn over FA](screenshots/2026-08-29/hero/hero-tracts.png)

### Open and look

Open a **TRX**, **MRtrix TCK** or **TrackVis TRK** file over the scan it was tracked on. Streamlines are drawn
in world millimetres, so they overlay any open volume or mesh, coloured by direction (red left-right, green
front-back, blue up-down).

**Open the copy that was saved in the scan's space.** Some pipelines track in an aligned (ACPC) or diffusion space
and write one copy there and one moved onto the T1. The file does not say which space it is in, so Tetravox
cannot warn you: if the streamlines sit tilted or shifted against the white matter, open the other copy, or move them
with MRtrix3's `tcktransform`.

**Large files** open as a uniform subset, labelled for example "displaying 48,300 of 200,000 streamlines";
the same scene reopens to the same subset. **Load full** reads up to 25 million points, whatever
the graphics memory; a larger file stays a subset.

### Colour, filter and group

| Control | Does |
|---|---|
| **Colour** | **direction** (the default), **end to end** (a whole streamline by its overall direction), **solid**, a **per vertex** or **per streamline** field, or a **group**. A field threshold hides parts of streamlines |
| **Filter streamlines** | hide whole streamlines by a per-streamline field, including `length_mm` |
| **Groups** | from a TRX's `groups/`, or any whole-number per-streamline field (a bundle id); each has a show box and *only* |
| **Width px** | line width; 1 px is by far the fastest |
| **2D slab mm** | how far from a slice a streamline still draws |

![Only streamlines of 140 mm and over, coloured by length](screenshots/2026-08-29/brain/brain-tracts-2x2.png)

### Bring in MRtrix data

- Open a `.tsf` with **File ▸ Open**: it attaches to the open tractogram.
- **Attach file…** reads a `.txt` or `.csv`, such as `tcksift2` weights or `tck2connectome -out_assignments`.

Values line up even when only a subset is shown; a file from a different tractogram is refused.

### Sample a scan or a field along the streamlines

**Sample onto tracts** makes a per-vertex field from anything open: a volume (nearest voxel for a label
volume), a 3-frame volume as a vector, or a tet mesh's element or node field.

For a vector choose magnitude, `v·t`, `|v·t|` or `|v×t|` (`t` is the streamline direction). For the `t`
choices, **Stored in** must say how the vectors were saved: *world* for MRtrix `tensor2metric`, *FSL* for
`dtifit`'s `V1` (wrong numbers under *world*), or *voxel axes*. Points outside the source draw grey and are
left out of statistics; the panel says how many. A saved scene re-samples on open.

### Good to know

- Click a streamline in 3D, or put the crosshair on one in any pane, to read its index in the file, the
  nearest vertex, every per-vertex and per-streamline value, and its groups.
- A TRK without a usable `vox_to_ras` is refused, because its points have no known position.
- Tracking, editing streamlines and computing connectomes are not part of Tetravox. Choosing streamlines
  between atlas regions and browsing a connectome are in the
  [Tract tools](https://idossha.github.io/tetravox/extensions/tract-tools) extension (**File ▸ Extensions…**).

## Surfaces & annotations

This page covers cortical and other surfaces (GIfTI, FreeSurfer, STL/PLY/OBJ, OFF, `.vtp`), and the
annotations, curvature and overlays you put on them.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-t1-pial-left.png" alt="The left pial surface in gold, as an outline on each slice and shaded in 3D" loading="lazy">
    <figcaption>The left pial surface, as an outline on each slice and in 3D</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-t1-cortex-both.png" alt="Both hemispheres' central surfaces, left in gold and right in blue, in the slices and in 3D" loading="lazy">
    <figcaption>Both central (mid-cortex) surfaces, left gold and right blue</figcaption>
  </figure>
</div>

### Open a surface

Open it over the scan. In each slice the surface's intersection is drawn as a coloured outline that sweeps
with the slice; click an outline to select that surface. In 3D it is shaded.

### Colour it

1. Open the annotation or overlay for the same hemisphere: a FreeSurfer `.annot`, `curv`, `sulc`,
   `thickness`, or a `.func.gii` / `.shape.gii` / `.label.gii`. It attaches to the open surface. The
   editor's **Attach file…** does the same.
2. In the surface's editor, set **Colour ▸ Source** to **annotation** or **overlay** (or **solid colour**).
3. For an annotation, **Draw** chooses **fill**, **outline** or **both**. Its regions appear in the
   [region panel]({{ site.baseurl }}/guide/atlases-regions.html), where you can solo them.

For an overlay, choose its **Colormap** and **Range**.

### Good to know

- A surface layer also has [clip planes]({{ site.baseurl }}/guide/meshes.html#cut-it-open), triangle
  edges, flat shading and a back-faces switch (forced on for a surface with open edges).
- An attachment must match the surface: `lh` and `rh` share a vertex count, so the hemisphere is checked by
  the file name, and a mismatch is refused.
- A FreeSurfer surface file leaves out the scan's offset, so it can sit away from the scan. Convert it
  once with `mris_convert --to-scanner surf/lh.pial lh.pial.gii` and open the `.gii`: it worked when the
  outline follows the edge of the cortex in every slice.
- To colour a surface by a simulated field, open the field's surface mesh (SimNIBS `*_central.msh`); see
  [Meshes]({{ site.baseurl }}/guide/meshes.html).

## Points & electrodes

This page covers electrodes and other labelled 3D points: an EEG net on the scalp, ROI centres, or contacts
owned by an extension.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/features/feat-points-eeg-3d.png" alt="The 10-20 electrode positions with their names on the scalp of the head mesh, seen from above with the nose at the bottom" loading="lazy">
    <figcaption>The 10-20 positions, named, on the scalp</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/brain/brain-t1-eeg.png" alt="A 185-channel HydroCel net: electrodes on the slices they touch, and the whole net on the scalp in 3D" loading="lazy">
    <figcaption>A 185-channel HydroCel net, in the slices and on the scalp</figcaption>
  </figure>
</div>

### Show an EEG net

Open the net as a Gmsh view (`.geo` or `.pos`, such as SimNIBS's `m2m_<id>/eeg_positions/*.geo`) over the
T1. Each electrode appears as a labelled point, on the slices it crosses and over the head in 3D. A net whose
points have names opens with the shape **EEG electrode**.

In the points editor:

| Control | Does |
|---|---|
| **Shape** | a row of three pictures; click one, or use the arrow keys. The name of the chosen one is beside **Shape** |
| **Size px** | for a **Dot** layer only (sEEG contacts): how big the dot is on screen |
| **Radius mm** | the size of every point; for a dot, how far from a slice it still shows on it |
| **Colour by** | one **solid** colour, or by **value** when the points have values |
| **Label size** | appears when the points have labels |
| **Search points** | a list of every point, with a button that moves the crosshair to it, and a per-point colour and radius |

### Pick a shape

| Shape | Looks like | Size out of the box |
|---|---|---|
| **Ball** | a ball | 4 mm |
| **Disc** | a thin coin lying on the surface | 5 mm |
| **EEG electrode** | a cap electrode: a dark foot, a cap in the point's colour, and a ring on top | 5 mm: 1 cm across and 6 mm tall |

Two more shapes are not in the row but still draw when a scene or a job names them
([Automation]({{ site.baseurl }}/AUTOMATION.html)): **Dot**, a flat dot that stays 4 px on screen at any zoom, which the
sEEG contacts use, and **Stimulation electrode**, a 12.6 mm dark housing ring around a back in the point's
colour, 6.3 mm out of the box.

**EEG electrode** and **Stimulation electrode** stand on the skin in 3D: each sits upright on the outer
surface of the head mesh, foot on the skin, even when the file puts it a few millimetres above or below.
**Disc** lies on whichever surface is nearest, so it can mark a point on the cortex too. All three look up to
10 mm away, and they need a head mesh, such as `m2m_<id>/<id>.msh`, to be open; it may be hidden. With several
heads open, a net stays on the one it was made for. An electrode more than 10 mm under the skin stands on the
nearest tissue there. Without a mesh, or for a point farther than that from every surface, the shape stays
where the file put it and faces away from the middle of the net. In the slices **Ball** and **Dot** draw as
circles and the other three as their own cut: a slice through an EEG electrode shows its dark foot on the skin
and its cap on top, where the 3D view stands it.

Switching shape changes the size to the new shape's own, unless you set the radius yourself; then it stays.
A scene remembers its shape.

### Good to know

- A CSV of positions is not read as points; use the `.geo` view of the same net.
- A points layer owned by an [extension]({{ site.baseurl }}/guide/extensions.html), such as
  [sEEG contacts]({{ site.baseurl }}/guide/seeg-contacts.html), shows a read-only summary; edit it in the
  extension's panel. Visibility, opacity and stacking order stay on the row.

## Measurements & annotations

This page covers measuring distances and angles, and marking a picture with arrows, labels, freehand
strokes and outlined areas.

![The callosal angle measured on the coronal slice and the width of the brain on the axial one, both listed on the right](screenshots/2026-08-29/features/feat-measure.png)

### Measure a distance or an angle

1. Press `m`, or choose **Annotate ▾ ▸ Distance / angle**. The button fills and names the tool.
2. Click a point. In 2D it lands on that plane; in 3D, on the surface you clicked.
3. Click a second point: the **distance** in mm.
4. Click a third: it becomes an **angle** about the second point.

A fourth click starts a new one; `Esc` drops a half-placed one. Lengths are world millimetres, the same at
any zoom.

### Mark the picture

| Tool | Key | What you do |
|---|---|---|
| **Arrow + label** | `w` | drag from tail to head in a slice pane, then type the label; Enter keeps it, `Esc` drops it |
| **Pen** | `b` | drag to draw freehand in a slice pane |
| **Lasso** | `l` | drag a closed outline in a slice pane; it shows the enclosed area in mm² |

A mark shows on the slice it was drawn on, always in the 3D pane, and in screenshots.

![The motor hand area: named by an arrow on the left, beside a pen line along the central sulcus, and outlined by a lasso on the right with its area](screenshots/2026-08-29/features/feat-annotations.png)

### Manage marks and measurements

The info panel lists measurements (each with a button that moves the crosshair to it, and a delete
button) and marks (select and delete).

| Key | Does |
|---|---|
| `e` | drawing on or off, with the last tool used |
| `h` (or **Annotate ▸ Hide all**) | hide every mark and measurement, in panes and screenshots, without deleting |
| `Delete` / `Backspace` | remove the selected mark (with no tool on, click it in a pane or its row in the info panel) |
| `Shift+Delete` / `Shift+Backspace` | remove the newest mark, selected or not |
| **Annotate ▸ Clear all…** | remove everything, after asking |

Marks, measurements and whether they are hidden are saved with the scene.

## Beyond the brain

Nothing in Tetravox is specific to the head. CT and MRI of the chest, abdomen, spine and pelvis open the same
way, and their segmentations behave like any label volume: outlines or fill in the slices, one surface per
label in 3D.

To try it:

1. Choose **File ▸ Sample Data…** and open one of the body samples: abdominal CT and MRI with organ labels,
   a contrast chest CT, or a chest CT with every vertebra labelled.
2. Pick the **Soft tissue** or **Bone** preset in the CT's **Presets…**.
3. Turn on the label volume's **Surface** for one surface per organ or vertebra in 3D
   ([Volume layers]({{ site.baseurl }}/guide/volume-layers.html#add-a-surface-or-a-volume-render-in-3d)).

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

Extensions add a whole workflow to Tetravox, such as editing sEEG contacts, with their own panel, keys and
files. None is built in: you download and turn each one on yourself.

### Install one

1. Choose **File ▸ Extensions…** (or *Manage extensions…* in the extension switcher). Each extension has
   a card.
2. Press **Download & enable**.
3. The first time, a sheet names the extension, its version and repository, and everything it will be able
   to do. Accept it to turn the extension on.

| The card says | What it means |
|---|---|
| **Download & enable** | In the catalogue, not on this machine |
| **Enable** | Its files are here; it is not allowed to run |
| **Enabled ✓**, with **Disable** | It is running |
| **Update to 1.1.0** | A newer version this build can run is available |
| Greyed, *needs Tetravox host API 2* | Written for a newer Tetravox; update the app |

### Use one

- **Open it.** The `▾` switcher in the toolbar's right cluster (beside `?` and `⚙`) lists the extensions on
  this machine; pick one to open its panel, pick it again to close it. Opening one of its files also brings
  it up.
- **Switch back.** With an extension open, its tabs run across the top of the right-hand column, and an
  **Inspect** button in the toolbar flips between the extension and the info panel without losing
  anything. Drag the panel's edge to resize it.
- **Give it its own window.** The `⧉` in the panel (or beside a row in the switcher) moves the extension to
  a window of its own, with the same editor, undo history and unsaved edits; closing the window brings it
  back. That is how several are open at once: one in the panel, the rest in windows. Opening a second
  extension into the panel moves the first to a window.
- **Save its work.** It saves its own files from its panel. While it has unsaved work the title shows `•`,
  and New, opening a scene or closing a dataset ask first. `⌘S` saves the scene, not the extension's files.

### What it is allowed to do

Downloaded files land in `~/.tetravox/modules/` and do nothing until you enable them. An enabled extension
may:

- read the file types it declares, from files *you* choose;
- write the file types it declares, to files *you* name, plus declared sidecars (a timestamped `.bak`, an edit
  log);
- bind its keys while active;
- run its operations from a job file;
- keep its own record in a saved scene.

**Enable it only if you trust where it came from.** An enabled extension has the same access to your files as
the app. Tetravox checks that the files are exactly the ones the catalogue lists, at download and every time
the extension is enabled; that guards against tampering, not against a bad author. Catalogue extensions are
reviewed before they are listed.

### Good to know

- **Disable** stops it at once and keeps its files; **Remove** deletes them; **Show folder** opens
  `~/.tetravox/modules/`. An **update** asks for consent again.
- The catalogue refreshes at launch (unless **Settings ▸ Startup ▸ Check for updates on launch** is off) and
  whenever the dialog opens. Offline, the dialog still lists what is installed and what the app shipped with.
- An extension's keys never override a built-in key, and the `?` sheet lists them under **Extensions**.
- Its status is the leftmost cell of the status bar.
- A scene records what the extension needs to reopen, not the data. Layers an extension owns show a
  read-only summary in the layer panel.
- A job file may use an enabled extension's operations; a job naming one that is installed but not enabled
  stops and says which to turn on. See [Automation & Python]({{ site.baseurl }}/AUTOMATION.html).

## sEEG contacts

The **sEEG contacts** extension lets you check and correct stereo-EEG depth-electrode contacts: open a
registered CT and the BIDS `electrodes.tsv` localised on it, fix what the localiser got wrong, and write the
table back with a backup and an edit log. It reads and writes the same files as the 3D Slicer *SEEG Contact
Editor* (`seegprep`), so the two can be used on the same subject.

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

You see the CT in grey with everything below **150 HU** hidden, leaving bone and metal (change that in the
volume editor), and the contacts as one points layer, `Contacts · <table stem>`: a dot per contact, a line
along each shaft, and each name, all in the electrode's own colour. Contacts off the current slice are
drawn faintly (**ghosts**).

### Editing

| Do this | With |
|---|---|
| select a contact | click it in a pane (ghosts included) or click its row in the list |
| move one | drag it in a 2D pane, once the slice is on it |
| add contacts | **Add** (`a`), then every click in a pane drops a new contact on the chosen electrode |
| walk the electrode | `n` / `p`, or the list; the crosshair follows, so every pane slices through the contact |
| snap onto the shaft axis | `s` for the selected contact, `⇧S` for the whole electrode, **Snap all…** for every one |
| fill in missing contacts | **Extend**, up to the electrode model's contact count |
| renumber from the tip | **Renumber tip-first** |
| flip which end is the tip | `t` |
| delete | `Delete` or `⌫` (while a mark or measurement is selected, that is deleted first) |
| undo / redo | `z` / `⇧Z` |

| Switch | Does |
|---|---|
| **Ghost** (`g`) | draw the contacts that are not on this slice, faintly |
| **Wire** (`d`) | draw the shaft lines |
| **size − / +** | contact size, 2–12 px (also the click target) |

**Clicking a contact selects it**: the electrode dropdown follows, the crosshair moves onto it and a ring
marks it. Clicking a **ghost** brings the slice to that contact; click again to drag it. A click off any
contact moves the crosshair as usual; `Esc` returns to selecting.

**Snap** moves contacts onto their electrode's fitted shaft axis, at the peak of the CT along it, within the
panel's radius (0.5–5 mm, default 1.5 mm); a contact with no metal nearby stays put. *Snap all* asks first.
Each snap is one undo step.

**Extend** places the contacts an electrode is missing, beyond its entry end, at its model's spacing, until
it has as many as the model says. It needs a model (from seegprep's sidecar, the table or **List…**) and
asks first.

**Numbering changes only when you ask.** Placing, dragging, snapping and deleting never renumber, because a
clinical table's numbering maps to the recording system. Only *Renumber tip-first* relabels; new names keep the
file's zero-padding (`LINS01`).

**The tip** is guessed as the end nearer the centre of the volume. That can be wrong (a shaft entering near
the midline, say): the tip contact is marked in the list, and `t` flips it. Flips are saved with the scene.

### Saving

**Save** overwrites the table it came from; **Save as…** picks a new file. Either way:

1. the previous table is copied to `<name>.<YYYYMMDD-HHMMSS>.bak`;
2. the table is written with **your original columns in their original order**, plus `electrode`, `contact`
   and `status` if missing (`status` is `kept`, `edited` or `added`; an unmoved row keeps the localiser's
   status, such as `located` or `gapfilled`);
3. `<stem>_editlog.json` is written beside it, listing every contact added, moved, renamed or deleted.

**Revert to loaded positions** undoes everything in the session; the `.bak` is the on-disk undo. ⌘S saves the
**scene**, not the table; with unsaved contacts the title shows `•` and closing asks first.

**QC export** writes figures to check the result with: a reslice along each electrode and a 3D view of the
implant, each as PDF and PNG. **Export** asks for a folder once per table; **Export to…** asks again. In a
[job]({{ site.baseurl }}/AUTOMATION.html) the same export is the `export-qc` operation.

### Good to know

- Delimited tables with the usual column names (`name`/`label`, `x`/`y`/`z` or `R`/`A`/`S`) and 3D Slicer
  `.fcsv` files are read. Without an electrode column the electrode comes from the contact name (`LHIP8` →
  `LHIP`). A missing required column is refused with a message naming the columns found.
- If a T1 sits above the CT in the layer list, move the CT up.
- An existing `_editlog.json` shows a banner: the table was hand-edited before.
- `seegprep` refuses to re-run over a subject with a `*_electrodes_editlog.json` in its `ieeg/` folder unless
  you pass `--force`. If you save under a name not ending in `_electrodes`, or outside `ieeg/`, the extension
  warns that this guard will not see it.
- Contacts are ordinary scene layers, so a scene opens in a build without the extension and still shows
  every contact with its name and electrode. Re-opened there, such a scene has lost the link to its table:
  the extension says so, and Save becomes Save as….
- Every panel action is also a job-file operation; see [Automation]({{ site.baseurl }}/AUTOMATION.html).

## Coordinates

This page covers reading and typing coordinates: where the crosshair is in scanner, voxel, FreeSurfer and
MNI space, and how to go to a point.

### Go to a point

1. In the coordinate bar at the top of the info panel, choose the space.
2. Type the three numbers and press Enter. The crosshair moves there and every pane follows.

**Copy** gives the crosshair's triple in the selected space.

### The spaces

| Space | Available |
|---|---|
| **World RAS** | always: scanner millimetres, the space every layer is drawn in |
| **Voxel** | per volume: the voxel index in that file |
| **tkr-RAS** | per volume: FreeSurfer's surface space |
| **MNI152 affine** and **nonlinear** | with a SimNIBS `toMNI/` folder beside the subject; the two give different numbers |

A space that is not available is listed greyed out with the reason.

### Good to know

- On a surface the info panel also gives the vertex index, and with a FreeSurfer subjects directory set in
  [Settings]({{ site.baseurl }}/guide/themes-settings.html) the matching **fsaverage** vertex and its
  coordinate (quoted in fsaverage's own tkr-RAS, labelled with the surface it came from). SimNIBS
  `surfaces/lh.central.gii` with its `lh.sphere.reg.gii` is the case this reads.

## Themes & settings

`⚙` in the toolbar (or **⌘,** / **Ctrl+,**) opens Settings. Settings belong to this computer, not to a
scene.

<div class="shot-pair">
  <figure>
    <img src="screenshots/2026-08-29/ui/ui-window-open-light.png" alt="The window in the light theme" loading="lazy">
    <figcaption>The window in the light theme</figcaption>
  </figure>
  <figure>
    <img src="screenshots/2026-08-29/ui/ui-settings.png" alt="The Settings dialog" loading="lazy">
    <figcaption>The Settings dialog</figcaption>
  </figure>
</div>

| Tab | Settings |
|---|---|
| **Appearance** | **Theme**: **System**, **Light** or **Dark**, applied at once (System follows the operating system). **Show one layer at a time** keeps one layer editor open |
| **Capture** | the screenshot defaults: **Background**, **DPI**, **Auto-trim** |
| **Paths** | the **FreeSurfer subjects directory**, which adds the fsaverage vertex to the info panel |
| **Startup** | **Reopen last scene on launch** (off by default); **Check for updates on launch**, which also refreshes the extension catalogue |

The view panes stay black in every theme, so a scan looks the same in each.

## Scenes

A **scene** (`something.tetravox.json`) saves what you are looking at so you can come back to it, or send it
to a colleague who has the same data: the open files, every layer's settings, the crosshair, the layout,
each camera, region edits, measurements and the theme.

### Save and open

| | |
|---|---|
| **⌘S / Ctrl+S** | Save. The first time you choose a file; after that it saves to the same file with no dialog |
| **⇧⌘S / Ctrl+Shift+S** | Save As… |
| **⇧⌘O / Ctrl+Shift+O**, **⌘O**, a drop, **File ▸ Open Recent**, or a double-click in the file manager | Open one |
| **⌘N / Ctrl+N** | New Scene: close everything and start empty |

The first Save offers `<first dataset's folder>/<its name>.tetravox.json`. The title bar shows the scene name
and a `•` for unsaved changes, including a camera you moved and put back.

### When the data has moved

A scene is a small text file that points at your data; it does **not** contain the data. When a file is not
where it was, Tetravox looks relative to the scene file (so copying the whole folder works), then at the
original absolute path, then for the file's name beside the scene.

If a file is still missing, the **Locate** dialog lists it with the paths it tried. For each file press
**Locate…** and point at it, or **Skip** it; then **Open scene**, or **Open without them** to open the rest
without their layers.

### Good to know

- Opening a scene **replaces** what is on screen. Do not drop a scene and other files together.
- **Reopen last scene on launch** (**Settings ▸ Startup**) is off by default, because a scene can reload
  hundreds of megabytes. A file named on the command line always wins.

## Screenshots & video

This page covers saving pictures of the panes, from a quick PNG to a labelled multi-panel figure sized for a
journal.

### Save a picture now

Press **Screenshot** in the toolbar. A PNG is saved to your Downloads folder as `tetravox-<date and
time>.png`, with the options the Screenshot dialog last used (its defaults are in **Settings ▸ Capture**).

### Choose what goes in it

Press the **▾** beside **Screenshot**.

![The Screenshot dialog, with a preview of the whole grid](screenshots/2026-08-29/ui/ui-screenshot-dialog.png)

The dialog offers:

| Setting | Choices |
|---|---|
| **Target** | **Whole grid**, **One view** (then **View to capture**), or **Figure — panels with A/B/C labels** |
| **Preset** | **Web · 144 dpi**, **Print · 300 dpi**, **Print · 600 dpi**, **Transparent · 300 dpi** |
| Size | **Width (mm)** with column widths **1 col · 85 mm**, **1.5 col · 114 mm**, **2 col · 174 mm**; or **Width (px)** / **Height (px)**, **Scale (×)** and **DPI** (written into the PNG) |
| **Background** | the scene's, white, black or transparent; **Auto-trim** crops the empty border |
| **Include** | **Colour bars**, **Orientation letters**, **Crosshair**, **Corner info**, **Scale bar**, **Orientation cube** |

The RAD/NEU badge is always included: a picture without it could be read the wrong way round.

**Save PNG** writes the file; **Defaults…** opens the capture defaults.

### A multi-panel figure

Set **Target** to **Figure — panels with A/B/C labels**, then choose the **Panels**, the number of
**Columns**, the **Labels** (A, B, C; a, b, c; or none), the **Gutter (mm)** and a white or transparent page.
Each panel keeps its own colour bar, letters and scale bar. **Save figure PNG** writes it.

### Batches and video

For many figures, slice sweeps, turntables or a video, drive the app from a script: it runs without a window
and never takes focus. See [Automation & Python]({{ site.baseurl }}/AUTOMATION.html).

## Keyboard shortcuts

Every key and gesture, in one place. Shortcuts are ignored while a text field has focus. The toolbar's **?**
button (or `?`, or `F1`) shows this list in the app.

![The key-map dialog, bindings grouped in tabs](screenshots/2026-08-29/ui/ui-keymap-tabs.png)

**File**

| Key | Action |
|---|---|
| `⌘O` / `Ctrl+O` | Open… |
| `⇧⌘O` / `Ctrl+Shift+O` | Open Scene… |
| `⌘S` / `Ctrl+S` | Save the scene |
| `⇧⌘S` / `Ctrl+Shift+S` | Save the scene as… |
| `⌘N` / `Ctrl+N` | New Scene |
| `⌘,` / `Ctrl+,` | Settings |

**View**

| Key | Action |
|---|---|
| `r` | Reset the active view to fit the scene |
| `x` | Cycle the layout (2×2, 1+3, 3D) |
| `o` | Toggle the 3D camera between perspective and orthographic |
| `c` | Toggle the crosshair |
| `k` | Link or unlink the active slice pane from the shared crosshair |
| `⇧K` | Link every pane again |
| `+` / `-` | Zoom the pane under the pointer |
| `Home` | Reset: refit every view, send the crosshair to world (0, 0, 0), cancel any measurement in progress; layers and loaded datasets are untouched |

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
| `,` / `.` | Previous / next volume of the active 4D scan (or of the topmost visible one, when the active layer has none to step), or previous / next field of the active mesh layer |

**Crosshair**

| Key | Action |
|---|---|
| `PgUp` / `PgDn` | Step one slice forward / back along the view normal |
| `↑` `↓` `←` `→` | Nudge the crosshair |

**Panels**

| Key | Action |
|---|---|
| `⌃[` / `⌃]` (or `⌘[` / `⌘]`) | Collapse/expand the left layer panel / the right info panel (drag a sidebar's inner edge to resize it; double-click the edge to reset) |

**Pointer gestures** (not keys, but listed with them)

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

In version 0.9.1 and earlier the regions-list double-click lands in the wrong place; click the region in
a slice instead.

**Extension keys** (`a s d f g n p t z Delete Backspace`) belong to whichever
[extension]({{ site.baseurl }}/guide/extensions.html) is open and do nothing otherwise (plain `Delete` /
`Backspace` still delete a selected mark first). They never override a key above. The [sEEG
contacts]({{ site.baseurl }}/guide/seeg-contacts.html) extension binds:

| Key | Action |
|---|---|
| `a` | Add contacts (place mode) |
| `s` | Snap the selected contact onto the shaft axis |
| `⇧S` | Snap the whole electrode onto its shaft axis |
| `n` / `p` | Next / previous contact |
| `t` | Flip which end is the tip |
| `g` | Contacts visible through slices |
| `d` | Shaft lines on or off |
| `Delete` / `⌫` | Delete the selected contact |
| `z` / `⇧Z` | Undo / redo |

## Troubleshooting

What to do when something does not look or behave as expected.

| What you see | What to do |
|---|---|
| **"No WebGL2 context"** | The GPU or its driver was refused. Update your graphics driver; `chrome://gpu` in any Chromium browser says what was blocked |
| **"software rasteriser"** in the status bar, and a slow app | The GPU was refused and the picture is drawn in software. `chrome://gpu` says why |
| **A black or empty 3D view with a mesh loaded** | Check the tissue list for everything switched off. A mesh with no surface of its own, such as SimNIBS `grey_*.msh`, gets one extracted automatically |
| **"open the surface it belongs to first"** | A `.annot`, morph file or `.func.gii` needs its surface open; open the surface, then the file |
| **A FreeSurfer surface sits off the scan** | The file leaves out the scan's offset. Run `mris_convert --to-scanner surf/lh.pial lh.pial.gii` and open the `.gii`; see [Surfaces & annotations]({{ site.baseurl }}/guide/surfaces-annotations.html) |
| **A large mesh is slow to load, or the app feels sluggish** | A head mesh can be over 100 MB. Keep *Reopen last scene on launch* off, and open one heavy dataset at a time when memory is tight |
| **A "Locate" dialog when opening a scene** | Some files were not found; see [Scenes]({{ site.baseurl }}/guide/scenes.html). Point Locate at each file, or Skip it |
| **"⚠ forced nearest" in a volume's 2D Advanced** | The graphics card cannot filter this volume's format smoothly, so it is drawn with hard voxel edges. Values are unaffected |
| **macOS: "Tetravox is damaged and can't be opened"** | Official releases are signed and open directly; this message means an unsigned local build. Clear it once with `xattr -dr com.apple.quarantine /Applications/Tetravox.app` |
| **The window opens black on a light theme** | Please [report it](https://github.com/idossha/tetravox/issues) |
