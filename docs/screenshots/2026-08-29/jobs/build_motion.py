#!/usr/bin/env python3
"""The motion clips of the 2026-08-29 capture set — an MP4, a WebM and a poster for each.

    scripts/fetch-data.sh && scripts/fetch-public-samples.sh
    export TETRAVOX_DATA="$PWD/data/ernie" TETRAVOX_PUBLIC="$PWD/data/public"
    export TETRAVOX_TRACT_DATA=~/datasets/000   # orbit-tracts only
    export TETRAVOX_TESTDATA=~/datasets/000/derivatives/SimNIBS/sub-ernie   # field-threshold-rise only
    export TETRAVOX_APP="$PWD/node_modules/.bin/electron"
    export TETRAVOX_APP_ARGS="$PWD/packages/app"
    python3 docs/screenshots/2026-08-29/jobs/build_motion.py [name ...]

Five clips, 800 px square, 7–8 s loops. The job writes PNG frames (3D ones transparent); this
script lays them on the page colour `#16181c` (slices stay on black), encodes an H.264 MP4 and a VP9
WebM, keeps frame 0 as `<name>.png` for the poster, and deletes the frames. Only the two clips the
docs show as GIFs (`GIF_KEPT`) also get a GIF. Set `TETRAVOX_SHOT_OUT` to write into another folder.

**Every clip has to loop.** An `orbit` already does — its last frame stops one step short of the
full turn, so frame *n* − 1 and frame 0 are one step apart like every other pair. A sweep and a
tween do not: they end at the far end and the GIF snaps back. So each of those is written as a
**there-and-back**, two actions sharing one `out` through `sequence: "start"` / `"end"`, with the
return leg starting and ending one step inside the outward one — otherwise the turn holds a
duplicate frame at each end, which reads as a stutter rather than a stop. `pingpong_*` below does
that arithmetic once.
"""

from __future__ import annotations

import glob
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SET_DIR = os.path.dirname(HERE)
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(SET_DIR)))
sys.path.insert(0, os.path.join(ROOT, "python"))

from tetravox import Job  # noqa: E402
from build_modalities import AMOS_COLORS, SPINE_COLORS, colors  # noqa: E402  organ tones
from build_modalities import turn as TURN  # noqa: E402  three-quarter 3D camera

# The client absolutises `Job(files=…)`, so a scene is built with real paths and the **written**
# document is put back to `${TETRAVOX_DATA}` / `${TETRAVOX_PUBLIC}` by `write_job`.
DATA = os.environ.get("TETRAVOX_DATA") or os.path.join(ROOT, "data", "ernie")
PUB = os.environ.get("TETRAVOX_PUBLIC") or os.path.join(ROOT, "data", "public")
TRACT = os.environ.get("TETRAVOX_TRACT_DATA") or os.path.expanduser("~/datasets/000")
VARS = [(PUB, "${TETRAVOX_PUBLIC}"), (DATA, "${TETRAVOX_DATA}"), (TRACT, "${TETRAVOX_TRACT_DATA}")]
OUT = os.path.join(os.environ.get("TETRAVOX_SHOT_OUT") or SET_DIR, "motion")
TESTDATA = os.environ.get("TETRAVOX_TESTDATA") or os.path.expanduser(
    "~/datasets/000/derivatives/SimNIBS/sub-ernie"
)
VARS.insert(0, (TESTDATA, "${TETRAVOX_TESTDATA}"))

WIDTH = 800
WINDOW = (400, 400)  # half the output: in-picture text at twice the size
FPS = 12
PAGE = "#16181c"
MAX_CLIP = 1_500_000  # bytes, per MP4 / WebM
GIF_KEPT = {"orbit-spine-vertebrae", "sweep-axial-t1-atlas"}  # docs/AUTOMATION.md shows these

# ------------------------------------------------------------------------------------------------
# Scene files and the numbers read off them (nibabel / the mesh's `.msh.opt`).

