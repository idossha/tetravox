#!/usr/bin/env python3
"""Checks the brain pictures of this set against the staging rules, by numbers.

    python3 docs/screenshots/2026-08-29/jobs/lint_plates.py            # the set; exit 1 on a breach
    python3 docs/screenshots/2026-08-29/jobs/lint_plates.py --dir D    # pictures under D instead
    python3 docs/screenshots/2026-08-29/jobs/lint_plates.py --before   # also HEAD's copies, side by side
    python3 docs/screenshots/2026-08-29/jobs/lint_plates.py --self-test

Each picture is split into its panes (the layout is known per picture, below), and in each pane the
subject is what differs from the pane's own background once thin things are opened away: the
crosshair, text, the colour bar and electrodes are not the subject. Per pane it measures

* `fill`: the subject's larger extent as a fraction of the pane's same dimension,
* `margin`: the smallest gap between the subject and a pane edge (0 = cropped),
* `centre`: how far the subject's box centre sits from the pane centre, as a fraction of the pane,
* `white`: the fraction of the subject that is pure white (every channel at least 250),
* `field`: on panes that show a field, the fraction of the subject in saturated colour,

and, for the home series, that the background is exactly the page's `#16181c`.

Exit codes: 0 clean, 1 a rule broken, 2 a picture could not be read. A rule can be waived for one
picture in `EXCEPTIONS`, with the reason.
"""
import argparse
import os
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image
from scipy import ndimage

HERE = os.path.dirname(os.path.abspath(__file__))
SET_DIR = os.path.dirname(HERE)
REPO = os.path.dirname(os.path.dirname(os.path.dirname(SET_DIR)))
PAGE_BG = (0x16, 0x18, 0x1C)

# Limits, each with the measurement behind it.
FILL = (0.70, 0.92)  # the brief's 70..92 %; the old plates measured 0.55..0.80
MIN_MARGIN = 0.015  # 1.5 % of the pane: below that the subject reads as touching the edge
MAX_CENTRE = 0.06  # 6 % of the pane: the old 3D panes sat 8..15 % off; a slice centred by eye is <3 %
MAX_WHITE = 0.01  # the brief: pure white under 1 % of the head (the old T1 window measured 9..15 %)
# A field covering 2 % of the visible cortex is a speck nobody finds, 80 % is a painted brain with no
# hot spot. Threshold-at-p90 pictures of ernie's fields measured 12..40 % (see the before/after table).
FIELD = (0.05, 0.60)

# Pane rectangles as fractions of the picture (x0, y0, x1, y1), and their names.
LAYOUTS = {
    "1": {"view": (0, 0, 1, 1)},
    "2x2": {
        "axial": (0, 0, 0.5, 0.5),
        "coronal": (0.5, 0, 1, 0.5),
        "sagittal": (0, 0.5, 0.5, 1),
        "3d": (0.5, 0.5, 1, 1),
    },
    "1+3": {
        "3d": (0, 0, 2 / 3, 1),
        "axial": (2 / 3, 0, 1, 1 / 3),
        "coronal": (2 / 3, 1 / 3, 1, 2 / 3),
        "sagittal": (2 / 3, 2 / 3, 1, 1),
    },
}

# picture -> (layout, panes that show a field, is it on the page background)
PICTURES = {
    "home/story-1-scan.png": ("1", (), True),
    "home/story-2-tissues.png": ("1", (), True),
    "home/story-3-mesh.png": ("1", (), True),
    "home/story-4-electrodes.png": ("1", (), True),
    "home/story-5-field.png": ("1", ("view",), True),
    "hero/hero-field-on-mesh.png": ("1+3", ("3d",), False),
    "hero/hero-tracts.png": ("1+3", (), False),
    "brain/brain-t1-2x2.png": ("2x2", (), False),
    "brain/brain-t1-pial-left.png": ("2x2", (), False),
    "brain/brain-t1-cortex-both.png": ("2x2", (), False),
    "brain/brain-t1-thalamus.png": ("2x2", (), False),
    "brain/brain-t1-eeg.png": ("2x2", (), False),
    "brain/brain-tissues-2x2.png": ("2x2", (), False),
    "brain/brain-mesh-skull-3d.png": ("1", (), False),
    "brain/brain-mesh-tdcs-magne-2x2.png": ("2x2", ("3d",), False),
    "brain/brain-mesh-ti-max-2x2.png": ("2x2", ("3d",), False),
    "brain/brain-mesh-e-glyphs-2x2.png": ("2x2", (), False),
    "brain/brain-mesh-e-glyphs-3d.png": ("1", (), False),
    "brain/brain-tracts-2x2.png": ("2x2", (), False),
    "features/feat-labels-iso-deep.png": ("1", (), True),
    "features/feat-mesh-translucent.png": ("1", (), False),
    "features/feat-mesh-per-tissue-paint.png": ("1", ("view",), False),
    "features/feat-points-eeg-3d.png": ("1", (), False),
}

