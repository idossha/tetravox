"""Build the home page's live-scene data: website/public/demo/.

    export TETRAVOX_TESTDATA=<SimNIBS ernie subject folder, sub-ernie>
    export TETRAVOX_DATA=<repo>/data/ernie
    export TETRAVOX_TRACT_DATA=<the sub-CHN dataset root>
    uv run --with fast-simplification==0.2.0 --with nibabel==5.3.3 --with scipy==1.15.3 \
        website/scripts/demo/build.py

It first runs simnibs_extract.py under SimNIBS's interpreter ($SIMNIBS_PYTHON, else `simnibs_python`),
then decimates, quantises and writes the files, NOTICE and stats.json, and prints the geometric error of
each decimation, the error of the field against the full-resolution surface, and the bytes per file.
The output is byte-for-byte reproducible (fixed seed, no timestamps).
"""

import base64
import gzip
import io
import json
import os
import struct
import subprocess
import sys
import tempfile
import zipfile
import zlib
from pathlib import Path

import fast_simplification
import nibabel as nib
import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

HERE = Path(__file__).resolve().parent
OUT = HERE.parents[1] / "public" / "demo"
ERNIE = Path(os.environ["TETRAVOX_TESTDATA"])
DATA = Path(os.environ["TETRAVOX_DATA"])
TRACT = Path(os.environ["TETRAVOX_TRACT_DATA"])
SEED = 20261215

# Grid the integer GIfTI coordinates sit on: 1/32 mm, so ±1 km fits in int16 and the error is far
# below the decimation's.
Q = 1 / 32


# -- geometry ---------------------------------------------------------------------------------------


def closest_on_mesh(p, v, f, k=16):
    """Closest point on triangle mesh (v, f) to each row of p: (distance, triangle, barycentrics)."""
    a, b, c = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    _, cand = cKDTree((a + b + c) / 3).query(p, k=k)
    best_d = np.full(len(p), np.inf)
    best_t = np.zeros(len(p), np.int64)
    best_w = np.zeros((len(p), 3))
    for j in range(k):
        t = cand[:, j]
        q, w = _closest_on_triangle(p, a[t], b[t], c[t])
        d = np.linalg.norm(p - q, axis=1)
        better = d < best_d
        best_d[better], best_t[better], best_w[better] = d[better], t[better], w[better]
    return best_d, best_t, best_w


def _closest_on_triangle(p, a, b, c):
    """Ericson, Real-Time Collision Detection 5.1.5, vectorised. Returns the point and its barycentrics."""
    ab, ac, ap = b - a, c - a, p - a
    d1, d2 = (ab * ap).sum(1), (ac * ap).sum(1)
    bp = p - b
    d3, d4 = (ab * bp).sum(1), (ac * bp).sum(1)
    cp = p - c
    d5, d6 = (ab * cp).sum(1), (ac * cp).sum(1)
    va, vb, vc = d3 * d6 - d5 * d4, d5 * d2 - d1 * d6, d1 * d4 - d3 * d2
    with np.errstate(divide="ignore", invalid="ignore"):
        denom = va + vb + vc
        v_in, w_in = vb / denom, vc / denom
        w = np.stack([1 - v_in - w_in, v_in, w_in], 1)
        # Edge and vertex regions, last assignment wins in Ericson's order reversed.
        t_bc = (d4 - d3) / ((d4 - d3) + (d5 - d6))
        cases = [
            ((va <= 0) & (d4 - d3 >= 0) & (d5 - d6 >= 0), np.stack([0 * t_bc, 1 - t_bc, t_bc], 1)),
            ((vb <= 0) & (d2 >= 0) & (d6 <= 0), _edge(d2 / (d2 - d6), 0, 2)),
            ((vc <= 0) & (d1 >= 0) & (d3 <= 0), _edge(d1 / (d1 - d3), 0, 1)),
            ((d6 >= 0) & (d5 <= d6), _corner(len(p), 2)),
            ((d3 >= 0) & (d4 <= d3), _corner(len(p), 1)),
            ((d1 <= 0) & (d2 <= 0), _corner(len(p), 0)),
        ]
    for mask, ww in cases:
        w[mask] = ww[mask]
    w = np.nan_to_num(w)
    q = w[:, :1] * a + w[:, 1:2] * b + w[:, 2:] * c
    return q, w


def _edge(t, i, j):
    w = np.zeros((len(t), 3))
    w[:, i], w[:, j] = 1 - t, t
    return w


def _corner(n, i):
    w = np.zeros((n, 3))
    w[:, i] = 1
    return w


def decimate(v, f, tris):
    """Quadric decimation to about `tris` triangles, in compression-friendly order."""
    dv, df = fast_simplification.simplify(v, f, target_count=tris)
    return compact_order(dv.astype(np.float64), df)


def _spread10(x):
    x = x & 0x3FF
    x = (x | (x << 16)) & 0x30000FF
    x = (x | (x << 8)) & 0x300F00F
    x = (x | (x << 4)) & 0x30C30C3
    return (x | (x << 2)) & 0x9249249


