//! `tvx-wasm` — the worker-side wasm-bindgen surface.
//!
//! This crate is [`docs/ARCHITECTURE.md` §6.4](../../../docs/ARCHITECTURE.md) verbatim; every export is
//! **frozen** (§12.3) and maps one-to-one onto a §6.5.2 op. Every body below is a thin adapter: it
//! validates its string/scalar arguments, calls the crate that owns the work, and shapes the result
//! into the §6.5.1 payload. The handle table, the sidecar LUT parse and the §6.2 tag ladder are the
//! only state this crate owns — see [`handles`], [`lut`] and [`mesh`].
//!
//! **No export takes an abort argument.** Cancellation is `worker.terminate()` (§1, §5 rule 6);
//! `on_progress` is present wherever an op can exceed one frame, and the `js_sys::Function` is called at
//! section boundaries (every ~1 M records).
//!
//! **Errors.** A failure comes back as a rejected `JsValue` shaped `{ code, message }`, with `code`
//! drawn from §6.5's `ErrorCode` union ([`err`]). A Rust `panic!` is *not* one of those: it traps the
//! module, the worker sees a `WebAssembly.RuntimeError`, and the client tears the worker down and
//! marks the dataset failed (§5 rule 8).
//!
//! **`tvx-geom` is not built in by default.** Every §6.3 call site lives in [`geom`] behind the
//! `geom` cargo feature, because `tvx-geom` is still the Phase-0 `unimplemented!()` stub and calling
//! one from wasm traps the module rather than returning an error. With the feature off the geometry
//! ops answer `{ code: 'unsupported' }` and everything else — both loaders, `volumeFrame`, `field`,
//! `free`, `freeMask`, `wasm_heap_bytes` — works normally. The integrator turns it on in the commit
//! that lands a real `tvx-geom` (`docs/DECISIONS.md`).
//!
//! **Memory rules for results (never violated, §6.4):**
//!
//! > Bulk results are returned either as `Vec<T>` — wasm-bindgen already `.slice()`s into a fresh
//! > transferable ArrayBuffer, so the worker transfers `result.buffer` **as-is**, with no second copy —
//! > or, for hot-path recycled buffers, by passing `js_sys::*Array`s the worker owns and writing with
//! > `copy_from` (one memcpy, no wasm-side output allocation). **Never** hand a `js_sys::*Array::view()`
//! > onto `wasm.memory.buffer` across a call boundary: `memory.grow` detaches every outstanding view.
//! > Never use `&mut [MaybeUninit<T>]` for outputs — two copies.
//!
//! Every bulk array here crosses as `js_sys::*Array::from(&slice)`, which allocates a fresh JS typed
//! array and memcpys into it — an owned buffer, never a view.
//!
//! Op → export, exhaustive (§6.5.2):
//! `loadVolume`→[`load_volume`] · `loadMesh`→[`load_mesh`] · `volumeFrame`→[`volume_frame`] ·
//! `surface`→[`mesh_surface`] · `boundary`→[`mesh_boundary`] · `buildTopology`→[`mesh_build_topology`] ·
//! `cut`→[`mesh_cut`] · `isolate`→[`mesh_isolate`] · `field`→[`mesh_field`] ·
//! `elmToNode`→[`mesh_convert_field`] · `locate`→[`mesh_locate`] ·
//! `marchingCubes`→[`volume_marching_cubes`] · `marchingTets`→[`mesh_marching_tets`] ·
//! `contours`→[`mesh_contours`] · `labelCentroids`→[`volume_label_centroids`] ·
//! `meshCentroids`→[`mesh_centroids`] · `volumeSetValues`→[`volume_set_values`] · `free`→[`free`] · `freeMask`→[`free_mask`]. [`wasm_heap_bytes`] is read after every call and stamped onto `Res`;
//! [`tvx_version`], [`tvx_ping`] and [`tvx_ping_bytes`] are the Phase-0 liveness set. Those four are
//! the only exports without an op.

#![forbid(unsafe_code)]
// The §6.4 signatures are flattened deliberately — `GpuCaps` travels in the op args as scalars so the
// wasm-bindgen surface carries no shared type.
#![allow(clippy::too_many_arguments)]

