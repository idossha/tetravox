#!/usr/bin/env python3
"""Generate the diffusion/header-robustness fixtures in testdata/dwi/ and their manifest.

    python3 scripts/gen-dwi-fixtures.py [--outdir testdata/dwi]

Each file is either a volume Tetravox must open — and draw where and as nibabel reads it — or one it
must refuse with a message a user can act on. Headers are packed field by field (nibabel's header
classes are used as a struct packer only, never `Nifti1Image.to_filename`, which rewrites the forms
on save), so the unusual cases are exactly what the name says. Every expected number in
`manifest.json` then comes from nibabel reading the file back (ARCHITECTURE.md §11): `img.affine`,
or for the two cases where §3 deliberately differs from nibabel, nibabel's own `get_qform()` /
`get_zooms()`. The `error` entries are the contract for refusals and are written here by hand.

Deterministic: rerunning reproduces every byte (gzip `mtime=0`, a fixed random seed).
"""

from __future__ import annotations

import argparse
import gzip
import json
import struct
from pathlib import Path

import nibabel as nib
import numpy as np

SHAPE = (12, 14, 10)
SPACING = (2.0, 2.0, 2.0)
MARKER = (3, 10, 7)  # centre of a bright 3-voxel cube at low i, high j, high k
PROBES = [MARKER, (6, 7, 5), (8, 4, 3)]
BVALS = [0, 1000, 1000, 1000, 1000, 1000, 1000]
BVECS = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [.7071, .7071, 0], [.7071, 0, .7071], [0, .7071, .7071]]).T


def pattern(t: int = 0, shape=SHAPE) -> np.ndarray:
    """0..1 with scanner-like noise everywhere: many distinct values and no flat background, so the
    label heuristic (§7.6) never claims a fixture meant as a scalar."""
    rng = np.random.default_rng(7 + t)
    nx, ny, nz = shape
    i, j, k = np.meshgrid(np.arange(nx), np.arange(ny), np.arange(nz), indexing="ij")
    r = ((i - nx / 2 + .5) / (nx * .45)) ** 2 + ((j - ny / 2 + .5) / (ny * .45)) ** 2 + ((k - nz / 2 + .5) / (nz * .45)) ** 2
    v = np.where(r < 1, 0.3 + 0.3 * j / ny + 0.1 * k / nz, 0.02)
    mi, mj, mk = MARKER
    v[mi - 1:mi + 2, mj - 1:mj + 2, mk - 1:mk + 2] = 1.0
    v = v * (1.0 if t == 0 else 0.35 + 0.04 * t)
    return np.abs(v + 0.01 * rng.standard_normal(shape))


def ras_affine(spacing=SPACING, rot_deg=0.0, flip_x=False) -> np.ndarray:
    A = np.diag(list(spacing) + [1.0])
    if flip_x:
        A[0, 0] = -A[0, 0]
    if rot_deg:
        c, s = np.cos(np.radians(rot_deg)), np.sin(np.radians(rot_deg))
        A[:3, :3] = np.array([[1, 0, 0], [0, c, -s], [0, s, c]]) @ A[:3, :3]
    A[:3, 3] = -(A[:3, :3] @ (np.array(SHAPE) - 1) / 2)
    return A


def header(cls, data_shape, dtype, *, endian="<", sform=None, scode=1, qform=None, qcode=1, qfac=None,
           pixdim=SPACING, slope=1.0, inter=0.0, vox_offset=None, intent=0):
    h = cls(endianness=endian)
    h.set_data_shape(data_shape)
    h.set_data_dtype(dtype)
    h["pixdim"][1:4] = pixdim
    if qform is not None:
        h.set_qform(qform, qcode)
    else:
        h["qform_code"] = 0
    if sform is not None:
        h["srow_x"], h["srow_y"], h["srow_z"] = sform[0], sform[1], sform[2]
    h["sform_code"] = scode if sform is not None else 0
    if qfac is not None:
        h["pixdim"][0] = qfac
    h["scl_slope"], h["scl_inter"] = slope, inter
    h["intent_code"] = intent
    h["xyzt_units"] = 10  # mm, s
    first = 352 if cls is nib.Nifti1Header else 544
    h["vox_offset"] = first if vox_offset is None else vox_offset
    return h, first


def single_file(h, first, data, dtype, endian="<") -> bytes:
    body = np.asarray(data, dtype=np.dtype(dtype).newbyteorder(endian)).tobytes(order="F")
    return h.binaryblock + b"\0" * (first - len(h.binaryblock)) + body


def gz(b: bytes) -> bytes:
    return gzip.compress(b, compresslevel=6, mtime=0)


