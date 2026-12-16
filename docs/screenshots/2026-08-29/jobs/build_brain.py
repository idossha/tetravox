#!/usr/bin/env python3
"""Builds the brain / ernie stills of `docs/screenshots/2026-08-29/`: `brain/`, `hero/`, `features/`.

Every job document is written to this directory with `${TETRAVOX_DATA}`-style paths, never
absolute ones, so a single shot can be reproduced with

    Tetravox --job jobs/<name>.json --out <brain|hero|features>

Run with the app already built (`pnpm wasm && pnpm --filter @tetravox/app build`):

    export TETRAVOX_DATA=$PWD/data/ernie
    export TETRAVOX_TESTDATA=~/datasets/000/derivatives/SimNIBS/sub-ernie
    export TETRAVOX_TRACT_DATA=~/datasets/000      # the tract plates (sub-CHN, MRtrix reference)
    export TETRAVOX_APP="$PWD/node_modules/.bin/electron"
    export TETRAVOX_APP_ARGS="$PWD/packages/app"
    python3 docs/screenshots/2026-08-29/jobs/build_brain.py [name ...]

With no arguments it builds everything; with names it builds only those jobs.
`TETRAVOX_SHOT_OUT=<dir>` renders into `<dir>/<group>/` instead of the set. `lint_plates.py` checks
the result.

How the set is staged (the rules are the website brief's; `shotlib.py` holds the shared look):

* One T1 window, 1,500..24,800, so white matter is grey, not flat white.
* One family of cameras: three-quarter views from the left and front, 14 to 20 degrees up.
* One colour per structure in 2D and 3D: tissues from `TISSUE_RGB`, the left hemisphere's
  surfaces gold and the right's blue, the TI pairs blue and yellow, the EEG net mint.
* TI fields in `inferno`, tDCS |E| in `plasma`. A field is hidden below about its 90th percentile, on
  the cortex and over the slices alike, the scale starting well below it, the rest left grey.
* The crosshair only on the picture about linked slices; colour bars only on fields, with a unit.
* Grids are rendered from a 400 x 325 window at 4x (1600 x 1300), so their text is legible at the
  760 px the site shows them; slices sit on black, single 3D views on the page colour.
"""
import os
import tempfile

import nibabel as nib
import numpy as np

from shotlib import (
    PAIR_CENTRES,
    PAIR_RGB,
    points_geo,
    ONLY,
    CENTRAL_L,
    CENTRAL_R,
    CORTEX_GREY,
    EEG,
    GM,
    LABELS,
    LEFT_RGBA,
    MESH,
    PIAL,
    RIGHT_RGBA,
    SCALP,
    T1,
    T1_WINDOW,
    TDCS_1,
    TI_CENTRAL,
    TISSUE_RGB,
    WM,
    camera,
    field_style,
    job,
    onto_page,
    report,
    run,
    s,
    shot,
    tissue_style,
    with_units,
    zoom2d,
)

INSULA_TI = "${TETRAVOX_TESTDATA}/Simulations/L_Insula/TI/mesh/L_Insula_TI.msh"
TR = "${TETRAVOX_TRACT_DATA}/derivatives/ti-toolbox/tract_validation"
FA = f"{TR}/mrtrix_ref/fa.nii.gz"  # MRtrix 3.0.8, sub-CHN's QSIPrep ACPC frame
TCK = f"{TR}/mrtrix_ref/tracks_ifod2_200k.tck"  # iFOD2, 200,000 streamlines

GRID_WINDOW = (400, 325)  # x4 -> 1600 x 1300
GRID = dict(width=1600, height=1300, background="black")
ONE_WINDOW = (350, 350)  # x4 -> 1400 x 1400
ONE = dict(width=1400, height=1400, background="transparent")