# (picture, pane, rule) -> why the rule does not hold there.
EXCEPTIONS = {
    ("home/story-5-field.png", "view", "fill"): (
        "the head is an 8 % shell around the cortex, fainter than the subject threshold in places; "
        "its outline is story-4's (IoU 0.999), which fills 0.83"
    ),
    **{
        ("brain/brain-mesh-e-glyphs-2x2.png", pane, rule): (
            "the slices are a close-up of the frontal hot spot, so the arrows read at page size; "
            "the brain is cropped by design"
        )
        for pane in ("axial", "coronal", "sagittal")
        for rule in ("fill", "margin", "centre")
    },
    **{
        ("brain/brain-tracts-2x2.png", pane, "fill"): (
            "FA is dark outside the white matter, so the measured subject is the bright core; the "
            "slices share the axial pane's zoom, which frames the whole brain"
        )
        for pane in ("coronal", "sagittal")
    },
    **{
        ("hero/hero-tracts.png", "sagittal", rule): (
            "the midline FA is bright only in the corpus callosum and brain stem, so the measured "
            "subject is that core, not the brain"
        )
        for rule in ("fill", "centre")
    },
    ("features/feat-labels-iso-deep.png", "view", "centre"): (
        "the 15 % cortex is partly under the subject threshold on the page colour, so the measured "
        "box is the brighter half of the brain"
    ),
    ("brain/brain-tracts-2x2.png", "sagittal", "centre"): (
        "the midline FA is bright only in the corpus callosum and brain stem, so the measured "
        "subject sits off the brain's own centre"
    ),
    ("features/feat-mesh-per-tissue-paint.png", "view", "field"): (
        "the feature is a whole tissue painted by the field, every value; nothing is thresholded"
    ),
    **{
        (pic, "axial", "fill"): (
            "a field plate's slices share one zoom, set a step out so the colour bar clears the "
            "head; the axial head, wider than long in this pane, fills 0.69"
        )
        for pic in ("brain/brain-mesh-tdcs-magne-2x2.png", "brain/brain-mesh-ti-max-2x2.png")
    },
    **{
        (pic, "coronal", "white"): (
            "a coronal slice this far forward crosses both carotid arteries in the neck, the "
            "brightest tissue in the scan (above the window's top); the brain is not clipped"
        )
        for pic in ("hero/hero-field-on-mesh.png", "brain/brain-mesh-ti-max-2x2.png",
                    "brain/brain-t1-cortex-both.png", "brain/brain-t1-thalamus.png",
                    "brain/brain-t1-eeg.png", "brain/brain-t1-2x2.png")
    },
}


def subject(pane):
    """Boolean mask of the subject in an RGB pane, and the pane's background colour."""
    h, w, _ = pane.shape
    border = np.concatenate([pane[0], pane[-1], pane[:, 0], pane[:, -1]])
    bg = np.median(border, axis=0)
    raw = np.abs(pane.astype(int) - bg).max(axis=2) > 18
    # Lines and text are a few pixels wide at any of the set's scales; the subject is not.
    k = max(9, round(min(h, w) / 100))  # wider than a 4x crosshair with its halo (5 to 7 px)
    opened = ndimage.binary_opening(raw, structure=np.ones((k, k)))
    lab, n = ndimage.label(opened)
    if n == 0:
        return opened, bg
    areas = ndimage.sum(opened, lab, range(1, n + 1))
    # 25 % of the largest part: a colour bar with its labels is up to 15 % of a head, and two
    # separate halves of one subject are each far more.
    keep = np.flatnonzero(areas >= 0.25 * areas.max()) + 1
    return np.isin(lab, keep), bg