pub mod err;
pub mod geo;
pub mod geom;
pub mod handles;
pub mod jsv;
pub mod lut;
pub mod mesh;
pub mod progress;
pub mod stats;
pub mod surface;
pub mod tract;
pub mod volume;

use progress::JsProgress;
use tvx_nifti::GpuCaps;
use wasm_bindgen::prelude::*;

fn caps_of(float_linear: bool, norm16: bool, max_3d: u32) -> GpuCaps {
    GpuCaps {
        float_linear,
        norm16,
        max_3d,
    }
}

/// `load_volume` and `volume_frame` take [`tvx_nifti::GpuCaps`] flattened into scalars rather than a
/// struct: the caps come from `probeCapabilities()` on the UI thread and travel in the op args (§6.5.2),
/// and flattening keeps the wasm-bindgen surface free of a shared type.
///
/// `load_volume` produces volume 0's payload; [`volume_frame`] produces any other index's. Both run
/// §6.1's `stats` / `label_index` / `gpu_payload` for that index.
///
/// The bytes may be NIfTI-1/2, FreeSurfer MGH/MGZ, NRRD (attached header) or MetaImage (`.mha`);
/// the format is sniffed by content (`tvx_nifti::read_volume`), never by a name the worker would
/// have to pass — the signature is frozen (§6.4).
///
/// Resolves to the `loadVolume` op result: `{ meta, data, gpuBytes, labelIds?, denseIndexOf? }` (§6.5.2).
/// `meta.name` comes back empty — the worker owns the `LoadSource` and fills it in.
#[wasm_bindgen]
pub fn load_volume(
    bytes: Vec<u8>,
    lut_bytes: Option<Vec<u8>>,
    float_linear: bool,
    norm16: bool,
    max_3d: u32,
    want_linear: bool,
    on_progress: &js_sys::Function,
) -> Result<JsValue, JsValue> {
    let mut p = JsProgress::new(on_progress);
    volume::load(
        bytes,
        lut_bytes,
        caps_of(float_linear, norm16, max_3d),
        want_linear,
        &mut p,
    )
    .map_err(err::map)
}

/// `format` is `'auto'|'msh'|'gii'|'fs'|'stl'|'ply'|'obj'|'geo'|'vtk'|'vtu'|'vtp'|'off'|'medit'`;
/// `auto` dispatches through
/// [`tvx_mesh_io::sniff`]. Morton reorder and [`tvx_geom::build_tet_blocks`] are built here; the
/// point locator is built by the first `mesh_locate`. Result is `{ meta: MeshMeta }` — no bulk arrays.
#[wasm_bindgen]
pub fn load_mesh(
    bytes: Vec<u8>,
    format: &str,
    opt_bytes: Option<Vec<u8>>,
    lut_bytes: Option<Vec<u8>>,
    on_progress: &js_sys::Function,
) -> Result<JsValue, JsValue> {
    let mut p = JsProgress::new(on_progress);
    mesh::load(bytes, format, opt_bytes, lut_bytes, &mut p).map_err(err::map)
}

/// Per-vertex data from a second file onto a loaded surface (§6.4, `attachField`): a `.annot`, a
/// FreeSurfer morph file or a data-only GIfTI. `name` is the file's base name — the extension hint
/// and the field's name. Returns `{ fields, labelTables? }`, the additions only.
#[wasm_bindgen]
pub fn mesh_attach_field(handle: u32, bytes: Vec<u8>, name: &str) -> Result<JsValue, JsValue> {
    mesh::attach_field(handle, bytes, name).map_err(err::map)
}

/// A lookup file onto a label volume already open (§6.5.2, `parseLut`). Returns `{ entries }`.
#[wasm_bindgen]
pub fn parse_lut(bytes: Vec<u8>) -> Result<JsValue, JsValue> {
    let table = lut::parse(&String::from_utf8_lossy(&bytes)).map_err(err::map)?;
    let o = jsv::obj();
    jsv::set(&o, "entries", &jsv::label_entries(&table).into());
    Ok(o.into())
}

