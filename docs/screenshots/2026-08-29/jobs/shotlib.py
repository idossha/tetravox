"""What `build_brain.py` and `build_home.py` share: the job runner and the set's one look.

Importing this module runs nothing. The look constants are here, not in each builder, because the
set is meant to read as one photographer's: one T1 window, one colour per tissue, one field style.
"""
import glob
import json
import os
import shlex
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SET_DIR = os.path.dirname(HERE)  # docs/screenshots/2026-08-29
OUT_ROOT = os.environ.get("TETRAVOX_SHOT_OUT") or SET_DIR

# ---------------------------------------------------------------------------
# Datasets: env-var paths only (the job schema expands `${NAME}`).
# ---------------------------------------------------------------------------
D = "${TETRAVOX_DATA}/m2m_ernie"
T1 = f"{D}/T1.nii.gz"
LABELS = f"{D}/segmentation/labeling.nii.gz"
MESH = f"{D}/ernie.msh"
PIAL = f"{D}/surfaces/lh.pial.gii"
EEG = f"{D}/eeg_positions/GSN-HydroCel-185.geo"
# The full SimNIBS subject: `data/ernie` has only the left pial surface and no simulation with
# electrodes.
TD = "${TETRAVOX_TESTDATA}/m2m_ernie"
CENTRAL_L = f"{TD}/surfaces/lh.central.gii"
CENTRAL_R = f"{TD}/surfaces/rh.central.gii"
INSULA = "${TETRAVOX_TESTDATA}/Simulations/L_Insula"
# Each tDCS half of the TI montage is the head mesh plus that pair's electrodes (tags 101/102 rubber,
# 501/502 gel; surfaces 1101/1102, 1501/1502, 2101/2102) and its |E| (`magnE`) and E.
TDCS_1 = f"{INSULA}/high_Frequency/mesh/ernie_TDCS_1_scalar.msh"
TDCS_2 = f"{INSULA}/high_Frequency/mesh/ernie_TDCS_2_scalar.msh"
# TI_max on both hemispheres' central surfaces: 154,919 left nodes then 153,872 right.
TI_CENTRAL = f"{INSULA}/TI/mesh/surfaces/L_Insula_TI_central.msh"

# ---------------------------------------------------------------------------
# The set's look
# ---------------------------------------------------------------------------
# ernie's T1: white-matter median 19,795 and p99 24,827, so a window to 24,800 keeps white matter
# grey instead of clipping half of it to flat white (the old 889..19,896 did). `clearBackground`
# drops the air below the window, so a slice plane in 3D is the head and not a black square.
T1_WINDOW = {
    "scale": {"kind": "linear", "lo": 1500, "hi": 24800},
    "clearBackground": {"enabled": True, "value": 1500},
}

# One colour per tissue for the whole set, muted so that a field is the only saturated thing.
# Keyed by SimNIBS tissue number; a mesh needs the colour on the surface tag (1000 + n) for its
# 3D surfaces and on the volume tag (n) for its cut caps.
TISSUE_RGB = {
    1: (0.95, 0.94, 0.91),  # white matter
    2: (0.64, 0.60, 0.62),  # grey matter
    3: (0.45, 0.63, 0.80),  # CSF
    5: (0.82, 0.64, 0.55),  # scalp
    6: (0.92, 0.92, 0.94),  # eyes
    7: (0.87, 0.80, 0.62),  # compact bone
    8: (0.74, 0.60, 0.46),  # spongy bone
    9: (0.60, 0.16, 0.18),  # blood
    10: (0.66, 0.36, 0.32),  # muscle
}
WM, GM, CSF, SCALP, EYES, COMPACT, SPONGY, BLOOD, MUSCLE = 1, 2, 3, 5, 6, 7, 8, 9, 10
ELECTRODE_TAGS = (101, 102, 501, 502, 1101, 1102, 1501, 1502, 2101, 2102)
# The two TI pairs, everywhere they appear: blue and yellow, the pair that survives colour blindness.
# CIELAB distance (sRGB, D65): 98 and 73 from the scalp colour, 89 and 85 from the cortex grey, 171
# from each other, 169 / 158 under simulated deuteranopia / protanopia (Machado 2009, severity 1).
PAIR_RGB = ((0.05, 0.45, 1.0), (1.0, 0.85, 0.0))
# Electrode centres of each pair (RAS mm, on the scalp): pair 1 on the forehead, pair 2 over the left
# temple and ear. Within 1.2 mm of the centroid of the electrode tets (tags 101, 102) of
# `ernie_TDCS_<n>_scalar.msh`, read with SimNIBS's mesh_io.
PAIR_CENTRES = (((-34.1, 101.5, 50.0), (19.7, 111.3, 52.4)),
                ((-75.6, -40.3, -11.7), (-82.2, 2.9, 20.3)))
