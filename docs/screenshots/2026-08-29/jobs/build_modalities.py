#!/usr/bin/env python3
"""Non-brain stills for the 2026-08-29 capture set — hero, modalities, features.

    scripts/fetch-public-samples.sh                     # data/public/, ~190 MB
    export TETRAVOX_PUBLIC="$PWD/data/public"
    export TETRAVOX_APP="$PWD/node_modules/.bin/electron"
    export TETRAVOX_APP_ARGS="$PWD/packages/app"
    python3 docs/screenshots/2026-08-29/jobs/build_modalities.py [name ...]

Every job document is written next to this file with `${TETRAVOX_PUBLIC}` paths, so a committed job
runs on any checkout that has fetched the samples.

**The framing is explicit, never `reset`.** `reset` fits one axis of a pane and leaves black on the
other, and on a CT whose field of view is the scanner bore rather than the patient it leaves the body
small in the middle. So each shot names its own `mmPerPx` (the mm a pane covers, divided by its pixel
width) and its own `center`, computed from the numbers below by `pan_*` — the volume's world bounding
box and the centroid of the structure the shot is about, read off the files with nibabel, not by eye.

The pane bases, from `packages/engine/src/view/geometry.ts` (`sliceBasis`), are what make `center`
computable rather than a fiddle:

| view | screen right | screen up | `center` |
|---|---|---|---|
| axial | +X (patient right) | +Y (anterior) | `[dx, dy]` |
| coronal | +X | +Z (superior) | `[dx, dz]` |
| sagittal | −Y (posterior) | +Z | `[-dy, dz]` |

`d` is measured from the **scene bounding box centre**, which is the pane's in-plane origin (§7.5's
`planeAnchor`), not from the cursor.

**Why the single-pane shots set `1x3` and not `1x1`.** A screenshot's `view` selects a pane of the
*current layout* (`Engine.paneRect`), and a job has no way to say which slice a `1x1` shows —
`layoutCells('1x1', …)` takes the shell's active view, which only a click sets, so `1x1` is always
the axial one and `view: "sagittal"` silently photographs it. `1x3` has all three panes, and giving
a screenshot **both** `width` and `height` renders the chosen one at exactly that size, so the
output is a single pane of the shape the shot wants.
"""

from __future__ import annotations

import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SET_DIR = os.path.dirname(HERE)
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(SET_DIR)))
sys.path.insert(0, os.path.join(ROOT, "python"))

from tetravox import Job  # noqa: E402

# The Python client absolutises `Job(files=...)`, so the scene is built with the real paths and the
# **written** document is de-absolutised back to `${TETRAVOX_PUBLIC}` by `write_job` — a committed job
# that names one machine's home directory is a job nobody else can run.
PUB = os.environ.get("TETRAVOX_PUBLIC") or os.path.join(ROOT, "data", "public")
PUB_VAR = "${TETRAVOX_PUBLIC}"
# `TETRAVOX_SHOT_OUT=<dir>` renders into `<dir>/<group>/` instead of the set, so a shot is judged
# before it replaces anything (as `build_brain.py`).
OUT_ROOT = os.environ.get("TETRAVOX_SHOT_OUT") or SET_DIR
HERO = os.path.join(OUT_ROOT, "hero")
MOD = os.path.join(OUT_ROOT, "modalities")
PAGE = "#16181c"  # the website's dark page
FEAT = os.path.join(OUT_ROOT, "features")

# ------------------------------------------------------------------------------------------------
# Hounsfield windows, as `scale` on the CT layer. W/L in the radiologist's units.
BONE = {"kind": "linear", "lo": -500, "hi": 1300}  # W1800 / L400
SOFT = {"kind": "linear", "lo": -160, "hi": 240}  # W400  / L40
LUNG = {"kind": "linear", "lo": -1350, "hi": 150}  # W1500 / L-600

# ------------------------------------------------------------------------------------------------
# Geometry read off the files (nibabel: world bbox of the volume, centroid of the labelled voxels).
# `C` is the scene bounding box centre — the in-plane origin every `center` below is measured from.

