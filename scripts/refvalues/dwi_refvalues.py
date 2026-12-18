#!/usr/bin/env python3
"""Reference values for 25 OpenNeuro diffusion files, from nibabel (§11).

    python3 -P -E scripts/refvalues/dwi_refvalues.py <openneuro-dwi root> > scripts/refvalues/dwi_refvalues.json

`<root>` holds the datasets under their accession numbers (`ds000206/sub-…`), as `openneuro-py` or
`datalad get` lays them out; `crates/tvx-nifti/tests/dwi_realdata.rs` reads the same paths from
`TETRAVOX_DWI_TESTDATA` and skips, never fails, without it. The files span Siemens, GE, Philips and
Bruker; human, macaque, rat and mouse; int16/uint16/int32/float32/float64; scaled and unscaled;
sform-only, qform-only (Bruker's qfac 3) and both forms. Per file: dims, volumes, nibabel's
`img.affine`, and the physical value at three voxels in the first and last volume.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import nibabel as nib
import numpy as np

FILES = [
    "ds000206/sub-THP0001/ses-THP0001CCF1/dwi/sub-THP0001_ses-THP0001CCF1_acq-GD31_run-01_dwi.nii.gz",
    "ds001021/sub-A00008326/ses-DS2/dwi/sub-A00008326_ses-DS2_dwi.nii.gz",
    "ds001226/sub-CON01/ses-preop/dwi/sub-CON01_ses-preop_acq-AP_dwi.nii.gz",
    "ds001226/sub-PAT01/ses-preop/dwi/sub-PAT01_ses-preop_acq-AP_dwi.nii.gz",
    "ds001378/sub-SCA201/ses-01/dwi/sub-SCA201_ses-01_dwi.nii.gz",
    "ds002087/sub-01/dwi/sub-01_run-1_dwi.nii.gz",
    "ds003367/sub-TCRc007/ses-1/dwi/sub-TCRc007_ses-1_acq-preSMS_dwi.nii.gz",
    "ds003959/sub-01/ses-1/dwi/sub-01_ses-1_dwi.nii.gz",
    "ds003989/sub-01/ses-02/dwi/sub-01_ses-02_acq-PA_dwi.nii.gz",
    "ds004305/sub-R01/dwi/sub-R01_run-01_dwi.nii.gz",
    "ds004498/sub-CIMT001/ses-0001/dwi/sub-CIMT001_ses-0001_run-01_dwi.nii.gz",
    "ds004632/sub-A1/ses-W1/dwi/sub-A1_ses-W1_dwi.nii.gz",
    "ds004632/derivatives/sub-A1/ses-W1/sub-A1_ses-W1_FA.nii.gz",
    "ds004632/derivatives/sub-A1/ses-W1/sub-A1_ses-W1_MD.nii.gz",
    "ds004710/sub-002/ses-002/dwi/sub-002_ses-002_run-21_dwi.nii",
    "ds004742/sub-01/dwi/sub-01_dwi.nii.gz",
    "ds004742/derivatives/sub-01/sub-01_mrtrix_peaks.nii.gz",
    "ds004742/derivatives/sub-01/sub-01_bundle_masks_10.nii.gz",
    "ds004910/sub-01/ses-02/dwi/sub-01_ses-02_dwi.nii.gz",
    "ds005431/sub-01MouseAdult/dwi/sub-01MouseAdult_dwi.nii",
    "ds005664/sub-ts001/ses-cfmri1/dwi/sub-ts001_ses-cfmri1_acq-1shell61dir_dir-PA_dwi.nii.gz",
    "ds006181/sub-01/dwi/sub-01_acq-D13d6highb64dirs_dir-AP_dwi.nii.gz",
    "ds006445/sub-01/dwi/sub-01_acq-linear_run-1_dwi.nii.gz",
    "ds007313/sub-A006/dwi/sub-A006_dwi.nii.gz",
    "ds008755/sub-C1/dwi/sub-C1_dwi.nii.gz",
]


def record(path: Path) -> dict:
    img = nib.load(str(path))
    shape = img.shape
    dims = [int(n) for n in (list(shape[:3]) + [1, 1, 1])[:3]]
    extra = shape[3:]
    nvols = int(np.prod(extra)) if extra else 1
    probes = [[n // 2 for n in dims], [n // 3 for n in dims], [2 * n // 3 for n in dims]]
    spots = []
    for vol in sorted({0, nvols - 1}):
        # Tetravox's 4D index runs over every axis past the third, first fastest (as the bytes do).
        rest = list(np.unravel_index(vol, extra, order="F")) if extra else []
        for v in probes:
            idx = tuple(v[: len(shape)] + [int(r) for r in rest])
            value = float(np.asarray(img.dataobj[idx], dtype=np.float64))
            spots.append({"voxel": v, "volume": vol, "physical": value})
    return {
        "dims": dims,
        "nvols": nvols,
        "affine": np.round(img.affine, 6).tolist(),
        "spotValues": spots,
    }


def main() -> None:
    root = Path(sys.argv[1])
    out = {"reader": f"nibabel {nib.__version__}", "files": {}}
    for rel in FILES:
        p = root / rel
        if not p.is_file():
            print(f"missing: {rel}", file=sys.stderr)
            continue
        out["files"][rel] = record(p)
        print(f"ok: {rel}", file=sys.stderr)
    json.dump(out, sys.stdout, indent=1)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
