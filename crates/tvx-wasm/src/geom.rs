//! Every §6.3 call site, behind one cargo feature.
//!
//! `tvx-geom` is still the Phase-0 signature stub: every function in it is `unimplemented!()`, and
//! `tvx-geom` belongs to another agent (AGENTS rule 3), so this crate cannot fill it in. Calling a
//! stub from wasm is not a recoverable error — `unimplemented!()` panics, a panic on
//! `wasm32-unknown-unknown` traps, and a trapped module is poisoned for the life of the worker
//! (§5 rule 8). Twelve of the eighteen §6.5.2 ops route through §6.3, and so does `load_mesh`'s
//! load-time work, so an ungated call would take the *whole* mesh half of the protocol down with
//! it, including ops that only need the parsed `Mesh`.
//!
//! So the call sites live here, written exactly as they will run, behind `--features geom`:
//!
//! * **feature on** — every wrapper is `tvx_geom::<same name>`, one-to-one, no logic of its own.
//! * **feature off** (the default while `tvx-geom` is a stub) — every wrapper returns
//!   `Error::Unsupported`, which reaches the client as a clean `{ code: 'unsupported' }` and leaves
//!   the module alive, and `load_mesh` skips the load-time trio.
//!
//! **The integrator flips `default = ["geom"]` in `crates/tvx-wasm/Cargo.toml` in the same commit
//! that merges a real `tvx-geom`.** `cargo clippy --workspace --all-targets --features geom` keeps
//! the enabled arm compiling in the meantime.

use tvx_core::{BitMask, Error, Field, Plane, ProgressSink, Result};
use tvx_geom::{
    Centroids, Cut, IsolateCriteria, LabelCentroid, OrientReport, PointLocator, ProbeHit,
    SurfaceBuffers, SurfaceVariant, TetBlocks, TetTopology,
};
use tvx_mesh_io::{ElmField, Mesh};
use tvx_nifti::{Volume, VolumeData};

/// True when this build calls the real `tvx-geom`. The e2e suite reads it through
/// `mesh_surface` on a fixture and skips the geometry specs rather than failing them.
pub const ENABLED: bool = cfg!(feature = "geom");

#[cfg_attr(feature = "geom", allow(dead_code))]
fn unavailable(what: &str) -> Error {
    Error::Unsupported(format!(
        "tvx-geom §6.3 is not built into this module, so `{what}` is unavailable: \
         tvx-geom is still the Phase-0 `unimplemented!()` stub. Rebuild tvx-wasm with \
         `--features geom` once a real tvx-geom has landed (docs/DECISIONS.md)."
    ))
}

/// §6.4: "Morton reorder and `build_tet_blocks` are built here", plus the `OrientReport`
/// `load_mesh`'s meta carries. Tet-side work is skipped for a mesh with no tets — there is nothing
/// to order or block, and `tet_perm` is empty by construction. The `PointLocator` is not built
/// here: [`locate_point`] builds it on first use.
pub fn load_time(mesh: &mut Mesh) -> (Option<TetBlocks>, OrientReport) {
    #[cfg(feature = "geom")]
    {
        let orient = tvx_geom::orient_surface(&mesh.nodes, &mut mesh.tris);
        if mesh.tets.is_empty() {
            return (None, orient);
        }
        mesh.tet_perm = tvx_geom::morton_reorder(mesh);
        let blocks = tvx_geom::build_tet_blocks(mesh, 64);
        (Some(blocks), orient)
    }
    #[cfg(not(feature = "geom"))]
    {
        // `read_msh` already emits the identity `tet_perm` (§6.2), so the Gmsh element numbers
        // reconstructed from it are the file's own — correct, merely without spatial locality.
        let _ = mesh;
        (None, OrientReport::default())
    }
}