AMOS_CT = f"{PUB}/amos22-ct/amos_0004_ct.nii.gz"
AMOS_CT_SEG = f"{PUB}/amos22-ct/amos_0004_seg.nii.gz"
AMOS_CT_C = (-3.9, 0.0, 1310.0)  # bbox 400 x 400 x 385 mm, 0.78 x 0.78 x 5 mm voxels
AMOS_CT_ORGANS = (7.6, -4.7, 1420.3)  # centroid of labels 1..15
AMOS_CT_LIVER = (45.0, -0.4, 1450.0)  # label 6
# The thoraco-abdominal organs, without the pelvic pair (14 bladder, 15 prostate/uterus).
ABDOMEN_ORGANS_3D = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]
# Where that set actually *looks* like it is: the aorta and IVC trail 200 mm below everything else as
# a 6 mm tube, so the bounding box of labels 1..13 is not what a camera should be pointed at.
AMOS_CT_ORGAN_MASS = (9.2, -4.1, 1396.0)

AMOS_MR = f"{PUB}/amos22-mri/amos_0555_mri.nii.gz"
AMOS_MR_SEG = f"{PUB}/amos22-mri/amos_0555_seg.nii.gz"
AMOS_MR_C = (-3.0, 0.7, 73.3)  # bbox 399 x 321 x 213 mm
AMOS_MR_ORGANS = (31.9, 9.6, 94.6)

SPINE_CT = f"{PUB}/ctspine1k/volume-covid19-A-0377_ct.nii.gz"
SPINE_CT_SEG = f"{PUB}/ctspine1k/volume-covid19-A-0377_ct_seg.nii.gz"
SPINE_CT_C = (-3.8, 0.1, -67.5)  # bbox 379 x 379 x 250 mm
SPINE_COLUMN = (1.6, -35.2, -74.4)  # centroid of the vertebra labels (T2..T11 here)

CHEST_CT = f"{PUB}/niivue-images/CT_Abdo.nii.gz"
CHEST_CT_C = (-36.7, 0.7, 9.3)  # bbox 379 x 264 x 381 mm, isotropic 1.49 mm

SPINE_MR = f"{PUB}/totalsegmentator-mr/s0375/mri.nii.gz"
SPINE_MR_SEG = f"{PUB}/totalsegmentator-mr/s0375/seg.nii.gz"
SPINE_MR_C = (13.2, -9.6, 36.6)  # 14 sagittal slices, 0.67 mm in plane
SPINE_MR_COLUMN = (11.8, -10.9, 72.4)  # label 19 `vertebrae`

PELVIS_MR = f"{PUB}/totalsegmentator-mr/s0132/mri.nii.gz"
PELVIS_MR_SEG = f"{PUB}/totalsegmentator-mr/s0132/seg.nii.gz"
PELVIS_MR_C = (-22.5, -50.9, -127.6)

BODY_MR = f"{PUB}/totalsegmentator-mr/s0175/mri.nii.gz"
BODY_MR_SEG = f"{PUB}/totalsegmentator-mr/s0175/seg.nii.gz"
BODY_MR_C = (0.6, 0.6, -328.0)  # 1077 mm of subject along Z

# A body axial or coronal is read in radiological convention (patient's right on the image's left),
# so the single axial and coronal plates use it. The app's RAD mode mirrors *every* slice pane,
# sagittal included, so the 2x2s and the sagittal plates stay neurological (anterior on the left);
# each pane's RAD / NEU badge says which.
#
# A label layer's opacity also scales its 3D surfaces (`iso3d.opacity` multiplies it), so a fill at
# 0.55 on the slices would leave the organ surfaces see-through; `solid(op)` cancels it in 3D.
def solid(op: float) -> dict:
    return {"enabled": True, "opacity": 1.0 / op, "smooth": True}


# MRI has no Hounsfield scale, so a window is per file: p2..p98 of the volume, rounded.
MR_SCALE = {"amos": (0, 340), "s0375": (0, 340), "s0132": (0, 230), "s0175": (0, 340)}


def lin(lo: float, hi: float) -> dict:
    return {"kind": "linear", "lo": lo, "hi": hi}


# ------------------------------------------------------------------------------------------------
# `center` from a world point


def pan_axial(c, p):
    return [p[0] - c[0], p[1] - c[1]]


def pan_coronal(c, p):
    return [p[0] - c[0], p[2] - c[2]]


def pan_sagittal(c, p):
    return [-(p[1] - c[1]), p[2] - c[2]]