/// Replace the resident frame of a volume the worker reads one frame at a time (§6.4, §9.2;
/// 2026-12-18): `bytes` is a one-volume file of the same shape and type. Returns `{ data }`, that
/// frame's raw samples. The worker calls it before any op that names a frame of such a volume.
#[wasm_bindgen]
pub fn volume_load_frame(handle: u32, bytes: Vec<u8>) -> Result<JsValue, JsValue> {
    volume::load_frame(handle, bytes, &mut tvx_core::NoProgress).map_err(err::map)
}

/// The **only** way to display a 4D index ≠ 0 (§6.5.2). Returns `VolumeFrameT`.
#[wasm_bindgen]
pub fn volume_frame(
    handle: u32,
    vol_index: u32,
    float_linear: bool,
    norm16: bool,
    max_3d: u32,
    want_linear: bool,
) -> Result<JsValue, JsValue> {
    volume::frame(
        handle,
        vol_index as usize,
        caps_of(float_linear, norm16, max_3d),
        want_linear,
    )
    .map_err(err::map)
}

/// New samples for a one-volume dataset, on the same grid and in the same dtype (§6.5.2, 2026-12-21).
/// `values` is their bytes, little-endian, i fastest. Returns the `VolumeFrameT` of the result; `isLabel`
/// stays what the load found. Refused values leave the volume as it was.
#[wasm_bindgen]
pub fn volume_set_values(
    handle: u32,
    values: Vec<u8>,
    float_linear: bool,
    norm16: bool,
    max_3d: u32,
    want_linear: bool,
) -> Result<JsValue, JsValue> {
    volume::set_values(
        handle,
        values,
        caps_of(float_linear, norm16, max_3d),
        want_linear,
    )
    .map_err(err::map)
}

/// [`tvx_geom::tag_surfaces`] when the mesh has tris, else [`tvx_geom::extract_boundary`].
/// `variant` is `'indexed' | 'deindexed'`.
#[wasm_bindgen]
pub fn mesh_surface(
    handle: u32,
    mask_id: Option<u32>,
    variant: &str,
    on_progress: &js_sys::Function,
) -> Result<JsValue, JsValue> {
    let mut p = JsProgress::new(on_progress);
    mesh::surface_op(handle, mask_id, variant, &mut p).map_err(err::map)
}

/// Always [`tvx_geom::extract_boundary`]; used after isolation/clip.
#[wasm_bindgen]
pub fn mesh_boundary(
    handle: u32,
    mask_id: Option<u32>,
    variant: &str,
    on_progress: &js_sys::Function,
) -> Result<JsValue, JsValue> {
    let mut p = JsProgress::new(on_progress);
    mesh::boundary_op(handle, mask_id, variant, &mut p).map_err(err::map)
}

/// Explicit, awaitable, progress-reporting. Returns `{ faces, boundaryFaces }`.
#[wasm_bindgen]
pub fn mesh_build_topology(
    handle: u32,
    on_progress: &js_sys::Function,
) -> Result<JsValue, JsValue> {
    let mut p = JsProgress::new(on_progress);
    mesh::build_topology(handle, &mut p).map_err(err::map)
}

/// `planes` is 4 f32 per plane (`normal.xyz`, `offset`), ≤ 6 planes.
///
/// Two paths, normatively (§6.4):
/// * `out: None` — **buffers path**. Returns `{ mode: 'buffers', cuts: CutPayload[] }`, one entry per
///   plane, every array a freshly allocated transferable. The correctness reference, and the only path a
///   golden test uses.
/// * `out: Some(pool)` — **recycled path**. `copy_from`s every plane's data into the caller-owned arrays
///   back to back, fills `plane_offsets`, and returns `{ mode: 'recycled', truncated: false, counts }`.
///   If any array is too small, **nothing is written** and `truncated: true` comes back with the
///   *required* capacities; the worker grows the pool (doubling) and re-calls. A partially-filled pool is
///   never returned.
#[wasm_bindgen]
pub fn mesh_cut(
    handle: u32,
    planes: &[f32],
    mask_id: Option<u32>,
    out: Option<CutOut>,
) -> Result<JsValue, JsValue> {
    mesh::cut(handle, planes, mask_id, out).map_err(err::map)
}