pub fn tag_surfaces(
    mesh: &Mesh,
    variant: SurfaceVariant,
    p: &mut dyn ProgressSink,
) -> Result<SurfaceBuffers> {
    #[cfg(feature = "geom")]
    {
        tvx_geom::tag_surfaces(mesh, variant, p)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (mesh, variant, p);
        Err(unavailable("tag_surfaces"))
    }
}

pub fn extract_boundary(
    mesh: &Mesh,
    topo: Option<&TetTopology>,
    mask: Option<&BitMask>,
    variant: SurfaceVariant,
    p: &mut dyn ProgressSink,
) -> Result<SurfaceBuffers> {
    #[cfg(feature = "geom")]
    {
        tvx_geom::extract_boundary(mesh, topo, mask, variant, p)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (mesh, topo, mask, variant, p);
        Err(unavailable("extract_boundary"))
    }
}

pub fn build_topology(mesh: &Mesh, p: &mut dyn ProgressSink) -> Result<TetTopology> {
    #[cfg(feature = "geom")]
    {
        tvx_geom::build_topology(mesh, p)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (mesh, p);
        Err(unavailable("build_topology"))
    }
}

/// The block index is a load-time invariant of [`load_time`], so it is `None` exactly when §6.3 is
/// not built in — and then the honest answer is `plane_cut`'s own, not "this mesh has no index".
pub fn plane_cut(
    mesh: &Mesh,
    blocks: Option<&TetBlocks>,
    planes: &[Plane],
    mask: Option<&BitMask>,
) -> Result<Vec<Cut>> {
    #[cfg(feature = "geom")]
    {
        let Some(blocks) = blocks else {
            return Err(Error::Parse(
                "this mesh has no tet block index (no tets)".into(),
            ));
        };
        tvx_geom::plane_cut(mesh, blocks, planes, mask)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (mesh, blocks, planes, mask);
        Err(unavailable("plane_cut"))
    }
}

pub fn isolate(
    mesh: &Mesh,
    crit: &IsolateCriteria,
    label_volume: Option<&VolumeData>,
    p: &mut dyn ProgressSink,
) -> Result<BitMask> {
    #[cfg(feature = "geom")]
    {
        tvx_geom::isolate(mesh, crit, label_volume, p)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (mesh, crit, label_volume, p);
        Err(unavailable("isolate"))
    }
}

pub fn elm_to_node(mesh: &Mesh, field: &ElmField) -> Result<Field> {
    #[cfg(feature = "geom")]
    {
        tvx_geom::elm_to_node(mesh, field)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (mesh, field);
        Err(unavailable("elm_to_node"))
    }
}

pub fn node_to_elm(mesh: &Mesh, field: &Field) -> Result<ElmField> {
    #[cfg(feature = "geom")]
    {
        tvx_geom::node_to_elm(mesh, field)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (mesh, field);
        Err(unavailable("node_to_elm"))
    }
}

pub fn marching_cubes(
    vol: &Volume,
    vol_index: usize,
    iso: f32,
    smooth: bool,
    p: &mut dyn ProgressSink,
) -> Result<SurfaceBuffers> {
    #[cfg(feature = "geom")]
    {
        tvx_geom::marching_cubes(vol, vol_index, iso, smooth, p)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (vol, vol_index, iso, smooth, p);
        Err(unavailable("marching_cubes"))
    }
}

/// §6.3's `marching_cubes_fit`: the surface, and the block-average factor it was built at.
pub fn marching_cubes_fit(
    vol: &Volume,
    vol_index: usize,
    iso: f32,
    smooth: bool,
    max_reduction: usize,
    p: &mut dyn ProgressSink,
) -> Result<(SurfaceBuffers, usize)> {
    #[cfg(feature = "geom")]
    {
        tvx_geom::marching_cubes_fit(vol, vol_index, iso, smooth, max_reduction, p)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (vol, vol_index, iso, smooth, max_reduction, p);
        Err(unavailable("marching_cubes_fit"))
    }
}