# 2D zoom, in mm per rendered pixel. A 2x2 pane renders 800 x 650 px: the head (with neck, 243 mm
# tall in the T1's field of view) fills 85 % of its height at 0.44, the same in all three panes so
# one millimetre is one length across the picture. The brain alone (175 mm long, 140 wide, 150 tall)
# gets its own zoom per pane (the skull-stripped FA). A 1+3 slice pane renders 533 x 433 px. Every
# T1 plate is framed on the whole head, so no slice is cropped and the set shares one scale.
HEAD_MM = 0.44
HEAD_MM_SMALL = 0.66
HEAD_MM_FIELD = 0.46  # a field plate's colour bar needs a gap at the head's right
BRAIN_MM = {"axial": 0.32, "coronal": 0.26, "sagittal": 0.28}
BRAIN_MM_SMALL = {"axial": 0.48, "coronal": 0.31, "sagittal": 0.42}
# Pans that centre ernie's head on its own box, not the T1's (bounds centre 3.8, 26.7, -16.1 mm;
# the head mesh's box centre is 0.5, 20.7, -19.0). Measured with lint_plates.py's `centre`.
HEAD_PAN = {"axial": [-3.3, -6.0], "coronal": [-3.3, -3.0], "sagittal": [6.0, -3.0]}

LABELS_ON = {"orientationLabels": True, "cornerInfo": False, "crosshair": False, "colorbar": False}
FIELD_LABELS = {**LABELS_ON, "colorbar": True}
CHROME_OFF = {"orientationLabels": False, "cornerInfo": False, "crosshair": False}

# Landmarks, world RAS mm (ernie's own space).
L_INSULA = [-37.0, 6.0, 2.0]
THALAMUS = [-9.0, 8.0, 18.0]  # left thalamus centroid (labeling.nii.gz label 10)

# Fields. TI_max of the left-insula montage (V/m), over both central surfaces: p50 0.035, p90
# 0.0645, p99.9 0.117 (the brief's numbers, from L_Insula_TI_central.msh).
TI_FIELD = field_style(lo=0.035, threshold=0.0645, hi=0.117)
# |E| of tDCS pair 1 (`ernie_TDCS_1_scalar.msh`, magnE over its WM + GM tets, SimNIBS mesh_io): p50
# 0.021, p90 0.073, p99 0.170, p99.9 0.272 V/m. Over every tet p99 is 3.25 V/m (the scalp under the
# pads), so a whole-head scale would paint the brain in its bottom colour.
TDCS_P50, TDCS_P90, TDCS_P99, TDCS_P999 = 0.021, 0.073, 0.170, 0.272
EEG_RGBA = [0.36, 0.84, 0.62, 1]
THALAMUS_RGBA = [0.0, 0.46, 0.05, 1]  # labeling_LUT.txt's Left/Right-Thalamus-Proper (0 118 14)


def grid(name, files, actions, out_sub="brain", out=None, layout="2x2", include=LABELS_ON):
    return run(
        name,
        job(files, actions=[s(layout=layout), *actions,
                            shot(out or name, view="grid", **GRID, include=include)],
            window=GRID_WINDOW),
        out_sub,
    )


def one(name, files, actions, out_sub, out=None, include=None, preset="plain"):
    pngs = run(
        name,
        job(files, preset=preset,
            actions=[s(layout="3d-only"), *actions,
                     shot(out or name, view="view3d", **ONE,
                          include={**CHROME_OFF, "colorbar": False, **(include or {})})],
            window=ONE_WINDOW),
        out_sub,
    )
    onto_page(pngs)


T1_PLATE = {"showColorbar": False, **T1_WINDOW}
T1_FLAT = {**T1_PLATE, "showIn3D": False}
T1_IN_3D = {**T1_PLATE, "showIn3D": True}
HEAD_2D = zoom2d(HEAD_MM, HEAD_PAN)
FIELD_2D = zoom2d(HEAD_MM_FIELD, HEAD_PAN)
LEFT_FRONT = dict(az=58, el=14)  # the set's camera: the face says front, the ear says left
FRONT_LEFT = dict(az=35, el=20)  # both hemispheres in view


# Both central surfaces drawn faint, as the brain around a deep structure: at 15 % the structure
# inside keeps its colour and the outline says where in the brain it is.
FAINT_CORTEX = {"colorMode": "solid", "solidColor": CORTEX_GREY, "opacity": 0.15,
                "contoursIn2D": False, "showColorbar": False}


