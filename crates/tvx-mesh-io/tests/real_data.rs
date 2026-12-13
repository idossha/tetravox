//! `tvx-mesh-io` against the real SimNIBS dataset (AGENTS.md's reference tables, ARCHITECTURE.md
//! §6.2, §11 rule 2).
//!
//! Every test **skips, never fails**, when `TETRAVOX_TESTDATA` is unset:
//!
//! ```sh
//! export TETRAVOX_TESTDATA=/Users/idohaber/datasets/000/derivatives/SimNIBS/sub-ernie
//! ```
//!
//! The numbers are AGENTS.md's, which came from
//! `simnibs_python scripts/refvalues/mesh_refvalues.py` — never from this reader. Where AGENTS.md
//! is silent (the fsaverage surface, the DK40 annotation's dense census) the value was measured
//! with nibabel and the command that produced it is named in the comment.

use std::path::{Path, PathBuf};

use tvx_core::{NoProgress, Phase, ProgressSink};
use tvx_mesh_io::{
    read_fs_annot, read_fs_surface, read_geo_view, read_gifti, read_medit, read_msh, read_msh_opt,
    read_node_data, read_vtk, read_vtk_xml, Mesh,
};

/// `None` ⇒ the whole test skips (§11 rule 2 / TESTING.md).
fn root() -> Option<PathBuf> {
    let v = std::env::var("TETRAVOX_TESTDATA").ok()?;
    let p = PathBuf::from(v);
    p.is_dir().then_some(p)
}

/// The root, after checking every named file is in it: a partial copy (`data/ernie/`, a dataset that
/// moved on) skips the tests whose files it lacks rather than failing them, as `tvx-nifti`'s do.
macro_rules! testdata {
    ($($rel:expr),*) => {
        match root() {
            Some(r) => {
                $(if !r.join($rel).is_file() {
                    eprintln!("skipped: {} is not present", r.join($rel).display());
                    return;
                })*
                r
            }
            None => {
                eprintln!("skipped: TETRAVOX_TESTDATA is unset");
                return;
            }
        }
    };
}