def compact_order(v, f, attr=None):
    """Triangles in Morton order of their centroids, vertices renumbered by first use, each triangle
    rotated (winding kept) to start at its lowest index, then sorted. Halves the zlib'd index array."""
    c = v[f].mean(1)
    q = ((c - c.min(0)) / np.maximum(np.ptp(c, 0), 1e-9) * 1023).astype(np.int64)
    f = f[np.argsort(_spread10(q[:, 0]) | (_spread10(q[:, 1]) << 1) | (_spread10(q[:, 2]) << 2), kind="stable")]
    order, first = np.unique(f.ravel(), return_index=True)
    order = order[np.argsort(first)]
    remap = np.empty(len(v), np.int64)
    remap[order] = np.arange(len(order))
    f = remap[f]
    k = np.argmin(f, 1)
    f = np.stack([f[np.arange(len(f)), (k + i) % 3] for i in range(3)], 1)
    f = f[np.lexsort((f[:, 1], f[:, 0]))]
    return (v[order], f) if attr is None else (v[order], f, attr[order])


def decimation_error(v, f, dv, df):
    """Two-sided surface distance in mm: (mean, p99, max) over both vertex sets."""
    d1, _, _ = closest_on_mesh(v, dv, df)
    d2, _, _ = closest_on_mesh(dv, v, f)
    d = np.concatenate([d1, d2])
    return float(d.mean()), float(np.percentile(d, 99)), float(d.max())


def vertex_areas(v, f):
    """A third of each triangle's area to each of its corners, mm²."""
    area = 0.5 * np.linalg.norm(np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]]), axis=1)
    out = np.zeros(len(v))
    for i in range(3):
        np.add.at(out, f[:, i], area / 3)
    return out


# -- writers ----------------------------------------------------------------------------------------


def _b64z(a):
    return base64.b64encode(zlib.compress(np.ascontiguousarray(a).tobytes(), 9)).decode()


GIFTI_TYPE = {np.int16: "NIFTI_TYPE_INT16", np.int32: "NIFTI_TYPE_INT32", np.uint8: "NIFTI_TYPE_UINT8",
              np.float32: "NIFTI_TYPE_FLOAT32"}


def _array(intent, a, name=None, matrix=None):
    a = np.asarray(a)
    dims = "".join(f' Dim{i}="{n}"' for i, n in enumerate(a.shape))
    md = f"<MetaData><MD><Name>Name</Name><Value>{name}</Value></MD></MetaData>" if name else "<MetaData/>"
    xf = ""
    if matrix is not None:
        m = " ".join(f"{x:.9g}" for x in np.asarray(matrix).ravel())
        xf = ("<CoordinateSystemTransformMatrix><DataSpace>NIFTI_XFORM_UNKNOWN</DataSpace>"
              "<TransformedSpace>NIFTI_XFORM_SCANNER_ANAT</TransformedSpace>"
              f"<MatrixData>{m}</MatrixData></CoordinateSystemTransformMatrix>")
    return (f'<DataArray Intent="{intent}" DataType="{GIFTI_TYPE[a.dtype.type]}" ArrayIndexingOrder="RowMajorOrder"'
            f' Dimensionality="{a.ndim}"{dims} Encoding="GZipBase64Binary" Endian="LittleEndian"'
            f' ExternalFileName="" ExternalFileOffset="">{md}{xf}<Data>{_b64z(a)}</Data></DataArray>')


def write_gifti(path, v, f, fields=(), labels=None):
    """A surface as integer coordinates on the Q grid, with float fields and one label array.

    The label array is named `label`: the engine attaches a GIfTI's LabelTable to the node field of
    that name, or to the only field, so with a second field any other name loses its colours.

    `fields`: (name, float array). `labels`: (name, uint8 array, [(key, name, rgb 0..255)]).
    """
    vi = np.round(v / Q).astype(np.int16)
    parts = [_array("NIFTI_INTENT_POINTSET", vi, matrix=np.diag([Q, Q, Q, 1.0])),
             _array("NIFTI_INTENT_TRIANGLE", f.astype(np.int32))]
    for name, a in fields:
        parts.append(_array("NIFTI_INTENT_NONE", a.astype(np.float32), name=name))
    table = "<LabelTable/>"
    if labels is not None:
        name, a, entries = labels
        parts.append(_array("NIFTI_INTENT_LABEL", a.astype(np.uint8), name=name))
        rows = "".join(
            f'<Label Key="{k}" Red="{r / 255:.4f}" Green="{g / 255:.4f}" Blue="{b / 255:.4f}" Alpha="1">'
            f"<![CDATA[{n}]]></Label>" for k, n, (r, g, b) in entries)
        table = f"<LabelTable>{rows}</LabelTable>"
    xml = ('<?xml version="1.0" encoding="UTF-8"?>\n'
           f'<GIFTI Version="1.0" NumberOfDataArrays="{len(parts)}"><MetaData/>{table}'
           + "".join(parts) + "</GIFTI>\n")
    path.write_text(xml)


def quantise_field(x):
    """Round to 2⁻¹⁴ V/m (61 µV/m): a few mantissa bits, so zlib finds the repeats."""
    return (np.round(np.asarray(x, np.float64) * 2**14) / 2**14).astype(np.float32)


def write_nifti(path, data, affine, slope=1.0, inter=0.0):
    img = nib.Nifti1Image(data, affine)
    img.header.set_slope_inter(slope, inter)
    img.header.set_xyzt_units("mm")
    img.set_qform(affine, 1)
    img.set_sform(affine, 1)
    raw = img.to_bytes()
    with open(path, "wb") as fh, gzip.GzipFile(fileobj=fh, mode="wb", mtime=0, compresslevel=9, filename="") as gz:
        gz.write(raw)