# The T1's skin as a 3D surface: the level sits between air and scalp in this scan's window.
SKIN = {"enabled": True, "iso": 4000, "color": [*TISSUE_RGB[5], 1], "opacity": 1.0, "smooth": True,
        "faceMode": "cull"}


def ti_surface(grey, field):
    """TI_max on the central surfaces: grey cortex underneath, the field above p90 over it."""
    return [
        # 3D only: in the slices the tet mesh's cut carries the field, and a contour would hide it.
        s(layer=grey, patch={"colorMode": "solid", "solidColor": CORTEX_GREY, "showColorbar": False,
                             "contoursIn2D": False}),
        s(layer=field, patch={"colorMode": "overlay", "overlay": {"name": "TI_max", "component": "mag"},
                              **TI_FIELD, "showColorbar": False, "contoursIn2D": False}),
    ]


# TI_max in the slices: the same montage resampled by SimNIBS onto the T1 grid over the grey matter
# (`TI_mix_demo` holds byte-identical tDCS meshes to `L_Insula`, so it is the same field). Its p90
# over the voxels that have a value is 0.0633 V/m, within 2 % of the central surfaces' 0.0645, so
# one scale serves both. A NIfTI's own colour bar prints the volume's spatial unit after the name
# (an app bug), so it has none: the bar, where there is one, comes from `TI_BAR`.
TI_NII = "${TETRAVOX_TESTDATA}/Simulations/TI_mix_demo/TI/niftis/grey_TI_mix_demo_TI_subject_TI_max.nii.gz"
TI_VOL = {**TI_FIELD, "showColorbar": False, "showIn3D": False, "opacity": 1.0}
# The tet mesh of the same field, drawing nothing, so the colour bar can say V/m. (Its own 2D cut
# would not do for the slices: the cut ignores the layer's threshold and a field isolation; an app
# bug, reported.)
TI_BAR = {
    "colorMode": "field",
    "field": {"source": "elm", "name": "TI_max", "component": "mag"},
    **with_units(TI_FIELD, "TI_max", "V/m"),
    "tagStyle": tissue_style(hide=TISSUE_RGB),
    "fillIn2D": False,
    "contoursIn2D": False,
    "showColorbar": True,
}

# ===========================================================================
# hero/
# ===========================================================================

# The left-insula TI field: on the central surfaces in 3D, over the T1 in the slices. The cursor is
# on the hot spot, so all three slices go through it.
HOT = [-36.0, 14.0, 4.0]
grid(
    "hero-field-on-mesh",
    [T1, TI_NII, TI_CENTRAL, TI_CENTRAL],
    [
        s(layer="T1.nii.gz", patch=T1_FLAT),
        s(layer="grey_TI_mix_demo_TI_subject_TI_max.nii.gz", patch=TI_VOL),
        *ti_surface(2, 3),
        s(cursor=HOT),
        *zoom2d(HEAD_MM_SMALL, HEAD_PAN),
        *camera(**LEFT_FRONT, distance=420, target=(0, 25, 20)),
    ],
    out_sub="hero",
    layout="1+3",
    # No colour bar: in a 1+3 every pane would carry one, over the slices. The caption gives V/m.
)

# The whole tractogram coloured by direction (red left-right, green front-back, blue up-down), and
# the streamlines near each slice over FA.
FA_BG = {"showColorbar": False, "showIn3D": False, "scale": {"kind": "linear", "lo": 0.0, "hi": 0.7}}
TRACT_PAN = {"axial": [0.0, -8.0], "coronal": [0.0, 8.0], "sagittal": [8.0, 8.0]}
grid(
    "hero-tracts",
    [FA, TCK],
    [
        s(layer="fa.nii.gz", patch=FA_BG),
        s(layer="tracks_ifod2_200k.tck", patch={"colorMode": "direction", "slabMm": 1.5}),
        s(cursor=[0, -17, 8]),
        *zoom2d(BRAIN_MM_SMALL, TRACT_PAN),
        *camera(**LEFT_FRONT, distance=400, target=(0, -12, 12)),
    ],
    out_sub="hero",
    layout="1+3",
)

# ===========================================================================
# brain/
# ===========================================================================

