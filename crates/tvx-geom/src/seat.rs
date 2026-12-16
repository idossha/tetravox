//! `seat_points` (§6.3): where a standing solid stands. For each point, the nearest stored
//! triangle within `reach` (of the outermost tag first, when asked and there is one), the foot on
//! it, and the area-weighted normal of the same-tag triangles whose centroid lies within the point's
//! `patch` of the foot and that face the way the nearest triangle faces, turned outward by the
//! tag's winding vote (away from `centre` when the vote is too weak to trust).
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
            // Clamped before the cast: on wasm32 an absurd spread saturated `as usize` and `+ 1`
            // wrapped to 0. Capped so a pathological spread cannot allocate without bound.
            dims[k] = ((hi[k] - lo[k]) / cell).floor().clamp(0.0, GRID_MAX - 1.0) as usize + 1;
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

    /// Calls `f` for every point in the cells a box touches.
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

/// Coordinates past this are not a position on a head (`seat_points` leaves such a point unseated).
const POINT_MAX_MM: f32 = 1e6;

/// Cells per axis of either grid, so an absurd coordinate makes cells bigger instead of the grid.
const GRID_MAX: f32 = 64.0;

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
            std::array::from_fn(|k| ((hi[k] - lo[k]) / cell).ceil().clamp(1.0, GRID_MAX) as usize);
        let cell = (0..3).fold(cell, |c, k| c.max((hi[k] - lo[k]) / GRID_MAX));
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

/// One tag's box and winding vote: `vote = Σ cross·(centroid − centre)` against
/// `abs = Σ |cross|·|centroid − centre|`.
#[derive(Clone, Copy)]
struct TagStat {
    tag: i32,
    lo: [f32; 3],
    hi: [f32; 3],
    vote: f64,
    abs: f64,
}

/// One point's nearest triangle of one tag: (tag slot in the stats, d², triangle, foot).
type TagNearest = (usize, f32, u32, [f32; 3]);

/// Below this |vote| / abs a tag's winding is too mixed to say which side is out. On ernie the
/// scalp scores 0.76, grey matter 0.28 and white matter 0.11.
const VOTE_MIN: f64 = 0.05;

/// The tag with the largest box diagonal, when that box grown by `reach` holds every other tag's
/// box (electrode and gel tags may stick out of a scalp by less than `reach`).
fn outermost_tag(stats: &[TagStat], reach: f32) -> Option<i32> {
    let diag = |s: &TagStat| d2(s.lo, s.hi);
    let big = stats
        .iter()
        .filter(|s| diag(s).is_finite())
        .max_by(|a, b| diag(a).total_cmp(&diag(b)))?;
    stats
        .iter()
        .all(|s| (0..3).all(|k| s.lo[k] >= big.lo[k] - reach && s.hi[k] <= big.hi[k] + reach))
        .then_some(big.tag)
}