def rad(center):
    """A pan in a radiological pane: the horizontal axis is mirrored, so is its offset."""
    return [-center[0], center[1]]


PAN = {"axial": pan_axial, "coronal": pan_coronal, "sagittal": pan_sagittal}


def frame(job, c, spec):
    """Point each pane at its own world point at its own zoom — the explicit alternative to `reset`.

    `spec` is `{view: (mmPerPx, point)}`. Per pane rather than one number for all three because the
    three planes of a body CT are not the same shape: an abdominal axial is 380 mm of patient, the
    matching sagittal is 260 mm of patient plus 60 mm of scanner table.
    """
    for v, (mm, p) in spec.items():
        job.set(view=v, mm_per_px=mm, center=PAN[v](c, p))
    return job


# The 3D camera's *target* is the scene bounding box centre, and `set` cannot move it: `reset` refits
# the whole box and `camera` only rotates. A one-frame `tween` can — `to.target` is part of a tween's
# state, and "a tween leaves the scene where it ended" — so `aim` is a move, not a capture, and its
# single throwaway frame is deleted by `run`. It is what puts a 200 mm organ block that sits 90 mm
# above the middle of a 385 mm scan in the middle of the 3D pane.
AIM = "_aim"


def aim(job, target, distance):
    job.tween(
        AIM,
        frames=1,
        gif=False,
        view="view3d",
        width=64,
        height=64,
        to={"target": list(target), "distance": distance},
    )
    return job


# Anatomical colours instead of the LUT's: organ tissue in muted reds and browns, the vessels in the
# red and blue every atlas uses, a left/right pair in one colour. Keyed by AMOS22 label id.
AMOS_COLORS = {
    1: (0.56, 0.27, 0.36),  # spleen
    2: (0.70, 0.36, 0.30),  # right kidney
    3: (0.70, 0.36, 0.30),  # left kidney
    4: (0.42, 0.58, 0.30),  # gallbladder
    5: (0.80, 0.56, 0.50),  # oesophagus
    6: (0.55, 0.22, 0.18),  # liver
    7: (0.86, 0.64, 0.58),  # stomach
    8: (0.80, 0.16, 0.16),  # aorta
    9: (0.24, 0.36, 0.72),  # inferior vena cava
    10: (0.90, 0.76, 0.46),  # pancreas
    11: (0.92, 0.62, 0.28),  # right adrenal
    12: (0.92, 0.62, 0.28),  # left adrenal
    13: (0.84, 0.66, 0.54),  # duodenum
    14: (0.86, 0.80, 0.42),  # bladder
    15: (0.70, 0.46, 0.52),  # prostate / uterus
}


BONE_COLOR = (0.90, 0.87, 0.80)
# The same colours for TotalSegmentator-MR ids, plus the skeleton in bone white.
TS_COLORS = {
    1: AMOS_COLORS[1], 2: AMOS_COLORS[2], 3: AMOS_COLORS[3], 4: AMOS_COLORS[4], 5: AMOS_COLORS[6],
    6: AMOS_COLORS[7], 7: AMOS_COLORS[10], 8: AMOS_COLORS[11], 9: AMOS_COLORS[12],
    10: (0.82, 0.70, 0.72), 11: (0.82, 0.70, 0.72),  # lungs
    12: AMOS_COLORS[5], 13: (0.86, 0.68, 0.60), 14: AMOS_COLORS[13], 15: (0.80, 0.62, 0.52),
    16: AMOS_COLORS[14], 17: AMOS_COLORS[15],
    18: BONE_COLOR, 19: BONE_COLOR, 20: (0.66, 0.74, 0.78), 21: (0.95, 0.88, 0.55),  # cord
    22: (0.66, 0.20, 0.20),  # heart
    23: AMOS_COLORS[8], 24: AMOS_COLORS[9], 25: (0.36, 0.44, 0.76),
    26: AMOS_COLORS[8], 27: AMOS_COLORS[8], 28: AMOS_COLORS[9], 29: AMOS_COLORS[9],
    30: BONE_COLOR, 31: BONE_COLOR, 32: BONE_COLOR, 33: BONE_COLOR, 34: BONE_COLOR, 35: BONE_COLOR,
    36: BONE_COLOR, 37: BONE_COLOR, 38: BONE_COLOR, 39: BONE_COLOR,
    **{i: (0.62, 0.30, 0.28) for i in range(40, 50)},  # muscles
    50: (0.85, 0.78, 0.74),  # brain
}