# 1. The T1, four panes: the three slices through one point, the crosshair on it (the left insula),
#    and in 3D the head's surface with the same point marked.
grid(
    "brain-t1",
    [T1],
    [
        # In 3D the T1's own skin surface, not its planes: full-size planes through a whole head read
        # as nested rings from every camera tried (az 40..55, el 20..40, cursor at x -37 and -15).
        s(layer="T1.nii.gz", patch={**T1_FLAT, "iso3d": SKIN}),
        s(cursor=L_INSULA),
        *HEAD_2D,
        *camera(**LEFT_FRONT, distance=520, target=(0, 18, -18)),
    ],
    out="brain-t1-2x2",
    include={**LABELS_ON, "crosshair": True},
)

# 2. The left pial surface: its contour in gold on every slice it crosses, the surface in gold in 3D.
grid(
    "brain-t1-pial-left",
    [T1, PIAL],
    [
        s(layer="T1.nii.gz", patch=T1_FLAT),
        s(layer="lh.pial.gii", patch={"solidColor": LEFT_RGBA, "contourColor": LEFT_RGBA,
                                       "contourWidthPx": 0.75}),
        s(cursor=L_INSULA),
        *HEAD_2D,
        *camera(az=70, el=14, distance=300, target=(-35, 16, 18)),
    ],
)

# 3. Both central surfaces, left gold and right blue, as contours and in 3D from the front-left.
grid(
    "brain-t1-cortex-both",
    [T1, CENTRAL_L, CENTRAL_R],
    [
        s(layer="T1.nii.gz", patch=T1_FLAT),
        s(layer="lh.central.gii", patch={"solidColor": LEFT_RGBA, "contourColor": LEFT_RGBA,
                                          "contourWidthPx": 0.75}),
        s(layer="rh.central.gii", patch={"solidColor": RIGHT_RGBA, "contourColor": RIGHT_RGBA,
                                          "contourWidthPx": 0.75}),
        s(cursor=[-30.0, 10.0, 20.0]),
        *HEAD_2D,
        *camera(**FRONT_LEFT, distance=290, target=(0, 10, 18)),
    ],
)

# 4. The two thalami soloed out of the atlas: filled in the slices through the left one, and in 3D
#    as the app's label surfaces inside the faint cortex, the whole brain in the frame.
grid(
    "brain-t1-thalamus",
    [T1, LABELS, CENTRAL_L, CENTRAL_R],
    [
        s(layer="T1.nii.gz", patch=T1_FLAT),
        s(
            layer="labeling.nii.gz",
            patch={
                "labelMode": "fill",
                "opacity": 1.0,
                "visibleLabels": [10, 49],
                "showIn3D": True,
                "iso3d": {"enabled": True, "iso": 0, "color": THALAMUS_RGBA, "opacity": 1.0,
                          "smooth": True, "faceMode": "both"},
            },
        ),
        s(layer="lh.central.gii", patch=FAINT_CORTEX),
        s(layer="rh.central.gii", patch=FAINT_CORTEX),
        s(cursor=THALAMUS),
        *HEAD_2D,
        *camera(**FRONT_LEFT, distance=265, target=(10, 17, 16)),
    ],
)

# 5. The HydroCel net: on the slices it touches, and in 3D on the head mesh's scalp, where SimNIBS
#    projected the positions.
SCALP_ONLY = {"colorMode": "tag", "tagStyle": tissue_style(visible=[SCALP]), "fillIn2D": False,
              "contoursIn2D": False, "showColorbar": False}
grid(
    "brain-t1-eeg",
    [T1, EEG, MESH],
    [
        s(layer="T1.nii.gz", patch=T1_FLAT),
        s(layer="GSN-HydroCel-185.geo", patch={"labels": [], "shape": "eeg-electrode", "color": EEG_RGBA,
                                               "radiusMm": 5.0}),
        s(layer="ernie.msh", patch=SCALP_ONLY),
        s(cursor=[0.0, 10.0, 40.0]),
        *HEAD_2D,
        *camera(az=40, el=20, distance=520, target=(0, 18, -10)),
    ],
)

