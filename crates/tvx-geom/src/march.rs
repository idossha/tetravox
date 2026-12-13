//! `marching_tets` and `marching_cubes` (§6.3).
//!
//! Both go through **one** simplex kernel. A cube is cut into six tets around its main diagonal
//! (the Freudenthal decomposition, `0-7`), which every neighbouring cell agrees on, so the result
//! is watertight without a 256-entry case table — and without the risk of one wrong row in one.
//! It costs more triangles than a tuned marching-cubes table; §6.3 asks for a correct surface, and
//! the isosurface *layer* is Phase 2's, so that is the trade taken here (see `docs/DECISIONS.md`).

use crate::util::{
    bounds_of, cross, dot, finish, grow, normalize, sub, tet_gmsh_number, EMPTY_AABB,
};
use crate::{OrientReport, SurfaceBuffers, SurfaceVariant, TagRange};
use tvx_core::{BitMask, Error, Phase, ProgressSink, Result};
use tvx_mesh_io::Mesh;
use tvx_nifti::Volume;

/// The six tets of the Freudenthal decomposition of a cube, as corner ordinals
/// `n = i + 2j + 4k`. All six share the `0-7` diagonal.
const CUBE_TETS: [[usize; 4]; 6] = [
    [0, 1, 3, 7],
    [0, 3, 2, 7],
    [0, 2, 6, 7],
    [0, 6, 4, 7],
    [0, 4, 5, 7],
    [0, 5, 1, 7],
];

/// One tet's cut polygon: 0, 3 or 4 points, wound so the normal points away from the `>= iso`
/// side. Each point is `(position, a, b)`: it lies on the edge between tet corners `a` (the `>= iso`
/// end) and `b`, and is interpolated from `a`, so two tets sharing that edge produce the same bits.
fn tet_polygon(v: [[f32; 3]; 4], d: [f32; 4]) -> ([([f32; 3], usize, usize); 4], usize) {
    let mut poly = [([0.0f32; 3], 0usize, 0usize); 4];
    let mut pos = [0usize; 4];
    let mut neg = [0usize; 4];
    let (mut np, mut nn) = (0usize, 0usize);
    for (k, &dk) in d.iter().enumerate() {
        if dk >= 0.0 {
            pos[np] = k;
            np += 1;
        } else {
            neg[nn] = k;
            nn += 1;
        }
    }
    if np == 0 || np == 4 {
        return (poly, 0);
    }
    let point = |a: usize, b: usize| -> ([f32; 3], usize, usize) {
        let t = d[a] / (d[a] - d[b]);
        let p = [
            v[a][0] + (v[b][0] - v[a][0]) * t,
            v[a][1] + (v[b][1] - v[a][1]) * t,
            v[a][2] + (v[b][2] - v[a][2]) * t,
        ];
        (p, a, b)
    };

    let len = if np == 1 {
        let a = pos[0];
        poly[0] = point(a, neg[0]);
        poly[1] = point(a, neg[1]);
        poly[2] = point(a, neg[2]);
        3
    } else if nn == 1 {
        let b = neg[0];
        poly[0] = point(pos[0], b);
        poly[1] = point(pos[1], b);
        poly[2] = point(pos[2], b);
        3
    } else {
        let (a, bb) = (pos[0], pos[1]);
        let (c, dd) = (neg[0], neg[1]);
        poly[0] = point(a, c);
        poly[1] = point(a, dd);
        poly[2] = point(bb, dd);
        poly[3] = point(bb, c);
        4
    };

    // Wind so the normal points away from the >= iso side: the surface faces "outward" from the
    // solid, which is what a headlight shader expects.
    let inside = {
        let mut c = [0.0f32; 3];
        for k in 0..np {
            for a in 0..3 {
                c[a] += v[pos[k]][a];
            }
        }
        [c[0] / np as f32, c[1] / np as f32, c[2] / np as f32]
    };
    let n = cross(sub(poly[1].0, poly[0].0), sub(poly[2].0, poly[0].0));
    if dot(n, sub(inside, poly[0].0)) > 0.0 {
        poly[..len].reverse();
    }
    (poly, len)
}

/// One tet's contribution to a triangle soup: 0, 1 or 2 triangles, as `(position, weld key)`.
fn slice_tet(v: [[f32; 3]; 4], d: [f32; 4], id: [u64; 4], out: &mut Vec<([f32; 3], u64)>) -> usize {
    let (poly, len) = tet_polygon(v, d);
    // The weld key is the *edge*, so two tets sharing it produce the same key regardless of which
    // end they walked from.
    let key = |a: usize, b: usize| {
        let (lo, hi) = if id[a] <= id[b] {
            (id[a], id[b])
        } else {
            (id[b], id[a])
        };
        lo.wrapping_mul(0x9E37_79B9_7F4A_7C15).wrapping_add(hi)
    };
    for i in 1..len.saturating_sub(1) {
        for (p, a, b) in [poly[0], poly[i], poly[i + 1]] {
            out.push((p, key(a, b)));
        }
    }
    len.saturating_sub(2)
}

