//! Deterministic synthetic inputs for the benchmark suite (`docs/BENCHMARKS.md` "Synthetic suite").
//!
//! Generated in memory, never committed, so the suite needs no `TETRAVOX_TESTDATA`. Only `+ − × ÷`,
//! `sqrt` and integer hashing are used — all IEEE-exact — so the bytes are identical on every run
//! and every platform. These are performance inputs, not test fixtures: nothing asserts a value
//! read from them (§11's fixtures live in `testdata/`).
//!
//! Shared by `tvx-mesh-io`, `tvx-geom` and `tvx-nifti` benches and the `synth_msh` example through
//! `#[path]`, which is why it is std-only.
#![allow(dead_code)]

/// A head-shaped ellipsoid of tissue shells, SimNIBS tag numbering: WM 1, GM 2, CSF 3, scalp 5,
/// eyes 6, compact bone 7, spongy bone 8 — tag 4 absent, as in ernie.
pub struct TetMesh {
    pub nodes: Vec<[f64; 3]>,
    /// Sorted by tag (one Gmsh block per tag); tag = 1000 + the inner tissue.
    pub tris: Vec<([u32; 3], i32)>,
    /// Sorted by tag, as SimNIBS writes them.
    pub tets: Vec<([u32; 4], i32)>,
}

const SEMI: [f64; 3] = [75.0, 95.0, 88.0];

fn hash(mut x: u64) -> u64 {
    // splitmix64 finalizer
    x = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
    x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    x ^ (x >> 31)
}

/// Uniform in [-1, 1).
fn noise(i: u64) -> f64 {
    (hash(i) >> 11) as f64 / (1u64 << 52) as f64 - 1.0
}

/// A triangle wave in [-1, 1] with period 1 — `sin` without the platform's libm.
fn tri(x: f64) -> f64 {
    let f = x - x.floor();
    4.0 * (f - 0.5).abs() - 1.0
}

/// The shell a point (mm, head centred on the origin) falls in; 0 = outside.
fn tissue(p: [f64; 3]) -> i32 {
    let r = depth(p).sqrt();
    let m = (tri(p[0] / 23.0) + tri(p[1] / 29.0) + tri(p[2] / 31.0)) / 3.0;
    // Gyri: a short-period fold on the GM/WM boundary only.
    let fold = (tri(p[0] / 9.0) + tri(p[1] / 11.0) + tri(p[2] / 10.0)) / 3.0;
    let r = r + 0.02 * m;
    for side in [-1.0, 1.0] {
        let d = [p[0] - side * 32.0, p[1] - 78.0, p[2] + 18.0];
        if d[0] * d[0] + d[1] * d[1] + d[2] * d[2] < 144.0 && r < 1.0 {
            return 6;
        }
    }
    match r {
        r if r >= 1.0 => 0,
        r if r >= 0.92 => 5,
        r if r >= 0.88 => 7,
        r if r >= 0.83 => 8,
        r if r >= 0.80 => 7,
        r if r >= 0.75 => 3,
        r if r >= 0.62 + 0.06 * fold => 2,
        _ => 1,
    }
}

/// Squared ellipsoidal radius: < 1 inside the head; also ranks which side of a face is inner.
fn depth(p: [f64; 3]) -> f64 {
    let q = [p[0] / SEMI[0], p[1] / SEMI[1], p[2] / SEMI[2]];
    q[0] * q[0] + q[1] * q[1] + q[2] * q[2]
}

