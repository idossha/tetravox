#!/usr/bin/env python3
"""Tetravox's tensor glyphs against FSLeyes's, voxel by voxel (USER_GUIDE "Checked against FSL and MRtrix3").

usage: python3 -P -E dwi_fsleyes_compare.py <scenes dir> <name> [<name> ...] > dwi_fsleyes_refvalues.json

<scenes dir> holds, per <name>:
  jobs/<name>.job.json     the Tetravox job: scene files [underlay, tensor], a `set cursor`, the axial `mmPerPx`,
                           layout 2x2, a 1800x1200 `window` capture with panels, the axial pane centred on the cursor
  <name>-2x2.png           that capture (`electron packages/app --job ... --out <scenes dir>`)
  fsleyes/<name>-axial.png FSLeyes 1.20.2 `render` of the same underlay and tensor (`-ot tensor`), neurological, at
                           the same mm per pixel, cropped to 1187x1105 with its cursor at the centre

For every voxel of the axial plane through the cursor with FA > 0.4 (NumPy, from the tensor file), the most
saturated pixel of the 5x5 around the voxel centre is read in each picture, and its strongest channel is compared
with the principal eigenvector's largest component: in world axes (Tetravox's convention: red L-R, green A-P,
blue S-I) and in voxel axes (FSLeyes's). No product code is imported.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import nibabel as nib
import numpy as np
from PIL import Image

PANE = (575, 80, 575 + 1187, 80 + 1105)  # the axial pane of the 1800x1200 window, in device pixels


def compare(root: Path, name: str) -> dict:
    job = json.loads((root / "jobs" / f"{name}.job.json").read_text())
    tensor = job["scene"]["files"][1]
    cursor = np.array(next(a["cursor"] for a in job["actions"] if "cursor" in a), dtype=float)
    mm = next(a["mmPerPx"] for a in job["actions"] if a.get("view") == "axial")
    tv = np.asarray(Image.open(root / f"{name}-2x2.png").convert("RGB").crop(PANE)).astype(float)
    fe = np.asarray(Image.open(root / "fsleyes" / f"{name}-axial.png").convert("RGB")).astype(float)
    h, w = tv.shape[:2]

    image = nib.load(tensor)
    affine = image.affine
    data = np.asarray(image.dataobj, dtype=np.float64)
    rotation = affine[:3, :3] / np.linalg.norm(affine[:3, :3], axis=0)
    zaxis = int(np.argmax(np.abs(rotation[2])))  # the voxel axis that runs inferior-superior
    k = int(round(nib.affines.apply_affine(np.linalg.inv(affine), cursor)[zaxis]))
    plane = np.take(data, k, axis=zaxis)
    xx, xy, xz, yy, yz, zz = (plane[..., i] for i in range(6))
    matrix = np.stack(
        [np.stack([xx, xy, xz], -1), np.stack([xy, yy, yz], -1), np.stack([xz, yz, zz], -1)], -2
    )
    values, vectors = np.linalg.eigh(matrix)
    values = np.clip(values, 0, None)
    mean = values.mean(-1, keepdims=True)
    fa = np.sqrt(1.5 * ((values - mean) ** 2).sum(-1) / np.maximum((values**2).sum(-1), 1e-30))
    v1 = vectors[..., :, 2]
    world = np.abs(v1 @ rotation.T).argmax(-1)
    voxel = np.abs(v1).argmax(-1)

    ii, jj = np.nonzero((fa > 0.4) & (np.abs(plane).sum(-1) > 0))
    xyz = nib.affines.apply_affine(affine, np.insert(np.c_[ii, jj], zaxis, k, axis=1))
    px = w / 2 + (xyz[:, 0] - cursor[0]) / mm  # neurological: +x to the right
    py = h / 2 - (xyz[:, 1] - cursor[1]) / mm

    def drawn(picture: np.ndarray, x: float, y: float) -> np.ndarray:
        patch = picture[int(y) - 2 : int(y) + 3, int(x) - 2 : int(x) + 3].reshape(-1, 3)
        return patch[np.argmax(patch.max(1) - patch.min(1))]

    rows = []
    for n in np.nonzero((px > 3) & (px < w - 3) & (py > 3) & (py < h - 3))[0]:
        a, b = drawn(tv, px[n], py[n]), drawn(fe, px[n], py[n])
        if np.ptp(a) > 40 and np.ptp(b) > 40:  # a glyph, not the grey underlay
            rows.append((a.argmax(), b.argmax(), world[ii[n], jj[n]], voxel[ii[n], jj[n]]))
    r = np.array(rows)
    to_world = np.argmax(np.abs(rotation), axis=0)  # voxel axis j runs along world axis to_world[j]
    pct = lambda m: round(100 * float(m.mean()), 1)
    return {
        "tensor": Path(tensor).name,
        "storage": "".join(nib.aff2axcodes(affine)),
        "voxels": len(r),
        "tetravox_matches_world_direction_pct": pct(r[:, 0] == r[:, 2]),
        "fsleyes_matches_voxel_direction_pct": pct(r[:, 1] == r[:, 3]),
        "same_colour_pct": pct(r[:, 0] == r[:, 1]),
        "same_colour_fsleyes_axes_mapped_to_world_pct": pct(r[:, 0] == to_world[r[:, 1]]),
    }


if __name__ == "__main__":
    root = Path(sys.argv[1])
    json.dump({name: compare(root, name) for name in sys.argv[2:]}, sys.stdout, indent=1)
    print()
