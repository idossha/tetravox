---
title: Start from what you have
---

# Start from what you have

Find your situation below: which files to open, what you will see, and which page goes deeper. If you
have not used Tetravox before, the [first steps](/get-started) show the controls on sample data.

Open files with **⌘O** / **Ctrl+O**, by dragging them onto the window, or by naming them on the
command line. Each file you open is added on top of what is shown; open the scan first and the rest
lands on it.

<nav class="picture-index" aria-label="Situations on this page">
  <a href="#a-freesurfer-subject"><img src="/shots/home/live-atlas.webp" alt="" loading="lazy">A FreeSurfer subject</a>
  <a href="#a-simnibs-head-model"><img src="/shots/home/story-3-mesh.webp" alt="" loading="lazy">A SimNIBS head model</a>
  <a href="#a-simnibs-simulation-tdcs-tms-or-temporal-interference"><img src="/shots/home/live-field.webp" alt="" loading="lazy">A simulated field</a>
  <a href="#a-tractogram-from-mrtrix-or-dsi-studio"><img src="/shots/home/live-tracts.webp" alt="" loading="lazy">A tractogram</a>
  <a href="#eeg-electrodes"><img src="/shots/features/feat-points-eeg-3d.webp" alt="" loading="lazy">EEG electrodes</a>
  <a href="#depth-electrodes-on-a-ct"><img src="/seeg-extension-p077.webp" alt="" loading="lazy">Depth electrodes on a CT</a>
</nav>

## A FreeSurfer subject

| Open                                                        | You see                                                        |
| ----------------------------------------------------------- | -------------------------------------------------------------- |
| `mri/T1.mgz` (or `orig.mgz`, `brain.mgz`)                   | The scan in all panes                                          |
| `mri/aparc+aseg.mgz` or `mri/aseg.mgz`                      | The parcellation, named with FreeSurfer's own labels           |
| `surf/lh.pial`, `surf/rh.white`, …                          | The surface as an outline on each slice, shaded in 3D          |
| `label/lh.aparc.annot`, `surf/lh.thickness`, `surf/lh.curv` | Colours on the surface of the same hemisphere, opened after it |

Surface files have no extension, so drag them onto the window or choose **All files** in the Open
dialog. A FreeSurfer surface file leaves out the scan's offset, so it can sit a few millimetres or more
away from the T1. Convert it once with FreeSurfer:

```sh
mris_convert --to-scanner surf/lh.pial lh.pial.gii
```

and open `lh.pial.gii` instead. It worked when the outline follows the edge of the cortex in every
slice. See [Atlases & regions](/guide/atlases-regions) and
[Surfaces & annotations](/guide/surfaces-annotations).

## A SimNIBS head model

| Open                                    | You see                                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `m2m_<id>/T1.nii.gz`                    | The subject's T1                                                                                              |
| `m2m_<id>/<id>.msh`                     | The head mesh: tissues filled in the slices, the scalp in 3D. Tissue names come from the `.msh.opt` beside it |
| `m2m_<id>/segmentation/labeling.nii.gz` | The detailed label map, named from `labeling_LUT.txt`                                                         |
| `m2m_<id>/surfaces/lh.central.gii`      | The smooth cortical surface of one hemisphere                                                                 |
| `m2m_<id>/eeg_positions/*.geo`          | The EEG net as labelled points on the scalp                                                                   |

With the `toMNI/` folder present, the info panel also gives MNI coordinates. See
[Meshes](/guide/meshes) and [Coordinates](/guide/coordinates).

## A SimNIBS simulation (tDCS, TMS or temporal interference)

Open the subject's `T1.nii.gz`, then the result mesh from the simulation's `mesh/` folder (for example
`<id>_TDCS_1_scalar.msh`; TI-Toolbox names its result `<montage>_TI.msh`). The field colours the mesh at
once, with a colour bar; a mesh with several fields gets a button for each. To see it on the cortex
alone, open the central-surface result instead (`*_central.msh`, in SimNIBS's `subject_overlays/` or
TI-Toolbox's `mesh/surfaces/`). To show only its strongest part, see
[Meshes](/guide/meshes#colour-by-a-field-and-threshold-it); for the `E` vector field as arrows, see
[Vector fields](/guide/meshes#vector-fields).

## A diffusion series, or tensors from FSL or MRtrix

Open the 4D `*_dwi.nii.gz`; `,` and `.` step through its volumes under one window, so they compare. Tensors
from FSL `dtifit --save_tensor` or MRtrix `dwi2tensor` draw as ellipsoids once you tell Tetravox which tool
made them. A series over 2 GiB opens one volume at a time, up to 16 GiB. A file Tetravox cannot place or read is
refused with the command that fixes it.
See [Diffusion MRI](/guide/diffusion), which also shows how Tetravox's reading compares with FSL and MRtrix3.

## A tractogram from MRtrix or DSI Studio

Open a `.tck` (MRtrix), `.trk` (TrackVis, which DSI Studio can export) or `.trx` file over the scan it
was tracked on. Streamlines are coloured by direction; a large file opens as a subset you can load in
full. MRtrix `.tsf` files and `tcksift2` weights attach to the streamlines. DSI Studio's own `.tt.gz`
format is not read: export to `.trk` or `.tck` first, then check that the tracts lie inside the brain on
the scan, because DSI Studio's exports do not always carry the scan's position. See [Tractograms](/guide/tractograms), and the
[Tract tools](/extensions/tract-tools) extension for connections between atlas regions.

## EEG electrodes

Electrode positions open as a points layer from a Gmsh view, `.geo` or `.pos`. SimNIBS writes one for
each net in `m2m_<id>/eeg_positions/`. A CSV of positions is not read as points. See
[Points & electrodes](/guide/points-electrodes).

## Depth electrodes on a CT

Open the CT registered to the T1, and the T1. In the CT's editor, **Thickness ▸ MIP** shows the bright
contacts as lines through a slab, and **Volume render** shows the whole implant in 3D. To check and
correct a BIDS `electrodes.tsv` contact by contact, install the
[sEEG contacts](/extensions/seeg) extension. See [Volume layers](/guide/volume-layers) and
[Compare](/guide/compare).

## DICOM files

Tetravox does not read DICOM. Convert the series to NIfTI with
[`dcm2niix`](https://github.com/rordenlab/dcm2niix) first, then open the `.nii.gz`.

## Anything else

The full list of formats and sidecar files is in [Opening data & formats](/guide/opening-data). Scans of
other body regions are covered in [Beyond the brain](/guide/beyond-the-brain).
