---
title: First steps
---

# First steps

This page takes you from a fresh install to your first picture, using sample data the app downloads
for you. Each step is one action and what you should see after it.

If the app is not installed yet, see [Install](/install).

## A first picture, step by step

### 1. Open the sample head

Choose **File ▸ Sample Data…**, find **Head MRI + tissue segmentation** and press **Download & open**.

You see a T1-weighted MRI in four panes (axial, coronal, sagittal and 3D), with a coloured map of the
brain's structures on top. The download is about 14 MB and happens once; after that the button reads
**Open**.

![The Sample Data dialog: one card per dataset, grouped into head and body samples, each with its size and licence](/sample-data-dialog.webp)

### 2. Move the crosshair

Click anywhere in a slice pane. The crosshair jumps there and the other two slices re-cut through that
point. Drag to keep moving it; the wheel steps one slice at a time.

The **info panel** on the right says where you are (millimetres in scanner space) and what is under
the crosshair in each layer: the T1 intensity and the name of the structure.

### 3. Fix the contrast

Click the **▸** on `T1.nii.gz` to open its editor. Under **Contrast**, type `1500` in **Low** and press
Enter, then `24800` in **High** and press Enter.

Grey and white matter now separate, and the white matter keeps its texture instead of turning flat white.
These numbers suit this scan only: the values in an MRI depend on the scanner, so on your own scan set the
contrast by eye instead. **Right-drag** in a slice pane: sideways changes the width of the window, up and
down its level.

### 4. Find a region in the atlas

1. Click the **▸** on `labeling.nii.gz`. Its editor lists every labelled structure.
2. Type `thal` in the search box: `Left-Thalamus-Proper` and `Right-Thalamus-Proper` remain.
3. **Alt-click** `Left-Thalamus-Proper` to show it alone, then click the eye on `Right-Thalamus-Proper`
   to bring its twin back.
4. Click the green shape in the **Sagittal** pane.

You see both thalami alone in green, with the crosshair through them in all three slices. The info panel
names the region under the crosshair. **Show all** brings every structure back, and under
**Labels**, **Outline** draws borders instead of filled colour so the MRI shows through.

With your own data you add an atlas the same way you open anything: drag the label file onto the window.
Opening a file adds it on top of what is shown.

![The app after step 4: both thalami alone in green on the T1 in the three slice panes, the region list filtered to thal on the left, and the info panel naming Right-Thalamus-Proper on the right](/shots/ui/ui-steps-atlas.webp)

### 5. Put a field on the brain

Choose **File ▸ Sample Data…** again and open **TI field on the grey-matter mesh** (about 90 MB). A
sample opens as a whole scene, so it replaces what was on screen. You see the grey matter of the same head
as a mesh, coloured by a simulated temporal-interference field (`TI_max`, in V/m).

1. Set the contrast of `T1.nii.gz` as in step 3.
2. Click the **▸** on `grey_TI.msh` and, under **Field & appearance**, set **Colormap** to **inferno**.
3. In the **Coronal** pane (top right), click the brightest yellow-orange patch, at the upper left of the
   cortex.

You see the TI field over the whole grey matter, in 3D and as a coloured ribbon in the slices: the
brighter, the stronger. The crosshair now sits on the strongest spot, the axial slice cuts high through
it, and the 3D view shows where it lies on the brain. The info panel gives `TI_max` there, about 0.11;
the field is in V/m, which the app does not print. The sample opens in a rainbow map, which makes some values look like edges that
are not in the data; inferno gets brighter evenly as the field gets stronger. To show only the strongest
part of a field, see [Meshes](/guide/meshes#colour-by-a-field-and-threshold-it).

![The app after step 5: the TI field in the inferno colour map over the grey matter in 3D and as a ribbon in the three slice panes, the crosshair on the strongest spot and the mesh editor open on the left](/shots/ui/ui-steps-field.webp)

### 6. Turn the 3D view

Press **3D** in the toolbar (or press `x` until the 3D pane fills the window).

- **Left-drag** turns the head; **right-drag** moves it; the **wheel** brings it closer.
- Keys `1` to `6` show the head from the front, back, left, right, above and below.
- `r` fits the view again.

Click on the brain: the crosshair moves to the point you clicked, and the slice panes follow when you go
back to **2×2**.

### 7. Save the picture

Press **Screenshot** in the toolbar. A PNG of the panes is saved to your Downloads folder, named
`tetravox-` and the date and time.

For a larger picture, another background or a single pane, press the **▾** beside **Screenshot**
instead: it opens a preview where you choose the target, the size, the DPI and which overlays to keep.

### 8. Save the scene

Press **⌘S** (macOS) or **Ctrl+S** (Windows, Linux). The first time, you choose a name and a folder.

The `.tetravox.json` file remembers everything you set: the files, every layer's look, the crosshair,
the layout and the camera. It does not copy your data; it points at it. Open it again with **⌘O** or
**Ctrl+O** to come back to exactly this view.

## Next: your own data

[Start from what you have](/your-data) says which files to open for a FreeSurfer subject, a SimNIBS
head model or simulation, a tractogram, EEG or depth electrodes, and what you will see.