def measure(pane, field=False):
    mask, bg = subject(pane)
    h, w, _ = pane.shape
    if not mask.any():
        return {"empty": True}
    ys, xs = np.nonzero(mask)
    x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
    px = pane[mask].astype(int)
    out = {
        "fill": max((x1 - x0) / w, (y1 - y0) / h),
        "margin": min(x0 / w, y0 / h, (w - x1) / w, (h - y1) / h),
        "centre": max(abs((x0 + x1) / 2 - w / 2) / w, abs((y0 + y1) / 2 - h / 2) / h),
        "white": float((px.min(axis=1) >= 250).mean()),
    }
    if field:
        mx, mn = px.max(axis=1), px.min(axis=1)
        sat = (mx - mn) / np.maximum(mx, 1)
        out["field"] = float(((sat > 0.35) & (mx > 60)).mean())
    return out


def panes(img, layout):
    h, w, _ = img.shape
    for name, (a, b, c, d) in LAYOUTS[layout].items():
        yield name, img[round(b * h) : round(d * h), round(a * w) : round(c * w)]


def breaches(rel, m, pane):
    out = []

    def bad(rule, text):
        why = EXCEPTIONS.get((rel, pane, rule))
        if why is None:
            out.append(f"{rel} [{pane}] {rule}: {text}")

    if m.get("empty"):
        bad("empty", "no subject found")
        return out
    if not FILL[0] <= m["fill"] <= FILL[1]:
        bad("fill", f"{m['fill']:.2f} outside {FILL[0]:.2f}..{FILL[1]:.2f}")
    if m["margin"] < MIN_MARGIN:
        bad("margin", f"{m['margin']:.3f} < {MIN_MARGIN} (cropped or touching an edge)")
    if m["centre"] > MAX_CENTRE:
        bad("centre", f"{m['centre']:.3f} > {MAX_CENTRE}")
    if m["white"] > MAX_WHITE:
        bad("white", f"{m['white']:.3f} > {MAX_WHITE} pure white")
    if "field" in m and not FIELD[0] <= m["field"] <= FIELD[1]:
        bad("field", f"{m['field']:.2f} of the subject in colour, outside {FIELD[0]}..{FIELD[1]}")
    return out