# The cortex under a field: light neutral grey, so the colour scale is the only colour.
CORTEX_GREY = [0.80, 0.79, 0.77, 1]
# The left hemisphere's surfaces are one colour in 2D and 3D, the right's another.
LEFT_RGBA = [0.98, 0.80, 0.30, 1]
RIGHT_RGBA = [0.45, 0.78, 0.95, 1]
# The page's background (`--t-bg`), which the home series is rendered on.
PAGE_BG = (0x16, 0x18, 0x1C)


def tissue_style(visible=(), opacity=None, hide=()):
    """`tagStyle` for a tet mesh: every tissue in its set colour, `visible` ones shown.

    `visible` empty means every tissue. Both the surface tag and the volume tag are styled, so the
    clip caps and the 2D cut wear the same colour as the 3D surface.
    """
    out = {}
    for n, rgb in TISSUE_RGB.items():
        on = (not visible or n in visible) and n not in hide
        style = {"visible": on, "opacity": (opacity or {}).get(n, 1.0), "color": [*rgb, 1]}
        out[str(n)] = dict(style)
        out[str(1000 + n)] = dict(style)
    out["1099"] = {"visible": False, "opacity": 1.0}  # internal air
    for t in ELECTRODE_TAGS:
        out[str(t)] = {"visible": False, "opacity": 1.0}
    return out


BIG = 1e9  # JSON has no Infinity; `threshold.hi` only has to sit above the field's maximum


def field_style(lo, threshold, hi, colormap="inferno"):
    """The set's field look: hidden below `threshold`, the scale starting well below it.

    Starting the scale at `lo` < `threshold` makes the faintest colour shown a visible purple
    rather than near-black, so the edge of the shown region does not read as a hole.
    """
    return {
        "colormap": colormap,
        "scale": {"kind": "linear", "lo": lo, "hi": hi},
        "threshold": {"lo": threshold, "hi": BIG, "symmetric": False, "mode": "hide", "softEdge": 0},
    }


# ---------------------------------------------------------------------------
# Runner
# ---------------------------------------------------------------------------
ONLY = set(a for a in sys.argv[1:] if not a.startswith("-"))
BUILT = []


def app_cmd():
    app = os.environ.get("TETRAVOX_APP")
    if not app:
        sys.exit("TETRAVOX_APP is unset (point it at electron or a packaged Tetravox)")
    return [app] + shlex.split(os.environ.get("TETRAVOX_APP_ARGS", ""))


def run(name, doc, out_sub):
    """Write `jobs/<name>.json`, run it hidden, return the PNG paths it wrote (None if skipped)."""
    if ONLY and name not in ONLY:
        return None
    path = os.path.join(HERE, f"{name}.json")
    with open(path, "w") as f:
        json.dump(doc, f, indent=2)
        f.write("\n")
    out = os.path.join(OUT_ROOT, out_sub)
    os.makedirs(out, exist_ok=True)
    cmd = app_cmd() + ["--job", path, "--out", out, "--quiet"]
    print(f"[run] {name} -> {out_sub}/", flush=True)
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=1800)
    res_path = os.path.join(out, "job-result.json")
    res = {}
    if os.path.exists(res_path):
        with open(res_path) as f:
            res = json.load(f)
        os.remove(res_path)
    if proc.returncode != 0 or not res.get("ok"):
        print(proc.stdout[-4000:], proc.stderr[-4000:], sep="\n")
        print("errors:", res.get("errors"))
        raise SystemExit(f"job {name} failed")
    for w in res.get("warnings", []):
        print(f"  [warn] {w}")
    files = [f for f in res.get("outputs", []) for f in f.get("files", [])]
    print(f"  [ok] {files}")
    # A one-frame camera tween writes a throwaway frame beside the plate.
    for stray in glob.glob(os.path.join(out, "_*-[0-9][0-9][0-9][0-9].png")):
        os.remove(stray)
    BUILT.append((name, out_sub, files))
    return [os.path.join(out, f) for f in files if not os.path.basename(f).startswith("_")]