def write_trx(path, streamlines):
    """TRX with float16 RAS-mm positions, deflated, with fixed zip timestamps."""
    pos = np.concatenate(streamlines).astype("<f2")
    lens = np.array([len(s) for s in streamlines])
    offsets = np.concatenate([[0], np.cumsum(lens)[:-1]]).astype("<u4")
    header = {"DIMENSIONS": [1, 1, 1], "VOXEL_TO_RASMM": np.eye(4).tolist(),
              "NB_VERTICES": int(lens.sum()), "NB_STREAMLINES": len(lens)}
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for name, blob in [("header.json", json.dumps(header).encode()),
                           ("offsets.uint32", offsets.tobytes()),
                           ("positions.3.float16", pos.tobytes())]:
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, blob, compresslevel=9)


# -- the scenes -------------------------------------------------------------------------------------

# Desikan-Killiany names as a person says them.
DK_NAMES = {
    "bankssts": "banks of the superior temporal sulcus", "caudalanteriorcingulate": "caudal anterior cingulate",
    "caudalmiddlefrontal": "caudal middle frontal gyrus", "cuneus": "cuneus", "entorhinal": "entorhinal cortex",
    "fusiform": "fusiform gyrus", "inferiorparietal": "inferior parietal lobule",
    "inferiortemporal": "inferior temporal gyrus", "isthmuscingulate": "isthmus of the cingulate",
    "lateraloccipital": "lateral occipital cortex", "lateralorbitofrontal": "lateral orbitofrontal cortex",
    "lingual": "lingual gyrus", "medialorbitofrontal": "medial orbitofrontal cortex",
    "middletemporal": "middle temporal gyrus", "parahippocampal": "parahippocampal gyrus",
    "paracentral": "paracentral lobule", "parsopercularis": "pars opercularis", "parsorbitalis": "pars orbitalis",
    "parstriangularis": "pars triangularis", "pericalcarine": "pericalcarine cortex",
    "postcentral": "postcentral gyrus", "posteriorcingulate": "posterior cingulate", "precentral": "precentral gyrus",
    "precuneus": "precuneus", "rostralanteriorcingulate": "rostral anterior cingulate",
    "rostralmiddlefrontal": "rostral middle frontal gyrus", "superiorfrontal": "superior frontal gyrus",
    "superiorparietal": "superior parietal lobule", "superiortemporal": "superior temporal gyrus",
    "supramarginal": "supramarginal gyrus", "frontalpole": "frontal pole", "temporalpole": "temporal pole",
    "transversetemporal": "transverse temporal gyrus", "insula": "insula",
}


def cortex(ex, stats, tris_per_hemi):
    lh = nib.load(ERNIE / "m2m_ernie" / "surfaces" / "lh.central.gii")
    rh = nib.load(ERNIE / "m2m_ernie" / "surfaces" / "rh.central.gii")
    ti = ex["central_ti"]
    nl = len(lh.darrays[0].data)
    assert nl + len(rh.darrays[0].data) == len(ti), "central field does not match lh + rh vertex counts"

    vs, fs, fields, labels, entries = [], [], [], [], [(0, "unknown", (200, 196, 190))]
    regions = {}  # per hemisphere, DK key -> (hyphenated readable name, rgb), for the linked labels
    err = {}
    coverage_area = []
    for h, img, field, key0 in [("lh", lh, ti[:nl], 0), ("rh", rh, ti[nl:], 35)]:
        v = img.darrays[0].data.astype(np.float64)
        f = img.darrays[1].data.astype(np.int64)
        coverage_area.append((vertex_areas(v, f), field))
        dv, df = decimate(v, f, tris_per_hemi)
        # Field and label at each decimated vertex, from the full surface under it.
        _, t, w = closest_on_mesh(dv, v, f)
        dfield = (w * field[f[t]]).sum(1)
        dk = ex[f"dk_{h}"][f[t, np.argmax(w, 1)]]
        # Error of the shipped field, judged at every full-resolution vertex.
        _, t2, w2 = closest_on_mesh(v, dv, df)
        shipped = (w2 * quantise_field(dfield)[df[t2]]).sum(1)
        ferr = np.abs(shipped - field)
        mean_d, p99_d, max_d = decimation_error(v, f, dv, df)
        err[h] = {"vertices": [len(v), len(dv)], "triangles": [len(f), len(df)],
                  "surfaceErrorMm": {"mean": round(mean_d, 3), "p99": round(p99_d, 3), "max": round(max_d, 3)},
                  "fieldErrorVm": {"mean": float(f"{ferr.mean():.2g}"), "p99": float(f"{np.percentile(ferr, 99):.2g}"),
                                   "max": float(f"{ferr.max():.2g}")}}
        names = ex[f"dk_names_{h}"]
        ctab = ex[f"dk_ctab_{h}"]
        side = "left" if h == "lh" else "right"
        # Keys: left 1..35, right 36..70, 0 for the medial wall.
        for i in range(1, len(names)):
            readable = DK_NAMES.get(str(names[i]), str(names[i]))
            entries.append((key0 + i, f"{side} {readable}", tuple(int(c) for c in ctab[i])))
            if str(names[i]) != "corpuscallosum":  # the medial wall, not a region
                regions.setdefault(h, {})[i] = (readable.replace(" ", "-"), [int(c) for c in ctab[i]])
        labels.append(np.where(dk > 0, dk + key0, 0))
        fs.append(df + sum(len(x) for x in vs))
        vs.append(dv)
        fields.append(dfield)

    v, f = np.concatenate(vs), np.concatenate(fs)
    field, lab = quantise_field(np.concatenate(fields)), np.concatenate(labels)
    write_gifti(OUT / "cortex.gii", v, f, fields=[("TI_max", field)], labels=("label", lab, entries))
    # The same per-vertex label and field for the page's read-out: the engine's probe on a surface
    # answers with the vertex index only. uint8 label keys, then uint16 field in 2⁻¹⁴ V/m, as a raw
    # deflate stream: a `.gz` name makes some servers add Content-Encoding and the page inflate twice.
    blob = lab.astype("<u1").tobytes() + np.round(field.astype(np.float64) * 2**14).astype("<u2").tobytes()
    z = zlib.compressobj(9, zlib.DEFLATED, -15)
    (OUT / "cortex-vertex.bin").write_bytes(z.compress(blob) + z.flush())

    # Threshold → cm² of cortex at or above it, on the full-resolution surfaces (both hemispheres).
    area = np.concatenate([a for a, _ in coverage_area])
    full = np.concatenate([x for _, x in coverage_area])
    steps = np.round(np.arange(0.035, 0.11751, 0.0025), 4)
    stats["coverage"] = [[float(s), round(float(area[full >= s].sum() / 100), 1)] for s in steps]
    pct = np.percentile(full, [50, 90, 95, 99, 99.9])
    stats["fieldPercentilesVm"] = dict(zip(["p50", "p90", "p95", "p99", "p99.9"], [round(float(p), 4) for p in pct]))
    stats["fieldMaxVm"] = round(float(full.max()), 4)
    stats["cortex"] = err
    return regions


