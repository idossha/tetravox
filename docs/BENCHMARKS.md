---
layout: page
title: Benchmarks
permalink: /BENCHMARKS.html
nav_order: 10
---

# Benchmarks

The numbers §9 of `docs/ARCHITECTURE.md` is measured against. Two renderer classes appear throughout:

| | Renderer | Where |
|---|---|---|
| `[Metal]` | `ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Max)` | the Electron app — what a user gets |
| `[SwS]` | `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device …))` | headless Chromium — the golden authority |

Everything below was measured on an M2 Max with
`TETRAVOX_TESTDATA=…/derivatives/SimNIBS/sub-ernie`. Reproduce with `cargo bench -p <crate>`,
`node scripts/bench-wasm-cut.mjs`, `cargo run -p tvx-geom --example measure`, and the real-data
Playwright specs (`mesh-real`, `derived-r4`, `phase1-gate`), which also write their own current
figures into `docs/benchmarks/` on every run.

**These tables were measured on the reference subject as it was until 2026-12-12** (`ernie.msh` 184,207,351 B,
847,165 nodes). The dataset on the reference machine was then replaced by a different charm run (174,021,639 B,
797,287 nodes; `docs/DECISIONS.md` 2026-12-12) and the figures here have not been re-measured on it.

## Load to first frame

| File | Bytes | Renderer | Load → first frame |
|---|---|---|---|
| `m2m_ernie/T1.nii.gz` | 13,143,463 | `[Metal]`, app | **404 – 524 ms** (typ. 415) |
| `m2m_ernie/T1.nii.gz` | 13,143,463 | `[SwS]`, engine harness | 318 ms |
| `m2m_ernie/ernie.msh` | 184,207,351 | `[Metal]`, app | **1,221 – 1,353 ms** (typ. 1,240) |
| `m2m_ernie/ernie.msh` | 184,207,351 | `[SwS]`, engine harness | 1,240 ms |

Where `T1.nii.gz`'s 400 ms goes (criterion medians, native):

| Stage | ms |
|---|---|
| `read_nifti` | 101.1 |
| `stats(0)` | 46.1 |
| `gpu_payload` → R16 | 43.2 |
| the three together | **191.5** |
| `loadVolume` end to end in the worker, incl. fetch + transfer | 373 (`[SwS]`) |
| … then GL upload + first draw + shell | ~45 |

## Mesh pipeline, native, `ernie.msh`

| Step | ms | Note |
|---|---|---|
| `read_msh` | 77 | §6.2's bar is < 1.5 s native |
| `orient_surface` (1,177,213 tris) | 100 | |
| `morton_reorder` (4,722,625 tets) | 93 | §9.1 row 8's 250 ms bar is WASM |
| `build_tet_blocks` (73,792 blocks) | 62 | §9.1 row 9's 500 ms bar is WASM |
| `build_point_locator` | 188 | |
| `tag_surfaces` → 1,177,213 tris / 582,126 verts / 10 tags | 36 | |
| `locate_point` (bbox centre) | 2.1 | §8 budgets the hover round trip at ≤ 50 ms |
| `extract_boundary` (`topo = None`) | 624 | |

## `plane_cut` — §9.1 row 10

| Plane | The op (`mesh_cut`, wasm) | Worker round trip (Chromium) | Native | Bar |
|---|---|---|---|---|
| mid-axial, 62,966 cap tris | **12.9 ms** | 16.9 ms | 10.4 ms | < 15 ms ✔ |
| oblique `[1,1,1]`, 76,217 cap tris | **16.6 ms** | 21.2 ms | 13.7 ms | < 30 ms ✔ |

Without the Morton block index the same planes are 24.3 / 27.2 ms native, so the index is worth
~2.1×. The cost tracks the **cap triangle** count, not the tet count:

| Mesh | Tets | Cap tris | `[Metal]` | `[SwS]` |
|---|---|---|---|---|
| `testdata/mesh_v2_binary.msh` | 48 | 32 | 4.5 ms | 8.6 ms |
| `grey_Thalamus_TI.msh` | 1,340,029 | 30,058 | 9.6 ms | 66 ms |
| `ernie.msh` | 4,722,625 | 70,757 | 18.7 ms | 151 ms |

The ~8× column gap is the two Chromium builds' WebAssembly tiers on identical wasm, not this feature.

## Slice sweep with a mesh cross-section — R4's bar

`ernie.msh` alone, `fillIn2D` + `contoursIn2D` on, 20 × 1 mm, 768×768, DPR 1, `[Metal]`:

| Sweep | Per step (median) | Worst step | End-to-end | Bar |
|---|---|---|---|---|
| `1x1` axial | 23.6 ms | 26.3 ms | **42.1 fps** | ≥ 30 |
| `2x2` (3 panes + 3D) | 24.4 ms | 26.6 ms | **41.9 fps** | ≥ 30 |