# 6. The head mesh: each tissue's cross-section filled in its colour in the slices, and in 3D the
#    head cut open 20 mm left of the midline, as on the home page.
CUT_LEFT = {"planes": [{"plane": {"normal": [1, 0, 0], "offset": 20}, "enabled": True}],
            "caps": True, "capColorMode": "inherit"}
grid(
    "brain-tissues",
    [MESH],
    [
        s(layer="ernie.msh", patch={"colorMode": "tag", "tagStyle": tissue_style(), "fillIn2D": True,
                                    "contoursIn2D": True, "contourWidthPx": 0.25,
                                    "contourColor": [0, 0, 0, 1], "clip": CUT_LEFT}),
        s(cursor=[-20.0, 10.0, 10.0]),
        *HEAD_2D,
        *camera(**LEFT_FRONT, distance=520, target=(5, 20, -19)),
    ],
    out="brain-tissues-2x2",
)

# 7. The skull through a translucent scalp.
one(
    "brain-mesh-skull",
    [MESH],
    [
        s(layer="ernie.msh", patch={"colorMode": "tag", "faceMode": "both",
                                    "tagStyle": tissue_style(visible=[5, 7, 8], opacity={5: 0.25})}),
        *camera(**LEFT_FRONT, distance=470, target=(5, 20, -19)),
    ],
    "brain",
    out="brain-mesh-skull-3d",
)

# 8. |E| of tDCS pair 1 (left and right forehead), one scale throughout: 0 to p99.9 of the brain,
#    shown only above p90 (0.073 V/m), in 3D on the grey cortex and in the slices over the T1.
#    The slices read a volume, not the mesh, because the app's 2D mesh cut ignores a threshold
#    (reported): `tdcs_magne_brain()` below.
MAGNE = {"source": "elm", "name": "magnE", "component": "mag"}
MAGNE_SCALE = {"colormap": "plasma", "scale": {"kind": "linear", "lo": 0.0, "hi": TDCS_P999}}
NO_THRESHOLD = {"lo": -1e9, "hi": 1e9, "symmetric": False, "mode": "clamp", "softEdge": 0}
TDCS_FIELD = field_style(lo=0.0, threshold=TDCS_P90, hi=TDCS_P999, colormap="plasma")


def tdcs_magne_brain():
    """|E| of pair 1 on the T1 grid, kept only in white and grey matter; returns its job path.

    The source is SimNIBS's own resampling of the same montage onto the T1 grid
    (`TI_mix_demo/high_Frequency/niftis/ernie_TDCS_1_scalar_subject_magnE.nii.gz`; `TI_mix_demo`
    holds tDCS meshes byte-identical to `L_Insula`'s). It covers the whole head, where the scalp
    under the pads reaches 30 V/m, so voxels outside `final_tissues.nii.gz` labels 1 (WM) and 2 (GM)
    are set to 0. Checked against `ernie_TDCS_1_scalar.msh` with SimNIBS's mesh_io at 300 random
    WM/GM tet centroids: median relative difference 3.6 %, 90th percentile 15 %, r = 0.992. Over
    the masked voxels p50 0.025, p90 0.082, p99.9 0.269 V/m (the mesh's are per tet: 0.021, 0.073,
    0.272). Written to a cache and named to the job as `${TETRAVOX_SHOT_TDCS}`.
    """
    root = os.path.expandvars("${TETRAVOX_TESTDATA}")
    src = nib.load(f"{root}/Simulations/TI_mix_demo/high_Frequency/niftis/"
                   "ernie_TDCS_1_scalar_subject_magnE.nii.gz")
    tissues = np.asanyarray(nib.load(f"{root}/m2m_ernie/final_tissues.nii.gz").dataobj).squeeze()
    data = np.asanyarray(src.dataobj, dtype=np.float32).squeeze()
    data[~np.isin(tissues, [WM, GM])] = 0
    out = os.path.join(tempfile.gettempdir(), "tetravox-shots", "tdcs1_magnE_brain.nii.gz")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    img = nib.Nifti1Image(data, src.affine)
    img.set_qform(src.affine, 2)
    img.set_sform(src.affine, 2)
    nib.save(img, out)
    os.environ["TETRAVOX_SHOT_TDCS"] = out
    return "${TETRAVOX_SHOT_TDCS}"