/// `criteria_json` is `JSON.stringify(IsolateCriteriaT)`, deserialised into
/// [`tvx_geom::IsolateCriteria`]. `label_volume` is required iff `criteria.labelVolume` is set and is
/// **cloned, not transferred** (§5 rule 2) — it is the only bulk argument any op takes.
/// Returns `{ maskId, visibleTets, generation }`.
#[wasm_bindgen]
pub fn mesh_isolate(
    handle: u32,
    criteria_json: &str,
    label_volume: Option<Vec<u8>>,
    on_progress: &js_sys::Function,
) -> Result<JsValue, JsValue> {
    let mut p = JsProgress::new(on_progress);
    mesh::isolate(handle, criteria_json, label_volume, &mut p).map_err(err::map)
}

/// `source` is `'node' | 'elm'`, `component` is `'mag' | '0' | '1' | '2'`.
/// Returns `{ values, stats, n, partial }`.
///
/// **Ordering is part of the contract** (§6.5.2). `node` values are indexed by the internal node
/// index — what `SurfacePayload.nodeIndex` and `CutPayload.interpNodes` carry. `elm` values are
/// `[tris…, tets…]` in the **file's element order**, with the tet block un-permuted out of §6.3's
/// Morton order, so row `i` is the file's `i`-th element and `MeshMeta.identityElementNumbers`
/// says whether its Gmsh number is `i + 1`.
#[wasm_bindgen]
pub fn mesh_field(
    handle: u32,
    source: &str,
    name: &str,
    component: &str,
) -> Result<JsValue, JsValue> {
    mesh::field(handle, source, name, component).map_err(err::map)
}

/// Both directions of §6.3's pair: `direction` is `'elmToNode' | 'nodeToElm'`.
#[wasm_bindgen]
pub fn mesh_convert_field(
    handle: u32,
    direction: &str,
    source_name: &str,
) -> Result<JsValue, JsValue> {
    mesh::convert_field(handle, direction, source_name).map_err(err::map)
}

/// One round trip: [`tvx_geom::locate_point`] returns the whole `ProbeHit`. `elementId` in the result is
/// always a Gmsh element number (§6.2).
#[wasm_bindgen]
pub fn mesh_locate(handle: u32, x: f32, y: f32, z: f32) -> Result<JsValue, JsValue> {
    mesh::locate(handle, x, y, z).map_err(err::map)
}

/// The mesh node nearest a world point (directed task 8e): `{ vertex, coord }`, or
/// `{ vertex: null }` for a mesh with no nodes. `vertex` is the **internal 0-based node index** —
/// the row in `Mesh::nodes`, the same numbering `SurfaceBuffers::node_index` uses and the one a
/// FreeSurfer/GIfTI surface's vertex ids are — not a Gmsh node number.
#[wasm_bindgen]
pub fn mesh_nearest_vertex(handle: u32, x: f32, y: f32, z: f32) -> Result<JsValue, JsValue> {
    mesh::nearest_vertex(handle, x, y, z).map_err(err::map)
}

/// §6.3's `seat_points` over the stored triangles (2026-12-16): `{ foot, normal, distance }`, 3, 3
/// and 1 f32 per point; `distance` is `Infinity` past `reach`. Points, patches and `centre` are in
/// the mesh's own frame. `outermost`: the outermost tag first (§6.3).
#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn mesh_seat_points(
    handle: u32,
    points: &[f32],
    patch: &[f32],
    cx: f32,
    cy: f32,
    cz: f32,
    reach: f32,
    outermost: bool,
) -> Result<JsValue, JsValue> {
    mesh::seat_points(handle, points, patch, [cx, cy, cz], reach, outermost).map_err(err::map)
}

