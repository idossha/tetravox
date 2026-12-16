#!/usr/bin/env python3
"""Builds the home page's scan-to-field series, `home/story-1-scan.png` .. `story-5-field.png`.

One head, one camera, one framing, so the page can cross-fade between the five as the reader
scrolls: the T1, the tissues segmented from it, the tetrahedral mesh built from them, the electrodes
of the left-insula TI montage on the scalp, and the field that montage puts in the cortex.

    export TETRAVOX_DATA=$PWD/data/ernie
    export TETRAVOX_TESTDATA=~/datasets/000/derivatives/SimNIBS/sub-ernie
    export TETRAVOX_APP="$PWD/node_modules/.bin/electron"
    export TETRAVOX_APP_ARGS="$PWD/packages/app"
    python3 docs/screenshots/2026-08-29/jobs/build_home.py

The scan frame shows one sagittal plane and nothing else. A plane in 3D is a square centred on the
cursor, half the largest dataset's diagonal across, and the engine shows a volume's three planes
together; so the frame reads a padded copy of the T1 (`story_t1()`, written to a cache, named to
the job as `${TETRAVOX_STORY_T1}`): one empty voxel layer below and behind the head holds the axial
and coronal planes, which then show only background and vanish, and 90 empty mm either side in x
make the square large enough that the sagittal plane, centred on that corner, still reaches the
top and the front. Nothing in the head moves: the copy's affine keeps every voxel where it was.

All five come from one job (`jobs/home-story.json`) that sets the same camera before each, so
the framing cannot drift between them. Each frame is captured on a transparent background and laid on the page colour
(`#16181c`) here, so the page and the picture are the same colour to the byte.
`TETRAVOX_SHOT_OUT=<dir>` renders into `<dir>/home/` instead of the set.
"""
import os
import tempfile

import nibabel as nib
import numpy as np

from shotlib import (
    PAIR_RGB,
    SCALP,
    CORTEX_GREY,
    T1_WINDOW,
    TDCS_1,
    TI_CENTRAL,
    TISSUE_RGB,
    PAIR_CENTRES,
    camera,
    field_style,
    points_geo,
    job,
    onto_page,
    report,
    run,
    s,
    shot,
    tissue_style,
)

SIZE = (1600, 1500)
WINDOW = (400, 375)  # rendered at 4x, so the RAD/NEU mark is legible on a 760 px wide page
X_CUT = -20.0  # the sagittal cut, mm: through the left hemisphere, clear of the midline's CSF
PAD_X = 90  # voxels (1 mm) of background either side in x; see the module docstring


def story_t1():
    """The padded T1 (module docstring); returns the cursor that puts two planes in the padding."""
    src = nib.load(os.path.join(os.environ["TETRAVOX_DATA"], "m2m_ernie", "T1.nii.gz"))
    # Voxel axes of ernie's T1: i runs anterior -> posterior, j inferior -> superior, k left -> right.
    assert np.allclose(src.affine[:3, :3], [[0, 0, 1], [-1, 0, 0], [0, 1, 0]]), src.affine
    data = np.asanyarray(src.dataobj, dtype=np.float32)
    data = np.pad(data, ((0, 1), (1, 0), (PAD_X, PAD_X)))  # behind, below, both sides
    affine = src.affine.copy()
    affine[:3, 3] -= affine[:3, :3] @ [0, 1, PAD_X]  # the prepended voxels sit before the old origin
    out = os.path.join(tempfile.gettempdir(), "tetravox-shots", "T1_story.nii.gz")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    img = nib.Nifti1Image(data, affine)
    img.set_qform(affine, 2)
    img.set_sform(affine, 2)
    nib.save(img, out)
    os.environ["TETRAVOX_STORY_T1"] = out
    back, bottom = (affine @ [data.shape[0] - 1, 0, 0, 1])[1], (affine @ [0, 0, 0, 1])[2]
    return [X_CUT, float(back), float(bottom)]


SCAN_CURSOR = story_t1()
STORY_T1 = "${TETRAVOX_STORY_T1}"
# Left-anterior three-quarter view, 14 degrees up: the face says which way is front, the ear which
# side, and the left-insula hot spot faces the camera. Target and distance frame the bust
# (measured by `lint_plates.py`'s fill and centring numbers on these five frames).
CAM = dict(az=58, el=14, distance=470, target=(5, 20, -19))

# The field: TI_max over both central surfaces (V/m): p50 0.035, p90 0.0645, p99.9 0.117. Shown
# above p90; the colour scale starts at p50 so the faintest colour shown is already purple.
TI_FIELD = field_style(lo=0.035, threshold=0.0645, hi=0.117)