/// Turn a raw triangle soup into [`SurfaceBuffers`], welding vertices when `smooth`.
fn build(
    soup: Vec<([f32; 3], u64)>,
    owner_elm: Vec<u32>,
    face_tag: Vec<i32>,
    smooth: bool,
) -> SurfaceBuffers {
    let ntri = owner_elm.len();
    let per_tag = if ntri == 0 {
        Vec::new()
    } else {
        // Marching output is single-tag by construction (one isovalue), so one range covers it.
        vec![TagRange {
            tag: face_tag.first().copied().unwrap_or(0),
            first: 0,
            count: (ntri * 3) as u32,
        }]
    };
    let bounds = bounds_of(&soup.iter().map(|s| s.0).collect::<Vec<_>>());

    if !smooth {
        let mut positions = Vec::with_capacity(soup.len() * 3);
        for (p, _) in &soup {
            positions.extend_from_slice(p);
        }
        let mut normals = vec![0.0f32; positions.len()];
        for t in 0..ntri {
            let g = |k: usize| soup[t * 3 + k].0;
            let n = normalize(cross(sub(g(1), g(0)), sub(g(2), g(0))));
            for k in 0..3 {
                normals[(t * 3 + k) * 3..(t * 3 + k) * 3 + 3].copy_from_slice(&n);
            }
        }
        return SurfaceBuffers {
            variant: SurfaceVariant::Deindexed,
            positions,
            normals,
            indices: None,
            node_index: None,
            corner: Some((0..ntri).flat_map(|_| [0u8, 1, 2]).collect()),
            owner_elm,
            face_tag,
            edge_mask: None,
            per_tag,
            orient: OrientReport::default(),
            bounds,
        };
    }

    // Weld on the edge key. Sorting rather than hashing keeps the output independent of any map's
    // iteration order (§6.3's determinism rule).
    let mut keys: Vec<u64> = soup.iter().map(|s| s.1).collect();
    keys.sort_unstable();
    keys.dedup();
    let mut positions = vec![0.0f32; keys.len() * 3];
    let mut indices = Vec::with_capacity(soup.len());
    for (p, k) in &soup {
        let i = keys.binary_search(k).expect("key present");
        positions[i * 3..i * 3 + 3].copy_from_slice(p);
        indices.push(i as u32);
    }
    let mut normals = vec![0.0f32; keys.len() * 3];
    for tri in indices.chunks_exact(3) {
        let g = |k: usize| {
            let b = tri[k] as usize * 3;
            [positions[b], positions[b + 1], positions[b + 2]]
        };
        let n = cross(sub(g(1), g(0)), sub(g(2), g(0)));
        for &k in tri {
            let o = k as usize * 3;
            normals[o] += n[0];
            normals[o + 1] += n[1];
            normals[o + 2] += n[2];
        }
    }
    for i in 0..keys.len() {
        let n = normalize([normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]]);
        normals[i * 3..i * 3 + 3].copy_from_slice(&n);
    }
    SurfaceBuffers {
        variant: SurfaceVariant::Indexed,
        positions,
        normals,
        indices: Some(indices),
        // Welded isosurface vertices sit on edges, not on mesh nodes, so there is no internal node
        // row to point at.
        node_index: None,
        corner: None,
        owner_elm,
        face_tag,
        edge_mask: None,
        per_tag,
        orient: OrientReport::default(),
        bounds,
    }
}

/// Isosurface of a node field over the (optionally masked) tets (§6.3).
pub fn marching_tets(
    mesh: &Mesh,
    node_field: &[f32],
    iso: f32,
    mask: Option<&BitMask>,
    p: &mut dyn ProgressSink,
) -> Result<SurfaceBuffers> {
    if node_field.len() < mesh.nodes.len() {
        return Err(Error::Parse(format!(
            "marching_tets: node_field has {} values, need {}",
            node_field.len(),
            mesh.nodes.len()
        )));
    }
    let n = mesh.tets.len();
    p.report(Phase::Topology, 0, n as u64);
    let mut soup = Vec::new();
    let mut owner = Vec::new();
    let mut tag = Vec::new();
    for (j, tet) in mesh.tets.iter().enumerate() {
        if mask.is_some_and(|m| !m.get(j)) {
            continue;
        }
        if j % 1_000_000 == 0 && p.aborted() {
            return Err(Error::Cancelled);
        }
        let v = [
            mesh.nodes[tet[0] as usize],
            mesh.nodes[tet[1] as usize],
            mesh.nodes[tet[2] as usize],
            mesh.nodes[tet[3] as usize],
        ];
        let d = [
            node_field[tet[0] as usize] - iso,
            node_field[tet[1] as usize] - iso,
            node_field[tet[2] as usize] - iso,
            node_field[tet[3] as usize] - iso,
        ];
        if d.iter().any(|x| !x.is_finite()) {
            continue;
        }
        let id = [
            u64::from(tet[0]),
            u64::from(tet[1]),
            u64::from(tet[2]),
            u64::from(tet[3]),
        ];
        if owner.len() + 2 > MAX_ISO_TRIANGLES {
            return Err(too_many(MAX_ISO_TRIANGLES));
        }
        let added = slice_tet(v, d, id, &mut soup);
        for _ in 0..added {
            owner.push(tet_gmsh_number(mesh, j));
            tag.push(mesh.tet_tags[j]);
        }
    }
    p.report(Phase::Topology, n as u64, n as u64);
    // Deindexed: §6.3 gives `marching_tets` no `smooth` flag, and face normals are the honest
    // reading of an isosurface through a piecewise-linear field.
    Ok(build(soup, owner, tag, false))
}