/// Node coordinates by index: `{ positions }`, 3 f32 per requested index, world mm with the file's
/// transform already applied (§3). `indices = undefined` returns **every** node in file order.
#[wasm_bindgen]
pub fn mesh_vertices(handle: u32, indices: Option<Vec<u32>>) -> Result<JsValue, JsValue> {
    mesh::vertices(handle, indices).map_err(err::map)
}

/// Subject `sphere.reg` vertex -> nearest fsaverage `sphere` vertex, on the **unit sphere**
/// (directed task 8e). `handle` is the subject's registered sphere; `target` is the fsaverage
/// sphere's coordinates as flat xyz triples, obtained with `mesh_vertices` from the worker that
/// owns that file — §5 rule 1 gives one worker one dataset, so this cannot take two handles.
/// Returns `{ map }`, one `u32` per subject node. Both sides are normalised before the search:
/// fsaverage's sphere has a 0.0157 radius spread, which swamps the ~0.003 chord between true
/// neighbours, so the un-normalised nearest neighbour is a different vertex almost every time
/// `[DATA]`.
#[wasm_bindgen]
pub fn surface_sphere_map(handle: u32, target: &[f32]) -> Result<JsValue, JsValue> {
    mesh::sphere_map(handle, target).map_err(err::map)
}

#[wasm_bindgen]
pub fn volume_marching_cubes(
    handle: u32,
    vol_index: u32,
    iso: f32,
    smooth: bool,
    on_progress: &js_sys::Function,
    max_reduction: Option<u32>,
) -> Result<JsValue, JsValue> {
    let mut p = JsProgress::new(on_progress);
    volume::marching_cubes(
        handle,
        vol_index as usize,
        iso,
        smooth,
        max_reduction,
        &mut p,
    )
    .map_err(err::map)
}

/// One region of a label volume, isolated at the sample (§6.4, added 2026-08-28 for §4.4's `iso3d`).
#[wasm_bindgen]
pub fn volume_marching_cubes_label(
    handle: u32,
    vol_index: u32,
    label: f32,
    smooth: bool,
    on_progress: &js_sys::Function,
) -> Result<JsValue, JsValue> {
    let mut p = JsProgress::new(on_progress);
    volume::marching_cubes_label(handle, vol_index as usize, label, smooth, &mut p)
        .map_err(err::map)
}

#[wasm_bindgen]
pub fn mesh_marching_tets(
    handle: u32,
    source: &str,
    name: &str,
    component: &str,
    iso: f32,
    mask_id: Option<u32>,
    on_progress: &js_sys::Function,
) -> Result<JsValue, JsValue> {
    let mut p = JsProgress::new(on_progress);
    mesh::marching_tets(handle, source, name, component, iso, mask_id, &mut p).map_err(err::map)
}

/// Glyph origins for a **volumetric** `GlyphSpec` (§7.4): one centroid per surviving tet, in Morton
/// order, with the Gmsh element number that keys the field texture. `stride` keeps every `stride`-th
/// tet that survives `mask_id` and `tags` — filtering first, so a small tag still gets glyphs — and
/// `stride = 0` is `Error::Parse`. `tags` is `None` for "every tag". Returns
/// `{ positions, ownerTet }`; no triangles, no normals.
#[wasm_bindgen]
pub fn mesh_centroids(
    handle: u32,
    mask_id: Option<u32>,
    stride: u32,
    tags: Option<Vec<i32>>,
) -> Result<JsValue, JsValue> {
    mesh::centroids(handle, mask_id, stride, tags).map_err(err::map)
}

/// `plane` is 4 f32 (`normal.xyz`, `offset`). Returns `{ segments }`, 6 floats per segment, plus
/// `labels` with `annotation` or `values` with `field` (2026-09-18; both trailing arguments are
/// optional, so an older caller's call is unchanged).
#[wasm_bindgen]
pub fn mesh_contours(
    handle: u32,
    plane: &[f32],
    mask_id: Option<u32>,
    annotation: Option<String>,
    field: Option<String>,
    component: Option<String>,
) -> Result<JsValue, JsValue> {
    mesh::contours(handle, plane, mask_id, annotation, field, component).map_err(err::map)
}