GM_ONLY_3D = {
    **tissue_style(hide=TISSUE_RGB),
    str(1000 + GM): {"visible": True, "opacity": 1.0, "color": CORTEX_GREY, "colorMode": "color"},
}
TDCS_VOL = {**TDCS_FIELD, "showColorbar": False, "showIn3D": False, "opacity": 1.0}
TDCS_3D = {  # layer 3: the field above p90 on the cortex, nothing in the slices; carries the bar
    "colorMode": "field",
    "field": MAGNE,
    **with_units(TDCS_FIELD, "magnE", "V/m", label="|E|"),
    "tagStyle": {**GM_ONLY_3D, str(1000 + GM): {"visible": True, "opacity": 1.0}},
    "fillIn2D": False,
    "contoursIn2D": False,
    "showColorbar": True,
}
TDCS_GREY = {  # layer 2, the same mesh again: the grey cortex under the field
    "colorMode": "tag",
    "tagStyle": GM_ONLY_3D,
    "fillIn2D": False,
    "contoursIn2D": False,
    "showColorbar": False,
}
if not ONLY or "brain-mesh-tdcs-magne" in ONLY:  # writing the volume takes a while
    grid(
        "brain-mesh-tdcs-magne",
        [T1, tdcs_magne_brain(), TDCS_1, TDCS_1],
        [
            s(layer="T1.nii.gz", patch=T1_FLAT),
            s(layer="tdcs1_magnE_brain.nii.gz", patch=TDCS_VOL),
            s(layer=2, patch=TDCS_GREY),
            s(layer=3, patch=TDCS_3D),  # drawn after the grey, so it wins where both are
            s(cursor=[-20.0, 40.0, 20.0]),
            *FIELD_2D,
            *camera(az=20, el=20, distance=280, target=(0, 10, 18)),
        ],
        out="brain-mesh-tdcs-magne-2x2",
        include=FIELD_LABELS,
    )

# 9. TI_max of the left-insula montage above its p90: on the grey matter's cut over the T1, and on
#    the central surfaces in 3D.
grid(
    "brain-mesh-ti-max",
    [T1, TI_NII, TI_CENTRAL, TI_CENTRAL, INSULA_TI],
    [
        s(layer="T1.nii.gz", patch=T1_FLAT),
        s(layer="grey_TI_mix_demo_TI_subject_TI_max.nii.gz", patch=TI_VOL),
        s(layer="L_Insula_TI.msh", patch=TI_BAR),
        *ti_surface(2, 3),
        s(cursor=HOT),
        *FIELD_2D,
        *camera(**LEFT_FRONT, distance=318, target=(0, 10, 20)),
    ],
    out="brain-mesh-ti-max-2x2",
    include=FIELD_LABELS,
)

