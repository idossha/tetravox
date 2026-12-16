#!/usr/bin/env simnibs_python
"""Reference values for §6.3's `seat_points` on ernie, none of them from Tetravox's own rules.

Run with the host SimNIBS interpreter:
  ~/Applications/SimNIBS-4.6/bin/simnibs_python scripts/refvalues/seat_refvalues.py [TESTDATA_ROOT] \
      > scripts/refvalues/seat_refvalues.json

TESTDATA_ROOT defaults to $TETRAVOX_TESTDATA. The `SP(x,y,z)` records of each .geo are read here with
a regular expression (not Tetravox's Gmsh parser).

* `nearest` — GSN-HydroCel-185 moved +4 mm (even indices) / −3 mm (odd) along the direction from the
  mesh's bounding-box centre. `foot`: SimNIBS `Msh.project_points_on_surface(points,
  surface_tags=None)`, the closest point on any stored triangle; `distance`: |point − foot|.
* `outermost` — the same net moved 5 mm inwards, so 119 of its points are nearer another tissue than
  the skin. `foot`: `project_points_on_surface(points, surface_tags=[1005])`, the skin only.
* `nets` — every shipped .geo net, as written (on the skin). `normal`: the contract's patch normal
  (the sum of the cross products of the skin triangles whose centroid is within `patchMm` of the
  SimNIBS skin foot and that face the way the foot's triangle faces), numpy, with its sign decided by
  SimNIBS's tetrahedra alone: `Msh.find_tetrahedron_with_points` finds no tetrahedron 1 mm along the
  outward normal and one 1 mm against it. `decided` is false where the two probes do not disagree.
"""
import glob
import json
import os
import re
import sys

import numpy as np
from simnibs.mesh_tools import mesh_io

ROOT = sys.argv[1] if len(sys.argv) > 1 else os.environ["TETRAVOX_TESTDATA"]
MESH = "m2m_ernie/ernie.msh"
NETS = "m2m_ernie/eeg_positions"
GSN = "GSN-HydroCel-185.geo"
PATCH = 5.0
REACH = 10.0
SKIN = 1005
NUM = r"([-+0-9.eE]+)"


def read_geo(path):
    text = open(path).read()
    return np.array(
        [[float(a), float(b), float(c)] for a, b, c in re.findall(rf"SP\({NUM},\s*{NUM},\s*{NUM}\)", text)]
    )


m = mesh_io.read_msh(os.path.join(ROOT, MESH))
coords = m.nodes.node_coord
centre = (coords.min(axis=0) + coords.max(axis=0)) / 2.0
tri = m.elm.elm_type == 2
tri_nodes = m.elm.node_number_list[:, :3] - 1
tags = m.elm.tag1
a, b, c = (coords[tri_nodes[:, k]] for k in range(3))
cross = np.cross(b - a, c - a)
centroid = (a + b + c) / 3.0


def r6(x):
    return np.round(np.asarray(x, dtype=float), 6).tolist()


def outward_normals(points):
    foot, elm = m.project_points_on_surface(points, surface_tags=[SKIN], return_element_index=True)
    normals, decided = [], []
    for f, e in zip(foot, elm):
        i = e - 1  # SimNIBS element numbers are 1-based; triangles come first
        near = tri & (tags == tags[i]) & (np.linalg.norm(centroid - f, axis=1) <= PATCH)
        near &= cross @ cross[i] > 0
        s = cross[near].sum(axis=0)
        normals.append(s / np.linalg.norm(s))
    normals = np.array(normals)
    out_in = m.find_tetrahedron_with_points(foot + normals, compute_baricentric=False) >= 0
    in_in = m.find_tetrahedron_with_points(foot - normals, compute_baricentric=False) >= 0
    sign = np.where(~out_in & in_in, 1.0, np.where(out_in & ~in_in, -1.0, 1.0))
    return normals * sign[:, None], (out_in != in_in)


gsn = read_geo(os.path.join(ROOT, NETS, GSN))
radial = (gsn - centre) / np.linalg.norm(gsn - centre, axis=1)[:, None]

near_pts = gsn + radial * np.where(np.arange(len(gsn)) % 2 == 0, 4.0, -3.0)[:, None]
near_foot = m.project_points_on_surface(near_pts, surface_tags=None)

in_pts = gsn - radial * 5.0
in_foot = m.project_points_on_surface(in_pts, surface_tags=[SKIN])

nets = {}
for path in sorted(glob.glob(os.path.join(ROOT, NETS, "*.geo"))):
    pts = read_geo(path)
    if len(pts) == 0:
        continue
    n, ok = outward_normals(pts)
    nets[os.path.basename(path)] = {
        "points": r6(pts),
        "normal": r6(n),
        "decided": [bool(x) for x in ok],
    }


def lines(v, pad=""):
    """One key per line and each array on one, so the file and its diffs stay short."""
    if not isinstance(v, dict):
        return json.dumps(v, separators=(",", ":"))
    inner = ",\n".join(f"{pad} {json.dumps(k)}: {lines(x, pad + ' ')}" for k, x in v.items())
    return f"{{\n{inner}\n{pad}}}"


result = {
    "generated": "2026-12-16",
    "mesh": MESH,
    "patchMm": PATCH,
    "reachMm": REACH,
    "nearest": {
        "geo": GSN,
        "points": r6(near_pts),
        "foot": r6(near_foot),
        "distance": r6(np.linalg.norm(near_pts - near_foot, axis=1)),
    },
    "outermost": {
        "geo": GSN,
        "points": r6(in_pts),
        "foot": r6(in_foot),
        "distance": r6(np.linalg.norm(in_pts - in_foot, axis=1)),
    },
    "nets": nets,
    "reader": "SimNIBS 4.6 project_points_on_surface and find_tetrahedron_with_points; patch sums numpy",
}
sys.stdout.write(lines(result) + "\n")