/// A conforming Kuhn (6 tets per cube) mesh of the head with about `target_tets` tets.
pub fn tet_mesh(target_tets: usize) -> TetMesh {
    let vol = 4.0 / 3.0 * std::f64::consts::PI * SEMI[0] * SEMI[1] * SEMI[2];
    // Rounded so a last-ulp difference in a platform's `cbrt` cannot change the grid.
    let h = ((6.0 * vol / target_tets as f64).cbrt() * 1000.0).round() / 1000.0;
    // One padding cell each side, so every boundary face has an outside neighbour in the grid.
    let n: [usize; 3] = std::array::from_fn(|d| (2.0 * SEMI[d] / h).ceil() as usize + 2);
    let lo: [f64; 3] = std::array::from_fn(|d| -(n[d] as f64) * h / 2.0);
    let cell = |i: usize, j: usize, k: usize| (i * n[1] + j) * n[2] + k;
    let centre = |i: usize, j: usize, k: usize| {
        [
            lo[0] + (i as f64 + 0.5) * h,
            lo[1] + (j as f64 + 0.5) * h,
            lo[2] + (k as f64 + 0.5) * h,
        ]
    };
    let mut tag = vec![0i32; n[0] * n[1] * n[2]];
    for i in 0..n[0] {
        for j in 0..n[1] {
            for k in 0..n[2] {
                tag[cell(i, j, k)] = tissue(centre(i, j, k));
            }
        }
    }

    let nn = [n[0] + 1, n[1] + 1, n[2] + 1];
    let mut node_id = vec![u32::MAX; nn[0] * nn[1] * nn[2]];
    let mut nodes: Vec<[f64; 3]> = Vec::new();
    let mut node = |i: usize, j: usize, k: usize| -> u32 {
        let g = (i * nn[1] + j) * nn[2] + k;
        if node_id[g] == u32::MAX {
            node_id[g] = nodes.len() as u32;
            // ±0.1 h jitter: keeps cut planes off node layers without inverting a tet.
            let q = |d: u64, x: usize| {
                lo[d as usize] + x as f64 * h + 0.1 * h * noise(g as u64 * 3 + d)
            };
            nodes.push([q(0, i), q(1, j), q(2, k)]);
        }
        node_id[g]
    };

    // Kuhn: one tet per axis permutation, v000 → +e_a → +e_b → v111. Odd permutations swap two
    // vertices so every tet has positive volume.
    const PERMS: [([usize; 3], bool); 6] = [
        ([0, 1, 2], false),
        ([1, 2, 0], false),
        ([2, 0, 1], false),
        ([0, 2, 1], true),
        ([2, 1, 0], true),
        ([1, 0, 2], true),
    ];
    let mut tets = Vec::new();
    let mut tris = Vec::new();
    for i in 0..n[0] {
        for j in 0..n[1] {
            for k in 0..n[2] {
                let t = tag[cell(i, j, k)];
                if t != 0 {
                    for (perm, odd) in PERMS {
                        let mut c = [i, j, k];
                        let a = node(c[0], c[1], c[2]);
                        c[perm[0]] += 1;
                        let b = node(c[0], c[1], c[2]);
                        c[perm[1]] += 1;
                        let d = node(c[0], c[1], c[2]);
                        let e = node(i + 1, j + 1, k + 1);
                        tets.push((if odd { [a, b, e, d] } else { [a, b, d, e] }, t));
                    }
                }
                // Interface faces towards +x, +y, +z, split on the Kuhn diagonal (p0,q0)-(p1,q1).
                for ax in 0..3 {
                    let mut o = [i, j, k];
                    o[ax] += 1;
                    if o[ax] >= n[ax] {
                        continue;
                    }
                    let u = tag[cell(o[0], o[1], o[2])];
                    if u == t {
                        continue;
                    }
                    let inner = if t == 0
                        || (u != 0 && depth(centre(o[0], o[1], o[2])) < depth(centre(i, j, k)))
                    {
                        u
                    } else {
                        t
                    };
                    let (p, q) = ((ax + 1) % 3, (ax + 2) % 3);
                    let corner = |dp: usize, dq: usize| {
                        let mut c = o;
                        c[p] += dp;
                        c[q] += dq;
                        c
                    };
                    let [c00, c10, c11, c01] =
                        [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)]
                            .map(|c| node(c[0], c[1], c[2]));
                    tris.push(([c00, c10, c11], 1000 + inner));
                    tris.push(([c00, c11, c01], 1000 + inner));
                }
            }
        }
    }
    tris.sort_by_key(|t| t.1);
    tets.sort_by_key(|t| t.1);
    TetMesh { nodes, tris, tets }
}