class Out:
    def __init__(self, root: Path):
        self.root = root
        root.mkdir(parents=True, exist_ok=True)
        self.cases: dict[str, dict] = {}

    def write(self, name: str, raw: bytes, why: str, **rec):
        (self.root / name).write_bytes(gz(raw) if name.endswith(".gz") else raw)
        self.cases[name] = {"why": why, **rec}

    def write_bytes(self, name: str, b: bytes, why: str, **rec):
        (self.root / name).write_bytes(b)
        self.cases[name] = {"why": why, **rec}


def dwi(dtype, scale, nvols=len(BVALS)):
    return np.stack([pattern(t) for t in range(nvols)], -1) * scale


def build(out: Out) -> None:
    H1, H2 = nib.Nifti1Header, nib.Nifti2Header
    las, ras = ras_affine(flip_x=True), ras_affine()

    # ---- volumes that must open, where and as nibabel reads them ----------------------------
    d = dwi(np.int16, 3000)
    h, f = header(H1, d.shape, np.int16, sform=las, qform=las)
    out.write("dwi_int16_las_7vol.nii.gz", single_file(h, f, d, np.int16), "b0 + 6 directions, int16, LAS (FSL's usual)", open=True)
    (out.root / "dwi_int16_las_7vol.bval").write_text(" ".join(map(str, BVALS)) + "\n")
    (out.root / "dwi_int16_las_7vol.bvec").write_text("\n".join(" ".join(f"{x:.4f}" for x in row) for row in BVECS) + "\n")

    big = (24, 28, 20)
    i, j, k = np.meshgrid(*[np.arange(n) for n in big], indexing="ij")
    brain = (((i - 12) / 10) ** 2 + ((j - 14) / 12) ** 2 + ((k - 10) / 8.5) ** 2) < 1
    rng = np.random.default_rng(3)
    m = np.stack([np.where(brain, np.clip(1500 * (1 if b == 0 else 0.35) * (0.8 + 0.2 * j / big[1]) + 40 * rng.standard_normal(big), 1, 2000), 0)
                  for b in BVALS], -1).astype(np.int16)
    A = np.diag([2.0, 2.0, 2.0, 1.0]); A[:3, 3] = -np.array(big) + 1
    h, f = header(H1, m.shape, np.int16, sform=A, qform=A)
    out.write("dwi_masked_int16.nii.gz", single_file(h, f, m, np.int16),
              "skull-stripped int16 DWI: 0..2000 with a zero background — must be a scalar, not a label volume",
              open=True, scalar=True, probes=[(12, 14, 10), (12, 20, 10), (2, 2, 2)])

    d = dwi(np.float32, 1500.0, 3)
    h, f = header(H1, d.shape, np.float32, sform=ras, qform=ras)
    out.write("dwi_float32_ras.nii.gz", single_file(h, f, d, np.float32), "float32, RAS storage (det > 0)", open=True)

    d = dwi(np.uint16, 40000, 3)
    h, f = header(H1, d.shape, np.uint16, endian=">", sform=las, qform=las)
    out.write("dwi_uint16_bigendian.nii", single_file(h, f, d, np.uint16, ">"), "big-endian uint16, uncompressed", open=True)

    d = dwi(np.float32, 1500.0, 3)
    h, f = header(H2, d.shape, np.float32, sform=las, qform=las)
    out.write("dwi_nifti2.nii.gz", single_file(h, f, d, np.float32), "NIfTI-2", open=True)

    d = dwi(np.float32, 1.0, 3).reshape(SHAPE + (1, 3))
    h, f = header(H1, d.shape, np.float32, sform=las, qform=las, intent=1007)
    out.write("dwi_5d_vector.nii.gz", single_file(h, f, d, np.float32), "dim[0] = 5 with nt = 1, nu = 3 (the NIfTI vector layout)", open=True)

    d = dwi(np.int16, 30000, 3)
    h, f = header(H1, d.shape, np.int16, sform=las, qform=las, slope=0.0025, inter=-10.0)
    out.write("dwi_int16_slope_inter.nii.gz", single_file(h, f, d, np.int16), "int16 with scl_slope 0.0025, scl_inter -10", open=True)

    rot = ras_affine(rot_deg=30)
    d = dwi(np.float32, 1500.0, 3)
    h, f = header(H1, d.shape, np.float32, sform=rot, qform=ras)
    out.write("hdr_qform_sform_disagree.nii.gz", single_file(h, f, d, np.float32), "qform axis-aligned, sform rotated 30 deg: the sform wins", open=True)

    h, f = header(H1, d.shape, np.float32, qform=ras, qfac=3.0)
    out.write("hdr_qform_only_qfac3.nii.gz", single_file(h, f, d, np.float32), "qform only, pixdim[0] = 3 as Bruker writes it: qfac is +1", open=True)

    h, f = header(H1, d.shape, np.float32)
    out.write("hdr_no_forms.nii.gz", single_file(h, f, d, np.float32), "both codes 0: diag(pixdim), as FSLeyes reads it (nibabel flips x)",
              open=True, affine_from="get_zooms")

    h, f = header(H1, d.shape, np.float32, sform=np.zeros((3, 4)), qform=ras)
    out.write("hdr_sform_singular.nii.gz", single_file(h, f, d, np.float32), "sform_code 1 with an all-zero sform: the qform is used",
              open=True, affine_from="get_qform")

    nan_s = ras.copy(); nan_s[0, 0] = np.nan
    h, f = header(H1, d.shape, np.float32, sform=nan_s, qform=ras)
    out.write("hdr_sform_nan.nii.gz", single_file(h, f, d, np.float32), "a NaN in the sform: the qform is used",
              open=True, affine_from="get_qform")

    h, f = header(H1, d.shape, np.float32, sform=las, qform=las, vox_offset=0)
    out.write("hdr_vox_offset_0.nii", single_file(h, f, d, np.float32),
              "vox_offset 0 in a single file: the data starts at 352, as FSL's tools read it (fslmeants: 1497.255859 "
              "at the marker); nibabel, FSLeyes and MRtrix3 read from byte 0, i.e. the header as voxels", open=True, data_offset=352)

    # MRtrix3 `dwi2tensor` output: testdata/tensor_fsl.nii.gz's tensors in world axes, xx,yy,zz,xy,xz,yz.
    # FSL's axes flip X when the determinant is positive; world axes do not, so xy and xz change sign.
    src = nib.load(str(out.root.parent / "tensor_fsl.nii.gz"))
    assert np.allclose(src.affine, np.eye(4)), "the sign flip below assumes the identity affine"
    xx, xy, xz, yy, yz, zz = np.moveaxis(np.asarray(src.dataobj, dtype=np.float32), 3, 0)
    m = np.stack([xx, yy, zz, -xy, -xz, yz], -1)
    h, f = header(H1, m.shape, np.float32, sform=src.affine, qform=src.affine, pixdim=(1.0, 1.0, 1.0))
    out.write("tensor_mrtrix_order.nii.gz", single_file(h, f, m, np.float32),
              "MRtrix3 tensor order and axes: tensor_fsl.nii.gz in world axes as xx,yy,zz,xy,xz,yz", open=True,
              probes=[(2, 2, 2), (4, 3, 2), (6, 5, 3)],
              tensor={"order": "mrtrix", "basis": "world", "draws_as": "../tensor_fsl.nii.gz with order fsl, basis fsl"})

    raw = single_file(*header(H1, d.shape, np.float32, sform=las, qform=las), d, np.float32)
    out.write_bytes("gz_two_members.nii.gz", gz(raw[:3000]) + gz(raw[3000:]), "two concatenated gzip members (valid gzip)", open=True)
    out.write_bytes("gz_zero_padded.nii.gz", gz(raw) + b"\0" * 512, "gzip followed by zero padding", open=True)

    # ---- files that must be refused, with the words a user can act on ------------------------
    def refuse(name, b, why, kind, *needles, compress=None):
        if compress is True:
            b = gz(b)
        out.write_bytes(name, b, why, error={"kind": kind, "contains": list(needles)})

    base = raw
    b = bytearray(base); struct.pack_into("<h", b, 42, 0)
    refuse("bad_dim1_zero.nii.gz", bytes(b), "dim[1] = 0", "Parse", "dim[1] is 0", compress=True)
    b = bytearray(base); struct.pack_into("<h", b, 40, 0)
    refuse("bad_dim0_zero.nii.gz", bytes(b), "dim[0] = 0", "Parse", "dim[0] is 0", compress=True)
    refuse("bad_truncated.nii", base[:-2000], "voxel data shorter than the header says", "Parse", "truncated")
    refuse("bad_empty.nii.gz", b"", "a zero-byte file", "Parse", "empty")
    b = bytearray(base); struct.pack_into("<i", b, 0, 400)
    refuse("bad_sizeof_hdr.nii.gz", bytes(b), "sizeof_hdr 400 with an n+1 magic", "Parse", "damaged NIfTI-1 header", "400", compress=True)
    b = bytearray(base); struct.pack_into("<h", b, 70, 1024)
    refuse("bad_int64.nii.gz", bytes(b), "datatype int64", "Unsupported", "int64", "float32", compress=True)
    b = bytearray(base); struct.pack_into("<h", b, 70, 32)
    refuse("bad_complex64.nii.gz", bytes(b), "datatype complex64", "Unsupported", "complex64", "magnitude", compress=True)
    pair = bytearray(base[:348]); pair[344:348] = b"ni1\0"
    refuse("bad_pair.hdr", bytes(pair), "the header half of a NIfTI pair", "Unsupported", "two-file", "fslchfiletype")
    (out.root / "bad_pair.img").write_bytes(base[352:])
    ana = bytearray(base[:348]); ana[344:348] = b"\0\0\0\0"
    refuse("bad_analyze.hdr", bytes(ana), "an ANALYZE 7.5 header", "Unsupported", "ANALYZE", "mrconvert")
    refuse("bad_trailing_garbage.nii.gz", gz(base) + b"not gzip data at all", "gzip followed by bytes that are not gzip",
           "Parse", "past the end of its gzip data")
    nt = bytearray(single_file(*header(H1, d.shape, np.float32, sform=np.zeros((3, 4)), pixdim=(0.0, 0.0, 0.0)), d, np.float32))
    refuse("bad_no_transform.nii.gz", bytes(nt), "sform singular, no qform, pixdim 0", "Parse", "no usable voxel-to-world transform", compress=True)
    b = bytearray(base); struct.pack_into("<8h", b, 40, 4, 145, 174, 145, 288, 1, 1, 1)
    refuse("big_claim_3p9GiB.nii.gz", bytes(b), "a header claiming 145x174x145x288 float32 (3.9 GiB) over a 33 KB body: "
           "the worker reads it one volume at a time and finds it cut short, the Rust reader as truncated", "Parse", "truncated", compress=True)
    out.cases["big_claim_3p9GiB.nii.gz"]["worker_error"] = {"contains": ["truncated", "288 volumes", "145×174×145 float32"]}
    b = bytearray(base); struct.pack_into("<8h", b, 40, 4, 145, 174, 145, 600, 1, 1, 1); struct.pack_into("<2h", b, 70, 64, 64)
    refuse("big_claim_16p4GiB.nii.gz", bytes(b), "a header claiming 145x174x145x600 float64 (16.4 GiB) over a 33 KB body: "
           "over the 16 GiB a series can be read in, so the worker refuses it from the header", "Parse", "truncated", compress=True)
    out.cases["big_claim_16p4GiB.nii.gz"]["worker_error"] = {"contains": ["16.35 GiB", "16.00 GiB", "587 of its 600 volumes", "fslroi", "mrconvert"]}