# The head scene's cut: everything beyond a plane facing up and to the left is removed, each
# shell a little deeper than the one outside it, so skin, skull, CSF and cortex step down like
# terraces. The cortex is shared with the other scenes and is cut by the engine at CORTEX_CUT_MM
# (live/runtime.ts uses the same plane).
CUT_NORMAL = np.array([-0.45, 0.0, 0.89]) / np.linalg.norm([-0.45, 0.0, 0.89])
CUT_ORIGIN = np.array([0.0, 10.0, 20.0])
SHELL_CUT_MM = {"skin": 41.0, "skull": 47.0, "csf": 52.0}
TISSUES = [  # key, name, colour (0..255), decimated triangles
    (1, "skin", (205, 170, 145), 24000),
    (2, "skull", (226, 219, 198), 40000),
    (3, "CSF", (150, 168, 190), 30000),
    (4, "white matter", (244, 243, 238), 60000),
    # The montage's colours in the home story: the frontal pair blue, the temporal pair yellow.
    (5, "frontal electrode", (13, 115, 255), 0),
    (6, "temporal electrode", (255, 217, 0), 0),
]


def cut_mesh(v, f, d):
    """Keep the part of a triangle mesh where the signed distance `d` (per vertex) is <= 0, splitting
    the triangles that cross so the edge is exact. Winding is kept; new vertices are shared."""
    inside = d[f] <= 0
    n_in = inside.sum(1)
    keep = [f[n_in == 3]]
    # Rotate each crossing triangle so its odd vertex comes first.
    cross = f[(n_in == 1) | (n_in == 2)]
    ins = d[cross] <= 0
    odd = np.where(ins.sum(1) == 1, np.argmax(ins, 1), np.argmin(ins, 1))
    t = np.stack([cross[np.arange(len(cross)), (odd + i) % 3] for i in range(3)], 1)
    one_in = ins.sum(1) == 1
    edges = np.concatenate([t[:, [0, 1]], t[:, [0, 2]]])
    key, inv = np.unique(np.sort(edges, 1), axis=0, return_inverse=True)
    a, b = key[:, 0], key[:, 1]
    w = d[a] / (d[a] - d[b])
    new = v[a] + w[:, None] * (v[b] - v[a])
    base = len(v)
    p01 = base + inv[: len(t)]
    p02 = base + inv[len(t):]
    o, b1, b2 = t[:, 0], t[:, 1], t[:, 2]
    keep.append(np.stack([o, p01, p02], 1)[one_in])
    two = ~one_in
    keep.append(np.stack([p01, b1, b2], 1)[two])
    keep.append(np.stack([p01, b2, p02], 1)[two])
    return np.concatenate([v, new]), np.concatenate(keep)