/// One region of a label volume, isolated at the sample (§6.3's `marching_cubes_label`).
pub fn marching_cubes_label(
    vol: &Volume,
    vol_index: usize,
    label: f32,
    smooth: bool,
    p: &mut dyn ProgressSink,
) -> Result<SurfaceBuffers> {
    #[cfg(feature = "geom")]
    {
        tvx_geom::marching_cubes_label(vol, vol_index, label, smooth, p)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (vol, vol_index, label, smooth, p);
        Err(unavailable("marching_cubes_label"))
    }
}

pub fn marching_tets(
    mesh: &Mesh,
    node_field: &[f32],
    iso: f32,
    mask: Option<&BitMask>,
    p: &mut dyn ProgressSink,
) -> Result<SurfaceBuffers> {
    #[cfg(feature = "geom")]
    {
        tvx_geom::marching_tets(mesh, node_field, iso, mask, p)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (mesh, node_field, iso, mask, p);
        Err(unavailable("marching_tets"))
    }
}

pub fn surface_contours(mesh: &Mesh, plane: &Plane, mask: Option<&BitMask>) -> Result<Vec<f32>> {
    #[cfg(feature = "geom")]
    {
        tvx_geom::surface_contours(mesh, plane, mask)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (mesh, plane, mask);
        Err(unavailable("surface_contours"))
    }
}

pub fn tet_centroids(
    mesh: &Mesh,
    mask: Option<&BitMask>,
    stride: usize,
    tags: Option<&[i32]>,
) -> Result<Centroids> {
    #[cfg(feature = "geom")]
    {
        tvx_geom::tet_centroids(mesh, mask, stride, tags)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (mesh, mask, stride, tags);
        Err(unavailable("tet_centroids"))
    }
}

/// Builds the handle's `PointLocator` on the first call and reuses it after: the mesh it indexes
/// is the Morton-ordered one `load_time` left, and no later op moves a node or a tet.
pub fn locate_point(
    mesh: &Mesh,
    grid: &mut Option<PointLocator>,
    p: [f32; 3],
) -> Result<Option<ProbeHit>> {
    #[cfg(feature = "geom")]
    {
        if mesh.tets.is_empty() {
            return Err(Error::Parse(
                "this mesh has no point locator (no tets)".into(),
            ));
        }
        let grid = grid.get_or_insert_with(|| tvx_geom::build_point_locator(mesh));
        Ok(tvx_geom::locate_point(mesh, grid, p))
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (mesh, grid, p);
        Err(unavailable("locate_point"))
    }
}

pub fn label_centroids(vol: &Volume, vol_index: usize) -> Result<Vec<LabelCentroid>> {
    #[cfg(feature = "geom")]
    {
        tvx_geom::label_centroids(vol, vol_index)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (vol, vol_index);
        Err(unavailable("label_centroids"))
    }
}

/// §6.3's [`tvx_geom::nearest_vertex`] — the picked vertex, for the surface coordinate spaces.
pub fn nearest_vertex(nodes: &[[f32; 3]], p: [f32; 3]) -> Result<Option<(u32, [f32; 3])>> {
    #[cfg(feature = "geom")]
    {
        Ok(tvx_geom::nearest_vertex(nodes, p))
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (nodes, p);
        Err(unavailable("nearest_vertex"))
    }
}

/// §6.3's [`tvx_geom::seat_points`] — where a standing solid stands.
pub fn seat_points(
    mesh: &Mesh,
    points: &[f32],
    patch: &[f32],
    centre: [f32; 3],
    reach: f32,
    outermost: bool,
) -> Result<(Vec<f32>, Vec<f32>, Vec<f32>)> {
    #[cfg(feature = "geom")]
    {
        let s = tvx_geom::seat_points(
            &mesh.nodes,
            &mesh.tris,
            &mesh.tri_tags,
            points,
            patch,
            centre,
            reach,
            outermost,
        );
        Ok((s.foot, s.normal, s.distance))
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (mesh, points, patch, centre, reach, outermost);
        Err(unavailable("seat_points"))
    }
}

