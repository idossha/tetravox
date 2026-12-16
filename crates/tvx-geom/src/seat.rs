//! `seat_points` (§6.3): where a standing solid stands. For each point, the nearest stored
//! triangle within `reach`, the foot on it, and the area-weighted normal of the same-tag triangles
//! whose centroid lies within the point's `patch` of the foot and that face the way the nearest
//! triangle faces, turned to point away from `centre`.
//!
//! The points are few (an EEG net) and the triangles many (ernie.msh has 1.1 M), so the points are
//! binned in a uniform grid of cell `reach + max(patch)` and each pass is one walk of the triangles
//! that looks only at the points in the cells a triangle's box touches.

use crate::util::{cross, dot, sub};

/// One point's answer: `distance` is `f32::INFINITY` and `foot`/`normal` are the point and zero
/// when no triangle lies within `reach`.
#[derive(Clone, Debug, Default)]
pub struct Seats {
    pub foot: Vec<f32>,
    pub normal: Vec<f32>,
    pub distance: Vec<f32>,
}

struct Grid {
    origin: [f32; 3],
    cell: f32,
    dims: [usize; 3],
    starts: Vec<u32>,
    items: Vec<u32>,
}

impl Grid {
    fn build(pts: &[[f32; 3]], cell: f32) -> Self {
        let mut lo = [f32::INFINITY; 3];
        let mut hi = [f32::NEG_INFINITY; 3];
        for p in pts {
            for k in 0..3 {
                lo[k] = lo[k].min(p[k]);
                hi[k] = hi[k].max(p[k]);
            }
        }
        let mut dims = [1usize; 3];
        for k in 0..3 {
            // Capped so a pathological spread cannot allocate without bound; cells just get bigger.
            dims[k] = (((hi[k] - lo[k]) / cell).floor() as usize + 1).min(256);
        }
        let cell = (0..3).fold(cell, |c, k| {
            c.max((hi[k] - lo[k]) / dims[k] as f32 * 1.0001)
        });
        let mut g = Grid {
            origin: lo,
            cell,
            dims,
            starts: vec![],
            items: vec![],
        };
        let n = dims[0] * dims[1] * dims[2];
        let mut starts = vec![0u32; n + 1];
        let idx: Vec<usize> = pts.iter().map(|p| g.index(g.coord(*p))).collect();
        for &i in &idx {
            starts[i + 1] += 1;
        }
        for i in 0..n {
            starts[i + 1] += starts[i];
        }
        let mut cursor = starts.clone();
        let mut items = vec![0u32; pts.len()];
        for (pi, &i) in idx.iter().enumerate() {
            items[cursor[i] as usize] = pi as u32;
            cursor[i] += 1;
        }
        g.starts = starts;
        g.items = items;
        g
    }

    fn coord(&self, p: [f32; 3]) -> [usize; 3] {
        let mut c = [0usize; 3];
        for k in 0..3 {
            let q = ((p[k] - self.origin[k]) / self.cell).floor();
            c[k] = if q <= 0.0 {
                0
            } else {
                (q as usize).min(self.dims[k] - 1)
            };
        }
        c
    }

    fn index(&self, c: [usize; 3]) -> usize {
        (c[2] * self.dims[1] + c[1]) * self.dims[0] + c[0]
    }

    /// Every point in the cells a box touches; `false` from `f` stops nothing, it is per point.
    fn visit(&self, lo: [f32; 3], hi: [f32; 3], mut f: impl FnMut(usize)) {
        for k in 0..3 {
            let end = self.origin[k] + self.cell * self.dims[k] as f32;
            if hi[k] < self.origin[k] || lo[k] > end {
                return;
            }
        }
        let a = self.coord(lo);
        let b = self.coord(hi);
        for z in a[2]..=b[2] {
            for y in a[1]..=b[1] {
                for x in a[0]..=b[0] {
                    let i = self.index([x, y, z]);
                    for &p in &self.items[self.starts[i] as usize..self.starts[i + 1] as usize] {
                        f(p as usize);
                    }
                }
            }
        }
    }
}