/// Isosurface of one frame of a volume (§6.3).
pub fn marching_cubes(
    vol: &Volume,
    vol_index: usize,
    iso: f32,
    smooth: bool,
    p: &mut dyn ProgressSink,
) -> Result<SurfaceBuffers> {
    marching_cubes_inner(vol, vol_index, iso, smooth, None, MAX_ISO_TRIANGLES, p)
}

/// The surface of **one label** of a label volume (§6.3, added 2026-08-28 for §4.4's `iso3d`).
///
/// A label volume's samples are ids, not a field, so the level set `value >= k - 0.5` is the union
/// of every label `>= k` — nothing like region `k` unless the ids happen to nest, which they do not
/// (`final_tissues` is 1 WM, 2 GM, 3 CSF, 5 scalp, 7 compact bone … `[DATA]`). Isolating a region
/// therefore has to happen **at the sample**: the volume is read through
/// `value == label ? 1 : 0` and marched at `0.5`, which is the region's own boundary and nothing
/// else's.
///
/// A separate function rather than an argument on [`marching_cubes`], because §6's signatures are
/// frozen and this is additive. `label` is compared in **physical** units (post `scl_slope` /
/// `scl_inter`, like every other sample this module reads) with a half-unit tolerance, so an id
/// that survives a float round trip — `labeling.nii.gz` is a float32 label volume `[DATA]` — still
/// matches exactly one id.
pub fn marching_cubes_label(
    vol: &Volume,
    vol_index: usize,
    label: f32,
    smooth: bool,
    p: &mut dyn ProgressSink,
) -> Result<SurfaceBuffers> {
    marching_cubes_inner(
        vol,
        vol_index,
        0.5,
        smooth,
        Some(label),
        MAX_ISO_TRIANGLES,
        p,
    )
}

/// The most triangles one marching-cubes surface may have (§6.3, 2026-12-11).
///
/// Past it the build stops and returns `Error::Unsupported` — an answer, not a trap — rather than growing until wasm32's
/// linear memory runs out: a CT marched near air (−1000 HU) is scanner noise in every cell, 91 M
/// triangles `[MEAS]`, and that used to trap the worker and take the dataset with it. 2^24 keeps a
/// surface's buffers near 0.5 GB and fits the 12.6 M-triangle skin of the same CT at −400 HU.
const MAX_ISO_TRIANGLES: usize = 1 << 24;

fn too_many(max: usize) -> Error {
    Error::Unsupported(format!(
        "this level would make a surface of more than {max} triangles, too many to build; \
         a level inside the image's noise does this"
    ))
}

fn check_frame(vol: &Volume, vol_index: usize) -> Result<()> {
    let [nx, ny, nz] = vol.dims;
    let voxels = nx * ny * nz;
    if vol_index >= vol.nvols || voxels == 0 {
        return Err(Error::Parse(format!(
            "marching_cubes: frame {vol_index} of a {}-frame {nx}x{ny}x{nz} volume",
            vol.nvols
        )));
    }
    if crate::voxel::len(&vol.data) < voxels * (vol_index + 1) {
        return Err(Error::Parse(
            "marching_cubes: volume is shorter than its dims".into(),
        ));
    }
    Ok(())
}

/// One z-plane of physical samples, read once, and how each compares with `iso`: the dtype match and
/// slope/intercept would otherwise run eight times per cell, and most cells are rejected on the
/// flags alone. Bit 0: `v <= iso`; bit 1: `v >= iso`; bit 2: `v - iso` is not finite.
fn plane_reader(
    vol: &Volume,
    vol_index: usize,
    iso: f32,
    label: Option<f32>,
) -> impl Fn(&mut Vec<f32>, &mut Vec<u8>, usize) + '_ {
    let plane = vol.dims[0] * vol.dims[1];
    let base = vol_index * plane * vol.dims[2];
    move |out: &mut Vec<f32>, flags: &mut Vec<u8>, k: usize| {
        out.resize(plane, 0.0);
        crate::voxel::raw_run(&vol.data, base + k * plane, out);
        flags.clear();
        for v in out.iter_mut() {
            *v = *v * vol.scl_slope + vol.scl_inter;
            if let Some(target) = label {
                // Binarised: 1 inside the region, 0 everywhere else, so `iso = 0.5` is that
                // region's own boundary and no other's.
                *v = if (*v - target).abs() < 0.5 { 1.0 } else { 0.0 };
            }
            flags.push(
                u8::from(*v <= iso)
                    | u8::from(*v >= iso) << 1
                    | u8::from(!(*v - iso).is_finite()) << 2,
            );
        }
    }
}