KEEP_RIGHT = {"plane": {"normal": [1, 0, 0], "offset": -X_CUT}, "enabled": True}


def clip(*planes):
    return {"planes": list(planes), "caps": True, "capColorMode": "inherit"}


# The four electrodes as EEG electrodes standing on the scalp, in their pair's colour. The meshes' own
# electrode discs, and the flat stimulation electrode, are too thin for this camera: one of pair 1
# stands edge-on at the silhouette, where only a solid with some height still reads. Real size: 10 mm
# across, 6 mm tall.
ELECTRODE_MM = 5.0
PAIRS = [points_geo(f"story_pair{n + 1}", PAIR_CENTRES[n]) for n in (0, 1)]
NETS = [f"story_pair{n + 1}.geo" for n in (0, 1)]


HEAD = "ernie_TDCS_1_scalar.msh"
# The central surfaces open as surface layers, loaded twice: grey underneath, the field over it.
GREY, FIELD = 2, 3
NO_CHROME = {
    "colorbar": False,
    "orientationLabels": False,
    "cornerInfo": False,
    "crosshair": False,
    "scaleBar": False,
    "orientationCube": False,
}


def frame(out, include=None):
    # The camera is set again for every frame, so nothing a layer change does to it can drift one
    # frame away from the others.
    return [
        *camera(**CAM),
        shot(out, view="view3d", width=SIZE[0], height=SIZE[1], background="transparent",
             include=include or NO_CHROME),
    ]


actions = [
    s(layout="3d-only"),
    # The scan: the T1's sagittal plane where the next two frames cut the mesh.
    s(layer="T1_story.nii.gz", patch={"showIn3D": True, "showColorbar": False, **T1_WINDOW}),
    s(cursor=SCAN_CURSOR),
    s(layer=HEAD, patch={"visible": False}),
    *(s(layer=b, patch={"visible": False}) for b in NETS),
    s(layer=GREY, patch={"visible": False}),
    s(layer=FIELD, patch={"visible": False}),
    *frame("story-1-scan"),
    # The tissues: the head mesh cut where the slice was, each tissue in the set's colour.
    s(layer="T1_story.nii.gz", patch={"visible": False}),
    s(
        layer=HEAD,
        patch={
            "visible": True,
            "colorMode": "tag",
            "tagStyle": tissue_style(),
            "faceMode": "both",
            "clip": clip(KEEP_RIGHT),
            "showColorbar": False,
        },
    ),
    *frame("story-2-tissues"),
    # The mesh: the same cut with every element's edges drawn, faceted.
    s(
        layer=HEAD,
        patch={
            "edges": {"surface": True, "caps": True},
            "edgeColor": [0.08, 0.08, 0.10, 0.45],
            "edgeWidthPx": 0.5,  # x4: a 2 px line
            "flatShading": True,
        },
    ),
    *frame("story-3-mesh"),
    # The electrodes: the whole head again, with both pairs of the montage.
    s(
        layer=HEAD,
        patch={
            "edges": {"surface": False, "caps": False},
            "flatShading": False,
            "clip": clip(),
            "tagStyle": tissue_style(),
        },
    ),
    *(
        s(layer=b, patch={"visible": True, "shape": "eeg-electrode", "color": [*rgb, 1],
                          "radiusMm": ELECTRODE_MM, "showLabels": False})
        for b, rgb in zip(NETS, PAIR_RGB)
    ),
    *frame("story-4-electrodes"),
    # The field: the head a faint shell holding the electrodes, TI_max on the cortex inside it.
    # At 8 % the shell darkens the field evenly (CIELAB dE over it: mean 4.3, max 7.5) and keeps
    # frame 4's outline (IoU 0.999); 10 % and 12 % cost a mean 5.5 and 6.6.
    s(
        layer=HEAD,
        patch={
            "tagStyle": tissue_style(visible=[SCALP], opacity={SCALP: 0.08}),
        },
    ),
    s(layer=GREY, patch={"visible": True, "colorMode": "solid", "solidColor": CORTEX_GREY}),
    s(
        layer=FIELD,
        patch={
            "visible": True,
            "name": "TI_max (V/m)",
            "colorMode": "overlay",
            "overlay": {"name": "TI_max", "component": "mag"},
            **TI_FIELD,
            "showColorbar": False,  # a surface overlay has no unit to print; the page says V/m
        },
    ),
    *frame("story-5-field"),
]

pngs = run(
    "home-story",
    job([STORY_T1, TDCS_1, TI_CENTRAL, TI_CENTRAL, *PAIRS], actions=actions, window=WINDOW),
    "home",
)

onto_page(pngs)

report()