def job(files, preset="plain", actions=None, window=(1400, 1140)):
    return {
        "version": 1,
        "scene": {"files": files, "preset": preset},
        "window": {"width": window[0], "height": window[1]},
        "actions": actions or [],
    }


def s(**kw):
    kw["type"] = "set"
    return kw


def shot(out, **kw):
    kw["type"] = "screenshot"
    kw["out"] = out
    return kw


def zoom2d(mm, center=None, views=("axial", "coronal", "sagittal")):
    """Zoom (mm per rendered pixel) and pan of the slice panes; each is one value or one per view."""
    out = []
    for v in views:
        a = s(view=v, mmPerPx=mm[v] if isinstance(mm, dict) else mm)
        c = center.get(v) if isinstance(center, dict) else center
        if c is not None:
            a["center"] = list(c)
        out.append(a)
    return out


def _tween(orbit, to):
    return {
        "type": "tween",
        "out": "_camera",
        "frames": 1,
        "view": "view3d",
        "width": 64,
        "height": 64,
        "gif": False,
        "orbit": orbit,
        "to": to,
    }


def camera(az, el, distance, target=None):
    """The set's 3D camera: azimuth `az` (0 = from the front, 90 = from the left, -90 = from the
    right), raised `el` degrees, `distance` mm from `target`.

    `set` only takes the six axis presets and cannot move the target, so this starts from the
    anterior preset and makes two one-frame tweens: up about the x axis, then round about z.
    """
    to = {"distance": distance}
    if target is not None:
        to["target"] = list(target)
    return [
        s(view="view3d", camera="A", distance=distance),
        _tween({"degrees": el, "axis": "x"}, to),
        _tween({"degrees": az, "axis": "z"}, to),
    ]


def report():
    print("\n=== BUILT ===")
    for name, sub, files in BUILT:
        print(f"{name:28s} {sub}/ {files}")


def points_geo(name, points):
    """Write a Gmsh parsed-view `.geo` of bare points (one `SP` each) to the temp cache; returns the
    job's path for it, `${TETRAVOX_SHOT_CACHE}/<name>.geo`. Nothing under the cache ships."""
    cache = os.path.join(tempfile.gettempdir(), "tetravox-shots")
    os.makedirs(cache, exist_ok=True)
    with open(os.path.join(cache, f"{name}.geo"), "w") as f:
        f.write('View""{\n')
        f.writelines(f"SP({x}, {y}, {z}){{0}};\n" for x, y, z in points)
        f.write("};\n")
    os.environ["TETRAVOX_SHOT_CACHE"] = cache
    return f"${{TETRAVOX_SHOT_CACHE}}/{name}.geo"


def onto_page(pngs):
    """Lay transparent captures on the page colour, so picture and page meet with no seam."""
    from PIL import Image

    for p in pngs or []:
        im = Image.open(p).convert("RGBA")
        bg = Image.new("RGBA", im.size, (*PAGE_BG, 255))
        Image.alpha_composite(bg, im).convert("RGB").save(p, optimize=True)


def with_units(style, field, units, label=None):
    """`style` plus the field's unit for its colour bar.

    The unit lives in the layer's per-field entry, and that entry is also where the app reads the
    field's colormap, scale and threshold from when the field becomes active, so it carries them too:
    an entry holding only the unit resets them, and the threshold is silently lost.
    """
    entry = {"units": units, **{k: style[k] for k in ("colormap", "scale", "threshold") if k in style}}
    if label is not None:
        entry["label"] = label
    return {**style, "fields": {field: entry}}