/// Exactly how many triangles `marching_cubes_inner` would emit at `iso`, stopping as soon as the
/// count passes `max`. Flags only — no positions, no allocation past two planes — so asking costs a
/// fraction of a build, and a level inside noise is answered without growing its surface.
fn count_triangles(vol: &Volume, vol_index: usize, iso: f32, max: usize) -> usize {
    // Per cell: which corners are `>= iso`, as corner-ordinal bits → the cell's triangle count.
    // `tet_polygon` cuts a tet with 1 or 3 corners `>= iso` into one triangle and with 2 into two.
    let mut per_cell = [0u8; 256];
    for (mask, n) in per_cell.iter_mut().enumerate() {
        for t in CUBE_TETS {
            *n += match t.iter().filter(|&&c| mask >> c & 1 == 1).count() {
                1 | 3 => 1,
                2 => 2,
                _ => 0,
            };
        }
    }
    let [nx, ny, nz] = vol.dims;
    let fill = plane_reader(vol, vol_index, iso, None);
    let (mut lower, mut upper) = (Vec::new(), Vec::new());
    let (mut lower_f, mut upper_f) = (Vec::new(), Vec::new());
    fill(&mut lower, &mut lower_f, 0);
    let mut n = 0usize;
    for k in 0..nz.saturating_sub(1) {
        fill(&mut upper, &mut upper_f, k + 1);
        for j in 0..ny.saturating_sub(1) {
            for i in 0..nx.saturating_sub(1) {
                let (r0, r1) = (j * nx + i, (j + 1) * nx + i);
                let c = [
                    lower_f[r0],
                    lower_f[r0 + 1],
                    lower_f[r1],
                    lower_f[r1 + 1],
                    upper_f[r0],
                    upper_f[r0 + 1],
                    upper_f[r1],
                    upper_f[r1 + 1],
                ];
                if c.iter().fold(0, |a, &f| a | f) != 3 {
                    continue;
                }
                let ge = c
                    .iter()
                    .enumerate()
                    .fold(0usize, |m, (b, &f)| m | usize::from(f >> 1 & 1) << b);
                n += usize::from(per_cell[ge]);
            }
        }
        if n > max {
            return n;
        }
        std::mem::swap(&mut lower, &mut upper);
        std::mem::swap(&mut lower_f, &mut upper_f);
    }
    n
}

/// Frame `vol_index` averaged over `f`×`f`×`f` blocks, as a one-frame f32 volume in the **same world
/// space**: the reduced voxel `(I, J, K)` sits at the centre of the block it averages. Trailing
/// voxels that do not fill a block are dropped, so every reduced sample is a full block's mean and
/// sits exactly where its affine says. `None` when a reduced axis would have fewer than two samples.
fn block_mean(vol: &Volume, vol_index: usize, f: usize) -> Option<Volume> {
    let [nx, ny, nz] = vol.dims;
    let [mx, my, mz] = [nx / f, ny / f, nz / f];
    if mx < 2 || my < 2 || mz < 2 {
        return None;
    }
    let plane = nx * ny;
    let base = vol_index * plane * nz;
    let mut row = vec![0.0f32; plane];
    let mut sum = vec![0.0f64; mx * my];
    let mut cnt = vec![0u32; mx * my];
    let mut data = Vec::with_capacity(mx * my * mz);
    for kk in 0..mz {
        sum.fill(0.0);
        cnt.fill(0);
        for k in kk * f..kk * f + f {
            crate::voxel::raw_run(&vol.data, base + k * plane, &mut row);
            for j in 0..my * f {
                for i in 0..mx * f {
                    let v = row[j * nx + i] * vol.scl_slope + vol.scl_inter;
                    if v.is_finite() {
                        let at = (j / f) * mx + i / f;
                        sum[at] += f64::from(v);
                        cnt[at] += 1;
                    }
                }
            }
        }
        // A block with no finite sample stays non-finite, so its cells are skipped as before.
        data.extend(sum.iter().zip(&cnt).map(|(&s, &c)| {
            if c == 0 {
                f32::NAN
            } else {
                (s / f64::from(c)) as f32
            }
        }));
    }
    let a = &vol.affine;
    let half = (f as f64 - 1.0) / 2.0;
    let mut affine = *a;
    for r in 0..3 {
        for c in 0..3 {
            affine[r][c] = a[r][c] * f as f64;
        }
        affine[r][3] = a[r][3] + (a[r][0] + a[r][1] + a[r][2]) * half;
    }
    Some(Volume {
        dims: [mx, my, mz],
        nvols: 1,
        affine,
        spacing: vol.spacing.map(|s| s * f as f64),
        datatype: tvx_nifti::DataType::F32,
        data: tvx_nifti::VolumeData::F32(data),
        scl_slope: 1.0,
        scl_inter: 0.0,
        cal_min: 0.0,
        cal_max: 0.0,
        intent_code: 0,
        intent_name: String::new(),
        descrip: String::new(),
        xyz_units: vol.xyz_units,
        is_label: false,
        header_json: String::new(),
    })
}