T1 = f"{DATA}/m2m_ernie/T1.nii.gz"
LABELS = f"{DATA}/m2m_ernie/segmentation/labeling.nii.gz"
ERNIE_MESH = f"{DATA}/m2m_ernie/ernie.msh"
FIELD_VOLUME = f"{DATA}/Simulations/Thalamus/TI/niftis/grey_Thalamus_TI_subject_TI_max.nii.gz"
GREY_MESH = f"{DATA}/Simulations/Thalamus/TI/mesh/grey_Thalamus_TI.msh"
# MRtrix iFOD2, 200,000 streamlines, sub-CHN (QSIPrep ACPC); the brain's centre in that frame.
TCK = f"{TRACT}/derivatives/ti-toolbox/tract_validation/mrtrix_ref/tracks_ifod2_200k.tck"
TCK_C = (0.0, -17.0, 8.0)
FIELD_LAYER = "grey_Thalamus_TI_subject_TI_max.nii.gz"
# The L_Insula TI field on the smoothed central surface; its node field over the cortex:
# p50 0.035, p95 0.076 V/m (the window shot's surface and colours).
CENTRAL = f"{TESTDATA}/Simulations/L_Insula/TI/mesh/surfaces/L_Insula_TI_central.msh"
CENTRAL_P50, CENTRAL_P95 = 0.035, 0.076
# The centre of the grey-matter field volume's non-zero box — the brain, not the T1's box, which
# reaches 143 mm below it into the neck.
BRAIN_C = (2.3, 11.2, 15.9)

# T1's world bounding box centre — the in-plane origin `center` is measured from (§7.5 planeAnchor).
T1_C = (3.8, 26.7, -16.1)

# The grey-matter TI volume over its 702,214 non-zero voxels:
#   p50 0.0810  p90 0.1121  p97 0.1325  p99 0.1529  p99.9 0.1903  max 0.4043 V/m
FIELD_P50, FIELD_P97, FIELD_P999 = 0.0810, 0.1325, 0.1903

# The 41 intracranial ids of `labeling_LUT.txt`. Outlining *every* label draws the scalp, the skull
# and the eyes over the whole pane — a wash, not an atlas.
INTRACRANIAL = [
    2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14, 15, 16, 17, 18, 24, 26, 28, 29, 30, 31,
    41, 42, 43, 44, 46, 47, 49, 50, 51, 52, 53, 54, 58, 60, 62, 63, 72, 77, 80, 85,
]

# Tissue tags of `ernie.msh`, named by its `.msh.opt` (the mesh has no `$PhysicalNames`).
WM, GM, CSF, SCALP, COMPACT_BONE, SPONGY_BONE = 1001, 1002, 1003, 1005, 1007, 1008

AMOS_CT = f"{PUB}/amos22-ct/amos_0004_ct.nii.gz"
AMOS_CT_SEG = f"{PUB}/amos22-ct/amos_0004_seg.nii.gz"
AMOS_CT_C = (-3.9, 0.0, 1310.0)
AMOS_ORGANS_3D = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]
AMOS_ORGAN_MASS = (9.2, -4.1, 1396.0)

SPINE_CT = f"{PUB}/ctspine1k/volume-covid19-A-0377_ct.nii.gz"
SPINE_CT_SEG = f"{PUB}/ctspine1k/volume-covid19-A-0377_ct_seg.nii.gz"
SPINE_COLUMN = (1.6, -35.2, -74.4)


BONE = {"kind": "linear", "lo": -500, "hi": 1300}  # W1800 / L400
T1_SCALE = {"kind": "linear", "lo": 1500, "hi": 24800}  # white matter keeps its texture


# ------------------------------------------------------------------------------------------------
# Helpers


def pan_axial(c, p):
    return [p[0] - c[0], p[1] - c[1]]


def pan_coronal(c, p):
    return [p[0] - c[0], p[2] - c[2]]


