"""Step 1 of the demo data: everything that needs SimNIBS, written to one .npz for build.py.

Run by build.py with SimNIBS's own interpreter ($SIMNIBS_PYTHON, else `simnibs_python` on PATH):

    simnibs_python simnibs_extract.py <out.npz>

Reads $TETRAVOX_TESTDATA (the SimNIBS ernie subject folder, `sub-ernie`).
"""

import os
import sys

import nibabel as nib
import numpy as np
import simnibs
from simnibs import mesh_io

ERNIE = os.environ["TETRAVOX_TESTDATA"]
M2M = os.path.join(ERNIE, "m2m_ernie")
SIM = os.path.join(ERNIE, "Simulations", "L_Insula")
# The head scene's shells: SimNIBS surface tags (1000 + the tissue's volume tag).
SHELLS = {"wm": 1001, "csf": 1003, "skull": 1007, "skin": 1005}


def surface(m, tag):
    """One tissue's boundary triangles as (nodes, tris), reindexed."""
    sel = (m.elm.elm_type == 2) & (m.elm.tag1 == tag)
    tris = m.elm.node_number_list[sel, :3] - 1
    used, inv = np.unique(tris, return_inverse=True)
    return m.nodes.node_coord[used].astype(np.float32), inv.reshape(-1, 3).astype(np.int32)


def main(out):
    res = {}

    # Field on the central surfaces: left hemisphere's nodes first, then the right's.
    c = mesh_io.read_msh(os.path.join(SIM, "TI", "mesh", "surfaces", "L_Insula_TI_central.msh"))
    res["central_ti"] = c.field["TI_max"].value.astype(np.float32)

    labels, ctab, names = simnibs.atlas2subject(M2M, "DK40", return_ctab=True, return_names=True)
    for h in ("lh", "rh"):
        res[f"dk_{h}"] = np.asarray(labels[h], dtype=np.int16)
        res[f"dk_ctab_{h}"] = np.asarray(ctab[h])[:, :3].astype(np.uint8)
        res[f"dk_names_{h}"] = np.asarray([str(n) for n in names[h]])

    head = mesh_io.read_msh(os.path.join(M2M, "ernie.msh"))
    for name, tag in SHELLS.items():
        res[f"shell_{name}_nodes"], res[f"shell_{name}_tris"] = surface(head, tag)

    # Electrode pads: SimNIBS writes channel k's gel and rubber surfaces as tags 1100+k / 2100+k.
    for i in (1, 2):
        m = mesh_io.read_msh(os.path.join(SIM, "high_Frequency", "mesh", f"ernie_TDCS_{i}_scalar.msh"))
        for k in (1, 2):
            n, t = surface(m, 2100 + k)
            res[f"pad_{i}{k}_nodes"], res[f"pad_{i}{k}_tris"] = n, t

    # TI_max in grey and white matter on the T1's grid, for the slices.
    t1 = nib.load(os.path.join(M2M, "T1.nii.gz"))
    brain = mesh_io.read_msh(os.path.join(SIM, "TI", "mesh", "L_Insula_TI.msh")).crop_mesh(tags=[1, 2])
    vol = brain.field["TI_max"].interpolate_to_grid(t1.shape[:3], t1.affine, method="linear")
    res["ti_volume"] = np.nan_to_num(np.asarray(vol, dtype=np.float32))

    np.savez_compressed(out, **res)


if __name__ == "__main__":
    main(sys.argv[1])