fn bytes(p: &Path) -> Vec<u8> {
    std::fs::read(p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

fn mesh(p: &Path) -> Mesh {
    read_msh(bytes(p), &mut NoProgress).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

fn count_tag(tags: &[i32], tag: i32) -> u64 {
    tags.iter().filter(|t| **t == tag).count() as u64
}

#[track_caller]
fn close(what: &str, got: f64, want: f64, tol: f64) {
    assert!(
        (got - want).abs() <= tol,
        "{what}: got {got}, want {want} (tol {tol})"
    );
}

#[track_caller]
fn close_rel(what: &str, got: f64, want: f64, rel: f64) {
    let tol = want.abs() * rel;
    assert!(
        (got - want).abs() <= tol,
        "{what}: got {got}, want {want} (rel {rel})"
    );
}

#[track_caller]
fn bbox(m: &Mesh, min: [f64; 3], max: [f64; 3]) {
    for k in 0..3 {
        // Node coordinates are f64 on disk and f32 in `Mesh` (§6.2); 1e-4 mm is far inside f32's
        // resolution at head scale and far outside any parsing slip.
        close(
            &format!("bounds.min[{k}]"),
            m.bounds.min[k] as f64,
            min[k],
            1e-4,
        );
        close(
            &format!("bounds.max[{k}]"),
            m.bounds.max[k] as f64,
            max[k],
            1e-4,
        );
    }
}

// mesh_refvalues.json, regenerated 2026-12-12 against the dataset's current ernie (DECISIONS).
const ERNIE_MIN: [f64; 3] = [-83.857579, -92.1846, -138.042201];
const ERNIE_MAX: [f64; 3] = [84.93997, 133.674203, 99.929783];

/// AGENTS.md's `ernie.msh` per-tag census. Tag 4 is **absent** — tags are not contiguous.
const ERNIE_TRI_TAGS: [(i32, u64); 9] = [
    (1001, 249_041),
    (1002, 319_021),
    (1003, 121_846),
    (1005, 112_064),
    (1006, 2_524),
    (1007, 139_245),
    (1008, 138_429),
    (1009, 29_437),
    (1010, 2_280),
];
const ERNIE_TET_TAGS: [(i32, u64); 9] = [
    (1, 505_949),
    (2, 1_337_567),
    (3, 823_288),
    (5, 565_436),
    (6, 5_145),
    (7, 917_518),
    (8, 246_015),
    (9, 57_523),
    (10, 4_566),
];

// -------------------------------------------------------------------------------------------
// m2m_ernie/ernie.msh — the flagship file
// -------------------------------------------------------------------------------------------

#[test]
fn ernie_msh_counts_tags_bounds_and_the_identity_numbering() {
    let root = testdata!("m2m_ernie/ernie.msh");
    let p = root.join("m2m_ernie/ernie.msh");
    assert_eq!(
        std::fs::metadata(&p).unwrap().len(),
        174_021_639,
        "AGENTS.md pins the byte count"
    );
    let m = mesh(&p);
    assert_eq!(m.nodes.len(), 797_287);
    assert_eq!(m.tris.len(), 1_113_887);
    assert_eq!(m.tets.len(), 4_463_007);

    for (tag, want) in ERNIE_TRI_TAGS {
        assert_eq!(count_tag(&m.tri_tags, tag), want, "tri tag {tag}");
    }
    for (tag, want) in ERNIE_TET_TAGS {
        assert_eq!(count_tag(&m.tet_tags, tag), want, "tet tag {tag}");
    }
    // "Tag 4 does not exist in either census — code that assumes 1..10 is wrong."
    assert_eq!(count_tag(&m.tet_tags, 4), 0);
    assert_eq!(count_tag(&m.tri_tags, 1004), 0);
    let tri_total: u64 = ERNIE_TRI_TAGS.iter().map(|(_, c)| c).sum();
    let tet_total: u64 = ERNIE_TET_TAGS.iter().map(|(_, c)| c).sum();
    assert_eq!(tri_total, m.tris.len() as u64, "the tri census is complete");
    assert_eq!(tet_total, m.tets.len() as u64, "the tet census is complete");

    bbox(&m, ERNIE_MIN, ERNIE_MAX);

    // §6.2's fast path: `[tri3 ×1,113,887 ids 1…][tet4 ×4,463,007 ids 1,113,888…]`.
    assert!(m.gmsh_elm_numbers.is_none(), "identity element numbering");
    assert!(m.gmsh_node_numbers.is_none(), "identity node numbering");
    assert_eq!(m.tet_perm.len(), m.tets.len());
    assert!(m.skipped.is_empty(), "ernie.msh holds only tri3 and tet4");
    // "`ernie.msh` carries no fields."
    assert!(m.node_fields.is_empty() && m.elm_fields.is_empty());
    assert!(m.tri_edge_mask.is_none(), "§6.2: read_msh emits None");
}

#[test]
fn ernie_msh_reports_progress_and_honours_an_abort() {
    let root = testdata!("m2m_ernie/ernie.msh");
    let p = root.join("m2m_ernie/ernie.msh");

    #[derive(Default)]
    struct Counting {
        reports: usize,
        last: u64,
    }
    impl ProgressSink for Counting {
        fn report(&mut self, _phase: Phase, done: u64, total: u64) {
            self.reports += 1;
            self.last = done;
            assert!(done <= total, "progress must not overshoot");
        }
        fn aborted(&self) -> bool {
            false
        }
    }
    let mut c = Counting::default();
    let m = read_msh(bytes(&p), &mut c).unwrap();
    assert_eq!(m.nodes.len(), 797_287);
    assert!(
        c.reports > 4,
        "ROADMAP Phase-1 gate 1 wants a moving bar, got {} reports",
        c.reports
    );
    assert_eq!(c.last, 174_021_639, "the last report is 100 %");

    // The native build can poll a real abort flag (§6.0); wasm cancels by `worker.terminate()`.
    struct Aborting;
    impl ProgressSink for Aborting {
        fn report(&mut self, _p: Phase, _d: u64, _t: u64) {}
        fn aborted(&self) -> bool {
            true
        }
    }
    match read_msh(bytes(&p), &mut Aborting) {
        Err(tvx_core::Error::Cancelled) => {}
        other => panic!("expected Cancelled, got {other:?}"),
    }
}

// -------------------------------------------------------------------------------------------
// The simulation meshes
// -------------------------------------------------------------------------------------------

#[test]
fn l_insula_ti_carries_exactly_one_scalar_field() {
    let root = testdata!("Simulations/L_Insula/TI/mesh/L_Insula_TI.msh");
    let m = mesh(&root.join("Simulations/L_Insula/TI/mesh/L_Insula_TI.msh"));
    // "the same mesh plus a field"
    assert_eq!(m.nodes.len(), 797_287);
    assert_eq!(m.tris.len(), 1_113_887);
    assert_eq!(m.tets.len(), 4_463_007);
    bbox(&m, ERNIE_MIN, ERNIE_MAX);

    assert!(m.node_fields.is_empty(), "there is no vector E field in it");
    assert_eq!(m.elm_fields.len(), 1, "exactly one $ElementData field");
    let f = &m.elm_fields[0];
    assert_eq!(f.name, "TI_max");
    assert_eq!(f.ncomp, 1);
    assert_eq!(f.tri.len() + f.tet.len(), 5_576_894);
    assert_eq!(f.tri.len(), m.tris.len());
    assert_eq!(f.tet.len(), m.tets.len());
    assert!(!f.partial, "every element carries a value");
    close_rel(
        "TI_max min",
        f.stats.min as f64,
        7.266252549257276e-08,
        1e-6,
    );
    close_rel("TI_max max", f.stats.max as f64, 9.680271185177718, 1e-6);
}

#[test]
fn ernie_roi_has_no_triangles_at_all() {
    let root = testdata!("leadfields/ernie_ROI.msh");
    let m = mesh(&root.join("leadfields/ernie_ROI.msh"));
    // §6.3's canonical boundary-extraction case: a mesh that ships no surface of its own (the
    // leadfield ROI, WM + GM tets; it replaced grey_Thalamus_TI.msh on 2026-12-12).
    assert_eq!(m.tris.len(), 0);
    assert!(m.tri_tags.is_empty());
    assert_eq!(m.nodes.len(), 400_148);
    assert_eq!(m.tets.len(), 1_843_516);
    assert_eq!(count_tag(&m.tet_tags, 1), 505_949, "WM");
    assert_eq!(count_tag(&m.tet_tags, 2), 1_337_567, "GM");
    bbox(
        &m,
        [-65.772135, -80.361179, -132.051587],
        [69.294846, 102.781648, 82.347376],
    );
    assert!(m.elm_fields.is_empty() && m.node_fields.is_empty());
}

#[test]
fn ernie_tdcs_1_scalar_carries_the_vector_field_and_the_electrode_tags() {
    let root = testdata!("Simulations/L_Insula/high_Frequency/mesh/ernie_TDCS_1_scalar.msh");
    let p = root.join("Simulations/L_Insula/high_Frequency/mesh/ernie_TDCS_1_scalar.msh");
    assert_eq!(std::fs::metadata(&p).unwrap().len(), 397_138_713);
    let m = mesh(&p);
    assert_eq!(m.nodes.len(), 797_387);
    assert_eq!(m.tris.len(), 1_114_079);
    assert_eq!(m.tets.len(), 4_463_391);
    // "Node bbox is identical to ernie.msh's."
    bbox(&m, ERNIE_MIN, ERNIE_MAX);

    // "Its tri tags 1001–1010 and tet tags 1–10 are identical counts to ernie.msh's."
    for (tag, want) in ERNIE_TRI_TAGS {
        assert_eq!(count_tag(&m.tri_tags, tag), want, "tri tag {tag}");
    }
    for (tag, want) in ERNIE_TET_TAGS {
        assert_eq!(count_tag(&m.tet_tags, tag), want, "tet tag {tag}");
    }
    // §7.6: "a viewer colouring only 1–10 / 1001–1010 renders every electrode and gel layer as
    // untagged grey" — these are the tags that prove the palette has to reach further.
    for (tag, want) in [
        (1101, 32u64),
        (1102, 32),
        (1501, 32),
        (1502, 32),
        (2101, 32),
        (2102, 32),
    ] {
        assert_eq!(count_tag(&m.tri_tags, tag), want, "electrode tri tag {tag}");
    }
    for (tag, want) in [(101, 96u64), (102, 96), (501, 96), (502, 96)] {
        assert_eq!(count_tag(&m.tet_tags, tag), want, "electrode tet tag {tag}");
    }

    assert_eq!(m.elm_fields.len(), 2, "E and magnE");
    let e = m.elm_fields.iter().find(|f| f.name == "E").expect("E");
    let mag = m
        .elm_fields
        .iter()
        .find(|f| f.name == "magnE")
        .expect("magnE");
    assert_eq!(e.ncomp, 3, "the only reference file with a vector field");
    assert_eq!(mag.ncomp, 1);
    for f in [e, mag] {
        assert_eq!(
            (f.tri.len() + f.tet.len()) / f.ncomp,
            5_577_470,
            "{}: one record per element",
            f.name
        );
        assert!(!f.partial, "{}", f.name);
    }

    // `FieldStats` is of the **magnitude** when ncomp > 1 (§6.0), so E's stats equal magnE's.
    close_rel("E |min|", e.stats.min as f64, 3.655115492664789e-08, 1e-5);
    close_rel("E |max|", e.stats.max as f64, 51.79768823278828, 1e-6);
    close_rel(
        "magnE min",
        mag.stats.min as f64,
        3.655115492664789e-08,
        1e-5,
    );
    close_rel("magnE max", mag.stats.max as f64, 51.79768823278828, 1e-6);

    // The component-wise extremes are AGENTS.md's for `E` itself, not for its magnitude.
    let (mut lo, mut hi) = (f32::INFINITY, f32::NEG_INFINITY);
    for v in e.tri.iter().chain(e.tet.iter()) {
        lo = lo.min(*v);
        hi = hi.max(*v);
    }
    close_rel("E component min", lo as f64, -40.64374752831884, 1e-6);
    close_rel("E component max", hi as f64, 44.599506367657405, 1e-6);
}

#[test]
fn ernie_seeg_exceeds_the_twenty_one_bit_face_key() {
    let root = testdata!("m2m_ernie/ernie_seeg.msh");
    let p = root.join("m2m_ernie/ernie_seeg.msh");
    assert_eq!(std::fs::metadata(&p).unwrap().len(), 492_090_201);
    let m = mesh(&p);
    assert_eq!(m.nodes.len(), 2_301_899);
    assert_eq!(m.tris.len(), 2_612_423);
    assert_eq!(m.tets.len(), 13_033_527);
    // "Both exceed 2²¹ nodes (22 bits), so both break a 3×21-bit packed face key."
    assert!(m.nodes.len() > 1 << 21);
    bbox(
        &m,
        [-84.393866, -92.294742, -128.728416],
        [83.377527, 136.488600, 99.839603],
    );
    for (tag, want) in [(1013, 68_178u64), (1014, 91_918), (1015, 117_131)] {
        assert_eq!(count_tag(&m.tri_tags, tag), want, "seeg tri tag {tag}");
    }
    for (tag, want) in [(13, 206_930u64), (14, 373_004), (15, 573_265)] {
        assert_eq!(count_tag(&m.tet_tags, tag), want, "seeg tet tag {tag}");
    }
    // The largest element number in the dataset still fits u32 (§6.2's guard is not tripped).
    assert!(m.gmsh_elm_numbers.is_none());
    assert!((m.tris.len() + m.tets.len()) as u64 <= u32::MAX as u64);
}

// -------------------------------------------------------------------------------------------
// The `.msh.opt` sidecar
// -------------------------------------------------------------------------------------------

#[test]
fn ernie_msh_opt_names_and_colours_every_tissue_tag() {
    let root = testdata!("m2m_ernie/ernie.msh.opt", "m2m_ernie/ernie.msh");
    let raw = bytes(&root.join("m2m_ernie/ernie.msh.opt"));
    let opt = read_msh_opt(&raw).unwrap();
    let color = |t: i32| opt.tag_color.iter().find(|(k, _)| *k == t).map(|(_, c)| *c);

    // SimNIBS's carousel defaults, straight out of the file: tag N takes `Mesh.Color.<Nth>`.
    assert_eq!(color(1), Some([230, 230, 230, 255]), "WM");
    assert_eq!(color(2), Some([129, 129, 129, 255]), "GM");
    assert_eq!(color(3), Some([104, 163, 255, 255]), "CSF");
    assert_eq!(color(5), Some([255, 166, 133, 255]), "Scalp");
    assert_eq!(color(10), Some([0, 118, 14, 255]), "Muscle");
    // §6.2's inheritance rule: `1xxx` takes volume tag `1xxx − 1000`'s colour.
    assert_eq!(color(1001), color(1), "surface WM inherits volume WM");
    assert_eq!(color(1002), color(2));
    assert_eq!(color(1010), color(10));
    // The current ernie has no 1099 (internal air) surface; a tag with no colour has none.
    assert_eq!(color(1099), None);
    // The file carries no Hide/Show, so nothing is pinned visible or hidden.
    assert!(opt.tag_visible.is_empty());
    assert!(opt.views.is_empty(), "ernie.msh.opt declares no View[n]");

    // `ernie.msh` has no `$PhysicalNames`, so this sidecar is the only source of tissue names.
    assert!(mesh(&root.join("m2m_ernie/ernie.msh"))
        .physical_names
        .is_empty());
    // §6.2's `MshOptions.tag_name` (Phase 1 read these through an additive `read_msh_opt_names`).
    let names = &opt.tag_name;
    assert_eq!(names.len(), 18, "9 volumes + 9 surfaces");
    let name = |t: i32| {
        names
            .iter()
            .find(|(k, _)| *k == t)
            .map(|(_, n)| n.trim().to_string())
    };
    // Verbatim, leading space and all — the display layer trims (`tvx-wasm::resolve_tags`).
    assert_eq!(
        names.iter().find(|(k, _)| *k == 5).map(|(_, n)| n.as_str()),
        Some(" Scalp")
    );
    assert_eq!(name(1).as_deref(), Some("WM"));
    assert_eq!(name(2).as_deref(), Some("GM"));
    assert_eq!(name(1010).as_deref(), Some("Muscle"));
    assert_eq!(name(1099), None, "no internal-air surface in this ernie");
    assert_eq!(name(4), None, "tag 4 is absent here too");
}

// -------------------------------------------------------------------------------------------
// Surfaces and annotations
// -------------------------------------------------------------------------------------------

#[test]
fn the_gifti_surfaces_load_with_their_transforms_baked_in() {
    let root = testdata!("m2m_ernie/surfaces/lh.central.gii");
    // mesh_refvalues.json. The current ernie has no lh.pial.gii; its row stays for a dataset that does.
    for (rel, bytes_len, counts, min, max) in [
        (
            "m2m_ernie/surfaces/lh.central.gii",
            5_286_736u64,
            (154_919, 309_834),
            [-64.346054, -80.142746, -27.689833],
            [3.799337, 99.534637, 80.605522],
        ),
        (
            "m2m_ernie/surfaces/lh.pial.gii",
            7_997_897,
            (245_762, 491_520),
            [-65.527679, -80.793640, -30.076311],
            [3.624710, 101.465622, 82.150192],
        ),
    ] {
        if !root.join(rel).is_file() {
            eprintln!("skipped: {} is not present", root.join(rel).display());
            continue;
        }
        let p = root.join(rel);
        assert_eq!(std::fs::metadata(&p).unwrap().len(), bytes_len, "{rel}");
        // Both are `GZipBase64Binary` — a **zlib** stream. A `GzDecoder` fails on byte 0.
        let m = read_gifti(bytes(&p), &mut NoProgress).unwrap_or_else(|e| panic!("{rel}: {e}"));
        assert_eq!(m.nodes.len(), counts.0, "{rel}: nodes");
        assert_eq!(m.tris.len(), counts.1, "{rel}: tris");
        assert!(m.tets.is_empty() && m.node_fields.is_empty(), "{rel}");
        assert!(m.tri_edge_mask.is_none(), "{rel}: GIfTI ships triangles");
        for k in 0..3 {
            close(
                &format!("{rel} min[{k}]"),
                m.bounds.min[k] as f64,
                min[k],
                1e-4,
            );
            close(
                &format!("{rel} max[{k}]"),
                m.bounds.max[k] as f64,
                max[k],
                1e-4,
            );
        }
        let maxv = m.tris.iter().flatten().copied().max().unwrap();
        assert_eq!(maxv as usize, m.nodes.len() - 1, "{rel}: indices are dense");
    }
}

/// The route the app takes for `segmentation/lh.ernie_DK40.annot` onto `surfaces/lh.pial.gii`:
/// one field per file, named after it, with the same dense indices `read_fs_annot` produces and
/// the vertex count of the hemisphere it belongs to.
#[test]
fn lh_ernie_dk40_annot_reads_as_node_data_for_the_left_hemisphere() {
    let root = testdata!(
        "m2m_ernie/segmentation/lh.ernie_DK40.annot",
        "m2m_ernie/surfaces/lh.pial.gii"
    );
    let raw = bytes(&root.join("m2m_ernie/segmentation/lh.ernie_DK40.annot"));
    let data = read_node_data(&raw, "lh.ernie_DK40.annot").unwrap();
    let (direct, direct_table) = read_fs_annot(&raw).unwrap();
    assert_eq!(data.fields.len(), 1);
    assert_eq!(data.fields[0].name, "lh.ernie_DK40.annot");
    assert_eq!(data.fields[0].data, direct.data);
    let (key, table) = data.label_table.as_ref().unwrap();
    assert_eq!(key, "lh.ernie_DK40.annot");
    assert_eq!(table.entries.len(), direct_table.entries.len());
    // The count it must match: every left-hemisphere surface SimNIBS writes for ernie.
    let pial = read_gifti(
        bytes(&root.join("m2m_ernie/surfaces/lh.pial.gii")),
        &mut NoProgress,
    )
    .unwrap();
    assert_eq!(data.fields[0].data.len(), pial.nodes.len());
}

#[test]
fn lh_ernie_dk40_annot_is_remapped_to_dense_indices() {
    let root = testdata!("m2m_ernie/segmentation/lh.ernie_DK40.annot");
    let raw = bytes(&root.join("m2m_ernie/segmentation/lh.ernie_DK40.annot"));
    let (field, table) = read_fs_annot(&raw).unwrap();
    assert_eq!(field.data.len(), 245_762);
    assert_eq!(table.entries.len(), 36);
    assert_eq!(field.ncomp, 1);

    // §6.2: `LabelEntry::id` keeps the original packed-RGB value, which a 256×1 LUT could not
    // address. `nib.freesurfer.read_annot` reports the same ids in the same order.
    assert_eq!(table.entries[0].id, 1_639_705);
    assert_eq!(table.entries[0].name, "unknown");
    assert_eq!(table.entries[0].color[..3], [25, 5, 25]);
    assert_eq!(table.entries[1].id, 2_647_065);
    assert_eq!(table.entries[1].name, "bankssts");
    assert_eq!(table.entries[35].id, 2_146_559);
    assert_eq!(table.entries[35].name, "insula");

    // Dense 0..35 — never the raw packed values, whose range reaches 10,511,485.
    let (lo, hi) = field
        .data
        .iter()
        .fold((f32::INFINITY, f32::NEG_INFINITY), |(a, b), v| {
            (a.min(*v), b.max(*v))
        });
    assert_eq!((lo, hi), (0.0, 35.0));

    // Measured with `nib.freesurfer.read_annot`: 11,721 vertices carry raw 0 (nibabel reports
    // −1) and 2 carry the packed id of `unknown`. §6.2 sends both to dense index 0.
    let dense0 = field.data.iter().filter(|v| **v == 0.0).count();
    assert_eq!(dense0, 11_723);
    let dense35 = field.data.iter().filter(|v| **v == 35.0).count();
    assert_eq!(dense35, 5_224);
}

#[test]
fn a_freesurfer_binary_surface_loads_big_endian() {
    // Not part of the SimNIBS tree; AGENTS.md lists it under "other data on this machine".
    let p = std::env::var("TETRAVOX_FSAVERAGE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            PathBuf::from("/Users/idohaber/mne_data/MNE-fsaverage-data/fsaverage/surf/lh.pial")
        });
    if !p.is_file() {
        eprintln!("skipped: {} is not present", p.display());
        return;
    }
    let raw = bytes(&p);
    assert_eq!(&raw[..3], &[0xFF, 0xFF, 0xFE], "triangle-file magic");
    let m = read_fs_surface(raw).unwrap();
    // Measured with `nib.freesurfer.read_geometry`.
    assert_eq!(m.nodes.len(), 163_842);
    assert_eq!(m.tris.len(), 327_680);
    assert_eq!(m.tris[0], [0, 40_964, 40_962]);
    for (k, want) in [-38.83454895f64, -19.01935577, 66.90840912]
        .iter()
        .enumerate()
    {
        close(&format!("node0[{k}]"), m.nodes[0][k] as f64, *want, 1e-4);
    }
    for (k, (lo, hi)) in [
        (-68.79433441f64, 1.78275895f64),
        (-104.82635498, 68.96263123),
        (-47.05241394, 78.02754974),
    ]
    .iter()
    .enumerate()
    {
        close(&format!("min[{k}]"), m.bounds.min[k] as f64, *lo, 1e-4);
        close(&format!("max[{k}]"), m.bounds.max[k] as f64, *hi, 1e-4);
    }
    assert!(
        m.tri_edge_mask.is_none(),
        "a triangle file, not a quad file"
    );
}

// -------------------------------------------------------------------------------------------
// Parsed post-processing views — `m2m_ernie/eeg_positions/*.geo` (§6.2, directed task 6)
// -------------------------------------------------------------------------------------------

/// `GSN-HydroCel-185.geo` — SimNIBS's EEG net as a parsed view: 187 `SP` + 187 `T3`.
///
/// The counts and the first/last coordinates were read out of the file with
/// `grep -c 'SP(' … ` and a five-line Python regex, never from this reader. The bounding box was
/// measured with numpy over the same regex's captures.
#[test]
fn gsn_hydrocel_185_is_187_points_and_187_labels() {
    let root = testdata!(
        "m2m_ernie/eeg_positions/GSN-HydroCel-185.geo",
        "m2m_ernie/eeg_positions/GSN-HydroCel-256.geo",
        "m2m_ernie/eeg_positions/EEG10-10_UI_Jurak_2007.geo",
        "m2m_ernie/eeg_positions/easycap_BC_TMS64_X21.geo",
        "m2m_ernie/eeg_positions/Fiducials.geo"
    );
    let p = root.join("m2m_ernie/eeg_positions/GSN-HydroCel-185.geo");
    let views = read_geo_view(bytes(&p)).unwrap();

    assert_eq!(views.len(), 1, "SimNIBS writes one view per net");
    let v = &views[0];
    assert_eq!(v.name, "", "`View\"\"` — empty and unspaced");
    assert_eq!(v.points.len(), 187);
    assert_eq!(v.labels.len(), 187);
    assert!(v.lines.is_empty(), "an electrode net has no SL");
    assert!(v.tris.is_empty(), "and no ST");
    assert!(v.skipped.is_empty(), "every primitive in it is supported");

    // First and last records, exact: the f32 narrowing of the f64 the file spells out.
    assert_eq!(
        v.points[0],
        [
            72.315_136_240_761_5_f64 as f32,
            72.864_057_643_375_69_f64 as f32,
            1.829_653_360_113_225_7_f64 as f32,
        ]
    );
    assert_eq!(
        v.point_values[0], 0.0,
        "SimNIBS writes a zero value per electrode"
    );
    assert_eq!(v.labels[0].1, "E001");
    assert_eq!(
        v.labels[0].0,
        [
            72.315_136_240_761_5_f64 as f32,
            72.864_057_643_375_69_f64 as f32,
            // The label anchor sits 5 mm above its electrode — the offset SimNIBS bakes in.
            6.829_653_360_113_226_f64 as f32,
        ]
    );

    assert_eq!(
        v.points[186],
        [
            -76.950_841_602_929_07_f64 as f32,
            7.416_743_370_450_705_f64 as f32,
            -29.128_074_304_985_27_f64 as f32,
        ]
    );
    assert_eq!(
        v.labels[186].1, "RPA",
        "the net ends with the three fiducials"
    );
    assert!(
        v.point_values.iter().all(|x| *x == 0.0),
        "every SP value in the net is 0"
    );

    // Bounding box, measured with numpy over the same file's SP coordinates in float32 — with
    // `z_max` 5 mm higher, because the box covers the `T3` label anchors too and SimNIBS puts
    // each of them 5 mm above its electrode.
    assert_eq!(v.bounds.min, [-79.234_15, -91.424_53, -31.460_562]);
    assert_eq!(v.bounds.max, [83.310_066, 118.183_22, 98.714_36 + 5.0]);

    // Every other net in the directory parses too, and each SP has exactly one T3.
    for name in [
        "GSN-HydroCel-256.geo",
        "EEG10-10_UI_Jurak_2007.geo",
        "easycap_BC_TMS64_X21.geo",
        "Fiducials.geo",
    ] {
        let vs = read_geo_view(bytes(&root.join("m2m_ernie/eeg_positions").join(name))).unwrap();
        let v = &vs[0];
        assert_eq!(v.points.len(), v.labels.len(), "{name}");
        assert!(!v.points.is_empty(), "{name}");
    }
}

// -------------------------------------------------------------------------------------
// VTK legacy / VTK XML / MEDIT (§6.2)
// -------------------------------------------------------------------------------------

/// The SimNIBS reference dataset ships no `.vtk` / `.vtu` / `.mesh`, so there is no real-data
/// leg for these readers (AGENTS.md rule 2 is honoured in spirit instead): the committed
/// `lattice_*` fixtures are the very lattice `testdata/mesh_v2_binary.msh` holds, so the
/// Gmsh reader — proven against ernie above — is the cross-check. Not gated on
/// `TETRAVOX_TESTDATA`; the fixtures are always present.
#[test]
fn the_general_format_lattices_are_the_gmsh_v2_lattice() {
    let td = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../testdata");
    let base = mesh(&td.join("mesh_v2_binary.msh"));
    for name in [
        "lattice_ascii.vtk",
        "lattice_binary.vtk",
        "lattice_ascii.vtu",
        "lattice_b64.vtu",
        "lattice_appended_zlib.vtu",
        "lattice.mesh",
    ] {
        let b = bytes(&td.join(name));
        let m = if name.ends_with(".vtk") {
            read_vtk(b, &mut NoProgress)
        } else if name.ends_with(".vtu") {
            read_vtk_xml(b, &mut NoProgress)
        } else {
            read_medit(b)
        }
        .unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(m.nodes.len(), base.nodes.len(), "{name}: nodes");
        assert_eq!(m.tris.len(), base.tris.len(), "{name}: tris");
        assert_eq!(m.tets.len(), base.tets.len(), "{name}: tets");
        for k in 0..3 {
            close(
                &format!("{name}: min[{k}]"),
                m.bounds.min[k] as f64,
                base.bounds.min[k] as f64,
                1e-4,
            );
            close(
                &format!("{name}: max[{k}]"),
                m.bounds.max[k] as f64,
                base.bounds.max[k] as f64,
                1e-4,
            );
        }
        for tag in [1, 2] {
            assert_eq!(
                count_tag(&m.tet_tags, tag),
                count_tag(&base.tet_tags, tag),
                "{name}: tet tag {tag}"
            );
        }
        for tag in [1001, 1002] {
            assert_eq!(
                count_tag(&m.tri_tags, tag),
                count_tag(&base.tri_tags, tag),
                "{name}: tri tag {tag}"
            );
        }
    }
}