def pan_sagittal(c, p):
    return [-(p[1] - c[1]), p[2] - c[2]]


def aim(job, target, distance):
    """Move the 3D camera's target — `set` cannot, and a one-frame tween leaves the scene there."""
    job.tween(
        "_aim", frames=1, gif=False, view="view3d", width=64, height=64,
        to={"target": list(target), "distance": distance},
    )
    return job


def pingpong_sweep(job, out, view, lo, hi, count, **kw):
    """`count` frames out and `count - 2` back: `2*count - 2` frames that loop with no repeat."""
    step = (hi - lo) / (count - 1)
    job.sweep(out, view=view, start=lo, stop=hi, count=count, sequence="start", **kw)
    job.sweep(
        out, view=view, start=hi - step, stop=lo + step, count=count - 2, sequence="end", **kw
    )
    return job


def pingpong_tween(job, out, path_from, path_to, count, state, **kw):
    """The tween equivalent: out and back over one numeric leaf, `2*count - 2` frames.

    `state(value)` turns one number into a tween state, so the two legs cannot drift apart.
    """
    step = 1.0 / (count - 1)

    def lerp(t):
        return path_from + (path_to - path_from) * t

    job.tween(out, frames=count, start=state(path_from), to=state(path_to), sequence="start", **kw)
    job.tween(
        out,
        frames=count - 2,
        start=state(lerp(1 - step)),
        to=state(lerp(step)),
        sequence="end",
        **kw,
    )
    return job


def write_job(name, job):
    text = job.to_json()
    for real, var in VARS:
        text = text.replace(os.path.realpath(real), var).replace(real, var)
    with open(os.path.join(HERE, f"{name}.json"), "w") as fh:
        fh.write(text if text.endswith("\n") else text + "\n")


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", *args], check=True)


def encode(name, fps, bg):
    """Frames -> `<name>.mp4`, `.webm`, poster `.png` (and `.gif` for `GIF_KEPT`), on `bg`."""
    frames = os.path.join(OUT, f"{name}-%04d.png")
    base = os.path.join(OUT, name)
    src = ["-framerate", str(fps), "-i", frames, "-f", "lavfi", "-i", f"color=c={bg}:s={WIDTH}x{WIDTH}:r={fps}"]
    lay = "[1:v][0:v]overlay=shortest=1,format=yuv420p"
    # A dense clip (the tractogram) needs a higher CRF to stay under MAX_CLIP; step until it does.
    for crf in (27, 31, 35, 39):
        ffmpeg(*src, "-filter_complex", lay, "-c:v", "libx264", "-crf", str(crf), "-preset", "slow",
               "-movflags", "+faststart", f"{base}.mp4")
        if os.path.getsize(f"{base}.mp4") <= MAX_CLIP:
            break
    for crf in (40, 46, 52):
        ffmpeg(*src, "-filter_complex", lay, "-c:v", "libvpx-vp9", "-crf", str(crf), "-b:v", "0",
               "-row-mt", "1", f"{base}.webm")
        if os.path.getsize(f"{base}.webm") <= MAX_CLIP:
            break
    ffmpeg("-i", os.path.join(OUT, f"{name}-0000.png"), "-f", "lavfi", "-i",
           f"color=c={bg}:s={WIDTH}x{WIDTH}", "-filter_complex", "[1:v][0:v]overlay",
           "-frames:v", "1", f"{base}.png")
    if name in GIF_KEPT:
        ffmpeg(*src, "-filter_complex",
               "[1:v][0:v]overlay=shortest=1,scale=480:-1:flags=lanczos,split[a][c];"
               "[a]palettegen=max_colors=48:stats_mode=diff[p];[c][p]paletteuse=dither=none",
               f"{base}.gif")