def colors(table):
    return {str(k): [*v, 1.0] for k, v in table.items()}


TURN = "_turn"


def turn(job, az, el, target, distance):
    """A three-quarter 3D camera: from the front (`A`), `el` degrees up, `az` degrees round to the
    patient's left. Presets are only the six axis views and `set` cannot rotate; two one-frame
    orbit tweens can (about x for the tilt, then about z, which keeps the tilt)."""
    job.set(view="view3d", camera="A")
    tw = dict(frames=1, gif=False, view="view3d", width=64, height=64)
    if el:
        job.tween(TURN, orbit={"degrees": el, "axis": "x"}, **tw)
    job.tween(
        TURN + "b", to={"target": list(target), "distance": distance},
        **({"orbit": {"degrees": az, "axis": "z"}} if az else {}), **tw,
    )
    return job


def write_job(name, job):
    """The document as committed: real paths swapped back for `${TETRAVOX_PUBLIC}`."""
    text = job.to_json()
    text = text.replace(os.path.realpath(PUB), PUB_VAR).replace(PUB, PUB_VAR)
    with open(os.path.join(HERE, f"{name}.json"), "w") as fh:
        fh.write(text if text.endswith("\n") else text + "\n")


def run(name, job, out_dir):
    write_job(name, job)
    os.makedirs(out_dir, exist_ok=True)
    r = job.run(out_dir)
    for stray in (f"{AIM}-0000.png", f"{TURN}-0000.png", f"{TURN}b-0000.png", "job-result.json"):
        path = os.path.join(out_dir, stray)
        if os.path.exists(path):
            os.remove(path)
    for w in r.warnings:
        print("   warn:", w)
    r.raise_for_status()
    # A 3D-only plate is rendered on `transparent` and laid on the website's page colour, so the
    # anatomy sits on the page with no box around it (the app has no job key for its 3D background).
    for f in r.files:
        base = os.path.basename(f)
        if os.path.exists(f) and base.endswith(".png") and ("-3d" in base or "isosurface" in base):
            subprocess.run(["magick", f, "-background", PAGE, "-alpha", "remove", "-alpha", "off", f], check=True)
    print(f"[ok] {name}: {len(r.files)} files -> {os.path.relpath(out_dir, ROOT)}")


# ================================================================================================
# Sizes. A shot is rendered from a window half its output size (`HALF`), because the panes' text —
# corner info, orientation letters, the RAD / NEU badge — is drawn at the window's scale: a 1400 px
# plate from a 700 px window carries text twice the size, which is what survives the website's
# 760 px column. `mm_per_px` is per output pixel, so it does not change with the window.
# ================================================================================================

GRID = (700, 450)  # 2x2 plates, output 1400 x 900
GRID_OUT = dict(width=1400, height=900)


def vertebra_colors(ids):
    """Bone tones by region (cervical grey-blue, thoracic sand, lumbar sage), neighbours alternating
    light and dark so each vertebra reads on its own without turning the column into a rainbow."""
    tones = {
        "C": ((0.74, 0.79, 0.86), (0.52, 0.58, 0.70)),
        "T": ((0.93, 0.85, 0.68), (0.70, 0.58, 0.40)),
        "L": ((0.78, 0.85, 0.72), (0.54, 0.64, 0.48)),
    }
    out = {}
    for i in ids:
        region = "C" if i <= 7 else "T" if i <= 19 else "L"
        out[i] = tones[region][i % 2]
    return out


SPINE_COLORS = vertebra_colors(range(1, 26))


# ================================================================================================
# 1. AMOS22 CT 0004 — the abdomen. Hero 2x2, the soft-window pane, the labels, the organ surfaces.
# ================================================================================================
#
# 15 organs, 5 mm slices. The 2x2 is framed on the organ block rather than on the volume: the CT's
# field of view is 400 mm of scanner bore around a 330 mm patient, and half of `reset` is table.
# 5 mm slices make the organ surfaces terraced, so the 3D pane looks from a little way off and only a
# little above; the near, isotropic organ surfaces come from TotalSegmentator-MR (section 6).