# 10 / 11. E of tDCS pair 1 as arrows over the left frontal hot spot, coloured by |E| and log-scaled
#          (12 mm at the brain's p99.9, nothing at or below its median). Close up, so each arrow
#          reads: in 3D on the grey cortex, in the slices each pane's cut supplies its own arrows,
#          projected into the slice, over the T1.
FRONTAL = [-25.0, 55.0, 20.0]
# |E| on the cortex (tri tag 1002 of the same mesh, the faces the arrows start on): p50 0.0185, p75
# 0.035, p90 0.068 V/m. An arrow at or below the log floor is dropped; at the median the cortex still
# bristled with stubs, so the floor is p75 and every arrow drawn is at least a few mm long.
CORTEX_E_P75 = 0.035
GLYPHS = {
    "field": {"source": "elm", "name": "E"},
    "shape": "arrow",
    # In 3D this is every 456th of the mesh's 1,114,079 surface triangles (ceil(1114079 / 2444)).
    "subsample": {"maxCount": 2444},
    "scale": {"mode": "log", "lengthMm": 12.0, "normalizeTo": TDCS_P999, "logFloor": CORTEX_E_P75},
    "lengthMm": 12.0,
    "colorBy": "magnitude",
    "color": [1, 1, 1, 1],
    "clipToCutPlane": False,
    "headProportion": 0.35,
    "in2D": True,
}
ARROWS = {
    "colorMode": "solid",
    "solidColor": CORTEX_GREY,
    **with_units(MAGNE_SCALE, "E", "V/m"),
    # Opaque: the arrows that start under the cortex are hidden, but nothing ghosts through it.
    "tagStyle": tissue_style(visible=[GM]),
    "fillIn2D": False,
    "contoursIn2D": True,
    "contourWidthPx": 0.25,
    "contourColor": [0.55, 0.55, 0.55, 1],
    "glyphs": GLYPHS,
    "showColorbar": True,
}
# Pair 1's two electrodes standing on the (hidden) scalp, so the arrows read as running from one to the other.
PAIR1_GEO = points_geo("tdcs_pair1", PAIR_CENTRES[0])
PAIR1 = {"shape": "eeg-electrode", "color": [*PAIR_RGB[0], 1], "radiusMm": 5.0, "showLabels": False}
# In 3D, every 38th triangle: about 2,100 arrows over the whole cortex above the floor. A mesh layer
# cannot be hidden in one pane, so the 2x2 loads the mesh twice and the slices' layer still draws
# its sparse arrows in 3D; 456 = 12 x 38 makes them a subset of these, drawn on identical arrows.
ARROWS_3D = {**ARROWS, "glyphs": {**GLYPHS, "in2D": False, "subsample": {"everyNth": 38}},
             "contoursIn2D": False, "showColorbar": False}
# Front, a little left and above: the whole frontal pole and both electrodes, with air around.
GLYPH_CAM = camera(az=10, el=25, distance=250, target=(-3, 50, 36))
# Pans are millimetres from the T1's box centre (3.8, 26.7, -16.1), each pane's screen axes.
GLYPH_PAN = {"axial": [-28.8, 50.0], "coronal": [-28.8, 36.1], "sagittal": [-45.0, 52.0]}
grid(
    "brain-mesh-e-glyphs",
    [T1, TDCS_1, TDCS_1, PAIR1_GEO],
    [
        s(layer="T1.nii.gz", patch=T1_FLAT),
        s(layer=1, patch=ARROWS),
        s(layer=2, patch=ARROWS_3D),
        s(layer="tdcs_pair1.geo", patch=PAIR1),
        s(cursor=FRONTAL),
        *zoom2d(0.15, GLYPH_PAN),
        *GLYPH_CAM,
    ],
    out="brain-mesh-e-glyphs-2x2",
    include=FIELD_LABELS,
)
one(
    "brain-mesh-e-glyphs-3d",
    [TDCS_1, PAIR1_GEO],
    [
        s(layer="ernie_TDCS_1_scalar.msh", patch={**ARROWS_3D, "showColorbar": True}),
        s(layer="tdcs_pair1.geo", patch=PAIR1),
        *GLYPH_CAM,
    ],
    "brain",
    include={"colorbar": True, "orientationLabels": True},
)

# 12. Long-range streamlines only (140 mm and over), coloured by length.
grid(
    "brain-tracts",
    [FA, TCK],
    [
        s(layer="fa.nii.gz", patch=FA_BG),
        s(
            layer="tracks_ifod2_200k.tck",
            patch={
                "name": "Streamline length (mm)",
                "colorMode": "streamline",
                "field": "length_mm",
                "colormap": "viridis",
                "scale": {"kind": "linear", "lo": 140, "hi": 220},
                "streamlineFilter": {"field": "length_mm", "lo": 140, "hi": None},
                "showColorbar": True,
                "slabMm": 1.5,
            },
        ),
        s(cursor=[0, -17, 8]),
        *zoom2d(BRAIN_MM, TRACT_PAN),
        *camera(**LEFT_FRONT, distance=280, target=(0, -12, 12)),
    ],
    out="brain-tracts-2x2",
    include=FIELD_LABELS,
)

# ===========================================================================
# features/
# ===========================================================================