/// [`marching_cubes`], except that a level whose surface would pass the triangle cap is built over
/// the volume block-averaged by the smallest factor in `2..=max_reduction` that fits (§6.3,
/// 2026-12-12). Returns the surface and the factor it was built at — 1 is full resolution and the
/// same surface `marching_cubes` returns. The factor is chosen by counting, never by building and
/// failing; averaging also suppresses the noise that made the full-resolution count explode.
/// `Error::Unsupported` only when no factor up to `max_reduction` fits. A reduced surface's
/// `owner_elm` numbers the reduced grid's cells.
pub fn marching_cubes_fit(
    vol: &Volume,
    vol_index: usize,
    iso: f32,
    smooth: bool,
    max_reduction: usize,
    p: &mut dyn ProgressSink,
) -> Result<(SurfaceBuffers, usize)> {
    fit_inner(
        vol,
        vol_index,
        iso,
        smooth,
        max_reduction,
        MAX_ISO_TRIANGLES,
        p,
    )
}

fn fit_inner(
    vol: &Volume,
    vol_index: usize,
    iso: f32,
    smooth: bool,
    max_reduction: usize,
    max: usize,
    p: &mut dyn ProgressSink,
) -> Result<(SurfaceBuffers, usize)> {
    check_frame(vol, vol_index)?;
    if count_triangles(vol, vol_index, iso, max) <= max {
        let s = marching_cubes_inner(vol, vol_index, iso, smooth, None, max, p)?;
        return Ok((s, 1));
    }
    for f in 2..=max_reduction {
        if p.aborted() {
            return Err(Error::Cancelled);
        }
        let Some(small) = block_mean(vol, vol_index, f) else {
            break;
        };
        if count_triangles(&small, 0, iso, max) <= max {
            let s = marching_cubes_inner(&small, 0, iso, smooth, None, max, p)?;
            return Ok((s, f));
        }
    }
    Err(too_many(max))
}

/// The seven edge directions a Freudenthal tet edge can take from its lower corner, as corner
/// ordinal bits: every tet in [`CUBE_TETS`] is a chain `0 ⊂ a ⊂ b ⊂ 7`, so an edge's far corner
/// always has the near corner's bits plus some of its own.
const EDGE_DIRS: usize = 7;

fn marching_cubes_inner(
    vol: &Volume,
    vol_index: usize,
    iso: f32,
    smooth: bool,
    label: Option<f32>,
    max_triangles: usize,
    p: &mut dyn ProgressSink,
) -> Result<SurfaceBuffers> {
    check_frame(vol, vol_index)?;
    let [nx, ny, nz] = vol.dims;
    let plane = nx * ny;
    let fill = plane_reader(vol, vol_index, iso, label);
    let a = &vol.affine;
    let world = |i: usize, j: usize, k: usize| -> [f32; 3] {
        let (x, y, z) = (i as f64, j as f64, k as f64);
        [
            (a[0][0] * x + a[0][1] * y + a[0][2] * z + a[0][3]) as f32,
            (a[1][0] * x + a[1][1] * y + a[1][2] * z + a[1][3]) as f32,
            (a[2][0] * x + a[2][1] * y + a[2][2] * z + a[2][3]) as f32,
        ]
    };

    let mut positions: Vec<f32> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    let mut owner: Vec<u32> = Vec::new();
    // Welding: the vertex on each edge, by its lower corner and direction, for the two z-planes a
    // row of cells touches. Each edge is cut once, so no key array and no sort.
    let none = u32::MAX;
    let mut weld = if smooth {
        [vec![none; plane * EDGE_DIRS], vec![none; plane * EDGE_DIRS]]
    } else {
        [Vec::new(), Vec::new()]
    };
    let (mut lower, mut upper) = (Vec::new(), Vec::new());
    let (mut lower_f, mut upper_f) = (Vec::new(), Vec::new());
    fill(&mut lower, &mut lower_f, 0);
    let total = (nz.saturating_sub(1)) as u64;
    for k in 0..nz.saturating_sub(1) {
        if p.aborted() {
            return Err(Error::Cancelled);
        }
        p.report(Phase::Topology, k as u64, total);
        fill(&mut upper, &mut upper_f, k + 1);
        for j in 0..ny.saturating_sub(1) {
            for i in 0..nx.saturating_sub(1) {
                // Crossed when some corner is <= iso, some >= iso, and none is non-finite: the
                // whole-cell reject, before any per-tet work.
                let (r0, r1) = (j * nx + i, (j + 1) * nx + i);
                let any = lower_f[r0]
                    | lower_f[r0 + 1]
                    | lower_f[r1]
                    | lower_f[r1 + 1]
                    | upper_f[r0]
                    | upper_f[r0 + 1]
                    | upper_f[r1]
                    | upper_f[r1 + 1];
                if any != 3 {
                    continue;
                }
                let mut cd = [0.0f32; 8];
                for (n, c) in cd.iter_mut().enumerate() {
                    let at = (j + ((n >> 1) & 1)) * nx + i + (n & 1);
                    *c = if n < 4 { lower[at] } else { upper[at] } - iso;
                }
                // Positions only for the few cells the surface crosses: the affine is most of the
                // sweep's cost when it runs for every corner of every cell.
                let mut cv = [[0.0f32; 3]; 8];
                for (n, c) in cv.iter_mut().enumerate() {
                    *c = world(i + (n & 1), j + ((n >> 1) & 1), k + ((n >> 2) & 1));
                }
                // A volume has no Gmsh elements; the cell's linear index (1-based, to match the
                // 1-based convention everywhere else) is the only stable identity.
                let cell = ((k * ny + j) * nx + i) as u32 + 1;
                for t in CUBE_TETS {
                    let (poly, len) = tet_polygon(
                        [cv[t[0]], cv[t[1]], cv[t[2]], cv[t[3]]],
                        [cd[t[0]], cd[t[1]], cd[t[2]], cd[t[3]]],
                    );
                    if len == 0 {
                        continue;
                    }
                    if owner.len() + len - 2 > max_triangles {
                        return Err(too_many(max_triangles));
                    }
                    let mut vid = [0u32; 4];
                    if smooth {
                        for (q, &(pt, ta, tb)) in poly[..len].iter().enumerate() {
                            let (ca, cb) = (t[ta], t[tb]);
                            let (near, far) = if ca < cb { (ca, cb) } else { (cb, ca) };
                            let at = ((j + ((near >> 1) & 1)) * nx + i + (near & 1)) * EDGE_DIRS
                                + (near ^ far)
                                - 1;
                            let slot = &mut weld[near >> 2][at];
                            if *slot == none {
                                *slot = (positions.len() / 3) as u32;
                                positions.extend_from_slice(&pt);
                            }
                            vid[q] = *slot;
                        }
                    }
                    for q in 1..len - 1 {
                        if smooth {
                            indices.extend_from_slice(&[vid[0], vid[q], vid[q + 1]]);
                        } else {
                            for r in [0, q, q + 1] {
                                positions.extend_from_slice(&poly[r].0);
                            }
                        }
                        owner.push(cell);
                    }
                }
            }
        }
        std::mem::swap(&mut lower, &mut upper);
        std::mem::swap(&mut lower_f, &mut upper_f);
        if smooth {
            weld.swap(0, 1);
            weld[1].fill(none);
        }
    }
    p.report(Phase::Topology, total, total);
    Ok(finish_surface(positions, indices, owner, smooth))
}