def head(ex, stats):
    vs, fs, labs, err = [], [], [], {}
    for key, name, _, tris in TISSUES:
        if name.endswith("electrode"):
            i = 1 if name.startswith("frontal") else 2  # TDCS_1 is the frontal pair (E034, E020)
            parts = [(ex[f"pad_{i}{k}_nodes"].astype(np.float64), ex[f"pad_{i}{k}_tris"].astype(np.int64))
                     for k in (1, 2)]
            n0 = np.cumsum([0] + [len(p[0]) for p in parts])
            v = np.concatenate([p[0] for p in parts])
            f = np.concatenate([p[1] + o for p, o in zip(parts, n0)])
            # A pad over skin the cut removed would float in the air.
            f = f[(v[f].mean(1) - CUT_ORIGIN) @ CUT_NORMAL <= SHELL_CUT_MM["skin"]]
        else:
            short = {"skin": "skin", "skull": "skull", "CSF": "csf", "white matter": "wm"}[name]
            v0 = ex[f"shell_{short}_nodes"].astype(np.float64)
            f0 = ex[f"shell_{short}_tris"].astype(np.int64)
            v, f = decimate(v0, f0, tris)
            mean_d, p99_d, max_d = decimation_error(v0, f0, v, f)
            err[name] = {"triangles": [len(f0), len(f)],
                         "surfaceErrorMm": {"mean": round(mean_d, 3), "p99": round(p99_d, 3), "max": round(max_d, 3)}}
            cut = SHELL_CUT_MM.get(short)
            if cut is not None:
                v, f = cut_mesh(v, f, (v - CUT_ORIGIN) @ CUT_NORMAL - cut)
        fs.append(f + sum(len(x) for x in vs))
        vs.append(v)
        labs.append(np.full(len(v), key))
    v, f, lab = compact_order(np.concatenate(vs), np.concatenate(fs), np.concatenate(labs))
    write_gifti(OUT / "head.gii", v, f, labels=("label", lab, [(k, n, c) for k, n, c, _ in TISSUES]))
    stats["head"] = err