def run(name, job, fps=FPS, bg=PAGE):
    """Render, encode, then throw the PNG frames away."""
    write_job(name, job)
    os.makedirs(OUT, exist_ok=True)
    r = job.run(OUT)
    for w in r.warnings:
        print("   warn:", w)
    r.raise_for_status()
    encode(name, fps, bg)
    for png in glob.glob(os.path.join(OUT, "*-[0-9][0-9][0-9][0-9].png")):
        os.remove(png)
    for stray in ("job-result.json", "_turn-0000.png", "_turnb-0000.png", f"{name}.gif" if name not in GIF_KEPT else ""):
        path = os.path.join(OUT, stray)
        if stray and os.path.exists(path):
            os.remove(path)
    sizes = {
        ext: os.path.getsize(os.path.join(OUT, f"{name}.{ext}")) / 1e6
        for ext in ("mp4", "webm", "gif")
        if os.path.exists(os.path.join(OUT, f"{name}.{ext}"))
    }
    print(f"[ok] {name}: " + ", ".join(f"{k} {v:.2f} MB" for k, v in sizes.items()))


# `colorbar=False` because a frame action's `include` defaults to the colour bar **on**, and the
# scene's `annotations` do not override a capture's `include`. Only the field clip has a field.
CLIP = dict(fps=FPS, gif=False, width=WIDTH, height=WIDTH, colorbar=False)
CLIP3D = dict(CLIP, background="transparent")


# ================================================================================================
# 1. Orbits
# ================================================================================================



def orbit_spine_vertebrae():
    """The CTSpine1K vertebra surfaces turning inside the CT's own three planes."""
    j = Job(files=[SPINE_CT, SPINE_CT_SEG], window=WINDOW)
    # `showIn3D` puts **all three** slice planes in the 3D pane — there is no per-plane switch — and
    # the coronal one alone fills the frame and hides the vertebrae it is meant to sit behind. So the
    # clip is the surfaces on their own.
    j.set(layer="volume-covid19-A-0377_ct.nii.gz", patch={"scale": BONE, "showIn3D": False})
    j.set(
        layer="volume-covid19-A-0377_ct_seg.nii.gz",
        patch={
            # `visible` must stay true: a derived surface is visible only when the volume layer is
            # (`layers/iso3d.ts`), so hiding the label slices hides the vertebrae with them.
            "visible": True,
            "interpolation": "nearest",
            "labelColors": colors(SPINE_COLORS),
            "showIn3D": True,
            "iso3d": {"enabled": True, "opacity": 1.0, "smooth": True},
        },
    )
    j.set(layout="3d-only", cursor=SPINE_COLUMN)
    j.set(annotations={"crosshair": False, "colorbar": False, "scaleBar": False})
    j.set(view="view3d", camera="A", distance=400)
    j.orbit("orbit-spine-vertebrae", frames=96, degrees=360, axis="z", **CLIP3D)
    run("orbit-spine-vertebrae", j)


def orbit_abdomen_organs():
    """AMOS22's fifteen organ labels as fifteen surfaces, turning."""
    j = Job(files=[AMOS_CT, AMOS_CT_SEG], window=WINDOW)
    j.set(layer="amos_0004_ct.nii.gz", patch={"visible": False, "showIn3D": False})
    j.set(
        layer="amos_0004_seg.nii.gz",
        patch={
            "visibleLabels": AMOS_ORGANS_3D,
            "interpolation": "nearest",
            "labelColors": colors(AMOS_COLORS),
            "showIn3D": True,
            "iso3d": {"enabled": True, "opacity": 1.0, "smooth": True},
        },
    )
    j.set(layout="3d-only", cursor=AMOS_ORGAN_MASS)
    j.set(annotations={"crosshair": False, "colorbar": False, "scaleBar": False})
    j.set(view="view3d", camera="A")
    aim(j, AMOS_ORGAN_MASS, 540)
    j.orbit("orbit-abdomen-organs", frames=96, degrees=360, axis="z", **CLIP3D)
    run("orbit-abdomen-organs", j)