The `2x2` sweep moves only the axial plane; the other two panes re-request an identical plane and
the cut source drops the repeat, which is what keeps three panes from costing three cuts.

## Render

| Buffer | Pixels | CPU median | CPU p95 | GPU median |
|---|---|---|---|---|
| 1200 × 800 (1×) | 0.96 MP | 0.10–0.20 ms | 0.20–0.60 ms | **1.65 – 2.16 ms** |
| 2400 × 1600 (2×) | 3.84 MP | 0.10 ms | 0.20–0.50 ms | **2.48 – 3.92 ms** |

Orbiting ernie's tag surfaces: plain 1.18 M-tri pass 2.32 ms, with the wireframe 2.24 ms.
Six clip planes: `discard` 2.89 ms vs `gl_ClipDistance` 2.07 ms.

**Volume raycast — §9.1 row 24** (2026-12-12, `[Metal]`, engine harness, M2 Max). `m2m_ernie/T1.nii.gz`
(256 × 256 × 208) after `resetView` in a 1536 × 1536 pane, 35 orbit frames, each `renderNow` + a 1-px
`readPixels` (wall clock, so it includes the GPU). Reproduce with `volume-raycast-realdata.spec.ts`
(`TETRAVOX_TESTDATA` set, `chromium-angle`).

| | Median | Worst |
|---|---|---|
| Empty 3D pane | 0.4 ms | |
| MIP | **4.8 ms** | 5.5 ms |

Composite, and the depth copy every raycast now pays (same harness, 2026-12-12, three runs, the default
ramp — 0.1/mm, so early termination rarely fires inside a head):

| | Median | Worst |
|---|---|---|
| Empty 3D pane | 0.5 ms | |
| MIP, ray ending at the depth copy | **5.0 – 5.3 ms** | 5.9 – 6.1 ms |
| Composite | **5.8 – 6.0 ms** | 6.2 – 7.4 ms |

## Tractograms — §9.1 rows 21–23

`tracks_ifod2_200k.tck` (396 MB, 200,000 streamlines, 32.8 M points), offscreen on ANGLE/Metal, 1500 × 950, DPR 1.
Reproduce with `tracts-screens.spec.ts` (`docs/TESTING.md`).

| | Measured | Bar |
|---|---|---|
| Open FA + TCK at the default budget, to settled (held 7,911,744 points) | 1.8 s | < 8 s |
| Orbit, 2×2 layout, 1 px, direction | 12.3 ms | ≤ 16 ms |
| Orbit, per-vertex scalar | 12.5 ms | |
| Orbit, per-vertex scalar + threshold | 12.5 ms | |
| One pick, on demand | 107 ms | outside the frame budget (§7.2.3) |
| `volumeSample` FA, whole held set | 352 ms | < 500 ms per M points |
| Load full, with replay (24,757,968 points, 151,273 streamlines) | 3.2 s | |
| Orbit at load full | 34.6 ms | not held to row 22 |

Scale: a synthetic 4.58 GiB TCK of 10 M streamlines, past wasm32's address space, opened in 11.9 s with a 348 MB worker heap,
holding 195,199 streamlines. `meshSample` on the CHN head: 0.89 s for 348,789 points native, including the mesh read and the grid.

## Responsiveness — §9.1 row 6

| | Measured | Budget |
|---|---|---|
| Open → load card on screen | 0.8 ms | — |
| Open → **moving progress bar** | 13 – 28 ms | < 200 ms |
| Cancel click → card reads `cancelled` | 4 – 6 ms | < 500 ms |

## Memory — §9.2

`wasm_heap_bytes()` after `loadMesh` (resident, not live):

| File | Bytes | Heap | × file | Bar |
|---|---|---|---|---|
| `m2m_ernie/ernie.msh` | 184,207,351 | 341.8 MB | 1.95 × | ≤ 380 MB ✔ |
| `m2m_ernie/ernie_seeg.msh` | 492,090,201 | **912.4 MB** | 1.94 × | ≤ 1.0 GB ✔ |
| `m2m_ernie/T1.nii.gz` | 13,143,463 | 105.3 MB | — | — |

After `buildTopology` the same two reach **846.1 MB** and **1,893.1 MB** resident — 21 % and 47 %
of wasm32's 4,032 MiB usable ceiling. Linear memory grows and never shrinks, so the observable
peak is the load path's resident total *plus* the topology arena, not the larger of the two.

## Slab projection — §9.1 row 25