def read_back(out: Out) -> None:
    """Every expected number, from nibabel reading the file (never from the writer above)."""
    for name, rec in out.cases.items():
        if not rec.get("open"):
            continue
        img = nib.load(str(out.root / name))
        at = rec.pop("data_offset", None)
        if at is not None:
            # nibabel takes vox_offset 0 literally; read the same bytes from where the data is.
            h = img.header
            slope, inter = h.get_slope_inter()
            spec = (img.shape, h.get_data_dtype(), at, slope or 1.0, inter or 0.0)
            data = np.asarray(nib.arrayproxy.ArrayProxy(str(out.root / name), spec), dtype=np.float64)
            rec["data_from"] = f"nibabel ArrayProxy at byte {at}"
        else:
            data = np.asarray(img.dataobj, dtype=np.float64)
        shape = img.shape[:3]
        frames = data.reshape(shape + (-1,))
        how = rec.pop("affine_from", "affine")
        if how == "get_qform":
            A = img.header.get_qform()
        elif how == "get_zooms":
            A = np.diag(list(img.header.get_zooms()[:3]) + [1.0])
        else:
            A = img.affine
        rec["dims"] = [int(x) for x in shape]
        rec["nvols"] = int(frames.shape[3])
        rec["affine"] = np.round(A, 6).tolist()
        rec["affine_from"] = {"affine": "nibabel img.affine", "get_qform": "nibabel header.get_qform()",
                              "get_zooms": "diag(nibabel header.get_zooms())"}[how]
        spots = []
        probes = rec.pop("probes", PROBES)
        for frame in sorted({0, frames.shape[3] - 1}):
            for v in probes:
                world = (A @ np.array(list(v) + [1.0]))[:3]
                spots.append({"voxel": list(v), "volume": int(frame), "physical": round(float(frames[tuple(v) + (frame,)]), 6),
                              "world": np.round(world, 6).tolist()})
        rec["spotValues"] = spots
        rec["reader"] = f"nibabel {nib.__version__}"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--outdir", default=str(Path(__file__).resolve().parent.parent / "testdata" / "dwi"))
    out = Out(Path(ap.parse_args().outdir))
    build(out)
    read_back(out)
    manifest = {"conventions": {"affine": "4x4 row-major; voxel (i,j,k,1) -> world RAS mm (ARCHITECTURE.md §3)",
                                "spotValues": "physical = raw * scl_slope + scl_inter, as nibabel scales it",
                                "error": "kind = tvx_core::Error variant; contains = substrings the message must carry"},
                "cases": dict(sorted(out.cases.items()))}
    (out.root / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n")
    total = sum(p.stat().st_size for p in out.root.iterdir())
    print(f"{len(out.cases)} cases, {total / 1024:.0f} KiB -> {out.root}")


if __name__ == "__main__":
    main()