def orbit_tracts():
    """The whole tractogram, coloured by direction, turning."""
    j = Job(files=[TCK], window=WINDOW)
    j.set(layer="tracks_ifod2_200k.tck", patch={"colorMode": "direction"})
    j.set(layout="3d-only", cursor=TCK_C)
    j.set(annotations={"crosshair": False, "colorbar": False, "scaleBar": False})
    j.set(view="view3d", camera="L")
    aim(j, TCK_C, 300)
    j.orbit("orbit-tracts", frames=96, degrees=360, axis="z", **CLIP3D)
    run("orbit-tracts", j)


# ================================================================================================
# 2. Sweeps
# ================================================================================================


def sweep_axial_t1_atlas():
    """Inferior to superior through the T1 with the atlas outlined, and back."""
    j = Job(files=[T1, LABELS], window=WINDOW)
    j.set(layer="T1.nii.gz", patch={"showIn3D": False, "scale": T1_SCALE})
    j.set(
        layer="labeling.nii.gz",
        patch={
            "labelMode": "outline",
            "outlineWidthPx": 2,
            "opacity": 0.9,
            "interpolation": "nearest",
            "visibleLabels": INTRACRANIAL,
        },
    )
    j.set(layout="1x3", cursor=(0.0, 0.0, 0.0), radiological=False)
    j.set(annotations={"crosshair": False, "colorbar": False, "scaleBar": False})
    j.set(view="axial", mm_per_px=0.36, center=pan_axial(T1_C, (0.0, 8.0, 0.0)))
    pingpong_sweep(
        j, "sweep-axial-t1-atlas", "axial", -45.0, 70.0, 33, **{**CLIP, "fps": 8, "background": "black"}
    )
    run("sweep-axial-t1-atlas", j, fps=8, bg="black")



# ================================================================================================
# 3. Tweens
# ================================================================================================




def field_threshold_rise():
    """The TI field on the smoothed cortex, its threshold rising p50 -> p95 and falling back.

    The central surface is opened twice: a grey copy underneath, so a hidden fragment shows cortex
    and not a hole, and the field copy on top, whose threshold the clip moves.
    """
    j = Job(files=[CENTRAL, CENTRAL], window=WINDOW)
    j.set(layer=0, patch={"colorMode": "solid", "solidColor": [0.8, 0.78, 0.75, 1],
                          "showColorbar": False})
    j.set(
        layer=1,
        patch={
            "name": "TI_max (V/m)",
            "colorMode": "overlay",
            "overlay": {"name": "TI_max", "component": "mag"},
            "colormap": "magma",
            "scale": {"kind": "linear", "lo": 0.04, "hi": 0.12},
            "threshold": {"lo": CENTRAL_P50, "hi": 1e9, "symmetric": False, "mode": "hide",
                          "softEdge": 0},
            "showColorbar": True,
        },
    )
    j.set(layout="3d-only")
    j.set(annotations={"crosshair": False, "colorbar": True, "scaleBar": False})
    TURN(j, 58, 14, (0.0, 6.0, 18.0), 385)

    def state(lo):
        return {"layers": [{"layer": 1, "patch": {"threshold": {"lo": lo}}}]}

    pingpong_tween(j, "field-threshold-rise", CENTRAL_P50, CENTRAL_P95, 29, state,
                   view="view3d", **{**CLIP3D, "fps": 8, "colorbar": True})
    run("field-threshold-rise", j, fps=8)


CLIPS = {
    "orbit-tracts": orbit_tracts,
    "orbit-spine-vertebrae": orbit_spine_vertebrae,
    "orbit-abdomen-organs": orbit_abdomen_organs,
    "sweep-axial-t1-atlas": sweep_axial_t1_atlas,
    "field-threshold-rise": field_threshold_rise,
}


if __name__ == "__main__":
    names = sys.argv[1:] or list(CLIPS)
    for n in names:
        if n not in CLIPS:
            sys.exit(f"unknown clip {n!r}; one of {', '.join(CLIPS)}")
    for n in names:
        CLIPS[n]()