`slice-slab.spec.ts`'s `@angle bench` on `[Metal]`, 2026-12-12: a synthetic 256³ int16 volume (R16), layout
1x3 (axial, coronal, sagittal), each pane zoomed so the volume spans its short side, a MIP slab asking for
1000 mm (clamped to the cap: 64 taps), 30 `stepCursor('axial', 1)` frames, each timed around `renderNow()`
plus a 1-pixel `readPixels` so the GPU's work is inside the number.

| Canvas | Plain median | Slab median | Slab p95 |
|---|---|---|---|
| 768 × 768, DPR 1 | 0.7 ms | 1.5 ms | 1.8 ms |
| 2880 × 1620, DPR 2 | 0.7 ms | **2.3 ms** | 2.8 ms |

The same bench with the cap at 128: 3.3 ms median at 2880 × 1620. Reference machine `B` was not measured.

## Synthetic suite

`pnpm bench` (`scripts/bench.mjs`) needs no dataset. Its inputs come from `crates/tvx-mesh-io/benches/synth/`,
generated in memory: a 6-tets-per-cube head of tissue shells (tags 1, 2, 3, 5, 6, 7, 8 — no 4, as in ernie;
interface triangles tagged 1000 + the inner tissue) at 1 M and 5 M tets, as Gmsh 2.2 and 4.1 binary, with or
without a TDCS result's `v` / `E` (vec3) / `magnE`; a T1-shaped float32 256×256×208 with one voxel at 65535.0;
and a uint16 512×512×416 label volume with 41 ids plus background. SimNIBS 4.6's Gmsh reads both mesh encodings (`-check`, no warning); nibabel
reads both volumes. The 5 M mesh is 865,160 nodes, 650,544 tris, 4,995,576 tets — ernie's size, half its
triangles. Rows are criterion medians (native) and medians of three fresh V8 processes on
`packages/wasm/pkg` (wasm). `pnpm bench --check` compares against `docs/benchmarks/synthetic-baseline.json`;
`docs/TESTING.md` says how to use it.

Measured 2026-12-15, M2 Max, `[native]` / `[wasm, V8]`, with `crates/tvx-wasm`'s lazy point locator in the
build (so `load_mesh` no longer builds one):

| Native, 5 M tets unless named | ms |
|---|---|
| `read_msh` 2.2, geometry only (179.7 MB) | 69 |
| `read_msh` 2.2 with fields (415.9 MB) · 4.1 with fields · 2.2 1 M with fields | 198 · 206 · 41 |
| `orient_surface` · `morton_reorder` · `build_tet_blocks` | 32 · 79 · 58 |
| `build_point_locator` · `locate_point` × 1000 | 172 · 2.9 |
| `tag_surfaces` · `extract_boundary` · `build_topology` | 17 · 304 · 245 |
| `plane_cut` axial / oblique, indexed (no index) | 16.3 (31.0) / 29.5 (45.5) |
| `marching_cubes` T1 at 300 | 202 |
| T1 `read_nifti` `.nii` · `.nii.gz` · `stats` · `gpu_payload` R16 | 8 · 203 · 51 · 43 |
| labels `read_nifti` `.nii` · `.nii.gz` · `stats` · `gpu_payload` · `label_index` | 355 · 397 · 421 · 449 · 307 |

**The streaming decision.** `load_mesh` in wasm, split by its own progress callbacks:

| | 5 M, geometry only | 5 M, with fields |
|---|---|---|
| File | 179,713,785 B | 415,940,676 B |
| `readFileSync`, warm page cache | 40 ms | 95 ms |
| Pre-parse: copy into linear memory + its growth + fingerprint | 26 ms | 51 ms |
| … of which the copy alone, into already-grown memory | 3.8 ms | 8.2 ms |
| Parse (`read_msh`) | 144 ms | 382 ms |
| Prep after the parse (orient, Morton, blocks, tags, handle) | 432 ms | 512 ms |
| `load_mesh` total | 603 ms | 949 ms |
| `wasm_heap_bytes()` after load (= peak; surface and cuts add nothing) | 351.3 MB, **1.96 ×** file | 667.5 MB, **1.60 ×** file |
| `mesh_surface` · `mesh_cut` axial / oblique | 36 · 16.9 / 29.9 ms | 37 · 17.2 / 30.1 ms |

What streaming could hide is the read plus the pre-parse: 66 ms of ~640 ms (10 %) and 146 ms of ~1,040 ms
(14 %) with a warm cache. Prep — which no streamed parse can start early — is 72 % and 54 % of `load_mesh`. The
input bytes are 51 % and 62 % of the heap peak; a streaming parser would not need them resident, which bounds
what it could save in memory, not what it would. Not measured: a cold-cache read (needs `sudo purge`) and the
app's fetch → worker transfer, which is what a streaming loader would actually overlap.