/// The point of triangle `abc` nearest `p` (Ericson, *Real-Time Collision Detection* §5.1.5).
pub(crate) fn closest_on_triangle(p: [f32; 3], a: [f32; 3], b: [f32; 3], c: [f32; 3]) -> [f32; 3] {
    let ab = sub(b, a);
    let ac = sub(c, a);
    let ap = sub(p, a);
    let d1 = dot(ab, ap);
    let d2 = dot(ac, ap);
    if d1 <= 0.0 && d2 <= 0.0 {
        return a;
    }
    let bp = sub(p, b);
    let d3 = dot(ab, bp);
    let d4 = dot(ac, bp);
    if d3 >= 0.0 && d4 <= d3 {
        return b;
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        let v = d1 / (d1 - d3);
        return [a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2]];
    }
    let cp = sub(p, c);
    let d5 = dot(ab, cp);
    let d6 = dot(ac, cp);
    if d6 >= 0.0 && d5 <= d6 {
        return c;
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        let w = d2 / (d2 - d6);
        return [a[0] + w * ac[0], a[1] + w * ac[1], a[2] + w * ac[2]];
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0 {
        let w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        return [
            b[0] + w * (c[0] - b[0]),
            b[1] + w * (c[1] - b[1]),
            b[2] + w * (c[2] - b[2]),
        ];
    }
    let denom = 1.0 / (va + vb + vc);
    let v = vb * denom;
    let w = vc * denom;
    [
        a[0] + ab[0] * v + ac[0] * w,
        a[1] + ab[1] * v + ac[1] * w,
        a[2] + ab[2] * v + ac[2] * w,
    ]
}

fn d2(a: [f32; 3], b: [f32; 3]) -> f32 {
    let d = sub(a, b);
    dot(d, d)
}

fn tri_box(t: [[f32; 3]; 3], pad: f32) -> ([f32; 3], [f32; 3]) {
    let mut lo = [0.0; 3];
    let mut hi = [0.0; 3];
    for k in 0..3 {
        lo[k] = t[0][k].min(t[1][k]).min(t[2][k]) - pad;
        hi[k] = t[0][k].max(t[1][k]).max(t[2][k]) + pad;
    }
    (lo, hi)
}

/// Bounding-sphere radius of the triangles the neighbour lists are built for; a larger one walks
/// the point grid instead.
const RAD_MAX: f32 = 5.0;

/// For each cell, the points that may lie within `radius` of a sphere of radius [`RAD_MAX`] centred
/// in that cell: one lookup per triangle replaces a walk of every cell its box touches.
struct NearLists {
    origin: [f32; 3],
    cell: f32,
    dims: [usize; 3],
    starts: Vec<u32>,
    items: Vec<u32>,
}

impl NearLists {
    fn build(pts: &[[f32; 3]], radius: f32) -> Self {
        let r = radius + RAD_MAX;
        let cell = (r / 4.0).max(0.5);
        let mut lo = [f32::INFINITY; 3];
        let mut hi = [f32::NEG_INFINITY; 3];
        for p in pts {
            for k in 0..3 {
                lo[k] = lo[k].min(p[k] - r);
                hi[k] = hi[k].max(p[k] + r);
            }
        }
        let dims: [usize; 3] =
            std::array::from_fn(|k| ((hi[k] - lo[k]) / cell).ceil().max(1.0) as usize);
        let cell = (0..3).fold(cell, |c, k| c.max((hi[k] - lo[k]) / 128.0));
        let dims = dims.map(|d| d.min(128));
        let mut l = NearLists {
            origin: lo,
            cell,
            dims,
            starts: vec![],
            items: vec![],
        };
        let ncell = dims[0] * dims[1] * dims[2];
        let mut lists: Vec<Vec<u32>> = vec![vec![]; ncell];
        for (pi, p) in pts.iter().enumerate() {
            let a: [usize; 3] = std::array::from_fn(|k| l.coord_k(p[k] - r, k));
            let b: [usize; 3] = std::array::from_fn(|k| l.coord_k(p[k] + r, k));
            for z in a[2]..=b[2] {
                for y in a[1]..=b[1] {
                    for x in a[0]..=b[0] {
                        // Distance from the point to the cell's box.
                        let c = [x, y, z];
                        let mut g2 = 0.0;
                        for k in 0..3 {
                            let c0 = l.origin[k] + c[k] as f32 * l.cell;
                            let g = (c0 - p[k]).max(p[k] - (c0 + l.cell)).max(0.0);
                            g2 += g * g;
                        }
                        if g2 <= r * r {
                            lists[l.index(c)].push(pi as u32);
                        }
                    }
                }
            }
        }
        l.starts = std::iter::once(0)
            .chain(lists.iter().scan(0u32, |acc, v| {
                *acc += v.len() as u32;
                Some(*acc)
            }))
            .collect();
        l.items = lists.concat();
        l
    }

    fn coord_k(&self, v: f32, k: usize) -> usize {
        let q = ((v - self.origin[k]) / self.cell).floor();
        if q <= 0.0 {
            0
        } else {
            (q as usize).min(self.dims[k] - 1)
        }
    }

