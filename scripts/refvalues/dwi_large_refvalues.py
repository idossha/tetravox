#!/usr/bin/env python3
"""A diffusion series over 2 GiB and its reference values, from nibabel (§9.2, §11).

    python3 -P -E scripts/refvalues/dwi_large_refvalues.py <openneuro-dwi root> > scripts/refvalues/dwi_large_refvalues.json

No public OpenNeuro run is over 2 GiB once decompressed that we know of, so the file is made from one: the
ds007398 preprocessed series below (256×256×62×106 float32, 1.60 GiB) saved as float64, as nibabel and DIPY
write a float64 array: 3.21 GiB of real anatomy. It is written once, beside the source, to
`<root>/large/sub-03_ses-01_desc-preproc-f64_dwi.nii.gz`; `TETRAVOX_DWI_LARGE` names it for
`packages/engine/test/e2e/dwi-large-realdata.spec.ts`, which skips, never fails, without it. Per volume
listed: nibabel's min, max and mean, and the value at five voxels.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import nibabel as nib
import numpy as np

SOURCE = "ds007398/sub-03/ses-01/dwi/sub-03_ses-01_desc-preproc_dwi.nii.gz"
LARGE = "large/sub-03_ses-01_desc-preproc-f64_dwi.nii.gz"
VOLUMES = [0, 1, 53, 105]
VOXELS = [[128, 140, 30], [64, 64, 31], [100, 150, 20], [180, 90, 45], [128, 128, 0]]


def main() -> None:
    root = Path(sys.argv[1])
    large = root / LARGE
    if not large.exists():
        src = nib.load(root / SOURCE)
        data = np.asanyarray(src.dataobj).astype(np.float64)
        header = src.header.copy()
        header.set_data_dtype(np.float64)
        out = nib.Nifti1Image(data, src.affine, header)
        out.header.set_slope_inter(1.0, 0.0)
        large.parent.mkdir(parents=True, exist_ok=True)
        nib.save(out, large)
        del data
    img = nib.load(large)
    volumes = {}
    for k in VOLUMES:
        v = np.asanyarray(img.dataobj[..., k], dtype=np.float64)
        volumes[str(k)] = {
            "min": float(v.min()),
            "max": float(v.max()),
            "mean": float(v.mean()),
            "voxels": [{"ijk": ijk, "value": float(v[tuple(ijk)])} for ijk in VOXELS],
        }
    json.dump(
        {
            "file": LARGE,
            "source": SOURCE,
            "shape": list(img.shape),
            "dtype": str(img.get_data_dtype()),
            "bytes": int(np.prod(img.shape)) * img.get_data_dtype().itemsize,
            "affine": img.affine.tolist(),
            "volumes": volumes,
        },
        sys.stdout,
        indent=1,
    )
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
