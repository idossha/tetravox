#!/usr/bin/env simnibs_python
"""Reference values for §6.3's `seat_points` on ernie: the 187 points of GSN-HydroCel-185.geo.

Run with the host SimNIBS interpreter:
  ~/Applications/SimNIBS-4.6/bin/simnibs_python scripts/refvalues/seat_refvalues.py [TESTDATA_ROOT] \
      > scripts/refvalues/seat_refvalues.json

TESTDATA_ROOT defaults to $TETRAVOX_TESTDATA.

Who produced what:
  * points   — the `SP(x,y,z)` records of the .geo, read here with a regular expression (not
               Tetravox's Gmsh parser). SimNIBS wrote them already on the skin, so each is also moved
               along its direction from the bounding-box centre, +4 mm for even indices and −3 mm for
               odd ones, which is the set the feet below are for.
  * foot     — SimNIBS `Msh.project_points_on_surface(points, surface_tags=None)`: the closest point
               on any stored triangle (cortech's projection), with the triangle it lies on.
  * distance — |point − foot|, numpy.
  * normal   — numpy over SimNIBS's nodes and triangles, from the contract's definition (§6.3): the
               sum of the cross products of the same-tag triangles whose centroid is within `patch`
               of the foot and whose cross product has a positive dot with the nearest triangle's,
               normalised and turned away from the centre of the mesh's bounding box.
"""
import json
import os
import re
import sys

import numpy as np
from simnibs.mesh_tools import mesh_io

ROOT = sys.argv[1] if len(sys.argv) > 1 else os.environ["TETRAVOX_TESTDATA"]
MESH = "m2m_ernie/ernie.msh"
GEO = "m2m_ernie/eeg_positions/GSN-HydroCel-185.geo"
PATCH = 5.0
REACH = 10.0

text = open(os.path.join(ROOT, GEO)).read()
num = r"([-+0-9.eE]+)"
points = np.array(
    [[float(a), float(b), float(c)] for a, b, c in re.findall(rf"SP\({num},\s*{num},\s*{num}\)", text)]
)

m = mesh_io.read_msh(os.path.join(ROOT, MESH))
coords = m.nodes.node_coord
centre = (coords.min(axis=0) + coords.max(axis=0)) / 2.0
on_skin = points
radial = (points - centre) / np.linalg.norm(points - centre, axis=1)[:, None]
points = points + radial * np.where(np.arange(len(points)) % 2 == 0, 4.0, -3.0)[:, None]
foot, elm = m.project_points_on_surface(points, surface_tags=None, return_element_index=True)
distance = np.linalg.norm(points - foot, axis=1)

tri = m.elm.elm_type == 2
tri_nodes = m.elm.node_number_list[:, :3] - 1
tags = m.elm.tag1
a, b, c = (coords[tri_nodes[:, k]] for k in range(3))
cross = np.cross(b - a, c - a)
centroid = (a + b + c) / 3.0

normals = []
for p, f, e in zip(points, foot, elm):
    i = e - 1  # SimNIBS element numbers are 1-based; triangles come first
    near = tri & (tags == tags[i]) & (np.linalg.norm(centroid - f, axis=1) <= PATCH)
    near &= cross @ cross[i] > 0
    s = cross[near].sum(axis=0)
    n = s / np.linalg.norm(s)
    if n @ (f - centre) < 0:
        n = -n
    normals.append(n)

json.dump(
    {
        "generated": "2026-12-16",
        "mesh": MESH,
        "geo": GEO,
        "patchMm": PATCH,
        "reachMm": REACH,
        "onSkin": np.round(on_skin, 6).tolist(),
        "points": np.round(points, 6).tolist(),
        "foot": np.round(foot, 6).tolist(),
        "normal": np.round(np.array(normals), 6).tolist(),
        "distance": np.round(distance, 6).tolist(),
        "element": [int(e) for e in elm],
        "reader": "SimNIBS 4.6 Msh.project_points_on_surface; normals numpy over SimNIBS's mesh",
    },
    sys.stdout,
    indent=1,
)
sys.stdout.write("\n")
