//! §6.3 geometry on the synthetic 5 M-tet head (`tvx-mesh-io/benches/synth`), in load order:
//! the steps `tvx-wasm`'s `load_mesh` runs, then the ops a user triggers. No data needed.
//!
//! §6.3's budgets are on ernie and in WASM (`morton_reorder` < 250 ms, `build_tet_blocks` < 500 ms,
//! `buildTopology` < 1.5 s, `plane_cut` held at ≥ 30 fps); these native rows are what
//! `scripts/bench.mjs` regresses, and `docs/BENCHMARKS.md` "Synthetic suite" records.
//!
//! Run with `cargo bench -p tvx-geom`.

use criterion::{criterion_group, criterion_main, BatchSize, Criterion};
use std::hint::black_box;
use tvx_core::{NoProgress, Plane};
use tvx_geom::SurfaceVariant;

#[path = "../../tvx-mesh-io/benches/synth/mod.rs"]
mod synth;

fn bench_synth(c: &mut Criterion) {
    let bytes = synth::msh22(&synth::tet_mesh(5_000_000), false);
    let parsed = tvx_mesh_io::read_msh(bytes, &mut NoProgress).unwrap();
    let mut mesh = parsed.clone();
    tvx_geom::orient_surface(&mesh.nodes, &mut mesh.tris);
    let oriented = mesh.clone();
    mesh.tet_perm = tvx_geom::morton_reorder(&mut mesh);
    let blocks = tvx_geom::build_tet_blocks(&mesh, 64);
    let degenerate = tvx_geom::build_tet_blocks(&mesh, mesh.tets.len());
    let locator = tvx_geom::build_point_locator(&mesh);

    let mut group = c.benchmark_group("synth_geom");
    group.sample_size(10);
    group.bench_function("orient_surface", |b| {
        b.iter_batched(
            || parsed.tris.clone(),
            |mut tris| black_box(tvx_geom::orient_surface(&parsed.nodes, &mut tris)),
            BatchSize::LargeInput,
        )
    });
    group.bench_function("morton_reorder", |b| {
        b.iter_batched(
            || oriented.clone(),
            |mut m| black_box(tvx_geom::morton_reorder(&mut m)),
            BatchSize::LargeInput,
        )
    });
    group.bench_function("build_tet_blocks", |b| {
        b.iter(|| black_box(tvx_geom::build_tet_blocks(&mesh, 64)))
    });
    group.bench_function("build_point_locator", |b| {
        b.iter(|| black_box(tvx_geom::build_point_locator(&mesh)))
    });
    group.bench_function("tag_surfaces", |b| {
        b.iter(|| {
            black_box(
                tvx_geom::tag_surfaces(&mesh, SurfaceVariant::Indexed, &mut NoProgress).unwrap(),
            )
        })
    });
    group.bench_function("extract_boundary", |b| {
        b.iter(|| {
            black_box(
                tvx_geom::extract_boundary(
                    &mesh,
                    None,
                    None,
                    SurfaceVariant::Indexed,
                    &mut NoProgress,
                )
                .unwrap(),
            )
        })
    });
    group.bench_function("build_topology", |b| {
        b.iter(|| black_box(tvx_geom::build_topology(&mesh, &mut NoProgress).unwrap()))
    });

    let bb = mesh.bounds;
    let mid: [f32; 3] = std::array::from_fn(|d| (bb.min[d] + bb.max[d]) * 0.5);
    let k = 1.0f32 / 3.0f32.sqrt();
    let planes = [("axial", [0.0, 0.0, 1.0]), ("oblique", [k, k, k])];
    for (name, normal) in planes {
        let plane = Plane {
            normal,
            offset: -(normal[0] * mid[0] + normal[1] * mid[1] + normal[2] * mid[2]),
        };
        group.bench_function(format!("plane_cut_{name}"), |b| {
            b.iter(|| black_box(tvx_geom::plane_cut(&mesh, &blocks, &[plane], None).unwrap()))
        });
        // The same cut with one block: what §6.3's block-AABB reject is worth.
        group.bench_function(format!("plane_cut_{name}_no_index"), |b| {
            b.iter(|| black_box(tvx_geom::plane_cut(&mesh, &degenerate, &[plane], None).unwrap()))
        });
    }
    // 1000 points on a 10³ lattice over the inner 80 % of the bbox: a hover sweep, not one lucky bucket.
    let points: Vec<[f32; 3]> = (0..1000)
        .map(|i| {
            let f = [i % 10, i / 10 % 10, i / 100].map(|x| 0.1 + 0.8 * x as f32 / 9.0);
            std::array::from_fn(|d| bb.min[d] + f[d] * (bb.max[d] - bb.min[d]))
        })
        .collect();
    group.bench_function("locate_point_x1000", |b| {
        b.iter(|| {
            points
                .iter()
                .filter(|p| tvx_geom::locate_point(&mesh, &locator, **p).is_some())
                .count()
        })
    });

    let t1 = tvx_nifti::read_nifti(synth::nifti_t1(), &mut NoProgress).unwrap();
    // Between background (≈ 5) and every tissue but bone: the scalp plus the inner shells.
    group.bench_function("marching_cubes_t1", |b| {
        b.iter(|| {
            black_box(tvx_geom::marching_cubes(&t1, 0, 300.0, false, &mut NoProgress).unwrap())
        })
    });
    group.finish();
}

criterion_group!(benches, bench_synth);
criterion_main!(benches);