/// SimNIBS-style element fields over (tris, tets): `E` (vec3) and `magnE`, plus node field `v`.
fn fields(m: &TetMesh) -> (Vec<[f64; 3]>, Vec<f64>) {
    let e_at = |c: [f64; 3]| {
        [
            0.2 + 0.1 * tri(c[0] / 30.0),
            -0.1 + 0.15 * tri(c[1] / 40.0),
            0.05 + 0.1 * tri(c[2] / 35.0),
        ]
    };
    let centroid = |v: &[u32]| {
        let mut c = [0.0; 3];
        for &i in v {
            for (d, cd) in c.iter_mut().enumerate() {
                *cd += m.nodes[i as usize][d];
            }
        }
        c.map(|x| x / v.len() as f64)
    };
    let e: Vec<[f64; 3]> = m
        .tris
        .iter()
        .map(|t| e_at(centroid(&t.0)))
        .chain(m.tets.iter().map(|t| e_at(centroid(&t.0))))
        .collect();
    let v = m.nodes.iter().map(|p| 0.01 * p[0] - 0.005 * p[2]).collect();
    (e, v)
}

fn ascii(out: &mut Vec<u8>, s: &str) {
    out.extend_from_slice(s.as_bytes());
}

fn data_header(out: &mut Vec<u8>, section: &str, name: &str, ncomp: usize, nrec: usize) {
    ascii(
        out,
        &format!("${section}\n1\n\"{name}\"\n1\n0.0\n4\n0\n{ncomp}\n{nrec}\n0\n"),
    );
}

/// The `$NodeData` / `$ElementData` sections (identical in 2.2 and 4.1): `i32 id + ncomp × f64`.
fn write_fields(out: &mut Vec<u8>, m: &TetMesh) {
    let (e, v) = fields(m);
    data_header(out, "NodeData", "v", 1, v.len());
    for (i, x) in v.iter().enumerate() {
        out.extend_from_slice(&(i as i32 + 1).to_le_bytes());
        out.extend_from_slice(&x.to_le_bytes());
    }
    ascii(out, "\n$EndNodeData\n");
    data_header(out, "ElementData", "E", 3, e.len());
    for (i, x) in e.iter().enumerate() {
        out.extend_from_slice(&(i as i32 + 1).to_le_bytes());
        for c in x {
            out.extend_from_slice(&c.to_le_bytes());
        }
    }
    ascii(out, "\n$EndElementData\n");
    data_header(out, "ElementData", "magnE", 1, e.len());
    for (i, x) in e.iter().enumerate() {
        out.extend_from_slice(&(i as i32 + 1).to_le_bytes());
        let mag = (x[0] * x[0] + x[1] * x[1] + x[2] * x[2]).sqrt();
        out.extend_from_slice(&mag.to_le_bytes());
    }
    ascii(out, "\n$EndElementData\n");
}

/// Runs of equal tag, as `(tag, start, end)`.
fn runs<T>(v: &[(T, i32)]) -> Vec<(i32, usize, usize)> {
    let mut out: Vec<(i32, usize, usize)> = Vec::new();
    for (i, (_, t)) in v.iter().enumerate() {
        match out.last_mut() {
            Some(r) if r.0 == *t => r.2 = i + 1,
            _ => out.push((*t, i, i + 1)),
        }
    }
    out
}

/// Gmsh 2.2 binary, SimNIBS's dialect (`2.2 1 8`, two integer tags per element).
pub fn msh22(m: &TetMesh, with_fields: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(m.nodes.len() * 28 + m.tets.len() * 28 + m.tris.len() * 24);
    ascii(&mut out, "$MeshFormat\n2.2 1 8\n");
    out.extend_from_slice(&1i32.to_le_bytes());
    ascii(&mut out, "\n$EndMeshFormat\n");
    ascii(&mut out, &format!("$Nodes\n{}\n", m.nodes.len()));
    for (i, p) in m.nodes.iter().enumerate() {
        out.extend_from_slice(&(i as i32 + 1).to_le_bytes());
        for c in p {
            out.extend_from_slice(&c.to_le_bytes());
        }
    }
    ascii(&mut out, "\n$EndNodes\n");
    ascii(
        &mut out,
        &format!("$Elements\n{}\n", m.tris.len() + m.tets.len()),
    );
    let mut id = 1i32;
    for (ty, count) in [(2i32, m.tris.len()), (4, m.tets.len())] {
        if count == 0 {
            continue;
        }
        for x in [ty, count as i32, 2] {
            out.extend_from_slice(&x.to_le_bytes());
        }
        let rows: Box<dyn Iterator<Item = (&[u32], i32)>> = if ty == 2 {
            Box::new(m.tris.iter().map(|t| (&t.0[..], t.1)))
        } else {
            Box::new(m.tets.iter().map(|t| (&t.0[..], t.1)))
        };
        for (v, tag) in rows {
            for x in [id, tag, tag] {
                out.extend_from_slice(&x.to_le_bytes());
            }
            for &n in v {
                out.extend_from_slice(&(n as i32 + 1).to_le_bytes());
            }
            id += 1;
        }
    }
    ascii(&mut out, "\n$EndElements\n");
    if with_fields {
        write_fields(&mut out, m);
    }
    out
}