def abdomen_ct():
    j = Job(files=[AMOS_CT, AMOS_CT_SEG], window=GRID)
    j.set(layer="amos_0004_ct.nii.gz", patch={"scale": SOFT, "showIn3D": False})
    j.set(
        layer="amos_0004_seg.nii.gz",
        patch={
            "labelMode": "fill",
            "opacity": 0.5,
            "interpolation": "nearest",
            "labelColors": colors(AMOS_COLORS),
        },
    )
    j.set(layout="2x2", cursor=AMOS_CT_ORGANS, radiological=False)
    j.set(annotations={"crosshair": True, "colorbar": False, "scaleBar": False})
    frame(
        j,
        AMOS_CT_C,
        {
            "axial": (0.50, (7.6, 5.0, 1420.3)),
            "coronal": (0.60, (7.6, -4.7, 1380.0)),
            # Sagittal is narrowed and moved anteriorly to keep the scanner table (y ~ -155, the
            # white arc under the patient in the axial pane) out of the frame.
            "sagittal": (0.48, (7.6, 30.0, 1400.0)),
        },
    )
    j.set(
        layer="amos_0004_seg.nii.gz",
        patch={
            # Bladder and prostate (14, 15) sit 240 mm below the rest of the set, so a 3D pane that
            # frames all fifteen frames mostly empty pelvis. They are absent from the slices these
            # shots show, so narrowing costs nothing on screen.
            "visibleLabels": ABDOMEN_ORGANS_3D,
            "showIn3D": True,
            "iso3d": solid(0.5),
        },
    )
    turn(j, 30, 8, AMOS_CT_ORGAN_MASS, 380)
    j.screenshot("hero-abdomen-ct-2x2", view="grid", **GRID_OUT, crosshair=True, colorbar=False)
    run("hero-abdomen-ct", j, HERO)


def abdomen_ct_panes():
    j = Job(files=[AMOS_CT, AMOS_CT_SEG], window=(500, 350))
    j.set(layer="amos_0004_ct.nii.gz", patch={"scale": SOFT, "showIn3D": False})
    j.set(layer="amos_0004_seg.nii.gz", patch={"visible": False})
    j.set(layout="1x3", cursor=AMOS_CT_ORGANS, radiological=True)
    j.set(annotations={"crosshair": False, "colorbar": False, "scaleBar": False})
    # 270 x 189 mm around a 252 x 154 mm patient, the scanner table (y = -155) outside the frame.
    j.set(view="axial", mm_per_px=0.40, center=rad(pan_axial(AMOS_CT_C, (7.6, -8.0, 1420.3))))
    j.screenshot("mod-abdomen-ct-soft-axial", view="axial", width=900, height=630, colorbar=False)
    j.set(
        layer="amos_0004_seg.nii.gz",
        patch={
            "visible": True,
            "labelMode": "outline",
            "outlineWidthPx": 3,
            "opacity": 1.0,
            "interpolation": "nearest",
            "labelColors": colors(AMOS_COLORS),
        },
    )
    j.screenshot("mod-abdomen-ct-labels-axial", view="axial", width=900, height=630, colorbar=False)
    j.set(
        layer="amos_0004_seg.nii.gz",
        patch={
            "visibleLabels": ABDOMEN_ORGANS_3D,
            "showIn3D": True,
            "iso3d": {"enabled": True, "opacity": 1.0, "smooth": True},
        },
    )
    j.set(layout="3d-only", radiological=False)
    turn(j, 30, 6, AMOS_CT_ORGAN_MASS, 420)
    j.screenshot(
        "mod-abdomen-ct-labels-3d", view="view3d", width=900, height=760, colorbar=False,
        background="transparent",
    )
    run("mod-abdomen-ct", j, MOD)


# ================================================================================================
# 2. CTSpine1K A-0377 — the spine. Hero 2x2, the bone-window sagittal, the labels, the surfaces.
# ================================================================================================