# Every deep structure of the atlas as its own surface, each in its atlas colour, inside the faint
# cortex: lateral ventricles, thalamus, caudate, putamen, pallidum, hippocampus, amygdala (left
# and right) and the brain stem.
DEEP = [4, 43, 10, 49, 11, 50, 12, 51, 13, 52, 17, 53, 18, 54, 16]
one(
    "feat-labels-iso-deep",
    [LABELS, CENTRAL_L, CENTRAL_R],
    [
        s(layer="labeling.nii.gz", patch={"visibleLabels": DEEP, "showIn3D": False,
                                           "iso3d": {"enabled": True, "iso": 0, "color": [1, 1, 1, 1],
                                                     "opacity": 1.0, "smooth": True,
                                                     "faceMode": "both"}}),
        s(layer="lh.central.gii", patch=FAINT_CORTEX),
        s(layer="rh.central.gii", patch=FAINT_CORTEX),
        *camera(**FRONT_LEFT, distance=305, target=(0, 10, 16)),
    ],
    "features",
)

# Scalp at 0.3 and skull at 0.5 over an opaque brain, in the set's tissue colours.
one(
    "feat-mesh-translucent",
    [MESH],
    [
        s(layer="ernie.msh", patch={"colorMode": "tag", "faceMode": "both",
                                    "tagStyle": tissue_style(visible=[1, 2, 5, 7, 8],
                                                             opacity={5: 0.3, 7: 0.5, 8: 0.5})}),
        *camera(**LEFT_FRONT, distance=470, target=(5, 20, -19)),
    ],
    "features",
)

# One tissue painted by the field, another in its own colour: |E| of tDCS pair 1 (every value) on
# the grey matter, the white matter in its tissue colour, the brain cut open 20 mm left of the
# midline. `colorMode: tag` is what lets each tag choose: field or its own colour.
one(
    "feat-mesh-field",
    [TDCS_1],
    [
        s(
            layer="ernie_TDCS_1_scalar.msh",
            patch={
                "colorMode": "tag",
                "field": MAGNE,
                **with_units({**MAGNE_SCALE, "threshold": NO_THRESHOLD}, "magnE", "V/m", label="|E|"),
                "isolate": {"tags": [WM, GM], "combine": "all"},
                "tagStyle": {
                    **tissue_style(visible=[WM, GM]),
                    str(GM): {"visible": True, "opacity": 1.0, "colorMode": "field"},
                    str(1000 + GM): {"visible": True, "opacity": 1.0, "colorMode": "field"},
                    str(WM): {"visible": True, "opacity": 1.0, "colorMode": "color",
                              "color": [*TISSUE_RGB[WM], 1]},
                },
                "clip": CUT_LEFT,
                "showColorbar": True,
            },
        ),
        *camera(**LEFT_FRONT, distance=390, target=(0, 12, -5)),
    ],
    "features",
    out="feat-mesh-per-tissue-paint",
    include={"colorbar": True},
)

# The 10-20 positions (19 electrodes plus the Nz, Iz, LPA and RPA landmarks, all from the file) as
# labelled points on the head mesh's scalp, from exactly in front and 65 degrees up. The app draws
# every label, the far side's through the head (reported); with the camera in the midsagittal plane
# every name still lands on its own side. Of el 35..65, projecting the label boxes, 65 leaves the
# largest smallest gap between any two (23 px). Labels at scale 1 (12 px letters at 700 px wide),
# EEG electrodes standing on the scalp, 5 mm.
EEG1020 = "${TETRAVOX_TESTDATA}/m2m_ernie/eeg_positions/EEG10-20_Okamoto_2004.geo"
one(
    "feat-points-eeg",
    [MESH, EEG1020],
    [
        s(layer="ernie.msh", patch=SCALP_ONLY),
        s(layer="EEG10-20_Okamoto_2004.geo",
          patch={"shape": "eeg-electrode", "color": EEG_RGBA, "radiusMm": 5.0, "showLabels": True,
                 "labelScale": 1.0}),
        *camera(az=0.01, el=65, distance=470, target=(2, 15, 0)),  # az 0 is refused (orbit 0)
    ],
    "features",
    out="feat-points-eeg-3d",
    include={"orientationLabels": True},
)

report()