/// Normals, bounds and the payload shape for a marching-cubes surface.
fn finish_surface(
    positions: Vec<f32>,
    indices: Vec<u32>,
    owner_elm: Vec<u32>,
    smooth: bool,
) -> SurfaceBuffers {
    let ntri = owner_elm.len();
    let per_tag = if ntri == 0 {
        Vec::new()
    } else {
        vec![TagRange {
            tag: 0,
            first: 0,
            count: (ntri * 3) as u32,
        }]
    };
    let mut bb = EMPTY_AABB;
    for p in positions.chunks_exact(3) {
        grow(&mut bb, [p[0], p[1], p[2]]);
    }
    let bounds = finish(bb);
    let mut normals = vec![0.0f32; positions.len()];
    let g = |v: usize| [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
    if !smooth {
        for t in 0..ntri {
            let n = normalize(cross(
                sub(g(t * 3 + 1), g(t * 3)),
                sub(g(t * 3 + 2), g(t * 3)),
            ));
            for k in 0..3 {
                normals[(t * 3 + k) * 3..(t * 3 + k) * 3 + 3].copy_from_slice(&n);
            }
        }
    } else {
        for tri in indices.chunks_exact(3) {
            let (a, b, c) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
            let n = cross(sub(g(b), g(a)), sub(g(c), g(a)));
            for v in [a, b, c] {
                normals[v * 3] += n[0];
                normals[v * 3 + 1] += n[1];
                normals[v * 3 + 2] += n[2];
            }
        }
        for n in normals.chunks_exact_mut(3) {
            let u = normalize([n[0], n[1], n[2]]);
            n.copy_from_slice(&u);
        }
    }
    SurfaceBuffers {
        variant: if smooth {
            SurfaceVariant::Indexed
        } else {
            SurfaceVariant::Deindexed
        },
        positions,
        normals,
        indices: if smooth { Some(indices) } else { None },
        // Welded isosurface vertices sit on edges, not on mesh nodes, so there is no internal node
        // row to point at.
        node_index: None,
        corner: if smooth {
            None
        } else {
            Some((0..ntri).flat_map(|_| [0u8, 1, 2]).collect())
        },
        face_tag: vec![0; ntri],
        owner_elm,
        edge_mask: None,
        per_tag,
        orient: OrientReport::default(),
        bounds,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tvx_core::NoProgress;
    use tvx_nifti::{DataType, SpaceUnit, TimeUnit, Units, VolumeData};

    /// Uniform noise in `0..255` on an `n³` grid: marched at its median, nearly every cell is cut.
    fn noise(n: usize) -> Volume {
        let mut x = 0x2545_F491_u32;
        let data = (0..n * n * n)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                (x >> 24) as u8
            })
            .collect();
        let mut affine = [[0.0; 4]; 4];
        for (a, row) in affine.iter_mut().enumerate() {
            row[a] = 1.0;
        }
        Volume {
            dims: [n, n, n],
            nvols: 1,
            affine,
            spacing: [1.0; 3],
            datatype: DataType::U8,
            data: VolumeData::U8(data),
            scl_slope: 1.0,
            scl_inter: 0.0,
            cal_min: 0.0,
            cal_max: 0.0,
            intent_code: 0,
            intent_name: String::new(),
            descrip: String::new(),
            xyz_units: Units {
                space: SpaceUnit::Millimeter,
                time: TimeUnit::Unknown,
            },
            is_label: false,
            header_json: "{}".into(),
        }
    }

    /// The failure class of a CT marched near air (2026-12-11): more triangles than wasm32 can hold
    /// used to grow a `Vec` until `capacity_overflow` trapped the worker. Past the cap it is an
    /// `Err` the caller can show, and the same volume still builds at a level that fits.
    #[test]
    fn a_surface_past_the_triangle_cap_is_an_error_not_a_trap() {
        let vol = noise(24);
        let full =
            marching_cubes_inner(&vol, 0, 127.5, true, None, usize::MAX, &mut NoProgress).unwrap();
        let n = full.owner_elm.len();
        assert!(n > 10_000, "noise at its median cuts most cells: {n}");
        for smooth in [true, false] {
            let e = marching_cubes_inner(&vol, 0, 127.5, smooth, None, n - 1, &mut NoProgress);
            assert!(matches!(e, Err(Error::Unsupported(_))), "{e:?}");
        }
        let at = marching_cubes_inner(&vol, 0, 127.5, true, None, n, &mut NoProgress).unwrap();
        assert_eq!(at.owner_elm.len(), n, "exactly at the cap still builds");
    }

    /// Welding renumbers vertices and nothing else: the smooth surface's triangles, de-indexed, are
    /// the flat surface's, bit for bit and in order, and every interior edge is shared by two.
    #[test]
    fn welding_changes_no_triangle() {
        let vol = noise(12);
        for iso in [40.5, 127.5, 250.5] {
            let w = marching_cubes_inner(&vol, 0, iso, true, None, usize::MAX, &mut NoProgress)
                .unwrap();
            let f = marching_cubes_inner(&vol, 0, iso, false, None, usize::MAX, &mut NoProgress)
                .unwrap();
            let ix = w.indices.as_ref().unwrap();
            let flat: Vec<u32> = ix
                .iter()
                .flat_map(|&i| w.positions[i as usize * 3..i as usize * 3 + 3].to_vec())
                .map(f32::to_bits)
                .collect();
            let want: Vec<u32> = f.positions.iter().map(|x| x.to_bits()).collect();
            assert_eq!(flat, want, "iso {iso}");
            assert_eq!(w.owner_elm, f.owner_elm);
            // No two welded vertices share a position: an edge is cut once and stored once. (A
            // level equal to a sample puts several edges' points on one corner, hence the halves.)
            let mut seen: Vec<[u32; 3]> = w
                .positions
                .chunks_exact(3)
                .map(|p| [p[0].to_bits(), p[1].to_bits(), p[2].to_bits()])
                .collect();
            let n = seen.len();
            seen.sort_unstable();
            seen.dedup();
            assert_eq!(seen.len(), n, "iso {iso}: duplicated vertices");
        }
    }

    /// The count that picks a reduction is the build's own triangle count, exactly, at levels that
    /// cut every case: noise at its median, near its ends, and a level equal to a sample value.
    #[test]
    fn counting_agrees_with_building() {
        let vol = noise(12);
        for iso in [0.5, 40.5, 127.5, 128.0, 250.5] {
            let built = marching_cubes_inner(&vol, 0, iso, true, None, usize::MAX, &mut NoProgress)
                .unwrap()
                .owner_elm
                .len();
            assert_eq!(
                count_triangles(&vol, 0, iso, usize::MAX),
                built,
                "iso {iso}"
            );
        }
    }

    /// A float32 volume holding `f` evaluated at each voxel's world position.
    fn ramp(dims: [usize; 3], affine: [[f64; 4]; 4], f: impl Fn([f64; 3]) -> f32) -> Volume {
        let mut v = noise(2);
        let [nx, ny, nz] = dims;
        let mut data = Vec::with_capacity(nx * ny * nz);
        for k in 0..nz {
            for j in 0..ny {
                for i in 0..nx {
                    let (x, y, z) = (i as f64, j as f64, k as f64);
                    let w = [0, 1, 2].map(|r| {
                        affine[r][0] * x + affine[r][1] * y + affine[r][2] * z + affine[r][3]
                    });
                    data.push(f(w));
                }
            }
        }
        v.dims = dims;
        v.affine = affine;
        v.datatype = DataType::F32;
        v.data = VolumeData::F32(data);
        v
    }

    /// A block mean of a field linear in world space is that field at the block's centre, so a
    /// reduced sample read back through the reduced affine equals the field at its own position —
    /// on an oblique, offset, anisotropic affine, with trailing voxels dropped.
    #[test]
    fn a_block_mean_sits_where_its_affine_says() {
        let affine = [
            [0.9, 0.2, 0.0, -30.0],
            [-0.1, 1.1, 0.3, 12.5],
            [0.0, -0.2, 2.0, 7.0],
            [0.0, 0.0, 0.0, 1.0],
        ];
        let field = |w: [f64; 3]| (0.5 * w[0] - 0.25 * w[1] + 0.125 * w[2]) as f32;
        let vol = ramp([11, 9, 7], affine, field);
        for f in [2, 3] {
            let r = block_mean(&vol, 0, f).unwrap();
            assert_eq!(r.dims, [11 / f, 9 / f, 7 / f]);
            let VolumeData::F32(d) = &r.data else {
                unreachable!()
            };
            for (n, &got) in d.iter().enumerate() {
                let (i, j, k) = (
                    n % r.dims[0],
                    n / r.dims[0] % r.dims[1],
                    n / (r.dims[0] * r.dims[1]),
                );
                let (x, y, z) = (i as f64, j as f64, k as f64);
                let a = &r.affine;
                let w = [0, 1, 2].map(|q| a[q][0] * x + a[q][1] * y + a[q][2] * z + a[q][3]);
                assert!(
                    (got - field(w)).abs() < 1e-4,
                    "f {f} voxel {n}: {got} vs {}",
                    field(w)
                );
            }
        }
        assert!(block_mean(&vol, 0, 4).is_none(), "7 / 4 leaves one plane");
    }

    /// Past the cap, the surface is built at the smallest factor whose count fits — chosen by
    /// counting — and with `max_reduction = 1` the old refusal stands.
    #[test]
    fn a_level_past_the_cap_is_built_coarser_not_refused() {
        let vol = noise(24);
        let n = count_triangles(&vol, 0, 127.5, usize::MAX);
        let cap = n / 4;
        let (s, f) = fit_inner(&vol, 0, 127.5, true, 8, cap, &mut NoProgress).unwrap();
        assert!(f >= 2, "factor {f}");
        assert!(!s.owner_elm.is_empty() && s.owner_elm.len() <= cap);
        for g in 2..f {
            let small = block_mean(&vol, 0, g).unwrap();
            assert!(
                count_triangles(&small, 0, 127.5, usize::MAX) > cap,
                "{g} would have fit"
            );
        }
        let e = fit_inner(&vol, 0, 127.5, true, 1, cap, &mut NoProgress);
        assert!(matches!(e, Err(Error::Unsupported(_))), "{e:?}");
        // Under the cap it is `marching_cubes`, bit for bit.
        let (full, one) = fit_inner(&vol, 0, 127.5, true, 8, n, &mut NoProgress).unwrap();
        let want = marching_cubes_inner(&vol, 0, 127.5, true, None, n, &mut NoProgress).unwrap();
        assert_eq!(one, 1);
        assert_eq!(full.positions, want.positions);
        assert_eq!(full.indices, want.indices);
    }

    /// A reduced sphere stays a sphere in the same world space: every vertex is within one reduced
    /// voxel of the analytic radius, and the vertices' centre is the sphere's.
    #[test]
    fn a_reduced_sphere_stays_on_the_analytic_sphere() {
        let (c, radius) = ([3.0, -4.0, 5.5], 14.0);
        let affine = [
            [1.0, 0.0, 0.0, c[0] - 24.0],
            [0.0, 1.0, 0.0, c[1] - 24.0],
            [0.0, 0.0, 1.0, c[2] - 24.0],
            [0.0, 0.0, 0.0, 1.0],
        ];
        let dist = |w: [f64; 3]| {
            let d = [w[0] - c[0], w[1] - c[1], w[2] - c[2]];
            (radius - (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt()) as f32
        };
        let vol = ramp([49, 49, 49], affine, dist);
        let n = count_triangles(&vol, 0, 0.0, usize::MAX);
        for (cap, want_f) in [(n, 1), (n / 3, 2), (n / 8, 3)] {
            let (s, f) = fit_inner(&vol, 0, 0.0, true, 8, cap, &mut NoProgress).unwrap();
            assert_eq!(f, want_f, "cap {cap}");
            let (mut mean, verts) = ([0.0f64; 3], s.positions.len() / 3);
            for p in s.positions.chunks_exact(3) {
                let d = [0, 1, 2].map(|a| f64::from(p[a]) - c[a]);
                let r = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
                assert!(
                    (r - radius).abs() < f as f64,
                    "factor {f}: vertex at radius {r}"
                );
                for a in 0..3 {
                    mean[a] += d[a] / verts as f64;
                }
            }
            // Exact at full resolution; a reduced grid is not symmetric about the centre and moves
            // it by ~0.1 mm, while a dropped half-block offset would move it by `(f − 1) / 2`.
            let tol = 0.01 + 0.25 * (f - 1) as f64;
            for m in mean {
                assert!(m.abs() < tol, "factor {f}: centre off by {mean:?}");
            }
        }
    }
}