/// Gmsh 4.1 binary: `$Entities` (one per tag, physical = tag), one node block, one element block
/// per tag.
pub fn msh41(m: &TetMesh, with_fields: bool) -> Vec<u8> {
    let (tri_runs, tet_runs) = (runs(&m.tris), runs(&m.tets));
    let mut out = Vec::with_capacity(m.nodes.len() * 32 + m.tets.len() * 40 + m.tris.len() * 32);
    let u64le = |out: &mut Vec<u8>, x: u64| out.extend_from_slice(&x.to_le_bytes());
    let i32le = |out: &mut Vec<u8>, x: i32| out.extend_from_slice(&x.to_le_bytes());
    ascii(&mut out, "$MeshFormat\n4.1 1 8\n");
    i32le(&mut out, 1);
    ascii(&mut out, "\n$EndMeshFormat\n$Entities\n");
    for c in [0, 0, tri_runs.len(), tet_runs.len()] {
        u64le(&mut out, c as u64);
    }
    for r in tri_runs.iter().chain(tet_runs.iter()) {
        i32le(&mut out, r.0);
        for d in 0..6 {
            let s = SEMI[d % 3];
            out.extend_from_slice(&(if d < 3 { -s } else { s }).to_le_bytes());
        }
        u64le(&mut out, 1);
        i32le(&mut out, r.0);
        u64le(&mut out, 0);
    }
    ascii(&mut out, "\n$EndEntities\n$Nodes\n");
    let nn = m.nodes.len() as u64;
    for x in [1, nn, 1, nn] {
        u64le(&mut out, x);
    }
    i32le(&mut out, 3);
    i32le(&mut out, 1);
    i32le(&mut out, 0);
    u64le(&mut out, nn);
    for i in 1..=nn {
        u64le(&mut out, i);
    }
    for p in &m.nodes {
        for c in p {
            out.extend_from_slice(&c.to_le_bytes());
        }
    }
    ascii(&mut out, "\n$EndNodes\n$Elements\n");
    let ne = (m.tris.len() + m.tets.len()) as u64;
    for x in [(tri_runs.len() + tet_runs.len()) as u64, ne, 1, ne] {
        u64le(&mut out, x);
    }
    let mut id = 1u64;
    for (dim, ty, rs) in [(2, 2, &tri_runs), (3, 4, &tet_runs)] {
        for &(tag, a, b) in rs {
            i32le(&mut out, dim);
            i32le(&mut out, tag);
            i32le(&mut out, ty);
            u64le(&mut out, (b - a) as u64);
            for e in a..b {
                u64le(&mut out, id);
                id += 1;
                let v: &[u32] = if ty == 2 { &m.tris[e].0 } else { &m.tets[e].0 };
                for &n in v {
                    u64le(&mut out, n as u64 + 1);
                }
            }
        }
    }
    ascii(&mut out, "\n$EndElements\n");
    if with_fields {
        write_fields(&mut out, m);
    }
    out
}