#[wasm_bindgen]
pub fn volume_label_centroids(handle: u32, vol_index: u32) -> Result<JsValue, JsValue> {
    volume::label_centroids(handle, vol_index as usize).map_err(err::map)
}

/// Drop the dataset behind `handle` and every mask attached to it. The client then calls
/// `worker.terminate()` — that is the only way to give wasm linear memory back (§5 rule 1).
#[wasm_bindgen]
pub fn free(handle: u32) {
    handles::free(handle);
}

#[wasm_bindgen]
pub fn free_mask(handle: u32, mask_id: u32) {
    handles::free_mask(handle, mask_id);
}

/// Stamped onto every `Res` (§6.5) and read by the §9 memory bar and `scripts/bench.ts`.
#[wasm_bindgen]
pub fn wasm_heap_bytes() -> u32 {
    handles::heap_bytes()
}

/// Phase-0 liveness: the crate version, so the shell can prove it instantiated *this* module.
///
/// No op maps to it (§6.4). It exists because ROADMAP Phase-0 gate 2 demands a packaged artefact whose
/// triangle colour came from a real WASM call, and every other export was an `unimplemented!()` stub
/// until Phase 1.
#[wasm_bindgen]
pub fn tvx_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Phase-0 liveness: a pure 32-bit avalanche of `x` (the murmur3 finalizer with a
/// `0x9E37_79B9` pre-whitening), so a caller can predict the answer analytically instead of
/// comparing against a previous run (§11 rule 0).
///
/// Reference: `tvx_ping(0x54565830) == 0x58E5_D634`; the Phase-0 e2e recomputes it in JS with
/// `Math.imul` and asserts the triangle's pixel bytes against `(h >> 16, h >> 8, h) & 0xff`.
#[wasm_bindgen]
pub fn tvx_ping(x: u32) -> u32 {
    let mut h = x ^ 0x9E37_79B9;
    h ^= h >> 16;
    h = h.wrapping_mul(0x85EB_CA6B);
    h ^= h >> 13;
    h = h.wrapping_mul(0xC2B2_AE35);
    h ^= h >> 16;
    h
}

/// Phase-0 liveness: fold [`tvx_ping`] over `bytes`, so "a module Worker under that origin fetches a
/// file and hands the bytes to WASM" (ROADMAP Phase-0 gate 3) is a real wasm call over the real bytes
/// and not a byte count computed in JS. `Vec<u8>` is wasm-bindgen's copy-in, matching §5 rule 5.
#[wasm_bindgen]
pub fn tvx_ping_bytes(bytes: Vec<u8>) -> u32 {
    bytes
        .iter()
        .fold(bytes.len() as u32, |h, &b| tvx_ping(h ^ u32::from(b)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Pins the constant the Phase-0 e2e recomputes in JS. If this changes, the expected triangle
    /// colour changes with it.
    #[test]
    fn ping_avalanche_is_stable() {
        assert_eq!(tvx_ping(0x5456_5830), 0x58E5_D634);
        assert_eq!(tvx_ping(0), tvx_ping(0));
        assert_ne!(tvx_ping(0), tvx_ping(1));
    }

    /// The e2e recomputes this in JS over `resources/phase0-fixture.bin` (bytes 0..=255).
    #[test]
    fn ping_bytes_folds_over_the_phase0_fixture() {
        let fixture: Vec<u8> = (0..=255u8).collect();
        assert_eq!(tvx_ping_bytes(fixture), 0xFEC4_15B3);
        assert_eq!(tvx_ping_bytes(Vec::new()), 0);
    }

    #[test]
    fn version_is_the_crate_version() {
        assert_eq!(tvx_version(), env!("CARGO_PKG_VERSION"));
    }
}

/// Recycled cut arena (§6.4). ONE instance covers ALL planes of a [`mesh_cut`] call: each array is packed
/// plane-major, and `plane_offsets` (4 u32 per plane, plus one terminating quad) gives, per plane, the
/// start offsets into (vertices, triangles, edge segments, boundary segments).
///
/// A JS constructor is mandatory — the worker allocates and owns these arrays; wasm only `copy_from`s
/// into them.
///
/// **wasm-bindgen consumes a `CutOut` passed by value**, so the pool the worker keeps is the nine typed
/// arrays, not this wrapper: it builds a fresh `new CutOut(…)` over the same arrays for each call, which
/// costs nothing — the wrapper only holds references to them.
#[wasm_bindgen]
pub struct CutOut {
    /// 3 per vertex.
    #[wasm_bindgen(getter_with_clone)]
    pub positions: js_sys::Float32Array,
    /// 2 per vertex.
    #[wasm_bindgen(getter_with_clone)]
    pub interp_n: js_sys::Uint32Array,
    /// 1 per vertex.
    #[wasm_bindgen(getter_with_clone)]
    pub interp_t: js_sys::Float32Array,
    /// 1 per triangle.
    #[wasm_bindgen(getter_with_clone)]
    pub owner_tet: js_sys::Uint32Array,
    /// 1 per triangle.
    #[wasm_bindgen(getter_with_clone)]
    pub tag: js_sys::Int32Array,
    /// 1 per triangle.
    #[wasm_bindgen(getter_with_clone)]
    pub edge_mask: js_sys::Uint8Array,
    /// 6 per segment.
    #[wasm_bindgen(getter_with_clone)]
    pub edge_segments: js_sys::Float32Array,
    /// 6 per segment.
    #[wasm_bindgen(getter_with_clone)]
    pub boundary_segments: js_sys::Float32Array,
    /// `4 * (nplanes + 1)`.
    #[wasm_bindgen(getter_with_clone)]
    pub plane_offsets: js_sys::Uint32Array,
}

#[wasm_bindgen]
impl CutOut {
    #[wasm_bindgen(constructor)]
    pub fn new(
        positions: js_sys::Float32Array,
        interp_n: js_sys::Uint32Array,
        interp_t: js_sys::Float32Array,
        owner_tet: js_sys::Uint32Array,
        tag: js_sys::Int32Array,
        edge_mask: js_sys::Uint8Array,
        edge_segments: js_sys::Float32Array,
        boundary_segments: js_sys::Float32Array,
        plane_offsets: js_sys::Uint32Array,
    ) -> CutOut {
        CutOut {
            positions,
            interp_n,
            interp_t,
            owner_tet,
            tag,
            edge_mask,
            edge_segments,
            boundary_segments,
            plane_offsets,
        }
    }
}

/// §6.4: opt-in tensor glyphs; computation remains in the volume's worker.
#[wasm_bindgen]
pub fn volume_tensor(
    handle: u32,
    order: &str,
    basis: &str,
    stride: u32,
    max_3d: u32,
) -> Result<JsValue, JsValue> {
    volume::tensor(handle, order, basis, stride as usize, max_3d as usize).map_err(err::map)
}

// §6.3.1, §6.5.2 (2026-11-05): tractograms, and sampling onto them.

#[wasm_bindgen]
pub fn tract_stream_begin(
    format: &str,
    total_len: f64,
    max_points: Option<f64>,
    seed: u32,
) -> Result<u32, JsValue> {
    tract::stream_begin(format, total_len, max_points, seed).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_stream_push(stream: u32, chunk: &[u8]) -> Result<(), JsValue> {
    tract::stream_push(stream, chunk).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_stream_end_pass(stream: u32) -> Result<bool, JsValue> {
    tract::stream_end_pass(stream).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_stream_finish(stream: u32) -> Result<JsValue, JsValue> {
    tract::stream_finish(stream).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_geometry(handle: u32) -> Result<JsValue, JsValue> {
    tract::geometry(handle).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_scalar(handle: u32, kind: &str, name: &str) -> Result<JsValue, JsValue> {
    tract::scalar(handle, kind, name).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_style(handle: u32, spec_json: &str) -> Result<JsValue, JsValue> {
    tract::style(handle, spec_json).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_probe(
    handle: u32,
    x: f32,
    y: f32,
    z: f32,
    radius_mm: f32,
    streamline: Option<u32>,
) -> Result<JsValue, JsValue> {
    tract::probe(handle, [x, y, z], radius_mm, streamline).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_points(
    handle: u32,
    first: u32,
    count: u32,
    tangents: bool,
) -> Result<JsValue, JsValue> {
    tract::points(handle, first, count, tangents).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_attach_begin(handle: u32, name: &str) -> Result<u32, JsValue> {
    tract::attach_begin(handle, name).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_attach_push(handle: u32, stream: u32, chunk: &[u8]) -> Result<(), JsValue> {
    tract::attach_push(handle, stream, chunk).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_attach_finish(handle: u32, stream: u32) -> Result<JsValue, JsValue> {
    tract::attach_finish(handle, stream).map_err(err::map)
}

// §6.3.1's scan (2026-11-05): `tractScanOpen` names the first, `tractScanNext` `tract_scan_take`.
#[wasm_bindgen]
pub fn tract_scan_begin(
    handle: u32,
    format: &str,
    total_len: f64,
    fields_json: &str,
    chunk_points: u32,
) -> Result<u32, JsValue> {
    tract::scan_begin(handle, format, total_len, fields_json, chunk_points).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_scan_attach_begin(scan: u32, name: &str) -> Result<u32, JsValue> {
    tract::scan_attach_begin(scan, name).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_scan_attach_hungry(scan: u32, at: u32) -> Result<bool, JsValue> {
    tract::scan_attach_hungry(scan, at).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_scan_attach_push(scan: u32, at: u32, chunk: &[u8]) -> Result<(), JsValue> {
    tract::scan_attach_push(scan, at, chunk).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_scan_attach_end(scan: u32, at: u32) -> Result<(), JsValue> {
    tract::scan_attach_end(scan, at).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_scan_push(scan: u32, chunk: &[u8]) -> Result<(), JsValue> {
    tract::scan_push(scan, chunk).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_scan_end_pass(scan: u32) -> Result<bool, JsValue> {
    tract::scan_end_pass(scan).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_scan_ready(scan: u32) -> Result<bool, JsValue> {
    tract::scan_ready(scan).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_scan_take(scan: u32) -> Result<JsValue, JsValue> {
    tract::scan_take(scan).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_scan_finish(scan: u32) -> Result<JsValue, JsValue> {
    tract::scan_finish(scan).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_scan_close(scan: u32) {
    tract::scan_close(scan);
}

#[wasm_bindgen]
pub fn tract_structure(handle: u32) -> Result<JsValue, JsValue> {
    tract::structure(handle).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_field_values(
    handle: u32,
    kind: &str,
    name: &str,
    first: u32,
    count: u32,
) -> Result<JsValue, JsValue> {
    tract::field_values(handle, kind, name, first, count).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_set_field(
    handle: u32,
    name: &str,
    units: Option<String>,
    values: &[f32],
) -> Result<JsValue, JsValue> {
    tract::set_field(handle, name, units, values).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_remove_field(handle: u32, kind: &str, name: &str) -> Result<JsValue, JsValue> {
    tract::remove_field(handle, kind, name).map_err(err::map)
}

#[wasm_bindgen]
pub fn tract_field_chunk(
    handle: u32,
    name: &str,
    units: Option<String>,
    first: u32,
    values: &[f32],
    done: bool,
) -> Result<JsValue, JsValue> {
    tract::field_chunk(handle, name, units, first, values, done).map_err(err::map)
}

#[wasm_bindgen]
pub fn volume_sample(
    handle: u32,
    points: &[f32],
    tangents: Option<Vec<f32>>,
    volume_index: u32,
    op: &str,
    basis: &str,
) -> Result<JsValue, JsValue> {
    tract::volume_sample(handle, points, tangents.as_deref(), volume_index, op, basis)
        .map_err(err::map)
}

#[wasm_bindgen]
pub fn mesh_sample(
    handle: u32,
    points: &[f32],
    tangents: Option<Vec<f32>>,
    source: &str,
    name: &str,
    op: &str,
) -> Result<JsValue, JsValue> {
    tract::mesh_sample(handle, points, tangents.as_deref(), source, name, op).map_err(err::map)
}