def spine_ct():
    j = Job(files=[SPINE_CT, SPINE_CT_SEG], window=GRID)
    j.set(layer="volume-covid19-A-0377_ct.nii.gz", patch={"scale": BONE, "showIn3D": False})
    j.set(
        layer="volume-covid19-A-0377_ct_seg.nii.gz",
        patch={
            "labelMode": "fill",
            "opacity": 0.6,
            "interpolation": "nearest",
            "labelColors": colors(SPINE_COLORS),
        },
    )
    j.set(layout="2x2", cursor=SPINE_COLUMN, radiological=False)
    j.set(annotations={"crosshair": True, "colorbar": False, "scaleBar": False})
    frame(
        j,
        SPINE_CT_C,
        {
            "axial": (0.60, (1.6, -10.0, -74.4)),
            "coronal": (0.60, (1.6, -35.2, -70.0)),
            "sagittal": (0.45, (1.6, -15.0, -70.0)),
        },
    )
    j.set(
        layer="volume-covid19-A-0377_ct_seg.nii.gz",
        patch={"showIn3D": True, "iso3d": solid(0.6)},
    )
    turn(j, 40, 8, SPINE_COLUMN, 400)
    j.screenshot("hero-spine-ct-2x2", view="grid", **GRID_OUT, crosshair=True, colorbar=False)
    run("hero-spine-ct", j, HERO)


def spine_ct_panes():
    j = Job(files=[SPINE_CT, SPINE_CT_SEG], window=(380, 450))
    j.set(layer="volume-covid19-A-0377_ct.nii.gz", patch={"scale": BONE, "showIn3D": False})
    j.set(layer="volume-covid19-A-0377_ct_seg.nii.gz", patch={"visible": False})
    j.set(layout="1x3", cursor=SPINE_COLUMN, radiological=False)
    j.set(annotations={"crosshair": False, "colorbar": False, "scaleBar": True})
    j.set(view="sagittal", mm_per_px=0.38, center=pan_sagittal(SPINE_CT_C, (1.6, -28.0, -70.0)))
    j.screenshot("mod-spine-ct-sagittal", view="sagittal", width=760, height=900, scale_bar=True, colorbar=False)
    j.set(
        layer="volume-covid19-A-0377_ct_seg.nii.gz",
        patch={
            "visible": True,
            "labelMode": "both",
            "outlineWidthPx": 2,
            "opacity": 0.6,
            "interpolation": "nearest",
            "labelColors": colors(SPINE_COLORS),
        },
    )
    j.screenshot("mod-spine-ct-labels-sagittal", view="sagittal", width=760, height=900, scale_bar=True, colorbar=False)
    j.set(
        layer="volume-covid19-A-0377_ct_seg.nii.gz",
        patch={"showIn3D": True, "iso3d": solid(0.6)},
    )
    j.set(layout="3d-only")
    turn(j, 55, 10, SPINE_COLUMN, 470)
    j.screenshot(
        "mod-spine-ct-labels-3d", view="view3d", width=760, height=900, colorbar=False,
        background="transparent",
    )
    run("mod-spine-ct", j, MOD)


# ================================================================================================
# 3. niivue CT_Abdo — the chest, in a lung window. Overview and the lung bases.
# ================================================================================================


def chest_ct():
    j = Job(files=[CHEST_CT], window=GRID)
    # The 3D pane is the body surface, not the three slice planes: a plane seen face-on in the 3D
    # pane only repeats the 2D one next to it. -300 HU is the fat/air boundary, so the surface is
    # the skin — `iso3d` on a scalar volume is a level, not a region.
    j.set(
        layer="CT_Abdo.nii.gz",
        patch={
            "scale": LUNG,
            "showIn3D": False,
            "iso3d": {
                "enabled": True,
                "iso": -300,
                "color": [0.82, 0.72, 0.64, 1],
                "opacity": 1.0,
                "smooth": True,
                "faceMode": "cull",
            },
        },
    )
    # The sagittal cuts through the left lung; at the bbox centre it is all mediastinum.
    j.set(layout="2x2", cursor=(40.0, -20.0, 60.0), radiological=False)
    j.set(annotations={"crosshair": True, "colorbar": False, "scaleBar": False})
    frame(
        j,
        CHEST_CT_C,
        {
            "axial": (0.62, (-36.7, -10.0, 30.0)),
            "coronal": (0.62, (-36.7, -10.0, 30.0)),
            "sagittal": (0.52, (-36.7, -10.0, 30.0)),
        },
    )
    turn(j, 30, 10, (-36.7, -10.0, 30.0), 950)
    j.screenshot("mod-chest-ct-lung-2x2", view="grid", **GRID_OUT, crosshair=True, colorbar=False)
    run("mod-chest-ct-lung", j, MOD)