/// A NIfTI-1 single file (`n+1`), 1 mm-scaled sform centred on the origin, no extension.
fn nifti(dims: [usize; 3], voxel: f32, datatype: i16, bitpix: i16, data: &[u8]) -> Vec<u8> {
    let mut h = vec![0u8; 352];
    let put_i16 = |h: &mut [u8], o: usize, x: i16| h[o..o + 2].copy_from_slice(&x.to_le_bytes());
    let put_f32 = |h: &mut [u8], o: usize, x: f32| h[o..o + 4].copy_from_slice(&x.to_le_bytes());
    h[0..4].copy_from_slice(&348i32.to_le_bytes());
    put_i16(&mut h, 40, 3);
    for (d, &n) in dims.iter().enumerate() {
        put_i16(&mut h, 42 + 2 * d, n as i16);
    }
    put_i16(&mut h, 48, 1);
    put_i16(&mut h, 50, 1);
    put_i16(&mut h, 52, 1);
    put_i16(&mut h, 54, 1);
    put_i16(&mut h, 70, datatype);
    put_i16(&mut h, 72, bitpix);
    put_f32(&mut h, 76, 1.0);
    for d in 0..3 {
        put_f32(&mut h, 80 + 4 * d, voxel);
    }
    put_f32(&mut h, 108, 352.0);
    put_f32(&mut h, 112, 1.0);
    h[123] = 10; // xyzt_units: mm, s
    put_i16(&mut h, 254, 1); // sform_code: scanner
    for (d, &n) in dims.iter().enumerate() {
        let row = 280 + 16 * d;
        put_f32(&mut h, row + 4 * d, voxel);
        put_f32(&mut h, row + 12, -(n as f32) * voxel / 2.0);
    }
    h[344..348].copy_from_slice(b"n+1\0");
    h.extend_from_slice(data);
    h
}

fn voxel_centre(dims: [usize; 3], voxel: f64, i: usize, j: usize, k: usize) -> [f64; 3] {
    [
        (i as f64 + 0.5 - dims[0] as f64 / 2.0) * voxel,
        (j as f64 + 0.5 - dims[1] as f64 / 2.0) * voxel,
        (k as f64 + 0.5 - dims[2] as f64 / 2.0) * voxel,
    ]
}

/// A T1-like float32 256×256×208 1 mm head. One voxel is exactly 65535.0, as in ernie's T1.
pub fn nifti_t1() -> Vec<u8> {
    let dims = [256, 256, 208];
    let mut data = Vec::with_capacity(dims[0] * dims[1] * dims[2] * 4);
    for k in 0..dims[2] {
        for j in 0..dims[1] {
            for i in 0..dims[0] {
                let base = match tissue(voxel_centre(dims, 1.0, i, j, k)) {
                    0 => 5.0,
                    1 => 900.0,
                    2 => 600.0,
                    3 => 150.0,
                    5 => 700.0,
                    6 => 250.0,
                    7 => 100.0,
                    _ => 400.0,
                };
                let g = ((k * dims[1] + j) * dims[0] + i) as u64;
                let v = if g == 1 {
                    65535.0
                } else {
                    base * (1.0 + 0.05 * noise(g))
                };
                data.extend_from_slice(&(v as f32).to_le_bytes());
            }
        }
    }
    nifti(dims, 1.0, 16, 32, &data)
}

/// A uint16 label volume 512×512×416 at 0.5 mm: aseg-like ids, cortex split into 35 parcels.
pub fn nifti_labels() -> Vec<u8> {
    let dims = [512, 512, 416];
    let mut data = Vec::with_capacity(dims[0] * dims[1] * dims[2] * 2);
    for k in 0..dims[2] {
        for j in 0..dims[1] {
            for i in 0..dims[0] {
                let p = voxel_centre(dims, 0.5, i, j, k);
                let id: u16 = match tissue(p) {
                    0 => 0,
                    1 => 2,
                    2 => {
                        let cell = [p[0], p[1], p[2]].map(|x| (x / 16.0).floor() as i64 as u64);
                        1001 + (hash(cell[0] * 1_000_003 + cell[1] * 1009 + cell[2]) % 35) as u16
                    }
                    3 => 24,
                    5 => 258,
                    6 => 259,
                    7 => 165,
                    _ => 166,
                };
                data.extend_from_slice(&id.to_le_bytes());
            }
        }
    }
    nifti(dims, 0.5, 512, 16, &data)
}