/// §6.3's [`tvx_geom::sphere_map`] — subject `sphere.reg` vertex → fsaverage `sphere` vertex.
pub fn sphere_map(source: &[[f32; 3]], target: &[[f32; 3]]) -> Result<Vec<u32>> {
    #[cfg(feature = "geom")]
    {
        Ok(tvx_geom::sphere_map(source, target))
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (source, target);
        Err(unavailable("sphere_map"))
    }
}

pub fn valued_surface_contours(
    mesh: &Mesh,
    plane: &Plane,
    mask: Option<&BitMask>,
    values: &[f32],
) -> Result<(Vec<f32>, Vec<f32>)> {
    #[cfg(feature = "geom")]
    {
        tvx_geom::valued_surface_contours(mesh, plane, mask, values)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (mesh, plane, mask, values);
        Err(unavailable("valued_surface_contours"))
    }
}

pub fn labeled_surface_contours(
    mesh: &Mesh,
    plane: &Plane,
    mask: Option<&BitMask>,
    labels: &[f32],
) -> Result<(Vec<f32>, Vec<u32>)> {
    #[cfg(feature = "geom")]
    {
        tvx_geom::labeled_surface_contours(mesh, plane, mask, labels)
    }
    #[cfg(not(feature = "geom"))]
    {
        let _ = (mesh, plane, mask, labels);
        Err(unavailable("labeled_surface_contours"))
    }
}

/// The lazy `PointLocator` (§6.4) answers exactly what the eagerly built one did, on the
/// Morton-ordered mesh `load_time` leaves, and is built once. Native: `mesh::load` returns a
/// `JsValue`, so this drives its two steps (`load_time`, `MeshState::new`) directly.
#[cfg(all(test, feature = "geom"))]
mod tests {
    use super::*;
    use crate::handles::MeshState;
    use tvx_core::NoProgress;

    #[test]
    fn locator_is_built_on_first_locate_and_matches_the_eager_one() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../testdata/mesh_multifield.msh"
        );
        let mut mesh =
            tvx_mesh_io::read_msh(std::fs::read(path).unwrap(), &mut NoProgress).unwrap();
        let (blocks, _) = load_time(&mut mesh);
        let eager = tvx_geom::build_point_locator(&mesh);
        let mut st = MeshState::new(mesh);
        st.blocks = blocks;
        assert!(st.locator.is_none(), "load must not build the locator");

        // Every tet's centroid, plus a point outside the ±10 mm box (manifest bbox).
        let mut probes: Vec<[f32; 3]> = st
            .mesh
            .tets
            .iter()
            .map(|t| {
                std::array::from_fn(|k| {
                    t.iter().map(|&n| st.mesh.nodes[n as usize][k]).sum::<f32>() / 4.0
                })
            })
            .collect();
        assert!(!probes.is_empty(), "fixture has tets to probe");
        probes.push([50.0, 50.0, 50.0]);

        let tets = st.mesh.tets.len();
        let (mut hits, mut built_at) = (0, None);
        for p in probes {
            let lazy = locate_point(&st.mesh, &mut st.locator, p).unwrap();
            let want = tvx_geom::locate_point(&st.mesh, &eager, p);
            let addr = st.locator.as_ref().map(|l| l as *const _);
            assert_eq!(*built_at.get_or_insert(addr), addr, "locator rebuilt");
            match (lazy, want) {
                (None, None) => {}
                (Some(a), Some(b)) => {
                    hits += 1;
                    assert_eq!(
                        (a.gmsh_elm, a.tet_index, a.tag),
                        (b.gmsh_elm, b.tet_index, b.tag)
                    );
                    assert_eq!(a.node_values, b.node_values);
                    assert_eq!(a.elm_values, b.elm_values);
                }
                (a, b) => panic!("lazy {a:?} vs eager {b:?} at {p:?}"),
            }
        }
        assert_eq!(hits, tets, "a tet's centroid lies inside it");
        assert!(st.locator.is_some());
    }
}