# ================================================================================================
# 4. AMOS22 MRI 0555 — the same 15 organs on a T1-weighted abdomen MRI.
# ================================================================================================


def abdomen_mri_labels():
    lo, hi = MR_SCALE["amos"]
    j = Job(files=[AMOS_MR, AMOS_MR_SEG], window=GRID)
    j.set(layer="amos_0555_mri.nii.gz", patch={"scale": lin(lo, hi), "showIn3D": False})
    j.set(
        layer="amos_0555_seg.nii.gz",
        patch={
            "labelMode": "fill",
            "opacity": 0.5,
            "interpolation": "nearest",
            "labelColors": colors(AMOS_COLORS),
        },
    )
    j.set(layout="2x2", cursor=AMOS_MR_ORGANS, radiological=False)
    j.set(annotations={"crosshair": True, "colorbar": False, "scaleBar": False})
    frame(
        j,
        AMOS_MR_C,
        {
            "axial": (0.65, AMOS_MR_ORGANS),
            "coronal": (0.65, AMOS_MR_ORGANS),
            "sagittal": (0.45, (31.9, 0.0, 80.0)),
        },
    )
    j.set(layer="amos_0555_seg.nii.gz", patch={"showIn3D": True, "iso3d": solid(0.5)})
    turn(j, 30, 8, AMOS_MR_ORGANS, 420)
    j.screenshot("mod-abdomen-mri-labels-2x2", view="grid", **GRID_OUT, crosshair=True, colorbar=False)
    run("mod-abdomen-mri-labels", j, MOD)


# ================================================================================================
# 5. TotalSegmentator-MR — lumbar spine MRI, the pelvis, and a whole body.
# ================================================================================================


def spine_mri():
    lo, hi = MR_SCALE["s0375"]
    j = Job(files=[SPINE_MR, SPINE_MR_SEG], window=(380, 440))
    j.set(layer="s0375/mri.nii.gz", patch={"scale": lin(lo, hi), "showIn3D": False})
    j.set(layer="s0375/seg.nii.gz", patch={"visible": False})
    j.set(layout="1x3", cursor=SPINE_MR_COLUMN, radiological=False)
    j.set(annotations={"crosshair": False, "colorbar": False, "scaleBar": True})
    j.set(view="sagittal", mm_per_px=0.34, center=pan_sagittal(SPINE_MR_C, (11.8, -10.9, 36.6)))
    j.screenshot("mod-spine-mri-sagittal", view="sagittal", width=760, height=900, scale_bar=True, colorbar=False)
    j.set(
        layer="s0375/seg.nii.gz",
        patch={
            "visible": True,
            "labelMode": "fill",
            "opacity": 0.5,
            "interpolation": "nearest",
            "labelColors": colors(TS_COLORS),
        },
    )
    j.screenshot("mod-spine-mri-labels-sagittal", view="sagittal", width=760, height=900, scale_bar=True, colorbar=False)
    run("mod-spine-mri", j, MOD)


# The pelvis shot is the hips, the sacrum and the gluteal/iliopsoas muscles — the whole 26-structure
# set at once is a ball of colour, so the surfaces are narrowed with `visibleLabels` (which is what
# `iso3dLabels` reads). The gluteal muscles wrap and hide the rest, so of the muscles only iliopsoas
# stays; muscle is one colour and bone another, so it reads as anatomy.
PELVIS_LABELS = [16, 18, 19, 20, 26, 27, 28, 29, 36, 37, 38, 39, 48, 49]


def pelvis_mri():
    j = Job(files=[PELVIS_MR, PELVIS_MR_SEG], window=(450, 405))
    j.set(layer="s0132/mri.nii.gz", patch={"visible": False, "showIn3D": False})
    j.set(
        layer="s0132/seg.nii.gz",
        patch={
            "visibleLabels": PELVIS_LABELS,
            "showIn3D": True,
            "interpolation": "nearest",
            "labelColors": colors(TS_COLORS),
            "iso3d": {"enabled": True, "opacity": 1.0, "smooth": True},
        },
    )
    j.set(layout="3d-only", cursor=PELVIS_MR_C)
    j.set(annotations={"crosshair": False, "colorbar": False, "scaleBar": False})
    turn(j, 30, 12, (-22.5, -50.9, -120.0), 520)
    j.screenshot(
        "mod-pelvis-mri-labels-3d", view="view3d", width=900, height=810, colorbar=False,
        background="transparent",
    )
    run("mod-pelvis-mri", j, MOD)