    fn index(&self, c: [usize; 3]) -> usize {
        (c[2] * self.dims[1] + c[1]) * self.dims[0] + c[0]
    }

    /// The candidates for a triangle whose bounding sphere is centred at `m`, or none outside.
    fn at(&self, m: [f32; 3]) -> &[u32] {
        let mut c = [0usize; 3];
        for k in 0..3 {
            let q = ((m[k] - self.origin[k]) / self.cell).floor();
            if !(q >= 0.0 && q < self.dims[k] as f32) {
                return &[];
            }
            c[k] = q as usize;
        }
        let i = self.index(c);
        &self.items[self.starts[i] as usize..self.starts[i + 1] as usize]
    }
}

/// §6.3. `points` are xyz triples, `patch` one radius per point (mm). Ties in distance keep the
/// lower triangle index, so the answer is deterministic.
pub fn seat_points(
    nodes: &[[f32; 3]],
    tris: &[[u32; 3]],
    tags: &[i32],
    points: &[f32],
    patch: &[f32],
    centre: [f32; 3],
    reach: f32,
) -> Seats {
    let n = points.len() / 3;
    let pts: Vec<[f32; 3]> = (0..n)
        .map(|i| [points[3 * i], points[3 * i + 1], points[3 * i + 2]])
        .collect();
    let patch_of = |i: usize| patch.get(i).copied().unwrap_or(0.0).max(0.0);
    let mut out = Seats {
        foot: points[..n * 3].to_vec(),
        normal: vec![0.0; n * 3],
        distance: vec![f32::INFINITY; n],
    };
    if n == 0 || tris.is_empty() || reach.is_nan() || reach < 0.0 {
        return out;
    }
    let max_patch = (0..n).map(patch_of).fold(0.0f32, f32::max);
    let grid = Grid::build(&pts, (reach + max_patch).max(1.0));
    let corners = |t: &[u32; 3]| -> Option<[[f32; 3]; 3]> {
        Some([
            *nodes.get(t[0] as usize)?,
            *nodes.get(t[1] as usize)?,
            *nodes.get(t[2] as usize)?,
        ])
    };

    let lists = NearLists::build(&pts, reach + max_patch);

    // Pass 1: the nearest triangle within reach, and the triangles within `reach + patch` of some
    // point, which are the only ones pass 2 can need.
    let reach2 = reach * reach;
    let wide = reach + max_patch;
    let mut best = vec![(reach2, u32::MAX); n];
    let mut candidates: Vec<u32> = Vec::new();
    for (ti, t) in tris.iter().enumerate() {
        let Some(c) = corners(t) else { continue };
        // A bounding sphere, so most pairs are refused before the exact closest point.
        let m: [f32; 3] = std::array::from_fn(|k| (c[0][k] + c[1][k] + c[2][k]) / 3.0);
        let rad2 = d2(c[0], m).max(d2(c[1], m)).max(d2(c[2], m));
        let near = lists.at(m);
        if near.is_empty() && rad2 <= RAD_MAX * RAD_MAX {
            continue;
        }
        let rad = rad2.sqrt();
        let mut wanted = false;
        let far = (wide + rad) * (wide + rad);
        let mut test = |pi: usize| {
            let dm = d2(pts[pi], m);
            if dm > far {
                return;
            }
            wanted = true;
            let gap = dm.sqrt() - rad;
            if gap > 0.0 && gap * gap > best[pi].0 {
                return;
            }
            let f = closest_on_triangle(pts[pi], c[0], c[1], c[2]);
            let d = d2(pts[pi], f);
            if d < best[pi].0 || (d <= reach2 && best[pi].1 == u32::MAX) {
                best[pi] = (d, ti as u32);
                out.foot[3 * pi..3 * pi + 3].copy_from_slice(&f);
            }
        };
        if rad <= RAD_MAX {
            for &pi in near {
                test(pi as usize);
            }
        } else {
            let (lo, hi) = tri_box(c, wide);
            grid.visit(lo, hi, &mut test);
        }
        if wanted {
            candidates.push(ti as u32);
        }
    }
    let own: Vec<Option<([f32; 3], i32)>> = best
        .iter()
        .map(|&(_, ti)| {
            let t = tris.get(ti as usize)?;
            let c = corners(t)?;
            Some((
                cross(sub(c[1], c[0]), sub(c[2], c[0])),
                tags.get(ti as usize).copied().unwrap_or(0),
            ))
        })
        .collect();

    // Pass 2: the area-weighted normal of the patch around each foot (|cross| = 2 × area).
    let feet: Vec<[f32; 3]> = (0..n)
        .map(|i| [out.foot[3 * i], out.foot[3 * i + 1], out.foot[3 * i + 2]])
        .collect();
    let mut sum = vec![[0.0f32; 3]; n];
    let feet_grid = Grid::build(&feet, (reach + max_patch).max(1.0));
    let mut wanted: Vec<i32> = own.iter().flatten().map(|o| o.1).collect();
    wanted.sort_unstable();
    wanted.dedup();
    for &ti in &candidates {
        let ti = ti as usize;
        let tag = tags.get(ti).copied().unwrap_or(0);
        if wanted.binary_search(&tag).is_err() {
            continue;
        }
        let Some(c) = corners(&tris[ti]) else {
            continue;
        };
        let centroid = [
            (c[0][0] + c[1][0] + c[2][0]) / 3.0,
            (c[0][1] + c[1][1] + c[2][1]) / 3.0,
            (c[0][2] + c[1][2] + c[2][2]) / 3.0,
        ];
        let mut nrm: Option<[f32; 3]> = None;
        feet_grid.visit(
            [
                centroid[0] - max_patch,
                centroid[1] - max_patch,
                centroid[2] - max_patch,
            ],
            [
                centroid[0] + max_patch,
                centroid[1] + max_patch,
                centroid[2] + max_patch,
            ],
            |pi| {
                let Some((on, otag)) = own[pi] else { return };
                let r = patch_of(pi);
                if otag != tag || d2(feet[pi], centroid) > r * r {
                    return;
                }
                let tn = *nrm.get_or_insert_with(|| cross(sub(c[1], c[0]), sub(c[2], c[0])));
                if dot(tn, on) > 0.0 {
                    for k in 0..3 {
                        sum[pi][k] += tn[k];
                    }
                }
            },
        );
    }
    for i in 0..n {
        let Some((on, _)) = own[i] else { continue };
        // The nearest triangle itself always counts, so a patch smaller than it is still its normal.
        let s = if dot(sum[i], sum[i]) > 0.0 {
            sum[i]
        } else {
            on
        };
        let l = dot(s, s).sqrt();
        if l.is_nan() || l <= 0.0 {
            continue;
        }
        let mut v = [s[0] / l, s[1] / l, s[2] / l];
        if dot(v, sub(feet[i], centre)) < 0.0 {
            v = [-v[0], -v[1], -v[2]];
        }
        out.normal[3 * i..3 * i + 3].copy_from_slice(&v);
        out.distance[i] = best[i].0.sqrt();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A unit-spaced grid in z = 0 over [-20, 20]², wound so its normals point −z: the op must turn
    /// them to face away from a centre below the plane.
    fn plane() -> (Vec<[f32; 3]>, Vec<[u32; 3]>, Vec<i32>) {
        let m = 41u32;
        let mut nodes = vec![];
        for y in 0..m {
            for x in 0..m {
                nodes.push([x as f32 - 20.0, y as f32 - 20.0, 0.0]);
            }
        }
        let mut tris = vec![];
        for y in 0..m - 1 {
            for x in 0..m - 1 {
                let a = y * m + x;
                tris.push([a, a + m, a + 1]);
                tris.push([a + 1, a + m, a + m + 1]);
            }
        }
        let tags = vec![7; tris.len()];
        (nodes, tris, tags)
    }

    #[test]
    fn a_point_above_a_plane_stands_on_its_foot_facing_up() {
        let (nodes, tris, tags) = plane();
        let s = seat_points(
            &nodes,
            &tris,
            &tags,
            &[2.3, -4.6, 3.0, 0.5, 0.5, -1.5],
            &[5.0, 5.0],
            [0.0, 0.0, -50.0],
            10.0,
        );
        assert_eq!(&s.foot[..3], &[2.3, -4.6, 0.0]);
        assert_eq!(&s.normal[..3], &[0.0, 0.0, 1.0]);
        assert!((s.distance[0] - 3.0).abs() < 1e-6);
        // Below the plane, the foot is still on it and the normal still faces away from the centre.
        assert_eq!(&s.foot[3..6], &[0.5, 0.5, 0.0]);
        assert_eq!(&s.normal[3..6], &[0.0, 0.0, 1.0]);
        assert!((s.distance[1] - 1.5).abs() < 1e-6);
    }

    #[test]
    fn a_point_out_of_reach_keeps_its_place() {
        let (nodes, tris, tags) = plane();
        let s = seat_points(
            &nodes,
            &tris,
            &tags,
            &[0.0, 0.0, 10.5],
            &[5.0],
            [0.0, 0.0, -50.0],
            10.0,
        );
        assert_eq!(&s.foot[..], &[0.0, 0.0, 10.5]);
        assert!(s.distance[0].is_infinite());
        // Past the plane's edge the foot is on the edge.
        let s = seat_points(
            &nodes,
            &tris,
            &tags,
            &[23.0, 0.0, 4.0],
            &[5.0],
            [0.0, 0.0, -50.0],
            10.0,
        );
        assert_eq!(&s.foot[..], &[20.0, 0.0, 0.0]);
        assert!((s.distance[0] - 5.0).abs() < 1e-6);
    }

    /// An icosphere-free sphere: a UV sphere of radius 80 about (3, −2, 5), 128 × 64. The foot of a
    /// point is on the polygon, so it is within the chord sagitta of the analytic `c + 80·u`, and the
    /// normal within a few degrees of `u`.
    #[test]
    fn points_around_a_sphere_face_outward() {
        let (c, r, nu, nv) = ([3.0f32, -2.0, 5.0], 80.0f32, 128u32, 64u32);
        let mut nodes = vec![];
        for j in 0..=nv {
            let th = std::f32::consts::PI * j as f32 / nv as f32;
            for i in 0..nu {
                let ph = 2.0 * std::f32::consts::PI * i as f32 / nu as f32;
                nodes.push([
                    c[0] + r * th.sin() * ph.cos(),
                    c[1] + r * th.sin() * ph.sin(),
                    c[2] + r * th.cos(),
                ]);
            }
        }
        let mut tris = vec![];
        for j in 0..nv {
            for i in 0..nu {
                let a = j * nu + i;
                let b = j * nu + (i + 1) % nu;
                tris.push([a, b, a + nu]);
                tris.push([b, b + nu, a + nu]);
            }
        }
        let tags = vec![1005; tris.len()];
        let dirs = [
            [0.6f32, 0.0, 0.8],
            [-0.48, 0.6, 0.64],
            [0.0, -1.0, 0.0],
            [0.36, 0.48, -0.8],
        ];
        let mut pts = vec![];
        for (k, d) in dirs.iter().enumerate() {
            let rr = r + [2.0, -3.0, 0.5, 6.0][k];
            pts.extend((0..3).map(|a| c[a] + rr * d[a]));
        }
        let s = seat_points(&nodes, &tris, &tags, &pts, &[6.0; 4], c, 10.0);
        let sag = r * (1.0 - (std::f32::consts::PI / nv as f32).cos());
        for (k, d) in dirs.iter().enumerate() {
            let f = &s.foot[3 * k..3 * k + 3];
            let rf = ((f[0] - c[0]).powi(2) + (f[1] - c[1]).powi(2) + (f[2] - c[2]).powi(2)).sqrt();
            assert!(rf <= r + 1e-3 && rf >= r - sag - 1e-3, "foot radius {rf}");
            let n = &s.normal[3 * k..3 * k + 3];
            let cos = n[0] * d[0] + n[1] * d[1] + n[2] * d[2];
            assert!(cos > 0.997, "normal {k} off by acos({cos})");
        }
    }

    /// Two tags 2 mm apart, parallel: the point nearer the upper one takes its foot, and the lower
    /// sheet's triangles never enter its normal even though they lie inside the patch.
    #[test]
    fn two_tags_close_together_do_not_mix() {
        let (mut nodes, mut tris, mut tags) = plane();
        let n0 = nodes.len() as u32;
        // A tilted second sheet of tag 8 crossing below: z = -2 + 0.5 x.
        let lower: Vec<[f32; 3]> = nodes
            .iter()
            .map(|p| [p[0], p[1], -2.0 + 0.5 * p[0]])
            .collect();
        nodes.extend(lower);
        let more: Vec<[u32; 3]> = tris
            .iter()
            .map(|t| [t[0] + n0, t[1] + n0, t[2] + n0])
            .collect();
        tags.extend(vec![8; more.len()]);
        tris.extend(more);
        let s = seat_points(
            &nodes,
            &tris,
            &tags,
            &[-6.0, 1.0, 1.0],
            &[5.0],
            [0.0, 0.0, -50.0],
            10.0,
        );
        assert_eq!(&s.foot[..], &[-6.0, 1.0, 0.0]);
        assert_eq!(&s.normal[..], &[0.0, 0.0, 1.0]);
    }
}