def read_tck(path):
    """MRtrix .tck: a text header, then float32 triples, NaN rows between streamlines, Inf at the end."""
    raw = path.read_bytes()
    head = raw[: raw.index(b"\nEND\n")].decode("latin-1")
    meta = dict(ln.split(": ", 1) for ln in head.splitlines()[1:] if ": " in ln)
    assert meta["datatype"] == "Float32LE", meta["datatype"]
    off = int(meta["file"].split()[1])
    pts = np.frombuffer(raw, "<f4", offset=off)
    pts = pts[: len(pts) // 3 * 3].reshape(-1, 3)
    end = np.flatnonzero(np.isinf(pts[:, 0]))
    pts = pts[: end[0] if len(end) else len(pts)]
    breaks = np.flatnonzero(np.isnan(pts[:, 0]))
    starts = np.concatenate([[0], breaks + 1])[: len(breaks)]
    return pts, starts, breaks


def resample(line, step):
    """Points every `step` mm along a polyline, ends kept."""
    seg = np.linalg.norm(np.diff(line, axis=0), axis=1)
    s = np.concatenate([[0], np.cumsum(seg)])
    t = np.linspace(0, s[-1], max(2, int(round(s[-1] / step)) + 1))
    return np.stack([np.interp(t, s, line[:, i]) for i in range(3)], 1)


def tracts(stats, count=3500, step=3.0, min_len=40.0):
    pts, starts, ends = read_tck(TRACT / "derivatives" / "ti-toolbox" / "tract_validation" / "mrtrix_ref"
                                 / "tracks_ifod2_200k.tck")
    rng = np.random.default_rng(SEED)
    lines = []
    for i in rng.permutation(len(starts)):
        line = pts[starts[i]: ends[i]].astype(np.float64)
        if len(line) > 1 and np.linalg.norm(np.diff(line, axis=0), axis=1).sum() >= min_len:
            lines.append(resample(line, step))
            if len(lines) == count:
                break
    write_trx(OUT / "tracts.trx", lines)
    stats["tracts"] = {"source": len(starts), "kept": len(lines), "stepMm": step, "minLengthMm": min_len,
                       "points": int(sum(len(x) for x in lines))}


def simplify(line, tol, longest=12.0):
    """Douglas-Peucker: the fewest points that stay within `tol` mm, none further apart than `longest`."""
    keep = np.zeros(len(line), bool)
    keep[[0, -1]] = True
    todo = [(0, len(line) - 1)]
    while todo:
        a, b = todo.pop()
        if b - a < 2:
            continue
        u, w = line[b] - line[a], line[a + 1: b] - line[a]
        t = np.clip(w @ u / max(u @ u, 1e-12), 0, 1)
        off = np.linalg.norm(w - t[:, None] * u, axis=1)
        if off.max() > tol:
            k = a + 1 + int(off.argmax())
        elif u @ u > longest**2:
            k = (a + b) // 2
        else:
            continue
        keep[k] = True
        todo += [(a, k), (k, b)]
    return line[keep]


def tensorlines(seeds, tensor, affine, brain, step=1.0, puncture=0.5, fa_seed=0.2, fa_stop=0.1, bend=30.0, steps=250):
    """Streamlines through a tensor volume (Weinstein 1999): along the main direction where there is a
    clear one, and where there is not, the way the line was already going, deflected by the tensor.

    `tensor` is FSL's six components in FSL's basis: voxel axes, the first flipped when the affine is
    right-handed. The other three choices of axis give streamlines half as long.
    """
    rot = affine[:3, :3] / np.linalg.norm(affine[:3, :3], axis=0)
    if np.linalg.det(rot) > 0:
        rot[:, 0] *= -1
    to_voxel = np.linalg.inv(affine)
    top = np.array(brain.shape)

    def at(p):
        """Trilinear tensor at world points, in world axes: (FA, linearity, main direction, tensor)."""
        q = (to_voxel[:3, :3] @ p.T).T + to_voxel[:3, 3]
        i = np.clip(np.floor(q).astype(int), 0, top - 2)
        f = np.clip(q - i, 0, 1)
        c = np.zeros((len(p), 6))
        for d in np.ndindex(2, 2, 2):
            w = np.prod(np.where(d, f, 1 - f), axis=1)
            c += w[:, None] * tensor[i[:, 0] + d[0], i[:, 1] + d[1], i[:, 2] + d[2]]
        m = rot @ c[:, [0, 1, 2, 1, 3, 4, 2, 4, 5]].reshape(-1, 3, 3) @ rot.T
        w, v = np.linalg.eigh(m)
        real = w[:, 2] > 0
        size = np.maximum(np.sqrt((w**2).sum(1)), 1e-12)
        fa = np.where(real, np.sqrt(1.5 * ((w - w.mean(1, keepdims=True)) ** 2).sum(1)) / size, 0)
        linear = np.where(real, (w[:, 2] - w[:, 1]) / np.maximum(w[:, 2], 1e-12), 0)
        return fa, np.clip(linear, 0, 1)[:, None], v[:, :, 2], m

    def unit(x):
        return x / np.maximum(np.linalg.norm(x, axis=1, keepdims=True), 1e-12)

    def heading(p, d):
        fa, linear, main, m = at(p)
        main = main * np.where((main * d).sum(1, keepdims=True) < 0, -1, 1)
        deflected = unit(np.einsum("nij,nj->ni", m, d))
        return fa, unit(linear * main + (1 - linear) * ((1 - puncture) * d + puncture * deflected))

    def inside(p):
        i = np.clip(np.round((to_voxel[:3, :3] @ p.T).T + to_voxel[:3, 3]).astype(int), 0, top - 1)
        return brain[i[:, 0], i[:, 1], i[:, 2]]

    fa, _, main, _ = at(seeds)
    halves = []
    for sign in (1, -1):
        p, d, live = seeds.copy(), main * sign, fa >= fa_seed
        path = np.full((steps, len(seeds), 3), np.nan)
        path[0] = p
        for k in range(1, steps):
            ix = np.flatnonzero(live)
            if not len(ix):
                break
            _, half = heading(p[ix], d[ix])
            fa_mid, go = heading(p[ix] + 0.5 * step * half, d[ix])
            q = p[ix] + step * go
            ok = (fa_mid >= fa_stop) & ((go * d[ix]).sum(1) >= np.cos(np.radians(bend))) & inside(q)
            live[ix[~ok]] = False
            p[ix[ok]], d[ix[ok]] = q[ok], go[ok]
            path[k, ix[ok]] = q[ok]
        halves.append(path)
    ahead, behind = halves
    return [np.concatenate([b[~np.isnan(b[:, 0])][:0:-1], a[~np.isnan(a[:, 0])]])
            for a, b in zip(ahead.transpose(1, 0, 2), behind.transpose(1, 0, 2))]


# The page counts and draws the fibres that pass this close to the crosshair (runtime.ts, FIBRE_MM).
FIBRE_MM = 5.0


def fibres(stats, count=6000, seeds=9000, min_len=40.0, max_len=250.0, tol=0.3):
    """A tractogram of ernie's own head, so the linked slices never show one person's fibres on another's scan."""
    img = nib.load(ERNIE / "m2m_ernie" / "DTI_coregT1_tensor.nii.gz")
    lab = np.asarray(nib.load(DATA / "m2m_ernie" / "segmentation" / "labeling.nii.gz").dataobj).round().astype(int)
    assert img.shape[:3] == lab.shape
    tensor = np.asarray(img.dataobj, np.float32)
    # FreeSurfer ids below 500 are brain; the rest, and the ventricles and CSF, end a fibre.
    brain = (lab > 0) & (lab < 500) & ~np.isin(lab, [4, 5, 14, 15, 24, 43, 44])
    rng = np.random.default_rng(SEED)
    white = np.argwhere(np.isin(lab, [2, 41, 7, 46, 16, 28, 60, 77]))
    at = white[rng.choice(len(white), seeds, replace=False)] + rng.uniform(-0.5, 0.5, (seeds, 3))
    lines = tensorlines((img.affine[:3, :3] @ at.T).T + img.affine[:3, 3], tensor, img.affine, brain)
    long_enough = [x for x in lines if min_len <= len(x) - 1 <= max_len]
    kept = [simplify(x, tol).astype("<f2").astype(np.float64) for x in long_enough[:count]]
    assert len(kept) == count, f"{len(kept)} of {count}: more seeds needed"
    write_trx(OUT / "fibres.trx", kept)
    stats["fibres"] = {"seeds": seeds, "kept": count, "minLengthMm": min_len, "maxLengthMm": max_len,
                       "medianLengthMm": float(np.median([len(x) - 1 for x in long_enough[:count]])),
                       "toleranceMm": tol, "points": int(sum(len(x) for x in kept))}
    return kept


def near(lines, p, mm=FIBRE_MM):
    """How many polylines pass within `mm` of a point."""
    a = np.concatenate([x[:-1] for x in lines])
    u = np.concatenate([np.diff(x, axis=0) for x in lines])
    t = np.clip(((p - a) * u).sum(1) / np.maximum((u * u).sum(1), 1e-12), 0, 1)
    hit = ((a + t[:, None] * u - p) ** 2).sum(1) <= mm**2
    return len(np.unique(np.repeat(np.arange(len(lines)), [len(x) - 1 for x in lines])[hit]))


# Shown in the linked slices: the cortical regions, deep nuclei, hippocampus, amygdala, ventricles,
# brain stem and cerebellum. White matter, CSF, bone, skin and the rest stay unpainted.
SHOWN = ("ctx-", "Cerebral-Cortex", "Thalamus", "Caudate", "Putamen", "Pallidum", "Accumbens",
         "VentralDC", "Hippocampus", "Amygdala", "Ventricle", "Inf-Lat-Vent", "Brain-Stem",
         "Cerebellum-Cortex")


def linked(ex, stats, cortex_names, lines):
    """T1 (7-bit, windowed), the labelling with DK40 regions in the cortex and the field, cropped above the chin."""
    t1 = nib.load(DATA / "m2m_ernie" / "T1.nii.gz")
    lab = nib.load(DATA / "m2m_ernie" / "segmentation" / "labeling.nii.gz")
    assert np.allclose(t1.affine, lab.affine, atol=1e-3) and t1.shape == lab.shape
    a = np.asarray(t1.dataobj, np.float32)
    head = np.nonzero(a > 1500)
    lo = [max(0, int(i.min()) - 2) for i in head]
    hi = [min(n, int(i.max()) + 3) for i, n in zip(head, a.shape)]
    # Everything below 108 mm under the origin is neck: no pane looks there.
    s_axis = int(np.argmax(np.abs(t1.affine[2, :3])))
    sign = np.sign(t1.affine[2, s_axis])
    cut = int(round((-108 - t1.affine[2, 3]) / t1.affine[2, s_axis]))
    if sign > 0:
        lo[s_axis] = max(lo[s_axis], cut)
    else:
        hi[s_axis] = min(hi[s_axis], cut + 1)
    box = tuple(slice(l, h) for l, h in zip(lo, hi))
    affine = t1.affine.copy()
    affine[:3, 3] = t1.affine[:3, :3] @ np.array(lo) + t1.affine[:3, 3]

    lo_w, hi_w = 1500.0, 24800.0
    # The T1 is the bulk of the scene: 1.25 mm voxels and 7 bits keep it near 2 MB. The panes show
    # about 2 device pixels per millimetre, so the loss is a slight softening, not a visible grid.
    # The labels and the field share that grid.
    step = 1.25
    grid = [np.arange(0, h - l - 1, step) for l, h in zip(lo, hi)]
    coords = np.stack(np.meshgrid(*[g + l for g, l in zip(grid, lo)], indexing="ij"))
    t = ndimage.map_coordinates(a, coords, order=1)
    t7 = (np.round(np.clip((t - lo_w) / (hi_w - lo_w), 0, 1) * 254).astype(np.uint8) // 2) * 2
    t_affine = affine.copy()
    t_affine[:3, :3] *= step
    write_nifti(OUT / "t1.nii.gz", t7, t_affine, slope=(hi_w - lo_w) / 254, inter=lo_w)

    ti = np.round(ndimage.map_coordinates(ex["ti_volume"], coords, order=1) * 1000).astype(np.uint16)
    write_nifti(OUT / "field.nii.gz", ti, t_affine, slope=0.001)

    ids = ndimage.map_coordinates(np.asarray(lab.dataobj, np.float32), coords, order=0).round().astype(np.uint16)
    # Names only matter inside the head; air and the scanner background say nothing.
    ids[np.isin(ids, [501, 517])] = 0
    names = {}
    for ln in (DATA / "m2m_ernie" / "segmentation" / "labeling_LUT.txt").read_text().splitlines():
        if ln.strip() and not ln.startswith("#"):
            k, name, *rgba = ln.split()
            names[int(k)] = (name, [int(x) for x in rgba])

    # Each cortex voxel takes the DK40 region of the nearest vertex of its hemisphere's full-resolution
    # central surface, as FreeSurfer's ctx-lh-*/ctx-rh-* do (ids 1000 + key, 2000 + key); unknown and
    # the medial wall keep the generic cortex label.
    world = np.einsum("ij,j...->...i", t_affine[:3, :3], np.indices(ids.shape)) + t_affine[:3, 3]
    region_mm = []
    for h, cortex_id, base in [("lh", 3, 1000), ("rh", 42, 2000)]:
        v = nib.load(ERNIE / "m2m_ernie" / "surfaces" / f"{h}.central.gii").darrays[0].data
        vox = ids == cortex_id
        d, i = cKDTree(v).query(world[vox])
        dk = ex[f"dk_{h}"][i]
        named = np.isin(dk, list(cortex_names[h]))
        region_mm.append(d[named])
        ids[vox] = np.where(named, base + dk, cortex_id)
        for k, (name, rgb) in cortex_names[h].items():
            names[base + k] = (f"ctx-{h}-{name}", [*rgb, 255])
    d = np.concatenate(region_mm)

    keep, dense = np.unique(ids, return_inverse=True)
    dense = dense.reshape(ids.shape).astype(np.uint8)
    assert len(keep) < 256
    write_nifti(OUT / "labels.nii.gz", dense, t_affine)
    rows = [f"{i} {names[k][0]} {' '.join(map(str, names[k][1]))}" for i, k in enumerate(keep) if k in names]
    (OUT / "labels_LUT.txt").write_text("#No. Label Name: R G B A\n" + "\n".join(rows) + "\n")

    # Where the crosshair starts: the voxel of the left insula, the montage's target, that says most in
    # all three layers (field, fibres close by, shown structures its slices cross; each against its best).
    shown = np.array([i for i, k in enumerate(keep) if k in names and names[k][0].startswith(SHOWN)])
    per_axis = [[set(np.unique(np.take(dense, n, axis=ax))) & set(shown) for n in range(dense.shape[ax])]
                for ax in range(3)]
    insula = next(i for i, k in enumerate(keep) if k in names and names[k][0] == "ctx-lh-insula")
    inside = np.argwhere(dense == insula)
    strong = inside[np.argsort(-ti[tuple(inside.T)].astype(int), kind="stable")[: len(inside) // 4]]
    says = np.array([[ti[tuple(v)], near(lines, t_affine[:3, :3] @ v + t_affine[:3, 3]),
                      len(per_axis[0][v[0]] | per_axis[1][v[1]] | per_axis[2][v[2]])] for v in strong], float)
    best = int(np.argmax((says / says.max(0)).sum(1)))
    # What the page must read there, for its test.
    stats["linkedCursor"] = {"ras": [round(float(x), 3) for x in t_affine[:3, :3] @ strong[best] + t_affine[:3, 3]],
                             "region": names[keep[insula]][0], "fieldVm": says[best, 0] / 1000,
                             "fibres": int(says[best, 1]), "structures": int(says[best, 2])}
    stats["linked"] = {"t1Shape": list(t7.shape), "cropVoxels": [lo, hi], "labels": len(keep),
                       "cortexToSurfaceMm": {"mean": round(float(d.mean()), 2), "p99": round(float(np.percentile(d, 99)), 2),
                                             "max": round(float(d.max()), 2)},
                       "t1WindowClippedFraction": round(float((a[box] > hi_w).sum() / max(1, (a[box] > lo_w).sum())), 4)}


NOTICE = """The data behind the live scenes on the Tetravox home page.

Written by website/scripts/demo/build.py; regenerate rather than edit. stats.json holds the
measurements the build printed (decimation and field errors, coverage, sizes).

ernie, the SimNIBS example head (© SimNIBS developers 2024, CC BY-NC 4.0, release v4.1 of
https://github.com/simnibs/example-dataset). These files are derived from it and are CC BY-NC 4.0,
for non-commercial use only:

  cortex.gii        both central (mid-cortical) surfaces, quadric-decimated to 60,000 triangles a
                    hemisphere; node field TI_max (V/m) of the L_Insula temporal-interference
                    simulation; node labels of the Desikan-Killiany atlas (SimNIBS atlas2subject
                    'DK40') with the atlas's own colour table. Coordinates are int16 on a 1/32 mm
                    grid with the scale in the GIfTI transform.
  cortex-vertex.bin the same labels (uint8) and TI_max (uint16, 1/16384 V/m) per vertex, raw
                    deflate, for the page's read-out.
  head.gii          skin, compact bone, CSF and white-matter boundaries of ernie.msh, decimated,
                    cut by a plane (each shell deeper than the one outside it), and the four
                    electrode pads of the montage from the two high-frequency simulations; node
                    labels name the tissue.
  t1.nii.gz         ernie's T1, cropped to the head above the chin, resampled to 1.25 mm, windowed
                    1500 to 24800 and stored in 7 bits with the scaling in scl_slope/scl_inter.
  labels.nii.gz     ernie's segmentation labelling on the same grid, with each cortex voxel given
                    the Desikan-Killiany region of the nearest vertex of its hemisphere's central
                    surface (ctx-lh-*, ctx-rh-*, the colours of cortex.gii); ids renumbered densely;
  labels_LUT.txt    its names and colours (FreeSurfer colour-table format).
  field.nii.gz      TI_max of the same L_Insula simulation in grey and white matter, interpolated
                    linearly onto the T1's grid, in steps of 0.001 V/m.
  fibres.trx        6,000 streamlines of 40 to 250 mm, seeded at random in white matter (fixed seed)
                    and tracked by this script through ernie's diffusion tensors as SimNIBS ships
                    them: tensorlines in 1 mm steps, ended by FA below 0.1, a bend over 30 degrees or
                    the edge of the brain; thinned to within 0.3 mm, float16 RAS-mm positions.

sub-CHN, diffusion MRI from OpenNeuro (OpenNeuro publishes its public datasets under CC0),
preprocessed with QSIPrep and tracked with MRtrix3 (iFOD2, 200,000 streamlines):

  tracts.trx        3,500 streamlines of at least 40 mm chosen with a fixed seed, resampled every
                    3 mm, float16 RAS-mm positions.
"""


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    cached = os.environ.get("DEMO_EXTRACT")  # reuse an extract.npz while iterating
    if cached:
        ex = dict(np.load(cached))
    else:
        with tempfile.TemporaryDirectory() as tmp:
            npz = Path(tmp) / "extract.npz"
            py = os.environ.get("SIMNIBS_PYTHON", "simnibs_python")
            subprocess.run([py, str(HERE / "simnibs_extract.py"), str(npz)], check=True)
            ex = dict(np.load(npz))

    stats = {}
    cortex_names = cortex(ex, stats, tris_per_hemi=int(os.environ.get("DEMO_CORTEX_TRIS", 60000)))
    linked(ex, stats, cortex_names, fibres(stats))
    head(ex, stats)
    tracts(stats)

    (OUT / "NOTICE").write_text(NOTICE)
    stats["bytes"] = {p.name: p.stat().st_size for p in sorted(OUT.iterdir()) if p.name not in ("NOTICE", "stats.json")}
    (OUT / "stats.json").write_text(json.dumps(stats, indent=1) + "\n")
    print(json.dumps(stats, indent=1))


if __name__ == "__main__":
    main()