def page_background(img):
    """Fraction of the corner patches that is exactly the page colour."""
    h, w, _ = img.shape
    s = max(8, min(h, w) // 40)
    corners = [img[:s, :s], img[:s, -s * 4 : -s * 3], img[-s:, :s], img[-s:, -s:]]
    return float(np.mean([np.all(c == PAGE_BG, axis=2).mean() for c in corners]))


def lint(root, rels, rows=None):
    """Measure every picture under `root`; return (breaches, unreadable)."""
    found, missing = [], []
    for rel in rels:
        path = os.path.join(root, rel)
        try:
            img = np.asarray(Image.open(path).convert("RGB"))
        except (OSError, ValueError) as e:
            missing.append(f"{rel}: {e}")
            continue
        layout, fields, on_page = PICTURES[rel]
        for name, pane in panes(img, layout):
            m = measure(pane, field=name in fields)
            if rows is not None:
                rows.setdefault(rel, {})[name] = m
            found += breaches(rel, m, name)
        if on_page:
            bgfrac = page_background(img)
            if rows is not None:
                rows[rel].setdefault("view", {})["bg"] = bgfrac
            if bgfrac < 1.0:
                found.append(f"{rel} background: {bgfrac:.3f} of the corners is #16181c, not all")
    return found, missing


# The home series cross-fades, so the head must not move between frames. Where two frames show the
# same outer surface their silhouettes must agree to a pixel: story-2 and -3 are the same cut head
# (measured IoU 0.9995), and story-2 and -4 share the face profile, the left edge of each row
# (measured: 96.7 % of rows within 1 px; the rest are rows where the cut removes the cheek).
REG_IOU = 0.99
REG_PROFILE = 0.90


def registration(root):
    def mask(n):
        a = np.asarray(Image.open(os.path.join(root, f"home/story-{n}.png")).convert("RGB"))
        return np.abs(a.astype(int) - np.array(PAGE_BG)).max(axis=2) > 18

    try:
        two, three, four = mask("2-tissues"), mask("3-mesh"), mask("4-electrodes")
    except OSError:
        return []  # the series is not all there; the per-picture check reports what is missing
    out = []
    iou = (two & three).sum() / max(1, (two | three).sum())
    if iou < REG_IOU:
        out.append(f"home registration: story-2 vs story-3 silhouette IoU {iou:.4f} < {REG_IOU}")
    rows = two.any(axis=1) & four.any(axis=1)
    d = np.abs(np.argmax(two, axis=1) - np.argmax(four, axis=1))[rows]
    agree = float((d <= 1).mean()) if rows.any() else 0.0
    if agree < REG_PROFILE:
        out.append(f"home registration: face profile of story-2 vs story-4 agrees on {agree:.3f} "
                   f"of rows < {REG_PROFILE}")
    print(f"home registration: IoU 2/3 {iou:.4f}, profile 2/4 {agree:.3f}")
    return out


def head_copies(rels, into):
    for rel in rels:
        try:
            blob = subprocess.run(
                ["git", "show", f"HEAD:docs/screenshots/2026-08-29/{rel}"],
                cwd=REPO,
                capture_output=True,
                check=True,
            ).stdout
        except subprocess.CalledProcessError:
            continue
        os.makedirs(os.path.join(into, os.path.dirname(rel)), exist_ok=True)
        with open(os.path.join(into, rel), "wb") as f:
            f.write(blob)


def fmt(m, key):
    v = m.get(key) if m else None
    return "-" if v is None else f"{v:.2f}" if key != "white" else f"{100 * v:.1f}%"


def table(after, before):
    keys = ("fill", "margin", "centre", "white", "field")
    print(f"\n{'picture':44s} {'pane':9s} " + " ".join(f"{k:>13s}" for k in keys))
    for rel in PICTURES:
        for pane in LAYOUTS[PICTURES[rel][0]]:
            a = after.get(rel, {}).get(pane)
            b = before.get(rel, {}).get(pane)
            if a is None and b is None:
                continue
            cells = [f"{fmt(b, k):>6s}>{fmt(a, k):>6s}" for k in keys]
            print(f"{rel:44s} {pane:9s} " + " ".join(cells))


def self_test():
    """Each rule is driven red by a synthetic pane, and a well-staged one passes."""
    def pane_with(box, colour=(160, 160, 160), size=(400, 400)):
        p = np.zeros((*size, 3), np.uint8)
        y0, y1, x0, x1 = box
        p[y0:y1, x0:x1] = colour
        return p

    good = measure(pane_with((40, 360, 60, 340)))
    assert not breaches("t", good, "v"), breaches("t", good, "v")
    assert measure(pane_with((150, 250, 150, 250)))["fill"] < FILL[0]  # too small
    assert measure(pane_with((0, 360, 60, 340)))["margin"] == 0  # cropped at the top
    assert measure(pane_with((40, 360, 0, 280)))["centre"] > MAX_CENTRE  # pushed left
    assert measure(pane_with((40, 360, 60, 340), (255, 255, 255)))["white"] == 1.0
    crosshair = pane_with((40, 360, 60, 340))
    crosshair[200, :] = crosshair[:, 200] = 255  # a 1 px crosshair is not the subject
    assert abs(measure(crosshair)["margin"] - good["margin"]) < 1e-9
    painted = pane_with((40, 360, 60, 340), (230, 60, 40))
    assert measure(painted, field=True)["field"] == 1.0  # a painted brain breaks the field rule
    page = np.zeros((400, 400, 3), np.uint8) + np.array(PAGE_BG, np.uint8)
    assert page_background(page) == 1.0
    page[0, 0] = (0, 0, 0)
    assert page_background(page) < 1.0
    print("self-test ok")


def main(argv):
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=SET_DIR)
    ap.add_argument("--before", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("only", nargs="*", help="picture paths relative to the set (default: all)")
    a = ap.parse_args(argv)
    if a.self_test:
        self_test()
        return 0
    rels = a.only or list(PICTURES)
    unknown = [r for r in rels if r not in PICTURES]
    if unknown:
        print("not in PICTURES:", unknown)
        return 2
    after, before = {}, {}
    found, missing = lint(a.dir, rels, after)
    if any(r.startswith("home/") for r in rels):
        found += registration(a.dir)
    if a.before:
        with tempfile.TemporaryDirectory() as tmp:
            head_copies(rels, tmp)
            lint(tmp, rels, before)
    table(after, before)
    for line in found:
        print("FAIL", line)
    for line in missing:
        print("UNREADABLE", line)
    if not after:
        print("nothing was checked")
        return 2
    return 2 if missing else 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