def wholebody_mri():
    lo, hi = MR_SCALE["s0175"]
    j = Job(files=[BODY_MR, BODY_MR_SEG], window=(310, 700))
    j.set(layer="s0175/mri.nii.gz", patch={"scale": lin(lo, hi), "showIn3D": False})
    j.set(
        layer="s0175/seg.nii.gz",
        patch={
            "labelMode": "fill",
            "opacity": 0.45,
            "interpolation": "nearest",
            "labelColors": colors(TS_COLORS),
        },
    )
    j.set(layout="1x3", cursor=(0.0, -15.0, -330.0), radiological=True)
    j.set(annotations={"crosshair": False, "colorbar": False, "scaleBar": True})
    j.set(view="coronal", mm_per_px=0.76, center=rad(pan_coronal(BODY_MR_C, (0.0, 0.0, -337.0))))
    j.screenshot("mod-wholebody-mri-coronal", view="coronal", width=620, height=1400, scale_bar=True, colorbar=False)
    run("mod-wholebody-mri", j, MOD)


# ================================================================================================
# 6. TotalSegmentator-MR s0187 — the torso's organs as surfaces, at 1.4 mm in every direction.
# ================================================================================================
#
# The guide's isosurface figure. AMOS22's 5 mm slices terrace every organ; this subject is close to
# isotropic, so the same marching cubes give organs that look like organs. The skeleton and the
# vessels are kept as landmarks; the bowel, lungs and muscles are left out because they cover the rest.

TORSO_MR = f"{PUB}/totalsegmentator-mr/s0187/mri.nii.gz"
TORSO_MR_SEG = f"{PUB}/totalsegmentator-mr/s0187/seg.nii.gz"
TORSO_LABELS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 14, 18, 19, 20, 22, 23, 24, 25, 26, 27, 28, 29, 38, 39]
TORSO_C = (0.0, 0.0, -20.0)  # between the heart and the hips, read off the label box


def abdomen_organs_iso():
    j = Job(files=[TORSO_MR, TORSO_MR_SEG], window=(450, 450))
    j.set(layer="s0187/mri.nii.gz", patch={"visible": False, "showIn3D": False})
    j.set(
        layer="s0187/seg.nii.gz",
        patch={
            "visibleLabels": TORSO_LABELS,
            "showIn3D": True,
            "interpolation": "nearest",
            "labelColors": colors(TS_COLORS),
            "iso3d": {"enabled": True, "opacity": 1.0, "smooth": True},
        },
    )
    j.set(layout="3d-only", cursor=TORSO_C)
    j.set(annotations={"crosshair": False, "colorbar": False, "scaleBar": False})
    turn(j, 30, 12, TORSO_C, 720)
    j.screenshot(
        "feat-isosurface-organs-abdomen", view="view3d", width=900, height=900, colorbar=False,
        background="transparent",
    )
    run("feat-isosurface-organs-abdomen", j, FEAT)


SHOTS = {
    "hero-abdomen-ct": abdomen_ct,
    "hero-spine-ct": spine_ct,
    "mod-abdomen-ct": abdomen_ct_panes,
    "feat-isosurface-organs-abdomen": abdomen_organs_iso,
    "mod-spine-ct": spine_ct_panes,
    "mod-chest-ct-lung": chest_ct,
    "mod-abdomen-mri-labels": abdomen_mri_labels,
    "mod-spine-mri": spine_mri,
    "mod-pelvis-mri": pelvis_mri,
    "mod-wholebody-mri": wholebody_mri,
}


if __name__ == "__main__":
    names = sys.argv[1:] or list(SHOTS)
    for n in names:
        if n not in SHOTS:
            sys.exit(f"unknown shot {n!r}; one of {', '.join(SHOTS)}")
    for n in names:
        SHOTS[n]()