/// §6.3. `points` are xyz triples, `patch` one radius per point (mm). With `outermost`, a point
/// within `reach` of the outermost tag (see [`outermost_tag`]) stands on it even when another tag is
/// nearer. Ties in distance keep the lower triangle index, so the answer is deterministic.
#[allow(clippy::too_many_arguments)]
pub fn seat_points(
    nodes: &[[f32; 3]],
    tris: &[[u32; 3]],
    tags: &[i32],
    points: &[f32],
    patch: &[f32],
    centre: [f32; 3],
    reach: f32,
    outermost: bool,
) -> Seats {
    let n = points.len() / 3;
    let pts: Vec<[f32; 3]> = (0..n)
        .map(|i| [points[3 * i], points[3 * i + 1], points[3 * i + 2]])
        .collect();
    // Capped like the coordinates: an infinite patch made the grid's cells infinite and its size 0.
    let patch_of = |i: usize| {
        let r = patch.get(i).copied().unwrap_or(0.0);
        r.clamp(0.0, POINT_MAX_MM).max(0.0)
    };
    let mut out = Seats {
        foot: points[..n * 3].to_vec(),
        normal: vec![0.0; n * 3],
        distance: vec![f32::INFINITY; n],
    };
    if n == 0 || tris.is_empty() || reach.is_nan() || reach < 0.0 {
        return out;
    }
    // A point past a kilometre takes no part: a non-finite one makes every grid's bounds NaN, and
    // a huge one spreads the cells past what f32 can place a head-sized box in.
    let good: Vec<usize> = (0..n)
        .filter(|&i| pts[i].iter().all(|v| v.abs() <= POINT_MAX_MM))
        .collect();
    if good.len() < n {
        let sub: Vec<f32> = good.iter().flat_map(|&i| pts[i]).collect();
        let sub_patch: Vec<f32> = good.iter().map(|&i| patch_of(i)).collect();
        let s = seat_points(
            nodes, tris, tags, &sub, &sub_patch, centre, reach, outermost,
        );
        for (j, &i) in good.iter().enumerate() {
            out.foot[3 * i..3 * i + 3].copy_from_slice(&s.foot[3 * j..3 * j + 3]);
            out.normal[3 * i..3 * i + 3].copy_from_slice(&s.normal[3 * j..3 * j + 3]);
            out.distance[i] = s.distance[j];
        }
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

    // Pass 1, one walk of the triangles: each tag's box and vote, each point's nearest triangle of
    // each tag within reach, and the triangles within `reach + patch` of some point, which are the
    // only ones pass 2 can need.
    let reach2 = reach * reach;
    let wide = reach + max_patch;
    let mut stats: Vec<TagStat> = Vec::new();
    let mut last = usize::MAX;
    let mut by_tag: Vec<Vec<TagNearest>> = vec![Vec::new(); n];
    let mut candidates: Vec<u32> = Vec::new();
    for (ti, t) in tris.iter().enumerate() {
        let Some(c) = corners(t) else { continue };
        let tag = tags.get(ti).copied().unwrap_or(0);
        // Tags come in long runs, so the last one found is nearly always the one wanted.
        if last >= stats.len() || stats[last].tag != tag {
            last = stats.iter().position(|s| s.tag == tag).unwrap_or_else(|| {
                stats.push(TagStat {
                    tag,
                    lo: [f32::INFINITY; 3],
                    hi: [f32::NEG_INFINITY; 3],
                    vote: 0.0,
                    abs: 0.0,
                });
                stats.len() - 1
            });
        }
        let slot = last;
        let m: [f32; 3] = std::array::from_fn(|k| (c[0][k] + c[1][k] + c[2][k]) / 3.0);
        let cr = cross(sub(c[1], c[0]), sub(c[2], c[0]));
        let area2 = dot(cr, cr);
        {
            let st = &mut stats[slot];
            st.lo = std::array::from_fn(|k| st.lo[k].min(c[0][k].min(c[1][k]).min(c[2][k])));
            st.hi = std::array::from_fn(|k| st.hi[k].max(c[0][k].max(c[1][k]).max(c[2][k])));
            let r = sub(m, centre);
            let v = dot(cr, r);
            let w = (area2 * dot(r, r)).sqrt();
            if v.is_finite() && w.is_finite() {
                st.vote += v as f64;
                st.abs += w as f64;
            }
        }
        // A bounding sphere, so most pairs are refused before the exact closest point.
        let rad2 = d2(c[0], m).max(d2(c[1], m)).max(d2(c[2], m));
        let near = lists.at(m);
        if near.is_empty() && rad2 <= RAD_MAX * RAD_MAX {
            continue;
        }
        // A zero-area triangle has no normal to stand on.
        if area2.is_nan() || area2 <= 0.0 {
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
            let have = by_tag[pi].iter().position(|e| e.0 == slot);
            let bound = have.map_or(reach2, |h| by_tag[pi][h].1);
            let gap = dm.sqrt() - rad;
            if gap > 0.0 && gap * gap > bound {
                return;
            }
            let f = closest_on_triangle(pts[pi], c[0], c[1], c[2]);
            let d = d2(pts[pi], f);
            match have {
                Some(h) if d < by_tag[pi][h].1 => by_tag[pi][h] = (slot, d, ti as u32, f),
                None if d <= reach2 => by_tag[pi].push((slot, d, ti as u32, f)),
                _ => {}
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
    let outer = if outermost {
        outermost_tag(&stats, reach)
    } else {
        None
    };
    // The outermost tag's triangle when there is one within reach, else the nearest of any tag;
    // ties keep the lower triangle index.
    let mut best = vec![(reach2, u32::MAX); n];
    for i in 0..n {
        let pick = by_tag[i]
            .iter()
            .find(|e| Some(stats[e.0].tag) == outer)
            .or_else(|| {
                by_tag[i]
                    .iter()
                    .min_by(|a, b| a.1.total_cmp(&b.1).then(a.2.cmp(&b.2)))
            });
        if let Some(&(_, d, ti, f)) = pick {
            best[i] = (d, ti);
            out.foot[3 * i..3 * i + 3].copy_from_slice(&f);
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
        let Some((on, tag)) = own[i] else { continue };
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
        // `s` follows the nearest triangle's winding; the tag's vote says which way that is out.
        let vote = stats
            .iter()
            .find(|st| st.tag == tag)
            .filter(|st| st.abs > 0.0 && st.vote.abs() >= VOTE_MIN * st.abs)
            .map(|st| st.vote);
        let flip = match vote {
            Some(sum) => sum < 0.0,
            None => dot(v, sub(feet[i], centre)) < 0.0,
        };
        if flip {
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
    use std::f32::consts::PI;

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
            false,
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
            false,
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
            false,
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
            let th = PI * j as f32 / nv as f32;
            for i in 0..nu {
                let ph = 2.0 * PI * i as f32 / nu as f32;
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
        let s = seat_points(&nodes, &tris, &tags, &pts, &[6.0; 4], c, 10.0, false);
        let sag = r * (1.0 - (PI / nv as f32).cos());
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
    /// sheet's triangles never enter its normal even though they lie inside the patch and another
    /// point stands on them.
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
            &[-6.0, 1.0, 1.0, -6.0, -10.0, -7.0],
            &[5.0; 2],
            [0.0, 0.0, -50.0],
            10.0,
            false,
        );
        assert_eq!(&s.foot[..3], &[-6.0, 1.0, 0.0]);
        assert_eq!(&s.normal[..3], &[0.0, 0.0, 1.0]);
        let tilted = dir(&s.normal[3..]);
        assert!(dot(tilted, [-0.5, 0.0, 1.0]) > 1.118, "{tilted:?}");
    }

    /// A UV sphere of radius `r` about `c`, `nu × nv`, appended to `nodes`/`tris`/`tags`. `outward`
    /// winds it with its cross products out of the sphere.
    fn add_sphere(
        mesh: &mut (Vec<[f32; 3]>, Vec<[u32; 3]>, Vec<i32>),
        c: [f32; 3],
        r: f32,
        tag: i32,
        outward: bool,
    ) {
        let (nu, nv) = (96u32, 48u32);
        let base = mesh.0.len() as u32;
        for j in 0..=nv {
            let th = PI * j as f32 / nv as f32;
            for i in 0..nu {
                let ph = 2.0 * PI * i as f32 / nu as f32;
                mesh.0.push([
                    c[0] + r * th.sin() * ph.cos(),
                    c[1] + r * th.sin() * ph.sin(),
                    c[2] + r * th.cos(),
                ]);
            }
        }
        for j in 0..nv {
            for i in 0..nu {
                let a = base + j * nu + i;
                let b = base + j * nu + (i + 1) % nu;
                // [a, b, a + nu] winds outward for this parametrisation (z down the rows).
                let (t1, t2) = ([a, b, a + nu], [b, b + nu, a + nu]);
                if outward {
                    mesh.1.extend([t1, t2]);
                } else {
                    mesh.1
                        .extend([[t1[0], t1[2], t1[1]], [t2[0], t2[2], t2[1]]]);
                }
                mesh.2.extend([tag, tag]);
            }
        }
    }

    fn dir(n: &[f32]) -> [f32; 3] {
        [n[0], n[1], n[2]]
    }

    /// Skin (r 80) over skull (r 74): a point 5 mm under the skin is nearer the skull, and only the
    /// electrodes' `outermost` puts it on the skin. A point out of the skin's reach falls back to
    /// the nearest surface.
    #[test]
    fn outermost_takes_the_skin_over_a_nearer_skull() {
        let mut m = (vec![], vec![], vec![]);
        add_sphere(&mut m, [0.0; 3], 80.0, 1005, true);
        add_sphere(&mut m, [0.0; 3], 74.0, 1007, true);
        let pts = [0.0, 0.0, 75.0, 0.0, 0.0, 64.0];
        let near = seat_points(&m.0, &m.1, &m.2, &pts, &[5.0; 2], [0.0; 3], 10.0, false);
        assert!(
            (near.foot[2] - 74.0).abs() < 0.1,
            "nearest: skull, got {:?}",
            &near.foot[..3]
        );
        let outer = seat_points(&m.0, &m.1, &m.2, &pts, &[5.0; 2], [0.0; 3], 10.0, true);
        assert!(
            (outer.foot[2] - 80.0).abs() < 0.1,
            "outermost: skin, got {:?}",
            &outer.foot[..3]
        );
        assert!((outer.distance[0] - 5.0).abs() < 0.1);
        // 16 mm under the skin is out of its reach: the skull, 10 mm away, is next.
        assert!(
            (outer.foot[5] - 74.0).abs() < 0.1,
            "fallback: {:?}",
            &outer.foot[3..6]
        );
    }

    /// A tag sticking out of the scalp by less than `reach` (an electrode's gel) keeps the scalp
    /// outermost; one sticking out by more means there is no outermost tag, and the nearest wins.
    #[test]
    fn outermost_tolerates_what_sticks_out_by_less_than_reach() {
        let pts = [0.0, 0.0, 75.0];
        for (offset, skin) in [(6.0f32, true), (30.0, false)] {
            let mut m = (vec![], vec![], vec![]);
            add_sphere(&mut m, [0.0; 3], 80.0, 1005, true);
            add_sphere(&mut m, [0.0; 3], 74.0, 1007, true);
            add_sphere(&mut m, [0.0, 0.0, 80.0 + offset - 4.0], 4.0, 101, true);
            let s = seat_points(&m.0, &m.1, &m.2, &pts, &[5.0], [0.0; 3], 10.0, true);
            let want = if skin { 80.0 } else { 74.0 };
            assert!(
                (s.foot[2] - want).abs() < 0.1,
                "offset {offset}: {:?}",
                &s.foot[..3]
            );
        }
    }

    /// Outward comes from the tag's winding vote, not from `centre`: with `centre` placed outside the
    /// sphere (an ear seen from the middle of a head), every normal still points out of the sphere,
    /// for either winding.
    #[test]
    fn outward_follows_the_winding_vote_not_the_centre() {
        for outward in [true, false] {
            let mut m = (vec![], vec![], vec![]);
            add_sphere(&mut m, [0.0; 3], 20.0, 5, outward);
            let dirs = [[0.0f32, 0.0, 1.0], [0.0, 0.0, -1.0], [0.8, 0.0, -0.6]];
            let pts: Vec<f32> = dirs.iter().flat_map(|d| d.map(|x| 21.0 * x)).collect();
            let s = seat_points(
                &m.0,
                &m.1,
                &m.2,
                &pts,
                &[5.0; 3],
                [0.0, 0.0, 40.0],
                10.0,
                false,
            );
            for (k, d) in dirs.iter().enumerate() {
                let n = dir(&s.normal[3 * k..]);
                assert!(dot(n, *d) > 0.99, "outward={outward}, point {k}: {n:?}");
            }
        }
    }

    /// With every second quad wound the other way the vote says nothing, and outward is away from
    /// `centre` as before, over either kind of quad.
    #[test]
    fn a_mixed_winding_falls_back_to_the_centre() {
        let mut m = (vec![], vec![], vec![]);
        add_sphere(&mut m, [0.0; 3], 20.0, 5, true);
        for (i, t) in m.1.iter_mut().enumerate() {
            if (i / 2) % 2 == 0 {
                t.swap(1, 2);
            }
        }
        // Over four neighbouring quads south of the equator; the patch is smaller than one.
        let dirs: Vec<[f32; 3]> = (0..4)
            .map(|i| {
                let (th, ph) = (36.5 * PI / 48.0, (i as f32 + 0.5) * 2.0 * PI / 96.0);
                [th.sin() * ph.cos(), th.sin() * ph.sin(), th.cos()]
            })
            .collect();
        let pts: Vec<f32> = dirs.iter().flat_map(|d| d.map(|x| 21.0 * x)).collect();
        let centre = [0.0, 0.0, 40.0];
        let s = seat_points(&m.0, &m.1, &m.2, &pts, &[0.1; 4], centre, 10.0, false);
        for (k, d) in dirs.iter().enumerate() {
            let n = dir(&s.normal[3 * k..]);
            assert!(dot(n, *d) > 0.99, "quad {k} faces {n:?}");
        }
    }

    /// A zero-area triangle right under the point is never its nearest: the plane, 1 mm further
    /// down, is.
    #[test]
    fn a_zero_area_triangle_is_never_nearest() {
        let (mut nodes, mut tris, mut tags) = plane();
        let k = nodes.len() as u32;
        nodes.extend([[0.0, 0.0, 1.0], [1.0, 0.0, 1.0], [2.0, 0.0, 1.0]]);
        tris.push([k, k + 1, k + 2]);
        tags.push(9);
        let s = seat_points(
            &nodes,
            &tris,
            &tags,
            &[0.5, 0.0, 2.0],
            &[5.0],
            [0.0, 0.0, -50.0],
            10.0,
            false,
        );
        assert_eq!(&s.foot[..], &[0.5, 0.0, 0.0]);
        assert!((s.distance[0] - 2.0).abs() < 1e-6);
    }

    /// Absurd and non-finite coordinates leave those points unseated, seat the others, and never panic.
    #[test]
    fn absurd_coordinates_do_not_panic() {
        let (nodes, tris, tags) = plane();
        let pts = [
            1.0,
            1.0,
            2.0,
            7e10,
            -7e10,
            7e10,
            f32::NAN,
            0.0,
            0.0,
            f32::INFINITY,
            0.0,
            1.0,
        ];
        let s = seat_points(
            &nodes,
            &tris,
            &tags,
            &pts,
            &[5.0; 4],
            [0.0, 0.0, -50.0],
            10.0,
            true,
        );
        assert_eq!(&s.foot[..3], &[1.0, 1.0, 0.0]);
        assert!(s.distance[1..].iter().all(|d| d.is_infinite()));
        // A net spread over most of the kilometre still makes small grids.
        let far = [1.0, 1.0, 2.0, -9e5, -9e5, -9e5, 9e5, 9e5, 9e5];
        let s = seat_points(&nodes, &tris, &tags, &far, &[5.0; 3], [0.0; 3], 10.0, true);
        assert_eq!(&s.foot[..3], &[1.0, 1.0, 0.0]);
        assert!(s.distance[1..].iter().all(|d| d.is_infinite()));
        // −∞ beside a good point, and a net whose only point is infinite (NaN bounds once).
        for (pts, good) in [
            (vec![1.0, 1.0, 2.0, f32::NEG_INFINITY, 0.0, 0.0], true),
            (vec![f32::INFINITY, 0.0, 0.0], false),
            (vec![f32::NEG_INFINITY, 0.0, 0.0], false),
        ] {
            let k = pts.len() / 3;
            let s = seat_points(
                &nodes,
                &tris,
                &tags,
                &pts,
                &vec![5.0; k],
                [0.0; 3],
                10.0,
                true,
            );
            if good {
                assert!((s.distance[0] - 2.0).abs() < 1e-6, "{:?}", s.distance);
            }
            assert!(s.distance[k - 1].is_infinite());
        }
    }

    /// Nor does an absurd patch: it takes the whole sheet, or only the nearest triangle.
    #[test]
    fn absurd_patches_do_not_panic() {
        let (nodes, tris, tags) = plane();
        for r in [f32::INFINITY, f32::NAN, 3e38, -1.0] {
            let pts = [1.0, 1.0, 2.0, 5.0, 5.0, 3.0];
            let s = seat_points(
                &nodes,
                &tris,
                &tags,
                &pts,
                &[r, 5.0],
                [0.0, 0.0, -50.0],
                10.0,
                true,
            );
            assert_eq!(&s.foot[..], &[1.0, 1.0, 0.0, 5.0, 5.0, 0.0], "patch {r}");
            assert_eq!(&s.normal[..], &[0.0, 0.0, 1.0, 0.0, 0.0, 1.0], "patch {r}");
        }
    }
}
