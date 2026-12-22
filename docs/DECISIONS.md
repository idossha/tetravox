---
layout: page
title: Decisions
permalink: /DECISIONS.html
nav_order: 8
---

# Decision log

**How to read this.** Append-only and chronological: entries are `YYYY-MM-DD — decision — why —
alternatives rejected`, newest at the bottom. It records *why*, not what is true now —
`docs/ARCHITECTURE.md` is the only statement of the latter, and where the two disagree the contract wins
and this file is the history of how it got there. A later entry may supersede an earlier one, and says so
when it does. Every deviation from the contract, and every new dependency, lands here in the same commit as
the change.

- 2026-08-27 — Electron over Tauri — Chromium guarantees WebGL2 parity on macOS/Linux; WebKitGTK WebGL2 is inconsistent and lacks WebGPU — Tauri (smaller binary) rejected for GPU risk.
- 2026-08-27 — Custom WebGL2 engine, no three.js/NiiVue — need one context + depth buffer for slices *and* tet meshes, integer 3D textures, exact caps; NiiVue cannot host tets and its clip planes ignore meshes (verified spike 2026-08-27); three.js API churn and abstraction fights — rejected.
- 2026-08-27 — Rust→WASM in a worker for all parsing/geometry — UI thread must never block; pure-Rust crates keep a native/CLI path open — JS parsers rejected (5 M-element face hashing too slow / GC-heavy).
- 2026-08-27 — Sort-based unique-face extraction instead of HashMap — deterministic output for golden tests and ~3× faster in WASM.
- 2026-08-27 — Exact cut caps from `plane_cut` (CPU) + GPU `discard` for clipped surfaces — Gmsh-quality per-element caps; pure-GPU tet rendering (16 M+ triangles) rejected for integrated GPUs.
- 2026-08-27 — Latest-wins compute scheduling — dragging a plane must never queue stale work.

## 2026-08-27 — contract v2 (design review + planner directives A1–G2)

Measurement provenance: `[M2Max]` = Apple M2 Max / ANGLE Metal / Chromium WebGL2 @ 2880×1620; `[SwS]` = headless
Chromium/SwiftShader; `[N25]` = Node 25.4.0 / rustc 1.93.0; `[DATA]` = `scripts/refvalues/*.py` on the reference
dataset.

### Process, memory, loading
- 2026-08-27 — Worker-per-dataset, one wasm instance each, `worker.terminate()` on close — `WebAssembly.Memory`
  exposes only `constructor/grow/buffer`; there is no shrink, and Rust's wasm dlmalloc keeps freed pages, so a
  worker's high-water mark is permanent `[N25]`. Terminating is the only way to give linear memory back.
  A single long-lived compute worker — rejected.
- 2026-08-27 — Single-threaded WASM, permanently; no `rayon`, no wasm threads, no nightly — threads need
  `SharedArrayBuffer` ⇒ `crossOriginIsolated` ⇒ COOP/COEP, plus `-Zbuild-std` on nightly for
  `+atomics,+bulk-memory`. Parallelism comes free from worker-per-dataset. Phase-3 "rayon if needed" — deleted.
- 2026-08-27 — wasm64 out of scope for v1 — `wasm64-unknown-unknown` is Tier 3 and absent from
  `rustup target list` on rustc 1.93.0; Memory64 also forfeits guard-page bounds-check elision. The 4 GiB cap
  (4032 MiB usable: `maximum: 65537` rejected, `grow(1024)` fails at 64,512 pages `[N25]`) is a design constraint,
  not a bug to route around.
- 2026-08-27 — Privileged `tetravox://` scheme + `protocol.handle`, `loadURL` never `loadFile` — wasm-pack
  `--target web` init calls `fetch()`, which Chromium refuses on `file://`, and module Workers do not load from
  `file://` either. The scheme also serves `application/wasm` for `instantiateStreaming` and streams user files.
  Phase-0 gate item. Blob-URL classic workers + `initSync({module})` — rejected as a workaround.
- 2026-08-27 — Bulk bytes never traverse IPC; the dataset worker `fetch`es `tetravox://file/…` itself and
  inflates `.gz` with `DecompressionStream('gzip')` — Electron IPC serialises with structured clone over Mojo and
  *copies* ArrayBuffers (only `MessagePort` transfers across processes), so the drawn "(transfer)" path cost three
  full copies of a 492 MB file. Rust readers keep the `1f 8b` sniff + `flate2` inflate for native/CLI/browser.
- 2026-08-27 — No utility worker in v1 — directive A1 permits one; the only cross-dataset op (`isolate` with a
  `labelVolume` criterion) is cheaper evaluated in the mesh worker from a **structured-cloned** copy of the label
  volume (27 MB `[DATA]`) than by shipping 4.7 M tet centroids (56 MB) the other way. **Cloned, never
  transferred** — `VolumeDataset.data` is the array the UI thread probes from, and a transfer detaches it, so no
  `Req.args` buffer is ever put in a transfer list. A second cross-dataset op gets the utility worker, as an
  ARCHITECTURE.md edit.
- 2026-08-27 — Results are owned `Vec<T>` or `copy_from` into caller-owned `js_sys` arrays; never `view()` —
  `memory.grow` detaches every outstanding view. `&mut [MaybeUninit<T>]` outputs — rejected (two copies).
- 2026-08-27 — `progress`/`cancel` are protocol members, not an add-on; latest-wins drops *queued* requests only,
  and an in-flight wasm call runs to completion (wasm is not preemptible). **Cancelling an in-flight call is
  `worker.terminate()`, never a polled abort flag** — the app is not cross-origin isolated, so
  `SharedArrayBuffer` is `undefined` in the workers (verified in a module Worker on Chromium 151, headless and
  headed: `self.crossOriginIsolated === false`) and a plain `Uint8Array` handed to wasm is a private copy that
  nothing else can write; a synchronous wasm call also blocks the worker's own event loop, so it could not
  receive the `Cancel` message either. Terminating is already the architecture's memory-reclaim primitive
  (worker-per-dataset), needs no COOP/COEP, and makes the 500 ms cancel bar trivially true. Consequence:
  `loadVolume`/`loadMesh` are cancellable and nothing else is — `buildTopology` (< 1.5 s) and marching
  cubes/tets (< 1 s) run to completion rather than throwing away a parsed 492 MB mesh. `abort: &js_sys::Uint8Array`
  is dropped from every §6.4 signature; `ProgressSink::aborted()` stays for the native/CLI build.
  Serving `tetravox://` with COOP/COEP to obtain a SAB-backed abort array — rejected: it re-introduces
  cross-origin isolation (and CORP on every subresource) purely to cancel two ops that do not need cancelling.

### Geometry
- 2026-08-27 — Default 3D representation of a mesh with surface elements is its own tagged triangles;
  `tag_surfaces(mesh)` takes no topology — SimNIBS's stored tris are exactly the exterior ∪ inter-tissue face set
  (0 missing / 0 extra: 128,614 + 1,048,599 = 1,177,213 on ernie; 202,318 + 2,427,261 = 2,629,579 on ernie-seeg
  `[DATA]`). Deriving them from tets yields 2,225,812 faces — 1.89× the geometry for the same picture — and puts
  the riskiest part of `tvx-geom` on the path to first pixels. Encoded as a real-data test.
- 2026-08-27 — `extract_boundary(mesh, topo?, mask, variant)` for tri-less meshes and post-isolation boundaries —
  `grey_Thalamus_TI.msh` has 1,340,029 tets and 0 tris `[DATA]` and renders empty otherwise.
- 2026-08-27 — Unique faces by counting sort on the minimum vertex, then `(v1,v2)` within buckets; no packed key —
  a 3×21-bit u64 key aliases distinct faces above 2²¹ nodes, and both SEEG meshes exceed it (2,301,899 and
  2,323,873 nodes `[DATA]`). Aliasing merges faces as interior and silently deletes real boundary. Transient also
  drops ~453 MB → ~227 MB on ernie. `TetTopology` drops `tet_faces` (nothing consumes it, 75.6 MB).
- 2026-08-27 — `build_topology` is explicit, awaitable and progress-reporting, called eagerly *after* the first
  frame and only when isolation/clipping needs it — lazily triggering a ~1.5 s build from inside a drag is a
  freeze latest-wins cannot prevent.
- 2026-08-27 — Morton element order at load + per-64-tet block AABBs for plane cuts — SimNIBS `.msh` element order
  is grouped by tissue tag, so a spatial index over file order rejects nothing (4,722,624 of 4,722,625 tets
  visited `[M2Max]`). Morton order + block AABBs take the cut **29.0 ms → 2.7 ms** axial and 28.7 → 3.1 ms
  oblique, both WASM `[M2Max]` (the reorder alone, with no index, already gives 19.8 ms via cache locality); the
  "290.7 ms" in the original review was a deoptimized JS proxy — a correct JS version of the same scan is
  86.6 ms and the real WASM baseline is 29.0 ms, so the index is a ~10.7× win, not ~108×. `morton_reorder` 144 ms, `build_tet_blocks`
  39 ms / 1.77 MB `[M2Max]`. Reusing the `PointLocator` centroid grid — rejected (indirection per tet, different
  optimal cell size). The UI reports Gmsh element numbers, never internal indices.
- 2026-08-27 — `plane_cut` stays **exact, always**; no coarse-while-held / exact-on-release split — at 2.7 ms the
  proxy would add a visible pop on release and a second code path to the feature the product is judged on.
  Directive B3's interaction/settle split for cuts is therefore not implemented; the `interacting` quality split
  still applies to DPR/MSAA/edges (§7.2).
- 2026-08-27 — `plane_cut(mesh, blocks, planes: &[Plane], mask) -> Vec<Cut>` — up to 6 planes, one `Cut` each,
  every `Cut` clipped by the others. The single-plane signature could not produce the caps §7.4 promises.
- 2026-08-27 — De-indexing, normals, edge masks and element-id attributes are geometry: worker-side, delivered as
  transferables, two cached variants per mesh layer (indexed default, de-indexed lazy). No per-vertex `tag`
  attribute — 1,048,599 of ernie's 1,177,213 interface faces are shared between two tags, so a per-vertex tag is
  ill-defined. Provoking-vertex duplication (ES flat shading is last-vertex, no `glProvokingVertex`, ANGLE bugs)
  and a separate `GL_LINES` wireframe (line width clamped to 1 px) — both rejected.

### Rendering
- 2026-08-27 — Capability probe at context creation; `getExtension` must be *called* — a LINEAR filter on a
  non-filterable format yields an incomplete texture that samples 0 **with no GL error** `[M2Max]`.
  Binding an integer texture to `sampler3D` is `INVALID_OPERATION`, so the slice shader has two variants keyed on
  `isLabel`, not a uniform switch.
- 2026-08-27 — Scalar GPU format ladder ends at R16-normalized (via `EXT_texture_norm16`), not R16F — `T1.nii.gz`'s
  **because half-float has an 11-bit mantissa**: even with the same `GpuPayload{scale, offset}` normalisation
  into [0,1] that directive C1's R16F proposal carried, it yields ~2048 distinct levels in the top binade against
  R16's 65536 uniform ones. (Unscaled R16F would additionally overflow — `T1.nii.gz`'s max is exactly 65535.0
  `[DATA]` against half's 65504 ceiling — but nobody proposed unscaled R16F, so overflow alone does not settle
  it.) Measured T1 upload R32F 55 MB / 9.2 ms vs R16 27 MB / 3.3 ms `[M2Max]`. Labels are a
  dense-index remap in R8UI/R16UI + an `N×1 RGBA8` palette; a 256×1 LUT cannot address FreeSurfer/`.annot` ids.
  R16UI for a non-label 16-bit layer — rejected (the silent black-slice case).
- 2026-08-27 — `scl_slope`/`scl_inter` are never folded into samples; carried in `GpuPayload{scale, offset}` and
  applied in the shader and probe path — folding doubled wasm, JS-heap and VRAM cost and contradicted the payload
  the same section already returned. *Correction to the review*: these files do **not** have NaN slopes on disk
  (T1 1.0/0.0; `T1_upsampled` 1.0041254758834839/32903.18359375 `[DATA]`); the NaN report was an artefact of
  reading nibabel's in-memory header. The NaN guard stays, exercised by a synthetic fixture.
- 2026-08-27 — `is_label` must not require an integer dtype — `segmentation/labeling.nii.gz` is float32 with 57
  integral unique values 0…530 `[DATA]` and is a genuine atlas.
- 2026-08-29 — **A programmatic `setView` camera is the `ZOOM` readout's reference** — the fit
  `#onFirstDataset` records comes from `#lastRects`, which exist only once a frame has rendered,
  so it was the real pane size on a slow machine and the 512 px fallback on a fast one. The
  `slice-scale` goldens happened to pass only because the fallback fit equals their explicit
  `mmPerPx`; CI, a few ms slower after the wasm rebuild, printed `ZOOM 2.50X` under the same
  scene. `setView` with a `camera.mmPerPx` now records that value as the pane's fit: the readout
  is for a gesture off a place the caller chose, `r` still returns to it, and a restored scene does
  not open claiming to be zoomed. Four `derived-*` 2×2 goldens had that race baked in as a
  `ZOOM 0.70X` line under panes whose camera the spec had set; they are re-blessed without it,
  from the authority's own renders.
- 2026-08-29 — **2D panes composite in layer order across kinds** — `renderer.ts` ran the slice pass
  (every volume) and then the derived pass (every mesh fill), so a mesh cut always painted over a
  volume above it in the panel. The 2D path now interleaves `SlicePass.draw2D` and
  `DerivedPass.drawFill2D` in `scene.layers` order; contours and points still draw last
  (`finish2D`). No golden moves: none photographs a volume *above* a filled mesh.
- 2026-08-29 — **Publication export is PNG-only** — asked for vector (SVG/PDF) output, the decision
  was to stay raster: the panes are raster by nature and a hybrid "raster image + vector overlay"
  file was judged not worth its own writer yet. What figure assembly needs from a PNG shipped instead
  (`lib/figure.ts`): presets (Web 144 · Print 300 · Print 600 · Transparent 300), a width typed in
  **mm** with the 85/114/174 mm journal-column chips, and a **Figure** target that captures each pane
  as its own `Engine.screenshot` and assembles them with A/B/C labels, a mm gutter and `pHYs` DPI —
  in the dialog and as `view: "figure"` in a job. §4.7's `ScreenshotOptions` is untouched: the
  figure is an app-level wrapper around ordinary single-view screenshots.
- 2026-08-29 — **The toolbar centres its controls over the view grid, not the window** — a
  three-column grid whose outer columns are the sidebars' widths (18 rem / 20 rem, 1.5 rem when
  collapsed), read from the store, so the cluster sits over the panes and follows a collapse.
- 2026-08-29 — **`is_label` needs a piecewise-constancy clause above 255 distinct values** — a
  non-negative 16-bit MRI satisfies "integral ∧ min ≥ 0 ∧ ≤ 4096 unique" verbatim: AMOS22
  `amos_0584_mri.nii.gz` (int16, 1014 grey levels in 0…1027) loaded as a 1014-label atlas and was
  painted with a label palette. Above 255 distinct values the rule now also asks that ≥ 50 % of
  adjacent same-row sample pairs (excluding background–background) be equal — 0.11 for that MRI,
  > 0.9 for every atlas in `data/`. Below 256 the old rule stands untouched, so `vol_u8.nii`'s
  frozen `is_label` and `gpu_payload` expectations do not move, and `labeling.nii.gz` (57 values)
  never reaches the new clause.
- 2026-08-27 — Hardware `gl_ClipDistance` (`WEBGL_clip_cull_distance`) primary, `discard` shader as a *tested*
  fallback — 6-plane discard 2.89 ms vs `gl_ClipDistance` 2.07 ms `[M2Max]`; discard defeats early-Z on TBDR and
  the cost compounds across the transparent and pick passes. Programs are specialised per active plane count:
  each clip distance costs a **full varying vector** on ANGLE Metal (`MAX_VARYING_VECTORS = 30`; user varyings
  linkable alongside clip 0/1/2/4/6/8 = 30/29/28/26/24/22 `[M2Max]`), so a blanket `[6]` burns 20 % of the budget
  forever. `gl_CullDistance` is **forbidden** and lint-checked: `MAX_CULL_DISTANCES_WEBGL` is 0 on ANGLE Metal
  `[M2Max]` but 8 on headless SwiftShader `[SwS]`, so CI would not catch misuse.
- 2026-08-27 — When drawing plane *i*'s caps, disable `CLIP_DISTANCE(i)` for that draw — cap vertices lie exactly
  on the plane, and `gl_ClipDistance == 0.0` keeps the primitive (16384/16384 px) while `−1e-7` deletes it
  entirely (0/16384 px) `[M2Max]`; CPU f32 interpolation vs vertex-shader recomputation straddles zero per vertex.
- 2026-08-27 — One draw call per (volume layer, slice plane), all layers of a plane sharing the **plane's** quad
  geometry and vertex shader — ESSL 3.00 forbids indexing a sampler array with anything but a constant expression
  ("`'[' : array index for samplers must be constant integral expressions`" for a loop counter, a uniform int, and
  a loop over `sampler3D u[8]` `[M2Max]`); layers need heterogeneous sampler types and per-layer filtering;
  `MAX_TEXTURE_IMAGE_UNITS = 16` caps single-pass at ~14 layers; perf is a wash (1.10 ms single-pass vs 1.04 ms
  three draws). Shared plane geometry is also what makes overlay depth bit-identical — per-volume-extent quads
  dropped 1.6 %–11.8 % of overlay pixels under LEQUAL `[M2Max]`. Single-pass N-layer shader and per-volume quads —
  rejected.
- 2026-08-27 — No reverse-Z, no `EXT_clip_control`; standard −1..1 depth with `near` tied to scene radius —
  reverse-Z + `ZERO_TO_ONE` turns the coplanar slice-layer case from 4.4 % dropout into 98.9 % `[M2Max]`, and
  buys nothing at mm scale (100 % resolution at 0.02 mm standard). `EXT_clip_control` is present on macOS/ANGLE
  but must not be assumed on Linux/Mesa. Reverse-Z — rejected.
- 2026-08-27 — **Label-outline sampling stays screen-relative** (`texcoord ± 0.5·outlineWidthPx·(inverseAffine·
  dFdx(world))/dims`, 4 taps) — the review's "outlines break at both zoom extremes" was **refuted** by simulation
  on `labeling.nii.gz` and `tissue_labeling_upsampled.nii.gz`: at 0.05 mm/px the outline is 1.00 px thick with
  100 % boundary coverage, and across 0.05 → 10 mm/px **0 of 12,663 / 38,744 / 46,602 / 19,332 / 7,099 / 1,706 /
  554** fill-boundary pixels were uncovered. The proposed voxel-space step gives a 12.87 px band over 42.3 % of
  the viewport at 0.05 mm/px — a 13× regression — and cannot recover a distance from 4 binary taps. Screen-relative
  taps also keep the width constant on `showIn3D` planes under perspective. 8 taps buy nothing (2.00/2.69 px vs
  2.00/2.76 px) at +12 % composite cost. The genuine issue — nearest label sampling losing thin structure under
  minification (3 of 28 labels never sampled at 1 mm/px; 6 of 27 at 10 mm/px) — is a **sampler** item in Phase 3,
  affecting `fill` and `outline` identically. Locked by a three-zoom golden asserting thickness ∈ [0.8, 2.9] px.
- 2026-08-27 — Pick target is single-sample `R32UI` + `DEPTH_COMPONENT24` at the colour target's device-pixel
  size, id = `(layerIndex+1)<<25 | kindBit<<24 | gmshElementNumber`, 0 = miss, depth in a **second** `R32UI`
  attachment as `floatBitsToUint(gl_FragCoord.z)` — WebGL2 cannot `readPixels` a depth attachment, and there is
  no `gl_PrimitiveID`, so element ids come from a per-vertex attribute. Two R32UI attachments over one RGBA32UI:
  **37.3 MB vs 74.6 MB** at 2880×1620 (the design uses *two*, so the honest comparison is 2 × 18.66, not 19),
  0.031 ms vs 0.043 ms 1×1 readback `[M2Max]`. `RED_INTEGER`/`UNSIGNED_INT` is the implementation-defined read
  format on ANGLE/Metal **and** SwiftShader, with `RGBA_INTEGER` spec-guaranteed as the fallback (verified to
  work on an R32UI target, returning `(value,0,0,1)`). `kindBit` sources `PickResult.elementKind`, which
  otherwise had no producer. The 24-bit element field is budgeted against the **combined** tri+tet Gmsh sequence
  — `ernie-seeg.msh` reaches 15,787,627 `[DATA]`, 94 % of the cap — so the per-tag fallback triggers on
  `maxGmshElementNumber > 0x00FFFFFF`, never on a tet count. An `RGBA32F` world-position MRT — rejected (a full-size
  float attachment and an extension dependency for no accuracy gain: window-z reconstructs to ~0.008 mm).
  2D views pick on the CPU (ray ∩ plane), never on the GPU.
- 2026-08-27 — Transparency v1 is a scene-wide two-phase split (2a back faces sorted by far extent, 2b front faces
  sorted by near extent), not a per-object two-pass — per-object ordering renders outer-back, outer-front,
  inner-back, inner-front, still wrong for nested shells. Exact for scalp/skull/CSF/blood (median 2 crossings),
  partial for GM/WM (4–6 median, 8–10 p90) `[M2Max]`. `backfaceCull: boolean` → `faceMode: 'cull' | 'both'`;
  ordering is global, so no per-layer `'twoPassSorted'`. Caps follow their owning layer's pass and opacity.
- 2026-08-27 — Phase-3 transparency upgrade is **dual depth peeling**, not WBOIT — 6 peels covers the measured p90
  depth complexity exactly, WebGL2 has core occlusion queries for adaptive early-out, and 6 × 413 k tris ≈ 2.5 M
  tris/frame fits the 8 ms budget. WBOIT is depth-weighted and washes out exactly the high-contrast layered case
  this app shows; if kept as a >8-layer fallback its weight must be re-parameterised to scene bounds.
- 2026-08-27 — Masked barycentric wireframe is the single edge mechanism for surfaces **and** caps; a 3-bit
  `edgeMask` per triangle suppresses the artificial diagonal of every 2-2 tet cut (17,983 quad caps in ernie's
  mid-axial cut) — the exact artefact Gmsh does not have. `Cut.edge_segments` is re-scoped to the 2D overlay.
  Unmasked draws disable the attribute and supply a constant, so the common case costs zero memory.
- 2026-08-27 — `gl.lineWidth()` is a no-op (`ALIASED_LINE_WIDTH_RANGE = [1,1]` `[M2Max]`): every line-geometry
  `*WidthPx` knob is instanced screen-space quad expansion.
- 2026-08-27 — AA: canvas `antialias:true` in v1 (yields `SAMPLES = 4` with no FBO chain), 2D views single-sample,
  `Framebuffer.samples` carried from day one. `MAX_SAMPLES = 4`; integer formats support **zero** sample counts;
  `blitFramebuffer` cannot resolve and rescale in one call `[M2Max]`. MSAA is coverage-only — GLSL ES 3.00 has no
  per-sample shading (`sample in` is a reserved word, `gl_SampleID` undeclared `[M2Max]`) — so wireframe,
  outlines and threshold edges each need analytic `fwidth`-based AA, and Phase-3 jittered accumulation is the
  only fix for shading aliasing.
- 2026-08-27 — Frame pump: `requestRender()` sets dirty bits, one rAF drains them, ≤ 1 render per view per frame;
  budget ≤ 8 ms at 60 Hz / ≤ 5 ms at 120 Hz; `interacting` quality split with automatic degradation surfaced in
  the status bar; `whenSettled()` is a required test hook. **Sampled-value knobs (nearest vs linear) are
  forbidden in the fallback set** — degrade resolution, never the numbers a clinician reads.
- 2026-08-27 — `SliceView { id, mode, normal, up, camera, layerVisibility }` with the plane **derived** from the
  cursor (`offset = −dot(normal, cursor)`), never stored; `Scene.slices` independent of `layout`; oblique is in
  the model from Phase 1 — §3 claimed oblique support that `ViewLayout` could not express, and Phase 2's own
  `cut`/`contours` ops need a per-view `Plane` crossing the wasm boundary anyway. No separate 2D camera roll
  (in-plane rotation is `up` about `normal`; a roll would be a second source of truth). Slice stepping is defined
  once along the normal with a snap to the nearest voxel plane.
- 2026-08-27 — "Ships Chromium ⇒ identical WebGL2" corrected to "identical *semantics*, not identical GPU
  availability" — Chromium M137 removed the automatic SwiftShader WebGL fallback, so a blocklisted driver returns
  a null WebGL2 context. Electron floor pinned at **≥ 42**: Electron supports only the latest three majors
  (42/43/44 as of 2026-08-25), so 38.2 would start the project on an unsupported branch with no security
  backports. Wayland-native-by-default and the removal of `ELECTRON_OZONE_PLATFORM_HINT` landed in 38 and are
  inherited — they are not what sets the floor. Main process appends `enable-unsafe-swiftshader` so a driverless Linux box degrades to
  slow-but-working, and `enable-webgl-developer-extensions` so `EXT_disjoint_timer_query_webgl2` is a live path;
  the JIT-in-GPU-process trade is accepted. `getContext('webgl2') === null` gets a real error screen.

### UX
- 2026-08-27 — Orientation letters, corner info and a persistent RAD/NEU badge are Phase 1 and appear in every
  golden — a global radiological toggle with no on-screen indication is the one viewer bug class that produces
  wrong-hemisphere conclusions. Handedness is pinned: `right = cross(up, normal)`, and `radiological` negates
  `right` only.
- 2026-08-27 — `activeLayerId` in `Scene`; window/level binds to the active layer (falling back to the topmost
  non-label volume), with `[`/`]`, `v`, `Shift+drag`, `Ctrl+↑/↓`. "The top volume layer" was unaddressable.
- 2026-08-27 — Shared `Scale` model (`linear | heat{min,mid,max,truncate,inverse,negative}`) across volume, mesh
  and iso layers, baked into the LUT on the CPU so the shader is unchanged; `tagStyle` replaces `tagVisibility`;
  `colorMode:'label'` for `.annot`/`.label.gii`; colour bars and the histogram widget move to Phase 2 — every
  screenshot taken before colour bars exist is scientifically unusable.
- 2026-08-27 — `Scene` (runtime, holds TypedArrays/GL/worker handles) is separated from `ViewSpec` (persisted,
  `version: 1`, datasets by relative path + fingerprint) — §4 claimed JSON-serialisability for a graph containing
  a `WebGLTexture`. GL objects move to an engine-private `GpuResources` map keyed by `DatasetId`.
- 2026-08-27 — Drag-and-drop uses `webUtils.getPathForFile` via the preload, with a `File`-bytes fallback —
  `File.path` no longer exists in modern Electron. Both paths are exercised by a Phase-0 E2E.

### Delivery
- 2026-08-27 — `quick-xml` + `base64` + `flate2` (`rust_backend`) for GIfTI — `GZipBase64Binary` is a **zlib**
  stream (`ZlibDecoder`, not `GzDecoder`); `ExternalFileBinary` is `Unsupported` in v1 because the byte-slice
  signature has no sibling-file access.
- 2026-08-27 — Two-file `ni1` (`.hdr`/`.img`) NIfTI is `Unsupported` in v1, by explicit message; int64/uint64
  (1024/1280) and complex are rejected by name, not by falling through.
- 2026-08-27 — Determinism is scoped: geometry outputs are byte-identical native-vs-wasm because they use only
  `+ − × ÷ sqrt` and integer ops; transcendentals diverge (wasm gets `libm`/compiler-builtins) and any function
  using one is marked non-portable and excluded from cross-build goldens. Sampled histograms — rejected;
  percentiles come from an exact 65536-bin pass.
- 2026-08-27 — `packages/wasm` is a hand-written package wrapping the git-ignored `pkg/`; wasm-pack names
  `pkg/package.json` after the crate and drops a `*` `.gitignore` into it, so `pkg` cannot be the workspace
  package. `wasm-bindgen` pinned `=0.2.127`, wasm-pack pinned in `scripts/build-wasm.sh`, a `pkg/tvx_wasm.d.ts`
  stub committed so `tsc` works before the first wasm build.
- 2026-08-27 — Verification is analytic-first: an `expectPixel` assertion computed from first principles **plus**
  a golden, goldens captured only on headless SwiftShader with `aa:'off'` at DPR 1 and compared with
  `maxDiffPixelRatio ≤ 0.002` / `threshold 0.15`, `ubuntu-24.04` authoritative. Playwright's headless Chromium on
  macOS uses ANGLE/Metal regardless of args, so macOS goldens are hardware goldens and cannot be the authority;
  a GPU-less ubuntu runner needs `--enable-unsafe-swiftshader` post-M137. "swiftshader ok" — deleted.
- 2026-08-27 — CI/packaging matrix is explicit: `test` on ubuntu-24.04 (golden authority) + macos-latest;
  `package` on macos-latest (arm64 `.dmg`), macos-26-intel (x64 `.dmg`), ubuntu-24.04 (`.AppImage` + `.deb`).
  **Superseded 2026-08-28**: the macos-26-intel leg is gone. It has no Metal device and macOS offers no software
  fallback (ANGLE allows only `metal`/`swiftshader` there, and SwiftShader's Vulkan backend does not initialise),
  so it built the x64 slice and then failed its smoke test. macos-latest already builds both slices and now
  smoke-tests both (`--all`, x64 under Rosetta); the Linux leg renders with `--software-gl`.
  **Linux artefacts are never built on macOS.** Every package job ends with an artefact smoke test.
- 2026-08-27 — macOS builds are **unsigned for v1** — Sequoia removed the Control-click Gatekeeper bypass, so a
  downloaded unsigned `.dmg` shows a hard "cannot be opened" dialog and the user must use System Settings →
  Privacy & Security → Open Anyway; `USER_GUIDE.md` carries that walkthrough plus
  `xattr -dr com.apple.quarantine /Applications/Tetravox.app`. Auto-update is therefore out of scope. Developer ID
  + notarisation is a documented switch (`APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` +
  `notarize: true`). Ad-hoc signing (`identity: "-"`) — rejected: it only runs on the build machine and has
  known electron-builder regressions. `electron-builder` is pinned to an exact patch.
  **Amended 2026-08-28**: the switch is now built and conditional rather than documented-only.
  `electron-builder.yml` describes the signed build (hardened runtime, entitlements, `notarize: true`, no
  `identity` key so `CSC_LINK` is discovered) and `scripts/electron-builder.sh` — the single entry point for
  `pnpm package` and both workflows — falls back to an unsigned build when `CSC_LINK` is empty
  (`CSC_IDENTITY_AUTO_DISCOVERY=false` plus `--config.mac.hardenedRuntime=false --config.mac.notarize=false`),
  because electron-builder ad-hoc-signs arm64 regardless and ad-hoc + hardened runtime is killed at launch.
  Releases stay unsigned until the four secrets exist (docs/RELEASING.md §4).
- 2026-08-27 — Dependency freeze at the end of Phase 0 with both lockfiles committed; `pnpm-lock.yaml` and
  `Cargo.lock` are never merged (take `main`, regenerate). pnpm 10 ignores dependency build scripts, so the root
  carries `"pnpm": {"onlyBuiltDependencies": ["esbuild","electron"]}`. Electron **38–41** fetch the ~100 MB
  binary from a `postinstall` — which is exactly what that setting un-skips; from **42**, the pinned floor,
  there is no `postinstall` and the binary is fetched on first launch instead (`npm view electron@<v> scripts`,
  checked 2026-08-27). CI warms it explicitly either way. Gate: a clean clone with an empty store reaches `pnpm e2e` green.
- 2026-08-27 — Gmsh 4.1 support has no local reference implementation (SimNIBS refuses v4) and no sample file;
  its fixtures are generated with `~/Applications/SimNIBS-4.6/bin/gmsh`. SimNIBS's own `mesh_io.py` element-block
  skip arithmetic is wrong (hard-codes 2 tags into a 3) and must not be copied.

## 2026-08-27 — contract v2 consistency pass (two independent contract reviews)

Two reviewers checked v2 for internal consistency and buildability. Every finding was verified against the docs
and, where it named a number, against the reference dataset. The entries above were **corrected in place** where
they carried a wrong number (the 290.7 ms cut baseline, the R32UI pick cost, the R16F rationale, the Electron
floor and its `postinstall`, "transferred copy") because those were transcription errors, not reversed decisions.
The decisions below are new.

- 2026-08-27 — **Cancellation is `worker.terminate()`; no wasm export takes an abort argument.** Recorded in full
  under "Process, memory, loading" above. This is the one finding that made a frozen signature unbuildable rather
  than merely ambiguous.
- 2026-08-27 — **New op `volumeFrame` (17 ops, not 16), export `volume_frame`.** `loadVolume` returned one
  `gpuBytes` blob and one `stats` with no volume index, and `Volume::{stats, label_index, gpu_payload}` had no
  export — so no 4D index but 0 could ever be displayed, while §1 puts 4D index picking in scope, §7.5 binds
  `,`/`.` to it and ROADMAP Phase 2 ships a spinner. `VolumeMeta.stats`/`gpu` are now explicitly volume 0's;
  everything per-index comes from `volumeFrame`.
- 2026-08-27 — **The isolation criteria have one wire format, pinned by serde attributes in §6.3 and a worked
  JSON example in §6.5.1.** Bulk arrays never go through `JSON.stringify` (a `Uint32Array` stringifies to
  `{"0":…}`): `labels` is a plain `number[]`, and the label volume's samples travel as `mesh_isolate`'s separate
  `label_volume: Option<Vec<u8>>` argument, described by `dtype`/`dims`/`worldToVoxel`/`volumeIndex` in the JSON.
  `#[serde(rename_all = "camelCase")]` + `#[serde(rename = "box")]` + lowercase enum tags make the Rust struct
  match §6.5.1's `IsolateCriteriaT` name for name.
- 2026-08-27 — **`CutOut` is one multi-plane arena with a `plane_offsets` table, carries `edge_segments` and
  `boundary_segments`, and has a `#[wasm_bindgen(constructor)]` with `pub` fields.** `OpResult['cut']` is a
  discriminated union `{mode:'buffers', cuts} | {mode:'recycled', truncated, counts}` with an explicit overflow
  protocol. The previous shape could not express what §6.4 said it returned (counts, against a `CutPayload[]`
  type), had no way to share one buffer set between up to 6 planes, silently dropped the 2D overlay arrays, and
  had no JS constructor for the worker to build one with.
- 2026-08-27 — **Sidecars are named by role, not ordered.** `LoadSource.sidecars: { lut?, opt? }` on all three
  variants; `load_volume` gains `lut_bytes`, `load_mesh` gains `lut_bytes` alongside `opt_bytes`. Without this
  `VolumeMeta.labelTable`, `MeshMeta.tags[].name/color` and `MeshMeta.labelTables` had no producer, and the
  worker could not tell a `_LUT.txt` from a `.msh.opt` in a positional `sidecarUrls: string[]`.
- 2026-08-27 — **`LoadSource` gains a `{kind:'file'; file: File}` variant** and §8's drop fallback names it.
  A `File` is structured-cloneable, so the renderer posts it for free; the previous text routed the fallback
  through `kind:'bytes'`, which forces `await file.arrayBuffer()` — a 492 MB allocation on the very thread §5
  rule 3 and AGENTS rule 7 forbid from seeing file bytes.
- 2026-08-27 — **Colours are 0..1 floats everywhere in §4, `[u8;4]`/0..255 everywhere in Rust and on the wire,
  with exactly one conversion point** (`packages/engine/src/scene/fromMeta.ts`). The range was stated once, on
  `LabelEntry`, and nowhere else; §11's "the cap pixel is exactly the tag colour" is only an assertion if both
  sides agree.
- 2026-08-27 — **`Threshold.softBins` renamed `softEdge`**, defined once as "width of the alpha ramp as a
  fraction of `hi - lo`; 0 = hard discard", quoted verbatim in §7.0.5 and §7.3. The old name and its three
  incompatible glosses (fraction of `[lo,hi]`, a count of bins, a fraction of one histogram bin) would have
  produced three different widths in a golden that measures exactly that edge.
- 2026-08-27 — **`gmsh_elm_numbers` is `None` exactly when the file numbers elements `1..N` tris-first**, and the
  Gmsh number is then reconstructed as `i+1` / `n_tris + tet_perm[j] + 1`. Verified on all five reference `.msh`
  files plus `ernie_TDCS_1_scalar.msh` `[DATA]`: every one is contiguous with the tri block first. This both
  defines what `owner_elm` holds for STL/PLY/OBJ/GIfTI (which have no element numbers at all) and saves 47.2 MB
  on ernie / 126.3 MB on `ernie-seeg`. Numbers above `u32::MAX` are `Error::Unsupported`, never truncated.
- 2026-08-27 — **`locate_point` returns a whole `ProbeHit`** (Gmsh number, internal tet index, tag, every node
  and element field value), not an `Option<u32>`. The `locate` op promised the fields and no function produced
  them; splitting the gather across two ops would double the ≤ 50 ms hover budget.
- 2026-08-27 — **`MeshDataset.transform` is a user-editable *additional* transform, always identity on load**;
  what the loader baked into the node coordinates is reported separately as `appliedTransform`, with
  `dataSpace`/`transformedSpace` alongside. Node coordinates handed to the engine are always world mm.
- 2026-08-27 — **`generation` is a per-handle counter incremented on every successful `isolate`**, stamped into
  `MeshGeometry.cacheKey`; a `maskId` from an older generation is `Error::Parse`. It appeared in the `isolate`
  result and the mask lifecycle rule with no definition, and the cache key did not include it.
- 2026-08-27 — **`mesh_surface`, `mesh_boundary` and `mesh_isolate` take `on_progress`** (their §6.3 functions
  always took a `ProgressSink`, §9.1 row 16 requires progress, and `isolate` now takes one too).
- 2026-08-27 — **`[TARGET]` provenance tag added**, and §9's heading no longer claims "measured, not asserted"
  for rows that were never timed. `scripts/refvalues/*.py` emit byte counts and field statistics, never a wall
  clock, so `[DATA]` on a latency row was misleading. Phase 3's gate is now "every `[TARGET]` replaced".
- 2026-08-27 — **§9.2 is budgeted per path, not by one multiple**: load path < 2 × file size (every reference
  mesh lands at 1.5–1.9 ×), `buildTopology` path < 3.2 × (1.6–3.2 ×). The flat "< 2 × file size" rule was
  violated by every row underneath it, and the SEEG "must stay < 1.5 GB" bar was breachable by clicking a clip
  plane — recomputed, topology on `ernie-seeg.msh` peaks at ≈ 1.56 GB, which is fine against the 4032 MiB
  ceiling but not against a flat 1.5 GB. Component sizes re-derived: retained `Mesh` for ernie is **149.1 MB**
  (the old 130.3 MB omitted `tet_perm`, which is unconditional).
- 2026-08-27 — **§9.1 row 17 split into the `isolate` predicate (< 100 ms) and the rebuild that follows it**
  (`extract_boundary` + de-index, budgeted consistently with row 19). Isolating ernie's GM leaves exactly
  1,340,029 tets `[DATA]` — precisely row 19's workload — so a 300 ms bar covering "re-extraction plus
  de-indexing" was 5× tighter than row 19 for strictly more work.
- 2026-08-27 — **`EngineOptions.forceCaps`** (a capability-removing test axis, like `forceDiscardClip`) and the
  §7.1 SwiftShader capability table. The golden authority has **no `EXT_texture_norm16`** `[SwS]`, so every
  golden pins the R32F branch of the §6.1 ladder while the shipping renderer uses R16 — the primary format path
  is untestable by golden and is covered by paired analytic pixel tests instead.
- 2026-08-27 — **`ernie_TDCS_1_scalar.msh` (420,249,153 B) added to AGENTS.md, `scripts/refvalues/`, §7.6 and
  §9.** It is the largest non-SEEG mesh in the dataset, the only reference file with a vector field, and hence
  the only test file for `GlyphSpec`, `component: 0|1|2` and the electrode/gel palette — and it was listed
  nowhere.
- 2026-08-27 — **Phase boundaries corrected in ROADMAP**: Phase 1 owns a minimum §7.3 slice shader and a minimum
  §7.4 mesh shader (its own gates need them, and no other agent may write into `packages/engine/src`); Phase 1
  owns the whole of `tvx-geom` including `elm_to_node`, `node_to_elm`, `marching_cubes` and `marching_tets`
  (AGENTS rule 3 is one agent per crate); the two §11 tests that need Phase-2 rendering (mesh contours on the
  oblique golden, `showIn3D` overlay compositing) are split into Phase-1 and Phase-2 variants; and Phase 0's
  packaging gate is narrowed to the host platform's artefact, with the cross-platform matrix moved to Phase 3,
  since `pnpm package` cannot build a Linux artefact on macOS.

## 2026-08-27 — Phase 0 stage 1 (the spine): scaffold deviations

- 2026-08-27 — **React 19, not React 18** (§1's UI row edited in the same commit) — 18 is off the current
  support line and every other pin here is current; the UI is chrome only (§1), so the version carries no
  rendering risk — staying on 18 rejected as starting the project on an old branch.
- 2026-08-27 — **TypeScript pinned `~5.9`, not 7** — TypeScript 7 is the new Go-based compiler and
  `typescript-eslint` 8.68.0 peers `typescript >=4.8.4 <6.1.0`, so `pnpm lint` cannot run against it today.
  Revisit when typescript-eslint widens; §12.3's `typescript` row records the constraint.
- 2026-08-27 — **vite `^7.3.6`, not 8** — `electron-vite` 5.0.0 peers `vite ^5 || ^6 || ^7`. `vitest` 4.1.11
  peers `^6 || ^7 || ^8` and `@vitejs/plugin-react` 5.2.0 peers `^4.2 || ^5 || ^6 || ^7 || ^8`, so vite 7 is
  the only version all three accept. Vite 8 waits on electron-vite.
- 2026-08-27 — **`@tailwindcss/vite` added to §12.3's `tailwindcss` row** — Tailwind 4 ships its own Vite
  plugin and no longer needs a PostCSS pipeline; `postcss`/`autoprefixer` stay declared as §12.3 lists them,
  so a Phase-1 agent that wants them does not have to touch the frozen lockfile.
- 2026-08-27 — **`electron` is declared at the repo root as well as in `packages/app`** — AGENTS and §12.2
  both spell the cold-machine warm-up as `pnpm exec electron --version`, and `pnpm exec` at the root only
  sees root `node_modules/.bin`. Same `^44.0.0` range on both sides, so pnpm resolves one copy.
  Verified on this machine: `pnpm install` does **not** fetch the binary (electron ≥ 42 has no
  `postinstall`, §12.2) and the first `pnpm exec electron --version` downloads it and prints `v44.0.0`.
- 2026-08-27 — **`tvx_core::Aabb` derives `serde::Deserialize`** (adding `serde` to `tvx-core`'s deps) —
  §6.3's `IsolateCriteria.box` is an `Option<Aabb>` deserialised straight from the §6.5.1 wire, which is
  impossible without it. Signature unchanged; §6.0 enumerates no derives.
- 2026-08-27 — **`packages/app` ships as a placeholder `package.json` with no `src/` and no `typecheck`
  script** — its dependency set is fixed now so the lockfile is frozen (§12.3), but stage 2 owns the
  electron-vite layout and adds the scripts with it. `pnpm -r --if-present` therefore skips it.
- 2026-08-27 — **The §7.1 `gl_CullDistance` prohibition is enforced as an ESLint `no-restricted-syntax`
  rule** over identifiers, string literals and template chunks in `packages/**` — the identifier appears in
  shader source strings, not just in TS code, and `MAX_CULL_DISTANCES_WEBGL` is 8 under the SwiftShader
  golden authority against 0 on ANGLE/Metal, so without the string cases CI would pass while every real Mac
  failed.
- 2026-08-27 — **`docs/`, `AGENTS.md` and `scripts/refvalues/` are in `.prettierignore`** — the contract and
  its measured reference values are hand-formatted, and a reflow would rewrite 1,446 lines of
  `ARCHITECTURE.md` and re-key the refvalue JSON for no gain.

## 2026-08-27 — Phase 0 stage 2 (fixtures): generation and ground-truth deviations

- 2026-08-27 — **`testdata/manifest.json`, not `testdata/expected.json`** (§2's tree and §11's "Fixture
  expectations" paragraph edited in the same commit, plus the matching lines in `docs/ROADMAP.md` and
  `AGENTS.md`) — the file carries provenance, reader-limitation notes and a `notGenerated` section
  alongside the expectations, so "manifest" is what it is. One name, changed once, before anything
  reads it.
- 2026-08-27 — **The manifest's ground truth comes from three independent readers, and the script says
  which produced each number.** nibabel reads the NIfTI / GIfTI / FreeSurfer fixtures;
  `simnibs.mesh_io.read_msh` reads the Gmsh v2.2 files; the Gmsh 4.14 Python API (shipped inside
  `simnibs_python`) reads the v4.1 files, the non-contiguous-numbering file and STL/PLY/OBJ. Where two
  readers can see the same file they both do and the manifest carries both, and each v4.1 file is
  additionally converted back to v2.2 by Gmsh and re-read by SimNIBS
  (`roundTripToV22ReadBySimnibs`). `scripts/gen-fixtures.py` therefore re-executes **itself** under
  `$TETRAVOX_SIMNIBS_PYTHON` (default `~/Applications/SimNIBS-4.6/bin/simnibs_python`) for the mesh
  half; the fixture-*writing* half still needs nothing but python3 + numpy + nibabel.
- 2026-08-27 — **Gmsh 4.1 fixtures are converted by Gmsh, as §6.2 already anticipated** — there is no
  other local v4.1 implementation and SimNIBS refuses v4. Regenerating them needs `simnibs_python`;
  the committed files do not.
- 2026-08-27 — **No `>= 2**21`-node mesh is committed** for §11's face-key-width test. 2,097,152 nodes
  is ~25 MB of coordinates and ~100 MB of tets against a 2 MB fixture budget (§2). Instead
  `crates/tvx-geom/tests/fixtures.rs::big_node_count_mesh()` builds one in memory at test time, and
  the real-data half of that test uses `m2m_ernie/ernie_seeg.msh` (2,301,899 nodes = 22 bits) as
  AGENTS.md already specifies. The manifest's `notGenerated` section records this, and a live test
  asserts the note is still there.
- 2026-08-27 — **`mesh_v2_binary.msh` follows SimNIBS's binary dialect, `mesh_v2_binary_gmsh.msh`
  follows Gmsh's, and both are committed.** SimNIBS's writer emits **no** newline before `$EndNodes`,
  `$EndElements`, `$EndNodeData` or `$EndElementData`; Gmsh's emits one, and SimNIBS's own reader
  rejects its data sections for exactly that reason. Every reference `.msh` in the dataset is the
  first dialect, so the reader must accept the second without being written against it. §6.2's
  normative layout is unchanged — this is whitespace either side of the section terminator.
- 2026-08-27 — **Gmsh's PLY reader truncates n-gons**, keeping only the first three indices of a quad,
  so it is not usable as ground truth for `patch_quad_ascii.ply`. That entry carries a `readerNote`
  and an `expectedFromEquivalentObj` block pointing at `patch_quad.obj`, which holds the same 16
  vertices and 9 quads and which Gmsh reads correctly (element type 3). The n-gon /
  `tri_edge_mask` expectation is therefore anchored on the OBJ.
- 2026-08-27 — **STL's node count is reader policy, and the manifest records both answers.** STL has
  no vertex table; Gmsh welds coincident vertices (`weldedNodes` = 16), a non-welding reader keeps 3
  per facet (`unweldedVertices` = 54). §6.2 does not choose, so the test accepts either and pins the
  triangle count and the bounding box instead.
- 2026-08-27 — **`.msh.opt` and the `_LUT.txt` sidecars are ground-truthed by authoring, not by a
  reader** (`"groundTruth": "authored"` in the manifest's `sidecars` section) — no third-party parser
  yields §6.2's `MshOptions` or §6.0's `LabelTable`. Gmsh is still used to prove the `.msh.opt`
  *parses* and to read back its option values (`mshOptParsedByGmsh`), and the file is written in
  SimNIBS's real syntax, `Physical Volume (" GM",2) = { 2 };` and `Hide "*"` / `Show {...}` included,
  copied from `m2m_ernie/ernie.msh.opt`.
- 2026-08-27 — **`serde_json` added as a dev-dependency of `tvx-core`, `tvx-nifti` and `tvx-mesh-io`**,
  and `[[bench]]` sections added to `tvx-nifti`, `tvx-mesh-io` and `tvx-geom`. `serde_json` is already
  in §12.3's frozen set and already in `Cargo.lock`, so neither lockfile moved; the integration tests
  need it to read `manifest.json` and the criterion targets need `harness = false`.
- 2026-08-27 — **Bench routine bodies are no-ops with a `// PHASE 1:` marker.** `cargo test --benches`
  runs every `harness = false` target once, so a real call into an `unimplemented!()` stub would turn
  the workspace red today. The setup around each routine (fixture loading, the `TETRAVOX_TESTDATA`
  skip, the ernie rows §6.2 and §6.3 state budgets for) is real.
- 2026-08-27 — **`testdata/` added to `.prettierignore`.** `manifest.json` is generated with a fixed
  1-space indent and sorted keys so regenerations diff cleanly; a Prettier reflow would make every
  rerun look like a content change.
## 2026-08-27 — Phase 0 stage 2: the Electron shell and the gate demo (`packages/app`)

- 2026-08-27 — **§6.4 gains three Phase-0 liveness exports: `tvx_version()`, `tvx_ping(x)`,
  `tvx_ping_bytes(bytes)`** (frozen surface changed, §6.4 edited in the same commit) — ROADMAP Phase-0 gate 2
  wants a packaged artefact whose triangle colour came out of a real WASM call, and every §6.4 export is an
  `unimplemented!()` stub until Phase 1, so there was nothing callable. `tvx_ping` is the murmur3 32-bit
  finalizer over `x ^ 0x9E3779B9`: pure, and cheap to transcribe into JS with `Math.imul`, so the e2e computes
  the expected pixel **from the algorithm** instead of from a previous run (§11 rule 0). `tvx_ping_bytes` folds
  it over a `Vec<u8>` so gate 3's "the worker hands the bytes to WASM" is a real call over the real bytes.
  Reference values, pinned by `cargo test -p tvx-wasm`: `tvx_ping(0x54565830) = 0x58E5D634` (⇒ `#e5d634`),
  `tvx_ping_bytes(0x00..=0xFF) = 0xFEC415B3`. Alternative rejected: giving one real export a Phase-0 body —
  that hands a Phase-1 crate owner a half-implemented function to unpick.
- 2026-08-27 — **§5 gains rule 9: `tetravox://file/` reads only user-named paths** (§5 edited in the same
  commit) — `supportFetchAPI` on a privileged scheme makes `tetravox://file/<path>` reachable from every module
  Worker under the origin, i.e. an arbitrary-file-read primitive for anything that gets script into the
  renderer. Main keeps a resolved, symlink-flattened allow-list fed only by the Open dialog, a drop,
  `open-file` and CLI argv, and answers 403 otherwise (asserted by an e2e that fetches `/etc/hosts`). The
  contract asked for "a streaming Response over the disk" without saying who may ask.
- 2026-08-27 — **The renderer is loaded from `tetravox://app/index.html` in the packaged app and in
  `electron .`; only `electron-vite dev` uses the dev-server URL** — HMR needs the http origin, and
  `TETRAVOX_FORCE_PROTOCOL=1` forces the scheme there too. Both e2e projects (`dev` = the electron-vite build
  run by the `electron` binary, `packaged` = the `.app`) therefore assert `location.protocol === 'tetravox:'`.
- 2026-08-27 — **`BrowserWindow` uses `sandbox: false`** with `contextIsolation: true` and
  `nodeIntegration: false` — the package is `"type": "module"`, so electron-vite emits an ESM preload
  (`out/preload/index.mjs`), and Electron refuses an ESM preload in a sandboxed renderer. Rejected: forcing the
  preload to CJS, which fights the module type for a bridge that exposes no filesystem and no bytes anyway
  (§5 rule 3).
- 2026-08-27 — **The wasm streaming path is *observed*, not assumed** — wasm-pack's `--target web` glue calls
  `WebAssembly.instantiateStreaming` and falls back to `arrayBuffer()` on a wrong MIME type **without
  failing**, so a broken `protocol.handle` would look identical. The Phase-0 worker wraps
  `instantiateStreaming` to record the `content-type` it saw and whether it ran, and the e2e asserts both
  (`application/wasm`, `streamed === true`).
- 2026-08-27 — **The e2e launches Electron with `--force-color-profile=srgb --force-device-scale-factor=1`** —
  in the spirit of §11's golden launch args. Measured on this M2 Max: without the colour-profile switch the
  compositor colour-manages into the display profile and a `#e5d634` triangle screenshots as `#e3d756`, a
  34-count error in blue that would need a tolerance wide enough to stop meaning anything. `readPixels` is
  unaffected either way; the switch is what lets the *screenshot* leg assert the same bytes exactly.
- 2026-08-27 — **The e2e decodes PNGs with ~40 lines of `node:zlib`, not an image dependency** — 8-bit
  non-interlaced RGB/RGBA is all `page.screenshot()` emits, and the lockfile is frozen (§12.3): adding
  `pngjs`/`pixelmatch` is a coordinated change, and Phase 1 does not need one.
- 2026-08-27 — **electron-builder: `files` excludes `node_modules/**`** — electron-vite bundles main, preload
  and renderer, so nothing is `require`d at runtime, and excluding them keeps electron-builder from walking
  pnpm's symlink farm into the asar. `identity: null` (unsigned v1, §12.2), `npmRebuild: false`, and the mac
  target is `dmg`/`arm64` only; the `linux` block declares `AppImage` + `deb` but is only ever built on Linux
  (§12.1). `gatekeeperAssert` is **not** a valid key in electron-builder 26.15.3 — it fails schema validation.
- 2026-08-27 — **`packages/app` typechecks in three projects, not one** — `tsconfig.node.json` (main, preload,
  build config: no `DOM`, so that half cannot even name a `Window`), `tsconfig.web.json` (renderer + its module
  workers: no `node`), `tsconfig.e2e.json` (Playwright: Node **and** `DOM`, because `page.evaluate` callbacks
  are typed against the page's globals). This supersedes the stage-1 note that `packages/app` is a
  scripts-free placeholder.
- 2026-08-27 — **`no-empty-pattern` is disabled in `e2e/phase0.spec.ts`** — Playwright parses the first
  parameter of a test/hook body to decide which fixtures to build and rejects anything that is not an object
  pattern ("First argument must use the object destructuring pattern"), so `async ({}, testInfo)` is mandatory,
  not stylistic.
## 2026-08-27 — Phase 0 stage 2 (the harness): §11 verification and §12 CI

- 2026-08-27 — **`docs/TESTING.md` added, and §2's `docs/` line edited in the same commit** — §11 and §12
  say what must be true; nothing said how to run it, how to regenerate a golden, or what the measured
  SwiftShader capabilities are. Keeping that in the contract would have doubled §11's length with operator
  detail, so it is its own file and §2 now lists it.
- 2026-08-27 — **The engine test-page server is `packages/app`'s Vite binary, launched as
  `pnpm --filter @tetravox/app exec vite --config packages/engine/test/vite.config.ts`** — the §11 pages
  need a dev server that transpiles TypeScript, and Vite is the obvious one, but it is a devDependency of
  `packages/app` only. Adding an importer edge in `packages/engine` would rewrite `pnpm-lock.yaml`, which
  is frozen (§12.3) and, by AGENTS rule 5, is *taken from `main` on conflict* — so a lockfile edge added
  on a worktree branch is exactly the thing that silently disappears on merge and turns the whole harness
  red. Rejected alternatives: adding `vite` to `packages/engine` (the lockfile problem above), and a
  bespoke `node:http` + `typescript.transpileModule` server (~90 lines reimplementing a bundler badly).
  `test/vite.config.ts` therefore imports **nothing from `vite`** — Vite bundles a config and resolves its
  bare imports from the config's own directory, where `vite` is not resolvable — and exports a plain
  object. When `packages/engine` gains its own `vite` devDependency this becomes
  `pnpm --filter @tetravox/engine exec vite` and the config can use `defineConfig`.
- 2026-08-27 — **The §7.1 probe is implemented in a new `packages/engine/src/gl/context.ts`
  (`createContext(canvas, attrs?) -> { gl, caps }`), while `probeCapabilities` in `gl/caps.ts` stays the
  frozen `unimplemented` stub** — `caps.ts` is frozen with `api.ts` (§12.3 item 3) and stage 2 does not own
  it. `createContext` is where §7.1's "runs **once**, at context creation, before any texture exists" is
  actually enforceable, so the probe lives there and `caps.ts` keeps the frozen signature. Phase 1 should
  make `probeCapabilities` delegate to `probeContextCapabilities`, not duplicate it.
- 2026-08-27 — **`GlLimits` / `probeGlLimits()` are separate from `Capabilities`** — the harness reports
  `MAX_TEXTURE_SIZE`, `MAX_ARRAY_TEXTURE_LAYERS` and `MAX_RENDERBUFFER_SIZE`, which §7.1's `Capabilities`
  does not carry. Adding fields to `Capabilities` would have been a frozen-interface change for test
  reporting; a sibling type costs nothing and keeps §12.3 item 3 untouched.
- 2026-08-27 — **`--enable-unsafe-swiftshader` is the flag, and the §1 claim reproduces exactly** —
  measured on Playwright 1.62.1 / Chromium 151, macOS 15.7 arm64, using `--disable-gpu` to simulate a
  GPU-less runner: with neither flag `getContext('webgl2')` is **`null`**; with
  `--enable-unsafe-swiftshader` it is SwiftShader. `--use-gl=angle --use-angle=swiftshader` also yields
  SwiftShader, with or without the unsafe flag — explicitly selecting a backend is its own consent — but
  it forces software **everywhere**, which would erase the ANGLE/Metal half of §11's two-renderer-class
  strategy, so it is rejected on those grounds rather than on failure. Playwright 1.62 already appends
  `--enable-unsafe-swiftshader` itself and its default `chromium` is the headless shell (no GPU at all);
  passing it explicitly is a harmless duplicate that keeps the requirement visible. Full table in
  `docs/TESTING.md` §2.
- 2026-08-27 — **The macOS golden ratio is 0.01 against the authority's 0.002** — §11 says the macOS job
  compares "with a looser ratio" without naming one. `goldenMaxDiffPixelRatio()` picks it from
  `process.platform`, so the number lives in one place. `ubuntu-24.04` remains the authority: a golden that
  passes on macOS and fails there must be regenerated there.
- 2026-08-27 — **`packages/engine/test/golden/swiftshader/triangle.png` was captured on macOS arm64, not on
  the ubuntu authority** — CI has not run yet, so there was nowhere else to capture it. It is a flat
  two-colour image, so a cross-architecture SwiftShader difference should be a handful of edge pixels
  against a 131-pixel budget; if the first ubuntu run disagrees, regenerate it there and say so in the
  commit body per §11.
- 2026-08-27 — **Golden regeneration is double-locked** — `playwright.config.ts` sets
  `updateSnapshots: 'none'` unless `TETRAVOX_UPDATE_GOLDENS` is set (so a *missing* golden fails instead of
  being captured silently), and `expectGolden()` additionally refuses any update mode without that env
  var, so a stray `playwright test -u` cannot re-bless a rendering change. §11's "commit body states what
  changed visually" stays a human obligation; nothing can enforce it.
- 2026-08-27 — **Vitest is one project per package** (`packages/{protocol,wasm,engine}/vitest.config.ts`,
  aggregated by the root config's `test.projects`) — the previous root-glob config worked, but §11's
  engine suite needs `test/e2e/**` excluded from vitest and included in Playwright, and that rule belongs
  next to the package. `pnpm exec vitest run --project engine` now works. `packages/app` has no project
  yet; stage 2's electron-vite layout adds one.
- 2026-08-27 — **Files touched outside stage 2's ownership, and why**: `vitest.config.ts` (root) for the
  projects change above; `packages/engine/tsconfig.json` to include `test/`, `playwright.config.ts` and
  `vitest.config.ts` in the typecheck — otherwise the harness is the only unchecked TypeScript in the repo;
  `packages/engine/package.json` for the `e2e` / `e2e:update-goldens` scripts that `pnpm e2e` recurses
  into; and `packages/wasm/src/index.test.ts`, which is the "one real unit test" for that package. None of
  the five frozen §12.3 interfaces changed.
- 2026-08-27 — **The §12.1 `package` matrix is present but `workflow_dispatch`-only and exits 1** — ROADMAP
  Phase 0 says the workflow "carries the `package` legs from day one, but they are **Phase 3's** to make
  green". Carrying them as always-on jobs would make every Phase-0 run red, so they are manual and fail
  loudly with a pointer to what Phase 3 must add (`pnpm package` plus the artefact smoke test). Phase 0's
  packaging proof is the macOS-only `.dmg` step inside the `test` job — no `continue-on-error`, and a
  documented no-op only while `packages/app` has no `package` script.

## 2026-08-27 — Phase 0 integration: merging the three stages and closing gate 8

- 2026-08-27 — **`packages/wasm/src/index.test.ts`'s orphan-export check now names the Phase-0 liveness
  trio explicitly.** The harness stage asserted that every §6.4 export is reachable from some §6.5.2 op;
  the app stage added `tvx_version` / `tvx_ping` / `tvx_ping_bytes`, which no op maps to *by design*
  (§6.4's trailing block says so). Neither branch was wrong on its own and the merge was textually
  clean — the failure only exists in the union, which is what integration is for. The three are listed
  one by one rather than skipped by a `tvx_ping*` prefix, so a *fourth* unwired export is still red.
- 2026-08-27 — **ROADMAP Phase-0 gate 8 (drag-and-drop) was implemented at integration time**, not by
  the app stage: the drop *handler* shipped there, but the fixtures it needs — a real `.nii.gz` and a
  real `.msh` — only exist once `p0/fixtures` is merged, so no single stage branch could have written
  the test. `testdata/vol_u8.nii.gz` and `testdata/mesh_v2_ascii.msh` are now dropped in both §8
  branches and both digest through WASM.
- 2026-08-27 — **The renderer's Phase-0 report gained `drops: DropRecord[]`, and the Phase-0 worker a
  second request kind (`digest`).** Gate 8 says the two files must "load", and Phase 0 has no loader, so
  the strongest true statement is *the bytes reached WASM* — the same claim gate 3 makes about the
  fixture. Each branch therefore ends in `tvx_ping_bytes` over the bytes the **worker** read, and the
  e2e asserts the same expected digest for the same file down both branches: one file, two routes, one
  answer. `phase0.ts` is not one of §12.3's five frozen interfaces, so this needs no contract edit.
  What deliberately did *not* change: the UI thread still never calls `file.arrayBuffer()`, and no
  `ArrayBuffer` crosses IPC (§5 rule 3).
- 2026-08-27 — **The e2e drops files it got from a hidden `<input type="file">`, moved into a
  `DataTransfer`.** A `File` only answers `webUtils.getPathForFile` when Chromium built it from the
  filesystem; Playwright's `setInputFiles` is CDP `DOM.setFileInputFiles` over real paths, and the
  binding survives `DataTransfer.items.add`, so the dispatched `drop` event carries path-backed `File`s
  — verified on this machine, both files, exact paths. A `new File([bytes], name)` built in the page has
  no binding and returns `''`, which is precisely the fallback branch. Rejected: driving a native OS
  drag, which Playwright cannot do into an Electron window.
- 2026-08-27 — **`packagedUnavailable()` replaces `packagedExecutable() === null` at the three
  `test.skip` sites, and also skips a *stale* artefact.** `pnpm e2e` rebuilds `out/` but never
  repackages, so a `release/` from an earlier commit launches happily and fails on assertions about code
  it does not contain — which is how gate 8 first presented, as `Cannot read properties of undefined`
  inside a page evaluation. Staleness is measured against **sources** — `packages/app/src` and
  `crates/` — and never against a build output: `pnpm e2e` re-stamps `packages/app/out` on every run
  and `pnpm test` re-stamps `packages/wasm/pkg` on every run, so either one marks a *freshly* packaged
  artefact stale (observed both ways before settling on sources). The mtime read on the artefact side
  is `app.asar`'s, because the Electron binary is copied out of a downloaded zip and can carry the
  zip's timestamps.

## 2026-08-27 — Phase-0 verification follow-up: two contract contradictions and two coverage holes

- 2026-08-27 — **§6.3 `LabelVolumeCriteria.world_to_voxel` is `[f64; 16]`, not `[[f64; 4]; 4]`** — the wire type
  is §6.5.1's `Mat4x4` (flat, length 16, column-major) and §6.5's normative worked example writes it flat
  (`"worldToVoxel": [0,-1,0,0, 0,0,1,0, …]`), but serde reads `[[f64; 4]; 4]` only from a nested
  array-of-arrays. Feeding that exact payload to the shipped struct failed with
  `invalid type: integer 0, expected an array of length 4`. Flattening the Rust field was chosen over nesting
  `Mat4x4`, because `packages/protocol/src/index.ts` is frozen, `Mat4x4` is flat in a dozen other places, and
  `IsolateCriteria` is the only struct serde reads straight off the wire. §6.3 and §6.5's closing paragraph
  edited in the same commit. The pinning test
  `isolate_criteria_parses_the_contract_wire_example` had silently **re-grouped** the contract's flat example
  into nested form, which is why CI was green on a contradiction; it now copies §6.5 character for character
  and asserts the 16 values and the 12–14 translation slots, and a new test
  `world_to_voxel_rejects_a_nested_matrix` keeps a "tidy-up" back to the nested spelling red.
- 2026-08-27 — **§3 now states the matrix layout once, for the whole contract** — a Rust `[[f64; 4]; 4]` is
  row-major `m[row][col]` (nibabel's layout, and `testdata/manifest.json`'s `conventions.affine`); a wire
  `Mat4x4` is flat column-major; `w[col * 4 + row] = m[row][col]`. `tvx_nifti::Volume.affine`'s doc comment
  said "Column-major rows as written: `affine[row][col]`", which contradicts itself, while the identically
  typed `tvx_geom` field claimed column-major — two `[[f64; 4]; 4]` fields citing the contract for opposite
  conventions, with an unguarded transpose (`Volume.affine` → `VolumeMeta.affine`) between them. Both doc
  comments now point at the one §3 rule. No code behaviour changed; the Phase-1 transpose is the thing this
  protects.
- 2026-08-27 — **`testdata/manifest.json`'s `vol_scl.nii` ground truth was scaled twice; the generator was at
  fault, not the reader** — `scripts/gen-fixtures.py` took `raw_arr = np.asanyarray(img.dataobj)`, which has
  **already** applied `scl_slope`/`scl_inter`, then computed `phys = raw_arr * slope + inter` on top. The one
  fixture whose whole purpose is §6.1's "scaling is never folded" rule therefore recorded `raw: -29350`,
  `physical: -73475` where the disk holds −11700 and physics is −29350, and its `stats` block was wrong the
  same way (−73475 / 72775 / −350 against −29350 / 29150 / −100). `crates/tvx-nifti/tests/fixtures.rs`
  asserts against both, so a **correct** §6.1 reader would have gone red the moment the `#[ignore]` came off,
  and the tempting fix would have been to make the reader wrong. Fixed with `img.dataobj.get_unscaled()`
  (correct for every dtype including the structured RGB24/RGBA32 ones) plus a regeneration; `numpyDtype` now
  reports the unscaled dtype for the same reason (`int16`, not `float64`). Only `vol_scl.nii` changed —
  every other fixture has slope 1 / inter 0, and `vol_scl_nan.nii`'s NaN slope makes nibabel skip scaling.
  Fixture *bytes* are unchanged, and `lh.fixture.surf` was restored because its only diff is the generation
  timestamp in the FreeSurfer comment.
- 2026-08-27 — **CI now runs the packaged E2E, and a skip there is a failure** — ROADMAP Phase-0 gate 2 is
  proved by the `packaged` Playwright project and by nothing else, but no committed leg invoked it: the macOS
  `test` job ended at `pnpm package`, and `pnpm e2e` self-skips `packaged` (10 skipped on a clean clone).
  Gate 2 was green only when a human typed the extra command. A `Packaged E2E` step now follows the `.dmg`
  step, and `packagedUnavailable()` honours `TETRAVOX_REQUIRE_PACKAGED=1` by throwing instead of returning a
  skip reason — otherwise a broken package step would leave the new leg silently green at "10 skipped".
- 2026-08-27 — **§6.5's preamble admits `OP_NAMES` and `OP_TO_EXPORT`** — the frozen protocol file shipped two
  runtime tables that "zero runtime code beyond type guards" did not cover, with no ARCHITECTURE edit and no
  decision line, which made it the precedent a Phase-1 agent could cite for editing a frozen file without the
  paperwork. They are worth keeping — op→export is the one seam TypeScript cannot check, and
  `packages/wasm/src/index.test.ts` uses it to catch a renamed wasm export — so the sentence was widened
  rather than the tables moved, and both are named as declarations mirroring §6.5/§6.5.2, frozen with the
  rest of the file.
- 2026-08-27 — **`scripts/refvalues/mesh_refvalues.json` regenerated** — it carried five meshes and no
  `ernie_TDCS_1_scalar.msh` row, while `mesh_refvalues.py` collects six and AGENTS.md publishes that file's
  byte count, its six extra tri/tet tag counts and both field ranges under "re-run those scripts to
  reproduce". The one instruction AGENTS.md gives for checking those numbers could not reproduce them. The
  regenerated JSON is a strict superset — every previously committed value is byte-identical — and the new
  row reproduces AGENTS.md lines 45–72 exactly.

## 2026-08-27 — Phase 1, `tvx-nifti` (§6.1)

No frozen signature changed; every item below resolves something §6.1 left implicit, or records a
measurement. `crates/tvx-nifti/src/lib.rs`'s module docs carry the first two.

- 2026-08-27 — **`want_linear` gates ladder rows 1–2** — rows 1–2 are §6.1's `NEAREST` rows, and the
  same section says `want_linear` is false exactly when the layer is a label or
  `interpolation === 'nearest'`, so the rows are read as `is_label && !want_linear`. Read literally
  as `is_label` alone they would also claim `vol_u8.nii`, whose 60 integral values in 0…234 satisfy
  the `is_label` rule verbatim, and `crates/tvx-nifti/tests/fixtures.rs`'s frozen
  `gpu_payload_follows_the_selection_ladder` expects `R8` for it. The alternative — narrowing
  `is_label` so a small-integer scalar volume fails it — was rejected because §6.1 fixes that rule
  explicitly and names the float32 atlas it must keep catching.
- 2026-08-27 — **The normalised rows map a stored integer code to physical units, not GL's `[0,1]`
  read** — §6.1 row 4 fixes `scale = (max−min)/65535`, `offset = min`, which is dimensionally
  consistent only if the shader multiplies the code `0..=65535`. Rows 3/6/7/8 follow the same shape
  with their own full scale (255 for `R8`); `R32F` and the two label rows carry `scale = 1,
  offset = 0`. A degenerate `max == min` yields `scale = 1, offset = min` and an all-zero texture,
  so a constant volume decodes back to its value instead of dividing by zero. The engine's §7.3
  shader has to agree; this is the crate's half of that contract, and the exactness claim it implies
  is tested (`the_r16_row_round_trips_a_16_bit_input_exactly`).
- 2026-08-27 — **The exact-percentile path is bounded by the value span, not by the dtype** — §6.1
  promises percentiles "exact for integer dtypes", which 65536 bins cannot deliver for an integer
  volume wider than 65536 distinct values. The fine histogram is one bin per integer when every
  physical value is integral **and** `max − min ≤ 65535` (every label volume, every 8/16-bit scalar,
  and `vol_scl.nii`'s ±29,350 physical range); otherwise the bins are uniform and a percentile is
  its bin's lower edge, below the true value by less than `(max − min)/65536` — the accuracy §6.1
  states for float. `testdata/vol_u32.nii` spans 234,000 and is the case that separates the two.
  Percentiles are nearest-rank (numpy's `method='inverted_cdf'`).
- 2026-08-27 — **`is_label`'s first pass exits early** — an anatomical scan fails "integral,
  finite, non-negative" within a chunk, so `T1.nii.gz` does not pay for a full extra 13.6 M-sample
  walk at load: `read_nifti` on it drops from 114.5 ms to 100.1 ms `[M2Max]`, and the whole CPU
  share of §9.1 row 1 (read + stats + `gpu_payload`) from 201.7 ms to 188.4 ms.
- 2026-08-27 — **§9.1 row 1, CPU share, measured** `[M2Max]` (Apple M2 Max, macOS 15.7, rustc
  1.93.0, `cargo bench -p tvx-nifti`, criterion medians): `m2m_ernie/T1.nii.gz` read 100.1 ms,
  `stats` 46.7 ms, `gpu_payload` → R16 43.3 ms, **the three together 188.4 ms** against the row's
  400 ms-to-first-frame budget on machine A, leaving the GL upload and first draw the rest. Also
  `final_tissues.nii.gz` read 57.1 ms, `labeling.nii.gz` `label_index` 37.2 ms and → R8UI 52.5 ms.
  The row stays `[TARGET]` until Phase 3 measures a whole frame; this is the parser's share of it.
- 2026-08-27 — **`serde_json` promoted from `tvx-nifti`'s dev-dependencies to its dependencies, and
  `flate2` added to its dev-dependencies** — `header_json` is "every raw header field" (§6.1)
  including a NaN `scl_slope`, which needs the manifest's `"NaN"`/`"Infinity"` string encoding
  rather than hand-rolled escaping; the real-data qform test decompresses `T1.nii.gz` to patch
  `sform_code`, and a `[dependencies]` entry is not visible to integration tests. Both crates are
  already in the frozen §12.3 set and already appear under `tvx-nifti` in `Cargo.lock`, so the
  lockfile is byte-identical — this adds no dependency to the workspace.
- 2026-08-27 — **Ladder fallbacks §6.1's table leaves blank** — u32/i32 without `norm16` takes
  `R32F` when `float_linear`, else `R8`; a float volume carrying NaN/Inf without `float_linear`
  takes `R16` when `norm16` (non-finite samples land in code 0), else `R8`. In no branch does a
  non-label layer get `R16UI` — that is the silent black-slice case §6.1 names — and `R16F` is never
  selected, which `every_ladder_row_is_reachable_and_none_of_them_is_r16f` asserts over every
  fixture × 3 capability sets × both `want_linear` values.
- 2026-08-27 — **Out-of-range and non-index inputs** — `Volume::stats` has no `Result` in its frozen
  signature, so `vol >= nvols` returns an all-zero `FieldStats` rather than panicking; `label_index`
  and `gpu_payload` return `Error::Parse` for the same input. `label_index` refuses a volume whose
  physical samples are not integral and non-negative, refuses the two colour dtypes, and refuses ids
  whose span exceeds 2^24 or whose count exceeds 65536 — its `dense_of` is as long as the largest
  id (531 entries for `labeling.nii.gz`), and ids absent from the volume map to dense 0.

## 2026-08-27 — Phase 1, `tvx-mesh-io` (§6.2)

- 2026-08-27 — **`Mesh.gmsh_elm_numbers` needs the element *kind* during parsing, and it rides in bit 63 of
  the transient id array.** §6.2 defines the array in (tris then tets) order while a file may write the
  blocks in any order, so the reader has to remember which kind each file-order id belonged to. A parallel
  `Vec<bool>` would cost 15.8 MB on `ernie-seeg.msh` (15,787,627 elements `[DATA]`) for a fact that is
  discarded seconds later. Element numbers are `<= u32::MAX` by §6.2's own rule — checked at parse time, and
  the check is what makes the trick sound — so bit 63 is free. The flag is stripped in
  `finish_elements`, which also runs §6.2's identity test and drops the whole array when it passes, which is
  the case for every reference `.msh` `[DATA]`.
- 2026-08-27 — **`Mesh.Color.<Ordinal>` is indexed by *tag number*, not by declaration order.**
  §6.2 names the syntax but not the mapping, and the two readings disagree on real data:
  `m2m_ernie/ernie.msh.opt` declares 9 volumes (tags 1,2,3,5,6,7,8,9,10 — no 4) and 10 surfaces, so
  declaration order would give Scalp (tag 5) `Mesh.Color.Four`. `simnibs/mesh_tools/gmsh_view.py`'s `Color`
  defaults settle it: `Four = [255,239,179]` (bone cream, tag 4 = the old skull label) and
  `Five = [255,166,133]` (skin, tag 5 = Scalp), i.e. ordinal *N* is Gmsh's colour-carousel slot *N* and
  SimNIBS writes tissue *N*'s colour there. `testdata/manifest.json`'s authored expectation agrees
  independently: its `Mesh.Color.Three` colours nothing, because no physical entity 3 is declared. A colour
  is therefore emitted only for a tag the file actually declares, and §6.2's `1xxx → 1xxx − 1000`
  inheritance is applied on top — which is what makes `1001` take `Mesh.Color.One` rather than
  `Mesh.Color.Three`.
- 2026-08-27 — **FreeSurfer colortables store *transparency*; `LabelEntry.color[3]` is `255 − t`.** §4.1's
  wire form is RGBA, and every `.annot` in the dataset writes `t = 0` `[DATA]`, so reading `t` as alpha
  would make every region invisible. `testdata/manifest.json` records the raw quadruple as `rgba255`
  (`[25,5,25,0]` for `unknown`) and the committed fixture test asserts only the RGB triple, so nothing
  pins the wrong reading.
- 2026-08-27 — **`read_stl` welds coincident vertices by exact bit pattern.** §6.2 leaves the policy open
  and `testdata/manifest.json` accepts either 16 welded nodes or 54 unwelded ones for `patch_*.stl`.
  Welding is what gives an STL shared vertex normals in §6.3's `Indexed` variant, and an exact-bits key
  never merges two points the writer meant to keep apart. `tri_edge_mask` stays `None`, as §6.2 requires.
- 2026-08-27 — **`$NodeData`/`$ElementData` percentiles are bin-centre reconstructions.** §6.1 specifies the
  65536-bin histogram and its error bound for volumes; `FieldStats` is shared, so mesh fields use the same
  code. `min` and `max` are exact, the histogram is exact, and an interior percentile is the centre of its
  bin — within `(max−min)/131072` of the true value. Nothing in `testdata/manifest.json` or AGENTS.md
  asserts a mesh-field percentile, so this is a note, not a claim.

## 2026-08-27 — Phase 1, `tvx-wasm` + `packages/wasm` (§6.4, §6.5)

No frozen interface changed. `packages/protocol/src/index.ts`, `packages/wasm/src/index.ts` and every
§6.4 signature are byte-identical to Phase 0; `packages/wasm/pkg/tvx_wasm.d.ts` changed only because
wasm-pack regenerates it from the crate's doc comments.

- 2026-08-27 — **`tvx-geom`'s call sites are behind a default-off `geom` cargo feature, and the
  integrator flips `default = ["geom"]` when a real `tvx-geom` lands.** `p1/geom` does not exist:
  `tvx-geom` and `tvx-core` are still the Phase-0 signature stubs, and every function in them is
  `unimplemented!()`. Calling one from wasm is not a recoverable error — `unimplemented!()` panics,
  a panic on `wasm32-unknown-unknown` aborts, and the trap poisons the module for the life of the
  worker (§5 rule 8). Eleven of the seventeen §6.5.2 ops route through §6.3, and so does
  `load_mesh`'s load-time work, so an ungated call would take down the *whole* mesh half of the
  protocol — including `loadMesh`, `field` and `free`, which need nothing but the parsed `Mesh`.
  So `crates/tvx-wasm/src/geom.rs` holds every §6.3 call site written exactly as it will run, with
  two arms: with the feature, each wrapper is `tvx_geom::<same name>` one-to-one; without it, each
  returns `Error::Unsupported` naming the function and the flag, which reaches the client as a clean
  `{ code: 'unsupported' }` and leaves the module alive. `cargo clippy --workspace --all-targets
  --features geom` keeps the enabled arm compiling and is part of this branch's verification.
  Turning the feature on also needs a real `tvx-core`: `BitMask::count_ones` backs `isolate`'s
  `visibleTets`.
- 2026-08-27 — **With the feature off, `load_mesh` keeps `read_msh`'s identity `tet_perm` rather
  than Morton-ordering.** §6.4 runs `morton_reorder` / `build_tet_blocks` / `build_point_locator`
  inside `load_mesh`. `read_msh` already emits `tet_perm = 0..n` (§6.2), and §6.2's reconstruction
  `gmsh number of tet j = n_tris + tet_perm[j] + 1` is then exactly the file's own numbering — so
  the numbers the UI reports stay correct; what is lost is spatial locality and the block index,
  and the only two consumers of those (`plane_cut`, `locate_point`) are themselves gated. The trio
  is also skipped for a mesh with **no tets** even with the feature on: there is nothing to order,
  block or locate, and every surface-only format (GIfTI, FreeSurfer, STL/PLY/OBJ) is that case.
- 2026-08-27 — **The sidecar LUT parse lives in `tvx_wasm::lut`, not in `tvx_core::LabelTable`.**
  §6.4's table says the text is parsed "in the worker as part of `load_volume` / `load_mesh`, from
  their `lut_bytes` argument", and `LabelTable::parse_freesurfer` / `parse_simnibs` /
  `parse_itksnap` / `parse_generic` are Phase-0 stubs in a crate this agent does not own (AGENTS
  rule 3). One tolerant parser covers all three shapes, because the op table gives the worker no
  format hint — `lut` is a role, not a type (§6.5.1) — and it is told apart by shape: three integers
  straight after the id is §6.0's colour-first `parse_generic`, a trailing quoted string is
  ITK-SNAP, anything else is the name-first FreeSurfer/SimNIBS column order. **The integrator should
  delete `crates/tvx-wasm/src/lut.rs` and call `LabelTable::parse_*` once `tvx-core` lands.**
- 2026-08-27 — **`ComputeClient` owns the queue and posts one `Req` at a time.** §6.5 says
  latest-wins "drops *queued* requests" and that an in-flight call runs to completion, and that
  distinction is only implementable if something knows which is which. The worker cannot: a `Req`
  it has received is, as far as it is concerned, next. So the client holds the queue, and the
  worker holds a second one only so a `Cancel` that races a `postMessage` still lands. A dropped or
  cancelled request **rejects** with a `ComputeError` carrying `{ code: 'cancelled' }` rather than
  hanging: a promise that never settles is a leak in every `await` that holds it.
- 2026-08-27 — **`ComputeError` is not re-exported from the frozen `packages/wasm/src/index.ts`.**
  Callers narrow on the rejected value's `code` structurally. Adding an export would be a
  frozen-file change and it is not necessary; the integrator may widen `index.ts` later with the
  ARCHITECTURE edit that requires.
- 2026-08-27 — **The recycled `mesh_cut` path returns counts only; its pool never crosses to the UI
  thread, and that is a contract gap.** §6.4 says "the worker keeps the pool; the UI thread transfers
  the buffers **back** after upload", but §6.5.1's `CutResult` `'recycled'` variant carries
  `{ mode, truncated, counts }` and no arrays, and `ToWorker = Req | Cancel` has no message a client
  could hand buffers back with. Both halves are implemented in wasm exactly as §6.4 specifies —
  plane-major packing, `plane_offsets`, and the "nothing is written on truncation" overflow protocol
  — and the worker grows the pool by doubling and re-calls; only the hand-off is missing. **The
  integrator needs either a `pool` field on the recycled variant or a third `ToWorker` kind before
  the Phase-2 cut-plane drag can use it.** The buffers path, which §6.4 calls the correctness
  reference and the only path a golden uses, is complete.
- 2026-08-27 — **`.gz` is decided by name, then confirmed by the magic bytes.** §5 rule 4 pipes a
  `.gz` read through `DecompressionStream('gzip')`. Measured on this repo's own dev server: vite's
  static middleware answers a request for `vol_f32.nii.gz` with `Content-Encoding: gzip`, so `fetch`
  inflates it before the worker sees a byte, and piping that into the gunzip a second time fails on
  perfectly good data. The worker therefore peeks the first chunk, re-emits it, and only pipes when
  the bytes really start with `1f 8b` — still streaming, still `.gz`-by-name. The same measurement
  is why `Content-Length` is dropped as the progress denominator the moment `done` passes it: it is
  the length **on the wire**, and a progress bar past 100 % is worse than one with no total.
  `packages/wasm/e2e/protocol.spec.ts` asserts both halves.
- 2026-08-27 — **`GpuFormatInfo.chunked` is `bytes > 16 MiB`.** §4.3 defines it as "uploaded as
  z-slabs (§7.3)" and neither section fixes a threshold. §7.2's main-thread budget rule — "no single
  main-thread call may exceed `frameBudget / 2`" — is 4 ms of an 8 ms frame, and §7.2's own measured
  `texImage3D` figures (256×256×208 at 3.6–5.5 ms for R16UI's 27.3 MB, 11.1 ms for R32F's 54.5 MB)
  put the achieved rate near 5 GB/s, so 4 ms buys ~20 MB. 16 MiB is the round number under that.
- 2026-08-27 — **`MeshMeta.appliedTransform` is always identity, and `dataSpace` /
  `transformedSpace` are absent.** `tvx-mesh-io` *applies* GIfTI's
  `CoordinateSystemTransformMatrix` when the target space is scanner-anatomical — the e2e asserts
  the transformed bounding box, so it demonstrably does — but its frozen `Mesh` has no field to
  report *which* matrix, and the same gap swallows the two `CoordinateSystem` strings (recorded on
  `p1/mesh-io`, 2026-08-27). This layer will not invent a matrix it was not told, so it reports the
  honest identity. Filling those in is the same `Mesh`-shaped ARCHITECTURE edit the mesh-io agent
  already flagged.
- 2026-08-27 — **`MeshMeta.labelTables` is keyed by the node field named `label`.** §6.5.1 keys it
  "by node-field name"; `tvx-mesh-io` names a GIfTI array from its `Name` metadata, falling back to
  the short intent, which is `label` for a `.label.gii`. When no field matches and there is exactly
  one node field, that one takes the table. `.annot` and `curv` produce no entry at all — no §6.5.2
  op loads a field file onto an existing mesh, so `read_fs_annot` and `read_fs_curv` are currently
  unreachable from the protocol; that is a Phase-2 op, not an omission here.
- 2026-08-27 — **The §6.2 tag ladder is resolved once, at load, and names and colours can land on
  different rungs.** `$PhysicalNames` → sibling `_LUT.txt` → sibling `.msh.opt` → a deterministic
  20-entry glasbey-like palette. `$PhysicalNames` carries no colour and the palette carries no name,
  so the two walk the same ladder independently; §6.2's `1xxx` → `1xxx − 1000` inheritance is applied
  at every rung, including the palette, so a surface and the volume it bounds always share a colour.
  The palette is indexed by the folded tag, never by declaration order, so it is stable under a file
  that declares its tags in a different sequence.
- 2026-08-27 — **`mesh_field` reuses the crate's own `stats` whenever the selection is the one
  §6.0 already describes** — `component: 'mag'` for any `ncomp`, and component 0 of a scalar. Only
  `component: 0 | 1 | 2` of a vector produces an array nothing has seen, and `tvx_wasm::stats`
  computes it by §6.1's method (one pass for min/max/mean, one 65536-bin histogram, nearest-rank
  percentiles, the 256-bin display histogram summed down from it). `'mag'` of a **scalar** field is
  the value itself, signed — taking `|v|` there would silently rectify a signed field.
- 2026-08-27 — **`mesh_convert_field` does not register its output on the mesh.** §6.5.2 types the
  `elmToNode` result as `{ name, values, stats }` and says nothing about the converted field being
  addressable afterwards, so it is a pure conversion; `marchingTets` with `source: 'elm'` runs the
  same conversion internally (reducing to a scalar `ElmField` first, since §6.3's `marching_tets`
  takes one value per node).
- 2026-08-27 — **Measured `[M2Max]`** (Apple M2 Max, macOS 15.7, Chromium 151 via Playwright
  1.62.1, release wasm, `packages/wasm/e2e/realdata.spec.ts`), against §9's bars:

  | File | `wasm_heap_bytes` after load | × file | §9.2 load-path bar | op time | first `Progress` |
  |---|---|---|---|---|---|
  | `m2m_ernie/ernie.msh` (184,207,351 B) | 358,350,848 = **341.8 MB** | 1.95 × | ≤ 380 MB ✔ | `loadMesh` 491 ms | 12 ms |
  | `m2m_ernie/ernie_seeg.msh` (492,090,201 B) | 956,694,528 = **912.4 MB** | 1.94 × | ≤ 1.0 GB ✔ | `loadMesh` 1,477 ms | 11 ms |
  | `m2m_ernie/T1.nii.gz` (13.1 MB gz) | 105.3 MB | — | — | `loadVolume` 366–370 ms | 12 ms |
  | `Simulations/Thalamus/TI/mesh/Thalamus_TI.msh` (255.0 MB) | — | — | ≤ 480 MB | `loadMesh` 750 ms | — |

  ROADMAP Phase-1 gate 7 (`wasm_heap_bytes()` under the §9.2 load-path bar for `ernie_seeg.msh`) is
  **met**: 912.4 MB against 1.0 GB. Both meshes come in ~0.14 × above §9.2's `[MODEL]` (1.81 ×),
  which is dlmalloc's page granularity and the transient the reader frees before returning, not a
  retained structure. §9.1 row 6's "progress visible within 200 ms" is met by an order of magnitude
  — 11 ms — because the worker reports the `read` phase from the first fetch chunk, before any wasm
  call; its cancel bar is met trivially, since cancel is `worker.terminate()` and takes 0 ms.
  §9.1 row 1's 400 ms is a whole-frame budget on machine A and stays `[TARGET]`; the 366–370 ms above is
  fetch + inflate + parse + stats + `gpu_payload` + the transfer to the UI thread on an M2 Max, with
  the GL upload and first draw still to come.
## 2026-08-27 — Phase 1: the app shell (`packages/app`)

- 2026-08-27 — **The shell is developed against an app-local `NoGlEngine`, not `packages/engine`'s
  `MockEngine`.** §4.7 says `MockEngine` "implements it with no GL so the app agent can build the entire
  UI in Phase 1", but at the end of Phase 0 every member of it throws `'phase 1'`, and it lives inside
  `packages/engine/src/api.ts` — one of §12.3's five frozen files, owned by the engine agent for the whole
  of Phase 1. Filling in those bodies from the app's worktree would be editing a frozen file *and*
  writing into another agent's package (AGENTS rule 3). `packages/app/src/renderer/src/engine/mockEngine.ts`
  implements the same frozen `Engine` **interface**, imported from `@tetravox/engine`, so the compiler
  still proves the shell only ever uses contract members; `engine/factory.ts` chooses between it and the
  real `create()` on one constant, `ENGINE_IMPL`, with `?engine=real|mock` as a per-window override.
  **The integration step is flipping that constant.** Rejected: unfreezing `api.ts` to fill `MockEngine`
  in (needs an ARCHITECTURE edit for something no contract reader would call a contract change), and
  waiting for the real engine (which is the coupling Phase 1's split exists to avoid).
- 2026-08-27 — **Loads run one at a time.** `Engine.addDataset` resolves with a `Dataset` only at the end
  of a load, while `EngineEvents.progress` carries the `datasetId` from the first phase — so a load card
  exists before it knows its own id, and §8's Cancel can be pressed in that window. Sequencing makes
  "this progress event belongs to the one unbound card" unambiguous, and it is also the right memory
  answer: with worker-per-dataset (§5 rule 1) two 492 MB meshes in flight is two wasm heaps at once
  (§9.2). A cancel pressed before the id exists is recorded on the card and issued as `cancelDataset` the
  moment the first progress event reveals the id; a cancel on a *queued* card never starts a worker at
  all. Rejected: correlating parallel loads by request order (a guess the moment two loads interleave),
  and having the card wait for `addDataset` to resolve before showing anything (which would forfeit
  ROADMAP Phase-1 gate 1's "progress visible within 200 ms").
- 2026-08-27 — **The §8 shell is the default UI and the Phase-0 walking skeleton moved behind
  `?ui=phase0`, reached from a new `--tvx-search=<querystring>` launch switch.** ROADMAP gate items 2, 3
  and 8 are proved by that component and by nothing else, and CI runs its packaged E2E with
  `TETRAVOX_REQUIRE_PACKAGED=1` where a skip is a failure — so it had to stay reachable, unchanged, in
  the **packaged** artefact. The window is loaded with `loadURL('tetravox://app/index.html')` (§5) and an
  IPC round trip lands a commit too late for a first render, so the query string is the only place a
  launch option can travel; it is re-serialised through `URLSearchParams` so a malformed value cannot
  smuggle a second `?` or a `#`, and `collectCliPaths` already drops `-`-prefixed argv so it never looks
  like a file. The same switch carries the stand-in's knobs (`engine=`, `mockStepMs=`, `mockParseFail=`,
  `forceWebgl2Null=`). Rejected: `webPreferences.additionalArguments` (readable only from the preload,
  which would then need a synchronous bridge member for something that is not app state).
- 2026-08-27 — **Main sets a save path for downloads, and the window has a `minWidth`.** The §8
  screenshot button hands its `Blob` to an `<a download>`; Electron's default for a download with no
  `savePath` is a **Save As dialog**, so the button would open a modal nobody asked for and would hang
  the E2E outright. `will-download` now writes to `app.getPath('downloads')`, redirectable with
  `TETRAVOX_DOWNLOAD_DIR` — which is what lets the E2E decode a real PNG off disk instead of asserting a
  MIME type. Separately, `minWidth: 960` exists because a tiling window manager on the development
  machine snapped the window to 588 px the moment it was shown, and the two side panels (18 rem + 20 rem)
  left the view grid at exactly zero width; `setBounds` from main did not survive the tiler, so the app
  defends its own floor and the E2E waits for a non-zero grid box rather than for a window size.

## 2026-08-27 — Phase 1 integration, `tvx-core` (§6.0)

- 2026-08-27 — **`BitMask.bits` is `Vec<u8>`, not §6.0's `Vec<u64>`.** `as_bytes(&self) -> &[u8]` is
  frozen and returns a *borrow*. Producing one from a `Vec<u64>` needs a reinterpreting cast, and
  `tvx-core` is `#![forbid(unsafe_code)]`; the alternatives were allocating a fresh `Vec<u8>` on every
  call (so `as_bytes` could not return a reference at all — a signature change) or dropping the forbid.
  The field is **private**, so §12.3's frozen public surface is untouched, but §6.0's snippet spelled the
  storage out, so the snippet is corrected in the same commit. `count_ones` still folds eight bytes at a
  time through `u64::from_le_bytes`, so nothing is lost but the type name. `new_all(len, true)` and
  `from_bytes` both mask the tail bits past `len` to zero — otherwise `count_ones` over-reports by up to
  seven on any length that is not a multiple of 8.
- 2026-08-27 — **A LUT line that does not parse is skipped, not fatal; a file that yields *no* entries
  is `Error::Parse`.** Real `FreeSurferColorLUT.txt` and SimNIBS LUTs carry trailing prose and ragged
  columns (`final_tissues_LUT.txt` writes `2 \t  Gray-Matter`, an id followed by space *and* tab), so a
  strict line parser rejects working files. Rejecting the whole file only when it produced nothing keeps
  a genuinely wrong format loud.
- 2026-08-27 — **`parse_freesurfer` takes the alpha column verbatim.** `LabelEntry::color` is RGBA and
  FreeSurfer's fourth column is documented as transparency, but the committed
  `labels_freesurfer_LUT.txt` fixture's authored expectation in `testdata/manifest.json` is
  `[255, 0, 0, 0]` — the column as written. Inverting it here would contradict the fixture. This is the
  opposite of `tvx-mesh-io`'s `.annot` reader, which *does* invert, because a FreeSurfer **colortable**
  is a different container with a documented transparency field; the two are not the same format and
  the divergence is deliberate.

## 2026-08-27 — Phase 1 integration, `tvx-geom` (§6.3)

`p1/geom` was never created — the branch does not exist and `crates/tvx-geom` reached the
integrator as the Phase-0 `unimplemented!()` stub. The crate is implemented here, by the
integrator, so that Phase-1 gate items 2 and 7 have something behind them.

- 2026-08-27 — **`extract_boundary` keeps tag-differing pairs, so the tri-less fixture yields 56
  faces, not 48.** `crates/tvx-geom/tests/fixtures.rs::extract_boundary_rescues_a_tri_less_mesh`
  was authored in Phase 0 expecting 48 (the exterior alone). §6.3 (ARCHITECTURE.md line 1081) says
  the function "keeps singletons **and** tag-differing pairs", and `mesh_tetonly.msh` has two tet
  tags (24 + 24) with 8 tag-differing interior faces. Implementing the test would have made a
  tri-less mesh render a *different* surface from an identical mesh that happens to store its
  triangles — the exact opposite of what the function exists for. The assertion was corrected, not
  the implementation, and the reading is confirmed on real data: `extract_boundary` on
  `m2m_ernie/ernie.msh` returns **1,177,213** faces, byte-for-byte the count of triangles the file
  stores, and an independent derivation splits them 128,614 exterior + 1,048,599 tag-differing —
  §6.3's published `[DATA]` numbers, reproduced exactly.
- 2026-08-27 — **`orient_surface` reports 8 non-manifold edges on the lattice fixture, not 0.** Same
  test file, same cause: a tagged tissue surface is a *complex*, not a manifold. The fixture's 8
  interface triangles meet the exterior wall along the equator, giving 8 edges with three incident
  triangles. Real data agrees and is now asserted: `ernie.msh` reports components 696 /
  open 510 / non-manifold 10,311 / flipped 41. A report of 0 would mean the function was not
  looking. Relatedly, a non-manifold edge contributes **no** adjacency, so the fixture surface is
  3 components rather than 1 — walking through an ambiguous edge would propagate one arbitrary
  winding choice across the seam and silently mis-orient whichever side lost the coin toss.
- 2026-08-27 — **`tag_surfaces` reports `OrientReport::default()`.** §6.3 says it "does no geometry
  work beyond grouping and normals", and orienting is a topology pass. Nothing is lost: §6.4's
  `load_time` runs `orient_surface` on `Mesh::tris` once at load and carries the real report in
  `MeshMeta`. `extract_boundary` *does* orient, because it is constructing a surface from scratch
  and the per-tet outward winding it starts from is only locally consistent.
- 2026-08-27 — **`morton_reorder` sorts `(code << 32) | index` keys, not indices.** The obvious
  spelling — sort an index array, look up `codes[i]` each pass — gathers randomly across a 19 MB
  array three times and measured **478 ms** on ernie, against §6.3's "< 250 ms WASM" budget. Moving
  the code into the key so every radix pass reads sequentially took it to **109 ms** `[M2Max]`.
  The permutation is applied by gathering into a fresh buffer rather than by following cycles in
  place: the in-place walk is random on both the read and the write, needs a `visited` array, and
  measured slower. Its 208 MB transient on `ernie_seeg.msh` is taken well after the parse, whose
  own peak is far higher, so it does not move the §9.2 high-water mark.
- 2026-08-27 — **`PointLocator` buckets by centroid and sizes its cell to the largest tet extent.**
  That is what makes a 3x3x3 neighbourhood search exhaustive with no "grow the radius" loop: if the
  cell is at least as large as any tet on each axis, the centroid of a tet containing `p` is at
  most one cell from `p`. Bucketing by AABB overlap instead would be correct too but multiplies
  `items` by the average number of cells a tet touches, against the 1.0 GB bar.
- 2026-08-27 — **`marching_cubes` decomposes each cell into six tets rather than carrying a
  256-entry case table.** Both marching functions then share one simplex kernel. The Freudenthal
  decomposition about the `0-7` diagonal is agreed on by every neighbouring cell, so the surface is
  watertight; it emits more triangles than a tuned table would. §6.3 asks for a correct surface and
  the isosurface *layer* is Phase 2's, so correctness-per-line-of-code won. A wrong row in a
  hand-transcribed 256-entry table is a silent hole, and there is no fixture that would catch it.
- 2026-08-27 — **A cap vertex introduced by a *second* clip plane carries a degenerate
  `CutInterp` (`n0 == n1`, `t = 0`).** With more than one plane, §6.3 requires each `Cut` to be
  clipped by the others; a vertex created by that clip lies on the clip plane, not on a mesh edge,
  and `CutInterp` can only name a mesh edge. There is no exact representation in the frozen struct.
  Single-plane cuts — everything Phase 1 exercises — are unaffected and exact. **Phase 2's clip-plane
  work should revisit this**, either by widening `CutInterp` or by having the engine fall back to a
  barycentric sample for vertices flagged this way.
- 2026-08-27 — **§6.3's oblique cut count could not be reproduced, because §6.3 does not say which
  oblique plane.** The axial number *does* reproduce exactly — 62,966 cap triangles for the plane
  through the bounding-box centre, which is what pins "the axial plane" to that one and is now
  asserted. For the oblique, `normalize([1,1,1])` through the world origin gives 76,024 and through
  the bbox centre 76,217; §6.3 publishes 67,189. The normative property — output bit-identical with
  and without the block index — is asserted on both planes and holds.
- 2026-08-27 — **`tvx-mesh-io` re-exports `field_stats` / `field_stats_parts`.** Additive, like that
  crate's own `read_gifti_labels` / `read_msh_opt_names`: §6.2 does not name them, but `elm_to_node`
  and `node_to_elm` must build a `Field` / `ElmField` and every such struct carries `stats`.
  Duplicating the 65536-bin accumulator in a second crate would be two implementations of one
  normative rule.
- 2026-08-27 — **`tvx-wasm`'s `geom` feature is now `default = ["geom"]`.** The switch is kept
  rather than deleted so `--no-default-features` still builds the module whose geometry ops answer
  `Error::Unsupported`, which is what `packages/wasm/e2e/geometry.spec.ts` probes at runtime.

## 2026-08-27 — Phase 1 integration, `packages/engine` (§7) and the wiring

`p1/engine` was never created either. The engine foundation is implemented here, by the integrator.

- 2026-08-27 — **`api.ts` gained a third import, and §4.7 was amended in the same commit.** §4.7 said
  the frozen facade "imports exactly two things … and nothing else", but `create()` has to return a
  *working* engine **synchronously**, and the working engine is another module. The alternatives were
  inlining the whole WebGL2 renderer into the frozen file, or leaving `create()` throwing while
  `index.ts` quietly exported a different one — a second `create` that behaves differently from the
  documented one is worse than an honest contract edit. `./engine` imports back from `./api` with
  `import type` only, so there is no runtime cycle.
- 2026-08-27 — **The engine does not resize the canvas; the embedder owns the drawing buffer.** §8's
  view grid already keeps it the size of its host in device pixels with a `ResizeObserver`. The
  engine's first version *also* resized it, from `clientWidth * devicePixelRatio` — which is stable
  only at DPR 1 and doubles the buffer every frame at DPR 2, because a canvas with no CSS size
  reports its backing-store width as its layout width. The engine now reads `canvas.width/height` as
  an input and derives the DPR from `canvas.width / canvas.clientWidth`.
- 2026-08-27 — **The 2D chrome is drawn with a 5×7 bitmap font defined in the repository.** §8 calls
  the orientation letters a laterality-safety requirement and §11 requires the chrome in every
  golden, compared at `maxDiffPixelRatio ≤ 0.002` across macOS and ubuntu-24.04. Any `fillText`
  rasterises differently on the two, which would make the letters the least reproducible pixels on
  the page. The glyphs are bytes in `render/font.ts` and a unit test asserts every one is 35 bits.
- 2026-08-27 — **`loadVolume` asks for `wantLinear: false`.** §6.1 says `want_linear` is false when
  the layer is a label or `interpolation === 'nearest'`, but no layer exists yet at load time. It
  gates ladder **rows 1–2 only**, which are the label rows, so `false` is correct for both cases: a
  label volume takes the `R8UI`/`R16UI` dense-index path §7.3 needs, and a scalar volume is
  unaffected. Asking for `true` silently turned every label volume into a filterable `R8` grey ramp —
  found by the analytic label test, not by reading the code.
- 2026-08-27 — **The label palette is indexed by dense index with no offset, and background is
  decided by alpha.** `labelIds` is the remap in dense order, so `palette[k]` is the colour of
  `ids[k]`; the first implementation shifted by one and painted every region with its neighbour's
  colour, which looks entirely plausible on screen. Background is *not* "dense index 0": SimNIBS and
  FreeSurfer LUTs give id 0 (`Unknown`) `A = 0` and the shader discards a zero-alpha palette entry,
  which also does the right thing for an atlas whose lowest id is not zero.
- 2026-08-27 — **`interpolation` is applied per draw, not baked at upload.** §4.4 makes it a property
  of the *layer* and §7.2 forbids ever degrading it as a quality knob, because it is a reading rather
  than a rendering setting. §7.1's invariant still overrules the layer: LINEAR on a non-filterable or
  integer format makes the texture incomplete and it samples **0 with no GL error**.
- 2026-08-27 — **`probe()` is synchronous, so mesh rows are one round trip stale.** §4.7 freezes
  `probe(world): ProbeResult` as a synchronous call, but a mesh probe is §6.3's `locate_point` in a
  worker. Volume rows are computed here from `VolumeDataset.data`, which §4.3 keeps on the UI thread
  for exactly this; a mesh row comes from the most recent `locate` for that point, refreshed
  asynchronously on every cursor move, and is absent until the first result lands. Phase 2's info
  panel should either accept that or §4.7 should grow an async probe.
- 2026-08-27 — **The `frame` event, not wall clock, is the frame-time benchmark.** Timing
  `renderNow()` plus `await requestAnimationFrame` reported 8.20 ms median at both 1× and 2× DPR —
  the ProMotion display's 8.33 ms vsync period, measured twice. `EngineEvents.frame` carries `cpuMs`
  and, where `EXT_disjoint_timer_query_webgl2` is present, `gpuMs`; those are the numbers in
  `docs/benchmarks/phase1.md`.
- 2026-08-27 — **§3's `right = cross(up, normal)` makes the coronal preset disagree with the axial
  one about laterality, and the letters tell the truth about it.** With §3's preset normals (axial
  `+Z`, coronal `+Y`, sagittal `+X`) and screen-up (`+Y`, `+Z`, `+Z`), the formula gives `right = +X`
  for axial (subject right on screen right — neurological) but `right = −X` for coronal (subject
  left on screen right). Both are physically real cameras — the coronal one is "looking at the face"
  — but the two panes mirror each other. The formula and the presets are both normative, so both are
  implemented verbatim and `edgeLetters` is derived from the resulting basis, so no pane can ever lie
  about which side is which. **This is worth a contract decision in Phase 2**: either the coronal
  preset's normal becomes `−Y`, or §3 says explicitly that presets are cameras and not conventions.

## 2026-08-27 — Phase-1 verification follow-up: two independent verifiers against the `phase-1` tag

Two verifiers re-ran the gate from a clean clone of the tag. Everything numerical reproduced; what
did not survive was concentrated in §8's 2D chrome — "a laterality-safety requirement, not
decoration" — and in the §11 rows whose *named* test had been reinterpreted rather than written.
Each entry below names the problem, the fix, and the evidence.

- 2026-08-27 — **§3's canonical preset normals become `(+Z, −Y, −X)`, and the coronal pane stops
  contradicting its own badge.** The entry above (Phase-1 integration, `packages/engine`) called the
  formula and the presets "both normative" and deferred the disagreement to Phase 2. That framing
  does not survive contact with the rest of the contract. §3's handedness bullet is
  `right = cross(up, normal)` in **neurological** *(subject left on screen left, the default)*: the
  parenthetical is the definition, the formula is the mechanism, and where a preset makes them
  disagree it is the preset that is wrong — a `NEU` badge over a pane whose subject-left is on
  screen-right is a false statement about laterality no matter how honestly the edge letters are
  derived. Independently, §11's three mandatory orientation tests demand the left-anterior-superior
  cube on screen-**left** in neurological in **each** of the three 2D views, and `(+Z, −Y, −X)` is
  the *only* preset triple that satisfies all three at once (axial `right = +X`, coronal `+X`,
  sagittal `−Y`). Nothing about the displayed slice changes: a plane and its opposite normal are the
  same plane, so the sign picks only which side the camera sits on — coronal is now viewed from
  behind rather than from the face, and sagittal from the subject's left, which is also what puts
  anterior on screen-left. §3 was edited in the same commit (§12.3's rule), and the goldens
  `gate3-t1-2x2-chrome` (coronal and sagittal panes) were regenerated with the visual change stated
  in the commit body. **Evidence:** with coronal `+Y` the new coronal orientation test fails — the
  bright pixel lands on screen-right — which is exactly the test §11 named and Phase 1 did not write.
- 2026-08-27 — **§11's three mandatory orientation tests now exist, in
  `packages/engine/test/e2e/orientation.spec.ts`.** They were the one §11 row with a fixture built for
  it and nothing else (`testdata/vol_asym.nii`, Phase 0). The spec measures the bright octant's
  centroid out of the dataset's own samples and maps it through `testdata/manifest.json`'s affine, so
  it proves the fixture is left-anterior-superior rather than assuming it; the expected pixel is
  computed from §3's basis rules written out as literals, never imported from `view/geometry.ts`; and
  the mirror half asserts a whole scanline, not just one pixel, because §3 defines `radiological` as
  a mirror about the vertical screen axis. The fixture is a 2-value integral volume, so §6.1's
  `is_label` sends it down the `R8UI` + palette path where a non-cube pixel inside the volume is
  *exactly* the scene background — which is what makes both halves of the assertion an exact RGBA.
- 2026-08-27 — **§8's corner "slice index" is derived from the affine, like the letters, and the
  chrome is now read back out of the framebuffer.** `sliceIndex()` hardcoded a voxel axis per view
  mode (`sagittal → voxel[0]`, `coronal → voxel[1]`, else `voxel[2]`), which is wrong for every
  SimNIBS `m2m` volume: `T1.nii.gz` maps world `x ← k`, `y ← −i`, `z ← j` `[DATA]`, so its axial
  planes step along voxel `j` and its sagittal planes along voxel `k`, and the shipped goldens read
  `AXIAL … SLICE 104` / `SAGITTAL … SLICE 128` where 128 / 104 belong. The rule is now
  `argmax_a |dot(normal, A[:,a])|` — `voxelAxisAlong()`, the same expression §7.5's slice step
  already used, so there is one definition and oblique is not a special case.
  **The golden could not have caught this**: the corner block is ~300 px of a 589,824 px pane, so a
  wrong number is 0.05 % of the image against a `maxDiffPixelRatio` of 0.002. So
  `test/helpers/chrome.ts` decodes the chrome instead — the font is a 5×7 bitmap in the repository,
  which makes an exact template match possible — and gate 3 now asserts all three corner lines, the
  four edge letters and the badge, per pane, on the pixels a user sees. Reverting either this fix or
  the preset fix fails it.
- 2026-08-27 — **The edge letters were half a pixel off, and dropped their top row.** `buildChrome`
  placed them at `heightPx / 2 − (GLYPH_H · s) / 2`, which is a half-pixel for an odd glyph height;
  a glyph quad straddling pixel centres samples the NEAREST atlas one texel row late, so every
  vertically-centred letter in every golden rendered without its first row — enough to make a
  template match call an `R` an `X`. It is rounded to the pixel grid now. Every other string the
  chrome draws was already integral. Six goldens move by 14–121 px each as a result.
- 2026-08-27 — **`gate5-overlay-composite-oblique.png` was showing chrome its own test disables.**
  Regenerating it dropped a crosshair and a corner block, 2,802 px (0.475 %) — under the 1 % macOS
  ratio, which is why it had been passing, and *over* the 0.002 % the `ubuntu-24.04` authority uses.
  The golden now matches what the test actually renders. This is a second instance of the same
  lesson as the slice index: a tolerance wide enough to absorb a rasteriser is wide enough to absorb
  a whole annotation block, so anything that must be *right* rather than merely *stable* needs an
  assertion of its own.
- 2026-08-27 — **The auto-centre goes through `setCursor`, so it emits.** `#onFirstDataset` assigned
  `this.#scene.cursor = center` directly. Every pane's crosshair and corner annotation read
  `scene.cursor`, but §8's `Cursor` block and coordinate bar are driven by `EngineEvents.cursor`
  alone — `store/controller.ts` seeds the cursor once at `attach()`, before any dataset exists, and
  updates it only from that event. So after the first load the app described world (0,0,0) while
  every crosshair described the bounding-box centre: on `T1.nii.gz` the panes annotated
  `RAS 3.8 26.7 −16.1` and the readout said `0.0 0.0 0.0 / voxel 154 144 100 / value 23597`, which
  is a real intensity from ~33 mm away. Routing through `setCursor` also refreshes the mesh probes
  for the new point, which the assignment skipped as well.
- 2026-08-27 — **§11's "macOS/ANGLE leg" is now a Playwright project, `chromium-angle`.** Gate item 6
  was recorded as met, but its R16 half executed nowhere: the engine config declared a single
  `chromium-swiftshader` project, both CI runners ran that same `pnpm e2e`, SwiftShader has no
  `EXT_texture_norm16`, so `test.skip(!norm16, …)` fired unconditionally — on the format the shipping
  app actually gives `T1.nii.gz`. The new project runs the full Chromium headed with
  `--enable-unsafe-swiftshader` deliberately absent, filtered to `grep: /@angle/`. It captures no
  golden, because §11 keys goldens on the renderer class and `test/golden/angle-metal/` does not
  exist — a golden test there would demand a capture, not a comparison. On a GPU-less runner the leg
  falls back to software and the R16 test skips with its reason, which is an honestly empty leg
  rather than a missing one. **Evidence:** `[chromium-angle] @angle gate 6: the R16 branch … (614 ms)`
  on `ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Max)`.
- 2026-08-27 — **The app's gate spec launches the project's own target.** `packages/app/e2e/phase1-gate.spec.ts`
  hardcoded `launchApp('dev')` in `beforeAll`, so under the `packaged` project it launched the dev
  build and never self-skipped: three tests reported green under `[packaged]` with no artefact in the
  tree, and the `[packaged]` benchmark lines were the dev target measured a second time.
  `e2e/fixtures.ts::packagedUnavailable()` exists precisely to prevent that and every other app spec
  already used it. The same spec now also asserts §8's readout on the DOM — the coordinate bar and
  the `Cursor` block against `scene.cursor` — which is the app-visible half of the auto-centre bug.
- 2026-08-27 — **§4.7 names the five members the app was duck-typing, and the parallel interfaces are
  gone.** `resetView`, `cameraPreset`, `setAnnotations`, `heapBytes` and `renderNow` existed on the
  concrete engine only; `packages/app/src/renderer/src/engine/commands.ts` re-declared three of them
  as optional interfaces and probed with a runtime `hasAll(...)` guard, and the engine's own e2e
  reached them through `engine as unknown as { … }` casts — so `create()` returned an `Engine` that
  type-checked *none* of those calls. The earlier entry recorded the gap and said "leaving it
  duck-typed forever is not the third option"; this is the first of the two closures it named.
  §8's own rule decides it: *"Everything the UI can do must be reachable from the `Engine` API
  alone"*. ARCHITECTURE §4.7 was edited in the same commit (§12.3), `MockEngine` grew the five
  members, `NoGlEngine` grew `renderNow`, `commands.ts` is deleted and every cast in the specs with
  it. `MockEngine`'s docstring now says what it is — a **compile-time** proof that the facade is
  implementable with no GL, which is exactly what fails the build if `Engine` grows something
  unimplementable — and points at `NoGlEngine` for behaviour.
- 2026-08-27 — **§11's named tests now assert what §11 names.** Three of them had been
  reinterpreted, each defensibly on its own and collectively leaving the row's point uncovered:
  * *Overlay compositing* used `segmentation/labeling.nii.gz` instead of the named
    `Thalamus_TI_subject_TI_max.nii.gz`. That is not a smaller version of the same test: a label
    volume takes §7.3's `R8UI` + palette branch, where opacity is decided per label, so the
    **continuous-scalar colormap-and-blend path the row is about was covered nowhere**. The named
    file is used now, and "exactly 100 %" is asserted as *independence over every pixel of the pane*
    rather than over a 39×39 sample grid: at opacity 1 the composite must not change when the layer
    underneath it does, tested twice — by hiding the base and by re-windowing it — with both
    perturbations first shown to change the base on its own. §11's parenthetical "genuinely
    different extents" was also simply wrong: all three volumes share the 256×256×208 grid and the
    same affine to four decimals `[DATA]`. §11's row was corrected in the same commit.
  * *Pick* asserted one of four clauses. The missing `world`-within-1 mm clause had no reference
    point written down anywhere, so one is constructed instead: the default 3D camera has identity
    rotation, sits on +Z and looks down −Z, so the pane-centre pick lands on the top of the scalp
    with the outward normal along +Z — and `locate` 1 mm outward returns null while 1 mm inward
    returns tag 5. That brackets the hit to ±1 mm *and* is §11's `locate` cross-check, through a
    second code path (§6.3's `locate_point` in the worker). The cross-check is made 1 mm inside
    rather than on the surface because a point exactly on a boundary face is a floating-point coin
    toss for a containment test. The slice-index clause is read off the panes themselves with the
    glyph decoder. Note that "all three changed" cannot be literally true for this pick: it is on
    the camera axis through the bbox centre, so only the axial index can move; the test asserts the
    three shown indices are exactly what the picked point implies, and that the triple changed.
  * *A 4-tet mesh with tag colours from a fixture LUT* had no pixel assertion at all — the mesh
    renderer's colour path shipped with a coverage count. It has one now, and it needs no constant
    from the shader: §7.4's headlight gives `P = C·s + t` with `s` and `t` shared by all three
    channels of a pixel, so each sampled pixel is **fitted** against its own tag's colour and the
    residual is the test. Measured residuals are 0.09 and 0.11 of 255; fitting the *other* tag's
    colour to the same pixel needs a negative `s`.
- 2026-08-27 — **`Mesh.label_table` and `MshOptions.tag_name` exist; `read_gifti_labels` and
  `read_msh_opt_names` are gone.** The earlier `tvx-mesh-io` entry above argued for those two
  additive functions and then said what should happen next: *"The integrator should fold them into
  §6.2 — most naturally as `Mesh.label_table: Option<LabelTable>` and
  `MshOptions.tag_name: Vec<(i32, String)>` — and then delete them."* The tag did neither, so a
  frozen crate's real public surface was wider than the contract that freezes it, and the tissue
  names for `ernie.msh` — whose only source is the `.msh.opt` sidecar, the file having no
  `$PhysicalNames` — were reachable only through an undocumented door. Done as described, with §6.2
  edited in the same commit (§12.3). `field_stats` / `field_stats_parts` stay, and are now *named*
  in §6.2 rather than merely present: `tvx-geom` cannot build a `Field` without them and a second
  65536-bin accumulator would be two implementations of one normative rule. A side benefit:
  `load_mesh` no longer parses a `.label.gii` twice — the table rides on the mesh.
- 2026-08-27 — **AGENTS rule 2's missing halves, filled in for six `tvx-geom` functions.**
  `marching_cubes` had **no** test in any crate — a §6.3 export, a §6.4 wasm export and a §6.5.2 op,
  covered only by a `positions.length > 0` smoke check from TypeScript. It has an analytic one now:
  an implicit sphere at two resolutions, asserting area/4πr², enclosed volume by the divergence
  theorem, vertex radii within one voxel of the true surface, and outward winding — with the *change*
  between the two resolutions asserted too, which is what separates "correct" from "close at one
  grid". Measured: area 0.99741 → 0.99936, volume 0.97625 → 0.99371, outward 0.954 → 0.989. Plus a
  real-data test on `final_tissues.nii.gz`, where the isosurface at 0.5 must enclose the labelled
  voxels' own volume (ratio 1.018 — the contour sits half a voxel outside the last labelled centre,
  so slightly over 1 is the correct sign). `face_normals` likewise had none. `elm_to_node` /
  `node_to_elm` / `morton_reorder` / `label_centroids` gained the synthetic half they lacked, and
  `build_topology` / `isolate` / `vertex_normals` the real-data half.
  Two of the new tests are worth naming: §6.3's locality claim ("with file order a per-64-block AABB
  reject at the mid-axial plane visits 4,722,624 of 4,722,625 tets — zero speedup") had never been
  asserted anywhere, and now is — mean block half-extent 83.77 mm in file order against 3.46 mm in
  Morton order, and 73,791 of 73,792 blocks touched against 3,879. And the fixture's *own* locality
  is deliberately **not** asserted: on a 48-tet lattice whose file order already walks cube by cube,
  Morton is measurably *less* local (6.02 mm mean step against 4.91), so a synthetic version of that
  assertion would have been a false one.
- 2026-08-27 — **§11's Surface-invariant row is asserted on both meshes now, with its own split.**
  `ernie-seeg.msh` (2,323,873 nodes — past 2²¹, where a packed 3×21-bit face key aliases) appeared
  only in a doc comment. The new test derives the boundary from the 13.2 M tets and gets 2,629,579,
  then uses `build_topology` to assert the split §11 actually writes down: 202,318 exterior +
  2,427,261 tag-differing interior. Note the two censuses are **not** comparable key for key —
  `extract_boundary` labels a derived face with its *tet* tag while `tag_surfaces` uses the stored
  `1xxx` tri tag — so only the totals and the per-file electrode counts are cross-checked.
- 2026-08-27 — **§9.1 row 10 is met, measured in wasm, and its recorded evidence was wrong.** The
  row's target is a WASM one; Phase 1 measured `plane_cut` **natively** and printed the figure in
  `docs/benchmarks/phase1.md` under a heading carrying the WASM budget — two different numbers with
  one label, which is what kept the miss invisible. Measured properly, the first Phase-1
  implementation was 16.1 ms against a < 15 ms bar, and the row's own evidence cell (2.7 ms axial /
  3.1 ms oblique `[M2Max]`) is a v1 *prototype's* number this implementation does not reproduce —
  4.8× off, and the largest single discrepancy anywhere in §9.
  Two changes to `plane_cut` closed it, both about what the hot loop allocates and moves rather than
  about the maths: the cut polygon is a fixed-size stack buffer instead of a `Vec` per cut tet
  (~63,000 allocate/free pairs per plane on ernie, cheap under the system allocator and not under
  wasm's dlmalloc), and the tag-boundary pass sorts 24-byte keys carrying an index into
  `edge_segments` instead of 48-byte tuples carrying the endpoints. Output is bit-identical — the
  §11 cut-index-equivalence tests are what say so.
  **Now: 12.9 ms axial / 16.6 ms oblique in wasm** (`node scripts/bench-wasm-cut.mjs`), 10.4 / 13.7 ms
  native, and 16.9 / 21.2 ms for the *worker round trip* in Chromium
  (`packages/wasm/e2e/realdata.spec.ts`, which is the measurement Phase 1 shipped none of). Those
  three measure three different things and the benchmarks doc now says so in a table rather than
  letting one stand in for another. The e2e's own assertion is deliberately loose — §9.1 is Phase 3's
  to sign off, and a tight wall-clock bar in CI is a flake generator — so it catches a 4× regression
  and the printed line is the evidence.

## 2026-08-27 — Phase-1 audit and the seams for Phase 2

- 2026-08-27 — **A third pass over Phase 1, clause by clause, recorded in
  `docs/review/2026-08-27-phase1-audit.md`.** The two verification passes asked "does the gate
  reproduce" and got yes. This one asks "which contract clauses does the code satisfy", over 142 rows
  of ROADMAP's three Phase-1 engine/app bullets, §7.5's every binding, §7.2, §7.0, §7.1, §4.7, §5 and
  §8: **97 implemented, 18 partial, 27 missing**, of which 21 are Phase-2/3 features by ROADMAP. The
  one Phase-1-scope hole is **§7.5's pointer interaction — all of it**. `packages/engine/src` installs
  no pointer handler anywhere, so 2D click-to-cursor, wheel-slice, ⌘-wheel zoom, right-drag
  window/level, middle/space pan, `Shift+drag` opacity, 3D orbit/pan/dolly and double-click pick are
  absent, and with them the `interacting` state (§7.2), the `hover` event (§4.7) and §8's `Mouse`
  block, which is wired to an event nothing emits. The keyboard half of §7.5 is complete. Recorded
  rather than fixed: it is one coherent subsystem, it is P2-01 in the ownership map, and it is E-SCENE's.
- 2026-08-27 — **`cancelDataset` is a no-op when no load is in flight.** It used to fall through to
  `#teardown`, terminating a live worker while leaving the dataset in the scene — every subsequent
  `locate` probe on that mesh went unanswered and `heapBytes` went `undefined`, with all four panes
  still drawing it. §4.7 scopes the method to "an in-flight load" and gives `removeDataset` the job of
  closing a dataset; the terminate belonged to the second, not the first. Reachable only by calling
  `cancelDataset` on a finished dataset, which the app never does — so no test changed, which is also
  why it survived two verification passes.
- 2026-08-27 — **One slice-quad half-extent formula, in the renderer.** `TetravoxEngine.#quadHalfFor`
  and `Renderer.#quadHalf` computed the same quantity differently: the engine's, used **only** by the
  pick pass, omitted the pan term. §7.2.3 requires the pick pass to reproduce the main pass exactly,
  so a panned 2D pane could be picked against a quad narrower than the one on screen and a click near
  the edge would return `null` over a visible slice. The engine's copy is deleted and
  `Renderer.quadHalfFor` is the single definition. No golden moves: the quad is planar and coplanar
  with the cursor, so its size changes neither a rendered pixel (the fragment shader discards outside
  the volume) nor an unprojected `world`.
- 2026-08-27 — **`screenshot({background:'transparent'})` clears to zero alpha.** It previously read
  back a frame already cleared to `scene.background`, whose alpha is 1, and returned an opaque PNG for
  a documented §4.7 option. The clear colour is swapped for that one render and restored in a
  `finally`. Punching the background colour out of the returned pixels — rejected: it cannot tell a
  background pixel from a fragment that happens to match it.
- 2026-08-27 — Two smaller ones in the same commit: `removeDataset` re-points a dangling
  `activeLayerId` the way `removeLayer` already did (otherwise `[`/`]` and `v` were no-ops until the
  user clicked another row), and `destroy()` clears `#lastViewProj` / `#lastRects` and the mesh probe
  cache. (That last one was `#locateCache` on `engine.ts` when this was written; the layer split moved
  it to `MeshLayerRuntime.#located`, cleared in `dispose()`, which `destroy()` calls. Same behaviour,
  different home.)
- 2026-08-27 — **`#renderFrame`'s `frame.cpuMs` is cumulative, and is deliberately NOT fixed here.**
  `t0` is taken before the first pane and the event is emitted inside the per-view loop, so in a 2×2
  layout the fourth pane reports the whole frame. Correcting it changes every number in
  `docs/benchmarks/phase1.md`, and re-baselining a published benchmark is not a refactor's business.
  §9's performance pass (Phase 3) owns it; it is in the audit's code-quality section so it is not
  later mistaken for a regression.

## 2026-08-27 — the Phase-2 seams, and who owns what

- 2026-08-27 — **`packages/engine/src` is one file per layer kind, per pass and per program, and
  `packages/app/src/renderer/src` is one directory per panel.** Phase 2 puts four to seven agents
  into two packages that Phase 1 shipped as a 1,057-line `engine.ts` and a 530-line `renderer.ts`,
  and AGENTS rule 3 is disjoint ownership. The seams chosen are the ones the contract already
  describes, so nothing was invented: §4.4's four layer kinds became `src/layers/*` behind a
  `Record<Layer['kind'], …>` registry (the six scattered `if (layer.kind === …)` branches were not
  exhaustive — a fifth kind compiled and drew nothing); §7.2's pass list became `src/render/passes/*`
  behind a `Pass` interface, leaving `renderer.ts` at 134 lines of order, viewports and framebuffers;
  §7.1's "`#include`-style chunks" became `src/shaders/*` with `chunks/{caps,ladder,lut}.ts`; §7.2's
  pass-3 items became `src/overlay/*`. **Behaviour is identical and every golden is byte-identical**,
  which was checked twice over rather than asserted: throwaway tests compared all ten assembled
  shader sources and three composed chrome vertex buffers against the pre-split implementations
  before the old files were deleted, and then the whole e2e suite ran on both Playwright projects.
  A single "god object with a comment saying which agent owns which region" — rejected: a comment is
  not a merge boundary.
- 2026-08-27 — **`CutManager` and `IsolateManager` exist before their GPU sides do.** `plane_cut`'s
  output feeds two unrelated consumers — §7.4's 3D caps and the 2D overlay's `contoursIn2D` /
  `fillIn2D`, where §7.4 says `Cut.edge_segments` "is **not** used in the 3D passes" — and two
  callers would issue two cuts for one plane set, doubling 12.9 ms per drag frame in wasm and letting
  the two disagree about which cut is current. `IsolateManager` exists for §6.5.2's "the client owns
  `maskId` and must `freeMask`": it frees the previous mask **after** the new one lands, frees a
  superseded isolation's mask, and frees on dispose because `removeLayer` leaves the worker alive.
  Both are unit-tested against a fake client that resolves calls by hand, so the ordering a race
  depends on is the test's to choose. Writing them when the first consumer needs them — rejected:
  the second consumer would then have written its own.
- 2026-08-27 — **`docs/PHASE2-OWNERSHIP.md`: seven owners, eleven additive-only shared files, one
  integration order.** Every ROADMAP Phase-2 bullet and every `P2-xx` from the audit is assigned to
  exactly one owner, with its §11 analytic-pixel and golden obligations and its real-data gate items.
  The frozen §12.3 interfaces are **not** shared files — they are closed, and only W-WASM may edit
  them, with an ARCHITECTURE edit in the same commit.
- 2026-08-27 — **W-WASM is not "none": two protocol gaps.** (1) `DatasetRef.fingerprint` has no
  producer — §4.6 requires it, §5 rule 3 forbids computing it on the UI thread, and neither
  `VolumeMeta` nor `MeshMeta` carries the field, so it must be digested in the loader over the input
  bytes before §5 rule 5 drops them. (2) A **volumetric** `GlyphSpec` has no origin source: no §6.5.2
  op returns element centroids or bulk node positions. Surface glyphs need nothing new
  (`SurfacePayload.positions` + `ownerElm` + a field texture), so this one is a scope decision
  E-DERIVED must take before writing the shader. Nine other Phase-2 needs were checked against the
  protocol and are already covered; they are listed in the map so nobody re-files them.
- 2026-08-27 — **`gl/state.ts`: one state tracker, five complete named blocks, no raw depth/blend/cull
  call in a pass.** The audit's code-quality risk 2 survived the pass split: `passes/slice.ts` and
  `passes/overlay.ts` held the same three lines verbatim, `passes/mesh.ts` and `passes/pick.ts` each
  rolled their own set, nothing restored what it changed, and `passes/pass.ts` had codified "a pass
  owns its GL state" as the design. Combined with `renderer.ts`'s additive-only "append a pass to the
  sequence" rule that makes the *fifth* pass (E-DERIVED's contours) and the *sixth* (E-SCENE's gizmo
  items) inherit whatever the fourth left enabled — a merge boundary that only holds by luck. Each
  block now names **every** tracked field (`DEPTH_TEST`, `depthFunc`, `depthMask`, `BLEND`,
  `blendFunc`, `CULL_FACE`, `cullFace`), so a pass's entry state is independent of what ran before
  it, and the tracker issues only the calls that change, so completeness is free per frame. §7.4's
  cap rule — "disable `CLIP_DISTANCE0_WEBGL + i` for the draw of plane *i*'s cap" — is
  `clipDistances(count, except)` here rather than six copies in E-MESH's and E-DERIVED's files; it
  emits no call while the set is empty, which is what keeps it safe on a context with no
  `WEBGL_clip_cull_distance`. **`SCISSOR_TEST` is deliberately not tracked**: `renderer.ts` and
  `engine.ts` set it around panes and frames, and two owners of one piece of state is how a tracker
  goes stale. `Renderer.renderView` applies a block *before* `gl.clear`, because
  `clear(DEPTH_BUFFER_BIT)` is masked by `depthMask` and previously depended on `passes/mesh.ts`
  having restored it. Every golden is byte-identical and the e2e suite passes on both Playwright
  projects — state is state, and each draw sees the same state it saw before. Landing it after the
  Phase-2 branches, when six passes and four owners would have to be converted at once — rejected:
  four is the cheapest this ever gets.

- 2026-08-27 — **`docs/PHASE2-OWNERSHIP.md` amendments, before any Phase-2 branch was cut.** Three
  seams in the first draft would have become merge conflicts. (1) **P2-09 is a frozen-file change and
  it is E-SCENE's, by one named carve-out.** The in-plane cursor nudge needs a new `Engine` member —
  `stepCursor(viewId, steps)` is "±1 voxel along the view normal" and the app may not compute the
  basis (§8) — so the map both assigned P2-09 to E-SCENE and closed `api.ts` to everyone but W-WASM.
  Carving it out beats moving the item to W-WASM: the interface change and its only implementation
  are the same feature, and splitting them across branches that merge two stages apart leaves
  `Engine` with a member nothing implements. The carve-out keeps every other term of the frozen rule,
  including the ARCHITECTURE and DECISIONS lines in the same commit. (2) **The shared-file list was
  short by seven.** By the doc's own definition — a file more than one owner appends to —
  `scene/defaults.ts`, `layers/runtime.ts`, `shaders/index.ts`, `overlay/index.ts`,
  `shaders/chunks/caps.ts`, `app/.../engine/mockEngine.ts` and the new `gl/state.ts` all qualified
  and none was listed; each now carries the in-file banner the other eleven already had.
  `shaders/chunks/caps.ts` in particular sat inside E-SLICE's directory while all four programs read
  it, which its own header had already said was nobody's file. (3) **The "Owners at a glance" table
  contradicted the detail sections** on `panels/`, `keyboard/` and `shaders/chunks/`, and agents read
  the glance table first; it now says which directories are split and where the split falls, and a
  closing clause makes the map total rather than leaving `overlay/*`, `app/.../lib/` and
  `layers/runtime.ts` unclaimed. Also recorded: audit id **P2-11** now appears by name (it is §10's
  whole "missing (Phase 2)" column, not one feature, so its six contents are mapped in a table), and
  "element info" is split *produce* (E-SCENE) from *render* (A-SHELL) instead of appearing twice.

- 2026-08-27 — **The macOS `test` leg runs on push-to-`main` and `workflow_dispatch`, never on
  `pull_request`; ubuntu-24.04 runs on everything.** GitHub bills macOS runner minutes at **10x** the
  Linux rate on a private repo, and the first CI runs showed a full `test` leg is minutes, not seconds,
  so every PR iteration was costing ten Linux runs' worth of budget for a second opinion on a matrix
  whose *authority* is the other leg: §11 makes `ubuntu-24.04` the golden authority, and §11's own rule
  is that a golden passing on macOS and failing on ubuntu must be regenerated on ubuntu. Implemented in
  the **matrix**, {% raw %}`os: ${{ github.event_name == 'pull_request' && fromJSON('["ubuntu-24.04"]') ||
  fromJSON('["ubuntu-24.04", "macos-latest"]') }}`{% endraw %}, so the job list, the steps, every cache and the
  packaged-`.dmg` e2e stay exactly as they were on the events that do run macOS. A job-level
  `if: matrix.os != 'macos-latest' || …` was tried first and is **not a valid workflow**: the `matrix`
  context does not exist in `jobs.<id>.if` (only `github`, `needs`, `vars`, `inputs` do), and the run
  dies in 0 s with "This run likely failed because of a workflow file issue" and zero jobs — measured,
  run 33122604659. `matrix` is evaluated early enough to read `github.event_name`, so dropping the leg
  from the matrix is the mechanism that actually exists. The consequence is accepted and named: a PR green on ubuntu can still turn
  `main` red on a macOS-only failure — the `.dmg` package step and the packaged E2E (ROADMAP Phase-0
  gate 2) exist on no other leg — so macOS is a pre-merge gate on `main` rather than a per-PR one, and
  the fix for such a break is a follow-up PR whose merge to `main` re-runs it. Deleting the macOS leg
  outright — rejected: it is the only place the `.dmg` and its packaged e2e are built, and §12.1
  requires them. Making it `workflow_dispatch`-only — rejected: nothing would then run it by default
  and it would rot. Keeping it on `pull_request` and relying on `paths-ignore` — rejected: this
  repository's PRs touch engine and app code, which is exactly what the leg tests, so it would almost
  never skip.

- 2026-08-27 — **The `chromium-angle` Playwright project is not registered on Linux.** §11's second
  renderer class exists to reach a *platform GPU* — it is the only place `EXT_texture_norm16`, and so
  the R16 branch of the §6.1 ladder, can execute. A GitHub `ubuntu-24.04` runner has no GPU, so the
  project's own fallback assumption ("it still falls back to software and the R16 test skips — the leg
  is then honestly empty") does not hold there: headed Chromium under Xvfb with no GPU intermittently
  hands the page a WebGL2 context that is already gone, and the first shader compile in a fresh page
  fails with an **empty** info log (`vertex shader failed to compile: (no log)`, from
  `src/gl/program.ts`) — the signature of a lost context, never of a GLSL error. Measured on two
  consecutive runs of the same commit (run 33122955835, attempts 1 and 2): attempt 1 failed the first
  `@angle` test, attempt 2 the first two, and the later ones passed in both. Not a product defect and
  not a shader defect: `chromium-swiftshader`, headless, compiles the identical shader and passes every
  one of those same tests on the same runner in the same run, goldens included. So on Linux the leg
  adds no assertion that is not already made — every `@angle` test also runs on the SwiftShader project
  — and adds a flake; `ANGLE_LEG` in `packages/engine/playwright.config.ts` drops it, and
  `TETRAVOX_ANGLE_LEG=1` restores it for a Linux workstation with a real GPU. macOS, where §11 puts the
  leg and where it actually reaches ANGLE/Metal, is untouched. Retrying the flaky tests — rejected:
  `retries: 0` is deliberate in a pixel harness, and a retry would hide a real context loss as easily
  as this one. Forcing the leg to SwiftShader with `--use-gl=angle --use-angle=swiftshader` — rejected:
  it would make the project a duplicate of `chromium-swiftshader` by construction, which is exactly the
  thing §11 says the second renderer class must not be.

- 2026-08-27 — **The app E2E launches Electron with `--disable-gpu` on Linux, alongside the
  `--no-sandbox` §12.2 already required.** On a GPU-less `ubuntu-24.04` runner under Xvfb, WebGL is
  *not* the problem — the renderer string is `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device
  (Subzero)))`, `tvx_ping` round-trips through wasm, and `readPixels` returns `#e5d634` exactly, so
  `phase0.spec.ts`'s drawing-buffer assertions pass. The *display compositor* is: `page.screenshot()`
  comes back with the whole 800×600 canvas box painted **white**, with Chromium's broken-image glyph
  in its corner, while every other pixel of the app — header, footer, the capability table — renders
  correctly (measured on run 33125161134; the artefact is `phase0-dev.png`, and the macOS
  `phase0-packaged.png` in the same run is the correct picture). `--disable-gpu` puts compositing in
  software, where SwiftShader already is, so the frame the test reads back is the frame the page drew;
  WebGL2 survives because `src/main/index.ts` appends `--enable-unsafe-swiftshader` unconditionally,
  and that pair is the combination already measured in `packages/engine/playwright.config.ts`. It is a
  **test-harness** launch arg, in `packages/app/e2e/fixtures.ts`, not a shipped one: a Linux desktop
  with a working GPU composites the canvas normally, and the app already reports `caps.isSoftware` in
  its status bar for the machine that has none. Asserting the canvas only through `readPixels` and
  dropping the screenshot leg — rejected: §11's whole point is that the screenshot and the drawing
  buffer must agree, and on macOS they do.

- 2026-08-27 — **The `test` job is capped at `timeout-minutes: 45`.** A green leg is ~8 min on ubuntu
  and ~5 min on macOS (run `33125834965`), so the cap cannot fire on a working build. It exists for the
  failure mode this suite actually has, which is not a hang: when the engine page never publishes
  `window.__tvxEngine`, every Playwright test still *starts*, waits out its own 30 s timeout and fails,
  ~120 of them per project — the job stays "in progress", billing, for hours while producing the same
  one-line diagnosis over and over. Run `33116778462` spent **3 h 14 m of macOS runner time, at the 10x
  private-repo rate**, on a defect that was fully visible in its first minute, and run `33126921336`
  was heading the same way on ubuntu when it was cancelled by hand. 45 min is five times a green run.
  Lowering Playwright's per-test timeout instead — rejected: 30 s is a *test* budget tuned to the
  slowest legitimate golden, and shrinking it to bound the *job* would trade real coverage for a
  billing property. A shorter step-level cap on `pnpm e2e` alone — rejected as strictly weaker: the
  cache, install and packaging steps can wedge too, and one job-level cap covers all of them.
- 2026-08-28 — macOS CI leg is **workflow_dispatch only** (was: push-to-main + dispatch) — the first push's macOS run took
  3 h 14 m at the private-repo 10× rate and exhausted the account's Actions spending limit; the maintainer's Mac runs the
  full macOS suite locally on every phase, so automatic macOS CI buys nothing; ubuntu-24.04 (the golden authority) stays
  automatic on push and PR. Alternatives rejected: keeping macOS on push (cost), dropping macOS entirely (still useful for
  a manual pre-release check).

- 2026-08-27 — **`DatasetRef.fingerprint` has a producer: `tvxfp1`, in `tvx-core`, called by both loaders
  before the bytes are freed** (W-WASM Phase-2 gap 1). §4.6 required the field, §8 keys the relocate dialog
  on it, and nothing computed it: `VolumeMeta` and `MeshMeta` had no such member and `scene/serialize.ts`
  wrote `''`. §5 rule 3 puts the file bytes out of the UI thread's reach and §5 rule 5 has the parser free
  them before it returns, so there is exactly one line where the digest can be taken — above the
  `read_nifti` / `read_msh` call in `tvx_wasm::{volume,mesh}::load` — and that is where it is taken.
  The algorithm is **FNV-1a-64 over `len` (u64 LE) followed by sampled chunks, finished with `fmix64`**,
  printed as `tvxfp1-<len:16hex>-<hash:16hex>`; the chunks are the whole file up to 8 MiB and three
  non-overlapping 1 MiB windows (head, middle, tail) above it. §4.6's original `"<size>-<sha256 of first
  1 MiB>-<sha256 of last 1 MiB>"` is amended to it in the same commit: **SHA-256 would be a new workspace
  dependency and the dependency set is frozen** (§12.3), and this string identifies a file rather than
  authenticating one. It is written out normatively instead of being delegated to a hasher's default because
  it is persisted in a `*.tetravox.json` and must mean the same thing on every platform and in every future
  build — `^`, `*` and shifts on u64 only, so wasm32 and native agree by construction, and the e2e asserts
  the Rust output against an independent TypeScript implementation of the same spec over the same fixture
  bytes. Two consequences are deliberate and tested: a `.nii` and a `.nii.gz` of one volume share a
  fingerprint (the digest is of the **inflated** bytes, because §5 rule 4 inflates in the worker), and a
  mesh's `.msh.opt` / `_LUT.txt` sidecars are outside it, so recolouring a tissue does not make the file
  look like a different one. An edit to a file over 8 MiB that misses all three windows is not detected —
  the accepted price of not reading 180 MB twice for a dialog that asks "is this the file you moved?".
  Hashing every byte of every file, and hashing on the UI thread — both rejected, the first on the load
  budget (§9.1) and the second by §5 rule 3.

- 2026-08-27 — **Volumetric glyph origins are a new op, `meshCentroids` → `mesh_centroids` →
  `tvx_geom::tet_centroids`** (W-WASM Phase-2 gap 2; §6.5.2 now has **18** ops). §7.4 draws glyphs as
  "one instanced draw … with per-instance origin/direction/magnitude. **No new geometry from WASM**",
  and two of the three cases already had origins — a *surface* glyph reads `SurfacePayload.positions`
  + `ownerElm`, a *cut-plane-restricted* one reads `CutPayload.positions` + `ownerTet`. The
  unrestricted case (interior tets, no cut plane — what `ernie_TDCS_1_scalar.msh`'s `E` over
  5,900,498 elements invites) had none, and the map left the scope call open. **Taken, not closed as
  "surface only"**: the op returns *points*, one per tet, so §7.4's rule stays true — no triangles, no
  normals, no vertex-buffer expansion — and E-DERIVED can bind `positions` as an instance attribute
  and `ownerTet` as the key into the field texture it already builds. `stride` is the density knob a
  4.7 M-element layer needs; `maskId` and `tags` filter **first** so a rare tissue still gets glyphs
  (Muscle is 4,400 tets, 0.09 % of ernie, and gets 69 origins at stride 64), and the count is exactly
  `ceil(surviving / stride)`. Output is in **Morton order**, which is what makes striding a density
  control rather than a spatial bias — measured on ernie's GM, the mean of a 1-in-64 sample is
  **0.0156 mm** from the mean of all 1,340,029 `[M2Max]` — and that number also settles a second
  question: R5's "double-click → region centroid" works for a **mesh tissue tag** through this op, so
  no `meshTagCentroids` is needed. Returning bulk node positions instead — rejected: 847,165 nodes is
  the wrong cardinality for a per-element field and 10 MB to move. A `field`-result extension —
  rejected: it would put geometry in an op whose contract is values.
- 2026-08-27 — **`locate_point` gates candidates on their AABB before the barycentric test.** Found
  while writing `meshCentroids`' cross-check ("a tet's centroid must locate into that tet"): 2 of 48
  sampled ernie centroids located into a **scalp sliver** at (49.3, 16.2, −71.9), ~60 mm away, with
  6·V ≈ 2.5e-7 mm³. The locator's cells must be at least as large as the largest tet — that is what
  makes its 3×3×3 scan exhaustive — so distant candidates are normal, and an f32 barycentric test on a
  sliver at that distance is pure cancellation: it returned `[1019.5, 601.5, 5476.4, 2885.1]`, four
  positive weights, i.e. "inside". The AABB test is exact (a point inside a tet is inside its AABB),
  so it can only remove wrong answers; it is also cheaper than four signed volumes. This matters
  beyond glyphs: `locate` is what R4's gate cross-checks a cut pixel's `TI_max` through, and what
  P2-04's probe rows read. A regression test pins it with the sliver's real coordinates, because the
  failure is a property of those f32 values. Tightening the barycentric `EPS` instead — rejected: the
  weights are not near zero, they are meaningless.

- 2026-08-27 — **`field`'s element values are the file's element order, and `MeshMeta` says whether
  `gmsh - 1` may index them.** Found in the W-WASM re-check of Phase-2 protocol coverage. §7.4 builds
  its element-field texture with `texelFetch(elmFieldTex, …)` per triangle, keyed by
  `SurfacePayload.ownerElm` / `CutPayload.ownerTet` / `meshCentroids.ownerTet` — all **Gmsh element
  numbers** (§6.2). The `field` op handed the tet block out in §6.3's **Morton** order, and
  `tet_perm` never crosses the wire, so no consumer could turn a Gmsh number into a row: R4's gate
  ("`Thalamus_TI.msh` with `TI_max` element colouring on the cut, cross-checked through `locate`")
  was unimplementable, and the failure mode is a cut coloured with *other elements'* values — a
  picture that looks entirely plausible and is wrong, which is the case §11 exists for. `elm_values`
  now un-permutes the tet block, so row `i` is the file's `i`-th element for tris and tets alike, and
  §6.5.2 states the ordering of both `source` kinds as part of the contract. `MeshMeta` gains
  `identityElementNumbers` (true iff §6.2's identity rule holds, i.e. `gmsh_elm_numbers` is `None`,
  which is every reference file and every format without element numbering): it is what licenses
  `gmsh - 1`, so a consumer can detect the exotic case and colour by tag instead of silently painting
  the wrong elements. Shipping `tet_perm` in `MeshMeta` instead — rejected: 19 MB on the wire for
  ernie, to undo a permutation the worker can undo in one pass at query time. Leaving the ordering
  undocumented and letting E-MESH discover it — rejected: no engine code consumes `field` yet, which
  is exactly why W-WASM merges first.
- 2026-08-27 — **`contours` is stored-triangles-only, and that is documented rather than patched.**
  Same re-check: `grey_Thalamus_TI.msh` has 1,340,029 tets and **0 triangles**, so the `contours` op
  answers with zero segments on the very mesh R4 names for mesh-only cross-sections. It is not a gap
  — a tet mesh's `contoursIn2D` tissue boundaries are `cut` → `boundarySegments`, which arrive with
  `fillIn2D`'s polygons on the same latest-wins key, so the consumer makes one call, not two. The
  trap was the silence, so §6.5.2, `surface_contours`' own doc comment and
  `packages/wasm/e2e/contours.spec.ts` now say which producer serves which mesh, on the fixture and
  on `grey_Thalamus_TI.msh` itself. Making `contours` fall back to the tet path — rejected: it would
  need `TetBlocks` in a §6.3 signature that has none, and it would hide the distinction the 2D
  overlay has to make anyway.
- 2026-08-27 — **A 2D pane's in-plane origin is the scene bounding-box centre, not the cursor**
  (E-SCENE, R3). §4.5 defined `SliceView.camera.center` as "relative to the cursor's projection", and
  `sliceViewProj` implemented it literally: the pane's world-to-screen map was a function of
  `scene.cursor`. That is the defect R3 names — *move the crosshair, not the scan*. Under it, setting
  the cursor slides the image and leaves the crosshair pinned to the pane, so a left-click-to-set-cursor
  gesture is not merely wrong but unwritable: the point the user clicked moves away from the pointer as
  the click lands, and R3's gate ("the pixel colour at a fixed screen point away from the crosshair is
  byte-identical before/after the left-drag") cannot be satisfied by any implementation of it. The
  anchor is derived, never stored — the discipline §4.5 already applies to the slice plane — and it is
  the bounds centre because that is the one point in the scene no gesture moves and because it
  **coincides with the cursor at load** (§4.7 auto-centres there), which is why the change moved no
  Phase-1 golden: every one of them is captured with `center = [0,0]` and the cursor on the bbox centre.
  The compensation is applied in one place, `view/geometry.ts`'s `effectiveSliceView`, which
  re-expresses `center` in the cursor-relative frame the renderer already speaks. That was chosen over
  teaching the anchor to `sliceViewProj`, `SlicePass.quadHalfFor`, `SlicePass.#writeQuad` and
  `OverlayPass`'s crosshair placement — four call sites in three files, two of them owned by E-SLICE
  and by the shared pass layer — and it makes `quadHalfFor`'s `paneHalf + |center|` *correct* rather
  than merely unchanged, since that expression always meant "quad centre to pane corner". **One
  follow-up is owed to W-WASM**: the inline comment on `SliceView.camera.center` in the frozen
  `scene/types.ts` still says "relative to the cursor's projection". It is a comment, not a type, so
  nothing compiles differently; §4.5 now carries the normative paragraph and names the reword as
  W-WASM's.

- 2026-08-27 — **A mesh-only scene steps 1 mm per slice, not `bboxDiagonal / 256`** (E-SCENE, R4).
  §7.5's fallback made a wheel notch mean a different distance per file — 1.32 mm on `ernie.msh`,
  0.53 mm on `lh.central.gii`, 0.13 mm on a single electrode — for the one gesture whose value is that
  it sweeps at a rate the user can predict and count. `stepMm` takes the step as an optional argument
  (R4's "(configurable)") and defaults it to `MESH_ONLY_STEP_MM = 1`. The existing §7.5 unit test is
  unchanged and still passes: its bounds have a 256 mm diagonal, where the two rules agree.

- 2026-08-27 — **The 3D pane draws a crosshair marker, and it is a short cross rather than the 2D
  pane's full-span rules** (E-SCENE, R1). R1's gate ends "and the 3D crosshair moves", and Phase 1
  drew no crosshair in a `View3D` at all — `passes/overlay.ts` computed one only for a `SliceView`, so
  the 3D pane had no way to show where the cursor was. The cursor is projected through the pane's own
  view-projection (`worldToPane3D`) and drawn as a ±14 px cross, dropped when it is behind the eye.
  Full-span rules were rejected: in a perspective view they read as two lines floating in space with no
  relation to the geometry, and they cross the orientation letters on all four edges. The marker is
  ~50 px of a 589,824 px pane, three orders below §11's `maxDiffPixelRatio: 0.002`, so **no Phase-1
  golden was regenerated** — `gate3-t1-2x2-chrome` and `gate5-ernie-pick` both still pass against the
  committed PNGs, which is the honest way to add an item to a pane a closed gate photographs.

- 2026-08-27 — **The pointer layer's operations are public methods on `TetravoxEngine`, not private
  event handlers** (E-SCENE, P2-01). Every gesture §7.5 binds — `setCursorFromScreen`, `panView`,
  `zoomViewAt`, `zoomView`, `stepSlice`, `windowLevelDrag`, `opacityDrag`, `orbitView`, `pan3DView`,
  `dollyView`, `pickToCursor`, `hoverAtScreen`, `noteInput` — is a method the class exposes, and
  `PointerLayer` is the only caller of them inside the engine (`TetravoxEngine implements PointerHost`
  is what keeps that honest). §8 requires that "everything the UI can do must be reachable from the
  `Engine` API alone", and a gesture implemented inside a DOM handler is reachable from nothing: not
  from the app, not from a script, not from a test that does not synthesise events. They are appended
  to the concrete engine rather than to the frozen §4.7 `Engine`, because the ownership map gives
  E-SCENE exactly **one** `api.ts` carve-out and it is P2-09's; promoting this set to the facade is a
  W-WASM item whenever the app wants to reach it through the interface rather than the class.

- 2026-08-27 — **`Engine.probe` remembers the last non-empty row per layer at the cursor** (E-SCENE,
  P2-04). A mesh probe is a `locate` round trip, latest-wins on **one key per layer** (§6.3), and P2-04
  points that key at the hover position so §8's `Mouse` block can fill inside its 50 ms budget. That
  alone would blank §8's `Cursor` block — "last click, **persistent**" — every time the mouse moved,
  because `probeRow` serves whatever the last `locate` answered and its world point no longer matches
  the cursor. The memo is engine-side, keyed by layer, filled only for a probe **at** the cursor, and
  cleared by `setCursor`, so it can never describe a point the cursor has left. Two `locate` keys per
  layer was the alternative and was rejected: the key belongs to `layers/mesh.ts`, which is E-MESH's,
  and doubling the in-flight requests to keep a UI panel populated is the wrong end of the problem.

- 2026-08-27 — **§7.5's slice-step snap is along the normal only** (E-SCENE, found by the R1/R3 gate).
  §7.5 says "snap **the cursor's along-normal component** to the nearest voxel plane"; Phase 1 rounded
  all three voxel indices and rebuilt the world point from them, which also dragged the cursor
  sideways to the nearest voxel *centre*. On `vol_asym.nii` one wheel notch after a click moved the
  cursor 1 mm along the normal **and 0.5 mm across the plane**, so §7.5's "moves the cursor by
  `step_mm`" was false and a click-then-scroll walked the crosshair off the anatomy the user had
  picked. The snap now solves for the distance along the normal that puts the stepping voxel index
  (`voxelAxisAlong`, the same derivation §8's corner index uses) on an integer: exact for canonical
  planes, correct for oblique, and it cannot touch the in-plane position. It surfaced only once a
  pointer could put the cursor at an arbitrary in-plane point — before P2-01 every cursor came from
  `setCursor`, a pick, or a step, and the last two are already on the grid.

- 2026-08-27 — **Harness note: two worktrees cannot share the Playwright test-server port.**
  `playwright.config.ts` sets `reuseExistingServer: !CI` on a fixed 5199, so a second worktree running
  `pnpm e2e` silently drives the *first* worktree's Vite — which serves that worktree's source and
  whose `fs.allow` rejects this one's `testdata/`, producing `403 Forbidden` on every fixture and a
  stack trace naming a directory the run has nothing to do with. `TETRAVOX_TEST_PORT` already exists
  for this; Phase-2's parallel branches need to use it (`TETRAVOX_TEST_PORT=59xx pnpm --filter
  @tetravox/engine exec playwright test`). Recorded rather than fixed: the port default is
  `docs/TESTING.md`'s and the integrator's, not E-SCENE's.

- 2026-08-27 — **`background: 'transparent'` is a two-render matte, not an alpha clear** (E-SCENE,
  P2-06). The engine's context is created with `alpha: false` (`gl/context.ts`) — the right default for
  a viewer, since an alpha canvas composites against the page every frame — so the default framebuffer
  has **no alpha channel to read back**: clearing to `[0,0,0,0]` yields an opaque black PNG, which is
  what the Phase-1 audit's fix F4 actually shipped. `screenshot()` now draws the frame twice, over
  opaque black and over opaque white, and solves `α = 1 − (R_white − R_black)`, `C = R_black / α` per
  pixel — exact for the `src·α + dst·(1−α)` blend every pass uses, and it costs a second render only on
  the one `background` mode that needs it. `'white'` stopped being a post-composite at the same time
  (compositing an already-opaque background over white is a no-op, so it returned the dark scene
  colour) and is now simply a clear to white. Flipping the context to `alpha: true` was rejected: it is
  `gl/context.ts`, the integrator's, and it would change how **every** frame composites to fix a
  screenshot mode.

- 2026-08-27 — **A screenshot at a size is a render at that size, and `include` is an `Annotations`
  override** (E-SCENE, P2-06). §7.0.4 measured that `blitFramebuffer` cannot resolve **and** rescale in
  one call, so `width`/`height`/`scale` cannot be a blit; the drawing buffer is resized to what
  `screenshotPlan` computes, the frame is drawn, and the canvas is restored — all inside one task, so
  the compositor never sees the intermediate size. For `target: 'view'` the plan sizes the **whole
  canvas** so that the pane lands at the requested pixels (a 1200 px pane of a 2×2 layout needs a
  2400 px canvas), which is what makes it a render rather than an upscale of 384 px. The `include`
  flags map onto §4.5's `Annotations` for the duration of that render, because the chrome is drawn
  *into* the framebuffer (§8, §11) and a post-process cannot tell a letter from the anatomy under it.
  `conventionBadge` stays `true` throughout: §8 says it is not optional and `include` has no flag for
  it, so a screenshot can never leave the application without its RAD/NEU badge.

- 2026-08-27 — **The R2 zoom gate had to lift itself off the `mmPerPx` clamp** (E-SCENE, found by
  running the suite the way CI runs it). `pointer.spec.ts`'s R2 test falls back to `vol_asym.nii` when
  `TETRAVOX_TESTDATA` is unset — which is exactly what CI does, by design — and that fixture's 8 mm
  extent fits to `max(0.05, …)`, i.e. the **0.05 floor** of R2's [0.05, 20] clamp. One notch in from
  there is a no-op, so "one notch divides `mmPerPx` by 1.2" was asserting the clamp. The test now zooms
  three notches out (about the pane centre, so `camera.center` stays `[0,0]`) before measuring, and the
  "`r` restores the fit" leg zooms **out** rather than in for the same reason. It passed locally
  because the local run has the real data; it would have failed on the first CI run.

- 2026-08-27 — **`serialize()` is told where the scene file will live; it does not guess twice**
  (E-SCENE, P2-07). §4.6 wants `DatasetRef.path` relative to the scene file and §4.7's `serialize()`
  is frozen with no argument, so the one fact the engine cannot derive — the directory the host is
  about to write to — is set on the concrete engine (`TetravoxEngine.setSceneDir`, outside the frozen
  facade, like the rest of P2-01's surface). Unset, it measures from the datasets' own **common
  directory**, which is exactly right for a scene saved beside its data and never worse than the
  absolute path it also always writes. Resolution is the caller's (`load(spec, resolve)` is the
  relocate hook), so the "scene-relative first, absolute fallback" order ships as one exported
  function, `candidatePaths` — one implementation rather than one per host. A Vite `/@fs/<abs>` alias
  is deliberately **not** treated as opaque: it is structurally a path, and treating it as one is what
  lets the §11 harness exercise the relative-path code instead of skipping past it.

- 2026-08-27 — **Restoring a scene is datasets, then layers, then views — in that order** (E-SCENE,
  P2-07). `addDataset` mints a fresh `DatasetId`, so the spec's ids are stale from the first load:
  layers can only be recreated once the old→new map exists, and `activeLayerId` /
  `SliceView.layerVisibility` / `View3D.layerVisibility` only once the layers have theirs. Phase 1
  restored neither and, as `scene/serialize.ts` said at the time, could not have. `remapLayer` also
  rewrites the **second** dataset two layer kinds name — `MeshLayer.isolate.labelVolume` and
  `IsosurfaceLayer.source` — and drops an isolation whose label volume did not come back rather than
  leaving it pointed at whichever dataset now holds that id. A dataset the hook cannot place takes its
  layers with it, so a partly relocated scene opens as the part that resolved.

- 2026-08-27 — **`DatasetRef.fingerprint` is read from the meta, not asserted onto it** (E-SCENE,
  P2-07 / W-WASM gap 1). The fingerprint has to be computed over the input bytes inside the dataset's
  worker (§5 rule 3), and `VolumeMeta` / `MeshMeta` do not carry the field yet — it is W-WASM's, in a
  frozen file E-SCENE may not touch. `fingerprintFromMeta` therefore reads whatever is on the meta,
  accepts only a string and yields `''` otherwise. A cast that *declared* the field would have been a
  lie about the wire; `''` is what §4.6's consumer, the relocate dialog, already reads as "cannot
  verify", and the field lights up the day W-WASM lands with no change on this side.

- 2026-08-27 — **`toTemplate` is derived from `sform_code`/`qform_code`, and only from the form the
  reader actually used** (E-SCENE, P2-10). NIfTI-1 code 4 is `NIFTI_XFORM_MNI_152`, so a volume with
  it is *already* in MNI152 mm and the transform is the identity — which is why the field is still a
  matrix: `MNI305`, or a real registration, slots into the same shape. `headerJson` carries the codes
  **and** the derived `affineSource`, so the check is against the form `affine_of` chose: a volume with
  `sform_code = 2` and a stale `qform_code = 4` is in scanner space, and reporting MNI for it would put
  a coordinate in a paper that is wrong by centimetres. Code 5 (`TEMPLATE_OTHER`) names no template
  and claims nothing. No protocol change, exactly as the ownership map's "explicitly not gaps" table
  predicted.

- 2026-08-27 — **`Engine.nudgeCursor(viewId, dx, dy)` — the one `api.ts` change E-SCENE owns**
  (P2-09, under the single named carve-out in `docs/PHASE2-OWNERSHIP.md`; ARCHITECTURE §4.7 and §7.5
  amended in this commit, as §12.3 requires). §7.5 lists "arrows nudge the cursor" and "PgUp/PgDn
  slice" as two bindings; the frozen facade had only `stepCursor`, "±1 voxel along the view normal",
  so Phase 1's keymap gave all six keys to it and pressing → in the axial pane changed the axial
  **slice**. The in-plane nudge cannot live in the app: the step is along
  `sliceBasis(view, radiological).right` / `.up`, engine geometry that §8 forbids React from
  computing. Shape chosen over an extended `stepCursor(viewId, steps, axis?)`: two independent
  components let one call move diagonally and keep `stepCursor`'s signature — and therefore every
  existing caller and test — untouched. `MockEngine` and `NoGlEngine` both grew the member in the
  same commit, which is what the carve-out's terms require.

- 2026-08-27 — **The voxel-grid snap is one function, applied along whichever direction is being
  stepped** (E-SCENE, P2-09). `stepCursor` and `nudgeCursor` are the same operation in different
  directions, so `view/geometry.ts`'s `snapAlong(ds, world, dir)` is now the single implementation:
  it solves for the distance along `dir` that puts the voxel index `voxelAxisAlong(dir, affine)`
  names on an integer. Applying it per axis is what makes 100 nudges out and 100 back return to the
  starting voxel exactly, in-plane as well as along the normal, and it keeps the property the
  along-normal snap was fixed for earlier today: a step never moves the cursor in a direction the
  user did not ask for.

- 2026-08-27 — **The cut-plane gizmo lives in the 3D pane and manipulates a 2D pane's plane**
  (E-SCENE, §7.5's oblique affordances). A gizmo drawn inside the pane whose plane it rotates would be
  looking at that plane edge-on — at a line — so `showGizmo(viewId)` names the *slice* view whose
  plane is being manipulated and the geometry is drawn in the `View3D`. §7.2's "all clip distances
  disabled" in pass 3 is what keeps it from being clipped by the plane it manipulates, and it is
  drawn **after** the letters and corner block so nothing but the active-pane border covers the thing
  the user is dragging. Its state — which plane, which handle is hot, how many plane-from-3-points
  clicks are outstanding — is engine-private and is deliberately **not** in `Scene`: §4.5 is frozen,
  and a saved `ViewSpec` must not carry "the user was mid-drag on a rotate handle".

- 2026-08-27 — **A rotate handle rotates `normal` and `up` together, through Rodrigues** (E-SCENE).
  Rotating the normal alone leaves `up` pointing out of the new plane, and `sliceBasis` then
  re-orthogonalises it to whatever falls out — so a rotate handle would also *roll* the pane by an
  amount nobody asked for, differently depending on which axis the orthogonalisation branched on.
  `view/geometry.ts`'s `rotatePlane` carries both vectors rigidly and re-normalises, and the e2e
  asserts the property directly: after a 90 px drag on the `rotateU` handle the normal has moved and
  `up` is **unchanged**.

- 2026-08-27 — **The gizmo's hit test and its drawing read the same `handlePoints`** (E-SCENE). Two
  copies of "where is the rotate handle" is how a control becomes a picture of a control: the drawing
  drifts by a few pixels, the grab radius no longer covers it, and the user's cursor sits on a handle
  that does not respond. `overlay/gizmo.ts` exports the three world points once; `drawGizmo` puts
  knobs there and `gizmoHandleAt` measures distance to them, both through the pane's own `viewProj`.
  The e2e finds the handle by **scanning pane pixels with the engine's own hit test** rather than
  through a test-only accessor, which is the same claim from the outside: a handle a user can see is
  a handle a user can reach.

- 2026-08-27 — **`OverlayBuilder` gained `quad()`, and the test page publishes `TetravoxEngine`**
  (E-SCENE, two small consequences of the gizmo). Every Phase-1 overlay item was axis-aligned, so
  `rect()` sufficed; §7.0.6's screen-space quad expansion is not axis-aligned, and the gizmo's ring
  and arcs are rotated segments. And `test/pages/scene.ts` published its engine as the frozen §4.7
  `Engine` while constructing a `TetravoxEngine`, so every spec driving a Phase-2 gesture cast it
  straight back up, once per call; it now publishes the concrete type. Widening only — every `Engine`
  member is still there and no existing spec changed.

- 2026-08-27 — **`.msh.opt` seeding is partial about colormaps, on purpose** (E-SCENE, §7.6). The
  sidecar seeds tag colours and visibility, the field range (`RangeType = 2` and only then, since
  `CustomMin`/`CustomMax` are otherwise whatever the last Gmsh save left behind), the colour bar
  (`ShowScale`), and the colormap — but the colormap table covers only `ColormapNumber = 2`, which is
  what SimNIBS writes in every `.msh.opt` it produces `[DATA]` and is Gmsh's rainbow/jet, plus the
  four numbers whose Gmsh names are a §7.6 `ColormapName` exactly. Every other number leaves the
  layer's own default alone. Guessing at the rest of Gmsh's colour-table numbering would paint a
  field in the wrong colours **silently**, which is the one failure a viewer may not have; a viewer
  that disagrees with Gmsh about a colormap is visible and correctable. Seeding fires only for a
  dataset the host gave a sidecar for (`app/.../lib/sidecars.ts` derives the candidates), so no
  Phase-1 golden — none of which passes one — moved.

- 2026-08-27 — **R2's corner `×zoom` readout appears only off the fit, and measures against the fit
  the user last asked for** (E-SCENE). Two decisions, each forced by a failing test rather than by
  taste. A line that is always present shifts the other three up a row in every pane of every
  picture, i.e. six regenerated Phase-1 goldens — two of them a closed gate's — to print `ZOOM 1.00X`
  under an image nobody zoomed; so at the fit it prints nothing. And measuring against a fit
  **recomputed for the pane's current size** made every pane claim to be zoomed the moment the layout
  changed, which is how it broke gate 5's slice-index decode: that test picks in a 1×1 pane and then
  reads the corner block in a 2×2. `DrawInput.viewFit` remembers what each pane was fitted at
  (`resetView`, and the auto-fit on the first dataset), so "zoom" means what a user means by it and
  `r` always returns the readout to nothing.

- 2026-08-27 — **`page.mouse.wheel` resolves before the page has handled the wheel** (E-SCENE, found
  by running both Playwright projects together). It resolves once the event is *dispatched* to the
  renderer, so a `whenSettled()` immediately after it sees an engine with nothing pending and returns
  at once — and the next `cursorOf` reads the cursor from before the notch. The SwiftShader project
  happened to win that race on every run; the headed **ANGLE** one does not, and §7.5's anti-drift
  test read a one-voxel step as `2.5` — two notches, one reading. `pointer.spec.ts`'s `wheelNotch`
  now waits for the cursor to actually move before settling. Worth recording because it is a property
  of `page.mouse.wheel`, not of this test: any spec that wheels and then reads state needs the same
  wait, and the failure is invisible on the golden-authority project.
- 2026-08-27 — **`heat`'s `truncate` and `inverse`, defined (E-SLICE, §7.3 completion).** §4.2 gives
  `Scale.heat` three knobs beyond the min/mid/max ramp — `negative`, `inverse`, `truncate` — and
  FreeSurfer's own meanings for the last two ("hide the negative tail", "flip the data's sign") both
  collapse into `negative: 'hide' | 'mirror'`, which would leave two frozen fields with no job and
  `color/colormaps.ts` shipping `t = scale.truncate ? 1 : 1`. Each is therefore given the one job
  `negative` does not cover. **`inverse` reverses the colour ramp** (`t → 1 − t`), a property of the
  colours and not of the data, so it applies to both branches and to the negative colormap.
  **`truncate` clips instead of saturating**: `|v| > max` is not drawn, where the default `false`
  keeps the `max` colour. That is exactly the pair Gmsh spells `View.SaturateValues` (1 saturates to
  the custom range, 0 clips outside it), which §4.3's `MshOptions.views[].saturateValues` already
  parses, so the sidecar and the display model agree on one meaning. The clip cannot live in the
  bake — a LUT is defined only over its own range and a sampler clamps rather than dropping — so it
  travels beside the LUT as `BakedLut.clipMax` and the shader discards on it, in the same chunk as
  `Threshold` and therefore reproduced by the pick pass for free. Rejected: leaving both flags inert
  (a frozen field that does nothing is a bug with a schedule), and reading them the FreeSurfer way
  (two spellings of `negative`, and a silent change to `inverse`'s already-shipped behaviour).

- 2026-08-27 — **The colormap LUT is baked at texel centres, `(i + 0.5) / width`, not at endpoints.**
  The shader samples `NEAREST` at `clamp(t, 0, 1)`, which selects texel `floor(t · width)` — whose
  represented value is the centre of that texel, not `i / (width − 1)`. Phase 1 baked at endpoints,
  offsetting every texel by up to half a texel: invisible in a picture, and enough to make §11's
  analytic assertions argue with the driver's rounding instead of with the rendering. The largest
  displayed change is one 8-bit level, well under §11's `threshold: 0.15`; every Phase-1 golden
  passes unchanged. Rejected: choosing analytic test values that land in texel interiors — that
  hides a real off-by-half rather than fixing it, and it does not survive the next person picking a
  round number.

- 2026-08-27 — **`GL_STATE.slice3d` — `showIn3D` planes blend, unlike the rest of pass 1.**
  `docs/PHASE2-OWNERSHIP.md` expected §7.3's planes to draw in the existing `opaque3d` block. §7.3
  fixes three of the five fields ("`DEPTH_TEST` on, `depthFunc(LEQUAL)`, `depthMask(true)`") and says
  nothing about blending, but `opaque3d` has `BLEND` off — and two volume layers on one plane must
  composite in a 3D pane exactly as they do in a 2D one, or `Thalamus_TI_subject_TI_max.nii.gz` over
  `T1.nii.gz` reads differently in the 2×2 grid than in the 3D pane and `VolumeLayer.opacity`
  silently stops working in 3D. The new block is `opaque3d` plus `blend: 'srcAlpha'`. §11's
  exact-100 % assertion is unaffected: at opacity 1 over an alpha-1 fragment,
  `SRC_ALPHA, ONE_MINUS_SRC_ALPHA` reproduces the source exactly, which is what "independence over
  every pixel" measures. Rejected: reusing `opaque3d` (correct for the golden, wrong for the user),
  and per-draw blend calls (`gl/state.ts` exists so no pass issues a raw blend call).

- 2026-08-27 — **The slice pick program is compiled from the frame's own fragment body.**
  §7.2.3 requires pass 4 to reproduce *every* discard of pass 1. With Phase 2's threshold, `truncate`
  clip, per-label palette alpha and 4-tap outline test, a second hand-written pick shader is a
  standing invitation to divergence — the exact failure §7.2.3 names ("double-click lands on
  geometry the user cannot see"). `shaders/slice.ts` now emits `SLICE_FS` and `SLICE_PICK_GATED_FS`
  from one shared head and one shared body, both bound through one exported
  `bindSliceSampling(...)`, so the two programs cannot drift without a compile error. Phase 1's
  `SLICE_PICK_FS` stays in `shaders/pick.ts`, unused by the slice branch and untouched, because it is
  not E-SLICE's file. Rejected: extending `SLICE_PICK_FS` in place (someone else's file), and
  reproducing only the threshold (the outline discard is the one that removes most of the plane).

- 2026-08-27 — **`visibleLabels`, `labelOpacity` and R5's recolour are baked into the palette, not
  branched on in the shader.** The `N × 1 RGBA8` dense-index palette (§7.3) already decides
  background by alpha, so hiding a label is `A = 0`, per-label opacity is a multiply on `A`, and a
  recolour is a new `RGB`. Nothing in the fragment shader learns about any of them. That is what
  makes R5's gate assertion — "hiding a label removes its colour from the pane pixels while others
  are unchanged" — true by construction: exactly four bytes of one texture change, so every other
  pixel is byte-identical without anyone being careful. The palette is keyed **per layer**
  (`labelStyleKey`) because `visibleLabels` and `labelOpacity` are `VolumeLayer` fields, while label
  **colour** is patched into the dataset's `LabelTable`, which is what a `*_LUT.txt` holds and what
  §8's "Save LUT…" exports. R5's selection needs a second `N × 1` table (`R = 255` when selected)
  rather than more rows of the first, because `gl/texture.ts`'s `createLut` builds `N × 1` and that
  file belongs to the integrator. Rejected: a `visibleLabels` uniform array (ESSL 3.00 cannot index
  one dynamically at the 65535-label cap — the same reason the palette is a texture at all).

- 2026-08-27 — **R5's recolour and selection need two `VolumeLayer` fields that do not exist; filed
  with the integrator rather than added (E-SLICE).** `docs/PHASE2-OWNERSHIP.md` closes its R5 row
  with "No frozen-type change is needed: recolouring edits the layer's own `LabelTable`
  (`VolumeLayer.labelLut`, `MeshLayer.label.table`)". **`VolumeLayer` has no `labelLut`** — §4.4 and
  `packages/engine/src/scene/types.ts` carry `visibleLabels`, `labelOpacity`, `labelMode` and
  `outlineWidthPx` and nothing else — and it has no home for a selection either, so the map's claim
  is true of `MeshLayer` and false of `VolumeLayer`. §12.3 closes that file to everyone but W-WASM,
  so the two fields are **filed**, not added:
  * `VolumeLayer.labelLut?: LabelTable` — a per-layer colour override, plus a serialisable form in
    `SerializableLayer` (a `LabelTable` holds a `Map`), so a recolour survives save/load as R5's
    gate requires.
  * `VolumeLayer.selectedLabels?: Uint32Array` — the region panel's selection, plus
    `selectedLabels?: number[]` in `SerializableLayer`, exactly as `visibleLabels` is handled today.

  Until they land, the engine carries both **outside** the frozen surface: label colour is patched
  into the **dataset's** `LabelTable` (which is what a `*_LUT.txt` holds, what §8's "Save LUT…"
  exports, and what every layer on that atlas reads) through `TetravoxEngine.setLabelColor`, and the
  selection lives on the layer's runtime through `TetravoxEngine.setSelectedLabels`. Both are
  appended `TetravoxEngine` methods, not §4.7 `Engine` members, so **A-PROPS cannot reach them from
  React** — §8 requires everything the UI does to go through §4.7 alone. That is the part of R5 this
  owner cannot close, and it is one W-WASM commit away. The palette pipeline behind it is complete
  and tested: `buildLabelPalette(ds, ids, { visibleLabels, labelOpacity })` and `buildLabelAttrs`
  already take the styling as parameters, so the two fields become two arguments at one call site.

- 2026-08-27 — **`Annotations.colorbars` stays `false` by default, even though §11 now requires
  colour bars in every screenshot.** `scene/defaults.ts` is a shared file whose rule is "never change
  an existing default — it moves every golden that layer appears in", and flipping this one moves
  `gate3-t1-2x2-chrome`, `gate3-t1-axial-radiological`, `gate4-t1-oblique`, `gate5-ernie-pick` and
  `gate5-overlay-composite-oblique` — five goldens belonging to `phase1-gate.spec.ts`, "a closed
  record of a passed gate" that this owner may not regenerate. Every Phase-2 golden turns the bars on
  explicitly, so the requirement is met where it is testable. **The default flip is the integrator's
  to make**, in the commit that regenerates the Phase-1 goldens — most naturally the same commit that
  regenerates them on `ubuntu-24.04`, which §11 makes the authority and which has still never run.

- 2026-08-27 — **The label outline is a binary 4-tap test, not §7.0.5's `fwidth`-scaled ramp.**
  §7.0.5 asks for label outlines to "derive a distance-to-boundary from the neighbour-label test and
  `fwidth`-scale the smoothstep, not a binary 'different label ⇒ outline colour'". §7.3's **normative**
  formula, added later and in more detail, is four binary taps at `± 0.5 · outlineWidthPx · duv`, and
  says in the same paragraph that four binary taps "cannot recover a distance … anyway". The two
  cannot both be implemented; §7.3 is the specific, normative, measured one ("2.00 px axis-aligned /
  2.69 px at 45°", "8 taps buy nothing … at 12 % more slice-composite cost"), so it wins and §7.0.5's
  clause is read as an aspiration that its own successor retired. Measured here on
  `labeling.nii.gz` at `outlineWidthPx: 2`: **2.00 px at 0.05 mm/px, 2.01 px at 1.0, 2.01 px at 5.0,
  with 100.0 % of the fill boundary covered at all three** — §11's Label-outline-zoom row wants
  [0.8, 2.9] px and ≥ 99 %. A ramp would need a distance, and the only honest source of one is
  Phase 3's label-minification work (§ROADMAP Phase 3), which owns the sampler this sits on.
- 2026-08-27 — **§7.4's masked barycentric edges select with `mix(vec3, vec3, bvec3)`, never the
  float `mix` and a 1e9 sentinel.** §7.4 states the edge mechanism as `d = bary / fwidth(bary)` with
  `d[i] = 1e9` for a cleared `edgeMask` bit. Written the obvious way —
  `mix(vec3(1e9), bary / fwidth(bary), edgeOn)` — it is wrong, and wrong in a way that looks like a
  geometry bug: the float overload is specified as `x + a*(y - x)`, so a *kept* edge evaluates
  `1e9 + 1.0*(d - 1e9)`, and in f32 `d - 1e9` rounds to exactly `-1e9` for every `d` a barycentric
  distance can produce. The sum is 0, every fragment reports distance zero, and the whole primitive
  is painted in the edge colour — measured on the fixture cap, where the entire cross-section came
  back solid black `[SwS]`. The `bvec3` overload is a genuine per-component select and does no
  arithmetic at all. The bug reached both the surface and the cap path because §7.4 asks for **one**
  edge mechanism for both, so one line fixed both; `test/e2e/mesh-clip.spec.ts`'s cap-diagonal test
  is what catches it, by asserting that a suppressed 2-2 diagonal is *not* the edge colour while the
  quad's real edge is. Keeping the float `mix` with a smaller sentinel — rejected: any sentinel large
  enough to lose the `min` is large enough to annihilate `d`.

- 2026-08-27 — **`CutManager` applies a result that is the newest one *seen*, not the newest one
  *issued*.** §5 rule 6's latest-wins is implemented in `ComputeClient`: one request in flight and at
  most one queued per key, a new request replacing the queued one, and *"an in-flight request has no
  abort flag"* — it runs to completion and its result arrives. The manager's own guard compared the
  returning ticket against the newest ticket *issued*, which is a different thing: during a gizmo
  drag the plane moves every frame, so every result is superseded before it lands and **not one
  cross-section is ever delivered**. Measured on `ernie.msh` at 120 fps against a ~17 ms cut: zero
  cuts applied in a two-second drag, the cap frozen where the drag began; with the fix, 113. The
  guarantee that motivated the guard is kept by comparing against the newest ticket *applied*: a
  snapshot is still never replaced by an older one, `generation` is still monotonic, and removing the
  last plane still burns a ticket so an in-flight cut cannot resurrect the caps. Queueing inside the
  manager instead — rejected: `ComputeClient` already coalesces per key, and a second queue would
  only add a second place for the newest request to be lost.
- 2026-08-27 — **A-PROPS half 1 (volume editor, histogram, Region panel): four choices, and three
  things the frozen model cannot express yet.** (1) **`symmetric ±p99` is read literally** as
  `[-|p99|, +|p99|]`, not as `±max(|p1|, |p99|)`. §8 names one percentile; the preset exists so a
  diverging colormap is centred on zero (§7.6 centres `bwr`/`coolwarm` at 0 when
  `threshold.symmetric`), and folding in `p1` would let a one-sided tail silently widen the window
  the user asked for. (2) **Switching a `Scale` between `linear` and `heat` carries the window
  across** — `[lo, hi]` becomes `[min, max]` with `mid` at the midpoint — rather than re-seeding from
  `Stats`. Re-seeding makes the picture jump every time a user looks at the other kind and discards
  numbers they had just dialled in. (3) **The histogram's x axis is the `Stats` range, never the
  window**, so dragging a window handle cannot move the axis under its own pointer; and handle ties
  go to the **threshold** pair, which sits inside the window by construction. (4) **Probe-driven row
  selection fires on a change of the probed label, not on every probe**: `updateLayer` re-probes the
  cursor, so an unguarded effect undid the selection the user had just made with the very patch that
  made it.
  Three gaps are marked in the DOM rather than faked, and are filed with the integrator: a **label
  volume's colour swatch is read-only** (`data-recolorable="false"`) because its palette is built
  from `VolumeDataset.labelTable`, which is dataset state — no `Partial<VolumeLayer>` can carry an
  edited colour, while a mesh tag's (`tagStyle[t].color`) and an annot's (`MeshLayer.label.table`)
  both can; **every region's count and centroid is `—`** because the `labelCentroids` op (§6.5.2) has
  no producer on the §4.7 facade, and §4.3 keeps `VolumeDataset.data` on the UI thread "for probes
  only", which a count over 256×256×208 is not; and the **histogram's colormap strip is prop-driven**
  and renders a named neutral rail, because `color/colormaps.ts` is not exported from the engine's
  barrel and a copy of the tables in the app would be a second source of truth for every pixel the
  strip is compared against.

- 2026-08-27 — **The app E2E launches with its own `--user-data-dir`.** `src/main/index.ts` takes
  `app.requestSingleInstanceLock()`, and that lock is scoped to the Chromium user data directory,
  which every Tetravox worktree on a machine shares. A second agent running the app E2E in a sibling
  worktree therefore makes this run's Electron **quit with exit code 0** and forward its argv to the
  other agent's window; Playwright reports it as "Target page, context or browser has been closed" at
  the launch site, with no hint of the cause, and every spec in the run fails. Observed between
  `p2/props-volume` and `p2/props-mesh` on 2026-08-27. The two A-PROPS specs pass
  `--user-data-dir=<mkdtemp>` in `LaunchOptions.args` (`collectCliPaths` drops it because it starts
  with `-`, so the §8 argv path is unchanged) and remove it afterwards. Doing it in
  `packages/app/e2e/fixtures.ts` for every spec would be better and is filed with the integrator —
  that file is not A-PROPS's.
- 2026-08-27 — **A-PROPS (mesh / iso / points editors): four decisions, and one frozen-interface
  request left with the integrator.** (1) **The colour picker converts 8-bit hex to §4.1's 0..1
  floats, in `panels/layers/mesh/state.ts`.** §4.1 names `scene/fromMeta.ts` as the only place that
  divides by 255, and that rule is about **wire** colours — `MeshTag.color`, `MshOptions.tagColor`;
  a colour the user just picked in an `<input type="color">` never came off a wire, and R5 requires
  a picker whose edits land in `tagStyle.color`. The round trip is exact because every hex value is
  `k / 255` (§11's "make the colours exact 8-bit values"), so a swatch shown for a tag colour and
  saved back unedited is byte-identical, and `expectPixel`'s "the pixel is exactly the tag colour"
  still holds after a recolour. (2) **A clip plane's 'follow cursor' is app state, and the frozen
  `ClipPlane` should gain a `followCursor` flag.** §7.5 asks for a cut plane that sweeps, and the
  offset that puts a plane through the cursor is `−dot(n, cursor)` — one line, but there is nowhere
  in §4.4 to record *that the plane follows*. It therefore lives in `UiState.clipFollowsCursor` and
  is re-applied from the `cursor` event by the controller, with the arithmetic in a pure, tested
  function rather than in React. **Consequence, filed for W-WASM/the integrator rather than worked
  around: the flag does not survive `serialize()` / `load()`** (§4.6 serialises layers, not app
  state), so a saved scene reopens with the plane where it was but no longer following. The fix is
  `ClipPlane.followCursor?: boolean` in `packages/engine/src/scene/types.ts`, which A-PROPS may not
  edit. (3) **Every editor checks `layer.kind` before it touches a hook.** `LayerProperties`
  dispatches on the kind and a layer's kind never changes, so the hook order is stable per mounted
  instance — and it is what lets `properties.test.tsx` assert the registry at all, since the app's
  vitest project runs under `node` with no DOM. (4) **The three §7.4 async switches get their
  progress state from `whenSettled()`.** The first `edges.surface`, the first element field and the
  first `colorMode:'label'` build the de-indexed variant in the worker; there is no per-layer
  progress event in §4.7, and inventing one would be a frozen-interface change for a spinner. Also
  recorded, because it cost a debugging session each: a `useUi` selector that returns a fresh `[]`
  fallback re-renders forever (React #185 — `useSyncExternalStore` compares snapshots by identity),
  and the tissue/point rows are `div`s with `role="listitem"` rather than `li`s, because
  A-SHELL's `shell.spec.ts` counts `[data-testid="layer-list"] li` and a nested list would break a
  spec this owner does not own.
- 2026-08-27 — **A-SHELL (`p2/shell`): three decisions the §8 shell had to take to reach the
  Phase-2 items, none of which touches a frozen interface.**
  1. **Scene IO is a second, narrower channel on the preload bridge, with its own write
     allow-list.** §8 needs the renderer to read and write `*.tetravox.json`, and §5's bridge
     deliberately has no `readFile`. `main/scene-io.ts` adds one: reads go through the existing
     `tetravox://file/…` allow-list (`paths.ts`), **writes go through a separate list that only the
     Save dialog fills** — being able to read `T1.nii.gz` must never imply being able to overwrite
     it — and both directions are capped at 8 MiB, three orders above a real `ViewSpec` and three
     below `ernie.msh`. That cap is the line between "small JSON" and "a byte channel" written in
     code rather than in a comment. Rejected: a general `readTextFile`/`writeTextFile` pair, which
     would have been an arbitrary-file primitive for anything that gets script into the renderer.
  2. **The shell reconciles layers after `Engine.load`, and the reconcile is designed to become a
     no-op.** Audit **P2-07** records that `applyViewSpec` "does not restore `layers` or
     `activeLayerId`, and cannot as written": the datasets a load re-adds get fresh ids. E-SCENE owns
     fixing that. Until then a saved scene reopens with datasets and no layers, which is not a
     restored scene — so `lib/scene.ts`'s `layersToRestore` asks the engine for the spec layers that
     have no live counterpart, matched by `(datasetId, kind, name)` against a dataset-id map built
     from the path each ref resolved to. When P2-07 lands, `liveLayers` covers the spec and it
     returns `[]`: the same code path, one branch colder. Rejected: waiting for E-SCENE, which would
     have left A-SHELL's persistence gate item untestable for two integration stages.
  3. **The `.msh.opt` chip lives in `app/.../ui/`, not in the mesh property editor.** §7.6 and the
     ownership map split that feature — E-SCENE seeds from `MeshMeta.opt` in `fromMeta`, A-SHELL owns
     the chip and Reset — but the natural home for the chip is A-PROPS's `panels/layers/mesh/`.
     `ui/MshOptChip.tsx` is therefore a self-contained component the shell mounts in the right-hand
     column, and it is exported so A-PROPS's tissue table can render the same one rather than build a
     second. One implementation, one owner, no shared-file edit.

  Also recorded, because both were found by running the real data rather than by reading the
  contract: **`DatasetRef.name` is `VolumeMeta.name`, which the loader derives from the source URL
  and which is the whole absolute path on ernie `[DATA]`** — the Save dialog was about to offer
  `_Users_idohaber_…_T1.tetravox.json` — so `defaultSceneName` and the relocate row take the
  basename; and **`e2e/fixtures.ts` now gives every launch a private `--user-data-dir`**, because
  `app.requestSingleInstanceLock()` is keyed by the userData directory, which for an unpackaged
  Electron app is shared by every checkout of this repo on the machine. While another one holds it a
  launched app quits **before creating a window**, and Playwright reports "Target page, context or
  browser has been closed" with `exitCode 0` — a failure that looks like a crash in the code under
  test and is not one. Reproduced against a second worktree's e2e run; the same shape appears in CI
  the moment two jobs share a runner.
- 2026-08-27 — **R5's per-region edits are `VolumeLayer` fields, not `VolumeDataset` mutations**
  (Phase-2 integrator, applying the identical need filed by E-SLICE, A-PROPS and E-SCENE). Three
  branches arrived saying the same thing in three shapes: `VolumeLayer.labelLut?: LabelTable`
  (E-SLICE), `VolumeLayer.labelColors?: Record<number, vec4>` (A-PROPS, E-SCENE), and "the colour
  edit does not round-trip" (all three). What all three are about is one clause of R5 — "edits
  persist in the scene" — colliding with one clause of §4.6: **a `LabelTable` is not serialised**,
  it is re-derived from the dataset and its LUT on load. E-SLICE's implementation wrote the new
  colour into `VolumeDataset.labelTable`, which is correct about where a *file's* colours live and
  therefore loses the user's edit on the next open. So the frozen `VolumeLayer` gains
  **`labelColors?: Record<number, vec4>`**, an override the palette builder prefers over the table,
  and **`selectedLabels?: number[]`**; `ClipPlane` gains **`followCursor?: boolean`** for A-PROPS's
  identical filing about a clip plane's follow flag. Consequences worth stating: the dataset's table
  is never mutated, so the file's own colours stay readable underneath and a **per-row Reset is
  deleting a key** rather than re-parsing a LUT (`setLabelColor(…, null)`); "Save LUT…" merges the
  override over the table; and `Engine.setLabelColor` / `setSelectedLabels` / the app's
  `setClipFollowsCursor` are now `updateLayer` underneath, which is what makes §8's "everything the
  UI can do must be reachable from the `Engine` API alone" true of R5 without promoting three
  convenience members to the frozen facade. Rejected: `labelLut?: LabelTable` — a `LabelTable` holds
  a `Map`, so it would need its own entry in `SerializableLayer` alongside `visibleLabels`, and it
  duplicates the whole table to record one changed colour. Rejected: keeping the flag in the host's
  UI store (A-PROPS's workaround) — a saved scene that reopens with the plane where it was but no
  longer following did not round-trip. `selectedLabels` is a plain `number[]` rather than a
  `Uint32Array` deliberately: a selection is a handful of ids edited click by click, not a filter
  over up to 65535, and JSON here keeps `SerializableLayer` a straight `Omit` of one field.
- 2026-08-27 — **`Engine.labelCentroids(layerId)` — §6.5.2's op finally has a producer** (Phase-2
  integrator, from A-PROPS's filing; §4.7, second and last Phase-2 addition to the frozen facade
  after E-SCENE's `nudgeCursor`). The op has existed since Phase 1 and returns exactly what R5's row
  asks for — `{ id, centroid, count }[]` — and nothing on the facade called it, so the region panel
  rendered `—` for every count and its double-click had nowhere to jump. The app cannot compute
  either itself: §4.3 keeps `VolumeDataset.data` on the UI thread "for probes only" and a scan of
  256×256×208 voxels is not a probe, while §8 forbids the logic living in React regardless. The
  engine converts the op's **voxel** centroid to world RAS on the way out (§4.1's one-conversion
  rule) and caches the answer per `(datasetId, volumeIndex)` — one pass over the volume per atlas per
  session, shared by every layer drawing it, dropped with the dataset. A layer that is not a label
  volume, or whose worker is gone, resolves to `[]` rather than rejecting, so the panel stops asking
  and keeps rendering `—`.
- 2026-08-27 — **`@tetravox/engine` re-exports `sampleColormap`, `isColormapName`, `scalePosition`
  and `fallbackLabelColor`** (Phase-2 integrator, from A-PROPS's filing). §8 puts "the current
  colormap painted along the x axis" under the histogram, and that widget is DOM in `packages/app`,
  which had no way to ask the engine what a colormap looks like. A copy of the tables in the app
  would be a second source of truth against the pane the user is comparing the strip to. These are
  pure functions over §4.1 values and touch no GL, so exporting them costs nothing and closes the
  gap; `packages/engine/src/index.ts` is the integrator's file, not a frozen one, so this needed no
  carve-out. Found on the way in, and worth writing down because the types do not say it:
  **`sampleColormap` returns RGB 0..255, not §4.1's 0..1** — the colour tables are stored the way
  §7.6's `.json` colormaps and every LUT file write them, and only `MeshTag.color` / `LabelEntry.color`
  are normalised at the wire. A second `× 255` in the app saturated every channel and painted the
  strip white, which is how it was caught.

## 2026-08-27 — Phase 2, E-DERIVED (contours, `fillIn2D`, glyphs, isosurfaces, points)

- 2026-08-27 — **Glyph origins are surface-and-cut-plane only; W-WASM gap 2 closes as "none".** The
  map asked E-DERIVED to decide this "before writing the shader". Decided: no new §6.3 function, no
  new §6.5.2 op, no protocol change. §7.4 already says "**No new geometry from WASM**", and both
  origin sources it leaves open are enough — a de-indexed `SurfacePayload` gives a per-triangle
  centroid and its `ownerElm`, and `CutPayload` gives the same for the `clipToCutPlane` case. The
  shader takes triangle `uFirst + gl_InstanceID · uStride` and averages its three vertices, reading
  them out of an `R32F` table that is the payload's own `positions` array uploaded unchanged, so the
  origin costs no CPU work and no extra memory beyond one texture. What is *not* served is the
  unrestricted interior case — glyphs on tets no surface and no plane touches — which is the case
  `ernie_TDCS_1_scalar.msh`'s `E` over 5,900,498 elements invites and which would need element
  centroids from `tvx-geom`. Rejected for v1 on two grounds: the picture it draws is a solid block of
  arrows nobody can read, and every reference workflow (a field on the GM surface, a field on a cut)
  is already covered. If Phase 3 wants it, it is a `field`-result extension and it is W-WASM's.
- 2026-08-27 — **The derived pass runs between `mesh` and `overlay`, not appended after it.**
  `renderer.ts`'s shared-file rule is "append a pass to the sequence in `renderView`; **never
  reorder**", and appending literally at the end would put `fillIn2D`, points and isosurfaces on top
  of the crosshair and the corner info. §7.2 is unambiguous about where they belong — points,
  isosurfaces and cut caps are **pass 1**, contours are **pass 3**, and R4 says the mesh fill draws
  over the base volume and under the crosshair — so the only placement the contract allows is before
  the overlay. No existing entry moves: `slice` → `mesh` → `overlay` keep their order and their
  relative order, and the new call is one line between two of them. The pass enters a complete
  `gl/state.ts` block and disables every clip distance, so it inherits nothing from pass 2 and leaks
  nothing into pass 3. Drawing contours in the overlay pass's own buffer instead — rejected: the
  overlay is "one buffer, one draw" of screen-space chrome geometry, and instancing 200,000 boundary
  segments through a CPU-built vertex list is exactly the per-element work §5 rule 7 forbids.
- 2026-08-27 — **`fillIn2D` and `contoursIn2D` default to `true` when a mesh is opened**, changing
  two Phase-1 defaults in `scene/defaults.ts` against that file's "never change an existing default"
  rule. R4 states it outright ("Default when a mesh is opened: fill **and** contours on"), and
  The 2026-08-27 maintainer requirements (consolidated below on 2026-09-11) say a maintainer requirement wins over the contract
  where they conflict. The rule's stated reason — "it moves every golden that layer appears in" —
  does not apply: Phase 1 drew no mesh in any 2D pane, so no committed golden contains one, and
  `gate2` / `gate5`'s mesh scenes are `3d-only` where no cut is requested at all.
- 2026-08-27 — **A per-face value reaches the fill shader as a table texture, never as a per-vertex
  attribute.** The cut's `tag` and `ownerTet` are one texel per triangle in `R32UI`, fetched at
  `gl_VertexID / 3` — §7.4's own mechanism for a de-indexed draw — and the `tag` upload is a
  zero-copy `Uint32Array` view over the worker's `Int32Array`. Expanding either to three vertices on
  the UI thread would be 62,966 triangles of per-element work per sweep step (§5 rule 7, AGENTS rule
  7) and 12× the bytes. The tag *colour* is then a `tag → RGBA8` LUT indexed by the raw tag rather
  than by a dense remap: tags are not contiguous (tag 4 is absent from ernie) and reach 2102 on the
  SEEG meshes, so the direct table is 8.4 KB against a remap plus a search. Alpha in that LUT carries
  `tagStyle` visibility and opacity, which is what makes R5's "hiding a tag removes its colour while
  the others are unchanged" true by construction rather than by a second draw.
- 2026-08-27 — **`derived/cut-source.ts` ships the `CutSource` contract *and* a worker-backed
  implementation, rather than waiting for `compute/cut-manager.ts`.** The four methods
  (`requestCut` / `getCut` / `onCut` / `releaseCut`, latest-wins per `(datasetId, key)`, keys
  `pane:<viewId>` and `3d-clip`) are the shape agreed with E-MESH, and E-MESH owns the file that will
  implement them. But R4 is a **gate item on this branch**, with real-data pixel assertions and a
  measured sweep, and the integration order lands E-MESH one stage earlier — so a branch that only
  had a fake would ship an untested feature. `PaneCutSource` implements the interface over the `cut`
  op directly; swapping it for `CutManager` is one construction site in `engine.ts` and nothing else,
  because nothing else names the implementation. It requests `recycle: false` throughout: the
  recycled path hands geometry back through the worker's own `CutOut` pool, which only E-MESH's
  GPU-side cap uploader can read, and §6.4 calls the buffers path "the correctness reference".
- 2026-08-27 — **`defaultLayerFor` takes an optional `kind`.** `Engine.addLayer({ kind: 'iso' })`
  could not work before it: the facade built the layer from `defaultLayerFor(id, ds)` and then
  re-imposed `kind: base.kind`, so a caller-requested kind the function never produced was silently
  replaced by the dataset's. One optional parameter, defaulting to the dataset's own kind, leaves
  every Phase-1 call site unchanged and makes `layers/registry.ts`'s exhaustiveness over §4.4's four
  kinds reachable rather than theoretical.
- 2026-08-27 — **The `PaneCutSource` stand-in above is gone; `CutManager` is the implementation**
  (Phase-2 integrator, stage 4 of the merge). The entry above predicted the swap would be "one
  construction site in `engine.ts` and nothing else, because nothing else names the implementation",
  and that is what it was. `derived/cut-source.ts` is now the consumer's *view* of E-MESH's manager —
  its `CutSnapshot` / `CutRequestOptions` types re-exported, the four-method `CutSource` interface,
  and a type-level `CutManager extends CutSource` assertion that goes red in `pnpm typecheck` rather
  than in a Playwright run three stages later. `derived/cut-source.test.ts` was rewritten to assert
  the same four guarantees against the **real** manager through that interface, so the seam is
  pinned rather than claimed. What the stand-in's tests covered is covered there or in
  `compute/cut-manager.test.ts`, which is a superset.
- 2026-08-27 — **A `.msh.opt` tag colour is seeded into `tagStyle` only where the dataset's own tag
  does not already carry it** (Phase-2 integrator, found by A-PROPS's real-data tissue-table spec at
  the merge). E-SCENE's §7.6 seeding wrote `opt.tagColor[t]` into `MeshLayer.tagStyle[t].color` for
  every tag, reasoning that "an edit needs somewhere to live and a Reset something to put back".
  §6.2's ladder has already resolved that same colour onto `MeshTag.color` whenever the sidecar
  reached the loader — which is every real open — so the layer slot R5 reserves for the **user's**
  edit arrived pre-filled with the file's own colour. The consequence is not cosmetic: A-PROPS's
  per-row Reset and its `data-recoloured` marker exist to say whether a tag has been changed, and
  they could no longer tell a seed from an edit; nor could a `*.tetravox.json`, which would record
  an "override" nobody made. The Reset does not need the pre-fill either — it deletes the override
  and `tagColor()` falls through to `MeshTag.color`, the same value. So the seed now skips a colour
  that is byte-identical to the dataset's (§4.1's 0..1 quadruple round-trips exactly, so this is
  `===`, not a tolerance), and still seeds one where the tags were built without the sidecar, which
  is what E-SCENE's own unit fixture exercises. `tagStyle.visible` is seeded unconditionally: there
  is no `MeshTag.visible` for it to duplicate. This is the mesh half of the same rule the volume
  half now follows with `VolumeLayer.labelColors`: **the file's colours live on the dataset, the
  user's live on the layer, and a Reset is deleting a key.**
- 2026-08-27 — **`whenSettled()` draws once even when nothing is dirty, and waits for at most one
  vsync per call** (Phase-2 integrator, both found by running E-DERIVED's R4 specs on the merged
  tree). §7.2 makes this method mean "what you asked for is on screen", and it was not quite either
  thing. **(1)** With nothing dirty it returned without drawing, so a resource that only a *draw*
  discovers — the element-field table `fillIn2D` reads through `ownerTet`, the surface tables a
  glyph's origins come from — had not even been requested yet. Measured on `Thalamus_TI.msh` with
  `TI_max` on the cut: the frame after `whenSettled()` was the **tag** colouring and the frame after
  that was the colormap, so a pixel assertion or a golden taken at the documented moment
  photographed the wrong picture — the failure mode §11 exists to prevent. It now draws once, and
  the existing loop waits for whatever that registers. **(2)** Every repaint inside the loop waited
  a full `requestAnimationFrame`. The first one should: it lets the pump's own scheduled render
  happen instead of being duplicated. The ones after it are reached only because a worker result
  dirtied the frame again, and there is nothing left for a vsync to coalesce — while the wait costs
  a display frame each. R4's 20-step sweep paid two per step, which quantised a 12.9 ms cut plus its
  draw into **33.3 ms — two 60 Hz frames** — and put the measurement at 30.0–33.3 fps against R4's
  ≥ 30 bar, i.e. a gate that was measuring the display and flaking on it. One vsync per call: the
  same sweep is **44–47 fps over three runs** (median step 20–23 ms), which is the round trip R4
  actually names.
- 2026-08-27 — **A test that dispatches N inputs must wait for N to be handled, not for N to be
  sent** (Phase-2 integrator; E-SCENE recorded the same property for `page.mouse.wheel` and it is
  true of `page.keyboard.press` too). `pointer.spec.ts`'s R2 clamp test pressed `+` eighty times in
  a tight loop and asserted the 0.05 mm/px floor; on the headed ANGLE project one press occasionally
  outran the handler and the value landed at **0.06** — one 1.2× step short — while SwiftShader won
  the race every time. It now presses until the clamped value is observed, with a generous bound, so
  the assertion after it still fails if the clamp itself is wrong. Worth recording as a rule rather
  than a fix: on the golden-authority project this class of flake is invisible, so it will keep
  arriving through the GPU leg.

- 2026-08-27 — **E2E is windowless by default on macOS, and gives up no GPU coverage.** `pnpm e2e`
  launched ~20 visible windows, stealing the focus and re-tiling the developer's workspace each time.
  Both suites now run without one, gated on `TETRAVOX_E2E_OFFSCREEN=1` (set by `packages/app`'s
  `e2e/fixtures.ts` on darwin) with `TETRAVOX_E2E_HEADED=1` as the debugging opt-in; a user launch is
  unaffected. **Engine `chromium-angle`: `headless: false` → `headless: true`.** The leg was headed
  because that is how it reaches the platform GPU — but it is `channel: 'chromium'` (the full browser
  rather than Playwright's headless *shell*) that does that, not the window. Measured `[M2Max]`:
  headless full Chromium reports `ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Max)`, `norm16` **true**,
  timer query true, `MAX_TEXTURE_SIZE` 16384, `MAX_DRAW_BUFFERS` 8, 36 extensions — identical to headed,
  against the headless shell's SwiftShader / false / 8192 / 6 / 29; the `@angle gate 6` R16 test runs and
  passes. `--use-angle=metal --enable-gpu --ignore-gpu-blocklist` and an explicit `--headless=new`
  changed nothing and are not passed. **App: a `BrowserWindow` that is never shown**, plus
  `app.dock.hide()` — same caps, 29/29 in both the `dev` and `packaged` projects, `page.screenshot()`,
  in-page `readPixels`, `setContentSize` and rAF all unaffected, gate timings 12.8 ms progress / 4.9 ms
  cancel against 200/500 ms budgets. Electron OSR (`webPreferences.offscreen`, with and without
  `useSharedTexture`) also passes 29/29 on ANGLE/Metal and was **rejected on cost**: it made the §12.1
  orbit benchmark read `gpuMs` 3.52/4.07 ms @1x/@2x against 2.02/3.32 for a never-shown window and
  doubled `cpuMs` median, so the mode that runs the benchmark would be the mode that inflates it; it
  also pins rAF to `setFrameRate` (61 Hz vs 122) and made `Page.captureScreenshot` disagree with
  `capturePage()` on the same frame (5,188 B vs 17,065 B). A shown window parked off-screen
  (`setBounds({ x: -10000 })`) — **rejected as measured-false**: macOS returned `x: -1240` and
  `CGWindowListCopyWindowInfo` listed the window on screen at `761,48,741x864`. `[M2Max]`
  `scripts/e2e-quiet-check.sh` is the standing proof (86 samples, frontmost unchanged, no window).


- 2026-08-27 — **The windowless-E2E proof had two holes: the focus check failed open, and the GPU leg
  could not fail.** Review of the entry above. (1) `scripts/e2e-quiet-check.sh` read the frontmost app
  with `osascript … 2>/dev/null` and used its stdout with no status check. Without Automation
  permission for "System Events" — a fresh machine or a CI runner, exactly who runs this script —
  `frontmost` returns the empty string, `BEFORE` and `AFTER` compare equal, the STOLEN/MOVED greps run
  over an empty file, and all three focus assertions pass **vacuously** while the script prints `PASS`:
  a window-only check wearing the badge of a focus check. Reproduced with a stub `osascript` that exits
  1 like a denied prompt — the old script printed `frontmost before = <unknown> … 0 samples … PASS`,
  exit 0. An empty reading (first, last, or any sample in between) is now **exit 2** with the
  permission instructions, as is a command that ends before the first 0.5 s tick; unreadable samples
  are recorded as `<unreadable>` rather than dropped, so "no samples" cannot masquerade as agreement.
  (2) `caps.spec.ts` was untagged, so `chromium-angle`'s `grep: /@angle/` excluded it: the `[caps]`
  block in that project's output was the *SwiftShader* leg's, and nothing on the ANGLE leg ever
  asserted the renderer. The only in-suite signal that the leg still reached the GPU was `@angle
  gate 6` **not skipping** — a silently skipping test, which is the failure mode §11 exists to prevent
  — and §2.1 had just removed the incidental cue of a window on screen. A third caps test, tagged
  `@angle` and skipped by project name elsewhere, now logs that leg's own capabilities
  (`capabilities-angle.json`) and asserts `isSoftware false`, `rendererClass 'angle-metal'` and
  `norm16 true`. `[M2Max]` it passes on `ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Max, Unspecified
  Version)`; forcing that leg onto `--use-angle=swiftshader` turns it red with the renderer string in
  the message, and in that same run gate 6's R16 branch skipped itself — the empty-leg shape, now
  caught. `TETRAVOX_ALLOW_SOFTWARE_ANGLE=1` downgrades it to a skip for a runner with no GPU (the
  mirror of `TETRAVOX_REQUIRE_PACKAGED=1`, opposite default); `ci.yml` sets it on Linux only, so a
  hosted macOS runner that cannot reach Metal is a red leg naming the variable rather than a green
  empty one. Standing proof re-run after `pnpm package`, with `TETRAVOX_TESTDATA` exported and
  `TETRAVOX_REQUIRE_PACKAGED=1`: 87 samples, frontmost `ghostty` throughout, no window on screen,
  51 + 28 + 58 green. **`TETRAVOX_TESTDATA` is part of the recipe**, not decoration: without it the
  engine reports 19 passed / 11 skipped against 28 / 2 — the R16 gate among the skips — and the quiet
  check still prints `PASS`, because it proves what the run *showed*, never what the run *covered*.
  (The GPU assertion is the one part that does not depend on it: it passes in that run too, so a
  testdata-less suite can no longer hide a software leg either.)


- 2026-08-27 — **`GlyphSpec.origins: 'surface' | 'volume'` — the frozen field W-WASM's gap-2 op left
  unreachable.** W-WASM took gap 2 rather than closing it as "surface only": `meshCentroids` ships,
  and `docs/ARCHITECTURE.md` §6.5.2 already calls it "glyph origins for a **volumetric**
  `GlyphSpec`". Nothing named which spec asked for them, so the op had no consumer and
  `ernie_TDCS_1_scalar.msh`'s `E` over 5,900,498 elements could only be drawn on the surface — the
  one place §7.4's own rationale says the interesting arrows are not. `origins` is that name, in
  `packages/engine/src/scene/types.ts` (frozen, §12.3) with the §4.4 and §7.4 ARCHITECTURE edits in
  this commit. **Optional, defaulting to `'surface'`**: every existing scene, golden and
  `ViewSpec` on disk keeps its meaning, and `serialize()` needs no migration.
  Rejected: a *runtime* uniform selecting the table. The two tables are indexed differently — one
  origin per de-indexed triangle against one per tet — so the choice is constant for a draw and a
  uniform would pay a branch and a dead texture binding per instance to re-decide it. It is a
  `ProgramVariants` define (`TVX_GLYPH_VOLUME`), which is what §7.1 already does for `isLabel` and
  the clip-plane count. Also rejected: inferring `'volume'` from "the mesh has tets and no visible
  tri tags". A viewer must not guess which arrows the user meant.
  **The tag restriction moves from the shader to the request, and that is the substantive
  difference.** The surface path tests `faceTag` against the tag LUT's alpha per instance; the
  volume path cannot, because the op filtered before it strided and nothing per-origin is left to
  test. So `visibleTetTags(layer, ds)` builds the op's `tags` argument, hidden tissues cost nothing
  (their centroids are never computed, let alone shipped), and **every** tet tag hidden is a draw the
  engine skips rather than a request it makes — an absent `tags` means "no filter" to
  `tet_centroids`, so asking with an empty list would light the whole mesh up.
  Tri tags are excluded from that list. Not, as an earlier draft of the comment claimed, because
  including them "filters out every tet": `tet_centroids`'s `keep_tag` is
  `tags.is_none_or(|list| list.contains(&t))`, an allow-list, so an unmatched tri tag is simply
  inert. The real reason is narrower and worse — a mesh that numbers a tri tag the same as a tet tag
  would have the visible tri tag **re-admit the hidden tet tag**, silently undoing an R5 hide. The
  comment is corrected to say so.
  `subsample` keeps its §4.4 meaning in both paths but is applied in different places: the surface
  path strides in the shader (`uStride`), the volume path hands the same number to the op and then
  draws row *g* (`uStride = 1`), because striding an already-strided list would take one in
  `stride²`. `{ maxCount: n }` is an upper bound rather than a target on the volume path — the op
  strides over *surviving* tets, so a tag filter yields fewer than `n` — which is the same trade
  §6.3 already recorded for filtering before striding.


- 2026-08-27 — **The §8 status bar may never change height, because it resizes the drawing buffer.**
  Found by the first test that drives the app's canvas with a real mouse
  (`packages/app/e2e/pointer-realdata.spec.ts`), which is the seam between E-SCENE's P2-01 pointer
  layer and A-SHELL's `ViewGrid` and belonged to neither owner. `interacting` (§7.2, P2-02) is
  entered on `pointerdown`; A-SHELL's status bar reports it, because §7.2's "never degrade silently"
  is only true if the bar says so; the bar is `flex-wrap` and sits directly under the view grid,
  whose `ResizeObserver` owns `canvas.width/height`. So the two extra readouts wrapped the bar to a
  second line, it grew **24 px → 41 px**, the canvas shrank **837 → 820** device pixels, every pane
  re-fitted, and the world point under a *stationary* pointer moved **4.5 px ≈ 2.93 mm** `[M2Max]` —
  measured, not estimated: R1's gate asserts ±½ voxel and the drag landed 2.93 mm out, and R3's "the
  pixel colour at a fixed screen point is byte-identical before/after the left-drag (the scan did not
  move)" was false of every pixel, because the whole viewport had resized. On every gesture, in the
  shipping app, and in no test: `packages/engine/test/e2e/pointer.spec.ts` proves R1–R3 on
  `test/pages/scene.html`, where there is no status bar, and A-SHELL's own status-bar tests assert
  the readouts' *text*.
  The fix is a layout invariant, not a workaround in the pointer layer: `.tvx-strip` (a new
  `index.css` component) pins the bar to one non-wrapping 24 px row and scrolls horizontally instead
  of reflowing. Rejected: making `ViewGrid` ignore resizes while a gesture is live — that defers the
  jump to `pointerup` rather than removing it, and leaves the drawing buffer disagreeing with the
  pane rects in between, which `readPixel` reads as `0,0,0,0`. Also rejected: hiding the `interacting`
  readout — §7.2 requires it to be visible. The regression is asserted as what it is, a *layout*
  invariant: canvas size and `paneRect` are read with the button down and compared to their idle
  values, which is the only assertion in either suite that would catch the next chrome element that
  grows during a gesture.


- 2026-08-27 — **`sourceName` decoded after splitting, so every dataset opened by the app was named
  by its whole absolute path.** A-SHELL filed it as an observation ("`VolumeMeta.name` /
  `MeshMeta.name` is the whole absolute path on real data `[DATA]`") and worked around it in
  `defaultSceneName` and the relocate row; it is a loader defect, not a display choice, and it is
  fixed at the source. `datasets/source.ts`'s `fileUrl` builds `tetravox://file/${encodeURIComponent(path)}`
  (§5 directive A2), so **every separator in a real app URL is `%2F`** and the last *literal* `/` is
  the one after `file`: `path.slice(path.lastIndexOf('/') + 1)` returned the entire encoded path and
  `decodeURIComponent` then handed back `/Users/…/m2m_ernie/T1.nii.gz` as the file's *name*. That is
  what §8's layer panel, the info panel, a colour bar's title, a `ViewSpec`'s `DatasetRef.name` and
  the relocate dialog all read. It survived Phase 1 and Phase 2 because the §11 harness serves the
  reference dataset over Vite's `/@fs/<abs path>`, whose separators are **literal**, so every engine
  test took the basename correctly; and because the one app test that looked
  (`scene-realdata.spec.ts`) re-derived the basename itself, with a comment recording the bug as
  though it were the contract. Decode first, then take the last `/` **or** `\`. The test now asserts
  `'T1.nii.gz'` verbatim, which is the only form that can fail if this regresses.


- 2026-08-28 — **§9.2's `buildTopology` memory bar was never measured, and measuring it moved the
  number.** `docs/PHASE2-OWNERSHIP.md` lists it as a Phase-2 gate item explicitly deferred from
  Phase 1 ("nothing in Phase 1 clips or isolates"), owner E-MESH. The only `ernie_seeg.msh` heap
  assertion on `main` was on the **load** path (≤ 1024 MB) — a different arena, which is why §9.2 has
  two rows rather than one "< 2 ×" rule — so the 1.56 GB worst case shipped unmeasured.
  Measured `[M2Max]`, in `packages/wasm/e2e/realdata.spec.ts`: `ernie_seeg.msh` load 912.4 MB →
  after `buildTopology` **1,893.1 MB**; `ernie.msh` 341.8 → **846.1 MB**. The live-byte model is
  right (the growth over the load path is 981 MB against a 1,096 MB model of `TetTopology` +
  counting-sort transient), and the gap is §9.2's own rule read one step further: linear memory
  **grows and never shrinks**, so the load path's freed input block — 492 MB / 184 MB — is still
  mapped when the topology path allocates, and dlmalloc reuses only part of it. The observable peak
  is `load resident + topology arena`, never the larger of the two.
  §9.2 now carries both columns: the live-byte model, unchanged, and a **resident** bar per file,
  which is what `wasm_heap_bytes()` reports and therefore the only thing a test can assert. Bars are
  the measurement plus ~11–13 % (960 MB and 2,100 MB). Rejected: quoting the model as the assertion
  and letting the test fail — the model is not wrong, it is measuring live bytes, and a bar nothing
  can observe is the reason this was never measured in the first place. Also rejected: freeing the
  input earlier to close the gap — §5 rule 5 already drops it before `read_msh` returns; wasm cannot
  give the pages back. Shrinking the transient is §6.3's counting sort and belongs to Phase 3's
  performance pass, where it is worth ~597 MB on this file.
  The two tests cross-check the topology itself while they are there: `ernie.msh` yields exactly
  9,509,557 unique faces and 128,614 boundary faces, which are §9.2's component table and §11's
  Surface invariant respectively — a packed-key collision would flatter the memory number as well as
  losing faces.


- 2026-08-28 — **`MeshLayer.colorMode:'label'` was implemented at both ends and connected at
  neither, and the shader's index was wrong for `.label.gii`.** ROADMAP Phase 2 lists
  "`colorMode:'label'` for `.annot` / `.label.gii`" and R5 names surface annotations as one of the
  three things its Region panel must serve; `docs/PHASE2-OWNERSHIP.md` names the golden
  `mesh-label-colormode`. The golden did not exist, and the reason it did not is that the feature
  could not be reached: `MeshMeta.labelTables` carried the `<LabelTable>` on the wire (§6.5.1),
  `scene/fromMeta.ts` dropped it, `MeshDataset` had no field for it, and so `MeshLayer.label.table`
  — the `LabelTable` the mode needs — could only ever be set by a test that built one by hand.
  Three changes, in the order the data flows. `MeshDataset.labelTables` (frozen `scene/types.ts`,
  hence this line) receives it; `scene/defaults.ts` seeds `MeshLayer.label` from the first table a
  mesh carries, leaving `colorMode` at `'tag'` — seeding the *table* is what makes the mode
  selectable, and which colouring a surface opens in is the user's choice. And `read_gii` now
  applies §6.2's dense remap to a `NIFTI_INTENT_LABEL` array, which is the defect the wiring
  exposed: the shader indexes an `N × 2` palette by the node value and `.annot` was remapped at
  parse time while `.label.gii` was not, so `clamp(key, 0, N−1)` sent every key above the last dense
  index to the last entry. Measured on the new fixture: the whole patch painted Gamma, the last of
  four. It looks plausible, which is exactly §11's stated failure mode for an off-by-one in a label
  palette.
  A new fixture was needed because none could be rendered: `testdata/surf.label.gii` is
  deliberately data-only (a `.label.gii` that is not a surface), so
  `testdata/surf_labelled.surf.gii` is the same 4×4 patch **plus** a label array and the same
  `<LabelTable>`, with vertex labels chosen so four of its eighteen triangles are monochrome —
  `vLabelColor` is an interpolated varying, so only a monochrome triangle has a closed-form colour.
  `scripts/gen-fixtures.py` is deterministic, and the manifest diff is additive: one new `gifti`
  entry and the byte total.
  One test changed rather than being added: `packages/wasm/e2e/meshes.spec.ts` asserted the label
  field's raw max (11) against nibabel's reading of the file. It now asserts the dense max (3) and
  keeps the raw one as the manifest's, which is the distinction the remap is about.


- 2026-08-28 — **A saved scene did not record its `.msh.opt` or its label LUT, so reopening one lost
  every tissue name, every tissue colour and every label name.** §4.6 already said "`LabelTable`s
  are **not** serialised; they are re-derived from the dataset and its LUT on load" — and the spec
  did not record the LUT. `DatasetRef` was `{id, kind, name, path, fingerprint, absPath}`, so
  `Engine.load` re-opened each dataset with `{kind:'path', path}` and nothing else: the tissue table
  came back reading `tag 1`, `tag 2`, `tag 3`, `tag 5` … `tag 1099`, the head rendered in §7.6's
  deterministic fallback palette instead of the `.msh.opt` colours, the cursor block's
  `515 · Bone-Cortical` became `515 · —`, and the "defaults from ernie.msh.opt" chip was gone. R5's
  "selection persists through scene save/load" was met for the *edits* and not for the table they
  are edits against.
  `DatasetRef.sidecars` (frozen `scene/types.ts`, hence this line) records them. Anchored to the
  **dataset's** directory rather than to the scene file, because a sidecar travels with the file it
  describes — `ernie.msh.opt` beside `ernie.msh` — so a relocated dataset brings it along, which is
  precisely the case §8's relocate dialog exists for; an absolute fallback covers a LUT the user
  picked from somewhere else entirely. The engine remembers what the host handed to `addDataset`
  rather than re-deriving it: the app's `lib/sidecars.ts` *guesses* candidates from the dataset's
  name and checks which exist, and a user who picked a LUT the guesser would not have found must
  still get it back.
  Two consequences worth naming. `loadSource` now reads sidecars **best-effort**: a scene whose data
  moved without its `.msh.opt` must still open, and everything downstream already has an answer for
  "no sidecar" (§7.6's palette, `Label <id>`). The dataset's own failure stays fatal. And the app
  allow-lists the derived sidecar paths before `Engine.load` (§5 directive A2 serves only what main
  admitted), using the engine's own `sidecarPathsFor` — one derivation, exported, rather than two
  that can drift into a silent 403.


- 2026-08-28 — **§11's Transparency (ii) does not close in Phase 2, and the reason is a rule, not an
  omission.** §11 asks for "GM tag 1002 at opacity 0.5 with an opaque 10 mm sphere at the thalamus
  target, diffed against a **CPU per-fragment-sorted reference render**, reporting max per-pixel
  delta", and `docs/PHASE2-OWNERSHIP.md` says it "decides whether `twoPhase` is enough for v1 or
  depth peeling moves out of Phase 3 — report the number even if it passes". A reference render of
  that scene needs the mesh's triangles on the side doing the rendering, and §5 rule 3 and rule 7
  put them out of a Playwright spec's reach: bulk arrays never touch the UI thread, they arrive as
  GPU-bound transferables the engine uploads and drops, and 1.18 M triangles ray-traced per pixel in
  page JS is not a test in any case.
  What did close is **Transparency (i)**, on ernie, as a number rather than a look: the blend count
  `k = ln((P − S)/(G − S)) / ln(1 − a)` recovered per pixel from three renders of the same scene,
  measuring **median 1.000, p05 0.968, p95 1.014** over the crown with **0 of 363 channels** outside
  the convex hull of `{S, G, background}` (`packages/engine/test/e2e/mesh-real.spec.ts`). One sheet,
  blended once — `k = 2` there is exactly the double-blended back face §11 names. That covers "no
  sheet is composited twice"; what it does not cover is **order** between two differently-coloured
  sheets, which is (ii)'s subject.
  The vehicle for (ii) is the CPU reference renderer being built on `feat/reference-renderer`
  (`scripts/reference/`), which is exactly a per-fragment reference outside the browser. Until it
  can render a mesh, Phase 3's transparency decision stands on §7.2's measured depth complexity
  (4–6 median / 8–10 p90, ROADMAP Phase 3) rather than on a diff. Recorded as the one Phase-2 gate
  item that does not close, with its owner, rather than satisfied by a weaker test wearing its name.


- 2026-08-28 — **The mesh editor has ONE tissue list, and a row is a tissue rather than a tag.**
  The editor mounted two lists of the same thing: `panels/layers/mesh/TissueTable.tsx` and, under
  it, `panels/regions/RegionPanel` on the same `meshTag` source. Both listed the same tags, and both
  listed every tissue **twice** on top of that, because a SimNIBS `.msh` carries each tissue as a
  volume tag `t` over its tets (`1`…`10`) and a surface tag `t + 1000` over its tris (`1001`…), and
  `.msh.opt` gives the two the *same* name. `ernie.msh` therefore rendered as 19 rows, in two
  places, for ten tissues.
  `TissueTable` is deleted. The Region panel is the survivor because it had the behaviours the
  table never grew — click-select, ⇧/⌘ multi-select and R5's "clicking a tissue in a pane selects
  its row" — and it already served label volumes and annots, which are unchanged. `regions.ts` now
  pairs `t` with `t + 1000` (partner must be the other element kind) into one row keyed by the
  **volume** tag, with the two tag ids and element counts in `RegionRow.parts`. A row is a colour
  swatch, a name, a "Vol" and a "Surf" toggle with independent eye states, a count and an opacity
  slider; solo, show/hide/invert, search, recolour and opacity all move **both** tags, and the two
  toggles are the only gesture that addresses one tag.
  This is **presentation only**. Every patch still writes per-tag `MeshLayer.tagStyle`, nothing new
  is persisted, and a scene file means exactly what it meant. The editor's "Solid colour" control
  moved from the bottom of the old table into `FieldSection`, beside the colour-source selector it
  actually feeds.

- 2026-08-28 — **The headless capture surface is `--job job.json --out DIR`, not `--scene … --screenshot …`.**
  §8 sketched a Phase-3 CLI as `tetravox --scene s.tetravox.json --screenshot out.png --width 2400
  --background white [--headless]`: one file in, one picture out. The maintainer's ask (4) is broader —
  "load + auto-configure visualization, load + capture screenshots, create videos / sweeps through
  slices" — and a flag-per-option CLI cannot express a *sequence* of captures over one loaded scene.
  That matters for cost, not for taste: `ernie.msh` is 184 MB and about a second of parsing, so six
  figures from six invocations pay for it six times, and a sweep is a hundred captures.
  A job file is therefore a scene plus an ordered list of actions (`set` / `screenshot` / `sweep` /
  `orbit`), validated before a window exists, with a `job-result.json` naming what was written. §8's
  single-shot case is the one-action job. `--headless` does not exist: a `--job` run takes the
  offscreen window mode unconditionally, and `TETRAVOX_E2E_HEADED` does not outrank it.
  Two things follow that are worth stating. **PNG bytes cross IPC**: a screenshot the renderer just
  rendered, bounded by the window, written by main because main owns the filesystem — §5 rule 3's
  subject is raw *file* bytes, which still reach only the dataset's worker. And **a job window has no
  §8 panels**: they are 18 rem + 20 rem of chrome that no screenshot contains, and on a 700 px window
  they left the view grid about 100 px wide.
  No frozen interface moved. The GIF encoder and the PNG decoder are written in-repo (`main/gif.ts`,
  `main/png.ts`) rather than installed, per §12.3; ffmpeg stays optional and its absence is a warning,
  never a failure. Python client: `python/`, standard library only.


- 2026-08-28 — **A user-enabled display feature is never dropped mid-gesture: `edges` leaves the
  quality ladder.**
  §7.2's `interacting` `QualityLevel` named `edges false`, and `render/passes/mesh.ts` honoured it in
  `variantOf` / `capVariantOf` via a `qualityEdges` helper. The visible result, reported by the
  maintainer: with element edges enabled on a mesh layer, the edge lines vanish for the whole of
  every orbit / pan / dolly and reappear `settleMs` (120 ms) after the hand stops. On ernie that is
  every gesture, on both the tag surfaces and the cut caps.
  It was §7.2's own rule being broken by the level that wrote it. "Forbidden in the fallback set: any
  knob that changes displayed *values* rather than displayed *resolution*" was read as covering only
  readings like `interpolation`; a wireframe was filed under resolution. It is not. A feature the user
  reached over and switched on is *what is displayed* — the same category as which region is
  emphasised (`TVX_EMPHASIS`, never gated for exactly this reason). Cheapness of the flip was the
  argument for gating it (a program bind, no re-upload), and cheapness is not a licence.
  So the knob is **gone from the type**, not merely set to `true` in every level — the same
  enforcement `interpolation` has always had, and the reason `scene/types.ts`'s `QualityLevel` (a
  §12.3 frozen interface, edited here in the same commit as §7.2) now carries a comment saying so.
  `qualityEdges`, `FrameUniforms.edges` and the `edges?:` parameter on `variantOf` / `capVariantOf`
  are deleted; `TVX_EDGES` follows `MeshLayer.edges.surface` / `.caps` and nothing else.
  **What remains in the ladder is unchanged and still Phase 3**: `dprScale` (1 at every level, so it
  changes nothing), `msaa` and `capDecimation` — both pure resolution, neither with a consumer yet.
  A consequence worth stating: `edges` was the only live knob, so `interacting` now degrades
  *nothing*. §8's status bar keeps the indicator — a gesture in flight is worth showing — but its
  tooltips no longer claim a degradation the renderer does not perform, which is the same honesty
  §7.2 demands in the other direction.
  §11's E-SCENE obligation ("assert a pixel that the `interacting` level would have changed") is
  **inverted rather than deleted**: `pointer.spec.ts` now asserts the edge pixel is present at full
  quality *and* mid-gesture — byte for byte under a stationary press, and by an exact-edge-colour
  pixel count sampled in the middle of a synthetic orbit drag, against a transparent-edge control
  that counts zero. `mesh-real.spec.ts` runs the same shape on ernie's surface and cap edges under a
  mid-axial clip. `input/interaction.test.ts` pins that no level names the knob.


## 2026-08-28 — `VolumeLayer.iso3d`: the volume layer owns its 3D isosurfaces (directed task 2)

**Decision.** §4.4's `VolumeLayer` gains one additive, optional field, `iso3d?: VolumeIso3d`
(`{ enabled, iso, color, opacity, smooth, faceMode }`), and §4.7's `Engine` gains one member,
`iso3dStatus(layerId)`. The surfaces themselves are **derived, never stored**: `layers/iso3d.ts` is a pure
function from the volume layer to the `IsosurfaceLayer`s it implies, and the engine reconciles one
`IsoLayerRuntime` per derived layer, keyed by the owning layer's id, delivered to §7.2 through the new optional
`DrawInput.ownedRuntimes`.

**Why an owned surface rather than a second layer.** The maintainer asked to "render isosurfaces of NIfTI in
the 3D viewer". A standalone `IsosurfaceLayer` could already do it — and that is exactly the problem: the user
would have to add a second layer, point it back at the volume they are already looking at, and then keep the
two in step by hand. Nothing would hold the surface on the 4D frame the volume shows, or on the regions the
region panel just hid, or delete it when the volume goes. Deriving the surfaces on every reconcile makes all
four true with no synchronisation code, and makes them untestable-by-drift: the claim is a pure function, and
`layers/iso3d.test.ts` tests the function.

**What it did not cost.** No new geometry path. `marchingCubes` is Phase 1's, `layers/iso.ts` already owns the
op with latest-wins on a slider drag and a `GpuStore` cache keyed by the surface's inputs, and §7.2's iso draw
is unchanged. The surfaces draw in **3D panes only**.

**Defaults.** p95 for a scalar volume, because `m2m_ernie/T1.nii.gz`'s max is exactly 65535.0 `[DATA]` and a
`[min, max]` midpoint is an empty surface. Measured on that file p95 is 15991.17 against a median of −0.78 —
a head volume is mostly background, so p95 lands up the tissue histogram rather than on the scalp rind, and the
real-data test says so rather than asserting a shape the data does not have. For a label volume: one surface
per visible-or-selected region at `label − 0.5` in its LUT colour, background id 0 excluded.

**A label volume needed a new op, and this is why.** The first cut derived each region's surface as
`marchingCubes` at `label − 0.5`, on the reasoning that the level halfway below an id bounds it. That is
wrong, and the screenshot showed it: a label volume's samples are **ids**, so `value ≥ k − 0.5` is the union
of every id at or above `k`, and SimNIBS ids do not nest (`final_tissues` is 1 WM, 2 GM, 3 CSF, 5 scalp,
7 compact bone …, and 4 is absent `[DATA]`). "Compact bone" came back as the whole outer head. So §6.3 gains
`marching_cubes_label` and §6.5.2 gains `marchingCubesLabel` (both additive; `OP_NAMES` goes 18 → 19), which
read the volume through `value == label ? 1 : 0` and march at 0.5 — the region's own boundary and nothing
else's. `IsosurfaceLayer.source.label` (additive) is what selects it. Measured on `final_tissues.nii.gz`:
the isolated compact-bone surface encloses **601,788 mm³** against **601,300 mm³** counted (ratio 1.0008),
while the level set at 6.5 encloses 674,738 mm³ and is a different shape;
`crates/tvx-geom/tests/real_data.rs` asserts both halves, so the wrong answer cannot come back.

**Not done, on purpose.** An isosurface still has no clip plane: §7.2's iso draw disables clip distances, so
clipping one is a new shader path plus a further frozen field, and neither belongs in this change. Region
visibility shows interior tissue today.

## 2026-08-28 — every layout the app offers contains the 3D pane (directed task 3)

**Decision.** `LayoutKind` gains `'1+3'` (3D large at 2/3 width, the three slices stacked in the remaining
third) and `'3d+1'` (the 3D pane and one slice, side by side). The app's **catalogue** — the toolbar and the
`x` cycle — becomes `2x2`, `1+3`, `3d+1`, `3d-only`, and a scene naming a removed layout is migrated on load:
`1x1 → 3d+1`, `1x3` / `1x3-horizontal` → `1+3`, with the cells recomputed and the 3D pane leading.

**Why the removed kinds stay in the type.** The maintainer's ask ("the 3D viewer is always on") is a statement
about the *viewer*, and the enforcement point is the catalogue. §11's single-pane pixel harnesses set
`{kind:'1x1', cells:['axial']}` in some thirty specs; deleting the kind would rewrite every one of them and
turn a UI decision into a rendering-verification change. The brief also said to keep the engine's view model
intact. So `view/layout.ts` still lays out all seven kinds, and `migrateLayoutKind` — not a parse error — is
what a saved scene meets.

**Visual change, stated.** `packages/app/e2e/catalogue.spec.ts`'s `14-oblique-slice.png` was a `1x1` oblique
pane and is now `3d+1`: the same zoomed oblique slice, with the 3D pane beside it. `1x1` is no longer a button
to click.

---

## 2026-08-28 — Coordinate systems (directed task 8, `feat/coordinate-systems`)

- 2026-08-28 — **`toTemplate` grows a nonlinear form, and §3's "nonlinear warps are out of scope" is
  withdrawn.** Phase 2 derived `toTemplate` from `sform_code`/`qform_code == 4` and offered an affine
  matrix only. On the reference dataset that means the MNI readout is permanently greyed out with
  "not in a template space": every `m2m_ernie` volume is `sform_code = 2`, and SimNIBS 4's `charm`
  writes **no** `MNI2conform_12DOF.txt` or `MNI2conform_6DOF.txt` at all — those are a SimNIBS-3 /
  `headreco` artefact, and `subject2mni_coords(..., '12dof')` raises `FileNotFoundError` on ernie
  `[DATA]`. The transform that exists is the pair of warps in `toMNI/`. Affine-only was therefore a
  correct answer to the wrong question. `TemplateSpace` (§4.3) is the widened form; Phase 2's shape is
  still assignable.
- 2026-08-28 — **The two MNI answers are reported separately, never merged.** `MNI152 (affine)` and
  `MNI152 (nonlinear)` are two selector entries and two info-panel lines. They disagree by centimetres
  where the warp is doing work, and a single "MNI" row would not say which number a user copied into
  a paper.
- 2026-08-28 — **The inverse of a warp is the other file, not an iteration.** SimNIBS ships
  `Conform2MNI_nonl.nii.gz` *and* `MNI2Conform_nonl.nii.gz`, and `mni2subject_coords` samples the
  second exactly the way `subject2mni_coords` samples the first. So typed entry in the nonlinear space
  is a forward trilinear sample, exact to the same tolerance as the outbound direction — no
  fixed-point steps, and no "not supported". Round-tripping five ernie landmarks through both fields,
  SimNIBS itself returns to 2.0e-2 mm `[DATA]`; our forward and return samples match
  `subject2mni_coords` / `mni2subject_coords` to **1e-3 mm** `[DATA]`.
- 2026-08-28 — **The deformation fields are ordinary datasets, loaded on demand.** They go through
  `addDataset` — same worker, same `tetravox://file/…` fetch, same fingerprint — but get **no layer**:
  nobody wants to look at a warp, and `view/coord-spaces.ts` filters a *referenced* field out of the
  space menu (by reference, not by filename, because a user may have renamed it). They are 97 MB and
  230 MB on ernie, so they are loaded the first time the nonlinear space is **selected**, not when the
  subject volume opens: paying for a second dataset's worth of load before the first picture is on
  screen would be a worse default than a two-second wait on a menu the user just chose. The cost of
  reusing `addDataset` is one GPU texture per field that nothing draws; a separate no-upload load path
  would have been a second volume reader, which §6.1 exists to prevent.
- 2026-08-28 — **The nonlinear space is enabled by the *file existing*, not by the field having
  loaded** (`TemplateSpace.nonlinearAvailable`). Selecting the space is what starts the 97 MB load,
  and an HTML `<select>` cannot select a disabled `<option>` — so gating the option on "the field is
  in the scene" made the load unreachable from the UI. The e2e caught exactly that. The option is
  offered as soon as `toMNI/Conform2MNI_nonl.nii.gz` is known to exist, reads "loading…" for the
  seconds it takes, and `toSpace` still returns null until the samples are there.
- 2026-08-28 — **A `toMNI/` folder is discovered in the main process, and only text crosses the
  bridge.** §5 keeps the filesystem in main, and the folder is *beside* the volume, so nothing on the
  load path sees it. `main/subject-spaces.ts` walks up to three ancestors of the opened volume, reads
  the ≤ 64 kB affine text, and returns the two warps as **allow-listed URLs** — never their bytes
  (§5 rule 3, AGENTS rule 7).
- 2026-08-28 — **`tkr-RAS` is always reported with the volume it belongs to.** `vox2ras-tkr` is built
  from dims and spacing alone, so one subject's 1 mm `T1.nii.gz` and 0.5 mm
  `label_prep/T1_upsampled.nii.gz` are *different* tkr spaces. A bare tkr triple is not a coordinate,
  it is a guess; `ProbeResult.tkrVolume` and the selector's `tkr-RAS · <name>` label are the fix. The
  matrix reproduces `nibabel`'s `MGHHeader.get_vox2ras_tkr()` on ernie's T1 with **max abs error 0.0**
  `[DATA]`.
- 2026-08-28 — **The space selector is a `CoordSpaceRef`, not a string.** Phase 2's
  `'ras' | 'voxel' | 'mni'` could not name a per-volume space, and "Voxel (active layer)" silently
  re-pointed when the active layer changed. Every entry now carries its `datasetId`, so a chosen menu
  entry keeps meaning the same thing; a ref whose dataset has been closed resolves to null and the bar
  falls back to world RAS in **both** directions — it has to, because it is displaying a world triple
  and rejecting the number it is showing would be worse.
- 2026-08-28 — **The fsaverage correspondence is built in the subject's worker from a flat coordinate
  array, not from a second handle.** §5 rule 1 gives one worker one dataset, so no wasm instance ever
  holds both spheres. `mesh_vertices` reads the fsaverage sphere's 163,842 directions out of its own
  worker as one 2.0 MB transferable and `surface_sphere_map` takes them as `&[f32]`. The alternative —
  loading both surfaces into one worker — would have made a cross-dataset op the only op in §6.5 that
  violates the one-dataset rule, to save a 2 MB copy that happens once per session.
- 2026-08-28 — **`sphere_map` normalises both spheres before the nearest-neighbour search.**
  `lh.sphere.reg.gii` is radius 1.0000000 ± 8.2e-8 and `fsaverage/surf/lh.sphere` is 99.9923 …
  100.0080 `[DATA]`. The radius spread perturbs the squared Euclidean distance by ~3.1 against a ~9e-4
  angular signal, so the un-normalised argmin is a **different vertex on all seven** sampled ernie
  vertices — subject vertex 0 → 40,188 normalised, 161,546 raw. The real-data test asserts both
  values, the second as the answer it must not give.
- 2026-08-28 — **`nearest_vertex` is a linear scan and stays one.** One query per pick, 0.31 ms over
  245,762 nodes `[M2Max]`, against a permanent 3.4–9.2 MB index that nothing else would read.
  `sphere_map` is the case that needed a structure — 4.0e10 evaluations, ~50 s brute force against
  **42 ms** — and it builds a throwaway 64³ direction grid with an exact expanding-ring stop, so its
  output is bit-identical to brute force rather than approximate.
- 2026-08-28 — **A surface layer has a probe row for the first time.** `locate` is a
  point-in-tetrahedron search, so a 0-tet `.gii` produced no `ProbeRow` at all. `nearestVertex` runs
  for *every* mesh on its own latest-wins key, so `lh.central.gii` now answers with a vertex index and
  that vertex's own coordinate — which is deliberately **not** the probe point.


- 2026-08-28 — **Gmsh parsed post-processing views (`.geo` / `.pos`) load through `loadMesh`, not
  through a nineteenth op.**
  A parsed view is a literal dump of primitives — `View "" { SP(x,y,z){v}; T3(x,y,z,0){"E001"}; };`,
  which is how SimNIBS writes `m2m_*/eeg_positions/*.geo` — and its `ST`/`SQ` triangles *are* a
  surface with a per-corner scalar. Once they are a `Mesh`, every existing op works on them
  unchanged: `surface`, `field`, `contours`, `cut`, `locate`, the whole §7.4 shader path. A
  `loadGeoView` op would have duplicated all of that to gain nothing, and §6.5's frozen `OpName`
  union would have grown for a format, which is the one thing it is frozen against.
  So `MeshFormatSel` gains `'geo'` and `OpResult['loadMesh']` gains an **optional** `geo` half
  (§6.5.1 `GeoPayloadT`) carrying the three things a `Mesh` has no room for: points, `T2`/`T3` text
  labels and `SL` segments. `OP_NAMES` is still eighteen entries and `OP_TO_EXPORT` is unchanged;
  a `.msh` load sees no difference at all, which `packages/wasm/src/index.test.ts` asserts.
  The mesh is **de-indexed** — a parsed view has no node table, so `ST(…)` lists three independent
  corners. Welding them would need a tolerance and a tolerance would silently merge two electrodes
  of a dense net, so each corner is its own node and the per-corner values land on a node field
  named `value`. One `tri_tag` per view, so a multi-view file is one dataset whose per-view
  visibility is the existing `tagStyle` machinery.
  A `.geo`/`.pos` is routed by **extension**, not by `sniff`: content sniffing recognises a parsed
  view from its leading `View` token perfectly well, but then a `.geo` that turns out to be a Gmsh
  *geometry script* falls out of `sniff` as "unrecognised mesh format", burying the one message
  that says what is actually wrong with the file. `read_geo_view` rejects it as `Unsupported` and
  names the command — `Point(` — that gave it away.

- 2026-08-28 — **`PointsLayer` grows the parsed view's extras; the mode is `valueMode`, not
  `colorMode`; labels are drawn in the overlay pass and are NOT occlusion-tested.**
  §4.4's `PointsLayer` gains `labels` / `labelScale` / `labelColor`, `lineSegments` /
  `lineWidthPx` / `lineColor`, and `valueMode` + `colormap` + `valueRange` beside a per-point
  `value`. Every one is optional, and absent reproduces the Phase-2 behaviour exactly, so a scene
  file that names a points layer loads unchanged and no golden moves.
  It is `valueMode` and not the obvious `colorMode` because `MeshLayer.colorMode` is a *different*
  four-value union on the same `Layer` union: TypeScript widens a spread of `Partial<Layer>` to the
  union of both, and the collision broke every `addLayer({ ...patch })` call site — the app's scene
  restore is where it surfaced. Two knobs on one union may not share a name and disagree about its
  values.
  Per-point colours from `value` are resolved on the **CPU**, in `packPoints`. A dense net is 256
  instances × 8 floats = 8 KB, so recolouring the whole layer is cheaper than the LUT texture, the
  extra uniform and the shader variant a GPU colormap would need — and it keeps one testable
  definition of what a point looks like. The instance-buffer cache therefore keys on the colour
  inputs as well as on the `points` array's identity.
  **Labels are screen-projected in §7.2's overlay pass and a label behind the head still draws.**
  §7.2.3's pick target carries element ids, not depth, and it is rendered after the overlay in the
  frame it would have to be read from, so occlusion would need a `readPixels` stall per pane per
  frame or a second depth resolve. What is implemented is the free half: an anchor behind the eye
  or outside the pane is dropped, and a 2D pane draws only the anchors within one point radius of
  its plane — a 187-electrode net projected whole onto one axial slice is an unreadable smear of
  names belonging to slices 80 mm away. `SL` segments draw through the existing contour program, so
  they keep a constant screen width like a 2D contour; `gl.lineWidth()` is a no-op (§7.0.6).
  Installer: `.pos` is `rank: Owner`, `.geo` is `rank: Default`. The `.geo` extension is shared with
  Gmsh's geometry-script language, which this app does not open, so it must not claim to be the
  system-wide handler for every `.geo` on the machine.

## 2026-08-28 — two themes, and `Engine.setTheme` (directed task 9)

**Decision.** The app ships a **Light** theme (white/light-grey surfaces, near-black text, soft shading from a
one-step surface ramp and a hairline) and a **Dark** theme (graphite `#16181c`/`#1e2126`, not black), both
carrying one muted slate-blue accent — `#3b5ba9` on white, `#93aae2` on graphite. The Phase-1 cyan `#6ee7ff` is
gone, along with every saturated highlight it inspired: the histogram's cyan window handles and amber threshold
rule, the active-row and load-card bars, the toolbar's accent-coloured pressed state, the modal scrim's flat
black, and Chromium's own system-blue slider (`accent-color`). A toolbar group switches System / Light / Dark,
persisted in `settings.json` under `userData` and applied live — no reload, no remount.

**`renderer/src/theme/tokens.ts` is the single source of truth**, for the CSS variables *and* for the engine's
chrome, and `theme/tokens.test.ts` parses `index.css` and `main/index.ts` so neither can drift from it. Every
foreground/surface pair is held to WCAG 4.5:1 (text) or 3:1 (a UI boundary); the hairline is declared
`decorative` **in the table**, with its own visible-but-quiet bound, rather than quietly skipped — a separator
carries no information and a border you can see from across the room is the neon this task removes.

**§4.7 gains `setTheme`, and it is additive.** §7.2's pass-3 chrome is drawn into the GL framebuffer (§8 calls it
a laterality-safety requirement, §11 requires it in every golden), so CSS cannot reach it: without this member a
light theme flips every panel and leaves near-white orientation letters with a black halo. It is the neighbour of
`setAnnotations` — that says *which* chrome is drawn, this says what colour. A theme is **not** scene state and
is not serialised; `background` is the single exception and is forwarded to `Scene.background`, which §4.6
already carries. `OverlayBuilder.setHalo` exists for the one colour that must **invert** rather than shift, set
once per pane instead of threaded through four `draw*` signatures.

**No golden was regenerated, on purpose.** `DEFAULT_OVERLAY_THEME` is the Phase-1/2 constants verbatim — the
same near-white text, black halo, amber crosshair, blue active border and cyan gizmo — and `DrawInput.theme` is
optional, so a `DrawInput` with no theme draws what it always drew. `pointer.spec.ts` still finds the crosshair
by "bright in R and G, dark in B". The muted palette is what the *app* sends; the engine's own defaults are
unchanged and moving them stays a conversation, not a patch.

**The view panes stay dark in both themes.** Imaging convention: a light viewport changes what a greyscale T1
and a heat overlay look like. `ThemeTokens.paneBackground` is the per-theme option, and the overlay palette is
keyed off **the pane**, never off the theme name — so flipping it inverts the letters and the halo together,
and leaving it alone keeps a light-theme window's viewport a viewport.

**App settings are main's, not `localStorage`'s.** Every E2E launch gets a fresh `--user-data-dir` so two runs
cannot collide over the single-instance lock, which also discards anything per-profile — a preference in
`localStorage` could never be tested across a relaunch without giving that up. `main/settings.ts` owns a small
JSON file, `e2e/fixtures.ts` gains a `userDataDir` option, and `theme.spec.ts` launches twice against one
directory. Main also reads the file to choose `BrowserWindow.backgroundColor`, so a light-theme launch does not
open on a black rectangle.

---

## 2026-08-28 — the fsaverage read-out, app half (directed task 8, `feat/coordinate-systems`)

- 2026-08-28 — **The FreeSurfer subjects directory is an app setting, and nothing is bundled.**
  `fsaverage` is FreeSurfer's, ~6 MB per surface and ~50 MB per hemisphere of them, and every machine
  that wants this feature already has a copy. `AppSettings.freesurferSubjectsDir` (`''` = unset) sits
  beside the theme in `settings.json`; it describes the **machine**, not the data, so it is not a
  `ViewSpec` field. When it is empty, or the files under it are not there, the readout omits the
  fsaverage row rather than reporting anything — the same shape as a subject with no `toMNI/`.
- 2026-08-28 — **`coercePatch` exists because a patch is not a settings object.** `writeSettings` ran
  `coerceSettings({ ...readSettings(), ...coerceSettings(patch) })`, and `coerceSettings` fills every
  absent field with its default — correct for a file, data loss for a partial write. With one key it
  was invisible; the moment a second key existed, setting the subjects directory would have silently
  reset the user's theme. `coercePatch` keeps absent keys absent, and a field of the wrong **type** is
  dropped rather than defaulted, because defaulting is indistinguishable from the user asking for the
  default.
- 2026-08-28 — **The hemisphere comes from the file name.** A SimNIBS GIfTI pointset carries no
  `AnatomicalStructurePrimary`, so `lh.` / `rh.` is the only place it is written down. A surface that
  declares none — `ernie.msh` — simply has no correspondence, which is the same answer as an unset
  setting. Both spellings of the subject sphere are looked for (`lh.sphere.reg.gii` from SimNIBS,
  the extensionless `lh.sphere.reg` from FreeSurfer's own `surf/`); the reader sniffs the format by
  magic either way, so the only question is which name is on disk.
- 2026-08-28 — **The correspondence is built by the engine, from four ordinary datasets.**
  `Engine.attachFsaverage` composes `vertices` → `sphereMap` → `vertices`; the app only discovers the
  paths (in main, §5) and loads the files. The three helpers get **no layer** — nobody wants to look
  at a sphere — exactly like the `toMNI/` warps, and they are cached by path, so `fsaverage/lh.sphere`
  is read once however many surfaces of that hemisphere are open. The engine checks that the
  `sphere.reg` and the displayed surface have the same node count rather than trusting it: the map is
  indexed by the sphere's numbering and read with an index off the surface, and a mismatch would point
  the readout at a random gyrus instead of showing nothing.
- 2026-08-28 — **`EngineEvents` gains `probe`, and it fixes a hole that predates this branch.** §4.7
  has always said a mesh probe is "at most one round trip stale", but nothing told the app when the
  real row arrived, so §8's info panel showed a mesh row only after a *second* interaction — and for a
  surface, whose only row is the vertex, it showed nothing at all. `LayerRuntimeContext.probeLanded`
  now announces an async row and the engine re-emits it as `probe` when that point is still the cursor
  or the hover. A second `cursor` emit would have been the smaller change and the wrong one: the app's
  `cursor` handler clears the coordinate bar's draft, and a probe landing must not delete what a user
  is typing.
- 2026-08-28 — **An fsaverage coordinate is quoted in fsaverage's own tkr-RAS**, labelled with the
  surface it came from (`fsaverage lh.pial`) rather than called "RAS". §3 loads a FreeSurfer binary
  surface as-is when no companion volume is named, and tkr-RAS is the space `mris_info` and
  `nibabel.freesurfer.read_geometry` report — so the number in the panel is the number a FreeSurfer
  user expects, and the label says which space it is rather than leaving them to guess.

## 2026-08-28 — vector glyphs: verified against numpy, and a scaling model (directed task 7)

**What the verification found.** `scripts/reference/glyphs.py` (SimNIBS + numpy) and
`packages/engine/test/e2e/glyphs-real.spec.ts` compare the engine's own glyph instances against the
reference on `ernie_TDCS_1_scalar.msh`: every grey-matter tet whose centroid is within 0.05 mm of
`z = 40`, 1,397 of them. **Set equality on the element numbers, worst origin error 1.13e-5 mm, worst
direction error 2.83e-6°** `[DATA]`. Placement, the `ownerTet − 1` field indexing and the direction
were correct; three things around them were not.

* **`shape: 'line'` was ignored.** `render/passes/derived.ts` built `buildArrow(true)` once in its
  constructor, so a §4.4 value documented since the type was written drew a head anyway. There is now
  one template per `(shape, headProportion)`, built on first use — 24 triangles of constant data, a
  handful of keys per session, so still nothing like per-element geometry (AGENTS rule 7).
* **`clipToCutPlane` was inert.** §7.4 has always said "when a cut plane is active and
  `clipToCutPlane`, [restrict] to elements the plane intersects"; the renderer read the field
  nowhere. It is implemented as a slab test in the vertex shader — `onCutPlaneOnly` is the new
  spelling, `clipToCutPlane` still honoured — about the layer's **first enabled clip plane**, which is
  the only cut plane a 3D pane has. With no enabled plane the switch is inert *and the app's control
  says so*, rather than silently blanking the layer.
* **`scale: 'byMagnitude'` normalised to the field maximum**, which is the defect that made the
  feature unusable rather than merely incomplete. `E`'s maximum on the reference mesh is
  57.7899 V/m; its 99th percentile is 3.8458 `[DATA]`. The maximum is electrode gel. A grey-matter
  magnitude of 0.0182 V/m therefore drew 0.0019 mm of arrow at a 6 mm setting — 15× shorter than the
  same value against p99, sub-pixel at any zoom, and indistinguishable from a broken field lookup.

**Decision — `GlyphScaling`, additive on `GlyphSpec.scale`.** `scale` becomes
`'fixed' | 'byMagnitude' | GlyphScaling`, so every scene saved before today round-trips and reads
exactly as it did (`'byMagnitude'` = linear against `max`), while a new spec carries
`{ mode, lengthMm, normalizeTo, logFloor }`. The three decisions that were tangled in one word are
now three fields: the **shape** of the map (`fixed` / `linear` / `sqrt` / `log`), the **reference**
magnitude that maps to `lengthMm` (`p99` / `max` / a number / `null` for "per unit"), and where
`log` **bottoms out**. `GlyphSpec` also gains `onCutPlaneOnly`, `cutSlabMm` and `headProportion`, all
optional, all defaulting to today's picture. App defaults: **linear, p99, 6 mm**.

**Why a floor is not a nicety.** `E`'s minimum magnitude is 8.56e-13 `[DATA]` — thirteen decades
below its p99. Unfloored, `log` spends twelve of them on numerical noise. The floor defaults to the
field's 5th percentile, and at or below it the instance is dropped rather than drawn at a length the
scale cannot justify.

**One model, four consumers.** `derived/glyph-scale.ts` is the only implementation of the length
function, the legend sentence and the scaling word; the vertex shader carries the same arithmetic
term for term because it has to run per instance, and `glyphs.spec.ts` measures a **drawn** arrow in
pane pixels against it so the two cannot drift silently. The renderer and the §11 readback also share
`derived/glyph-plan.ts`, so a test cannot pass by asserting a different plan than the one drawn.

**A legend and a colour bar, because a length encodes a number.** The overlay's corner lines gain one
line per glyph layer, and §8's bars gain a third producer (`glyphColorbarSpec`) for the magnitude
ramp, titled with the scaling. Both are written in the alphabet `render/font.ts` actually has —
`A-Z 0-9 space . , : - + / ( )`, with **no `|`, `~` or `=`** — because a missing glyph decodes as a
space and `LENGTH ~ |E| = 6 MM` would reach the picture as `LENGTH   E    6 MM`.

**Visual change, stated.** The new golden is `derived-glyphs-log`. `derived-glyphs-e-field` is
regenerated: `Annotations.cornerInfo` defaults to `true`, so it gains the legend line at the bottom
left. Nothing else in it moves.

**A test-only readback, and why the engine carries one.** Everything a glyph *is* happens in the
vertex shader, so a golden PNG can only say that ink arrived. `Engine.glyphInstances` (gated on
`Engine.retainGlyphSources`, which the app never calls) reports the instances out of the same arrays
the tables were uploaded from. It is the only way §11 rule 0 — "an agent cannot judge a PNG; it can
judge a number" — reaches this feature at all.

## 2026-08-28 — scenes that just work: `ViewSpec` v2, Open Recent, drop-to-open (directed task 13)

`*.tetravox.json` is **version 2**. The bump buys two optional fields and one honest reader:
`theme` (§8's choice, so a scene mailed to a colleague opens looking as its author left it) and
`measurements` (directed task 11's, carried opaquely). `migrateViewSpec` in
`packages/engine/src/scene/serialize.ts` upgrades a v1 file — a version stamp, because everything v2
adds is optional — and it is the **only** place a version is decided, so `Engine.load` and a host
that read the file itself cannot disagree. `lib/scene.ts`'s `parseScene` accepts 1 and 2 and still
refuses 3: a future file opened as a current one restores the wrong scene silently, which is the
failure a version number exists to prevent.

**`theme` is not engine state.** `Scene` has no theme — the choice lives in `settings.json` and
reaches the engine only as a chrome palette — so `serialize()` does not and cannot produce the
field. The app writes it in `serialiseScene` and applies it on load *only when it is there*, so a
scene that never mentioned a theme does not override the reader's preference.

**Two round-trip bugs the audit found, and they were both silent.**

* `isRestorableKind` claimed `volume | mesh` only, "because `addLayer` derives a layer's kind from
  its dataset". That stopped being true when `defaultLayerFor` gained its `kind` parameter — which
  `addLayer` passes straight through, and two of whose four cases are `iso` and `points`. Every
  isosurface and every electrode-position layer was dropped from a reopened scene.
* `remapLayer` deleted `MeshLayer.label` **wholesale**, on the correct grounds that §4.6 does not
  serialise a `LabelTable`. But `mode`, `outlineWidthPx` and `visibleLabels` are things the user set,
  and they went with it: every saved scene reopened with its annotation back in `fill`, at the
  default width, with every hidden region visible again. The settings are now carried and
  `Engine.addLayer` merges the re-derived table back underneath them — the one place that can, since
  it is the one place that has the seeded layer.

`packages/engine/src/scene/roundtrip.test.ts` is the guard: a fully-populated layer of each of the
four kinds, through `toViewSpec` → JSON → `migrateViewSpec` → `remapLayer`, deep-equal to what went
in. A field a user can set and a scene file loses now fails a test.

**One `Engine` member, optional: `setSceneDir`.** It existed on `TetravoxEngine`; the facade did not
declare it, so the app could not tell the engine where the file was about to be written and paths
were measured from the datasets' common directory instead. Optional rather than required because
`MockEngine` has no dataset paths to be relative to.

**Scene files take the scene route, decided in main.** `main/menu.ts`'s `isScenePath` matches the
whole compound suffix (a §7.6 `_LUT.json` colormap is a `.json` and is not a scene), and `sendOpened`
splits a selection into datasets and scenes. That makes one set of doors — the menu, ⌘O, a drop,
argv, `open-file`, a second instance, Open Recent, "reopen last scene" — serve both kinds, and the
renderer never sniffs a filename. Only the **last** scene of a multi-selection is opened: loading
several in sequence would show each one only to discard it.

**A drop needs an allow-list entry.** `openScenePath` now calls `allowPath` before `readSceneFile`: a
dropped scene has never been through a dialog, so main has not admitted it, and the read would have
failed with "not on the allow-list" for a file that is right there. The call is idempotent, so every
route takes one line.

**Open Recent is ten paths in `settings.json`, and the menu is rebuilt, not mutated.** An Electron
menu is immutable once set, so "the list changed" is `buildMenu(getWindow)` — which is why
`tetravox:remember-scene` lives in main and the renderer only reports the path. Entries are
allow-listed at **click** time, not at build time: admitting ten paths on every rebuild would open
files the user has not asked for this session. A dead entry is dropped and the menu rebuilt, so it is
never offered twice.

**"Reopen last scene on launch" is off by default,** and only fills a startup slot nothing else
claimed. Reopening a scene reloads every dataset in it, which for a 184 MB head mesh is seconds of
work nobody asked for; and a launch that names a file — `Tetravox study.nii.gz`, a double-clicked
scene — is a user saying what they want open, which a remembered scene must never overrule.

**The dirty marker is conservative on purpose.** `sceneDirty` is set from the engine's own events
(`layers`, `datasets`, `cursor`) plus any frame drawn at `interacting` quality, which is §7.2's
signal that a camera is being moved and the only one §4.5's view state has. A gesture that ends where
it began still marks the scene dirty: "possibly changed" and "changed" have the same right answer for
a save prompt, and the opposite mistake loses work. A scene with no datasets is never dirty.

**The Save sheet opens on a path, not a name.** `<first dataset's directory>/<name>.tetravox.json`,
anchored on the ref's `absPath` — the scene-relative `path` is measured from a file that does not
exist yet. A typed name with no extension gets `.tetravox.json` in `main/scene-io.ts`, because
without the suffix the file association does not fire and dropping the file back on the window opens
it as a dataset.

## 2026-08-28 — The orientation cube, the scale bar, and six presets that were four

Directed task 10. Two items §4.5's `Annotations` has named since Phase 0 — `scaleBar`, and now
`orientationCube` — and neither was drawn. Both are §7.2 pass-3 items, both take the pane's
**bottom-right** corner (corner info is bottom-left, the badge top-right, the colour bars down the
right edge from under it, the orientation letters at the edge midpoints), and they can never contend
for it: a cube is a 3D-pane item and a bar a 2D one.

**`Annotations.orientationCube` and `ScreenshotOptions.include.orientationCube` are additive changes
to frozen files** (`scene/types.ts`, `api.ts`), made with ARCHITECTURE §4.5 / §4.7 / §7.2 / §8 in
this commit, per rule 4. Both default **off** in `scene/defaults.ts`, for the reason `scaleBar` and
`colorbars` do: an engine default that moves every golden with a 3D pane in it is a conversation, not
a patch. The app turns both on at attach and gives them toolbar buttons, the same shape the colour
bars already had.

**The bar is snapped, and the snap is the feature.** `1 / 2 / 5 / 10 / 20 / 50 / 100 mm`, the rung
picked so the drawn length lands in 60…160 px. A bar labelled `137 mm` is arithmetic, not a ruler.
The **drawn length is `mm / mmPerPx` exactly** — never rounded to the rung — and §11 measures it off
the framebuffer at two zooms rather than comparing `snapScaleBar` to itself, because a scale bar is a
promise about a distance and a promise nobody measured is decoration. `ZOOM 1.42X` in the corner info
is a ratio to a fit the reader of a saved PNG never saw; that is what this closes.

**The cube gets its own projection.** Not the pane's view-projection (which the gizmo does use): the
cube must be the same size at every dolly and must not meet the near plane. It is an orthographic
projection of a unit cube at `half/√3` px per unit, which is the scale at which **no** rotation can
push a corner out of its box, so it never grows into the corner info as the camera turns.
`cubeFaces` produces the picture *and* the hit test — the same rule `overlay/gizmo.ts` states as "a
handle you can see and a handle you can grab have to be the same three points" — and a click routes
through `Engine.cameraPreset`, so the cube and §7.5's `1..6` keys are the same six views by
construction. Colours are the theme's `text` and `halo` and nothing else: a face is `halo` mixed
toward `text` by its Lambert term, capped at 0.48, which keeps the **letter** the brightest thing on
the cube — §11 decodes those letters with the same 5×7 template matcher §8's chrome uses, and a face
as bright as its own label decodes as a filled cell rather than as an `A`.

**`presetRotation` was wrong for four of its six, and the cube is what exposed it.** Composed out of
`quat.rotateX` / `quat.rotateY`, which **post-multiply** — they rotate in the quaternion's *local*
frame, so `rotateY(q, id, −90)` followed by `rotateX(q, q, −90)` applies the X rotation first in
world terms. Measured on the shipped code, presets 1–4 all produced the eye axis `(0, 1, 0)`: `A`,
`P`, `L` and `R` were **one anterior view in four different rolls**, and `A` itself was upside down
(`up = (0, 0, −1)`). Nothing caught it because nothing in the product pictured the camera's
direction — which is exactly what the cube does, and a cube built on that table would have shown `A`
for a click on `L`.

The fix names the three vectors `camera3dMatrices` actually reads out of the rotation (`right`, `up`,
`back`) and derives the quaternion from them, so a preset is data rather than a composition order.
`up` is superior for the four lateral views and anterior for the two axial ones, and `right` is
`up × back`; the inferior view is therefore the axial view **mirrored left-for-right**, not rolled
180° as it was. `test/unit/geometry.test.ts` pins all six as directions, through
`camera3dMatrices`, so a future refactor of the quaternion cannot quietly re-break them. No golden
moves: nothing in §11 photographed a preset.

**New goldens:** `scene-scale-bar` (a 2D pane at 0.1 mm/px, `10 MM` over a 100 px bar, with the rest
of the chrome on so a future layout change that collides with it fails here) and
`scene-orientation-cube` (a 3D pane off-preset, three shaded faces labelled). Real data:
`docs/screenshots/directed-2026-08-28/cube-scalebar.png` — ernie's T1 in the 2×2 layout, three scale
bars and a cube over the slice planes in 3D.

## 2026-08-28 — surfaces in the 2D panes (directed task 12, `feat/surface-contours-2d`)

**The reference is a Freeview screenshot**: `lh.pial.gii` over `T1.nii.gz`, its intersection with
each plane drawn as a thin yellow outline on the axial, sagittal and coronal panes, the surface
itself shaded in 3D. Everything below is what that picture costs, and nothing more — the geometry
(§6.3's `surface_contours`), the op (`contours`), the store path
(`derived/store.ts#surfaceContourGeometry`) and the screen-space quad expansion (§7.0.6) were all
already there and are untouched. What was missing was that the picture never appeared by default,
had no colour of its own, and could not be clicked.

**A default changed, which `scene/defaults.ts` says is a conversation.** A **surface** — a
triangle-only mesh, `nTets === 0` — now opens with `contoursIn2D: true`, `fillIn2D: **false**`,
`contourWidthPx: 1.5` and a `contourColor` from `SURFACE_CONTOUR_PALETTE`. `fillIn2D` goes *off*
because a tet-less mesh has nothing to fill: `paneCut` sends it to the `contours` op, which returns
lines and no polygons, so the toggle was advertising an operation that could not happen. **A tet
mesh does not move**: R4's `contoursIn2D: true` / `contourWidthPx: 1` / `fillIn2D: true` are still
what `ernie.msh` opens with, and no existing golden contains a surface layer in a 2D pane.

**`MeshLayer.contourColor?: vec4`, appended to a §12.3 frozen interface** (§4.4 and §7.4 edited in
the same commit). `undefined` means "the layer's `edgeColor`", which is exactly what every mesh
contour drew before, so the field is invisible to every scene that predates it. It exists because a
surface's contour is the *whole* of that layer's 2D presence and a tissue mesh's contour is its
wireframe seen edge-on: one wants a colour of its own, the other wants the colour the user already
picked. The palette is seeded **in `Engine.addLayer`**, not in `defaultMeshLayer`, because the index
is "how many surfaces this scene already holds" and a pure function of one dataset cannot know it.
Entry 0 is Freeview's yellow; cyan is absent because Freeview means the white-matter surface by it.

**Fills first, then contours, across layers.** `DerivedPass#run2D` drew each layer's fill and
contour together, so a surface opened before a tissue mesh had its 1.5 px outline buried under that
mesh's fill. §7.4 puts contours above the volumes and the fills; the pass now makes two passes over
the same collected cuts. One layer's two draws keep their relative order, so no single-mesh golden
moves.

**The contour pick is a CPU nearest-segment test, not the pick pass.** §7.2.3's pass draws mesh
triangles and slice quads into an id buffer; a contour is neither — it is an instanced screen-space
quad in the *derived* pass. Adding it there would mean a second expansion program whose only job is
to be 1.5 px wide in a buffer nobody looks at, and it would have to reproduce the expansion exactly
or the drawn line and the clickable line would differ. Instead `overlay/contours.ts` — which already
holds the CPU twin of the vertex shader, for §11 — gains `segmentDistanceSqPx` /
`nearestContourDistanceSqPx`, and `Engine.contourAtScreen` runs them over the segments the last
frame drew (`DerivedStore.paneContourSegments`). A pial contour is a few thousand segments and a
click is one event, so a linear scan needs no acceleration structure. `setCursorFromScreen` calls
it, so a plain left-click selects the surface **in addition to** setting the cursor — R1's gesture is
not replaced. The unit test asserts the two functions against `expandContourSegment` rather than
against hand-computed numbers, because the invariant that matters is that a point inside the drawn
quad measures less than half the width.

**Verified against numpy.** `scripts/refvalues/contour_refvalues.py` (nibabel + a vectorised
plane-triangle intersection) writes `contour_refvalues.json` for `lh.pial.gii` at the ernie cursor —
its bounding-box centre — on all three axis planes;
`crates/tvx-geom/tests/real_data.rs::surface_contours_match_numpy_on_lh_pial` asserts total contour
length within 1 % on each and every endpoint within 0.1 mm of a reference segment on the axial one.
Measured: 3,312 / 2,153 / 4,092 segments and 1075.328 / 711.678 / 1336.458 mm. Only the axial
plane's geometry is committed — three planes of segments is a megabyte of JSON in the tree — and the
other two carry the count and the length, which is the whole of the length assertion.

**Visual change, stated.** One new golden, `derived-surface-contours-2x2` (the fixture surface in
the 2×2 layout: yellow outlines on three panes, the shaded patch in 3D). No existing golden is
regenerated.

## 2026-08-28 — the measurement tool is scene state, and its points are world millimetres

`docs/PLAN-2026-08-28-directed.md` #11. `Scene` gains `measurements: Measurement[]`, `ViewSpec` gains an
**optional** `measurements`, `EngineEvents` gains `measurements`, and `Engine` gains four members —
`setMeasureMode`, `measureMode`, `addMeasurement`, `removeMeasurement`, `cancelMeasurement`. Three frozen files
(§12.3): `scene/types.ts`, `api.ts` and ARCHITECTURE §4.5 / §4.6 / §4.7 / §7.2 / §7.5 / §8 changed in the same
commit. Every change is additive; the `ViewSpec` field is optional, so a `*.tetravox.json` written before today
still loads and means "no measurements".

**Why `Scene` and not a layer.** A measurement has no dataset, nothing colours it, and nothing about it belongs
in the layer panel's stacking order — a layer row for one would carry an eye, an opacity slider and a position
in the transparency sort, none of which mean anything. And not host chrome either: R5's "edits persist in the
scene" is exactly what a measurement is. A note that vanished on save/load is a note taken in disappearing ink.

**Why world millimetres.** §3 fixes one world, and the two clicks are turned into world points before they ever
reach a `Measurement` — `paneToWorld` in a 2D pane, the §7.2.3 `pick` in the 3D one. So the number does not move
when the pane is zoomed, when the convention flips to radiological, or when the same segment is read off the 3D
pane. A screen-space length scaled by `mmPerPx` would be right only for a point that happens to lie on the plane
it was clicked in, and silently wrong for every 3D pick. §11's gate asserts exactly this identity from the other
side: two clicks at pane pixels `p1`, `p2` give `hypot(p2 − p1) · mmPerPx`, to within 0.05 mm, derived from §3's
orthonormal basis rather than from the engine.

**Why the mode is the engine's.** Only the engine can turn a pane pixel into a world point (a 2D cursor is the
pointer ray ∩ that view's *derived* plane), and §8 forbids the app deriving it. The app owns the toolbar button,
the `m` key and the panel; everything else is `Engine.setMeasureMode` and the pointer layer's
`addMeasurePoint` — the same shape as §7.5's plane-from-3-points, which already consumes clicks this way.

**Three clicks, one measurement.** Two clicks make a `'distance'` and it is stored immediately, so the common
case needs no third click; the third **promotes that same row** to an `'angle'` with the vertex at the shared
endpoint, rather than leaving a stray segment behind and adding a second measurement. `Esc` drops the gesture and
nothing else. The half-placed gesture rides on `DrawInput.measureDraft`, never on `Scene`, for the reason
`DrawInput.gizmo` does: a saved scene must not carry transient pointer state.

**`OverlayTheme` gains `measure`, and `Measurement.color` is an optional override.** The colour is the theme's by
default and only the theme's, so a measurement saved under the light theme is legible when reopened under the
dark one — baking a colour in at placement time would make "theme-aware" false for the one kind of scene content
that outlives the window it was made in. The default is magenta, chosen the way the gizmo's cyan was: three
overlay items that can share a pane need three colours a test can name without a tolerance that also matches
their neighbours.

**A visual change, stated.** Nothing moves in any existing golden: `Scene.measurements` starts empty, the
overlay item returns before writing a vertex when it is, and `DEFAULT_OVERLAY_THEME`'s existing seven fields are
untouched. The new picture is `docs/screenshots/directed-2026-08-28/measure.png`, on `T1.nii.gz` + `ernie.msh`.

**One placement bug §11 caught, and the fix.** An angle's label was first lifted straight up from its vertex,
which put it on top of a vertical arm; the chrome decoder read `90.0 DEG` back as `90.0LDEG`. It is now pushed
out along the **bisector** — by construction the direction furthest from both arms. That is the whole value of
decoding a label out of the framebuffer rather than looking at it: a golden PNG would have passed.

**A test-helper change.** `test/helpers/chrome.ts`'s `ChromeReadOptions` gains an optional `ink` predicate.
Its default is tuned for the near-white chrome text and reads every glyph of a magenta label as blank; a caller
that knows what colour its text is now passes the test for that colour. Additive, and every existing caller is
unchanged.

**A `tetravoxrc` config file, and the unified settings dialog (directed task: unified settings,
2026-08-28).** All app preferences now sit behind one toolbar gear and one tabbed `SettingsDialog`
(Appearance/Capture/Paths/Startup), replacing the three-scattered-controls state (theme in the toolbar,
subjects dir + reopen in the old settings dialog, screenshot options only in the screenshot dialog).
Alongside `settings.json` (Electron `userData`, edited only through the app) there is now a hand-editable
rc file: `$TETRAVOX_HOME/tetravoxrc` if `TETRAVOX_HOME` is set, else `~/.tetravox/tetravoxrc`. It is plain
JSON (a `_comment` field stands in for the comments JSON cannot carry) and is created with a starter file
on first run via `ensureRcFile`. Precedence is **hardcoded defaults < `tetravoxrc` < `settings.json`** —
the rc file sets a machine-wide default, and anything picked in the running app's dialog wins. A missing or
corrupt rc file degrades silently to the defaults, exactly like `settings.json` always has. `AppSettings`
gains `screenshotDefaults` (`background`/`dpi`/`scale?`/`autoTrim`), merged into the live
`screenshotOptions` on startup. The screenshot gear still opens `ScreenshotDialog` directly rather than the
settings dialog's Capture tab — several e2e specs drive that dialog's own testids (target/size/dpi/
background/include/preview/save) and its live Preview needs the real `Engine.screenshot` call, which the
settings dialog has no business holding — but `ScreenshotDialog` gained a "Defaults…" button that jumps to
Capture for the standing preferences.

## 2026-08-29 — no coverage badge, no `badges` branch

The README's coverage badge was served from an orphan `badges` branch that every push to `main`
rewrote with a `coverage.json` for `img.shields.io/endpoint` — a workaround for Codecov refusing
tokenless uploads. The owner does not want a bot-maintained branch as the mechanism. Removed: the
badge, `scripts/coverage-badge.mjs`, the `test:coverage` script and vitest `coverage` block, the
Codecov upload, the CI publish step, and the branch itself. `ci.yml`'s `test` job is back to
`contents: read`. Coverage is not tracked until there is a mechanism that does not need a bot branch
(a Codecov token, or a reporter with no external service).

## 2026-08-30 — `VolumeLayer.iso3d.opacity` multiplies the layer's opacity

**Decision.** A volume layer's derived 3D isosurfaces are drawn at `LayerBase.opacity × iso3d.opacity`,
not at `iso3d.opacity` alone. `derivedIsoLayers` (`layers/iso3d.ts`) is the one place it is computed.

**Why.** The 2026-08-28 design made the surfaces' opacity "independent of the slice", so that a ghost
shell could sit over a solid slice. In use, the layer panel's opacity slider then did nothing to the
surfaces, and the owner reported it as a bug — the slider is *the* opacity control a user reaches
for. Multiplying keeps the ghost-shell case (`iso3d.opacity < 1`) and makes the slider govern the
surfaces as it governs the slices. The default `iso3d.opacity` is 1, so every scene saved before
this renders the same unless its slider was below 1 — in which case it now renders as the user
expected when they dragged it. Additive: no `ViewSpec` field changes.

## 2026-08-30 — `worker-src blob:` is removed from the renderer CSP

**Decision.** `main/protocol.ts`'s policy for `tetravox://app` drops `blob:` from `worker-src`,
leaving `worker-src 'self'`. `img-src 'self' data: blob:` is unchanged.

**Why it was there, and why it is not.** Nothing ever asked for it. Both of this app's workers are
built from a `new URL(…, import.meta.url)` that Vite emits as a same-origin asset under
`tetravox://app/assets/…` — the engine's dataset worker (`packages/engine/src/engine.ts`) and the
Phase-0 skeleton's (`renderer/src/Phase0App.tsx`) — so `'self'` covers every worker that is supposed
to exist. What `blob:` covered was the one that is not: a module Worker constructed from a Blob of
text the page fetched, which is a working script-execution path through a policy whose whole point is
`script-src 'self'`. It is an undesigned door, and closing it costs this build nothing.

**Why now.** The modules surface (§13) is first-party and compiled into `out/renderer`; §13.8
describes a later stage where a module's code is loaded at runtime, and a Blob module Worker is
exactly the mechanism that stage would reach for. Closing the door **before** anything wants it is
what makes opening it later a deliberate, argued change rather than an accident that was already
permitted. Nothing in §13 needs a CSP change: no new scheme, no `tetravox://ext`, no `script-src`
edit.

**The directive is narrowed, not deleted.** Removing `worker-src` entirely would fall back to
`child-src` and then to `default-src 'none'`, which forbids *every* worker — the dataset worker
included, i.e. the whole application. `worker-src 'self'` is the change; the empty diff would be a
catastrophe.

**How it is verified.** `packages/app/e2e/csp.spec.ts`, which asserts the policy from inside the page
it governs — the CSP is a response header, not a `<meta>`, so there is nothing in the DOM to read.
Constructing a Blob module Worker fires a `securitypolicyviolation` naming `worker-src`; a Blob PNG
still loads into an `<img>`, which is the screenshot dialog's preview; and every other app E2E that
opens a dataset exercises the same-origin worker that must keep working. The dev server carries no
CSP, so this is a built-app assertion, as `e2e:packaged` is.

## 2026-08-30 — Modules: a first-party extension surface (feat/modules-host)

**Decision.** Tetravox gains a **module** surface: a first-party tool, compiled into `out/renderer`, that owns
one kind of data end to end — its own panel, keys, files and undo. §1's `plugins` non-goal is **narrowed**,
not withdrawn: "third-party runtime-loaded plugins (first-party modules are §13)". The whole contract is the
new ARCHITECTURE §13; this entry records the choices behind it.

**First-party first, and why the alternative was not chosen.** A runtime-loaded tier is a different product:
a module Worker with no DOM, a JSON-only bridge, permissions with reasons, a Restricted Mode for a scene that
arrives with an unknown module, a single-file library build, a §5 rule 9 rewrite and a security review — 8–9
engineer-days and a different threat model. First-party costs none of that and loses nothing that exists
today, because "community" here means a pull request that adds one directory. §13.8 keeps the path open and
names its price. The one thing stage 1 does that makes stage 2 a port rather than a rewrite is the **import
wall**: `modules/<id>/**` may reach `../host`, the shared control kit and `@tetravox/engine` **types**, and
nothing else. It is an ESLint rule *and* a source scan in `modules.test.ts`, because a lint rule can be
disabled inline and a test cannot.

**A docked slot in the right column, not a floating palette and not a tab.** The shell has no floating,
draggable or popover primitive; pane overlays are `pointer-events: none` by contract, so a palette over the
canvas would fight the WebGL grid for pointer capture; and at 1512 px the sidebars already take 608 px, so a
floating editor would cover the very pane it asks the user to click in. A *tab* was rejected for a different
reason: the feedback most module actions are judged by is the info panel's Cursor block — the value under the
crosshair — and a tab hides it at the moment it matters. The slot renders nothing while idle, so the DOM is
unchanged with no module active, and it sits outside the info panel's scrolling container, which is what makes
its 55% cap hard rather than advisory.

**One switcher in the toolbar's right column, never a button per module.** Measured, not aesthetic:
`Toolbar.tsx` is `flex-wrap`, and a second module's button in the centre cluster wraps the row at 1440 px,
which grows the header and shrinks the view grid — the same canvas-resize class the status bar was pinned
against. The status cell goes **before** the dataset cells for the same kind of reason: two BIDS-named
datasets already overflow `tvx-strip`, which does not scroll, and `ml-auto` cannot pull a cell back inside a
container that has overflowed.

**A synchronous host with a lint wall, rather than async JSON from day one.** Every scene read and write is a
call into the engine through the controller, exactly as every §8 panel's is; only files, dialogs and
confirmations are promises, because those already cross a process boundary or wait for a person. Stage 2 costs
a mechanical `await` pass over the modules that exist then. Making every call async today would have bought
that same pass in advance, at the price of every module's readability, for a tier that may never be built.

**`host.ts` is pre-freeze, and says so with dates.** Three of its members are backed by work that has not
landed — `scene.peakCentroid`, the whole of `tool`, the whole of `files` — so freezing it now would freeze it
around stubs. It grows additively and is declared frozen (§12.3 item 6) in the commit that lands the last of
them: one governance round rather than four. Meanwhile an unwired member **throws `ModuleHostError`** rather
than returning a plausible `null`, because "this build has no point tool" and "nothing is selected" must not
be the same answer to a module written against the finished surface.

**Persistence is core-typed layers plus one opaque block.** A module's geometry is ordinary `Scene.layers`, so
a build without the module still draws the scene and no pass or property editor grew a case. Its own record is
`ViewSpec.extensions[<moduleId>]`, written by the app's `serialiseScene` exactly as `theme` is and for the
same reason — `Engine.serialize()` enumerates engine fields, and a module's record is not one. A block never
holds a `LayerId` or a `DatasetId` (both are reassigned on load), is capped at 256 KiB, and — the rule that
makes the format shareable — **a block belonging to a module this build does not have is carried through
verbatim**, so opening a colleague's scene and re-saving it cannot silently delete their work. The reader is
strict about the envelope and does not inspect `data` at all.

**`moduleDirty` is a separate flag from `sceneDirty`, and the guard reads only the new one.** `sceneDirty` is
set by any cursor click — deliberately conservative, so a gesture that ended where it started still marks the
scene — and therefore cannot ever mean "the contacts were edited". The title's `•` is the OR of the two. The
discard guard runs at five sites where work would otherwise vanish without a word: New, opening a scene (which
covers Open Recent and the drop route, since all three reach `openScenePath`), and a layer row's ✕, which
closes the dataset a module's layers hang off. `⌘S` saves the scene and says plainly that it did not save the
module's files, because a module writes those from its own panel.

**Two deviations from the design worth naming.** The guard offers `Save…` only when the dirty module declares
a `save` command — a three-button question whose first button did nothing would be worse than a two-button
one. And an answer to a confirm question the controller is not waiting on is **ignored entirely** rather than
dismissing the dialog: clearing it would leave the awaiting gesture with nothing left to answer it.

**Keys are a closed pool, resolved last.** `a s d f g n p t z Delete Backspace`, unmodified or with Shift,
live only while their module is active and only after `keymap.ts` has returned `null`. So a module can never
shadow a documented binding and adding one can never change what a key already does. The single exception to
"an unmodified key stays harmless" is `when: 'selection' | 'toolArmed'`, and it is an exception with teeth:
with nothing selected the key resolves to **nothing at all**, not to a command that does nothing.

**The `docs-guard` CI job.** Two rules this repository has always stated and never been able to check: a
§12.3 frozen path in the merge-base diff without both `ARCHITECTURE.md` and `DECISIONS.md`, and a manifest's
`docs` heading missing from `USER_GUIDE.md` or from the website's `GUIDE_PAGES`. Its own job, because a
merge-base diff needs `fetch-depth: 0` and because that failure should reach a reviewer before the test legs
finish. §12.3 item 5 — the Rust signatures — is deliberately not enforced by path: a `crates/**` trigger would
fire on every implementation change and teach everyone to ignore the job.

**No new dependency, no lockfile change, and no engine or main-process change** beyond one CSP line, which has
its own entry above. The fixture module `tetravox.hello` ships in every build and is listed only behind
`?modules=hello`, because `pnpm e2e` drives the production bundle and a fixture excluded from it would prove
nothing about the bundle users get.

## 2026-08-30 — an opened scene is admitted for writing, so ⌘S saves it

**Decision.** A successful `readSceneFile` of a path whose whole compound suffix is `.tetravox.json`
adds that path to `scene-io.ts`'s `writable` set. One line, and it carves a hole in A-SHELL decision 1
(2026-08-27) that is worth naming: "being able to read `T1.nii.gz` must never imply being able to
overwrite it" still stands for every other file, and this is the one exception.

**Why it is not the general case.** The rejected primitive was `readTextFile`/`writeTextFile` over
anything on the read allow-list. This admits **one compound extension** — the app's own scene format,
matched by `isScenePath` on the whole suffix, so §7.6's `hot_LUT.json` is not a scene — and only after
a read of a path the user had already named through the Open sheet, a drop, argv or `open-file`.
Opening `study.tetravox.json` *is* naming the file ⌘S will save over: the write it enables is the one
write the user just asked to be able to make.

**The bug it fixes.** `ShellController.saveScene` writes to `sceneFile.path` when one is attached, and
`openScenePath` attaches it after `allowPath` + `readSceneFile` — but only `showSaveSceneDialog` ever
called `allowWrite`, so ⌘S on an opened scene came back "not on the write list" and the scene silently
stayed on disk as it was. Save As… worked, which is what hid it: the second save of a session was
fine, and the first was refused. `e2e/scene-save-opened.spec.ts` opens a saved scene in a fresh window,
edits it, saves with the File menu's Save Scene item, and reads the change back off disk.

**Scope.** `writeSceneFile` is unchanged: still the exact-path check, still the 8 MiB cap, still
`allowPath` on the way out. Nothing admits a directory, a pattern or a second extension.

## 2026-08-30 — module file IO: a Save sheet that admits its own siblings, and a backup main makes

**Decision.** `main/module-io.ts` adds four channels for §13 modules — `module-read-text`,
`module-open-dialog`, `module-save-dialog`, `module-write-text` — registered from main the way
`registerJobIpc()` registers the `--job` group. This **amends A-SHELL decision 1** (2026-08-27) rather
than working around it, and the amendment is in two named parts.

**Reading restates a door that is already open.** The 2026-08-27 rejection was of a general
`readTextFile`/`writeTextFile` pair. `module-read-text` is the read half only, and it is *narrower*
than what ships today: `readSceneFile` returns up to 8 MiB of any allow-listed path with no content
check, and `tetravox:subject-spaces` already reads sidecar text in main and hands it back. This one
answers only for a path already on the `tetravox://file` allow-list, caps at 1 MiB, and takes five
extensions (`.tsv .csv .json .txt .fcsv`). It admits nothing — a path still gets on the list only
through the Open sheet, a drop, argv or `open-file` — and it has no write twin. Being able to read
`T1.nii.gz` still implies nothing about writing it.

**The write family is the real change, and it is bounded by the Save sheet.** A module writes only to
paths its **own** Save sheet admitted: the file the user chose, plus that writer's declared
same-directory siblings, in a `Map<moduleId, …>` kept apart from `scene-io.ts`'s `writable`. Three
things keep "same directory" true rather than intended: a template must match
`^[A-Za-z0-9_.{}-]{1,96}$` before substitution; the substituted result must still be a plain name with
no separator, no `..` and no brace left over; and both ends are checked, because the template is what
a manifest declares and the anchor's basename is what a *file* supplies. A `{stamp}` template is
admitted as a shape (`\d{8}-\d{6}`), not as one instant, or only the first save of a session could
make a `.bak`.

**Why main does the backup and the rename.** The `.bak` is a copy of the file that is about to be
replaced, so main makes it from the path it already holds and no backup bytes cross IPC — §5 rule 3
is kept by there being nothing to carry. The write itself is `<path>.part` then `renameSync`, the
`sample-data.ts` precedent: a rename inside one directory is atomic, so an interrupted save leaves the
previous electrode table intact instead of half of the new one. A writer that did not declare a
`{name}.{stamp}.bak` gets `backupPath: null` and its write; the backup is a courtesy the manifest opts
into, not a condition of saving.

**Rejected: a main-side sibling resolver.** BIDS sibling discovery stays in the renderer, where
`open/sources.ts#firstAllowed` already probes derived sidecar names through `bridge().allowPath` and a
null return doubles as the existence check. A resolver in main would buy no admission-policy gain over
that status quo — `allowPath` admits any existing absolute path today — and would be the directory
listing IPC this app deliberately does not have. Tightening `allowPath` itself is a separate question
and is not answered here.

**Tested by refusal.** `module-io.test.ts` is new infrastructure (there was no `scene-io` unit test;
`sample-data.test.ts` is the nearest template): accepted and rejected templates, a traversal that only
appears after substitution, cross-module isolation, the read cap and extension filter, `.bak` naming,
`.part` cleanup, and every write that must be refused.

## 2026-08-30 — the window asks before closing on unsaved module edits, and offers no Save

**Decision.** `installCloseGuard` (`main/module-io.ts`) adds the codebase's first `BrowserWindow
'close'` handler — until today only `'closed'` was listened for. When the window carries the
module-edited flag, the close is `preventDefault`ed and a two-button `dialog.showMessageBox`
**{Discard, Cancel}** decides it. The flag arrives on `tetravox:set-document-edited`, which main also
hands to `win.setDocumentEdited` so macOS draws the dot in the close button.

**Why the flag is pushed and not derived.** `sceneDirty` is set by any cursor click, any layer or
dataset event and any interacting frame (`controller.ts`), so it cannot mean "a module has edits that
are not on disk"; a guard keyed on it would stop every close of every session. `UiState.moduleDirty`
is fed by a module's own `ui.setDirty`, and this channel is the one bit of it main needs.

**Why there is no Save button.** Saving a module's file means its Save sheet, its writer's filters and
its siblings, and `module-write-text` — all of which live in the renderer and the module. A Save here
would be a second write path driven from main, on a window that is halfway through closing, and §5's
write rule exists to keep there being exactly one. The renderer's own five-site guard (New, Open,
Open Recent, drop, close-dataset) is where a three-button "Save…, Discard, Cancel" belongs, because
that is where the module is still alive to save.

**Two ways it must stay out of the way.** A `--job` window never installs it: a batch render has
nobody to answer the box and would sit until the watchdog fires, spending the 45-minute CI cap on a
hung window. And `TETRAVOX_E2E_DISCARD=1` disables it entirely, read at close time so a spec can set
it per launch — the seam a windowless e2e needs to tear down a window it deliberately made dirty
(AGENTS rule 8). Both are asserted: `shouldPromptOnClose` is a pure function with a unit test for all
four cases, and `e2e/module-guard.spec.ts` closes a real window three times — Cancel keeps it,
Discard closes it, a cleared flag and the E2E seam close it with no box at all — with
`dialog.showMessageBox` stubbed in main, because an OS-modal box no click can reach would otherwise
hang the run.

## 2026-08-30 — §13's five scene fields: a module tags its layer, a point has an identity, `ViewSpec` carries a block

Phase 1 of the modules build (`feat/points-engine`). `scene/types.ts` is frozen (§12.3), so ARCHITECTURE
§4.4 and §4.6 change in this commit with it. Five additions, every one optional, and **absent reproduces the
previous behaviour** — which for these five is checkable rather than asserted: three of them are read by
nobody in the engine at all.

* `LayerBase.module?: string` — which module owns a layer's edits.
* `points[].id?` / `.group?` / `.ordinal?` — a stable identity, its electrode, its 1-based contact number.
* `PointsLayer.offPlaneOpacity?` and `.labelSource?` — the two rendering fields, decided in the entry below.
* `ViewSpec.extensions?` — the per-module state blocks.

**`module` is a `string`, not a union, and the engine never reads it.** §4.4 is the scene model; a union of
module ids would put the app's registry inside the frozen engine and make adding a module a frozen-file
change. The field exists because §4.6 reassigns every `LayerId` on load, so a module looking for its own
layer afterwards has only dataset, kind and name to match on — which two subjects' contact layers share, and
which two runs of the same subject share exactly. The app is the only reader: a module-owned layer gets a
read-only summary row where the core property editor would be, so the core per-point colour reset and the
0.5–20 mm radius slider cannot rewrite a module's invariants behind its back.

**Why a per-point `id` when the array index already identifies a point.** It does, to the engine, and it
still does: `ProbeRow.labelId`, `nearestPoint` and the instance row are all the index, and none of that
changes. But an index is not an identity across an edit. Deleting the second of twelve contacts renumbers
ten, so a selection held as an index then names a different electrode, and an undo step holding one restores
the wrong contact. Selection is therefore by `id` and survives a wholesale `points` replacement — which is
how every edit reaches the engine, since the instance buffer is keyed on the array's identity and a layer is
patched by handing it a new array.

**Why one layer with `group`/`ordinal` and not one layer per electrode.** Twelve same-kind rows each mount a
full property editor, add a stop to `[` / `]`, take a probe row and put a ✕ on the layer panel that closes
the carrier dataset. One layer with a `group` tag costs two optional fields and no rendering change at all.
`ordinal` is separate from array order because the array is drawing order and the ordinal is anatomy: a
contact inserted between 4 and 5 sits wherever the editor put it and is still ordinal 5 after a renumber.

**`ViewSpec.extensions` is written by the app, like `theme`.** `Engine.serialize()` enumerates `Scene`, and
there is no module state in `Scene` to enumerate — deliberately, because the engine has no module registry
and must not grow one. So the field is *typed* here (a scene file is one schema, not two) and *written*
there, and the app carries an unregistered module's block forward verbatim so that opening a colleague's
scene in a build without their module does not delete their work. §13.2 caps a block at 256 KiB of JSON and
forbids a `LayerId` or `DatasetId` inside one: both are reassigned on load, so a block that named one would
be silently wrong rather than loudly broken.

**The degradation contract, and the guarantee it rests on.** A scene re-saved by a build that predates a
module keeps the layer and every per-point field — they ride `serializableLayer`'s `{ ...layer }` spread and
`remapLayer`'s — and drops only `extensions`. That pass-through was already true and was undocumented; §4.6
now states it as a guarantee, so narrowing `SerializableLayer` to an explicit field list is recognisable as
the breaking change it would be. `roundtrip.test.ts` pins it by deep-equality over every key of a fully
populated layer of each kind.

## 2026-08-30 — points ghost off-slice, label themselves, and wear a selection ring

Phase 1 of the modules build, the rendering half. Three things reach §7.2, all default-off, and
`docs/ARCHITECTURE.md` §7.2 changes in the same commits.

**Ghosting is a uniform, not a program variant.** §7.2's 2D rule for a points layer — the sphere ∩
plane disc, with `|d| ≥ r` dropped — is what makes a scalp net sweep with the cursor, and it is
exactly wrong for a depth electrode: a shaft is twelve contacts along a line no single slice
contains, so scrolling shows one contact at a time and the shaft is never visible as a shaft.
`offPlaneOpacity > 0` draws the dropped points too, at the **full** radius, because there is no
cross-section to size them by. It is a `uGhostAlpha` uniform on the existing `POINTS_2D` program:
`derived.ts` already writes per-layer uniforms there, the branch is one comparison on a draw of a few
hundred instances, and a variant would double the program cache for a layer flag. At 0 — what absent
means, and what the 3D variant never sets it to at all — the shader takes the cull branch verbatim.
The value is clamped to 0…1 in the pass, because a scene file is user-editable text and a 3.0 would
make the ghosts brighter than the contacts on the slice.

**The two 2D rules diverge under ghosting, and that is the decision.** The discs ghost; the labels
stay slab-culled at `max(radiusMm, 1 mm)`. A disc at 0.6 alpha is a legible hint of where a shaft
goes. A whole shaft's worth of names on one slice is the smear the slab rule was added to prevent —
187 electrodes projected onto one axial plane, names belonging to slices 80 mm away. So `§7.2` states
both rules next to each other rather than quietly applying one of them.

**`labelSource` exists so a module never maintains a `labels` array.** The overlay read
`layer.labels` and nothing else, which is right for a parsed Gmsh view (a `T3` is independent of the
`SP`s and SimNIBS lifts it 5 mm clear of the sphere) and wrong for a layer whose text simply *is* its
points' names — and §4.6 does not serialise `labels`, so an editor that used it would rebuild it on
every edit and lose it on every open. One pure resolver, `pointLabelAnchors`, so the pass has no
branch in its loop and §11 can assert which strings a layer emits with no GL context.

**The selection ring is on the frame, by index, and only where the disc is.** `DrawInput` gains
`pointSelection` and `pointHot`, beside `gizmo` and `measureDraft` and for the same reason: which
contact is selected is pointer state, and a `*.tetravox.json` must never carry it — a scene mailed to
a colleague would open with a stranger's cursor in it. They are addressed by **array index** because
that is the frame's key into the array the pass walks; a tool selects by `points[].id`, which is what
survives an edit, and resolves it on the way in. The radius comes from `discRadiusPx`, the shader's
rule restated once on the CPU and shared with the hit test that P2 adds — `gizmoHandleAt` shares
`handlePoints` with `drawGizmo` for the same reason, and a hit rule stated twice is a hit rule that
drifts away from the picture. It returns `null` for a culled point, so a ring is never drawn around
something the pane does not show, and a stale index draws nothing rather than ringing its neighbour.

**`OverlayTheme` gains `select`, violet, engine default only.** `measure` is not in the app's
`overlayPalette` either, so this is no app token work. Violet because a ring sits *on* a coloured
disc in a pane that may also hold the amber crosshair, the cyan gizmo and the blue active border, and
§11 has to be able to name it without a tolerance that also matches one of those. Notably not a
green: `gizmoHot` is one.

**`TetravoxEngine.setPointHighlight` is a class member, not a §4.7 facade one.** The facade is what
§8's "everything the UI can do must be reachable from the `Engine` API alone" is about, and a *ring*
is not something the UI does — it is what the engine's own pointer layer shows while a tool is armed.
Same class as `showGizmo`, `gizmoAt` and `worldAtScreen`. So `MockEngine` and the app's `NoGlEngine`
need nothing for this phase.

**Nothing moves.** `DEFAULT_OVERLAY_THEME`'s existing eight fields are untouched, `pointSelection`
and `pointHot` are absent on every frame nothing sets them on, and `offPlaneOpacity` / `labelSource`
are absent on every layer. The full engine e2e suite, goldens included, is green unchanged; the one
new picture is `derived-points-ghost`.

## 2026-08-30 — `sampleVoxelBox` / `peakCentroid`: §4.3's "for probes only" becomes "and bounded local reads"

§4.3 kept `VolumeDataset.data` on the UI thread "for probes only", and a probe is one voxel. Snapping an
sEEG contact to the metal it is inside needs the neighbourhood — Slicer's editor takes a box of radius
1.5 mm and moves the contact to the intensity-weighted peak, which on a 0.5 mm CT is a few hundred voxels
and well under a millisecond. So §4.3's sentence is amended in the same commit as the code, and the
amendment carries its own bound: `derived/voxel-box.ts` reads at most `MAX_BOX_VOXELS` = **32 voxels on an
axis**, and a whole-volume scan is still not a probe.

**The cap is the decision, not a performance note.** Without one, "you may read `data` on the UI thread"
is a door to a 512³ loop inside a `pointermove` handler, and §5's whole worker-per-dataset arrangement
leaks through it. 32 rather than a millimetre limit because the bound has to hold whatever the spacing is:
1.5 mm is a 3-voxel half-extent on ernie's 1 mm T1 and 15 on a 0.2 mm micro-CT. A caller who wants more
than a box asks a worker (§6.5).

**The box is axis-aligned in voxel space, half-extent `ceil(radiusMm / spacing)` per axis.** A world-aligned
box would need the affine's row norms and would still have to be padded to whole voxels; this covers the
requested radius in every direction on an oblique volume and is one `ceil` per axis. It is clipped to the
volume rather than refused there, so a contact near a face reads a smaller box and says so through `ijk0`
and `dims`. It **refuses** two things instead of coping: `rgb24`/`rgba32`, whose samples are interleaved
components with no single value (§4.2's scalar model does not cover them either), and a query point outside
the volume — never clamped, because a snap that silently pulled a click 40 mm back inside the head is worse
than one that says no.

**The weighting is Slicer's, verbatim: `clip(v − (max − ½(max − min)), 0)`.** Half way up the box's *own*
range, not a fixed HU floor — which is what makes it work unchanged on a CT whose background is soft tissue
at ~40 HU and whose contacts are metal at ~3000, and on the same scan rescaled. It has no parameter but the
radius. The centroid is computed in **voxel indices** and mapped through the affine at the end, so the
weights and the coordinates stay in one frame; on a flat box every weight is zero and the answer is `null`,
because uniform background has no peak and returning the box centre would be a snap pretending to have found
something.

**Both are pure and exported from `@tetravox/engine`.** The app's `NoGlEngine` must give the same answers as
the real engine, and a module that re-implemented "where is this contact really" would be a second source of
truth for an electrode position. Exported for the reason the colormaps and the coordinate spaces are.

**Two references, and neither is this code.** The synthetic fixture is `testdata/ct_shafts.nii.gz` — a CT
phantom with three depth electrodes at a 3.5 mm contact pitch, oblique to every axis, on **anisotropic**
spacing (0.4 / 0.5 / 0.8 mm) so that `ceil(1.5 / spacing)` is 4, 3 and 2 voxels and an implementation that
used one spacing for all three axes is right on an isotropic volume and wrong here. It is stored as
`HU + 1024` with `scl = (1, −1024)`, so a reader that forgets §6.1's scaling is off by exactly 1024 rather
than subtly wrong. `scripts/gen-fixtures.py`'s verification half re-reads the file with **nibabel** and
recomputes every expectation in numpy, per AGENTS.md "Test data". The real-data half is
`scripts/refvalues/voxelbox_refvalues.py` over `m2m_ernie/T1.nii.gz`, which is the file that matters —
float32 with a max of exactly 65535 and a non-diagonal sform, where a box built from `dims` and `spacing`
instead of the inverse affine would pass on the phantom and fail on a subject.

**One convention had to be pinned to make the two agree: the query's voxel index rounds HALF-UP**, like
JavaScript's `Math.round`. `np.rint` is half-to-even and disagreed on every index landing exactly between
two voxels. Both references now state the rule, and the fixture's origin puts an integer voxel index at
world 0 on every axis with no query on a half-index — a test whose expectations turn on a tie-break is
pinning the tie-break rather than the rule.

## 2026-08-30 — the point tool: place on every click, select by id, and one `dragEnd` per drag

§13's contact editor needs three things the engine had no member for: a mode in which a click edits points
instead of moving the cursor, a way to say *which* point a tool is about that survives an edit, and a signal
that a drag is over. `api.ts` gains five members, an event and three types; `engine.ts` implements them;
`input/gestures.ts` gains a `GestureKind`; `input/pointer.ts` gains one slot in its precedence chain. Two
frozen files (§12.3) — `api.ts`, and ARCHITECTURE §4.7 / §7.5 / §11 edited in the same commit. Every addition
is additive and nothing is armed by default, so the whole engine e2e suite, goldens included, is unchanged.

**The template is the measurement tool** (`docs/DECISIONS.md`, 2026-08-28), deliberately and almost line for
line: the mode is the engine's because only the engine can turn a pane pixel into a world point and §8 forbids
the app deriving one; the app owns the thing that arms it and nothing else; the pointer layer is where a click
becomes an edit. What is new is that the thing being edited is **scene state a layer already holds**, not a
new `Scene` collection — §4.4's `PointsLayer` is the contact model (2026-08-30), so every edit is one
`updateLayer` and a host that never heard of this tool still sees the points move.

**Place mode does not hit-test first, and that is Slicer's semantics rather than an omission.** In `'place'`
every left click appends a point. The alternative — hit first, place on a miss — reads as helpful and is
wrong at the pitch this is for: sEEG contacts are 3.5 mm apart, about five pixels at a default zoom, and the
click that matters most is the one filling the gap *between* two contacts that were found. A hit-first rule
answers that click by selecting a neighbour, and the user's correction has silently become a no-op.

**Selection is by `points[].id`, and the engine re-finds it after every `points` replacement.** The array
index is the frame's key and cannot be an identity: deleting the second of twelve contacts renumbers ten of
them. So the tool holds `{ layerId, pointId }`, `updateLayer` re-resolves it, and an id that is no longer
there **clears** the selection with a `cleared` event rather than leaving the ring on whatever took the index.
Arming the tool also *materialises* ids — a layer whose points carry none gets `p<index>` on every one of
them — so that the tool, the selection and the saved scene name the same contact by the same string instead of
the engine answering with ids that are not in the scene.

**A ghost is never hit.** `offPlaneOpacity` draws the off-slice contacts of a shaft so the shaft reads as a
shaft (2026-08-30), and every one of those discs is at a position the pane is *not* showing a cross-section
of. Grabbing one and dragging it would move a contact in a plane it is not in, by a delta measured in a plane
it is not in. So the hit test asks the disc rule with the ghost switched off, which is one argument
(`offPlaneOpacity: 0`) rather than a second rule: `overlay/point-ring.ts`'s `discRadiusPx` is the shader's
rule stated once, and the ring, the hit test and the picture cannot drift apart — the arrangement
`gizmoHandleAt` already has with `handlePoints`. The floor under it is `max(disc, 8 px)`, because a 0.8 mm
contact at 0.5 mm/px is a 3 px target and a hand does not aim at 3 px.

**One `dragEnd`, delivered from all three of the gesture machine's exits.** The gizmo drag discards its
`end` (`#onUp` is `void g`) because it has no host that cares; a point drag does — one drag is one undo step
and one dirty mark, and the module's `.bak` is the only other net. The `end` arrives from `#onUp`, from
`#onCancel` (which is `pointercancel` **and** the window `blur` bound to the same handler) and from the
second-pointer branch of `down()`, whose events until now were read only for a `begin`. All three are
forwarded for kind `'point'` and for no other kind, and `gestures.test.ts` has a case per exit — a tool that
listened to only the first would leave a half-committed edit behind every time a user switched windows
mid-drag.

**`GestureKind 'point'` is resolved in the 2D branch, between `Shift` and `space`.** After the ctrl/meta and
`Shift` tests so a menu accelerator is still not a drag and `Shift`+drag over a contact is still the layer's
opacity; before the `space` test, and testing `space` itself, so `space`+drag over a contact still pans the
pane. §7.5 binds those three and a new tool does not get to quietly take them. `GestureMachine.down` and
`resolveGesture` now take a `GestureTargets` bag where `overGizmo` was a positional boolean — `overPoint`
would have been a fifth — and a bare boolean is still read as `{ overGizmo }`, so no existing caller changes.

**One armed mode at a time.** Arming the point tool disarms measure mode and `setMeasureMode(true)` disarms
the point tool. Both take the left click away from the cursor, and there is no place in §8's chrome that could
honestly show which of two armed modes a click went to. §7.5 states the invariant.

**`Esc` is `place` → `select` → off**, in the engine's own `keydown` beside `cancelMeasurement`'s and
**before** the "is the pointer over a pane" early return, so it works with the pointer over the panel — which
is where a user's pointer is when they decide they are done placing. It cannot be the app's: `keymap.ts`
returns `cancelMeasurement` for `Escape` unconditionally and `Shell.tsx` `preventDefault`s it, so "core first,
module on null" would never reach a module. Two steps rather than one because the two modes fail differently:
a user who armed `place` by mistake wants out of *placing*, not out of the tool.

**The hover hit test runs only while `select` is armed.** §8 budgets a volume hover at 16 ms and the 2D
`#onMove` path is the hottest code in the pointer layer, so an unconditional per-move CPU test over a points
layer would be a tax on every user who is not editing points. Armed, it sets `DrawInput.pointHot` and the
canvas cursor; unarmed, it is one property read. `pointer.spec.ts` keeps a timing case on the unarmed path so
that stays true.

**Both mocks, and one of them behaviourally.** `MockEngine` inside the frozen `api.ts` throws, like every
other member of it — its job is to be the compile-time proof that the facade needs no GL. The app's
`NoGlEngine` implements the tool **for real** (arm/disarm, ids, selection by id, place, drag, the events),
because the app's e2e launches with `?engine=mock` and there is no canvas there for a pointer layer to listen
to. Its hit test is the engine's own exported `pointAtPane`, so "which contact did that click grab" has one
answer in both engines; what it cannot borrow is the pane, so its 2D pane is an explicit `pointPane` with its
in-plane origin at the cursor — the case the real engine reduces to when the scene anchor and the cursor
coincide — and its 3D hit test answers `null` rather than inventing a projection from a camera matrix that
never drew anything. `pointToolClick` / `pointToolDrag` / `pointToolDragEnd` are the three calls the real
pointer layer would have made, exposed as a seam like `terminations` and `theme`, and not on `Engine`.

**One P1 member had to be corrected to make the hover ring work.** `setPointHighlight({ hot: null })` kept the
old value: the implementation read `highlight.hot ?? this.#pointHot`, and `??` cannot tell `null` — the value
a caller passes to *clear* one half — from "not mentioned". It now tests `'hot' in highlight`. Without it, a
pointer leaving a contact could only clear the hover ring by clearing the selection's with it.

**Nothing moves.** No mode is armed unless something arms it, `pointSelection`/`pointHot` stay absent on every
frame that predates a tool, and `resolveGesture` returns exactly what it returned for every press that is not
over a point with a tool armed. The full engine e2e suite (both renderer projects) and every golden are
unchanged; the new coverage is `points-tool.spec.ts`, which asserts the drag as `40 · mmPerPx ± 0.05 mm`
derived from §3 rather than from the engine.

## 2026-08-30 — the module host is wired, and frozen: §12.3 gains item 6

**Decision.** `packages/app/src/renderer/src/modules/host.ts` is a §12.3 frozen interface from this
commit, at `MODULE_HOST_VERSION = 1`, because this is the commit in which its last three unwired
members stopped being stubs: `host.tool` is the engine's §4.7 point tool, `host.files` is
`createHostFiles(manifest, bridge().allowPath)` over §5 rule 11's channels, and
`host.scene.peakCentroid` is the engine's §4.3 bounded local read over the dataset the module names.
`ModuleEvents.pointTool` **is** `EngineEvents.pointTool` — the three point-tool shapes are re-exported
from `@tetravox/engine` rather than declared a second time — and the event reaches a module the way
`layers` and `measurements` reach the store: one `engine.on('pointTool', …)` in
`ShellController.attach`, fanned out to whoever subscribed.

**Why the freeze is here and not in Phase 0.** A surface frozen before the work behind it exists is a
surface frozen around stubs, and every one of the three would have had to be amended: `addLayer`
stamps a field `scene/types.ts` did not have, `peakCentroid` needs a helper the engine did not
export, `tool` and `files` had no implementation at all. The design named this moment ("Phase 3
completes the surface") precisely so the governance round would happen **once**, with the whole
surface in front of the reviewer, rather than four times with a quarter of it each. `MODULE_HOST_VERSION`
is what a module names in `manifest.hostApi`, so the freeze is not a promise never to change the host
— it is the promise that a change is additive, documented in the same commit, and that a breaking one
bumps an integer the registry test checks.

**The stubs stay.** `createModuleHost`'s `tool`, `files` and `peakCentroid` remain optional
dependencies whose defaults throw `ModuleHostError`, even though the shipping build passes all three.
Two reasons. A harness builds a host with none of them and asserts exactly that distinction — "this
build has no point tool" is a different answer from "nothing is selected", and a module written
against the second must not silently do nothing against the first. And a module compiled against a
later host will meet an older build one day; a member that throws is the only shape in which that is
reportable rather than invisible.

**The dialogs take their title, filters and templates from the manifest.** `main/module-io.ts` now
imports `MANIFESTS` — the data-only barrel main already validates job actions against — and looks up
the reader or writer a sheet names, so an Open sheet offers a declared reader's extensions and a Save
sheet admits a declared writer's sibling templates. The renderer still sends its own copies and they
are still sanitised on arrival, because they are the fallback for a module a build's barrel does not
carry (a harness, or a `--job` window told about one). The half that matters is the sibling template:
it is what admits a *second* path for writing, so it is the one that stops being renderer-supplied
the moment main can look it up. Nothing is trusted for coming from a manifest — every template is
still validated before substitution and its result again after.

**One sibling resolver, not two.** `modules/siblings.ts` owns the manifest's token rules, the
filename-segment rule, the three-ascent limit and `resolveSibling`; `hostFiles.ts` imports them and
`ShellController.dispatchSiblings` calls the same function. The two had grown independently on
parallel branches with different strictness — one normalised `a/../b` and the other refused it — and
a path rule that is right in one of two places is a path rule that will be wrong in the other. The
stricter reading won: a re-descent, a climb past the root, an empty segment and a backslash are all
refused rather than normalised, because `../a/../../etc/passwd` normalises to something perfectly
ordinary and this is the last place either a manifest's template or a filename on disk can be caught.

## 2026-08-30 — the module job envelope: one action type, and the manifest is its schema

**Decision.** A module operation reaches `--job` as `{ "type": "module", "module", "op", "args" }` and never
as an action type of its own. The automation surface has two closed switches — `main/job.ts`'s
`validateAction` and `automation/run.ts`'s `runAction` — and they are the whole cost of a job action; a
module that wanted `{ "type": "seeg-snap" }` would make every module after it pay that cost again, in two
files neither module owns. One envelope, edited once, and `modules.test.ts`'s rule that nothing
module-specific appears in the shell survives into automation.

**The manifest is the schema.** `module` is looked up in `MANIFESTS`, `op` in that manifest's `operations`,
and `args` against the operation's own `ArgShape` — in **main**, before a window exists, which is what keeps
§2.6's promise that every problem in a job file is reported at once with a path into the document. Nothing
new was needed for that: `MANIFESTS` is the data-only barrel `module-io.ts` already imports, and a manifest
that stopped being erasable data would break this validator first.

**An undeclared `args` key is an error, and a `set`'s `patch` key is not.** The asymmetry is not an
inconsistency: a `patch` is a `Partial<Layer>` that `updateLayer` merges and nothing here can enumerate,
while an operation declares every argument it takes. So an undeclared argument is a typo, and a typo that is
silently dropped is a job that appears to have run — the worst outcome available to an unattended render.

**`path` and `out` are the two types that are about files, and they are opposites.** A `path` is an input and
gets exactly what `scene.files` get, for the reason §5 directive A2 gives: `${VAR}` expanded, resolved
against the job file, allow-listed before the window opens, and handed to the renderer already resolved. An
`out` is a name under `--out`, held to the same `outName` rule every other output is, and admitted to that
module's write list (§5 rule 11) together with the sibling templates its writers declare — the union of them,
because an `out` names a file and a job has no vocabulary for "using the electrodes writer". That admission
is the whole mechanism by which a module can save in a batch run: there is no Save sheet to open, and a
second write path driven from main is what §5's write rule exists to prevent. It also means an `out` can
never name the file the job read, so the first save in a fresh `--out` mints no `.bak` — there is nothing
there to back up.

**`ArgType` gains `path?`.** The sEEG `load` operation takes a T1 it will use if it is given one, and
`string?` would have carried the same value with none of the meaning: only a `path` joins `jobInputPaths`,
and a path a job named but main never allow-listed is a file the module is told about and cannot read.
Additive, and absent reproduces the previous behaviour.

**`JOB_SCHEMA_VERSION` does not move.** It is bumped when a required field appears or a default changes.
An unknown action type was already rejected with a message naming the types that exist, so a job written
before today behaves identically, and a job written today against an older build is refused rather than
half-run. For the same reason `job-result.json` grows `modules: [{ id, version }]` **only when the run
actually used a module**: a job that uses none produces the result file it produced before, byte for byte,
and a client parsing it needs no version check to know what it is looking at. The list is main's answer
rather than the renderer's, since main validated the actions against the manifests and already knows every
module the run depends on — and a result naming the version that produced a figure is what makes the figure
re-derivable a year later.

**`validateJob` and the four helpers take the manifest list as a last argument, defaulted to `MANIFESTS`.**
No shipped manifest declares every `ArgType`, so a validator driven only by what ships would have eight
untested branches; the seam is the same one `shouldPromptOnClose` takes `env` for, and the tests still run
the whole envelope against the real barrel through `tetravox.hello`'s `echo` so the default binding is
proven and not assumed.

## 2026-08-30 — AUTOMATION §2.7 is generated from the manifests, and CI grows its first Python step

**Decision.** The table of module operations in `docs/AUTOMATION.md` is written by
`scripts/sync-module-docs.mjs` from the manifests themselves, and `docs-guard` runs it with
`--check`. A hand-written table would be a **second declaration** of the automation surface, and the
two would agree exactly until somebody added an argument — at which point the documentation would be
the thing telling a user their job was legal and the validator the thing refusing it. Generating it
is how "the manifest is the schema" stays true of the documentation as well as of the code.

**It imports each `<id>/manifest.ts`, not the `manifests.ts` barrel.** Node runs TypeScript by
stripping the types, and a manifest's own imports are all `import type` and vanish with them — so a
manifest file is a standalone ES module the moment the annotations are gone, which is the same
property `modules.test.ts` already enforces for its own reasons. The barrel is not: it carries a real
`import { helloManifest } from './hello/manifest'`, extensionless, which is a TypeScript convention
Node's resolver does not implement. Type stripping is unflagged from Node 23.6 (CI's Node 24 and a
local Node 25 both need nothing) and behind `--experimental-strip-types` from 22.6 to 23.5, so the
script re-execs **itself** once with the flag if the import fails the way an older Node fails it —
one retry, guarded by an environment variable, rather than a build step and a generated JSON file
nobody would remember to regenerate.

**The section is delimited by markdown, not by an HTML comment.** `<!-- BEGIN GENERATED -->` was the
obvious marker and is the wrong one here: `website/scripts/sync.mjs` escapes every tag it does not
recognise, so the marker would appear as visible text on the published page. The script instead owns
everything from its `### 2.7` heading to the next heading **at that level or above**, or the next
`---` rule. Both halves of that sentence are load-bearing and both were found by a failing test: a
scan that stopped at any heading stopped at the first `####` of the section's own body and
re-inserted the section in front of the tables it had just written, and a splice done on strings
rather than on lines ate the blank line above the heading and then glued the heading to the
paragraph above it. A generator whose first run looks right is exactly the kind that needs its own
tests.

**CI's first Python step, and its own job.** `python -m unittest discover -s python/tests` runs under
`actions/setup-python`, pinned to 3.12, installing nothing: the client is standard library only, and
that is a design decision rather than an omission (`python/pyproject.toml`). It is a separate job for
the reasons `docs-guard` is one — no pnpm install, no toolchains, ~20 seconds — and specifically not
a step of `test`, where it would run a second time on the macOS leg at 10x the minutes for identical
coverage. The end-to-end halves (`test_client.py`'s example run, `test_capture_examples.py`) skip
when there is no build and no data, exactly as every real-data test in the repository does; what CI
gates is the **documents** a `Job` builds, which is the half that is the contract with
`main/job.ts` — and the half whose other end `job.test.ts` asserts.

This is the first non-JavaScript, non-Rust dependency in the workflow, and it is worth naming as a
cost: the Python client has shipped untested by CI since it was written, its schema is the same
schema the validator implements, and the two drifting is a class of bug no other test in the
repository can see.

## 2026-08-30 — the module host gains `scene.activePlane()`, and nothing else about a view

**Decision.** `ModuleHost['scene']` gains one member — `activePlane(): { normal, point } | null` —
answering the plane the **active 2-D pane** is showing, with the cursor as its point, and `null` for
the 3-D pane. `host.ts` is frozen (§12.3 item 6), so ARCHITECTURE §13.1 changes in this commit with
it; `MODULE_HOST_VERSION` does not move, because the addition is additive and absent it was simply
not askable.

**What made it necessary.** The sEEG editor's contact list quotes each contact's **distance from the
plane you are looking at** — the number that says "this one is on your slice, that one is 8 mm
behind it". A module has no other way to know: `ModuleHost` publishes layers, datasets and the
cursor, and the plane a pane draws is the view's `{normal, up}`, which is engine state. The
alternatives were all worse in a way §13.7 rule 7 already names. Deriving the normal from the pane's
`SliceMode` would be a second source of truth that is wrong on an oblique view and does not follow an
in-plane rotation — the same class of mistake §8 forbids when it tells the app not to turn a pane
pixel into a world point itself. Quoting the 3-D distance from the crosshair instead would be a
different quantity wearing the same label: a contact exactly on the slice but 30 mm to the left of
the crosshair would read 30 mm, which is precisely the reading a clinician must not get from a column
headed "off-plane".

**Why this shape, and why nothing more.** `{ normal, point }` rather than a `View` or a `ViewId`:
§7.5's rule is that a slice pane shows the plane with the view's normal **through the cursor**, so
those two vectors are the whole of the answer, and a module that received a `View` would also receive
a camera, a zoom and a per-view layer visibility it has no business reading. `null` for the 3-D pane
is the honest answer rather than a fabricated plane, and a panel that shows a dash for it is showing
the truth. The normal is re-normalised in the controller rather than trusted: a `*.tetravox.json` is
user-editable text, and a non-unit normal there would silently scale every distance a module quotes.

**It is always wired.** Unlike `tool`, `files` and `peakCentroid`, this is not an optional dependency
of `createModuleHost`: it is answered from the controller and the store, which are required, so there
is no build in which the shell exists and the active pane does not. Nothing here can throw
`ModuleHostError`.

## 2026-08-30 — `tetravox.seeg`: the contact editor, and the library under it

The first product module (§13), reproducing the 3D Slicer `SEEGContactEditor`'s Inputs → Edit → Save
loop over a BIDS-iEEG `electrodes.tsv` and the registered CT it was localised on. It reads and writes
the same files as that module and as `seegprep`, so the two can be used on one subject
interchangeably. This entry records what it decides that a reader would otherwise have to infer.

**A shared contact library, and a line drawn through it.** The owner's requirement was that DBS leads
and ECoG grids be addable later without a fork, so `modules/shared/contacts/**` holds everything that
is true of *any* set of named implanted positions — the model and its identity rules, the tolerant
reader, the canonical writer, the editlog schema, the PCA line primitives, the palette, the layer
bridge, the snap scoping — and `modules/seeg/**` holds what is true of a **depth electrode**. The
test of where the line falls is simple: a rule that a 4×8 grid would also obey is shared, and one
that mentions a shaft is not. `refitShaft`, the tip rule and the `seegprep` file layout are therefore
sEEG's; `fitLine` and `respaceEven` are not. Everything under `shared/` is inside §13.1's import wall,
which is what keeps "shared" from becoming a back door to the store.

**The tip rule is stated, because Slicer's is a stub.** `_tipSign` there has a docstring describing a
heuristic and a body that returns `1.0`, and the module's own README lists "verify contact 1 =
deepest" as a known limitation. Here: **contact 1 is the end of the shaft nearer the reference
centre**, where the reference is the bound volume's bounding-box centre (falling back to the centroid
of every contact). Not the electrode's own centroid, which lies *between* its ends and would make the
rule a coin toss. It is a heuristic and not a brain mask — an occipital shaft entering near the
midline can defeat it — so the tip contact is marked in the panel, `t` pins the other end per
electrode, and the choice is saved with the scene.

**Only Re-fit and Renumber ever relabel.** Loading, placing, dragging, snapping and deleting leave
every contact's number and name exactly as they were. A clinical table's numbering is wired to the
recording system through its `csc` column, so a renumber is a decision, not a side effect — and both
buttons that make it say so. New names keep the **zero-padding the file used** (`LINS01`, not
`LINS1`), which is the Slicer defect that made every relabelled contact read as `added` on the next
load.

**Floats are formatted like Python's `repr`.** `seegprep` writes `repr` so its tables round-trip bit
for bit, and JavaScript disagrees with it in three places: `String(3)` is `3` where `repr(3.0)` is
`3.0`, `String(1e-7)` is `1e-7` where `repr` is `1e-07`, and the two switch to exponent notation at
different magnitudes (21/−7 against 17/−4). `formatFloat` is CPython's layout rule over
`toExponential()`'s shortest digits, pinned by a generated fixture of two dozen pairs. The
consequence that matters: **an untouched contact is written back byte for byte**, which is what makes
the `status` column mean something.

**The save is three files and the editlog's name is a contract.** The table (tab-separated, LF, the
original columns in their original order with `electrode` / `contact` / `status` appended if absent),
a `<name>.<stamp>.bak` main copies from the bytes that were there, and `<stem>_editlog.json`.
`seegprep`'s CLI globs `<derivatives>/sub-<id>/ieeg/*_electrodes_editlog.json` and refuses to re-run
over a hand-edited subject without `--force`, so a save whose stem does not end in `_electrodes`, or
which lands outside an `ieeg/` directory, is warned about **before** it is written. The editlog keeps
every count Slicer's wrote, under the same names, and adds a per-contact diff — counts answer "was
this hand-edited?", and the reviewer three months later is asking "what was changed?".

**`status` keeps what the localiser said.** `edited` for a contact that moved by more than 1e-3 mm
(Slicer's L1 test), `added` for one with no row behind it, and otherwise the row's own status if it
had one — so `located` and `gapfilled` survive a save that did not touch them, rather than being
flattened to `kept`.

**Undo is a `{ before, after }` pair.** `ModuleHistory` is a stack of states: `undo()` pops the last
thing pushed and moves it to the redo side, which expresses "restore this snapshot" exactly and
cannot express a redo on its own — after an undo, `redo()` would hand back the state just restored.
Pushing the pair makes both directions correct with the published host surface and no second stack.
A drag is coalesced by comparing positions against the snapshot taken at `selected`, because a plain
click emits `selected` and then one zero-length `dragEnd`; a snap of any scope is one entry however
many contacts moved.

**Two things Slicer does that this does not.** Its display preset also puts the CT *above* the T1,
and `ModuleHost` has no `reorderLayers`; adding one for a display nicety is not worth a §12.3 change,
so the module applies the colormap, the opacity and the 150 HU `mode: 'hide'` floor and *says* when
another volume is drawn over the CT. And a table opened before any volume is held rather than
loaded — a module cannot open a dataset, and inventing a way for it to would be a second load path
beside `runOne`'s.

**The `sub-P076` sample table was deliberately not committed.** It is patient-derived electrode
geometry; `gen-fixtures.py` writes a table with the same column set over the CT phantom instead, plus
one deliberately awkward file (BOM, commas, CRLF, `R`/`A`/`S`, no group column, a ragged row) for the
reader's tolerance. The real-data half is gated on `TETRAVOX_SEEG_TESTDATA` and asserts properties
rather than numbers, because a real table's numbers belong to the site that produced it.

## 2026-08-30 — the point tool is offered a press only when §7.5 has not already bound it

`resolveGesture` has carried this promise since the `'point'` kind was added: "`Shift`+drag over a contact
is still the layer's opacity and `space`+drag is still the pan … a new tool does not get to quietly take
them". It was true of the **drag** and false of the **press**. `pointer.ts`'s `#onDown` asked the tool about
every left press before the gesture machine resolved anything, and `pointToolDown(viewId, x, y, is3D)` has
no modifiers in its signature, so a `Shift`+opacity drag that happened to start on a contact selected it,
emitted `selected`, moved the crosshair through the sEEG editor's handler and re-cut all three slice panes —
mid-gesture, before the opacity drag it was supposed to be had moved a pixel. In `place` mode it was worse:
the press returned `'consumed'`, so `Shift`+opacity and `space`+pan were simply unreachable in a 2D pane
while the tool was armed, and a Windows/Linux `Ctrl`+click placed a contact and an undo step where §7.5 says
a platform-modified press "is not a drag".

The same slot had no idea whether a gesture was **already running**. A second finger landing mid-drag ran the
tool's press logic first: in `select` mode it selected whatever that finger touched and overwrote the engine's
`#pointDrag`, and only then did `GestureMachine.down` end the interrupted gesture — so the `dragEnd` that
followed named the *second* contact. The sEEG editor compares positions against the snapshot its `selected`
handler had just replaced, found nothing moved, and skipped the commit: a real contact edit with no history
entry and no dirty mark, on a designed-for touch path (`touchAction: 'none'`).

**One gate, in front of the tool, expressed as a pure function.** `input/gestures.ts` gains
`pointToolTakesPress(button, mods, gestureActive)` beside `resolveGesture`, and `#onDown` consults it before
`pointToolDown`. It declines a non-primary button, a press carrying `ctrl`/`meta`/`shift`/`space`, and any
press arriving while `GestureMachine.active`. It lives next to the resolver rather than in the DOM layer
because it is the same decision about the same press, and `gestures.test.ts` pins the property that ties them
together: over all sixteen modifier combinations, `pointToolTakesPress` is true **exactly** when
`resolveGesture` would answer `'point'`. `alt` is deliberately not gated — §7.5 reserves nothing for it on
the primary button, so an `Alt`+press is still an ordinary tool click.

**§7.5's `place` bullet is amended rather than the code bent to it.** It said "every left click places"; it
now says "every *unmodified* left click places", which is the behaviour that leaves the three gestures §7.5
binds where §7.5 puts them. This is a documented behaviour change, and it is the one the same section already
demanded two bullets further down.

**Measure mode is left exactly as it was.** It shares the ungated shape — `#onDown` offers it every left
press too — but §7.5 states it without qualification ("while it is on, a left-click **places a measurement
point** instead of setting the cursor"), and it predates §13. Gating it would be a behaviour change with no
contract asking for it, so it is not made here; the asymmetry is now written into §7.5 so the next reader
finds it stated rather than inferred.

**What this does not fix, deliberately.** A pinch attempted in `place` mode still places a contact per finger.
That is not the ordering bug: `place` returns `'consumed'` and returns *before* `machine.down` ever runs, so
no gesture is in flight when the second finger lands and no `gestureActive` guard can see it. It is the direct
consequence of place-on-`pointerdown`, which §7.5 chooses on purpose and `points-tool.spec.ts` pins as
intended, and every one of those placements is committed and undoable.

## 2026-08-30 — a disarm mid-drag commits the drag: `Esc` means what `pointerup` means

`Esc` is §7.5's `place` → `select` → off key, handled in the engine's own keydown before the "is the pointer
over a pane" test — which is what makes it work with the pointer over the panel, and which also means it is
**not** gated on a gesture being in flight. It cannot be: a key that only worked when no button was down
would not be the mode key. So a user who grabs a contact, drags it three millimetres and presses `Esc`
before releasing was reaching `setPointTool(null)` with `#pointDrag` still live. It threw the drag away and
emitted only `cleared`.

That left the edit in neither state. Every intermediate position had already been written into the layer by
`pointToolDrag` and adopted by the host through the `layers` event, so the contact stayed where the drag had
put it — but the commit point never arrived: no history entry, no `ui.setDirty(true)`, no `•` in the title,
and `confirmDiscardModuleEdits` waving the next scene open straight through. Worse, the *next* commit's
before-snapshot bakes the moved position in, so the `Esc`'d move becomes permanently un-undoable. On the
later `pointerup`, `endPointDrag` found `#pointDrag === null` and emitted nothing; `pointercancel` never
fires for a key press, so no other exit rescued it.

**Committed, not reverted.** The two honest exits are "the drag happened" and "the drag never happened", and
`Esc` is made to mean the first: `setPointTool(null)` calls `endPointDrag()` before it clears anything, so
`dragEnd` arrives — carrying the position the drag actually reached — and then `cleared`. That order is the
one a host is written for (commit on `dragEnd`, reset on `cleared`), and it keeps §7.5's "one drag is one
undo step and one dirty mark" true however the drag ended. Reverting was the alternative and was rejected:
`Esc` in this tool is documented as a *mode* key, not an undo, and a key that silently rolled a movement back
would be the only place in the app where a scene edit vanishes without a history entry. A user who wants the
move undone has an undo.

**It is skipped when there is nothing left to commit.** `removeLayer` disarms *after* the layer has gone and
`Engine.load` replaces every layer id, so the guard is "does the dragged point still resolve" — those two
paths emit `cleared` alone, exactly as before, rather than a `dragEnd` for a contact that no longer exists.

`NoGlEngine` mirrors it in the same commit. The app's E2E drives `?engine=mock`, and a rule that held only in
the WebGL2 engine would be a rule the shell is never tested against.

## 2026-08-30 — `discRadiusPx` is in device pixels, because `mmPerPx` already is

`Camera2D.mmPerPx` is millimetres per **device** pixel. Everything upstream says so: `fitMmPerPx` is fed
device-pixel viewport rectangles, `sliceViewProj`'s orthographic box is `widthPx · mmPerPx` over a
device-pixel `widthPx`, and `paneToWorld` / `worldToPane` take device-pixel pane coordinates. The points
shader expands a world-space quad of radius `sqrt(r² − d²)` millimetres and applies nothing else, so the
cross-section rasterises at exactly `radiusMm / mmPerPx` device pixels.

`discRadiusPx`'s sphere branch multiplied that by `uiScale`, and its docstring said `mmPerPx` was "in CSS
pixels". Both were wrong, and they were wrong in the one place where being wrong is invisible: **every §11
pane is DPR 1**, where `uiScale` is 1. On a Retina display the two consumers of that function — the
selection/hover ring (`passes/overlay.ts`) and the CPU hit test (`layers/points.ts#pointAtPane`, and through
it `pointAtScreen` and every armed click) — were both computed at **twice** the radius of the disc the pane
had drawn: a ring visibly detached from its contact, and a click a whole disc-radius outside a contact still
grabbing it. The `dot` branch was right on both sides all along, which is what identified this as a unit
error rather than a choice: `derived.ts` sends `uDotPx = 4 · uiScale`, so `DOT_RADIUS_PX · uiScale` is the
matching CPU constant. One radius is a world quantity and the other is a screen one.

So the `* uiScale` is dropped from the sphere branch only, and the same doubled expression is removed from
the 2D point-label lift in `passes/overlay.ts` — its 3D twin was already `6 · m.scale`, six *CSS* pixels
scaled, which is the other convention and correctly applied. Nothing moves at DPR 1, so no golden changes.

**`POINT_HIT_MIN_PX` stays 8 *device* pixels, deliberately, against the review's suggestion.** Scaling the
floor by `uiScale` would keep the minimum target a constant physical size, which is the better ergonomic
argument — but §7.5 states the rule as `max(disc px, 8 px)` and the constant's own comment ties it to the
cut-plane gizmo's `HANDLE_HIT_PX`, so that "the two grabbable things in the frame use one convention". A
change here is a change to both, and to a documented number, for a floor that only matters on a contact
whose disc is under 8 px. It is recorded here as a known asymmetry rather than made silently: the floor
shrinks to 4 CSS pixels at DPR 2, and if it is ever raised, the gizmo's goes with it.

**A DPR-2 case now exists**, because a rule the suite cannot see is a rule that drifts back. `?dpr=2` plus a
CSS-sized canvas gives `points-tool.spec.ts` a pane whose backing store really is twice its CSS size, and
the test reads the drawn disc's own width off the framebuffer, then asserts the ring sits one scaled gap
outside *that* and the hit boundary is *that* — the shader is the reference, not the CPU rule.

## 2026-08-30 — the snap neighbourhood is Slicer's `rad_vox`, not `ceil`

`sampleVoxelBox` computed its half-extent as `ceil(radiusMm / spacing)` per axis. Slicer's sEEG editor
computes `rad_vox = np.maximum((radius_mm / spacing).astype(int), 1)` — truncation, never below one voxel
(`SEEGContactEditor.snapToMetal`). The two agree only when `radius / spacing` is an integer, and they are
different on every CT anyone actually snaps on: at the module's default 1.5 mm radius, a 1 mm CT gets a
5×5×5 window here against Slicer's 3×3×3, and a 0.45/0.45/0.6 mm bone CT gets half-extents (4,4,3) against
(3,3,2).

**This is a parity rule, so `ceil` was simply wrong.** `USER_GUIDE.md` tells users the module "reproduces the
3D Slicer SEEG Contact Editor workflow … so the two can be used on the same subject interchangeably", and a
snap is interchangeable only if it searches the same neighbourhood. The extra shells are not free either: on
a 3.5 mm contact pitch the larger box reaches along the shaft, and the divergence appears exactly in the case
snap exists for — a click that is 1 mm *off* the intended contact. On the phantom, a click 1.2 mm off contact
A2 toward A3 lands 0.77 mm from A2 under Slicer's rule and 1.64 mm under `ceil`.

Three pieces of evidence say the `ceil` was an accident and not a decision. The old worked examples in
`voxel-box.ts` and in this file — "1.5 mm is a 3-voxel half-extent on ernie's 1 mm T1 and 15 on a 0.2 mm
micro-CT" — are wrong for `ceil` (which gives 2 and 8) and are exactly Slicer's box *widths*. This file
claimed "the weighting is Slicer's, verbatim" while the neighbourhood it weighted was not. And **no test
could have caught it**: both numpy references, `gen-fixtures.py`'s `_box_indices` and
`refvalues/voxelbox_refvalues.py`'s `box_indices`, re-implemented `ceil` from the same wrong spec, so the two
"independent" implementations agreed on the wrong rule.

So all three now compute `max(trunc(r / s), 1)`, `testdata/manifest.json` and
`scripts/refvalues/voxelbox_refvalues.json` are regenerated, and two cases exist for this rule alone:
`off-toward-neighbour` on the phantom (the mislocalised click above), and `default-radius` on `T1.nii.gz` —
because every other real-data query uses an integer radius on 1 mm spacing, where `ceil` and `trunc` are the
same number and the file could not tell them apart.

**Two deviations from Slicer stay, and are named rather than left to be discovered.** The query's voxel index
is rounded HALF-UP (`Math.round`); Python's `round` is half-to-even. It differs only for an index exactly on
a half, and half-up is this repository's convention wherever a pixel or a voxel index is rounded. And a
**flat** box answers `null` where Slicer's threshold carries a `+ 1e-6` that makes every weight
`0.5 × 1e-6 > 0`, so Slicer returns the box's geometric centroid. Uniform background has no peak; returning
its centre would be a snap pretending to have found something, and the module counts a refusal as "did not
move" rather than moving a contact to the middle of a window.

**One fixture constant moved with it.** `seeg_offset`'s per-contact miss was `0.5 / 0.25 / 0.2` mm, which put
contact A01 at world z = −11.6 — voxel index **5.5 exactly**. Which voxel a box is centred on then turns on
the last bits of an inverse affine (float64 in numpy, a float32-valued matrix inverted in the engine), and
`gen-fixtures.py` already refuses to let a fixture turn on a tie-break for precisely this reason. The
`ceil` box was two voxels deeper than it needed to be and absorbed the one-voxel shift; Slicer's is tighter,
and the same tie moved the centroid 0.08 mm. The offsets are now `0.47 / 0.29 / 0.19`, which keeps every
query at least 0.03 of a voxel from a half-index on every axis.

## 2026-08-30 — the zero-length `dragEnd` is written into the contract, not suppressed

A `select`-mode click grabs the point under it, and a grab is a drag: the press starts a `'point'` gesture
and the release ends it. So a plain click emits `selected` and then one **zero-length** `dragEnd`, and
clicking through a list of contacts emits `selected`, `dragEnd`, `selected`, `dragEnd`, …

`api.ts`'s `PointToolEvent` described `dragEnd` only as "a `select`-mode drag finished, **once** … this is the
commit point, not the change", and §7.5 said the gesture's end "becomes exactly one `dragEnd`, which is what
makes one drag one undo step and one dirty mark for the host". Read as instructions — which is how a module
author reads a frozen interface — those two sentences say "push undo and set dirty on every `dragEnd`", and
a host that does exactly that marks itself dirty for merely *looking* at contacts: the OS close guard arms,
§13.3's discard prompts start appearing, and the 50-slot history fills with no-ops.

The knowledge existed. It was in `points-tool.spec.ts`'s comment ("a host that treats every `dragEnd` as an
edit would otherwise record an undo step per selection"), in `tetravox.seeg`'s editor header, and in this
file's own sEEG undo-coalescing entry. None of those is the contract a *second* module is written against.

**Stated, not suppressed.** Suppressing the event when nothing moved would make §7.5's sentence true as
written, and it was the tempting fix. It is the wrong one: the grab genuinely happened, a host may want to
know a drag began and ended on the same pixel, and removing an event that a frozen interface has emitted
since it was frozen is a behaviour change to `Engine` in a contract whose whole promise is "absent reproduces
the previous behaviour". A documented exception is worse than no exception and far better than a silent one.
So `PointToolEvent`'s docstring and §7.5 both now say a click emits a zero-length `dragEnd` and that a host
compares positions against the snapshot taken at `selected` before committing — which is what the first-party
module already does, and now for a reason a reader can find.

`api.ts` is §12.3-frozen, so this documentation-only edit lands with its `ARCHITECTURE.md` change in the same
commit, exactly as a signature change would.

## 2026-08-30 — the ⌘S carve-out is minted where main hands a scene over, not by reading one

**Decision.** `readSceneFile` admits nothing. The write admission §5 rule 10 grants an opened scene
is minted by `scene-io.ts#allowOpenedScene`, called at the five places **main** is the one choosing
the path: `showOpenSceneDialog`'s result, `menu.ts#sendOpenScene` (the scene half of the
`tetravox:opened` routing — argv, `open-file`, a second instance, File ▸ Open Recent, Sample Data),
the `tetravox:startup-scene` drain, and a new `tetravox:dropped-path` message. This amends the
2026-08-30 entry above it, which put the admission in `readSceneFile`.

**What was wrong with the read.** The entry above justified the carve-out as "only after a read of a
path the user had already named through the Open sheet, a drop, argv or `open-file`". The renderer
can synthesise that precondition: `tetravox:allow-path` is an unconditional handler that puts *any*
existing absolute path on the read allow-list and hands back its canonical form — the same entry says
so, in its own "rejected: a main-side sibling resolver" paragraph. So `allowPath(victim)` +
`readSceneFile(victim)` + `writeSceneFile(victim, …)` was a silent overwrite of any
`*.tetravox.json` on the machine, reachable from any script in the renderer, with no dialog and no
gesture at any step. The threat model in `paths.ts`'s header — "an arbitrary-file-read primitive for
anything that gets script into the renderer" — is exactly that attacker, and `origin/main` had no
such write: before the carve-out, only the Save sheet filled `writable`.

**Why the delivery points are the right place.** The justification was always about provenance, and
provenance is a fact main holds and the renderer cannot forge. At each of these five, main already
knows the path *because it chose it* — from the picker, from argv, from `settings.json`, from a
downloaded sample. The renderer's own routes reach none of them.

**The drop is preserved, and it is the interesting one.** A drop never reaches main: the renderer
gets the path from `bridge().getDroppedFilePath`, which is `webUtils.getPathForFile` in **preload**.
That is what makes it trustworthy — it answers only for a `File` the user really handed the page, and
renderer script cannot manufacture one backed by a path of its choosing. So preload sends every
dropped path on `tetravox:dropped-path` and main admits the ones that are scenes. It is the only
capability on this bridge that a compromised renderer cannot mint for an arbitrary path, and it is
now what carries the drop half of §5 rule 10.

**Both spellings of the path.** `sendOpenScene` sends whatever main holds (`settings.json`'s
remembered string) and the Open sheet sends `realpath`'s, while `writeSceneFile`'s check is
`resolve()` only. `allowOpenedScene` admits both forms so ⌘S works whichever one the renderer was
handed and saves back.

**Tested both ways.** `scene-io.test.ts` is new (there was no unit test for this file): a path
admitted only through `allowPath` reads and is refused the write, with the bytes on disk asserted;
a path `allowOpenedScene` named saves. `e2e/scene-save-opened.spec.ts` keeps the ⌘S-on-an-opened-scene
flow green and now also performs the escalation through the real bridge in the real window — allow,
read, write — and asserts the refusal and the untouched file.

## 2026-08-30 — a module's write admissions end with its editing session

**Decision.** `module-io.ts` grows `revokeModuleWrites(moduleId)` and `revokeAllModuleWrites()`, and
a fifth channel, `tetravox:module-clear-writes`. The renderer sends it from
`ShellController.deactivateModule`; main calls `revokeAllModuleWrites()` from `sendOpenScene` and
from `sendSceneCommand('new'|'open')` — the two places main itself replaces the document.

**The gap.** `writeLists` was filled by every confirmed Save sheet and every job `out` target, and
emptied only by `clearModuleWriteLists`, whose sole caller was a test. So a user who saved subject
A's `electrodes.tsv` left A's table, A's editlog and the `<anchor>.<YYYYMMDD-HHMMSS>.bak` *shape* in
A's directory writable for the rest of the process — including after they moved to subject B and the
UI stopped mentioning A at all. A stale path in a module, or a replayed `moduleWriteText` with A's
path and a matching module id, then overwrites a table nothing on screen names.

**Why deactivate is the right hook.** It is where the module's own `savePath` dies: the instance is
disposed, and its next save calls `saveDialog` again regardless. So revocation takes away nothing a
legitimate module still had — it makes main's list agree with the module's own state instead of
outliving it by the length of the session.

**What this does and does not buy.** It scopes **accidents** — a stale path, a module that kept a
reference, a capability that outlived the subject it was granted for. It does not stop a compromised
renderer, which simply never sends the message. That is not a flaw in the hook but a property of
where the admission comes from: `allowPath` admits any existing absolute path today, so every
admission in this app is only as strong as the renderer. Tightening `allowPath` is the durable fix,
it is a change to the oldest security surface here, it is out of scope for this branch, and it is
now written down in `docs/ROADMAP.md` under Modules.

**Inert for `--job`.** A batch run's admissions come from the envelope's `out` arguments, admitted in
`prepareJob` before a window exists, and its actions activate modules in whatever order they are
listed — `activateModule` deactivates the previous one, which is a step *between* two actions and not
the end of an editing session. `registerModuleIpc({ isJob })` drops the message there.

## 2026-08-30 — `TETRAVOX_E2E_DISCARD` is honoured only in a build that runs tests

**Decision.** `shouldPromptOnClose` gains `packaged`, and returns `true` — prompt — whenever it is
set, whatever the environment says. `installCloseGuard` takes it from main's `app.isPackaged`.

**Why.** The seam was read from `process.env` in every build, packaged and notarised included. It is
ambient state: a dotfile, a launcher script, a wrapper, or a shell where someone once exported it for
a test run. A user in that shell makes unsaved sEEG contact edits, presses ⌘W, and the window closes
with no prompt and no trace — and the module's only reversibility is the `.bak` its *save* writes,
which never ran. §5 rule 12's guard is the whole of the protection on that gesture, and an
environment variable should not be able to switch it off.

**Why not read `app.isPackaged` in `module-io.ts`.** `shouldPromptOnClose` is pure, which is why all
four of its cases have a unit test rather than a window; importing `app` for one boolean would trade
that for nothing. Main already has it. Absent means "not packaged", so every existing caller —
including the e2e's — behaves exactly as before.

**The e2e says both halves.** `module-guard.spec.ts`'s seam test now branches on its target: on `dev`
the seam still closes a dirty window silently, and on `packaged` the box is shown, Cancel keeps the
window and Discard closes it. `module-seeg.spec.ts` clears the edited flag in `afterAll` instead of
relying on the seam, so its teardown does not depend on which build it is running.

## 2026-08-30 — the docs guard checks the sidebar §13.7 always said it checked

**Decision.** `scripts/check-frozen-docs.mjs` reads `website/.vitepress/config.ts` and requires a
`/guide/<slug>` entry for every module manifest's `docs` heading, where the slug is the one
`GUIDE_PAGES` maps that heading to.

**Why it was a real hole.** §13.7 item 3 has always listed three things — the `## ` section, the
`GUIDE_PAGES` entry "and the site sidebar" — and said "The `docs-guard` CI job fails without them."
It checked two. The sidebar is a hand-written literal: `sync.mjs` generates `website/src/guide/
<slug>.md` but never generates or validates the list that links to it, and VitePress's
`ignoreDeadLinks: false` fails only the opposite mistake — a sidebar entry with no page. A page with
no sidebar entry builds perfectly and ships reachable from nothing, which is precisely the late,
silent failure the guard's own header says it exists to prevent, while the contract claimed CI had
caught it.

**A grep, not a parser.** The config is TypeScript and this script is plain ESM run by `node --test`
with no build step. The sidebar is a literal array of `link:` strings, which a regex reads exactly as
well as a parser would, and a config that stopped being that shape would fail loudly here rather than
quietly pass. `sidebar` defaults to `''` rather than being optional, so a caller that forgets to pass
it gets a failure instead of a silently skipped rule — which is the failure mode this fixes.

**Scope.** Manifests only, matching §13.7's wording; the guard does not audit the eighteen core guide
pages, whose sidebar entries no module PR touches.

## 2026-08-30 — the sEEG review pass: parity made mechanical, and provenance made per-table

Ten confirmed review findings against `tetravox.seeg` and the module host, fixed on
`fix/seeg-polish`. Most were one-line oversights and need no entry; these six decided something a
reader would otherwise have to infer.

**§13.6's parity rule is now a rule, with the gap it excused closed.** The contract said flatly that
every panel action is also an operation, and the flagship module shipped seventeen commands and
seven operations. Two ways out were available — write down a weaker rule, or write the missing
operations — and the weaker rule was the wrong one: `flip-tip`, `revert` and `delete` are
deterministic edits to a **named** electrode or contact, needing no pointer, no dialog and no
confirmation, so nothing about them was automation-resistant. `flip-tip` is the one that matters:
`tip: 'auto'` is a heuristic this file's own entry above concedes an occipital shaft can defeat,
`renumber` applies whatever the tip currently is, and the canonical TSV keeps no tip column — so a
headless load → renumber → save on a shaft the heuristic read backwards produced a tip-last table
with **no remedy short of a prior interactive session**, on exactly the Slicer-parity workflow the
module exists for. §13.6 now states the rule precisely (a scene-mutating command that needs neither a
live pointer nor a dialog is an operation of the same id; four kinds of command are exempt and only
those four), and `modules.test.ts` compares each manifest's commands-without-an-operation against a
written list of exemptions *for equality*. Adding a scene-mutating command with no operation now
fails the build until somebody writes the operation or writes down why there cannot be one.

**A `cleared` point-tool event is not a message; the module has to work out who sent it.** The
engine's Esc grammar is place → select → off, and its first step emits nothing at all — so a module
mirroring the mode in a flag went stale on the first press, and the second step's `cleared` was
handled by re-arming, which put place mode straight back and made Escape cycle for ever. Two
decisions come out of it. `placing` is **read off `host.tool.pointTool()`** rather than tracked: the
engine owns which mode is live and the module owns only the intent, so the panel's pressed Add
button cannot disagree with what a click does. And a `cleared` the module did not ask for is
disarmed first and *explained afterwards*, from the `layers` subscription — because
`host.scene.layers()` is the store's projection and it is written by the event that follows
`cleared`, so "did my layer survive?" has no answer inside the handler. The layer still being there
is Esc and the tool stays off; the layer having been replaced is `Engine.load` or a removal, and the
tool comes back against the layer the scene put there. The alternative — an engine-side reason on the
event — would have been a frozen-file change for a defect the module can diagnose itself.

**Provenance is per table, not per window.** The `operations` record, the "hand-edited on …" banner
and the T1 a `load` operation named all survived `applyTable`, so opening the next subject's table in
the same window wrote *this* subject's snapped/refit flags into the next one's editlog — and
anatomical naming means the electrode names usually match. The editlog is a contract with
`seegprep`, so a sidecar reporting operations that never ran on that subject is worse than one
reporting none. All three are cleared per table.

**The editlog answers "what was changed?", so a relabel is a change.** `entryFor` keyed on position
alone, and Renumber and Re-fit rewrite names while moving nothing — so the one edit that changes how
a table's `csc` column maps onto the recording system produced `added: 0, edited: 0` and no rows at
all, with the panel footer reading "0 changed" beside a dirty dot. `Contact.originalName` is the twin
of `original` and carries the same meaning for names that `original` carries for positions, `null`
included; a `renamed` change and a `renamed_from` field are additive beside every count Slicer wrote,
and a contact that both moved and was relabelled is **one** `edited` row carrying `renamed_from`, so
the counts and the rows cannot disagree. `EDITLOG_SCHEMA` does not move: a reader that knows only the
old keys is unaffected, and an old log reads as `renamed: 0`, which is what it was.

**Deletions belong in the scene block.** §13.2 calls leaving the slot non-destructive *because* the
module restores through its block — true of everything except a deletion, which the layer cannot
carry, since a deleted contact is simply not a point. So switching module or reopening a scene
dropped the records, and the next save wrote an editlog claiming nothing was deleted beside a table
missing the rows, while Revert quietly stopped keeping the promise its own toast makes. `SeegBlock`
gains a `deleted` list and `rows[].name`, both additive: a block written without them restores to
exactly what this build did before, which is why `sceneBlock.version` is still 1. `shrinkBlock`
drops their columns at level 1 and the records themselves at level 2, where every `original` is lost
and a deletion with no position would be a worse record than a missing one.

**A carried-forward block keeps its whole envelope, and a reader's name pattern is
case-insensitive.** `sceneExtensions` rebuilt each block as exactly the four fields this build knows,
which made §12.3's additive rule unusable for the envelope — a later host's fifth field would be
stripped by every older build that opened and re-saved the file, including from the blocks of modules
it has never heard of. The three validated fields are now re-stated *over* the block rather than
copied out of it. Separately, `readers.ts` matched its manifest pattern case-sensitively while the
extension check lower-cased, so `Electrodes.tsv` reached the mesh loader and came back "unsupported";
a manifest cannot opt back into case sensitivity, deliberately — a reader that claimed one spelling
and refused another would be a bug report, not a feature — and the panel now has the Open… button
that makes the module's own All-files sheet reachable for a name no pattern will ever claim.

## 2026-08-30 — downloadable extensions, main's half: a map, not a directory; consent, not a flag

**Decision.** Main grows a third `tetravox://` host, an install store and a consent record.
`protocol.ts` serves `tetravox://module/<id>/<version>/<file>` out of a `Map<string, string>` that
only `module-store.ts#enableModule()` fills, after re-hashing every file against the receipt written
at install time; the renderer CSP's `script-src` gains the **host source** `tetravox://module`.
`~/.tetravox/modules/<id>/<version>/` (`TETRAVOX_MODULE_DIR`) holds what was installed, verified the
way `sample-data.ts` verifies a sample — content-addressed catalogue, `.part` then `renameSync`, a
cached file re-hashed rather than trusted. `AppSettings.extensions` records who may run.
`src/modules/manifest-schema.ts` validates the JSON carrier of a manifest, and
`manifests.ts#registerInstalledManifests()` is called in **both** processes.

**Why a map and not a root directory.** `handleApp` and `handleFile` both join a caller-supplied
string onto a root and then have to prove containment; the new handler does neither, because the
pathname is a **key**. There is no traversal surface to defend rather than a well-defended one, and
three properties fall out for free: a module that is installed but not consented is simply not on the
map, so **consent gates execution** and not merely the switcher row; only `.js` and `.css` are ever
reachable, because those are the only names `enableModule` adds; and `disableModule` is a `delete`,
so withdrawing consent takes effect on the next request rather than on the next relaunch.

**What the CSP grant costs, stated plainly.** `script-src 'self'` meant "the page can only run code
the build shipped". It now means "…plus code **main** put on an explicit map after verifying its
sha256 against a manifest the user consented to". That is strictly narrower than the two doors this
same feature would otherwise reach for and which this repository has already closed: `blob:` in
`worker-src` (removed the same day — "a working script-execution path through a policy whose whole
point is `script-src 'self'`") and `'unsafe-inline'`. The **host** source is load-bearing: the scheme
form `tetravox:` would also admit `tetravox://file/…`, which is every path the user has ever opened,
and would turn an arbitrary-file-read into an arbitrary-script-execute. The honest cost is that an
enabled module is *trusted renderer code*, with the DOM and the whole preload bridge; the trust
boundary is the consent sheet and the registry's PR review, and the CSP only stops **unconsented**
script. `csp.spec.ts` proves the form from the only side a policy can be proved from — a script
element under the new host is admitted by the policy and fails on the 404, which is a different
failure from being blocked.

**Consent is the record, and there is no `enabled` flag.** `settings.extensions[id]` carries the
version, the `hostApi` and the derived permission list the sheet showed; disabling **deletes** it,
because a module the user has withdrawn consent from must not be one keystroke away from running
again. It is also the one settings key whose coercion fails *closed*: every other field degrades to a
default, and a default here would be a capability nobody confirmed. The version is part of the
question — an update is a new set of bytes with a new permission list, so a consent for 1.0.0 is not
one for 1.1.0. Bundled modules are seeded on first run without a sheet: they shipped inside the
signed application, so installing the app was the consent.

**Revocation is main's own act.** `disableModule` and `removeModule` call `revokeModuleWrites(id)`
themselves, in the same breath as emptying the protocol map. The renderer-cooperative channel
(`tetravox:module-clear-writes`, above) is right for "a module left the slot" and exactly wrong here:
withdrawing a capability cannot be a message main hopes to receive, because a renderer that has been
taken over simply never sends it.

**`hostApi` is a `number` on an installed manifest, and that is the point.** A compiled-in manifest
cannot carry a stale one — the literal type `1` makes it a compile error — but an installed manifest
is a file another repository wrote, and the host has to be able to *hold* a `2` in order to refuse
it. `InstalledManifest` is `ModuleManifest` with that one field widened, so one list holds both kinds
and `validateJob` validates against it. The schema deliberately **accepts** a `hostApi` this build
does not implement: refusing it there would turn "needs Tetravox host API 2" into "not a manifest".

**A job honours the record (settled decision O4).** `validateJob` gains a consent predicate,
defaulting to "everything is runnable" so nothing that does not pass one changes. Installed manifests
join the list whether or not they are consented — hiding the *name* would only turn "installed but
not enabled" into "no such module", which is a worse message — and a job naming an unconsented module
fails validation with the click that fixes it. Compiled-in modules always pass: they are code the
build shipped, reviewed in the pull request that added it.

## 2026-08-30 — the module SDK is a release asset, and it reaches the host through one global

**Decision.** `scripts/emit-module-sdk.mjs` builds `@tetravox/module-sdk` from the core tree on
every release and `release.yml` attaches it to the draft, named
`tetravox-module-sdk-<hostApi>-<coreVersion>.tgz`. A module repository pins it **by URL**; nothing is
published to npm. Its runtime half is a shim with **no imports at all**, which the module build
inlines, and which reads the host's React, `ModuleHostError`, `stemOf` and the `shared/contacts` kit
off `globalThis.__tetravoxModuleSdk`.

**Why a global and not an import map or a served module URL.** A module's `Panel` renders inside the
app's own React tree (`ModuleSlot.tsx` renders it; the sEEG module's `activate` is a
`createElement`), so a second React copy is an "invalid hook call", not a size problem. There were
three ways to hand a downloaded bundle the host's copy. An inline `<script type="importmap">` needs
`script-src 'unsafe-inline'` or a nonce, and undoes the policy the module host exists to keep — the
same door this repository already closed for `blob:` in `worker-src`. A rollup `output.paths`
rewrite onto `tetravox://app/sdk/react.js` needs a second, non-hashed renderer entry and a new
`entryFileNames` rule in `electron.vite.config.ts`. The global needs **no build configuration
change** and leaves `script-src` as the single CSP diff, so it wins; the rollup rewrite is the
recorded fallback if the global ever has to be scoped per module.

**Why the whole SDK is generated, including the engine types.** A hand-written copy of `ModuleHost`
would be a second declaration of a frozen interface, and the first additive change to `host.ts`
would leave a module compiling against a surface the app no longer has. So the sources are staged
with their imports rewritten and `tsc --emitDeclarationOnly` produces the declarations.
`packages/engine/src/scene/types.ts` imports nothing and declares no values, so it is carried
verbatim; the six names `ModuleHost` exposes from `api.ts` are extracted with their closure, which is
those six plus `ProbeRow`. A name the closure reaches that neither file declares — or that `api.ts`
imported from `./gl/caps` or `./engine` — fails the emission rather than shipping a `.d.ts` naming a
type that is not in it.

**Why `index.d.ts` re-exports types with `export type *` and declares every value by hand.** A plain
`export *` over the manifest contract would promise `MODULE_KEY_POOL` and `ENGINE_RESERVED_KEYS` as
values the shim does not export, and a `.d.ts` that lies about what exists at runtime is worse than
one that omits it. The declared list is exactly `index.js`'s exports, a unit test compares the two,
and the emitted package is compiled against a probe that imports it the way a module does.

**Why the SDK is `required` in `verify`.** A release that ships a module host and no SDK is a release
nobody can build a module against, and the whole point of `verify` is that a green matrix is not the
same as a complete Release. Its name is taken from the job that emitted it rather than spelled a
second time in the workflow, so the host API and the core version cannot drift out of the check.

## 2026-08-30 — `modules.lock`: a bundled module is bytes a release proves, not a repository it trusts

**Decision.** `modules.lock` at the repository root names every module a release bundles — id,
version, `hostApi`, repo, tag, `bundled`, and a sha256 and a byte count per file.
`scripts/fetch-locked-modules.mjs` downloads them from their own repositories' releases, verifies
every byte, and places them under `packages/app/resources/modules/<id>/<version>/`, which
`electron-builder.yml` already ships as `extraResources`. A hash that does not match fails the leg.

**Why a lock file rather than "build the module in CI" or "fetch the latest release".** Building it
here would put the module's source back in this repository's dependency graph, which is the thing the
extraction exists to end. Fetching the latest would make a release's contents depend on when it was
built — two runs of the same tag could ship different modules. A lock makes bumping a bundled module
one pull request whose entire diff is a version, a tag and two hashes, which is a thing a reviewer
can actually check.

**The lock carries no URL.** It is derived — `<repo>/releases/download/<tag>/<sha256>` — so an entry
cannot name one repository and download from another. The asset's name being its own hash is
`scripts/sample-data/publish.sh`'s store layout verbatim, and it is what lets a download be verified
against its own URL rather than against a promise beside it.

**`hostApi` is checked against the tree, not merely for being an integer.** The host refuses to
activate a module built against another host API, so a mismatched lock entry would ship a card that
cannot be enabled. That is a CI failure, not a release note.

**`bundled.json` ships beside the files, and `modules.lock` does not.** The lock is a build-time
file; main needs the hashes at *enable*, where it re-verifies a bundled file the same way
`sample-data.ts` re-hashes a cached sample rather than trusting it for existing. So the bundling step
writes the lock's bundled entries beside the modules it placed — and deletes that index when the lock
stops bundling anything, because an index for a module that is no longer there is worse than none.

**Proved against a fixture, because no module has been released yet.** `--store <dir>` lets a
directory of hash-named files stand in for a GitHub release, exactly as `TETRAVOX_SAMPLE_DIR` lets a
fake cache stand in for the sample store. It changes where the bytes come from and never whether they
are checked — the hash check is the same code on both paths — so the fixture tests, including the
tampered file, the store serving the wrong bytes and the stale index, are proof about the real path.

## 2026-08-30 — one receipt, two writers: a bundled module is verified like a downloaded one

**Decision.** `scripts/fetch-locked-modules.mjs` writes `tetravox-module.json` — main's install
receipt, field for field — into every `<id>/<version>/` directory it places, built from the
`modules.lock` entry whose hashes it has just verified. `module-store.ts#verifyInstalled` therefore
re-hashes a bundled module against a receipt on the normal path, exactly as it does a downloaded one,
and the "bundled, no receipt" exemption shrinks to what it should always have been: a tree somebody
assembled by hand in a checkout.

**Why the two waves disagreed, and which half moved.** The main-process half made the receipt the
verification record for everything installed; the release half made `bundled.json` "what lets main
re-hash a bundled file at enable". Both are reasonable and only one can be the file main opens.
The receipt won because it is **per module**, which is the unit that is enabled, and because it is
already the file an install writes — a second format for the same claim would have been a second
thing to keep in step and a second thing to get wrong. `bundled.json` stays, with the narrower job it
is actually good at: what this *build* shipped, in one file, and the thing `--verify-only` compares
with the lock so a drifted tree is a red CI leg rather than a card that will not turn on.

**The gate this closes.** Before it, anything that reached `resources/modules/` in a packaged app ran
— the exemption swallowed the whole bundled root. Now the release's own hashes sit beside the files
and are what decides, so a bundled module tampered with after packaging is refused by the same
message a tampered download gets. `tetravox-module.json` is reserved in `check-modules-lock.mjs` for
that reason: a locked module that shipped a file of that name would have it overwritten by the build.

**The two halves are compared by a source scan.** They are in different processes, different
languages of test (`node --test` and vitest) and different waves, so `fetch-locked-modules.test.mjs`
reads `main/module-store.ts`, pulls `RECEIPT_NAME` and the `InstallReceipt` / `ReceiptFile` field
lists out of it, and asserts the receipt it writes matches. A contract nothing compares is a contract
that has already drifted.

## 2026-08-30 — an electrode's wire and its names are the electrode's colour

A `PointsLayer` is **one** layer for a whole implant — §4.4's `points[].group` is the electrode — and
that was the right call for the layer panel, the probe row and `[` / `]`. What it left behind is that
`lineSegments` had one `lineColor` and the name labels had one `labelColor`, so on P077 fifteen shafts
drew as one colour of line and eighty-two names as one colour of text, over discs that were already
told apart by their palette entry. The picture said "these contacts belong to different electrodes"
and, six pixels away, "these lines and these names do not."

Two additive `PointsLayer` fields, both absent-is-today. **`lineColors`** is a `Float32Array` of four
floats per segment, parallel to `lineSegments`'s six; per *segment* rather than per group because the
engine has no concept of a group — `lineSegments` is a flat array of endpoints, and a parallel array
is the only way to say "this segment is that colour" that introduces nothing new. An array shorter
than `4 · segments` is **ignored** rather than half-applied: a shaft coloured for three segments and
grey for the rest is a picture that lies about which electrode the rest of it belongs to, and it is
also the out-of-range instanced read WebGL turns into a draw of nothing. Like `lineSegments` it is a
`Float32Array`, so §4.6 does not serialise it and whoever rebuilds the segments rebuilds it beside
them. **`labelColorSource: 'points'`** colours each name by its own point's `color`, which is the
colour `packPoints` already gives that point's disc — so a marker and its name cannot end up
different colours by construction. Only `labelSource: 'names'` can honour it: a `labels` entry is
free-standing Gmsh `T3` text with no point behind it.

In the shader this is `CONTOUR_COLORS`, one compile-time variant of the existing contour program
rather than a second program: at 0 — every mesh contour, and every points layer that does not colour
its shafts — the fragment is `uColor` verbatim, which is the shader that captured every existing
golden. At 1 the uniform becomes a tint of `vec4(1, 1, 1, opacity)` so the layer's opacity still
reaches a per-segment colour. The alternative, a uniform loop over a colour table, would have needed
a per-group concept in the engine and a second upload path for something a vertex attribute already
does.

## 2026-08-30 — a contact's size is a layer field, and one number feeds the shader, the ring and the hit test

`shape: 'dot'` drew at a hard-coded four CSS pixels. On a bone-window CT at a clinical zoom that is a
speck, and the owner asked to be able to make it bigger; there was nowhere to put the answer.
`PointsLayer.dotRadiusPx` is that field — CSS pixels, because that is the unit the constant it
replaces is authored in, absent is `DOT_RADIUS_PX` (4), and it is clamped to 0.5…64 px on the way in
because a scene file is editable text and `NaN` deletes the quad rather than resizing it.

The rule that matters is that there is still **one** rule. `dotRadiusPxOf(layer)` is a single exported
function: `derived.ts` sends `uDotPx = dotRadiusPxOf(layer) · uiScale`, `discRadiusPx` uses the same
expression for the selection ring, and `pointAtPane` passes the layer's value into `discRadiusPx` so
the grab radius is the disc the pane actually drew. A twelve-pixel marker with an eight-pixel grab
would put the hit boundary a third of the way inside the thing the user is aiming at — the same class
of defect as the `uiScale` bug this file recorded earlier today, which is why the fix is one function
and not three call sites that agree today.

`shape: 'sphere'` deliberately does not read it: a sphere's size is `radiusMm`, which is also its 2D
cross-section, its 3D billboard, its label slab and its probe radius, and a second size for one of
those five would be a knob that disagreed with the other four.

## 2026-08-30 — `cleared` says why, and select mode is the sEEG module's resting state

The owner clicked contacts on P077 and the electrode dropdown did not follow. The diagnosis is worth
recording because the obvious answer was wrong: the point tool **is** armed in `select` after a table
load and after a scene restore — measured, in both routes — and the click that misses is the one that
lands on a **ghost**. §7.5's select rule is on-slice only (`|d| < r`, r = 1.5 mm here) while
`offPlaneOpacity: 0.6` draws every contact of every shaft, so on a P077 slice eighty-two contacts are
visible and one or two are hittable. That rule is not weakened here: a ghost is a projection of a
contact on another slice, and grabbing one would drag it in a plane it is not in. It is written down
as the open question it is.

What *was* broken is that three ordinary things cleared the tool and nothing put it back — `Esc`,
deleting the selected contact, and measure mode — and an unarmed left click is §7.5's R1 cursor-set,
which never hit-tests: the dropdown, the ring and the crosshair all stop following the pointer, with
nothing on screen to say why. The module could not tell those cases apart, because one `cleared`
event served six different causes; it guessed from the layer list one event later, which can answer
"did my layer survive" and can never answer "did the user pick measure mode instead".

`PointToolEvent.reason` is that answer — `'esc' | 'measure' | 'load' | 'layer' | 'host' |
'selection'`, `cleared` only, absent meaning `'host'`, which is what every clear meant before the
field existed. The module's policy is then stated rather than inferred: `'selection'` leaves the tool
alone (the tool never moved — this is every delete of the selected contact, and reading it as a
disarm is what stopped later scene loads re-arming); `'measure'` stands down, because §7.5 arms one
click-consuming mode at a time and re-arming would turn measure mode straight off again and make `m`
do nothing while the panel is open; `'load'` and `'layer'` wait for the `layers` event and re-arm
against whatever layer the module owns then; `'esc'` and `'host'` re-arm `select` at once, because
the layer is untouched.

So `Esc` keeps the step that matters — `place` → `select`, which is what a user who armed placing by
mistake wants — and no longer leaves the module needing two presses of Add before a click means
anything again. §13.3 says so in those words, and the module's layer-identity heuristic is deleted:
the engine now states what the module used to deduce.

## 2026-08-30 — the shaft line is a display switch, and it is in the block

Fifteen shafts' worth of lines over a bone-window CT is a lot of ink for a slice figure about one of
them, so the wire gets a toggle (`d`), a `wire { on }` operation and a place in the scene block.
Module-side entirely: the segments are rebuilt from the contact set on every write anyway, so
"hidden" is simply not building them — patched in as an **empty** `Float32Array` rather than removed,
because a `Partial<Layer>` merge cannot unset a field and the engine's own rule is already that fewer
than one segment draws nothing. No engine change, and no new mechanism.

It is in the block for the same reason `ghost` is: §4.6 does not serialise `lineSegments` at all, so
a scene reopened without the module's record puts every shaft back and a figure saved with the wire
off would not reproduce. `wire` and `dotRadiusPx` are both additive there — absent reads as "on" and
as 4 px, which is what a block written before them meant — so `sceneBlock.version` stays 1. Both are
display switches and not edits: no history entry, no dirty mark, nothing to save to a table.

The **size** control is deliberately panel-only. §13.6 exempts a command that needs a live pointer, a
dialog, the undo stack or only the selection; a size stepper is none of those, so it is not a command
at all — it is a panel entry point beside the snap-radius field, with no key, because `+` and `-`
belong to the engine's zoom (§7.5) and §13.5's pool is for commands.

## 2026-08-30 — a ghost click selects, and that is the only click that does not drag

The open question the entry above wrote down is closed, in the direction the measurement pointed. On a
P077 slice `offPlaneOpacity: 0.6` draws eighty-two contacts and §7.5's on-slice rule made one or two of
them hittable; the other eighty presses were §7.5's R1 cursor-set, which never hit-tests, and the owner
read the result as "the selection does not update". A user cannot be asked to tell a hittable disc from
an unhittable one by its opacity.

What the old rule was actually protecting was never "do not select": it was **"do not drag a contact in
a plane it is not in"**, and only the second half needed the ban. So `pointAtPane` now asks
`discRadiusPx` **twice** — with the ghost off, and, for the points that answers `null` for, with the
layer's own `offPlaneOpacity` — and returns which branch answered as `PointPaneHit.ghost`.
`Engine.pointToolDown` reads that flag and answers `'consumed'`: the point becomes the selection and
**no `'point'` gesture starts**. The module's existing `selected` handler jumps the cursor onto the
contact (§13.3), so the press the user aimed at a ghost leaves them looking at that contact on the
slice, and the next press is an ordinary grab. Click, the view comes to you, drag.

Three details are decisions rather than consequences. **A ghost is hit only when the layer draws one**
(`offPlaneOpacity > 0`), so with ghosting off the function is bit-identical to what it was — the
amendment cannot make anything invisible grabbable. **The ghost's clickable disc is its full drawn
radius**, from the same `discRadiusPx` that sizes the shader's quad and the selection ring, under the
same 8 px floor: one rule, one function, and a target that is exactly the thing on screen. And **an
on-slice hit outranks every ghost at the same pixel**, before distance is compared and across layers as
well as within one — at a 3.5 mm pitch a ghost of the next slice's contact is routinely nearer the
pointer than the contact the pane actually cuts, and handing it the press would be the same defect from
the other side.

**No `dragEnd` for a ghost click, and the asymmetry is documented rather than smoothed over.** A
`select`-mode click emits `selected` + a zero-length `dragEnd` when it grabbed, and `selected` alone
when it hit a ghost. The alternative — emit the pair anyway, so hosts see one shape — was rejected
because it changes what the event *means*: `dragEnd` is a drag's commit point, hosts compare positions
against the `selected` snapshot to decide whether anything happened, and firing it for a gesture that
never began would make the one event that says "a drag ended" also say "a press landed". A frozen
contract may have surprises; it may not have silent ones, so it is in `api.ts`'s `PointToolEvent`, in
§7.5 and in §13.3.

The hover half follows for free and is left to: it is the same hit test, so a ghost is now hot and shows
the `grab` cursor. The picture must not say "not clickable" about a press that selects.

## 2026-08-30 — `size` is an operation because it is a property of the figure, not of the session

`dotRadiusPx` shipped this morning as a panel-only control, on the argument that §13.6 exempts a command
needing a live pointer, a dialog, the undo stack or only the selection — and a size stepper is none of
those, so it is not a *command*. That argument was about §13.5's key pool and it is still right; it says
nothing about the **operation** half, and the two are separable. The evidence is the P077 proof job in
this wave, which had to reach for `{ "type": "set", "layer": "Contacts · …", "patch": { "dotRadiusPx": 7 } }`
— naming a module-owned layer from outside the module, by its display name, to set a field the module
believes it owns. Every screenshot after a module operation would have had to repeat it.

So `size { px }` joins `ghost` and `wire` as the third display switch, with the same shape: same clamp as
the stepper (2–12, `clampDotRadius`), same `doSize` the panel button calls, no history entry, no dirty
mark, one line in the scene block. It is an operation with no command, which `modules.test.ts` already
allows — its parity rule runs commands → operations, because the gap that rule exists to catch is a
panel action a job cannot reach, and never the reverse.

## 2026-08-30 — the extension loader is one hoisted variable import, guarded against the bundler

**Decision.** `renderer/src/modules/installed.ts` loads a downloaded module with a URL hoisted into a
local `const` and a dynamic import of that identifier, carrying `/* @vite-ignore */`; the loaded
namespace is shape-checked before it is registered; and `scripts/check-module-loader.mjs` asserts the
**built chunk** still contains `tetravox://module/`, contains a variable `import(x)`, and contains no
`__variableDynamicImportRuntimeHelper`. `registry.ts` gains `setInstalledModules()`, appended after
`MODULES` inside `enabledModules()` — the one place every route into a module already goes.

**Why the exact form matters, measured rather than assumed.** Three shapes were built against this
repository's own Vite (7.3.6). A literal specifier — what the compiled-in registrations use — becomes
`__vitePreload(() => import("./index-<hash>.js"), …)`: fully owned by the bundler and unable to name a
runtime URL. An **inline template**, `` import(`tetravox://module/${id}/…`) ``, is *partially
analysable*, so Vite rewrites it into a glob helper and the URL stops being in the chunk at all — loud,
at least. The identifier form **without** `@vite-ignore` is the dangerous one: it is silently rewritten
into `__variableDynamicImportRuntimeHelper` over an **empty** glob, which rejects every URL at runtime
with no build warning, no type error and no failing unit test. The identifier form *with* the comment
ships verbatim, and `__vitePreload` is correctly not applied — the preload helper injects a
`<link rel=modulepreload>`, which is meaningless for a URL that only exists after a consent.

**So the guard reads the build output, not the source.** Everything above is a claim about software we
do not control and cannot pin behaviour from. A lint rule or a vitest could only assert what the source
says; the failure mode is the *bundler* disagreeing with it. `check-module-loader.mjs` therefore runs
in the `test` job after `pnpm e2e` (which builds `out/`), and its own fixtures — the three ways it can
break, driven red — run in `docs-guard` where they need no toolchain. An empty chunk list is a failure
rather than a pass: "there was no build output to check" and "the build output is correct" must never
be the same answer from a guard.

**The namespace is shape-checked because a downloaded chunk is not typechecked by our build.** That is
the whole difference between an installed module and a compiled-in one. `activate` missing is a
sentence naming the module, raised where `ShellController.activateModule`'s existing catch already
turns it into a toast, rather than a `TypeError` deep inside the host wiring. Extra exports are
accepted: a module may ship whatever else it likes, and refusing them would be a rule with no reason.

**A failed load must never leave a broken switcher.** The registration is a manifest, and the failure
is inside `load()`, so the row survives, the slot stays empty, and the Extensions dialog's card is
marked failed through `extensionProgress` — the same field a failed *download* writes. One "this
extension is broken" surface rather than two.

**Registrations are rebuilt from the same array that redrew the card.** Every action reply carries
`ModuleActionResult.statuses`, and the controller feeds that exact array to both, so the switcher and
the dialog cannot disagree about what is enabled. The manifests are re-fetched at the same moment:
`main.tsx` registered them before the first paint, but that was a snapshot of the disk at launch, and
installing a module changes the disk — without the re-fetch an extension installed in *this* session
would be consented, served, and still absent from the switcher until the next relaunch.

## 2026-08-30 — the app half of the SDK global, and where it is installed

**Decision.** `renderer/src/modules/sdk-runtime.ts` sets
`globalThis.__tetravoxModuleSdk = { hostVersion, react, ModuleHostError, stemOf, contacts }` from
`main.tsx`, **synchronously at boot**, beside `loadInstalledManifests()` and before the first render.

**Why boot and not `activateModule`.** A module's bundle executes its top level the moment `import()`
resolves it, and the inlined shim reads the global *there* — not when `activate` is called. Installing
it inside `activateModule`, next to the code that awaits `registration.load()`, would be one statement
too late in every case that matters.

**Why exactly five members, and why they are the host's own values.** The list is pinned from both
sides: `scripts/emit-module-sdk.test.mjs` reads `TetravoxModuleSdk` out of the shim, and
`installed.test.ts` asserts the object this file builds has exactly those keys. The two halves live in
different processes' code and were written in different waves, so a sixth member added on one side only
would be a module throwing "not running inside a Tetravox module host" at load with nothing else to go
on. Each member is a value the host already owns because a *copy* would be wrong, specifically: a
second React is an "invalid hook call" the first time a panel renders (§13.3 renders it inside the
app's own tree); a second `ModuleHostError` class makes every `instanceof` across the boundary false,
which is the one thing the class exists for; a second `stemOf` computes a different `{stem}`, and a
module's editlog write is then refused by the very list that admitted its table.

**The `contacts` namespace is assembled, not barrelled.** `scripts/emit-module-sdk.mjs` *generates* the
SDK's `types/contacts/index.ts` as `export * from './<name>'` over the kit's modules, so adding a real
`index.ts` to `shared/contacts/` would make the generated barrel re-export itself. The renderer imports
the seven modules as namespaces and spreads them, which is what `export *` means at runtime, and the
kit has no duplicate export — an ambiguity would be a build error there and a silent last-wins here.

**The global is not a capability, and saying so is the point.** Everything on it is already reachable
from any renderer script, because a renderer script is first-party code by construction. What admits a
*downloaded* module is the `tetravox://module` map, which only main fills and only after consent. This
object is merely what such a module finds when it looks for the host's React.

## 2026-08-30 — File ▸ Extensions…: the Sample Data dialog, with a consent sheet in the middle

**Decision.** `DialogKind` gains `'extensions'`; `dialogs/ExtensionsDialog.tsx` is
`SampleDataDialog.tsx`'s frame, card grid, single-state button, progress bar and directory footer, with
the consent sheet as a **state of the same dialog**. It is reached from `File ▸ Extensions…` (a native
menu item, `tetravox:open-extensions`, mirroring `onOpenSampleData` exactly) and from one
`Manage extensions…` row at the bottom of the module switcher.

**Why the Sample Data dialog and not a new shape.** Both answer the same question — "get something from
the network onto this machine, once" — and the existing dialog had already settled the parts that are
easy to get wrong: one button that says the true state rather than a state plus a verb, a progress bar
with Cancel in the card rather than a modal, a footer naming the directory with a Show button, and a
`data-testid` per card that an e2e can drive. Nothing here is a new UI primitive.

**The switcher stays load/unload (§13.3).** It gains exactly one row, below a rule, and that row opens
a dialog; it does not grow install, enable or remove. §13.3's "no new toolbar button" holds for the
same reason it did before: a second management surface in the toolbar would be a second place to look.

**Installing is not enabling, and the sheet is what sits between them.** "Download & enable" is two
calls with a sheet in the middle, never one — the files land inert in `~/.tetravox/modules/` and
`moduleEnable` is the message that says the user agreed. The sheet's permission list is
`derivePermissions(manifest)`, read out of the manifest the user is about to run, so the card, the
sheet and what the module can actually do cannot disagree; a separately declared list would be a second
source of truth and the one an author would write for the reader rather than for the runtime.

**The sheet's state is local to the component, not a store field.** It is a step *inside* one gesture —
install, then answer — and nothing outside the dialog can be mid-way through it. `UiState` gains only
the four Sample Data fields' twins (`extensions`, `extensionStatuses`, `extensionProgress`,
`extensionDir`), none persisted: the only persisted key is `AppSettings.extensions`, which main owns
and the renderer never writes.

**An empty catalogue says "nothing to show".** The dialog reads the index the build shipped and is
correct with no network at all, so "the registry is unreachable" and "nothing is listed yet" have the
same, honest rendering — never an error. An **incompatible** module is listed and greyed with the host
API it needs, rather than hidden: "needs a newer Tetravox" is an answer and an absent card is not.

**Disable and Remove deactivate first.** A module whose files are about to stop being reachable must
not be left holding a host, so the controller empties the slot before it sends either message. Main
then does the half the renderer is not asked about — the protocol map, the settings key and the write
list — because withdrawing a capability cannot be a message main hopes to receive.

## Extensions tier: closing seven consent/boundary findings (2026-08-31)

Seven adversarially-verified findings against the downloadable-extensions tier, each a variant of one
rule — *the consent sheet must equal what is granted, and a capability is withdrawn in main* — now have
tests that were red on the code as filed.

**The consent sheet may not deny what the manifest grants.** `derivePermissions` enumerated readers,
writers, keys, operations and the scene block but had no branch for a manifest's top-level `siblings`
block, which is a read/allow-list-widening capability in its own right (`host.files.siblings` admits and
reads text files off disk). A siblings-only module therefore derived an empty list, which the dialog
rendered as "nothing beyond drawing in its own panel" — an affirmative denial. The block gets its own
line, and the empty-list sentence is reworded as what the manifest *declared* so it cannot outrun a
capability the list forgot to enumerate.

**A Save sheet's filters and sibling templates come from the manifest, never the renderer, for a module
main carries.** `moduleSaveDialog` fell back to renderer-supplied `filters`/`siblings` whenever
`writerId` resolved to no declared writer — a value a first-party module fully controls, letting it
admit an undisclosed second write path (an executable `<stem>.command` beside the file the user named).
For `manifestFor(id) !== null` only a resolved writer contributes filters and templates; an unresolved
`writerId` admits the chosen path alone. The renderer fallback survives only for the harness case
(`manifestFor === null`, a `--job` window told about a module this build's barrel does not carry).

**A compiled-in id cannot be shadowed by an on-disk module.** `installedModules()` drops any on-disk
module whose id is in `MANIFESTS`, exactly the skip the renderer's eligibility check makes, so a
`~/.tetravox` shadow of `tetravox.seeg` is never served or consent-recorded at boot behind the
`isModuleConsented` MANIFESTS short-circuit. (This is the refusal manifest-types/manifests.ts already
described as "module-store.ts refuses an installed module whose id collides".)

**An update leaves the superseded version inert.** `installModule` unserves, revokes writes and drops
stale consent for a version it supersedes, so a declined update leaves the module in the same
must-re-consent state the card advertises rather than keeping the old bytes served and writable.

**`enabled` is the served map, not the consent record.** `moduleStatuses().enabled` is derived from
`servedModuleVersion(id)`, so the card cannot show "Enabled ✓" for a consented-but-unserved module (an
enable that failed at boot on a tampered file or an incompatible host API), nor hide Disable while an
old version still runs after an in-session update.

**The dev/E2E env seams close in a shipped build.** `TETRAVOX_MODULE_DIR` and `TETRAVOX_EXT_INDEX` are
gated behind `!app.isPackaged || TETRAVOX_E2E === '1'`, mirroring the
`shouldPromptOnClose`/`TETRAVOX_E2E_DISCARD` precedent, so an ambient env var cannot repoint the
installed store or spoof the whole catalogue in a signed build. The packaged `csp.spec.ts` leg sets
`TETRAVOX_E2E=1` to keep its fixture seam — this is a defense-in-depth/provenance-spoof hardening, not a
consent bypass (a bundled id still wins a collision and the "Bundled" badge is not env-controlled).

**The renderer cannot author `settings.extensions`.** `tetravox:set-settings` routes through
`writeSettingsFromRenderer`, which strips the `extensions` key, so the consent map stays what
`enableModule`/`disableModule` wrote through `grantConsent`/`dropConsent`. The invariant this section
already stated — "the only persisted key is `AppSettings.extensions`, which main owns and the renderer
never writes" — is now enforced at the channel rather than assumed.

## 2026-08-31 — the SDK emits `contacts.mjs`, so a module repo tests against the kit without pinning a core sha

A module running inside the app reads `contacts` off `globalThis.__tetravoxModuleSdk` — the host's
single instance, which is what keeps one TSV reader and one editlog behind two contact modules. But a
module's **own** vitest has no host global, so `tetravox-seeg` was pinning `shared/contacts` to a
`feat/modules` commit and fetching it from `raw.githubusercontent` — a pin that 404s the moment a
squash-merge garbage-collects that sha (W3 issue #1). `scripts/emit-module-sdk.mjs` now also emits
`contacts.mjs`: the `shared/contacts` kit as runnable ESM, cut from the same JavaScript `tsc` produces
for the types, with the one `.mjs` specifier rewrite `manifest-schema.mjs` already uses (the kit's
engine imports are `import type`, erased; its only value imports are of each other). It is a fifth
emission gate — imported and made to build a set — for the reason the schema is a fourth: a rewrite
that does not resolve would be green here and red in the module repo's CI. It is named in `exports`
and documented as a **tests-only** import: the production bundle keeps using the root `contacts`, so
there is still exactly one instance and one copy at runtime. The follow-up — dropping
`contacts.pin.json`/`fetch-contacts.mjs` from `tetravox-seeg` — is a commit to that repo, noted not
blocked on here.

## 2026-08-31 — the sEEG editor leaves the build: it is the first bundled extension, not compiled-in code

`tetravox.seeg` is no longer in `MANIFESTS` or `MODULES`. Its source (`packages/app/src/modules/seeg/`
and `renderer/src/modules/seeg/`) is deleted from core and lives in `idossha/tetravox-seeg`; the app
ships it as a **bundled extension** — `modules.lock` pins the two release-asset hashes,
`fetch-locked-modules.mjs` places them under `resources/modules/tetravox.seeg/0.1.0/` at package time,
and main discovers the tree at boot, pre-consents it (it shipped inside the signed app) and enables it.
So the switcher, the readers, the sibling patterns and every job operation reach it through the same
installed-module path a downloaded extension takes (§13.8), and nothing in the shell knows it is special.

What **stays** in core: `renderer/src/modules/shared/contacts/**` (the SDK exposes it as `sdk.contacts`,
so two contact modules share one implementation — §13.3), and `python/tetravox/modules/seeg.py` (the
data-only job-builder wrapper). What **moved** with the module: the depth-electrode kernels (`bids.ts`,
`shaft.ts`, `block.ts`) and their kernel tests, which are the seeg repository's now.

The app-harness tests **stayed and were retargeted**. `seeg.test.ts` drives the *bundled bytes* through
the real controller: the fake bridge reports the module as main does, `refreshInstalledModules` registers
it through the true eligibility gate, and only the loader's `import('tetravox://module/…')` — which no
vitest can resolve — is mocked, to the compiled `index.js` in `resources/modules/`. `seeg-fixtures.test.ts`
and `seeg-realdata.test.ts` keep the `shared/contacts` checks (core) and dropped the shaft/bids ones
(moved). All of them, and `e2e/module-seeg.spec.ts`, **skip when the bundled tree is not on disk** — the
cheap `test` CI leg runs `fetch-locked-modules --verify-only`, no download — exactly as a real-data test
skips without its dataset. The definitive post-extraction proof is the P077 bundled-job regression gate.

`AUTOMATION.md` §2.7 is now honest about tiers: it lists **compiled-in** modules only (just `hello`), and
says a bundled or installed extension documents its operations in its own repository and the Extensions
catalogue. Extending `sync-module-docs.mjs` to read bundled manifests was rejected: the tree is not
committed and the `docs-guard` leg has no network, so a generated section that depended on it could not be
deterministic. `USER_GUIDE.md`'s `## sEEG contacts` page is **kept** — users still need it — reframed to
say it ships bundled and is managed in File ▸ Extensions…, and its `GUIDE_PAGES`/sidebar rows are unchanged.

## 2026-08-31 — in-app updates, opt-in per click (§12.4), and the `electron-updater` dependency

§1's "auto-update" non-goal is narrowed, not withdrawn: the 2026-08-27 reasoning was
"out of scope while unsigned", signing has been live in `release.yml` since v0.3.0, and the shipped
0.3.0 app already carries the `app-update.yml` feed pointer electron-builder derives from
`package.json`'s `repository`. What stays out of scope is *unattended* download-and-install: the
launch check is one metadata request (off-switch in Settings ▸ Startup), and every download and every
install is a click in the Software Update dialog, with "skip this version" honoured. `'inplace'` on
macOS/Windows/AppImage, notify-only on `.deb`/`.tar.gz`, `'off'` for dev builds and `--job` runs.
Alternatives rejected: a hand-rolled "check the GitHub API and open the browser" (loses differential
downloads, sha512 verification and the signed Squirrel.Mac swap that electron-updater gets from the
files CI already builds); `--publish always` (would hand release uploads to electron-builder against
the twice-documented softprops design — the `publish:` block configures the feed, `--publish never`
still holds). electron-updater is excluded from electron-vite's dependency externalization because
the packaged app ships no `node_modules` — externalized, the first check is a MODULE_NOT_FOUND.

## 2026-08-31 — extensions only: the bundled tier is removed, and the product word is "extension"

Two asks from the maintainer, taken whole. **(1) Nothing ships inside the application.** The bundled
tier — `modules.lock`, `scripts/fetch-locked-modules.mjs`, `resources/modules/`, the pre-consent
seeding ("installing the app was the consent"), the bundled-beats-installed collision rule, the
no-receipt exemption, the un-removable card — is deleted, not disabled. Every extension, sEEG
included, is downloaded through File ▸ Extensions… and consented to explicitly, per version; boot
re-serves what was consented and never widens the record. The e2e suites that drove the bundled seeg
now stage the downloaded-and-consented state from `TETRAVOX_SEEG_FIXTURE` (a directory holding a
built extension), and skip when it is unset — the same skip shape they had when the tree was
unfetched. Alternative rejected: keeping the mechanism "just unused" — dead trust paths in the
consent code are exactly where a regression would hide. **(2) The product word is "extension",
everywhere a user or a document reads** — UI copy, error messages, USER_GUIDE (the Modules and
Extensions sections merged into one), ARCHITECTURE §13, the website. The machine surfaces keep the
historical `module` name and are listed as such in §13's naming note: manifest keys, `ModuleHost`,
`tetravox://module`, `~/.tetravox/modules/`, `@tetravox/module-sdk`, the job action
`"type": "module"`, `Job.module()` — renaming any of those breaks published extensions, saved
scenes, users' job files or the SDK pin, for zero user-visible gain. Internal identifiers and file
names that mirror those surfaces also keep the word; renaming ~155 identifiers across 113 files was
rejected as pure churn against in-flight branches. `tetravox.hello` stays compiled in as the test
fixture behind `?modules=` — it is scaffolding for this whole surface, not a shipped extension.

## 2026-08-31 — the extensions catalogue is refreshed from its registry, not frozen in the build

The catalogue File ▸ Extensions… shows was only ever the copy the build ships, so an extension
release was invisible until a *core* release carried a refreshed copy: publishing a one-line fix to
an extension meant cutting a Tetravox, and the sEEG 0.1.2 entry had to be committed to this
repository to reach anybody. §12.4's updater covers the app and says nothing about extensions, so
nothing else closed the gap. `main/registry.ts` fetches the curated index
(`idossha/tetravox-extensions`), validates it, and caches it under `userData`; `catalogue()` prefers
the dev seam, then that cache, then the shipped copy. The refresh runs at launch behind the same
`checkForUpdates` preference the app check uses, and again when the dialog opens (an explicit ask,
so it is not gated). Every failure — offline, non-200, oversized, unparseable, invalid — leaves the
previous answer standing, which is what keeps "the dialog is correct with no network" true.

The trust change is real and is bounded rather than waved at: the shipped copy is reviewed in a pull
request and rides inside the signed application, while a fetched one is whatever the registry serves.
So the fetched path is validated far more strictly than the shipped reader — every id, version, byte
count and hash shape-checked, and **every download URL required to be https on a GitHub host**, so an
index that arrived over the wire cannot aim the downloader at another server. The body is capped and
timed out, and the cache is re-validated on every read, so a hand-edited cache is refused exactly as a
bad response is. Nothing downstream relaxes: `hostApi` still gates, consent is still per version behind
the sheet, and every file is still re-hashed before it is served.

Alternatives rejected: signing the index (real, and the right answer if the registry ever becomes a
target — but it needs a key, a rotation story and a verification path, and the entry it protects
already points at release assets whose repository is trusted the same way); fetching per dialog-open
only (a launch refresh costs one small request and means the dialog is right the first time it is
opened); replacing the shipped copy entirely (a build with no catalogue is a dialog that is empty
offline, which is worse than one that is merely behind).

## 2026-08-31 — extensions pop out into their own windows, and several may be live at once (§13.10)

§13.3's "one docked slot, one extension at a time" is narrowed to what it always actually justified: the
**slot** holds one extension, because it is one section of a 320 px column. Anything more was a property of the
layout and not of the host — `createModuleHost(deps, manifest)` already closed over the id, `moduleStatus`,
`moduleDirty` and `ViewSpec.extensions` were already keyed by extension id — so `ShellController` now holds a map
of sessions, each carrying its `placement`, and `UiState.activeModule` is redefined as *the docked one*
rather than *the only one*. Every existing caller of `activeModule` keeps its meaning and its behaviour, and
a launch with no extension still has `modulePlacement: {}` and the DOM it always had.

A popped-out window is a **same-origin `window.open('')` popup the renderer portals the panel into**, so the
extension never leaves this renderer process, this JS realm or this instance, and `ModuleHost` stays synchronous
— §12.3 item 6's freeze holds and this is an additive `ui.placement/setPlacement/onPlacement` at
`hostApi: 1`, plus an optional `ui` block on the manifest that derives no consent line. The alternative, a
second `BrowserWindow` with its own renderer, is rejected on correctness rather than cost: it needs a second
`activate()` over one scene, and two contact editors over one electrodes table is a merge conflict. It would
also have been §13.9's async-host rewrite in all but name, paid for a layout feature.

Pop-out is also the occasion for main's first `setWindowOpenHandler`: the default was Electron's permissive
one, and it is now a whitelist — the `tetravox-module-<id>` popup (no preload; an extension window renders a
portal and talks to main only through the opener's bridge), `http(s)` out to `shell.openExternal`, everything
else denied and logged, and every popup denied outright outside `'normal'` window mode so a `--job` run can
never raise a window on an unattended machine.

## 2026-09-03 — four additive `ModuleHost` capabilities, so an extension can export a BIDS QC derivative (§13.1)

An extension that checks an sEEG implant has to be able to *show its work*: an oblique reslice through each
shaft, a spacing histogram, a 3-D picture of the implant, and a corrected electrodes table, written where the
next tool looks for them — `derivatives/<pipeline>/sub-<id>/…`. The frozen host could produce none of those.
It could read one voxel and one 32³ box, and it could write a same-directory text file. So four members are
appended at `hostApi: 1`, each additive under §12.3 and each absent-reproduces-the-previous-behaviour by
construction, because absent they were not askable at all.

**`scene.sampleVolume(datasetId, worldPoints, opts?)`** is §4.3's third read shape: trilinear (`order: 1`,
the default) or nearest (`order: 0`) values at arbitrary world points, `NaN` outside the volume. It is capped
at **2,000,000 points**, which is the number rather than a note — the cap is what keeps "read `data` for a set
of points" from being a door to the full-volume resampling loop §4.3's other two bounds exist to forbid. It is
**not clamped** at the boundary: a clamp reports the face voxel's intensity for a contact 40 mm outside the
head, and a `NaN` is a gap every plot already knows how to draw.

It runs **in the renderer, chunked at 65,536 points with a macrotask between slices**, and that is the one
place this change does not do the obvious thing. §5 rule 6 forbids *blocking* the UI thread, and a ~1 ms slice
does not; but it is not off-thread either. The reason is that the only worker which already holds the volume
is the §6.5 wasm one, and every op it answers is a frozen §6 Rust signature — so a genuinely off-thread
sampler is a new Rust op, and the alternative available in TypeScript, a second worker holding a second copy
of a 200 MB volume, is the worse trade by a wide margin. The member is a **promise** precisely so that the
§6.5 op can replace the loop later without touching the signature; `docs/ROADMAP.md` carries it.

**`files.writeBinary(path, bytes, opts?)`** is `writeText`'s twin for `.png`, ≤ 32 MiB, over the same
module-scoped write list, the same `.part` + rename and the same main-side `.bak`. It is a second channel
rather than a `writeText` that accepts bytes so that main decides which extension list applies from the
channel it was called on, and a module cannot pick the looser rule by changing the shape of an argument.
`.svg` and `.html` join the **write** text list at the same time — SVG is text, and a histogram that is text
is a figure a reviewer can reflow.

That write list is also where a defect was found and closed: `module-write-text` had **no extension filter at
all**. A path admitted by a Save sheet could be written with any suffix, so an extension holding a
`{name}`-derived sibling admission could write an executable beside the table the user actually named.
`MODULE_WRITE_TEXT_EXTENSIONS` is a superset of everything any extension in this tree writes, so no existing
save changes behaviour — the narrowing is real and the compatibility is not a claim, it is a list.

**`{derivatives}` writer templates.** A writer's `siblings` gains a second class: a template beginning
`{derivatives}/` is resolved against the BIDS derivatives directory — an ancestor **named** `derivatives`
first (an extension already inside a derivative keeps its figures in that tree), otherwise
`<bidsroot>/derivatives` where an ancestor holds `dataset_description.json`. Neither found means the template
is **dropped**, not defaulted: an extension writing `tetravox/sub-01/…` into whatever directory a user
happened to save into is a derivative tree in the wrong place, and BIDS tooling would then find two. The
anchor's own BIDS entities become tokens beside `{name}` / `{stem}` / `{stamp}` — `{sub}` is `sub-P076`,
`{id}` its label, `{space}` the `space-` label — so a manifest writes `sub-{id}` once and both halves of the
name agree. A token the anchor does not carry drops the template rather than substituting an empty string,
because `sub-` with nothing after it is a directory somebody would later have to explain. A derivatives target
is an **exact** admitted path, never a stamped shape, and the per-segment re-validation after substitution is
what keeps a hostile anchor name from climbing back out of the subtree. The consent sheet says "in the
dataset's derivatives folder" for these, because "beside the file you save" would understate what the manifest
grants — the same failure the `siblings` consent line was fixed for on 2026-08-31.

**`capture.screenshot(opts)`** is §4.7's own screenshot, narrowed to target, view, size and background, gated
on the extension still being live (`moduleSessions.has(id)`, not `activeModule === id` — since §13.10 an
extension in its own window is live and answers `false` to `ui.isActive()`). The gate is not about the
picture, it is about *who is on screen*: a capture reads whatever the user has open, including datasets and
layers this extension never loaded, and a deactivated extension taking one is a screen read nobody asked for.
Every §4.7 annotation is off except the convention badge, which §8 says is not optional: an extension's QC
figure draws its own marks, and the app's crosshair through the middle of one is the app's cursor rather than
the extension's finding.

**`capture.setView(preset, opts?)`** is the fifth, and it exists because the four standard views of an implant
are four *camera* positions and an extension had no camera at all — it could photograph only whatever the user
happened to be looking at. It is §7.5's `1..6` under anatomical names, reached through the frozen
`Engine.cameraPreset`, so an extension's figure is the picture the app's own preset keys and orientation cube
produce rather than a rotation an extension composed. It **resolves after `whenSettled()`**, which is the whole
reason it is a promise: a `capture.screenshot` on the next line has to photograph the view that was asked for.

**Nothing is restored, deliberately.** There is no saved camera and no automatic undo. A restore would be a
second, invisible camera move — the user would watch the view snap back from a place they never sent it — and
"the view is left at the last preset" is a rule an extension author can hold in their head, where "it is put
back unless you …" is not. An extension that wants the previous camera asks for a preset of its own before it
finishes.

Wiring it exposed a real disagreement: `NoGlEngine` carried its **own** preset-rotation table, and it was the
pre-2026-08-28 one in which `S` put the eye anterior. Nothing had ever pictured the camera in a stand-in run,
so nothing caught it. `presetRotation` is now exported from the engine and the stand-in uses it — the same
"there is only one implementation" rule `peakCentroid` is exported under, and the reason the analytic test
below is worth anything: it rotates `(0, 0, 1)` by the quaternion the engine stored, with three lines of
quaternion arithmetic of its own, and asserts that `'superior'` looks down `−z`.

`MODULE_HOST_VERSION` stays **1**. Nothing here is breaking, and an extension written against the older
surface neither sees these members nor behaves differently for their existence.

## 2026-09-04 — the shipped and live catalogues are a **union**, and the live entry wins a version they share

`module-store.ts#catalogue()` returned the cached live index's `modules` **wholesale** when one was
present. That made the registry a ceiling rather than a floor-raiser, and it was not hypothetical:
the registry topped out at `tetravox.seeg` 0.1.4 while the shipped copy had 0.2.2, so every user with
a network connection was quietly offered an **older** extension than the one their build came with,
and any id the registry had not listed vanished from File ▸ Extensions… entirely. A stale registry
could hide what a signed build ships — the failure this entry closes.

`catalogue()` now merges. `TETRAVOX_EXT_INDEX` is untouched and still wins outright (a fixture run
asks for that catalogue, not for a merge). Otherwise: union ids by `id`; union versions by version
string; sort versions ascending by semver, which is the order `newestCompatible` and the dialog
already assume.

**On a collision the live entry's files, hashes and `hostApi` win**, and `mergeCatalogue` logs one
line naming the id, the version and both short hashes so a surprising divergence is at least visible.
The opposite rule — shipped-wins, on the grounds that the shipped copy was reviewed in a pull request
and rides inside the signed app — was written first and then rejected on two counts. It buys almost
no security: the registry is *already* trusted to introduce new versions, so anyone who controls it
publishes 9.9.9 with whatever bytes they like and is offered as newest, collision rule or not. And it
breaks a legitimate, immediately needed operation: re-releasing an already-published version after a
bad build. `tetravox.seeg` 0.2.2 is being re-tagged with different bytes to fix a blank-background
defect; under shipped-wins every 0.3.7 user would be pinned to the broken bytes for the life of that
build. Entry-level presentation (title, summary, description, docs) likewise comes from the live
entry — cosmetic, never a trust input, and the way a wrong summary gets fixed without a core release.

Nothing downstream is relaxed. `registry.ts#validateIndex` still shape-checks every id, version, byte
count and hash and still requires each `url` to be https on a GitHub host; the consent sheet still
shows the *installed* manifest's derived permissions; every file is still re-hashed at install and
again at enable. Those, not the collision rule, are where the boundary actually is.

`scripts/refresh-extensions-index.mjs` rewrites the shipped floor from the registry (`--check` to
assert it is current, `--from <path>` for offline), merging in the same direction so a refresh never
*drops* a version the build already offers. Its `--check` is **not** wired into CI — it is a network
call to raw.githubusercontent.com on every pull request, i.e. a third-party outage rendered as a red
build on changes that have nothing to do with extensions. Only its rules self-test in `docs-guard`;
running it is a release step in `docs/RELEASING.md`, where a human reads the diff.

## 2026-09-04 — the module host gains the 3-D camera and the probe edge

**Decision.** `ModuleHost['scene']` gains `camera(): Camera3D` and `setCamera(patch: Partial<Camera3D>)`
over the 3-D pane, and `ModuleEvents` gains `probe: { world, result }`, forwarded from the engine.
`host.ts` is frozen (§12.3 item 6), so ARCHITECTURE §13.1 changes in this commit with it.
`MODULE_HOST_VERSION` does not move: both are additive, and absent, neither was askable.

**The camera reverses a stated non-goal, and says so.** The 2026-08-30 entry above ruled that
`activePlane` was the *only* view fact an extension gets, and named a view's camera among what it
would not be given. That ruling is narrowed here, not overturned: the 2-D `{ center, mmPerPx }` and
per-view layer visibility stay unoffered. What the ruling was blocking is one use it did not
anticipate — an extension cannot record the view a finding was seen from, nor put the camera back on
it, and `activePlane` answers that question for a slice pane and had no answer at all for the 3-D
one. A saved view is the shape of half the reasons a reader opens a scene again.

The 2026-09-03 entry above sharpened the same point without being able to act on it: `capture.setView`
leaves the user's 3-D view at the last preset it was asked for, and says an extension wanting the old
camera back "must ask for it explicitly" — which nothing in the host could do. A QC export that takes
four anatomical shots and leaves the view where it found it is now three calls.

**Why a copy and a patch.** `Engine.scene` is `Readonly` to the type system and a plain object at
runtime, so handing out `view3d.camera` itself would let an extension orbit the view by assigning a
field — and would make "read it now, restore it later" an alias of whatever the camera became in
between. The setter is a patch rather than a whole `Camera3D` because `near`/`far` are derived from
the fit radius (§7.2): a whole-object setter makes restoring a pose and restoring a stale clip range
the same call, and the failure is a scene that renders empty for a reason nothing on screen explains.

**Why the probe event is the engine's, forwarded.** The alternative was a narrower `pick` —
`{ world, layerId, elementId }` modelled on `PickResult`. Rejected on both counts it was proposed
for: `ProbeResult` already carries all of that plus the value and the label, so the narrow shape is
strictly poorer, and it would be a second declaration of "what a hit is" to keep in step with a
frozen `api.ts`. The event is needed at all — rather than `on('cursor')` followed by
`scene.probe(world)` — for the reason the engine grew it in the first place (directed task 8): a mesh
row is resolved asynchronously, so the probe available on the `cursor` edge is the one from *before*
the click, and for a surface, whose only row is the vertex, there is no row at all. It rides the
existing subscription in `attach()` rather than a second one, so an extension and the info panel see
one probe in one order, and it is emitted unconditionally: the store writes there are about the app's
cursor and hover, while an extension asked for the probe itself.

**What did not need doing.** The same round proposed a points *layer* for extensions. It already
exists: `NewLayer` is `{ datasetId, kind: Layer['kind'] } & Partial<Layer>` and `'points'` is in the
`Layer` union, so `scene.addLayer` has taken one since §13.1 shipped. Recorded here because "add a
points layer" is the kind of gap that gets re-proposed until the log says it was already closed.

## 2026-09-03 — the embed: the app renderer as a browser bundle, and remote/URL loading becomes a supported path

Tetravox ships a **browser build of the viewer** that a host application mounts in an `<iframe>` and drives
over `postMessage` — `packages/embed`, `docs/EMBED.md`, protocol v1. It is a release tarball a host serves
from a route of its own; no Tetravox source is copied into anybody's application.

**It is the existing renderer, not a second one.** The alternative — a minimal chrome built directly on
`@tetravox/engine` — was scoped and rejected after measuring what the app renderer actually depends on: the
bridge is reached from eight files, all of them through `bridge()`, which has *always* fallen through to
`ABSENT`, the null object shipped for "vitest, or a plain browser tab". A `vite build` of
`packages/app/src/renderer` against a browser target produced a bundle that boots headless, reports
`ANGLE (…SwiftShader…)`, and renders — with no console error and no change to `packages/app` at all. Building
a second UI would have bought nothing and forked the layer panel, the coordinate bar and the property
editors, which is precisely where two implementations diverge in ways a user notices and a test does not.

The app needed four seams, and every one of them reproduces the previous behaviour when `?embed=1` is
absent: `embed/mode.ts` (the flag, plus a single-slot `onShellReady` carrying the same
`{ controller, engine, store }` triple `Shell` already hands `maybeRunJob`); the `Tetravox` menu and the
Settings dialog's Paths/Startup tabs hidden, because all of them end in a bridge call and a control that
silently does nothing is worse than no control; and `ShellController.loadSpecFromUrls`, which is `applyScene`
with `scenePath: string | null` — null meaning "not a file on disk", so no scene slot, no Open Recent and no
`sceneDir`.

**Remote/URL loading leaves §1's non-goal list**, and ARCHITECTURE §1, §2 and §5 are amended in this commit
(§12.3's rule). This is less a new capability than an admitted one: the dataset worker has always fetched a
URL — `tetravox://file/…` *is* one — and `fileUrl` has passed an absolute `http(s)://` through since Phase 1,
which is how the §11 harness reads the reference dataset over `/@fs/`. What is new is that the path is
supported and tested. Range requests and remote *browsing* stay non-goals, and they were the substance of the
original one: a dataset is streamed whole (§5 rule 4's `DecompressionStream` pipe depends on it), and there is
no catalogue, listing or discovery — a host names files or nothing happens.

**Two defaults the embed supplies, because a host cannot.** A `ViewSpec` requires nine view fields that
`applyViewSpec` assigns unconditionally, which is right for a saved scene and impossible for a host writing
one by hand; they are filled from `Engine.serialize()` on the empty scene, so the defaults are the engine's
own rather than a second copy in this package. And a mesh layer carrying a `field` but no `scale` is windowed
by the app's own `selectField`, the call the property editor makes when a user picks a field — without it the
engine's placeholder `0..1` renders a `TI_max` field living in `0.002..0.13` as one flat colour, and the host
cannot compute the range because `MeshFieldInfo.stats` is derived in the worker from bytes it has never seen.

**The trust boundary is a pure function.** `acceptMessage` takes `{ source, origin, data }` and the two
expectations, and returns the message or null; the embed's listener is three lines around it. That is what
makes every branch — a sibling frame on the right origin, a near-miss origin, a missing `hostOrigin`, an
unknown type — a vitest case rather than something an end-to-end test serving both pages from one origin
could never exercise.

**New dependencies: none.** `packages/embed` is a new workspace member and its `devDependencies` are the set
`packages/app` already pins (vite, `@vitejs/plugin-react`, `@tailwindcss/vite`, playwright, vitest), so
`pnpm-lock.yaml` gains an importer entry and no package. AGENTS.md rule 4 is satisfied by this paragraph.

## 2026-09-04 — embed protocol 2: points, the point tool, `pick` and the camera; and two numbers instead of one

`packages/embed` gains a **points layer in the `ViewSpec`, the point tool, a `pick` event and camera get/set**
(`docs/EMBED.md` §6, embed 0.4.0). None of it is new rendering: §4.4 has had a points layer since Phase 2,
§7.5's point tool and §4.7's `PointSelection` landed on 2026-08-30 for the sEEG editor, and
`scene.camera()` / `setCamera()` landed on 2026-09-04 for extensions. What was missing was a way to reach any
of it from **outside the application**, which is what an embedded host is. So this is exposure, and every
message ends in the call a panel button already makes — `Engine.setPointTool`, `Engine.setPointSelection`,
`controller.cameraPreset`, `controller.setModuleCamera` — which keeps §5's "there is no embed-only path into
the scene" true.

**The envelope and the feature level are now two numbers, and that is the whole compatibility story.**
`tvx` was doing both jobs: it was the discriminator a host filters on *and* the thing `ready.version` and the
tarball manifest reported. Bumping it to 2 would have been the one change that breaks every existing host —
a protocol-1 host drops anything whose `tvx` is not 1 and posts `tvx: 1`, so an *additive* release would have
been unreachable by exactly the hosts the additive promise was made to. So `ENVELOPE_VERSION` stays 1 for as
long as the contract stays additive, and `PROTOCOL_VERSION` — `ready.version` and `manifest.protocol` — is 2.
A host pins a range and the features it needs, never a version.

**`pick` is opt-in, and that is what makes the guarantee structural rather than polite.** "A host ignores a
type it does not know" is true and not enough: a `pick` carries a whole `ProbeResult` and fires on every left
press, and a protocol-1 host would pay for a message it cannot read. With `setPickEvents` defaulting to off,
and `pointTool` only firing while a tool is armed (which a protocol-1 host cannot do), and `camera` only ever
being a reply, a protocol-1 host receives **exactly** protocol 1's ten types. `embed-compat.spec.ts` asserts
that as a set-membership test over a whole session, not as a claim.

**Two fields are the host's vocabulary and are resolved before the engine sees the layer** (`points.ts`).
`points[].state` (`idle`/`selected`/`disabled`) becomes a per-point `color`, so a host says what an electrode
*is* rather than restating what selected looks like at four call sites; and `labelMode` becomes §4.4's
`showLabels` + `labelSource` pair. The asymmetry between them is deliberate: `labelMode` is *spent*, because
it has a §4.4 twin and two spellings of one rule on one object would eventually disagree, while `state` and
`stateColors` are *kept*, because they have no twin — they resolve into a different field — and the layer is
the only place a later `setPoints` can read the host's palette back from. The default state colours are
byte-exact (`[1, 0.8, 0.2, 1]` = `rgb(255, 204, 51)`, `[0.6, 0.6, 0.6, 1]` = `rgb(153, 153, 153)`) so §11's
analytic pixel assertion is `round(c · 255)` and not a question about the rasteriser's rounding.

**A points layer still hangs off a dataset.** §4.4 gives every layer a carrier and this one is no exception:
`datasetId` names a volume or mesh already in the spec — the T1 the electrodes sit over — which is exactly
what the sEEG editor does with the CT its contacts were localised on. Inventing a synthetic "points dataset"
was rejected: it would have been a second dataset kind for the engine, a worker with nothing to parse, and a
`DatasetRef` with no URL behind it, all to avoid naming a file the host has already loaded.

**A repair, found by writing the tests.** `docs/EMBED.md`'s `setLayout` row has documented
`'3d' | 'axial' | 'coronal' | 'sagittal'` since protocol 1, and none of the four is a §4.5 `LayoutKind`.
TypeScript never caught it — the declared type is `LayoutKind` and the value is JSON — so one of them reached
`Engine.setLayout` with `cells: undefined` (from `layoutCells`'s exhaustive switch falling off the end) and
the **next frame** threw inside `viewports()`, in the render loop, with nothing said to the host and no
recovery short of reloading the frame. A documented message that killed the viewer, and the one
`dev/notes/v3-3d-panes-plan.md` opens with (`setLayout {kind:'3d'}`). `embed/src/layout.ts` makes the four
names mean what the table always said and refuses everything else with an `error` reply. Not a behaviour
regression under §12.3: what it replaces is a crash.

**§11 in this package.** The embed imports `packages/engine/test/helpers/pixels.ts` rather than copying the
golden policy, and its `playwright.config.ts` repeats the same `snapshotDir`, `updateSnapshots: 'none'` and
ratios. It cannot reuse `expectPixel`, because that reads the drawing buffer through the engine test pages'
`window.__tvxRender()` and the app renderer has none — its context is `preserveDrawingBuffer: false`, so a
`readPixels` after compositing reads undefined content. The analytic assertions therefore go through the
documented `screenshot` message and decode the PNG in the page: lossless RGBA8, and the pixels are the ones
the product actually hands a host. The fixture is `testdata/mesh_v2_binary.msh`, whose ±10 mm bbox in
`testdata/manifest.json` is what makes `center: [0, 0]` at `mmPerPx: 0.05` an exact 20 px/mm ruler around the
world origin.

**New dependencies: none.** `packages/embed` gains `src/points.ts`, `src/layout.ts` and two spec files; the
lockfiles do not move.

## 2026-09-04 — Resolve surface depth before transparency blending (§7.2)

The opacity slider exposed triangles on folded brain surfaces for two reasons: overlapping triangles
within each facing group blended in buffer order, and open surfaces have no reliable outward winding.
Each translucent tag now resolves its visible sheets before blending. Closed shells keep the facing
split; open/two-sided meshes and isosurfaces select their nearest two distinct depth layers and blend
the second before the nearest. This guarantees that nearly opaque surfaces approach the opaque image
without changing geometry, smooth normals, the opaque path, or explicit edge controls.

Rejected enabling depth writes during blending: already accumulated colour remains order-dependent.
Rejected facing-only depth selection for open surfaces: the real grey-matter convergence test differed
at 71,571 of 79,660 covered pixels [measured, ANGLE/Metal], even at opacity 0.999. Depth-selected sheets
reduced that to zero pixels above the 3-byte threshold, with maximum channel error 2 [same test].
Full scene-wide depth peeling or OIT would expand this correction into a renderer rewrite. This bounded
two-sheet approximation omits deeper folds and retains object sorting across tags; it is not exact
multilayer compositing. Two reusable canvas-sized depth24 textures per active surface pass are the
storage cost. No dependencies or CPU geometry work were added.

Evidence: `surface-opacity.spec.ts` exercises three overlapping sheets, opacity 0.2/0.5/0.99,
antialiasing on/off and explicit edges; `surface-opacity-real.spec.ts` checks opaque convergence on
real grey matter. The golden shows a continuous faded surface without buried triangle edges.


## 2026-09-04 — Direct slice views and a compact screenshot dialog (§7.5, §8)

The user's request removes the 3D+1 UI option and adds Freeview-style anatomical view buttons.
This supersedes the 2026-08-28 always-visible-3D catalogue decision: a direct slice button now shows
one retained pane, while combined layouts remain available. Legacy 3D+1 scenes migrate to 1+3;
removing engine layout support was rejected because existing automation and saved data still use it.
Capture fields use wrapping, bounded columns and a height-limited preview to avoid the reported
horizontal scrollbar. The minimum 960×600 content size comes from the existing BrowserWindow limits;
`view-controls.spec.ts` checks all targets with previews at that size and at 1400×900.
Reset's existing world-origin implementation is exercised against the real engine, not only the mock:
the shared scene cursor, UI cursor and coordinate input must all return to zero after Reset / Home.


## 2026-09-04 — Keep layer controls inside the sidebar (§8)

The user reported clipped sidebar controls during manual review. Range inputs and mesh number fields
now permit shrinking below their intrinsic browser minimum width. Hiding horizontal overflow was
rejected because it would conceal controls. `view-controls.spec.ts` checks mesh and volume controls
against the sidebar bounds at 960 and 1400 px window widths, including the narrow overlay.


## 2026-09-04 — an embed host can supply the controls around a viewport

**Decision.** `embed=1&presentation=viewport` makes the existing §8 shell render its view grid without
toolbar, sidebars or collapse rails, status bar, toasts, dialogs or extension windows. The host keeps
the same §5 rule 15 message channel, including load status and errors. Absent or unknown presentation
values retain the full viewer. This implements the user’s request for a host-controlled visualization panel and amends §5 and §8 together.

**Why.** TI-Toolbox's run pages already provide subject selection and scene controls; embedding the
full viewer duplicated those controls and crowded the visualization. Shell commands and file drops
are inactive in this profile so an invisible measurement tool or independently loaded dataset cannot
put the viewer out of step with its host. Engine gestures and orientation annotations stay available.

**Evidence.** `packages/embed/test/e2e/embed-viewport.spec.ts` exercises the real iframe, renderer,
synthetic mesh and protocol: default and unknown presentation keep full controls, viewport fills the
frame, orbit and opacity commands change the scene, shell shortcuts cannot arm omitted controls,
and a missing WebGL2 context still reaches the host. Its analytic mesh/background pixels precede its
orientation-bearing viewport golden under §11.

**Alternatives rejected.** Host-injected CSS would couple an application to private shell markup and
leave hidden keyboard tools active. A second rendering component would split canvas lifetime and
scene behavior. Reusing `jobMode` would couple an interactive host to batch execution state. This
option only controls presentation; it does not change layout, annotation defaults or protocol versions.

**Scope.** No new dependency, no desktop default change, and no release action.

**Verification (local macOS, Chromium/SwiftShader and ANGLE).** The embed viewport and protocol
compatibility command passed 15 tests; `scripts/e2e-quiet-check.sh` observed 19 samples with `ghostty`
frontmost before and after, no Electron/Chromium window on screen, and exit zero. The embed unit suite
passed 56 tests. App and embed typechecks, the embed build, and targeted lint/format checks passed.
The viewport golden is a local proposal under §11; the Linux software authority still decides its
cross-platform tolerance. The platform GPU project runs these viewport cases without requesting a
hardware golden, and asserts that its renderer class is not software.


## 2026-09-05 — the embed has no version of its own, and its release assets carry their own checks

**One version.** `packages/embed/package.json` reads the repository version and nothing else.
The protocol-2 branch carried `0.4.0` against a `0.3.11` tree, which would have hung
`tetravox-embed-0.4.0.tgz` under a Release named `v0.3.11` — a reconciliation every host resolving an
asset by name would have had to perform, and one no Release page explains. `scripts/release.sh`
already bumped all six package.jsons and read them back, so the fix was to stop opting out of it;
`version.test.ts` fails when either file is edited by hand. The alternative — versioning the embed
independently, the way `@tetravox/module-sdk` names itself after the host API — was rejected because
the SDK's number *is* a contract (an API level a module compiles against) while the embed's contract
is `PROTOCOL_VERSION`, which is already a separate, already-published number. Two numbers where one
of them is the contract is one number too many.

**Three assets, not one.** `release.yml`'s `embed` job now attaches `tetravox-embed-<v>.tgz.sha256`
and `tetravox-embed-<v>.manifest.json` beside the tarball, and `verify` requires all three and
re-computes the digest against the attached tarball before publishing the draft. The sidecars exist
for a host that installs the embed *automatically*: TI-Toolbox's updater has to answer "is there a
newer bundle, and does its protocol fall in the range I support?" before deciding to download 30 MB,
and it has to verify what it downloaded before unpacking it into an application's serving root. The
manifest is a byte-for-byte copy of the one inside the tarball (extracted from it, not re-generated),
so the answer the updater reads is the answer the bundle carries. `.sha256` is `sha256sum` format —
`<64 hex>  <filename>`, two spaces — so `sha256sum -c` works on it unchanged. Rejected: a
`releases.json` index committed to `main`, which was the original design and which nothing writes;
the GitHub Releases API already enumerates releases and their assets, and an index file is a second
source of truth that goes stale exactly when a release fails halfway.

**Every point-layer message answers.** `setPoints`, `setPointTool` and `setPointSelection` acted and
said nothing, so a host that awaited a reply — the ordinary shape for "select this electrode, then
redraw" — waited forever. They now reply `ack` with the request's `id`, and only when one was sent:
`withId` already encodes "a reply to an id-less request carries no id", and an unsolicited `ack`
would be an event nobody subscribed to. A new `ack` type rather than echoing `layers`, because
`layers` also fires for reasons the host did not cause and correlating on it would make a host act on
a user's own click. Additive: `tvx` stays 1, the type joins `EMBED_MESSAGE_TYPES`, and a host that
ignores it sees what it saw before.
## 2026-09-06 — Surface annotations attach to an open surface; they are not datasets (§4.7, §6.2, §6.5.2)

The user asked to open SimNIBS's `segmentation/{lh,rh}.<subject>_{DK40,a2009s,HCP_MMP1}.annot` onto the
hemisphere surfaces. `read_fs_annot`, `colorMode:'label'`, the label palette and the region panel all existed;
nothing carried a `.annot` from disk into a loaded surface's worker, because a `.annot` has no geometry and
names its surface only by vertex count. The route is one appended op, `attachField`, run on the **surface's
own worker** (§5 rule 1 forbids a second wasm instance seeing the mesh; §5 rule 3 forbids the bytes reaching
the UI thread), fed by `read_node_data`, which also covers the FreeSurfer morph files and data-only GIfTI —
one reader for "per-vertex data for a surface". The result is the additions only, merged into the dataset in
place, and the path is a third sidecar role `fields` so a scene brings its annotations back.
Rejected: a `sidecars.annot` on `LoadSource` handed to `load_mesh` — it would change a frozen wasm signature
and make the annotation a load-time input when it is a gesture after the fact; auto-associating
`../segmentation/<hemi>.*.annot` beside a `.gii` — `allowPath` probes exact paths and the subject name is not
derivable from `lh.pial.gii`, so the app cannot guess it without a directory listing it is not allowed. Opening
an overlay recolours the surface's layers by it (the app's choice, not the engine's); opening a surface that
carries a table still does not, as before. Fields are named after the file (`lh.ernie_DK40.annot`), never the
reader's `annot`, so two atlases on one hemisphere coexist and the region panel says which is which.


## 2026-09-06 — Surfaces are their own layer kind; the renderer still draws them as triangles (§4.4, §7.4, §8)

The user's ask: "TetraVox needs to distinguish
between a mesh and a surface … treat surfaces as first class citizens … the menu that comes with them needs
to be simpler or at least unique", with "a logical modular separation that would make sense for
neuroscientists and 3D developers", and no backward compatibility owed. The engine already knew the
difference (`isSurfaceMesh`, the contour palette) but the model did not: a `.gii` was a `MeshLayer` and got
the tissue table, isolation, glyphs and caps of a tet mesh. `SurfaceLayer` is the model — one colour source,
solid / overlay / annotation — with its own defaults, serialisation, editor and runtime module, and
`scene/surface.ts` projects it onto `MeshLayer` so §7.4's passes are untouched.
Rejected: a second render path for surfaces (the same triangles through the same shaders; a second shader
set is the renderer rewrite the contract refuses); hiding the mesh editor's sections by `nTets === 0` (the
model would still say "tissue tag" and every scene, preset and probe would keep the wrong vocabulary);
migrating pre-existing scenes' `mesh` layers over tet-less datasets (not owed, and the stored kind still
opens as before). The R5 import wall is a source-reading vitest, so the separation is a test rather than a
convention. New golden `surface-default` [surface.spec.ts]: the FreeSurfer patch in Freeview yellow.


## 2026-09-05 — `shape: 'dot'` is a screen-space disc in the 3-D pane too, and the host is told what the pointer is on

**The defect, measured before it was fixed.** TI-Toolbox's electrode pane sends `shape: 'dot'` with
`dotRadiusPx: 5` and renders in a `3d-only` layout. It measured `dotRadiusPx` 5 and 15 producing a
**byte-identical 209-pixel marker**, equal to what `radiusMm: 4` drew, while `radiusMm: 12` gave
1835 px — so the 3-D pass was drawing millimetre spheres and `dotRadiusPx` was inert there.
`uDotPx` was set in the `POINTS_2D` branch and hard-coded to 0 in the other one.

**Clip space, not world space.** The 2-D branch turns pixels into millimetres with the slice camera's
`mmPerPx`; a 3-D pane under perspective has no such constant, and a world radius chosen to look right
at the front of a head is wrong at the back of it. So the 3-D dot expands its quad after projection:
`clip.xy += aCorner · (uDotPx · 2 / uViewportPx) · clip.w`. Multiplying by `w` survives the
perspective divide, `2 / viewport` is the pixel-to-NDC conversion, and with `w = 1` the same
expression is the orthographic case — one branch for both projections. `clip.z` is left alone, so the
disc is depth-tested at its centre and an occluded electrode is still occluded, which was the one
property of the sphere that had to be kept.

Rejected: sizing the world radius per point from the camera distance on the CPU. It would have been a
per-frame walk over every point, wrong the moment the camera moved between the walk and the draw, and
it would have put a second answer beside `dotRadiusPxOf` — the function the 2-D shader, the ring and
the hit test already share.

**A 3-D dot is flat.** The hemisphere shading is what makes a `sphere` read as a ball; on a marker
whose *colour is its state* it is a gradient across the one thing being read, and the rim of a
channel-coloured electrode stops being that channel's hue. `uDotPx > 0` takes the flat branch in the
fragment shader; a sphere's pixels are unchanged, which is why every existing golden still passes.

**The disc is the target in 3-D as in 2-D.** `pointAtPane3D`'s grab radius becomes
`max(POINT_HIT_3D_PX, dotRadiusPxOf(layer) · uiScale)`. A fixed 14 px would have been *smaller* than a
marker a host asked to make large — a click plainly inside the disc that misses.

**Evidence.** Five embed e2e tests in `embed-points.spec.ts`, all analytic (§11 rule 1): the measured
diameter is `2 · dotRadiusPx · devicePixelRatio`; the centre pixel is the colour the host sent; 5 and
15 separate (the TI-Toolbox measurement, inverted); the width is unchanged when the camera distance
doubles **while the same layer as a `sphere` shrinks**, which is the control that stops the test from
passing on a marker that ignores the camera because it ignores everything; and the non-background
pixels around the disc are its own π·r², which a ring's ~280 extra pixels could not hide inside. All
five fail against the previous behaviour (verified by forcing `uDotPx` to 0). One new golden,
`embed-points-3d-dot.png`. The test scene deliberately uses `dotRadiusPx: 20` against a `radiusMm: 4`
sphere that measures ~18 px at that camera: 10 would have been indistinguishable from the bug, which
is how the bug survived.

**`stateColors.idle` was unreachable, and is now reachable.** `resolvePoint` returned early for an
idle point without consulting the palette, so the field was accepted, documented, schema'd and did
nothing; the host worked around it by writing an explicit `color` on every idle point. A layer that
names no `idle` still falls through to the layer's own `color` — the old behaviour exactly, and the
reason `DEFAULT_STATE_COLORS` still has no `idle` entry: a baked grey would override a host that
coloured its whole net blue.

**`pointHover`, and the `paneAt` it needed.** The ask was "a per-point hover state, or a
`stateColors.hover`". The colour half is refused: the host owns colour, and the engine cannot know
that "lighter than this electrode's channel hue" is what was wanted. What a host genuinely cannot
compute is *which point the pointer is on* — the hit test is the engine's — so `setHoverEvents`
(off by default, like `setPickEvents`) turns on a `pointHover { layerId, pointId }` that fires **on
the edge**, not per move: the pointer produces dozens of moves a second and the answer changes twice.
It reports what `pointAtScreen` reports, so a host cannot highlight one electrode and select another.

That required one additive member on the frozen `api.ts`: **`paneAt(x, y)`**. Every hit test on that
facade is per pane and takes pane-local coordinates, while a host that owns the pointer has a canvas
coordinate; without it the embed would have had to assume the active pane (wrong in every multi-pane
layout) or re-derive §4.5's viewport arithmetic. It is the pointer layer's own existing question made
public rather than a second implementation, and `MockEngine` and the app's `NoGlEngine` implement it —
the latter with the one pane it models, so `paneAt` → `pointAtScreen` composes there as it does for
real. `ARCHITECTURE.md` §4.7 and §7.2 are amended in the same commit (§12.3's rule).

Not done, and named rather than smuggled in: **a per-point `radiusPx`**. The host sends one and it is
inert. It needs a second per-instance vertex attribute — `aRadius` carries millimetres and the 2-D
branch culls by them before the dot branch overrides the radius, so overloading it would break the
off-slice cull — which is a change to the instance buffer layout and its tests, not a line in a
shader. It is the next ask, not this one.


## 2026-09-07 — the embed protocol distinguishes a surface from a mesh, and its number moves for it (§4.6, docs/EMBED.md)

**Decision.** Embed protocol **3**. The host-facing `ViewSpec` gains `kind: "surface"` — §4.4's
`SurfaceLayer`, added to the engine by PR #37 — alongside `volume`, `mesh` and `points`; the third
sidecar role `sidecars.fields` (PR #36's `attachSurfaceData`) is admitted and URL-resolved against
the dataset; `DatasetRef.kind` accepts `"surface"` as a host-facing spelling that `normalize.ts` maps
down to `"mesh"`; and `normalizeScene` now **refuses** a layer kind it does not know.

**Why the number moved, when protocol 2 was additive.** Everything protocol 2 added was declinable —
a message a host need not send, a field it need not write — so an older build ignoring it was
harmless and the feature level was a courtesy. A layer **kind** is not declinable. `Engine.load`
filters layers through `isRestorableKind` and *skips* what it does not know, with no throw and no
event, then answers `loaded`: a protocol-2 build handed a surface reports that the scene opened and
the surface is simply not in it. A host cannot detect that. So the number moves so a host can ask
first, and the compatibility rule is stated by direction rather than by "additive": a protocol-2 host
is unaffected in both directions and needs no change, while a host wanting surfaces gates on
`ready.version >= 3`. No message type was added, removed or changed shape; that is asserted in
`protocol.test.ts` rather than promised.

**Why the embed needed almost no code.** The model is the engine's. `normalize.ts` already passes
every non-points layer through verbatim, `isRestorableKind` already accepts `'surface'`, and
`Engine.load` already replays `sidecars.fields` before creating layers. The additions are therefore
the schema, the TypeScript, the sidecar URL resolution and the guard — nothing that re-states a
default or re-implements a loader, which is what would have drifted.

**Alternatives rejected.** A `format: 'freesurfer' | 'gifti'` field on `DatasetRef`, which the ask
named: `tvx_mesh_io::sniff` reads magic bytes and falls back to the extension only, so the field
would be accepted, documented and never read — the exact shape of the `stateColors.idle` bug this
project shipped once. Sniffing by extension in the embed instead: it would disagree with the loader
on the extensionless `lh.central`, which is the common case in a SimNIBS tree. A third **dataset**
kind reaching the engine: §4.6 has two, because surface-ness is `nTets === 0` and is read from the
bytes; the word is kept at the host boundary and mapped down, so a host's document is coherent and
the engine never sees a kind it does not define. Leaving an unknown kind to `Engine.load`: it is the
silent-drop failure above. Reimplementing the surface editor or the `.annot` reader in the embed:
the embed is the app renderer (README), and a second implementation of either is the drift the
package was shaped to avoid.

**Evidence.** `packages/embed/test/e2e/embed-surface.spec.ts` — 17 cases through the real iframe,
protocol and engine, against the **committed** `testdata/` fixtures rather than `TETRAVOX_TESTDATA`,
because the kind a file opens as is a property of its bytes: a FreeSurfer binary and a GIfTI each
open as `surface`, a `.annot` attached through `sidecars.fields` comes back `colorMode: 'annotation'`
(and a missing one comes back `'solid'`, which is what makes the positive case mean something), a
tetrahedral `.msh` still opens as `mesh` with its `tagStyle`, a NIfTI as `volume`, all three in one
scene as themselves, an unknown kind is an `error` naming it, and a surface survives `serialize`
with its `sidecars.fields`. Unit: `normalize.test.ts` and `viewspec-schema.test.ts` pin the
dataset-kind mapping, the sidecar resolution and order, the guard's ordering ahead of URL resolution,
and the *absence* of the tetrahedral vocabulary on `SurfaceLayer`.

**Verification (local macOS, Chromium/SwiftShader and ANGLE).** Embed unit 100 passed; embed E2E 58
passed, 8 skipped (`TETRAVOX_TESTDATA` unset). Typecheck and build clean.

**Scope.** No new dependency, no desktop change, no engine change. The embed is versioned 0.4.0 with
the repository, and one repository version implements exactly one protocol.


## 2026-09-09 — Progressive loads and retained selection datasets

**Decision.** Start missing dataset workers concurrently, restore layers as each finishes, and reuse
current datasets with matching resolved URLs and sidecars when an embed selection changes. Dispose
unselected datasets; explicit Reload starts fresh. Add optional cancellation to `Engine.load` and source
names to engine progress. Guard shell and embed completion by load generation.

**Why.** A slow first volume kept all otherwise ready surfaces invisible. Adding one selection also
reloaded existing files. Worker-per-dataset loading already permits independent completion; stable spec
ordering and explicit cancellation preserve scene correctness while exposing that progress.

**Cost.** Concurrent decoding increases peak memory. Reuse does not detect an edited file at the same
URL; Reload is the freshness boundary. Failed datasets still report an error after successful layers
have appeared, and cross-dataset layers wait for their dependencies.

**Revisit if.** Measured memory pressure requires bounded admission, or hosts supply file revisions for
stronger cache invalidation. The wire protocol remains unchanged.

## 2026-09-09 — Gate the browser embed in CI

**Decision.** Run the embed Playwright suite in the existing unsharded app/wasm job and retain its
failure traces in that job's artifact. Keep the existing timeout and one-worker headless configuration.

**Why.** PR #35's CI run 34390583349 ran the engine, app and wasm suites but omitted the embed's own
host-protocol and pixel assertions. Green checks must include the browser interface being merged.

**Cost.** One additional suite on the existing runner; no new runner, dependency or renderer policy.

## 2026-09-11 — Simplify volume contrast and visibility (§8)

**Decision.** Group scalar display bounds, histogram, three percentile presets and optional transparency
threshold in one panel; omit it for labels. Remove volume heat-edit helpers and advanced threshold UI.
**Why.** User-requested anatomy, tissue-label and scalar-field workflows need understandable color and
visibility ranges. Preset endpoints 1–99, 50–99.9 and 95–99.9 are design choices from the user request
(the near-full range interpreted as 1–99). Backward compatibility was explicitly waived; no legacy editor
branches are retained. Mesh features and their shared engine primitives remain in use.
**Evidence.** Gate: `props-volume.spec.ts` checks engine state after edits; histogram preset unit tests
check percentile endpoints. The user requested grouped controls, categorical tissue labels and removal
of unused volume editing code, explicitly permitting compatibility breaks.

## 2026-09-11 — Inline 3D toggles and percentile threshold entry (§8)

**Decision.** Present 3D slices and 3D surface side by side with distinct tooltips. Add Values / Percentiles
threshold units, keeping engine intensity bounds authoritative. Exact percentile anchors come from
worker statistics; intermediate inputs use a labelled linear estimate without rescanning voxels on the UI
thread. Unit changes do not change visibility. “Percentage” follows the existing percentile presets,
rather than a percentage of maximum intensity.
**Evidence.** `threshold-percentiles.test.ts` pins endpoints, interpolation and ties;
`props-volume.spec.ts` checks unchanged scene state on unit switches, percentile edits and button
alignment within one CSS pixel (design tolerance). No engine or wire format additions.

## 2026-09-11 — Remove redundant surface status and exact level input (§8)

**Decision.** Keep the iso slider and remove its duplicate exact-number row. Show surface progress only
while builds are pending. User-requested decluttering; shading and face-mode controls remain pending
further direction. Evidence: `props-volume.spec.ts` verifies slider updates and absent completed status.

## 2026-09-11 — Fix volume surface appearance to smooth and two-sided (§8)

**Decision.** Remove both appearance toggles. Surface enable/edit actions set smooth shading and
two-sided faces, while mesh controls remain independent. The user approved these defaults to simplify
the volume editor. Evidence: iso3d unit tests and props-volume UI assertions.

## 2026-09-11 — Make every histogram bound directly draggable (§8)

**Decision.** Remove the two threshold helper paragraphs; keep percentile estimation in a tooltip.
Use separately positioned L/H grab markers for contrast and thresholds, retaining bounded hit targets
when values lie outside the histogram. This prevents overlapping bounds from making a range impossible
to edit. Evidence: props-volume.spec.ts exercises all four grabs and range independence.


## 2026-09-11 — Keep intent and operating guidance in the core Markdown roster

**Decision.** Consolidate the six former dated requirement notes, the visual-refresh plan, gallery data
note and generated showcase storyboard into the existing core documents. Current requirements live in
ARCHITECTURE; rationale and user intent live here; verification and dataset provenance live in TESTING;
showcase generation lives in AUTOMATION and its executable source. Do not create new per-task Markdown.
The user explicitly requested this in preference to retaining dated files. Existing capture assets,
JSON manifests and executable jobs remain available; they are evidence and inputs rather than competing
prose specifications. This documentation consolidation does not reopen historical gates or claim a new
execution of their tests.

**Preserved maintainer intent (2026-08-27, R1–R5).** R1: clicking/dragging a slice moves the shared cursor;
3D gestures orbit, pan, dolly and pick. R2: per-pane zoom preserves the world point under the pointer and
reset restores fit. R3: left-drag moves the crosshair without panning; panning has an explicit gesture.
R4: tetrahedral meshes show filled and outlined cross-sections even without a volume, follow the cursor,
honor tissue visibility and isolation, and use latest-wins cuts. R5: labelled volumes, mesh tissues and
surface annotations support region visibility, recoloring, selection, solo and cursor navigation. These
requirements were reconciled into §7.3–§7.5 and §8; the original requirement precedence is preserved.
Their tests remain the authority for behavioral and numeric evidence, not this consolidation.

**Preserved later intent.** The 2026-09-04 direct-view/reset/screenshot requests and host-only viewport
request are recorded in their existing decision entries above and §5/§7.5/§8. The 2026-09-06 request for
first-class surfaces, distinct modules and a simpler editor is recorded above and in §4.4/§7.4/§8.
The volume-control and percentile follow-ups are recorded in the 2026-09-11 decisions above and §8.

**Preserved visual-refresh rationale (2026-08-29).** Show medical volumes and simulation fields beyond
one brain dataset; name TI as one simulation paradigm, not a synonym for every field. Use rendered data
captures for scientific examples and actual window captures for interface documentation. Keep the
manifest as the capture catalogue and the job scripts as the reproducible source. Proposed future film
expansion, a neutral preset identifier and a knee sample were optional ideas, not release gates; no
implementation is claimed for them.

## 2026-09-11 — Seed progressive surface colors in scene order

**Decision.** Reserve default surface palette positions in serialized layer order before checking which
datasets are ready. Previously download completion order could reverse hemisphere colors even after
layer order was corrected. Explicit colors and already adopted layers stay untouched. This repairs the
pre-existing main CI failure in the embed surface palette test. The regression delays the first file
until the second surface appears, then checks the exact documented palette.

## 2026-09-11 — Share scalar controls and reduce mesh decisions

**Decision.** Apply the volume editor's contrast/visibility design to mesh fields, with the same three
percentile presets and optional value/percentile thresholds. Show only controls relevant to the color
source and data. Keep tissue overrides, vector components, attached data, clipping, isolation and glyphs;
remove heat, soft-edge, symmetric, manual shading, duplicate alpha and duplicate cut-color controls.
Use existing smooth/geometry-aware face defaults, and one edge switch for both surface and cuts.
A single-tissue mesh needs no search or bulk toolbar. Field/component changes reset display bounds and
thresholds so a previous field cannot silently hide the new one.

**Rationale.** The user requested fewer decisions without restricting supported datasets or useful
manipulation, and explicitly allowed removal of stale code without backward compatibility. Vector
statistics describe magnitude, so x/y/z retain numeric controls but omit magnitude-based histograms and
percentiles; conservative signed bounds avoid claiming component statistics we do not have. Intent,
contract and verification stay in the core documents rather than new per-task Markdown.

## 2026-09-12 — Direct threshold editing and automatic clip caps

**Decision.** NIfTI contrast and threshold inputs sit together below the histogram, with the threshold
row always visible and initially spanning the data minimum and maximum. Remove the threshold checkbox
and “Use display range” action. Values are the initial unit; the percentage switch represents the same
stored numeric cutoffs, including a 95–99.9% selection switched back to values. Unbounded engine cutoffs
are displayed at the finite dataset extrema without narrowing the dataset until the user edits them.
Numeric inputs keep draft text so users can erase every character before entering a replacement;
commit on blur/Enter and cancel on Escape. The shared mesh inputs benefit from the same editing behavior.

Mesh clipping uses exact caps with inherited colors under the hood. Remove the cap/color controls and
name the side-swap action Reverse cut. Negate both normal and offset so reversing does not move the cut.
Keep the free plane, position and cursor controls, and preserve uncapped surface-only clipping.

**Rationale.** The user requested fewer steps and clearer spatial control, and reported that controlled
numeric fields prevented deleting `0.xx`. These changes refine the September 11 editor decisions; the
request and tests remain in core documentation, with no dated task files or compatibility UI.

## 2026-09-12 — File names and annotation colors across panes

**Decision.** Remove Reverse cut following the user's revised preference; existing normal and position
controls remain. Name parsed `.geo`/`.pos` point layers after their source filename, preserving internal
view names only as metadata. An attached surface annotation supplies its region palette and visibility
to the 2D intersection outlines as well as the 3D surface.

**Mechanism.** The optional annotation contour request adds per-segment dense region indices computed
in the dataset worker. Triangle-plane segments are partitioned by dominant barycentric vertex so labels
remain categorical. The GPU looks up region colors and visibility from the same palette used in 3D;
layer opacity still applies. Geometry cache identity includes annotation and mask. Plain contours stay
on their existing path. The 3D surface's interpolation within mixed-label triangles is unchanged; the
2D outline uses discrete region colors. No UI-thread geometry expansion or new dependency is introduced.

## 2026-09-13 — Native-only distribution and managed installation ownership

User direction replaces TI-Toolbox browser embedding with native scene launching. This supersedes
the browser-host and embedded-viewport decisions of 2026-09-03/04 and retires their public protocol.
Remove the browser workspace, message transport, presentation branches and release/test wiring; keep
the engine, native scene CLI and offscreen batch jobs. No new external live IPC is introduced.
`TETRAVOX_MANAGED_BY` disables the updater to prevent an application-owned pinned copy changing
independently. Native scene-generation cancellation and updater refusal tests cover the retained
behavior; existing engine/native suites remain the rendering authority.

### 2026-09-13 — Windows portable distribution for managed installations

Add an x64 ZIP alongside NSIS. External installation managers extract the ZIP rather than run
NSIS, whose registry lookup can replace an existing installation despite a separate destination.
Both Windows artifacts remain optional with the Windows build leg. Existing 0.4.0 assets contain
no ZIP; managers must wait for a verified official ZIP with a pinned digest before enabling Windows.

### 2026-09-19 — Opt-in six-component diffusion tensor display (§4.4, §6.1, §6.4–6.5, §7.3)

**Intent:** display diffusion tensors from NIfTI alongside anatomical T1, following FSL conventions,
without reinterpreting existing scalar/electric-field volumes. The supplied Ernie tensor has six
float32 frames but intent 0 `[DATA: scripts/refvalues/tensor_refvalues.py; nibabel]`; frame count alone
cannot distinguish it from a time series. Interpretation therefore remains an explicit layer setting.

**Decision:** add `VolumeLayer.tensor` and `volumeTensor` → `volume_tensor`. FSL upper-triangle and
NIfTI symmetric-matrix lower-triangle order are selectable independently of FSL/voxel/world axes.
FSL orientation follows the scaled affine columns and positive-determinant X flip, matching
[SimNIBS cond_utils](https://github.com/simnibs/simnibs/blob/master/simnibs/utils/cond_utils.py) and
[FSLeyes tensor display](https://pages.fmrib.ox.ac.uk/fsl/fsleyes/fsleyes/userdoc/overlays.html).
The [NIfTI intent specification](https://nifti.nimh.nih.gov/nifti-1/documentation/nifti1fields/nifti1fields_pages/intent_code.html/document_view.html)
specifies component order, not a universal coordinate basis, so world axes remain an explicit choice.

The dataset worker computes inverse ellipsoid shape, principal-direction colour and FA; the shared
slice/pick shader projects ellipsoids at a regular subsampled grid. Default spacing is two voxels;
maximum glyph radius is 0.42 grid spacings, minor-axis display floor is 2%, and each requested payload
is capped at 128 MiB `[POLICY: bounded memory and stable finite glyphs; tensor_payload]`. Non-positive
or non-finite tensors are hidden, never repaired. Sheared voxel bases are rejected explicitly.
No dependency, parser default, scalar sample, affine, raw header or statistics changes. Scalar mode
and existing scenes remain the default; switching back restores their prior controls and image.

**Evidence:** synthetic NIfTI-1/FSL and NIfTI-2/dim[5]/SYMMATRIX plus a scaled oblique affine are checked
against nibabel/NumPy (`tests/tensors.rs`). The same test covers Ernie T1 and DTI when
`TETRAVOX_TESTDATA` is set. `tensor.spec.ts` pins analytic silhouette/shading pixels, a SwiftShader
golden, scalar restoration and both-file rendering on SwiftShader and ANGLE. Free-standing 3D glyph
clouds, fitting raw DWI and tractography remain outside this change.


## 2026-09-19 — Native TI scene saving and surviving-window handoff

**Superseded 2026-09-19** by the generic scene API decision below.

TI needs the edited viewer state saved in its active project, rather than another copy of its generated
scene recipe. Add an explicitly advertised, nonce-bound file request/receipt protocol, using the ordinary
scene loader and serializer. Reject wrong sessions, path escapes, and existing output names. No socket,
X11 dependency, version pin, or host-managed update loop is introduced. Native Save As defaults to the
project scenes directory while preserving the user's ability to choose a location. Recreate a missing
interactive window before draining second-instance requests so a dock-only process remains usable.

A general remote API and unacknowledged CLI launches were rejected: the former exceeds this workflow's
scope and the latter cannot establish whether the intended scene is loaded or saved. See ARCHITECTURE's
TI-Toolbox native scene requests contract for exact state and filesystem boundaries.

## 2026-09-19 — Keep the native scene API independent of its callers

The maintainer rejected embedding TI-specific project paths, session binding and Save As defaults in
TetraVox. Replace that proposal with a generic load/save request surface: callers supply paths, may guard
a save with an expected attached path, and explicitly opt into overwriting. TetraVox owns scene loading,
serialization and completion replies. Native menu behavior stays unchanged; project conventions stay in
the calling application. Private request files and the existing Electron handoff avoid introducing a
network service. See [Automation](AUTOMATION.md#native-scene-api).


## 2026-09-19 — Keep scene API documentation in the canonical manuals

Consolidate the scene API instructions into AUTOMATION and keep the caller-independent behavior in
ARCHITECTURE. The duplicate dated requirements and separate API guide are removed; this append-only
log retains design rationale. Existing scene API unit, controller and hidden Electron tests remain
the executable acceptance evidence. Separate task documents were rejected because they duplicate
the canonical contract and drift after implementation.

## 2026-09-18 — ROI overlays from TI-Toolbox: open bound, visible view, scalar outlines

Superseded by **2026-09-19 — Generic field display and conservative Gmsh defaults** below.

**Context.** TI-Toolbox writes an analysis `roi_overlay.msh` (triangle-only central surface, node
fields `<field>_ROI` zero outside the ROI and `TI_normal_ROI`), a `.msh.opt` with two `View[n]`
blocks (`Visible = 1|0`, `RangeType = 2`, `CustomMin/Max`, `ColormapNumber = 1|2`,
`ColormapAlphaPower = 0.08`) and a ViewSpec v2 scene whose field layer is
`threshold: {lo: 1e-6, hi: null, mode: 'hide'}` with `contoursIn2D`. Three things were wrong.

**Decisions.**

1. *An open threshold bound is measured against the colour scale.* The mesh pass stands `±F32_MAX`
   in for `±Infinity` and derived the ramp width from `|hi − lo|`, so `hi: null` made the ramp
   ~3.4e32 wide and hid everything. `thresholdUniforms` now takes the reference span from `hi − lo`
   when both are finite, else from the layer's `scale` (else 1) — the range the colour bar shows
   and the slice pass already ramps over. §4.2's `Threshold` comment records it.
2. *`View[n].Visible` picks the seeding view and, when present, seeds the colouring.* `mshopt.rs`
   reads `Visible` and `ColormapAlphaPower` (additive on `MshView`, the wire object, `MshOptions`).
   The first `Visible = 1` view wins, else `View[0]`; only a view that *says* it is visible seeds
   `colorMode:'field'` on `ds.fields[index]` — Gmsh's view index is the data block's index in file
   order, which the loader preserves as node fields then element fields — and turns
   `ColormapAlphaPower > 0` into `hide` just above `CustomMin` with `hi` open. A SimNIBS sidecar
   (one view, no `Visible`) therefore seeds exactly what it did, pinned by a `toEqual` test. A
   triangle-only `.msh` opens as a *surface* (R1), so `seedSurfaceLayerFromOpt` applies the same
   view as `colorMode:'overlay'`; the first headless render of the bare file showed flat yellow
   because only the mesh kind was seeded.
   `MSH_OPT_COLORMAPS` gains 1 (vis5d → turbo, the rainbow that is not already jet) and 20–24,
   whose Gmsh names are §7.6 names exactly.
3. *Surface outlines carry the field.* The `contours` op takes an optional
   `field: { name, component }` and answers `values`, one per segment — the mean of the two
   edge-hit values, each interpolated with the hit's own `t`; a linear field is thus sampled
   exactly at the midpoint. The value is a per-instance float at attribute 3 (the slot the label
   variant uses as a uint; the two are exclusive) and a `CONTOUR_SCALAR` variant samples the
   layer's baked LUT and applies its hide gate by hard discard — a segment is one value, so there
   is nothing to ramp. The store's latest-wins key names the request (annotation, field,
   component, mask) so a field switch never serves the previous field's segments. Element fields on
   a surface keep the single-colour outline; `annotation` wins over `field`. Protocol additive:
   absent `field` is the previous response.

**Verification.** `mesh-threshold.test.ts` (gate formula on the uniforms), `mesh-threshold-open.spec.ts`
(+ golden), `defaults.test.ts` (one-view regression + two-view seeding), `mshopt.rs` tests,
`cut.rs::valued_tests` (linear field on a two-triangle square), `store.test.ts` (request + key),
`surface-contours-scalar.spec.ts` (analytic grey per segment midpoint, threshold, golden) and
`surface-contours-scalar-real.spec.ts` (the bare TI-Toolbox sample: outline inside the ROI box
only, 78 distinct colours, no yellow, gated on `TETRAVOX_TESTDATA`).


### 2026-09-19 — Generic field display and conservative Gmsh defaults

Supersedes the 2026-09-18 overlay-specific seeding and midpoint contour choices. Tetravox owns
format interpretation and scalar rendering; callers choose fields, thresholds, palettes and transforms.
`ColormapAlphaPower` is retained as metadata without a threshold approximation, and unsupported
vis5d retains the existing palette. Static Gmsh view identity preserves interleaved node/element
order; temporal or duplicate-name ambiguities decline automatic field selection. Existing explicit
scene settings take precedence. No producer names, ROI semantics or orientation corrections enter
production behavior.

Scalar contour responses carry endpoint values, interpolated per fragment with the surface LUT and
soft threshold. Surface contours use the transpose of the dataset transform for the cut plane,
preventing translated or scaled surfaces from being cut in the wrong coordinates. This keeps gradients and threshold crossings continuous while preserving categorical
annotation rendering and field-revision cache invalidation. Existing canonical documents and focused
parser/unit/pixel tests hold the contract and acceptance evidence; no parallel task Markdown is added.

## 2026-09-20 — Native API scene opens admit their native Save target

A validated `open-scene` request now calls the existing `allowOpenedScene` at main-to-renderer
dispatch (§5 rule 10), just like a menu or OS scene open. The API attached the scene but omitted
this separate write permission, so native Save returned "not on the write list". Admission covers
only that canonical `.tetravox.json` path; arbitrary renderer reads still grant no writes.

`e2e/native-scene.spec.ts` reproduces the failure before the change and verifies a real-engine API
open followed by edited native Save changes the attached file, keeps datasets and the exported
snapshot unchanged, and works in an isolated hidden packaged app. No caller-specific policy or
protocol change is introduced.

## 2026-09-22 — Managed copies offer updates and hand the install to their manager (§12.4)

Amends 2026-09-13's "`TETRAVOX_MANAGED_BY` disables the updater". TI-Toolbox's maintainer asked that
its managed copy be updatable from TetraVox's own popup as well as from TI's settings, while TI keeps
owning the files. A new `'managed'` update mode applies when `TETRAVOX_MANAGED_BY` is set **and**
`TETRAVOX_MANAGED_UPDATE_REQUEST` names an absolute path: the check is `'notify'`'s feed read, the
dialog is the usual one, and the click writes a `{protocol: 1, action: "update", id, version,
current}` request, waits for a same-id receipt and quits. electron-updater is never loaded in this
mode, so nothing writes into the manager's directory.

Why a file and a receipt: it works the same whether the manager started the app as a child process
or through LaunchServices (`open -a`), needs no URL scheme, socket or listener, and mirrors the
scene-request files the app already answers. The receipt keeps the app from quitting into nothing
when the manager is gone or predates the handshake: no receipt in 15 s withdraws the request and
leaves the app open with the error. Alternatives rejected: letting electron-updater replace the
manager's copy (bypasses the manager's verification and identity checks); having the manager kill the
app (loses unsaved edits — the app asks first); a URL scheme (per-OS registration). Absent the new
variable, behaviour is 2026-09-13's. `updater.test.ts` "managed updates hand the install to the
manager" pins the mode table, the popup, the per-version skip, the request/receipt exchange, the
unsaved-edits refusal, a manager refusal and the no-listener withdrawal. Real check on macOS arm64,
2026-09-22: a packaged unsigned `--dir` build of this branch relabelled 0.6.0, launched by TI-Toolbox's
branch code in a scratch profile, showed the dialog, and its click led TI to install and relaunch the
published 0.6.1.

## 2026-09-22 — Managed mode is a public, versioned API (§12.4, `docs/MANAGED-MODE.md`)

Extends the same day's managed-update entry. The maintainer: "Do not make it specific to
TI-Toolbox. Make sure managed-by is a public API so software like TI-Toolbox can manage separate
copies. Make it generalized and public." Managed mode is therefore a contract with third parties,
specified in `docs/MANAGED-MODE.md` (linked from the README, §12.4, AUTOMATION.md, RELEASING.md §10
and the website's Developers section), not an integration with one host.

**v1, frozen additively:** the names `TETRAVOX_MANAGED_BY` (display text only) and
`TETRAVOX_MANAGED_UPDATE_REQUEST` (absolute, trimmed); the activation table (packaged, not `--job`,
non-empty name; an absolute request path selects `'managed'`, anything else `'off'`); the request
`{protocol: 1, action: "update", id, version, current}` written by temp-file rename with mode 0600;
the receipt `<path>.receipt.json` `{protocol: 1, id, ok, error?}`; id matching; the 15 s deadline
(`MANAGED_RECEIPT_TIMEOUT_MS`); withdrawal of an unanswered request. These are exactly the names,
fields and file names the first adopter (TI-Toolbox, `desktop/src/main/tetravoxNative.ts` on its
main, 2026-09-22) already sends and expects, so publishing them breaks nobody. Within v1 TetraVox
may add optional request fields and environment variables, hosts ignore unknown request fields,
TetraVox ignores unknown receipt fields, and a new `action` is admissible only because v1 hosts must
refuse unknown actions with `ok: false`. A breaking change is a new protocol number offered only to
a host that opts in through a new optional variable; v1 stays for at least two minor releases after
a deprecation is announced in the changelog.

Also fixed while making it public: the request path is trimmed once and the trimmed value is both
judged and used (before, a padded path passed the absolute check but the write used the untrimmed
string). `--user-data-dir` is documented as isolating `settings.json`, the single-instance lock and
per-profile caches, but **not** `~/.tetravox` (rc file, installed extensions) — `TETRAVOX_HOME` is
documented as the optional knob for that.

Alternatives rejected: shipping the schemas as separate `*.schema.json` files (the repository has no
JSON Schema convention; the schemas live in the page and the contract tests parse them from it, so
the page a third party reads is the thing CI checks); renaming the variables to a neutral
`TETRAVOX_HOST_*` (breaks the shipped adopter for no behavioural gain); adding a capability
handshake now (YAGNI until a v2 exists). Evidence: `updater.test.ts` "managed mode public contract
v1" (env literals drive `UpdaterService`; activation table; page examples satisfy page schemas; the
written request satisfies the request schema and has no undocumented field; 0600; fresh ids; the
page's refusal example is shown prefixed with the host name; a protocol-2 receipt is not an answer)
— two planted regressions (dropping the trim, adding an undocumented `url` field) each turned it red.

## 2026-09-22 — An agent may push a release tag the maintainer asked for (§12, `docs/RELEASING.md` §3)

Supersedes the "never push a tag" rule in `AGENTS.md` and `docs/RELEASING.md` §3 ("`release.sh`
does not push, and neither should an agent"). The maintainer asked that agents be able to cut a
release end to end. An agent now pushes `main` and the `v*` tag **only when the maintainer has asked
for that release**; without the request it still stops at the local tag and prints the two push
commands. `scripts/release.sh` itself is unchanged — it still never pushes, so a mistaken run stays
local — and every other guard stands: clean `main`, the §2 pre-cut checks, versions bumped only by
the script, the CHANGELOG section, CI green on `main`, and `release.yml`'s `verify` as the only
publisher.

Alternatives rejected: letting `release.sh` push behind a `--push` flag (the push would then happen
inside a script whose output an agent may not read before it lands; a separate `git push` keeps it a
visible, deliberate step); allowing tag pushes unconditionally (a release is a decision the
maintainer makes, not one an agent infers). Evidence: the wording in `AGENTS.md`, `CONTRIBUTING.md`,
`docs/RELEASING.md` and `scripts/release.sh`'s header, which `grep -rn "push" -- AGENTS.md
CONTRIBUTING.md docs/RELEASING.md scripts/release.sh` shows all say the same thing.

## 2026-10-30 — A mesh layer remembers each field's window; hosts may name units (§4.4, §4.6, §4.7, §8)

TI-Toolbox now writes one volume mesh per montage, `<montage>_TI.msh`, with `TI_max` / `hf_peak`
(V/m) and `hf_sar` ((V/m)²) — optional `TI_avg`, `hf_power_density`; `mTI_max` for mTI. `colormap`,
`scale` and `threshold` are per layer, so switching `TI_max` → `hf_sar` kept a V/m window on a (V/m)²
field. Decision: an optional `MeshLayer.fields: Record<name, MeshFieldDisplay>` (`units`, `label`,
`colormap`, `colormapNegative`, `scale`, `threshold`, all optional). The layer's own three fields stay the
**live** state of the active field; the app's `selectField` patch writes the left field's entry and
restores the arriving one's, and a field without one gets the pre-existing min…max seeding. Keyed by
**name**, not `source:name`, because a host knows field names and units belong to the quantity.
`units` / `label` feed the picker, the colour-bar caption and a new optional `ProbeRow.fields[].units`;
nothing infers a unit from a name. The caption no longer double-wraps units that open with `(`, and the
§8 bitmap font gains a `^` glyph (appended cell; existing glyphs and goldens unmoved). Up to
`FIELD_CHIP_MAX` = 6 fields are a segmented control on its own line, more a dropdown — six is
TI-Toolbox's largest default-plus-optional set (`authored`). `,` / `.` — already "step the active
layer's 4D frame" — step a field-coloured mesh's field, the same gesture for the same idea.

Additive under §12.3: absent, nothing reads the block and no patch writes it until the user switches;
`ViewSpec` stays version 2 because per-layer fields ride the spread (§4.6, 2026-08-30) and an older build
carries the block through a re-save. Alternatives rejected: per-field state inside the engine on every
`updateLayer({ field })` (changes what a job's existing `set` patch does); keying by `source:name` (a
host would have to know Tetravox's key format); a `range: [lo, hi]` shorthand beside `scale` (two
spellings of one window); bumping the ViewSpec version (nothing to migrate). Evidence:
`mesh/state.test.ts` "per-field display state", `controller.test.ts` (`,` / `.` on a mesh),
`mesh-colorbar.test.ts`, `colorbar.test.ts` `colorbarTitle`, `roundtrip.test.ts` (nested thresholds
through JSON), `crates/tvx-mesh-io/tests/fixtures.rs` (`mesh_multifield.msh` against
`simnibs.mesh_io.read_msh`'s statistics) and `e2e/multifield.spec.ts` (bar title/range per chip, restored
state, host units in picker, bar and probe). The manifest entry was spliced in from a full
`gen-fixtures.py` run into a scratch directory, because this machine's python3 lacks meshio and nibabel
stamps `lh.fixture.surf` with user/date — a full in-place regeneration would rewrite unrelated entries.

## 2026-10-30 — Field names and units on a mesh colour bar keep their case (§4.4, §8)

The bitmap font folds to upper case and draws `_` as a blank, so a mesh field bar read `TI MAX (V/M)` —
and `M` is mega, a wrong unit in a scientific viewer. Decision: the font gains `a`–`z` and `_` (appended
cells), and `cellOf(ch, exact)` / `OverlayBuilder.text(…, exact)` draw them only for **exact** text.
`ColorbarSpec.exactTitle` is set by the mesh field and glyph bars, so their captions read
`TI_max (V/m)`. Everything else — letters, badge, corner info, scale bar, volume bars — stays folded,
which is what keeps every golden in place. Measured: `derived-mesh-colorbar`, the one golden that shows a
mesh field bar (`node_scalar`), changes 289 of 589,824 pixels (0.049 %) between folded and exact on
SwiftShader/macOS `[MEASURED]`, under the 0.2 % ubuntu ratio, so no golden was re-blessed; the full
`chromium-swiftshader` suite passes (222). Alternatives rejected: case-exact for all chrome (moves the
volume-bar and corner-info goldens, which need an ubuntu re-bless, for text that is not a unit);
upper-casing units deliberately (still mega). Left folded: the glyph legend corner line
(`E: … MM ARROWS`), whose units come from the dataset, which a `.msh` never sets. Evidence:
`font.test.ts` ("keeps case and `_` only in exact text").

## 2026-10-30 — Field labels take one subscript markup, `X_{sub}` (§4.4)

TI-Toolbox wants `TI_max` shown as TI with subscript max while the saved name keeps its underscore, and
will send `"label": "TI_{max}"` through `MeshLayer.fields`. Decision: `label` honours exactly `X_{sub}`
(`derived/field-label.ts#labelParts`, the one parser); HTML surfaces (chips, the Field header, the probe
readout) render `<sub>`, a native `<option>` shows `plainLabel` (`TI_max`), and the bitmap colour bar
raises the base three font pixels over a same-size subscript on the title's line — raising, not
lowering, because the line below holds the top tick. A bare name is never converted: `TI_max` without a
`label` displays `TI_max`, since an implicit `_` → subscript would mangle names like `elm_gap`. Text with
no subscript draws exactly as before, so no golden moves. `ProbeRow.fields[].label` (optional) carries
the label to the readout. Alternatives rejected: a smaller subscript glyph (the 5×7 atlas is
integer-magnified; a 0.6× quad drops pixels); Unicode subscript letters (no `q`, uneven fonts); full
TeX. A 0.6.3 build reading such a scene carries `fields` on the layer as an inert property — no warning,
no rejection — and re-saves it untouched (the §4.6 spread). Evidence: `field-label.test.ts`,
`colorbar.test.ts` "exact text and §4.4 label markup", `multifield.spec.ts` (`<sub>` in chip, header
and probe; a bare name has none).

## 2026-11-02 — A volume's background can be cleared, and is by default when it has one (§4.4, §7.3)

A zero-padded T1 drew its padding as the colormap's black — a black box inside the app's non-black pane
background. Freeview avoids the box by defaulting its views to black and offers a per-volume *Clear
background* checkbox (`LayerPropertyMRI.cpp`: alpha 0 at or below a value, the window minimum by default),
off by default. Decision: `VolumeLayer.clearBackground?: { enabled, value? }` — absent is off, the
previous picture — discarded in the slice shader before the threshold gate, so picking agrees with what
is drawn. Unlike Freeview it is **on by default** when a volume has a low plateau (`p1 === p5`, ≥ 4 % of
the voxels on one value), because our background is not black. The level is the plateau, not the
minimum: ernie's `T1.nii.gz` has a minimum of −41.8 from 0.1 % ringing voxels and a 50 % zero plateau, so
"clear the minimum" (the first draft) left the reported box in place, and on a z-map it would erase the
single most negative voxel. Percentiles are already exact in `Stats`, so the rule costs no UI-thread scan
and no new worker statistic. A scene saved before this change gets the default on restore, like any
other `defaultLayerFor` field the file does not name. No existing fixture has a plateau, so no golden
moved. Alternatives rejected: a black pane background (against the app's look); tinting the colormap's
bottom to the background (shifts dark tissue); a new exact zero-count statistic from the worker (a §6
signature change for what `p1`/`p5` already say). Evidence: `slice-clear.test.ts`,
`slice-clear-background.spec.ts` (both §6.1 ladder rows, pick, `showIn3D`, golden),
`slice-clear-background-realdata.spec.ts`, `props-volume.spec.ts`, `patches.test.ts`.

## 2026-11-05 — Tractogram display enters the core; tractography stays out (§1, §4.3, §4.4, §6.3.1, §7.4.1)

Requirement, from the user: "build it in a way that of course cater to the ti-toolbox but is not JUST for the
ti-toolbox. meaning, other users coming with other file organizations should be able to load data and be able to show
tracts and potentially map fields on those." So nothing here reads a folder layout, a file name or a field name, and
TI-Toolbox is one caller among many.

Decision: narrow the §1 non-goal to *displaying, filtering, probing and field-mapping precomputed tractograms*. Tracking,
streamline editing or virtual-dissection drawing, and connectome computation remain non-goals. Formats are TRX, TCK and TRK;
VTK and DSI Studio are deferred. A core dataset and layer kind rather than an extension, because §13's extensions own no
dataset kind, no GPU pass and no worker op.

**No new dependency.** TRX is a zip, and the reader is a small forward parser over the existing `flate2`: a zip crate would
want the whole archive or random access, and the worker has neither for a file past wasm32's address space. `tvx-tract` is a
new workspace crate of ours and adds no third-party code.

**Push parsers rather than whole-file bytes**, the one departure from §5 rule 5's "copied into WASM once": a 1–10 M streamline
file can exceed 4 GiB, so bytes pass through and only kept points are retained.

**The subset is `fmix32(index ^ seed) < p`.** Alternatives rejected: reservoir sampling needs the count first and is not
nested; every-Nth aliases with any ordering a tracker or a bundling tool wrote; length-weighted selection is a metric choice
the viewer has no business making. Being nested means a larger budget only adds streamlines.

**Sampling keeps §5 rule 2.** Rather than a utility worker, the UI thread relays bounded chunks between two workers, each op on
one dataset, the `sphereMap` shape. This introduces the first donated op arguments, because the relay holds nothing afterwards.

**Quantised vertices (18 B/point) rather than `f32`.** 12 B positions would put the 33 M point reference file at 800 MB against
§9.2's 500. `i16` at 0.01 mm is 100× finer than any tracker's step. The design note's 16 B/point had no tangent, which direction
RGB cannot do without.

**A file that cannot be placed is refused**, so a TRK with no usable `vox_to_ras` is an error where nibabel warns and assumes
identity: drawing tracts in the wrong place over someone's anatomy looks like a result. NaN from a sample is neutral and is
excluded from every statistic and scale, so a streamline leaving a field cannot move the window. Sampled names are neutral,
`<source>:<field>:<op>`, with no "recommended" labelling and no stimulation-specific maths.

Capability: `"tractLayerProtocol": 1` in `packages/app/package.json`, read like `sceneApiProtocol`, so a host never sends a
tractogram to a build that cannot show it. Deferred to `docs/ROADMAP.md`: ROI filtering through a loaded label volume, ribbons
and pseudo-tubes, TRX export with sampled fields, VTK and DSI Studio readers, 3D clip planes on tracts.

## 2026-11-05 — What measuring tractograms changed (§6.3.1, §7.4.1)

The first draw took 424 ms per frame over 8 M points in a 2×2 layout on ANGLE/Metal, against 7 ms for a bare `LINE_STRIP` of that
size. Primitive restart was the first suspect and was cleared (7.7 ms, against 4.7 ms for indexed `LINES` and 8.7 ms for
`WEBGL_multi_draw`). `discard` was the second, and commit 0299f62 says it was the cause; **that message is wrong**. That commit also
removed a `flat uint` varying, and isolating each on the same geometry gives: neither 7.3 ms, `discard` alone 7.9 ms, `flat` alone 102.9
ms, both 103.7 ms. So `flat` lives only in the pick variant, whose cost is on demand, and the frame is now 11.9 ms. The 2D slab
writes plane distance to clip-space z, which needs no varying and no extension. Rejected: indexed `LINES`, which would save 3 ms and
cost 4 more bytes per point, the difference at the 25 M cap between fitting §9.2 and not.

A sampled field does not carry a volume's `units`: they are `xyzt_units`, and `(mm)` on FA is wrong.

One point in 348,789 of the reference TRX differs from its producer's stored value (|E·t| 0.0508 against 0.0382). It is 3e-8 in
barycentric weight from a shared face. With `f64` nodes SimNIBS and the producer say one tet, and with this reader's `f32` nodes the
point is in the neighbour. Both tets are right to within the rounding. Widening `Mesh::nodes` to `f64` would double a retained
array that §9.2 budgets to the byte, for a field that is discontinuous across that face anyway, so the residual stands and is
documented.

## 2026-11-05 — What an audit before release changed (§6.3.1)

An independent review of the tract code, run before cutting 0.8.0, found three wrong behaviours the reference comparisons had not reached, because each compared only the case they were built on.

**A label volume was interpolated**, so a point between ids 3 and 42 read 22.5. It now reads the nearest voxel, the rule its display already follows.

**A vector volume's frame was assumed to be world.** That is right for the MRtrix `v1.nii.gz` the references use and wrong for `dtifit`'s `V1`, where |v·t| can read 0 for a perfectly aligned streamline. The file does not record its frame, and guessing from a name is what §6.1 refused for tensors, so the user states it, through the same rule tensors use. The default stays `world`, so a scene without `basis` samples as before.

**A TRX with `offsets` before `header.json` was refused**, against the reader's own claim that zip order is free. trx-python zips in `os.walk` order, so this depends on the filesystem that wrote the file. Offsets now defer like every other entry.

Dropped entries (`dpg/`, `bit`), rounded integers, empty TCK streamlines and a wrong TCK `count` now reach `notes`, which the panel shows, so a file is never read differently from how it looks without saying so.

The first CI run of that work then exposed a fourth, which the goldens had hidden. Building a new LUT unbinds the active texture unit, and the tract pass bound its style table first, so the first frame after a new colormap or scale drew only streamline 0 until something redrew. The goldens had been blessed from that frame, and the pixel assertions missed it because `readCanvasRect` redraws before it reads. A tract test now reads the drawing buffer as it stands.

## 2026-11-06 — Tractography past v1: what is the platform's, what is an extension's, and what is nobody's (§6.3.1, §13.1)

The test for the platform: **would two unrelated tract tools both need it, and can it be stated without saying why?** Reading a format passes, and so does hiding a streamline. "This streamline reaches the thalamus" does not, because it is one analysis among many, with its own recipe, naming and export, and it should be able to change without a Tetravox release. That is the same reasoning that put sEEG contacts in their own repository.

| What | Where | Why |
|---|---|---|
| `.tsf`, `tcksift2` weights, `-out_assignments`, any per-streamline table | core | A migration blocker. A `.tck` carries geometry only, so without this an MRtrix user's data has nowhere to land. Parsing belongs in the worker |
| End-to-end colour | core | `mrview` offers it, and it is one flag on a style table that already exists |
| `scene.tracts`, `keepField` | core | Every selection tool needs them. They name no region |
| ROI include, exclude and endpoint selection | `tetravox.tract-tools` | `tckedit`'s test, made live: a count as you change it, not a file per attempt. A segment that crosses a small region counts, where a point test depends on the step size |
| Connectome from a parcellation | `tetravox.tract-tools` | `tck2connectome`'s matrix is a means to `connectome2tck`'s question: which streamlines are in this edge? Clicking a cell answers it in place |
| Per-streamline mean, min and max | `tetravox.tract-tools` | `tcksample -stat_tck`, and the mean is length-weighted as MRtrix's is |
| Tracking, SIFT, resampling, transforms, density maps | nobody here | Pipeline steps, done better by the tools that own them. A density map is already a volume Tetravox opens |
| 3D node-and-edge graph, along-tract profiles | not yet | Real uses, and both can be built on what is here once someone needs them |

**`.txt` and `.csv` are not claimed by File ▸ Open**, because they are too generic. `.tsf` is. `keepField` sits beside `streamlineFilter` rather than reusing it so an extension's selection cannot take the user's filter away. The fields an extension writes are not saved, for the reason a scene does not carry sampled values: the recipe is the record, and it goes in the scene block. Extending `hostApi: 1` additively means an extension on an older build finds `scene.tracts` undefined, so it checks and names the build it needs.

**No version moved.** At the maintainer's request this sits on top of 0.8.0 without a new version. `[Unreleased]` in the changelog is what the shipped 0.8.0 does not yet contain.

## 2026-11-05 — Analysis reads the file, not the display copy; and a module can write a folder (§6.3.1, §5 rule 11, §13.1)

`tetravox.tract-tools` computes connectomes through `scene.tracts`, which sees only held streamlines. The default budget holds 8 M points and Load full 25 M; `tracks_ifod2_200k.tck` has 32,799,983 (`scripts/refvalues/tract_refvalues.json`), so a matrix silently missed a quarter of the file. Raising the cap does not help, because a 10 M-streamline file is normal and a held copy costs memory and GPU for points nobody needs to draw.

**`scene.tracts.scan` reads the file again, through the same parsers, and hands over each streamline as it closes.** The budget stays what it was. Memory is a chunk's: on the real file the wasm heap went from 9 to 48 MiB (budget 100,000) and did not move at all at the default budget, over 394 MB (`packages/wasm/e2e/scan.spec.ts`). Alternatives rejected: scanning `Tractogram`-style into a new handle (the memory is the problem), and a worker-side analysis API (the platform would learn what a connectome is, which the 2026-11-06 entry said it will not).

**Pulled, not pushed**, so `onChunk`'s promise is backpressure with no flow-control protocol, and other ops on the worker run between chunks with no scheduler. It follows that **a scan is the one cancellation that is not `worker.terminate()`**: that would kill the dataset the scan runs beside. No abort flag is needed either, because nothing is in flight between calls, so the rule that there is nothing to poll still holds.

**`dpv/` on a TRX rejects, and `dps/` does not.** A TRX keeps its arrays in separate zip members read forward. Per-streamline arrays are small enough to hold for a session (40 MB per field at 10 M streamlines), and positions then stream with nothing buffered. Per-point arrays are as long as the positions, so keeping them in step needs one more forward stream per field, with zip walking. A `.tsf` needs the same second stream and was cheap, because it has no container, so it is delivered in step. `dpv/` was not worth the second zip reader until someone needs it; a rejection by name is honest, and silently missing it would not be. What makes a requested field "deliverable" is that it covers every streamline, so a sampled or `setStreamlineField` field rejects too.

**A changed file fails at the end**, on the fingerprint: a cheap sample of the bytes, checked once they have all gone by. So a consumer's numbers are only good when the promise resolves, and the API says so. Refusing up front would need a read of the whole file first.

**`host.files.chooseFolder`.** An export of a matrix, node table and `.tck`s is a folder, and today's channels mean a save sheet per file with text ≤ 8 MiB or `.png`/`.pdf` ≤ 32 MiB. A new channel rather than widening those, because the caps are what keep them figure and table channels. Extensions come from the manifest, on a new `directory: true` writer (absent, it is a Save sheet as before), so the consent sheet discloses them; a fixed list of `.part` and double-click-runs extensions is refused whatever is declared, since `moduleSaveDialog`'s finding about an undisclosed `.command` applies here too. Each guard is driven red by a mutation of `module-io.ts` in `module-folder.test.ts`.

## 2026-11-05 — One line per layer, one tab at a time, and a centre surface for extensions (§8, §13.3, §13.10)

The maintainer liked the views and not the menus around them: with an atlas open, one table pushed every other layer out of reach, and an extension shared a column with the cursor, the header and a 55 % cap. They chose Layout B from a clickable mock.

**The left panel lists layers and edits one.** Only the active layer has a body, so per-row disclosure, collapse-all and the row's ←/→ binding had nothing left to do and are removed; ←/→ is the cursor nudge everywhere. `collapsedLayers` was never written to a scene or to prefs, so nothing on disk mentions it. An editor's local state (a search, an open section) now resets when another layer is chosen, the cost of not mounting every editor at once. Load cards moved below the details, so a load cannot move a row. A success leaves no card, and the `done` state is gone with it.

**This reverses 2026-08-30's "not a tab"**, whose reason was that a tab hides the Cursor block when it matters. That held for a contact editor and fails for anything larger. A module wanting the read-out beside it can show `scene.probe` itself or pop out, and sEEG declares no tabs and keeps working, one tab away from Inspect.

**Core owns the row** and the extension only reads which tab is chosen, because two rows or a module-drawn Inspect would each be a way to lose the cursor. The panel stays mounted behind Inspect, which is why a tab switch is not a re-render question at all. `panelTab()` stays on the last declared tab under Inspect: an extension drives its centre panel from it, and Inspect hides that panel anyway.

**A separate docked width** (`rightModuleWidth`, 400 px) rather than a raised default: raising `rightPanelWidth` would widen every existing user's panel with nothing in it, and writing the module's width over theirs would clobber it. The limit stays 640 px, since 400 was already inside it. A saved width above 400 px carries over.

**The centre panel shares a flex row with the grid** and hides below 640 px of region (a window near 1,330 px with default sidebars) rather than squeezing either side under 320 px. A centre panel that vanishes is a known roughness; the rule that it may not hold the only path to anything is what makes it safe. A floating or tabbed centre was rejected for the same reasons as §13.3's palette.

**`tetravox.tabs` is a second compiled-in fixture**, hidden like `hello`, because `hello` must stay the module with no tabs. It adds one generated line to `docs/AUTOMATION.md` §2.7. A manifest with `panelTabs` is refused by an older core's unknown-key rule, so an extension that declares them needs this build; it should say so in its catalogue entry.

The four `host.ui` members are additive at `hostApi: 1`, wired by `activateModule` and refusing in a build without them, like `tool` and `files`. Evidence: `packages/app/e2e/panel-tabs.spec.ts`, `packages/app/e2e/layer-details.spec.ts`, `hostImpl.test.ts`'s `panel tabs and the centre surface`, `manifest-schema.test.ts`.

## 2026-11-05 — An extension can open an ROI file and attach a weights file (§13.1)

`tetravox.tract-tools` filters by an ROI file and takes `tcksift2` weights from the panel. `sampleVolume` needs a volume in the scene, and `files.readText` caps at 1 MiB against 2.5 MiB of real weights, so neither was reachable without asking the user to leave the panel. **`scene.openFile` and `scene.tracts.attachFile`** are the app's own routes (`engine.addDataset`, `engine.attachTractFile`) behind the same path allow-list, and they reject rather than toast so the panel can say what went wrong next to the control. Rejected: raising `readText`'s cap, which would put bytes on the UI thread and still not make a mask readable; and a module reader that parses NIfTI itself. Additive at `hostApi: 1`; absent, each rejects. Evidence: `hostImpl.test.ts` for the wiring, and the Tract tools e2e for both through the real app.

## 2026-11-06 — FreeSurfer names by default, behind a safety test (§7.6)

The maintainer asked that a FreeSurfer-numbered atlas with no lookup file show real names everywhere by default. **This reverses the explicit-button stance of the tract-tools extension (`Use FreeSurfer names`, 2026-11-05)**, at the maintainer's request; the reason for the button, that a custom atlas may reuse small ids and a wrong name on a brain region is worse than a number, is carried by a guard instead. Names are assumed only when every nonzero id is in the built-in table, the ids hold at least two left/right pairs or cortical ids on both sides, and they are not contiguous 1..N; the Regions section always says so and offers Use numbers and Load names…. It lives in `volumeDatasetFromMeta`, so every reader of `VolumeDataset.labelTable` benefits with no change, and a dataset that fails the test is exactly what it was. `labelNames.test.ts` runs the real aseg's 32 ids (`scripts/refvalues/label_ids_refvalues.json`, nibabel), a mask, the real 3-tissue dseg, SimNIBS tissues, 1..100, 1..400 and 1..116. The 163 names and their colours moved from the extension with their generator, `scripts/reference/fs_names.py`: 128 comparisons against MRtrix `fs_default.txt` and SimNIBS `labeling_LUT.txt`, 0 mismatches. Rejected: asking on open (a dialog on every aseg), matching on the file name (`aseg` is a convention, not a fact), a guard of "all ids in the table" alone (a mask and every 1..N atlas under 86 pass it).

`Load names…` is `Engine.attachLabelNames` over a new worker op, `parseLut`, because the §7.6 parser is the worker's and a lookup file's bytes stay off the UI thread (§5). `VolumeLayer.labelNames: 'numbers'` is a layer field because layers are what a scene serialises. Found on the way: FreeSurfer's fourth LUT column is 0 on 1465 of the real table's 1475 rows and was read as alpha, so a FreeSurfer lookup file drew nothing. `volumeLabelTable` reads a mostly-zero column as inverted; the wire and the Rust parser keep the file's bytes, which `crates/tvx-wasm/tests/lut.rs` pins.

## 2026-11-06 — One flat section style, the centre panel on the right, Inspect in the toolbar (§8, §13.3)

The maintainer tried the build and found the left panel heavy, the matrix on the wrong side, and Inspect reading as the add-on's. **`Section` is the one header in every editor**, flat, primary open and secondary folded, fold state per kind of layer for the session (a module-level map, not the store: it is not scene state and nothing else reads it). The `R8UI` line became the Sampling select's `title`; a float volume's forced-nearest warning stays visible because it is news. Rejected: a theme rewrite (out of scope), `display: none` for the per-region opacity (it would leave the tab order, so a keyboard could not reach it).

**The empty box in a region row** was the swatch of a label with no table entry: `color: null`, by a rule that a guess would disagree with the pane. `fallbackLabelColor` has been exported for exactly this since §7.6's palette existed, so the row now uses it and the picker works there too.

**The centre panel moved right of the views**, so the eye goes views, matrix, panel. Nothing in the panes changes, because the grid learns its size from the same `ResizeObserver`. **Inspect is a toolbar toggle shown while a module is docked** and no longer a tab. `inspectTabSelected`, `showInspectTab` and `showDockedModule` stay; the id stays reserved. No keyboard shortcut: the core map is offered every key before a module, so a letter here would take it from every module that declares one.

## 2026-11-06 — No centre panel: an extension's visuals live in the right panel (§13.3)

The maintainer tried the matrix right of the views and asked for it to be part of the right-hand menu, not another windowed area. **`host.ui.setCenterPanel`, `ModuleCenter` and `centerShare` are gone**, before any release carried them; the entries above record why they existed, and this one reverses them. `tetravox.tract-tools` was the only consumer, and an unused `hostApi` member would be a promise to keep. The panel already widens to 640 px and an extension can still take its own window, so nothing lost a home. A saved `centerShare` is ignored like any key this build no longer has. The 320 px the views keep from a wide panel stays, as `MIN_VIEWS_PX`. Evidence: `packages/app/e2e/panel-tabs.spec.ts`, and `tract-tools`'s `e2e/tract-tools.spec.ts` pinning the matrix inside the panel at the default width with every aseg name drawn.

## 2026-11-06 — The left panel goes back; one layer at a time is a setting (§8)

The maintainer asked for less than the redesign delivered: the one-line rows, details pane, flat `Section`s, folds per kind, hover-only opacity, rounded number fields, Background-last, generated swatches and self-dismissing load cards are **reverted to the panel of the last commit**, which reverses the left-panel parts of the two entries above. What they liked was one layer open at a time, so that is **`oneLayerOpen`, off by default**, in Settings ▸ Appearance and persisted with the panel prefs in `localStorage` like the sidebars, because it is chrome for this machine. It is derived in `isLayerCollapsed`, never written into `collapsedLayers`, so turning it off gives back what was open. The default names and the line saying where they came from stay: they were asked for. The right panel's tabs, Inspect toggle and closed header stay. Evidence: `store/collapse.test.ts`, `packages/app/e2e/layer-collapse.spec.ts`, `packages/app/e2e/label-names.spec.ts`.

## 2026-11-06 — Windows builds stay unsigned, and an installed copy needs one manual install (§12.4)

The release workflow handed the Apple certificate to every leg, so electron-builder signed the Windows build with it and wrote its name to `publisherName`. electron-updater then demanded a signature Windows can never validate, so no Windows copy has ever updated itself. **`scripts/electron-builder.sh` now withholds the certificate from Windows**, and the verify job refuses to publish a Windows zip that names a publisher. Buying a Windows certificate was rejected again for §4's reason, and it would not rescue installed copies, whose config names Apple's identity. Those copies need one manual install, which the release notes say. An update's integrity on Windows rests on the sha512 in `latest.yml`, read over HTTPS from the pinned repository; the signature check removed here never passed.

## 2026-12-11 — An iso drag shows the last finished surface, and frees what it replaces (§4.4)

The maintainer asked that the **3D surface** Iso slider never crash and update the view as fast as possible. Measured first, on `m2m_ernie/T1.nii.gz` (ANGLE/Metal, `volume-iso3d-realdata.spec.ts`, 60 updates in 2 s): **all 60 steps of a drag drew an empty 3D pane** `[MEAS]`, because the runtime returned no draw item while the new level was building and a build takes longer than one step. Nothing crashed (`volume-iso3d-stress.spec.ts`: 200 updates through ±∞, NaN, 0, below min and above max, with the switch, colour, opacity, visibility and a label volume changing mid-build). But every level that finished stayed in the `GpuStore` until the dataset closed: 152 live GL buffers after the drag against 5 for one surface, and 50 after removing the layer against 2 before it `[MEAS]`.

**The runtime now draws its last finished level until the next lands, and keeps one.** The key carries the layer id so each runtime owns its entries, and the engine frees a removed layer's by prefix. After: 0 empty steps out of 60, 11 buffers after the drag (one surface plus the hidden label volume's two), 2 after removal `[MEAS]`. A level that lands after the drag returned to the one on screen is dropped rather than drawn over it.

Rejected: keeping every level as a cache, which is what made revisiting a level free and is the leak; and a coarser preview build while dragging. A full T1 build is 0.82–0.90 s in wasm after the sweep fix below `[MEAS]` (`node` over `packages/wasm/pkg`, warm), so a preview would feel more live, but it needs a stride argument on a frozen §6.3/§6.4/§6.5.2 signature and a policy for when to refine. It is the next step if the drag still feels slow on the last surface showing. A hidden region keeps its surface on purpose: re-showing all nine `final_tissues` regions would otherwise be ~6 s of builds (`volume_marching_cubes_label`, 251–1510 ms each `[MEAS]`). The cost of the change is that a drag back to an earlier level rebuilds it.

The sweep fix: marching cubes computed world positions for all eight corners of every cell before rejecting it; it now does so only for cells the level crosses. Output is byte-identical. On T1 at p95 (3,012,296 triangles) wasm went from 1020–1100 ms to 820–900 ms per build `[MEAS]`. Two further candidates were measured and dropped (weld by pair sort: ~8 % native at twice the weld's memory; a fixed array instead of the per-tet `Vec`: no change in wasm).

## 2026-12-11 — A 3D click sets the cursor, isosurfaces are pickable, and the 3D marker has no switch of its own (§7.2.3, §7.5)

The maintainer asked that a click in the 3D view lock the slices to the clicked position, and that the crosshair "potentially" be locked between the slices and the 3D render. Two gaps, found by reading and then by test: §7.5 bound the cursor to a **double-click**, and §7.2.3 kept isosurfaces out of the pick target, so a click on the surface a volume shows in 3D — the very thing in the maintainer's screenshot — placed nothing.

**A single left click now picks**, recognised in the pure gesture machine as a press released within 4 device px (`CLICK_SLOP_PX`). Past that it is an orbit and nothing jumps; `space` is excluded as R3's pan modifier, and the cube, measure mode, the point tool and the gizmo keep the click first. Double-click is kept, as two clicks plus one. Rejected: a modifier-click (undiscoverable, and `⌘`/`Ctrl` and `Shift` are already bound), and a pick on every press (a drag would jump the slices before it orbited).

**Isosurfaces pick with element id 0.** The old reason was that a surface has no element identity to report; the answer is to report none rather than leave the surface unclickable. A volume's `iso3d` surface reports the volume layer, with `kindBit` 1 so the hit is told apart from that volume's slice quad, and `elementKind: 'tri'`. `PickResult` is unchanged in shape; its doc comment in `api.ts` and §4.7 now say a volume layer can answer `'tri'`. A hit is at the nearest surface along the ray, depth-tested against slices and meshes like everything else.

**The 3D marker already existed** (R1's `drawCrosshair3D`: a cross at the cursor's projection, in the overlay pass, following `Annotations.crosshair`), and the slice→3D direction was already pinned by `pointer.spec.ts`. So "locked" needed the 3D→slice direction, which the click supplies, and "potentially" is the existing `c` switch. **No new scene field**: an independent 3D switch would be an additive change to frozen §4.5 `Annotations`, the ViewSpec, the job schema and the app for a need nobody stated, and no golden or `--job` output changes without it, because nothing that is drawn changes. Rejected for now: three world-axis lines through the cursor, which would move every 3D golden with the crosshair on.

Evidence: `test/e2e/cursor-3d-pick.spec.ts` (a click 30, 20 px off-centre on a radius-12 sphere lands within 0.01 mm in-plane and 0.5 mm in depth of the analytic point, the volume there reads 12 ± 0.5, the marker is the blended crosshair colour at the click and follows a cursor set elsewhere, and a drag or a miss changes nothing), `input/gestures.test.ts`, `layers/iso.test.ts`, `layers/iso3d.test.ts`.

## 2026-12-11 — Marching cubes stops at 2²⁴ triangles and welds through the edge; no preview build (§6.3, §4.4)

The maintainer dragged a CT's **3D surface** Iso slider to −890.8 HU (512 × 512 × 282 int16, −3024 … 3071) and got "The loader crashed — unreachable", a progress row stuck at "building 0%", and the stale surface. Reproduced in `node` over `packages/wasm/pkg` on the same file `[MEAS]`; a build with names kept (`cargo build --target wasm32-unknown-unknown` + `wasm-bindgen --keep-debug`) gives the stack: `slice_tet` → `RawVec::grow_one` → `alloc::raw_vec::capacity_overflow` → panic → `__rust_abort`. The soup of `([f32; 3], u64)` (24 bytes per corner, 72 per triangle) asked for more than wasm32's `isize::MAX` (2 GiB) in one allocation. The level was not unlucky: a CT's noise makes **29 of 81 levels between −1100 and −300 HU** exceed 16.7 M triangles, and the worst, −990 HU, is 99.2 M `[MEAS]`. Even the skin at −400 HU took 48 s and grew the worker's heap to 3.3 GB `[MEAS]`.

The trap poisoned the worker (§5 rule 8), so every later op of that dataset failed; and `IsoLayerRuntime` re-asked the dead client every frame (an immediate `cancelled`), which kept `pending` at 1 — the stuck row.

**What changed.** (1) A surface stops at 2²⁴ triangles and returns `Error::Unsupported`, which the client does not treat as poison; the engine reports it once, in words, and keeps the last surface. (2) The weld no longer builds a soup: each cut edge's vertex is remembered by its lower voxel and direction for the two z-planes in play, so triangles go straight into the output arrays. Same triangles, order, positions and normals bit for bit; vertex numbering changes (first use instead of key order), so the indexed buffers are not byte-identical to before — nothing pinned them. (3) Samples are read a z-plane at a time with one dtype match, and a cell is rejected on per-sample comparison bits. (4) A refused or dead build never leaves `pending` set.

**Numbers** `[MEAS]`, wasm in `node` over `packages/wasm/pkg`, first build in a fresh process, before → after: CT −400 HU (12.6 M triangles) 10.0 s (48.4 s in the first reproduction) → 1.34 s, heap 3.3 GB → 1.03 GB; CT 300 HU (14.7 M) 10.9 s → 1.51 s; CT −3000 HU (5.2 M) 6.3 s → 0.85 s; CT −990 HU trap → refused in 0.95 s, module alive; ernie's T1 at p95 (3.0 M) 0.83 s → 0.21 s warm, heap 791 → 247 MB. In the browser (ANGLE/Metal, `volume-iso3d-ct.spec.ts`), from `updateLayer` to drawn: −400 1.0 s, 300 1.1 s, −3000 0.6 s, refused −990 0.7 s; a 90-step drag over the whole range settles 0.33 s after release; the CT worker's heap stayed at 937 MB.

**Rejected.** A coarse preview build while dragging: with builds at 0.6–1.1 s on a 74 M-voxel CT and latest-wins coalescing, the cost is a stride argument on frozen §6.3/§6.4/§6.5.2 signatures and a refine policy, for a drag that already shows the last surface; revisit if a larger volume makes a build several seconds. A higher cap: 2²⁵ would build more of a CT's noise levels, but a 33 M-triangle surface is ~1 GB in the worker, again in the renderer, and on the GPU, for a picture of noise. Building a refused level at a coarser stride automatically: a fallback the user cannot see is a surface that silently means something else; it is the better next step than raising the cap if refusals turn out to be common on clean data. **Superseded in part 2026-12-12** for a volume's own Surface: refusals were common on clean data, and the coarser surface is now built and named in its editor (entry below).

## 2026-12-12 — The 3D crosshair is the 2D crosshair, and a 3D click centres the slice panes (§7.5)

The maintainer, after using the 3D click: "i want the '+' sign to be bigger like on the 2d slices" and "i want the 2d slices to move to the location that was clicked on the 3d point but also center in the windows".

**The 3D marker is now two pane-spanning rules through the cursor's projection**, the same thickness and colour as a slice pane's. This reverses the 2026-08-27 entry ("a short cross rather than the 2D pane's full-span rules"): its reasons — rules that float in space, and cross the orientation letters — are still true, and the maintainer weighed them against a cursor that reads the same in every pane and chose the latter. `drawCrosshair3D` now delegates to `drawCrosshair`. A projection off the pane is drawn as nothing, where a ±14 px cross off the pane used to be clipped away; pane-spanning rules from an off-pane point would mark a place the cursor is not. Rejected: an option for the old cross — the maintainer asked for one look.

**A 3D click or double-click pans every slice pane so the cursor is at its centre**, zoom unchanged. The cursor moved only on the slice planes' along-normal axes before, so at 0.35 mm/px a clicked point could land off-pane. The pan lives in `Engine.pickToCursor` — the pointer layer's path — and not in `setCursorFromPick`, which extensions and jobs call: they keep the behaviour they were written against, so absent-reproduces-previous holds for the frozen facade and no contract signature changes. It is a gesture pan (`#moveCamera`): the panes repaint and the `ZOOM` reference stays where it was. R3 stands: a click, drag, arrow or wheel in a slice pane still moves the crosshair, not the image. No existing recentre path was found to reuse (the sEEG extension's contact navigation sets the cursor only).

Evidence: `test/e2e/cursor-3d-pick.spec.ts` on both legs — the 3D rule is the blended crosshair colour 10 px from the 3D pane's left edge and bottom; after a click with the slice panes pre-panned and zoomed to 0.35 mm/px (axial off-pane), each pane's crosshair rules are read back at the pane centre within 1 px, `mmPerPx` is unchanged, and a later click in the axial pane changes no camera. `view/plane-anchor.test.ts`: `centredOnCursor` puts the cursor at the pane centre through the independent `worldToPane`, in all four modes (one oblique) and both conventions.

## 2026-12-12 — A 3D click pans a slice pane only when the point is out of its frame (§7.5; corrects the entry above)

The maintainer, after trying the always-centre pan from the entry above: "when clicking on the 3d, it should not center the position in the 2d panes, instead it should just make sure it is in frame and move the cursor to it. if it is in frame, do not move the scan, if it is not, just center the scan in the frame in a way that shows the position. refer to how CURRY does it." This replaces that entry's "pans every slice pane so the cursor is at its centre"; the rest of it (gesture path only, `setCursorFromPick` unchanged, R3, the crosshair) stands.

**Per slice pane, independently**: if the new cursor projects at least 24 CSS px (`IN_FRAME_MARGIN_CSS_PX`, multiplied by the DPR) inside the pane's edges under its current pan, that pane does not move; otherwise it is centred on the cursor exactly as before, zoom unchanged. The margin is the one judgement call: a point 1 px inside the edge is visible but sits under the border or an orientation letter, so the band counts as out of frame. A fixed CSS size rather than a fraction of the pane keeps the band the same physical width on every display; 24 px is a judgement `[CHOICE]`, not a measurement. A slice view not in the layout is not touched. Rejected: a user option (not asked for); a fraction of the pane's shorter side (a large pane would re-centre a point a centimetre in from its edge); panning only enough to bring the point inside the margin (the maintainer said "center"). CURRY (Compumedics Neuroscan) is the maintainer's cited reference; its exact behaviour was not checked, and this rule is not claimed to match it beyond that citation.

Evidence: `view/plane-anchor.test.ts` — `cursorInFrame` is true with the cursor exactly at the margin line and false a hair beyond it, on all four edges, in axial, coronal, sagittal and an oblique, both conventions, and a 0 px margin is the bare pane. `test/e2e/cursor-3d-pick.spec.ts` on both legs: a click on a point in frame in every pane leaves every slice camera unchanged, with the axial crosshair where the unchanged camera puts the cursor (it failed against the always-centre code: "no slice camera moved"); with the axial pane pre-panned so the point is off-pane, that pane is centred within 1 px while coronal and sagittal, where it is in frame, keep their cameras, zoom stays 0.35 mm/px, and a later axial click pans nothing.

## 2026-12-12 — Annotation tools live behind one Annotate menu; the armed tool is one value (§7.5, §8)

An arrow, a freehand pen and a lasso are coming. **The toolbar's `Measure` button is now an `Annotate ▾` menu** whose rows are the tools (today only `Distance / angle`, `M`), so adding a tool adds a row and never a centre control: the cluster fills its row at 1440×900 and already wraps to two at the 960×600 floor (the toolbar measured 41 px at 1440×900 and 73 px at 960×600 both on `e8d967c` and with the menu, idle and armed), and a fourth tool button would grow the header, the canvas-resize class §13.3 pins. While a tool is armed the trigger names it. **The engine's armed state is single-valued** (`TetravoxEngine.#armed`), replacing a `#measureMode` flag and a `#pointTool` slot that each disarmed the other by hand; arming displaces whatever is armed in `#arm`, so a new tool is one more case there. Behaviour is unchanged: same `#onDown` precedence, same keys, same `cleared` reasons, and the §4.7 facade is untouched. Rejected: a facade `setTool`/`tool` member (nothing needs it until a second core tool exists, and the measure members already work); folding `pointer.ts`'s branches into one dispatcher (each branch has its own return protocol, and that file is mid-edit on another branch). Evidence: `packages/app/e2e/measure.spec.ts` (menu, keyboard, row counts idle and armed at both sizes), `packages/engine/test/e2e/points-tool.spec.ts` (`at most one click-consuming mode is armed`).

## 2026-12-12 — CT window presets are typed in Hounsfield units (§8)

A CT is read through fixed windows (Brain 80/40, Subdural 200/75, Stroke 40/40, Soft tissue 400/40, Bone 2800/600, as width/level), and a percentile of the data cannot reproduce one. These five are therefore the one place absolute numbers are typed rather than derived from `Stats`, because an HU window is absolute by definition; `automation/presets.ts` keeps deriving its numbers. They are shown only when the data minimum is ≤ −500, the signature of air in a CT, so an MRI or a CT cropped to tissue sees today's three presets. NIfTI values are already physical (§4.2), so no unit handling is added. A `W L` readout shows on every non-label volume, so a right-drag window is legible in the same terms. Evidence: `panels/histogram/presets.test.ts`, `packages/app/e2e/props-volume.spec.ts`.

## 2026-12-12 — Compare is two dedicated slice views beside `slices`, saved behind a 2×2 (§4.5, §4.6, §4.7, §7.2.3, §8)

The maintainer asked for a fourth layout: two panes side by side, each with its own orientation and content (a sagittal CT beside a coronal MRI), a strip of layer thumbnails fed by drag (Shift adds) and by keys, the scene cursor still shared. **The panes are two `SliceView`s, `compare-a` and `compare-b`, in a new optional `Scene.compare`, created by `setLayout({kind: 'compare'})` the first time a layout names them;** each pane's content is the existing `layerVisibility`, which the renderer already honoured and nothing set. They are kept out of `slices` because three things read `slices` as "the three canonical planes": the app's `layoutCells` takes the first three by mode (`reducers.test.ts` pins that a fourth entry pushes sagittal out of 2×2), the 3D view draws a plane per entry, and so does every older build. **The file writes `layout` as the canonical `'2x2'` and `compare: {panes, active}` beside it**, because a build predating Compare white-screens on an unknown `LayoutKind` (`layoutGrid` returns `undefined` and the grid's render throws); such a build now opens the scene as a 2×2 and drops `compare` if it re-saves. **Picking now honours a pane's `layerVisibility`** (`collectPickItems`, and `contourAtScreen`), since a Compare pane answered with the layer on top that it hides; no shipped UI set `layerVisibility` before, so no existing pick changes. **Thumbnails are `Engine.layerThumbnail`**, the screenshot technique (resize, draw, read and restore every override inside one task) with one layer visible, cached by the app on the layer object's identity — every `updateLayer` replaces it — and requested only in Compare. `setSliceMode` moved from the concrete engine onto the facade because the pane header needs it and the preset normals are engine geometry. Compare is a toolbar button and not part of `x`'s cycle, so `x` behaves as before. Rejected: panes inside `slices` with filtering at every reader (five readers today, and the old-build problem stays); an off-screen framebuffer for thumbnails (a second render target through every pass, for 96×64 px); a 3D Compare pane (one `View3D` and one 3D camera in the model; a second is not cheap); writing `layout: 'compare'` as-is (older builds fail to render). Evidence: `packages/engine/test/e2e/compare.spec.ts` (analytic pixels per pane on both legs, per-pane pick, thumbnail centre pixels, scene round trip through `Engine.load`, golden `compare-two-panes`), `scene/serialize.test.ts`, `view/layout.test.ts`, `lib/reducers.test.ts`, `store/controller*.test.ts`, `main/job.test.ts`, `packages/app/e2e/compare.spec.ts` (drag, Shift-drag, keys, header, thumbnail refresh, a `--job`).

## 2026-12-12 — A scalar volume can be raycast in 3D as a MIP; values are the slice's (§4.4, §7.2, §7.3.1)

**What.** `VolumeLayer.raycast?: { mode: 'mip' }`, additive; absent draws nothing new, so no scene or golden changes. A new pass, `render/passes/raycast.ts`, runs in 3D panes after every geometry pass and before the overlay: one full-pane triangle per raycast layer, depth test off, `SRC_ALPHA, ONE_MINUS_SRC_ALPHA`. Each fragment unprojects its own near→far ray and clips it to the volume's box in texture space; the step is half the smallest voxel, capped at 1024 samples. The program is fed by `bindSliceSampling`, and the gate is `VALUE_GATE` with `discard` rewritten to `return false`, so the texture filter, ladder decode, `clearBackground`, threshold and LUT are the slice's own: the MIP is the largest value **the gate passes**, then `LUT(max)`. The panel offers **Render 3D: Off / MIP** beside the 3D surface, for scalar, non-RGB, non-tensor volumes only.

**Why this shape.** The 3D picture must read in the same colours, window and threshold as the slices, and the cheapest way to make that true is to share the uniforms and chunks rather than restate them. A full-pane triangle rather than the box's back faces: the visible face set flips with a mirrored affine (qfac −1, radiological LAS headers are common), the eye can be inside the box, and the miss cost of a pane pixel outside the box is one slab test. Texture-space clipping because an affine maps a segment to a segment with the same parameter, so an oblique affine needs no special case.

**Rejected.** A separate opacity/brightness MIP knob (nothing asked for it; the layer's opacity applies). Maximum of `|v|` in signed volumes (the slice's LUT is over `v`; documented in §7.3.1). Jittered ray starts (they would make the analytic tests statistical and the step is already half a voxel). Depth testing against meshes in this step — stated as a §7.2 limit and taken up separately. Offering raycast for label volumes (needs a different compositing rule; out of scope).

**Numbers.** Orbit with a MIP of ernie's T1 (256 × 256 × 208) filling a 1536² pane on the M2 Max: 4.8 ms median, 5.5 ms worst, against 0.4 ms for the empty pane `[MEAS]`, `volume-raycast-realdata.spec.ts`; §9.1 row 24's bar is 8 ms.

Evidence: `test/e2e/volume-raycast.spec.ts` on both legs (constant column exactly `LUT(100.5)`, layered column `LUT(127.5)` and neither its first nor last value, background outside and over cleared zeros, on R16, R32F and R8; width; absent and label draw nothing; golden), `render/raycast-math.test.ts`, `scene/roundtrip.test.ts`, `packages/app/e2e/props-volume.spec.ts`. Fixture `testdata/raycast_box{,_fine}.nii.gz`, generated by `scripts/gen-fixtures.py`; its manifest block is nibabel's read-back. This machine's generator run also rewrote `lh.fixture.surf` (a dated header line) and the mesh records (no meshio here); those were left as committed and only the raycast additions merged.

## 2026-12-12 — Volume raycast composite, and rays that end at opaque geometry (§7.3.1, §7.2)

**Decision.** `VolumeRaycast.mode` gains `'composite'` and an optional `opacity: { lo, hi, max }` ramp in physical units (§4.4, additive: absent `raycast` is still not drawn, absent `opacity` is a default derived from the window at draw time). Composite is front to back and premultiplied, colour from the layer's LUT, opacity from the ramp, `max` defined per **millimetre** and each step's alpha corrected to `1 − (1 − ramp)^Δmm`, stopping at `A ≥ 0.99`. For MIP and composite alike the raycast pass first blits the pane's depth into a single-sample `DEPTH24_STENCIL8` texture and ends each ray at the world point that depth unprojects to.

**Why this shape.** A separate ramp rather than the LUT's alpha: the window is tuned for the slices, and making it double as an opacity transfer function would turn a contrast tweak into fog or a solid block. Per-millimetre opacity because a per-sample alpha changes the picture whenever the step does (a finer volume, a longer diagonal hitting the 1024-sample cap); with the correction, `L` mm of material is `1 − exp(−σL)` at any step, which is also what makes it testable at two voxel sizes. The default (a quarter of the way up the window to its top, 0.1/mm) is computed rather than stored so it follows the window until the user edits the ramp; the panel's first edit writes the whole ramp. Depth by blit, after pass 2, inside the raycast pass: it needs no change to the pass order or to `mesh.run`/`derived.run`, and pass 2 writes no depth, so the copy is exactly the opaque geometry.

**Rejected.** Using the LUT alpha as opacity (above). Per-sample opacity without correction (step-dependent). Splitting pass 2 to interleave the raycast between opaque and translucent geometry, or depth-peeling the translucent meshes: a translucent mesh in front of the volume is composited under it instead, stated in §7.2. A `DEPTH_COMPONENT24` copy target chosen from `DEPTH_BITS`/`STENCIL_BITS`: the canvas reports 24/0, yet the blit is `INVALID_OPERATION` on SwiftShader and ANGLE/Metal with and without MSAA, because Chromium backs the default framebuffer with packed depth-stencil `[MEAS]`; `DEPTH24_STENCIL8` passes on all four, and the depth test asserts the frame raises no GL error. Reduced resolution while orbiting: composite measured within budget (below), so it would be a second target and an upsample for nothing. Shading (gradient lighting): out of scope, the colour is the LUT's.

**Numbers.** Orbit of ernie's T1 (256 × 256 × 208) at a 1536² pane on the M2 Max, three runs `[MEAS]`: empty 0.5 ms; MIP with the depth copy 5.0–5.3 ms median (5.9–6.1 worst); composite with the default ramp 5.8–6.0 ms median (6.2–7.4 worst). §9.1 row 24's bar is 8 ms.

Evidence: `test/e2e/volume-raycast.spec.ts` on both legs (composite `c·α + bg·(1 − α)`, `α = 1 − exp(−σL)`, on `raycast_box` and `raycast_box_fine` and on R16/R32F/R8; an opaque point 4 mm inside each column ends MIP and composite there, with and without MSAA; golden `volume-raycast-composite`), `render/raycast-math.test.ts` (ramp and correction against the closed form at three steps), `volume-raycast-realdata.spec.ts` (T1 composite greys, timing), `packages/app/e2e/props-volume.spec.ts` (Opacity row). The manifest's `raycast` columns gain `topFaceWorldZ` (nibabel read-back); as before only the raycast block was merged from this machine's generator run.

## 2026-12-12 — Arrow, pen and lasso are scene `marks`, drawn by dragging in a 2D pane (§4.5–§4.7, §7.2, §7.5, §8)

The Annotate menu gains **Arrow + label** (`w`), **Pen** (`b`) and **Lasso** (`l`). **A mark is a new `Scene.marks` list** (`annotations` already names the chrome toggles) of world-RAS points plus the drawing plane's unit `normal`, saved as an optional `ViewSpec.marks` that `serialize()` writes only when non-empty — so every existing scene saves unchanged, absent loads as none, and an older build opens a scene with marks without them (and drops them on re-save). Keeping the normal is what lets a 2D pane show a mark only on its own plane (parallel normals plus the measurements' 0.5 mm slab), and lets the lasso's area be the shoelace sum in that plane's 2D coordinates. Drawing is a new `'stroke'` gesture behind `pointToolTakesPress`'s gate, 2D panes only; strokes are thinned at 2 CSS px while drawing and decimated on release by Ramer–Douglas–Peucker at 1 CSS px, the tolerance doubled until ≤ 400 points `[authored]`. The arrow is press-drag-release, chosen over two clicks because it is one gesture like the pen's and testable with one drag; its label is a DOM field the app owns (`arrowLabel` event → `commitArrow` / `cancelMark`), and the field accepts only the bitmap font's charset, which grew `? ! < > = % # '` as appended cells. Keys `w`, `b`, `l` were unbound in `keymap.ts` and are outside §13.5's pool. "Clear all…" deletes marks **and** measurements, since the menu holds both, after the app's confirm dialog. Rejected: a voxel mask for the lasso (the maintainer asked for a vector outline); undo (the app has no core undo stack, only extensions keep one — a mark is deleted by its panel row); a colour picker (one theme colour per kind, the panes being dark in both themes). Evidence: `packages/engine/test/e2e/marks.spec.ts` (pixels on and one slice off, area label vs `300·240·mmPerPx²`, decoded arrow label, golden `scene-marks`), `packages/engine/src/derived/marks.test.ts`, `packages/engine/test/unit/font.test.ts`, `packages/engine/src/scene/roundtrip.test.ts`, `packages/app/e2e/annotate-tools.spec.ts`.

## 2026-12-12 — Thick-slab projection in the slice panes: a shader variant, 64 taps, the probe stays the centre voxel (§4.4, §7.3, §8, §9.1)

A scalar volume layer can be drawn in the 2D panes as a MIP, MinIP or mean slab (`VolumeLayer.slab`, additive; absent is the plain slice). **It is a third variant key of the slice program, not a uniform that reduces to one tap**: with `SLAB` undefined the preprocessed source is the plain slice's, and `ProgramVariants` keys that program exactly as before, so the claim "no golden moves" is structural rather than a numeric argument about a loop of one. Rejected: a tap-count uniform on the one program (it puts a loop and a `textureLod` into every plain slice and makes "absent reproduces the previous behaviour" a property of the compiler's optimiser).

**All decisions are on the CPU** (`render/passes/slab.ts`), from the plane's own world normal: voxel size along it `1 / |M⁻¹ n|`, outer taps exactly at ±T/2, `ceil(T / voxel) + 1` taps, so neighbours are at most one voxel apart on any oblique plane and the ramp test's max / min / mean are exact. Rejected: taking the normal from `dFdx`/`dFdy` in the shader as the tensor path does (the tap count could not then be unit-tested, and both passes already hold the plane). **Projection is on physical values before the LUT**, so scale, threshold and clear-background act on the projected value, and **taps outside the volume are skipped** — a zero fill would darken a MIP's edge slices and drag a mean toward zero; `CLAMP_TO_EDGE` would repeat the edge slice. Label, tensor and RGB volumes ignore the field.

**Cap: 64 taps** (63 voxels of thickness), measured `[Metal]` on a 256³ R16 volume in three panes at 2880 × 1620: 2.3 ms median per frame against 0.7 ms plain; 128 taps was 3.3 ms (`docs/BENCHMARKS.md`). 64 keeps row 14's 60 fps bar with headroom for machine `A` (M1 Pro, roughly half the M2 Max's GPU) and covers the 10–40 mm slabs vessel and electrode review uses on 1 mm data. Machine `B` was not measured, so §9.1 row 25 is held on `A` only `[TARGET]`.

**A `showIn3D` plane shows the same slab** as its pane: the same program, drawn with that plane's normal, which needed no new code and keeps one picture per plane. **The probe and the corner annotation still report the centre voxel/slice**; the info panel's `slab` line (DOM, so no GL chrome and no golden moves) says which value it is. Rejected: probing the projected value on the CPU (it would re-implement the trilinear taps on the UI thread and could disagree with the GPU at voxel faces).

**Fixture**: `vol_slab.nii.gz` was grafted into `testdata/manifest.json` (its `volumes` entry and a `slab` section read back by nibabel) rather than committing the full regeneration, because this machine's generator environment lacks `meshio` and rewrites `lh.fixture.surf`, which would have changed unrelated entries; `totalFixtureBytes` was stale (213,065) and is now the generator's own sum (333,953). Evidence: `render/passes/slab.test.ts`; `test/e2e/slice-slab.spec.ts` on SwiftShader and ANGLE (R16, R32F, R8); `slice-slab-realdata.spec.ts` on ernie's T1; `props-volume.spec.ts`, `patches.test.ts`.

## 2026-12-12 — Per-pane link: an unlinked slice pane holds its own point in `SliceView.cursor` (§4.5–§4.7, §7.5, §8)

The maintainer asked for Compare's panes to "lock them or keep them separate … for all viewing". **A slice pane is
linked unless `SliceView.cursor` is present**; present, it is the world point that pane cuts through. Absent
reproduces the previous behaviour exactly — `paneCursor(view, scene.cursor)` returns the shared cursor — so every
existing scene opens unchanged, an all-linked scene serialises byte for byte as before, and every golden stayed
put. The renderer substitutes the pane's point for `scene.cursor` in the frame it hands an unlinked pane's draw
and pick (`render/renderer.ts`'s `paneInput`), so slice quad, mesh cut, tracts, crosshair, corner info,
measurements, marks, slab and pick all follow with no pass changed; the engine's own uses (`worldAtScreen`, the
point-tool hit test, `stepCursor`, `nudgeCursor`, `setCursorFromScreen`, plane-from-3-points, the 3D click's pan,
the layer thumbnail's override, the async probe re-emit) ask the same helper. The 3D pane, including its slice
planes, follows the shared cursor only. `k` toggles the active pane, `Shift+K` links all; a DOM chain toggle sits
in each slice pane's top-left corner (beside the Compare header); a job sets `linked` / `viewCursor`. An older
build ignores the key — every pane opens linked — and keeps it on re-save through `remapViews`' spread.

**Rejected.** *A `linked: boolean` plus a separate point* — two fields that can disagree (linked with a stale
point), where one optional field cannot. *Link groups* (A+B linked to each other, C alone) — nobody asked, and a
second shared point is a second source of truth for every reader of `scene.cursor`. *A new `Engine.setPaneLinked`
member* — `setView(id, { cursor })` already reaches it, and the only addition the facade needed was the
`paneCursor` event the app's readout listens to. *3D planes following each unlinked pane* — a plane per pane in the
3D view for a pane that may be hidden by the layout; the 3D pane shows the linked slices. *Patching each pass to
read the pane's point* — eight call sites in five files, each a chance to miss one; one substitution at the
renderer's door reaches all of them. *A toolbar control* — the toolbar must not grow, and the state is per pane.

Evidence: `packages/engine/test/e2e/pane-link.spec.ts` on both legs (unlinked pane byte-identical after a shared
move while the linked pane reads the ramp through the new cursor; a click and PgUp in the unlinked pane move only
it; re-link snaps back; the crosshair's column is where the pane's own point projects); `serialize.test.ts`
(`paneCursor`, `setView` link/unlink, round trip, a malformed point opens linked, no `cursor` key when all
linked); `packages/app/e2e/pane-link.spec.ts` (toggle, `k`, `Shift+K`, wheel, arrow, typed coordinate, a
measurement on the pane's own plane `100 px · DPR · mmPerPx` long, Compare, a `--job`); `job.test.ts`.

## 2026-12-12 — The pane clear colour is black, in both themes (§8)

The maintainer's clinical users read images on black, and his own scenes were already saved with a black
background; the graphite pane (`#0f1116`) was the app's look, not a viewing requirement. Decision: the app
theme's pane colour (`CHROME.dark.background` in `theme/tokens.ts`, forwarded to `Scene.background` by
`setTheme`) is `#000000`, and the bundled sample scenes carry it. This reverses the "black pane background
(against the app's look)" rejection of 2026-11-02; `clearBackground` keeps its default because it is still what
lets a layer underneath show through padding. The window chrome stays graphite (2026-09 theme decision), the
engine's own `defaultScene` background is unchanged so no golden moves, and a saved scene still restores the
background it names. Evidence: `tokens.test.ts` (chrome contrast on the pane), `theme.spec.ts`.

## 2026-12-12 — A volume render has its own colour window (§4.4, §7.3.1)

The raycast coloured through the layer's 2D `scale`, so re-windowing the slices to read brain changed the 3D
picture, and a CT could not show a brain window in the slices and a skull in 3D at once without opening the file
twice. Decision: `VolumeRaycast.scale?: Scale` — when present the raycast's LUT is baked from it and the default
opacity ramp follows it (`raycastScale`); **absent is the layer's `scale`, the previous picture**. The type is the
layer's own `Scale` rather than a bare `{ lo, hi }`, so the substitution is one spread at the pass's door
(`passes/raycast.ts`) and a heat scale is not refused; the app writes linear windows only. Colormap, threshold
and `clearBackground` stay shared: nobody asked for a second colormap, and the threshold is the user's statement
of which voxels exist. Rejected: *a second layer on the same dataset* — two rows, two sets of everything, and the
user's "one CT is one layer"; *a `window` field of a new type* — a third shape for a value range that already
has one. Evidence: `raycast-math.test.ts`, `roundtrip.test.ts`, `volume-raycast.spec.ts` "own window" (`LUT`
over the render's window on both legs, unchanged after re-windowing the layer; red without the pass change) and
golden `volume-raycast-own-window` (new; no existing golden moved).

## 2026-12-12 — The volume editor is three groups, the presets are one menu, and a render has looks (§8)

The maintainer, who works with radiologists and epileptologists, found one volume layer's panel confusing: four
value ranges (window, threshold, iso level, raycast ramp), three unrelated 3D switches and two rows both called
"Opacity", and CT presets that vanished from a cropped CT. He asked for a panel that is "not overwhelming, obvious,
but strong enough to manipulate things well", and for one CT file to stay one layer.

Decision. (1) Three groups by where a control acts — **Window**, **Slices** (2D only; Clear background, Sampling and
Threshold under a collapsed More), **3D** (Slice planes, Surface, Volume render, each revealing its controls only
while on); no two rows share a label. Built from the house `Section`, so it looks like the mesh and tract editors;
every surviving control keeps its `data-testid`. (2) **One presets menu**; `looksLikeCt` (minimum ≤ −500) only
decides whether the CT or the percentile group comes first, and nothing is applied on load. (3) **Looks** for the
volume render: app-side presets over `raycast.scale` and `raycast.opacity` (no engine concept beyond the render's
own window), plus one **Density** slider for the ramp's per-mm `max`; the raw numbers sit under More.

The HU numbers, `[authored]` from standard CT attenuation ranges: air −1000; fat −100 to −50; soft tissue and
brain 20 to 80; cancellous bone from ≈ +200 to 300 and cortical bone ≈ 1000 to 1900; metal (platinum–iridium
contacts, steel, titanium) saturates well above 2000, at 3071 on a 12-bit scanner. **Bone** — window 150…1500,
ramp 200→1000 HU at 0.2/mm, so soft tissue is clear and ~3 mm of cortical table is about half opaque (a translucent
skull). **Skin** — window −300…300, ramp −300→−100 HU at 0.5/mm: transparent air, the first soft tissue a ray meets
is nearly opaque within 2 mm, so the head's surface shows. **Metal** — window 2000…3071, ramp 2000→2500 HU at 1/mm,
above dense cortical bone; tooth enamel can reach it and will show. **Auto** — window p50…p99.9, ramp p50→p99 at
0.05/mm: the lower half of a head scan's voxels (air and background) is clear, for MR or anything not in HU.

Rejected: *auto-applying a CT preset or look when the volume looks like a CT* — a masked or cropped CT fails the
test, and a picture that changes because of a heuristic is the confusion being fixed; *hiding the HU looks from a
non-CT* — the same cropped-CT failure as the presets; *a second CT layer for bone* — the user's "one file is one
layer"; *a logarithmic Density slider* — nobody asked, and the raw ramp is one click away. Evidence:
`patches.test.ts` (looks, density/range edits, Auto's percentiles, the HU looks' ordering against tissue),
`presets.test.ts` (`windowPresetGroups`), `props-volume.spec.ts` (groups, unique labels, the presets menu on a CT
with and without air, looks), `ct-one-layer.spec.ts` (real engine, `ct_shafts.nii.gz`: brain window in the slices,
Bone render and a 2000 HU surface on one layer; every slice pixel identical after the look changes to Skin while
the 3D pane changes).

## 2026-12-12 — A slice pane can show a volume in its own look: `SliceView.layerDisplay` (§4.5–§4.7, §7.5)

The maintainer asked for Compare to set up "presets" by drag and drop — "one CT that's bone, but another instance of it that's for soft tissue". A layer has one window and colormap, and §8's one-file-one-layer rule (2026-12-12, the volume editor entry) forbids a second layer for the second look. **Decision: an optional `SliceView.layerDisplay: Record<LayerId, VolumeDisplayOverride>`, where an override carries only `scale`, `colormap` and `slab`**, each replacing the layer's in that pane. Absent reproduces the previous behaviour exactly: `paneLayers` returns the very same array, `paneInput` then returns the very same frame, and no golden moved. Those three are what a reader compares side by side (a window, a colour scale, a projection); threshold, opacity, interpolation and clear-background say which voxels exist or how they are sampled and stay the layer's, so a pane cannot quietly show data the other hides.

**One substitution at the renderer's door**, the per-pane link's pattern: `paneInput` hands the pane `scene.layers` with the looks applied, and `collectDrawItems` / `collectPickItems` take each volume item's layer from that list rather than from the runtime, so the slice pass, the slab variant, the colour bar and the pick's discards all agree with no pass changed. Only volume items are re-pointed: a surface's runtime hands out the mesh layer it is projected onto, and re-pointing that at the scene's `SurfaceLayer` crashed the mesh pass on the first try (caught by a scratch thumbnail run). Values never change — the probe reads the dataset. A **right-drag** in a pane whose look has a `scale` re-windows the look, because re-windowing the layer there would change nothing under the pointer. `layerThumbnail` gained `display`, so the strip can draw a card in the look it applies.

**Rejected.** *A second layer per look* — two rows and two sets of everything for one file, which the maintainer has refused twice. *A full `Partial<VolumeLayer>` override* — threshold or visibility per pane makes "same layer" mean different voxels, and a scene could carry anything. *A named preset id on the pane* — the engine would own the app's catalogue of looks; numbers are what render, and the app recognises its own looks from them. *Patching the slice pass and overlay to read the pane* — the per-pane link entry's argument: one substitution reaches every reader. *A `null` slab to force a plain slice in one pane* — nobody asked, and it makes absent and null mean different things in a file.

Evidence: `packages/engine/test/e2e/pane-look.spec.ts` on both legs (one layer, two panes, two windows: each pane's pixels are the LUT texel's gray of the probed value under its own window, the pane without a look byte-identical before and after, the layer's scale and the probe unchanged, both picks the layer; a colormap + slab look byte-equal to the layer drawn with them; a thumbnail in a look; a right-drag re-windows the look; a scene round trip through `Engine.load`; golden `pane-look-two-windows`, new — no existing golden moved); `scene/serialize.test.ts` (`paneLayers`, `setView` add/remove, no key when unused, round trip with remapped ids, malformed looks).

## 2026-12-12 — Compare looks: preset cards per volume in the strip, one bordered group per layer (§8)

The maintainer's ask, dictated: "small windows that are draggable … that already sets up the presets … one CT that's bone, but another instance of it that's for soft tissue … the little draggable windows should show the scan centred and already configured, so the user can visually know the setting without listing the actual parameters", and "not overwhelming, obvious, but strong enough". **Decision.** Each scalar volume's strip entry is a bordered group: its existing 96×64 plain card, then 64×43 look cards, each an engine thumbnail drawn **in** its look (`layerThumbnail`'s `display`) with a one- or two-word caption. Two sets, `lib/looks.ts`: **CT** — Brain, Soft tissue, Bone (`CT_PRESETS` numbers via `applyPreset`, gray) and Bone MIP (Bone + a 6 mm `max` slab, `[authored]`: thick enough that a shaft crossing the plane obliquely reads as a line, thin enough to stay one region of a head); **Auto** — Contrast (p50–p99.9) and Hot spots (p95–p99.9 in `hot`). `looksLikeCt` only chooses the set shown first; a `CT ›` / `Auto ›` chip switches, the 2026-12-12 presets-menu rule (a cropped CT has no air). A card equal to the layer's own look is not offered, so no two cards draw the same picture. Dropping a look card writes `SliceView.layerDisplay`; the plain card clears it; the pane header badge names the look with a ×; the volume editor gets one line of explanation rather than a second editor.

**Why two sets behind a chip rather than all looks at once**: six small cards plus a plain one per volume made a three-volume strip wider than a 1400 px window before any mesh or point set, which is the "overwhelming" the maintainer named; four or two cards per layer keep the common case visible. **Why captions and no numbers**: the maintainer asked for exactly that, and the W/L readout is one click away in the layer panel. **Why `Own look` after a right-drag** rather than keeping the preset's name: the badge would then claim a window the pane no longer draws.

**The blank thumbnails.** The report was point-set and isosurface cards empty in an offscreen capture. Neither the engine harness nor the hidden app window reproduces it — a point set and a `kind: 'iso'` layer both draw (`compare.spec.ts`'s new thumbnail test; red and green pixels counted by hue). What does reproduce it is a `--job` `view: "window"` capture right after `layout: "compare"`: the strip draws its cards one at a time, after the panes, and the capture photographed every card empty (`ct_shafts.nii.gz` + `view_electrodes.geo` + `patch_tri.obj`, scratch job, before/after captures compared). 3D cards come last because they follow the volumes and each waits for its own worker settle, which is why the report saw those empty. Fix: a window capture awaits `ShellController.thumbnailsSettled()`.

Rejected: *a hover/expander popover for the looks* — a second gesture before the drag, and invisible in a screenshot; *Bone MIP thickness as a control on the card* — a number, and the slab row in the layer panel already edits a layer's own; *looks for label, tensor and RGB volumes* — the slice pass ignores all three fields for them (§4.5); *a 3D look card* — a pane look is a 2D display, the render has its own looks (2026-12-12). Evidence: `packages/app/e2e/compare.spec.ts` "Compare looks" and the extended `--job` test; `lib/looks.test.ts`; `store/controller.test.ts`; `main/job.test.ts`.

## 2026-12-12 — A click on a volume render lands where the picture shows it: a CPU ray march (§7.2.3, §7.3.1, §7.5)

The maintainer, after testing the volume render: "the ability for us to have an isosurface or some way to easily click on the model is not available right now and this is a critical feature." Measured in the hidden app window over `ct_shafts.nii.gz` with the 3D camera looking straight down at contact B01: with a MIP or a Translucent render on, a click over the contact left the cursor where it was (§7.3.1 said "the raycast is not pickable"); with a 2000 HU Surface added, the click still moved the cursor, onto the surface (`z = −9.39` against the contact's −10). And the Surface was reachable and built, but under **MIP** it changed **0 of 125,449** 3D-pane pixels — the MIP of the samples in front of it covers it at full alpha — while alone and under Translucent it changed 845. So the click was missing, and the clickable surface was invisible in the default render mode.

**Decision: a raycast answers `pick` with `elementKind: 'volume'`**, computed by marching the clicked pixel's ray on the CPU over `VolumeDataset.data` (`render/raycast-pick.ts`). The step count, gate and ramp are `render/raycast-math.ts` — `applyGate` is `VALUE_GATE` stated once in TypeScript, as `rayThroughBox` is the ray set-up — and the gate's numbers come from the slice's own helpers (`clearBelow`, the LUT's `clipMax` and alpha), so the pick cannot land where the picture draws nothing. **MIP** lands on the first sample holding the maximum, the one the shader keeps. **Composite** lands on the first sample at which the accumulated opacity reaches **half of the ray's total**: always defined where the pixel shows anything, on the boundary for a dense ramp (the Metal look's pick is on the contact's upper surface), and at the depth the colour is half formed for a thin one. A pixel drawn below `pickOpacityMin` (0.25, §7.2.3's number) picks nothing, so a faint haze is not a target. Depth: the GPU pick runs first and its hit ends the march, as opaque depth ends the picture's ray, so a surface in front wins and a render in front of a surface wins.

**Why the CPU, not a GPU pass.** The pick pass writes ids and depth into `R32UI` attachments; a raycast would need its own program variant writing the hit's depth, a 9×9 scissor of full rays, and the same gate — a second transliteration of the shader. One ray of at most 1024 samples over the array §4.3 already keeps for probes costs microseconds and is pure, so it is unit-tested with no GL context. **Why half of the total rather than a fixed 0.5**: a fixed alpha is never reached by a translucent pixel at 0.3, which would then be visible and unclickable, the exact complaint. **Why a first-step MIP pick**: it is the shader's `v > best`, so a plateau lands where the picture's colour came from.

Rejected: *a GPU raycast pick pass* — above; *the deepest or the mean sample* — not what the picture shows; *opaque geometry with `pickable: false` ending the march* — it would need that geometry drawn into the pick target, and the GPU pick already lets a click through such a layer (stated limit in §7.3.1). `PickResult.elementKind` gains `'volume'` (additive; no other kind changes). Evidence: `render/raycast-pick.test.ts` (closed forms: a cone's maximum depth, a ball's opaque boundary, a geometry hit ending the ray); `test/e2e/volume-raycast-pick.spec.ts` on both legs (MIP at the cone peak's depth within 0.5 mm, Translucent at `s = ln(1 − A/2)/ln(1 − d)` below a ball's top within 1 mm, an opaque `iso3d` sphere in front wins and hidden it does not, `pickable: false` / hidden / `layerVisibility` answer nothing); `packages/app/e2e/volume-render-click.spec.ts` (real engine, B01 from the manifest, MIP and Metal within one voxel, the Surface beside the render). No golden changed.

## 2026-12-12 — The volume editor is one panel in two parts, 2D and 3D, with switches and segmented controls (§8)

Supersedes the same day's "three groups" entry's layout (its presets and looks stand). The maintainer, after using it: "I'm not sure the separation between Window and Slices is necessary. We don't want too many windows and sub-windows and drop-downs … if we bring in the T1 there are controls for the 2D and a separate control for the 3D, but all under the same element." Window and Slices both acted only on the slice panes, so the line between them was a distinction no user draws; and three collapsible groups each with a nested "More" was the "sub-windows" named. **Decision.** One panel, two parts that do not collapse — **2D** (slice panes) and **3D** (3D view) — each marked by an accent rule, a small icon and the place it acts, and each with at most one collapsed **Advanced** for numbers a clinician does not touch daily (2D: Clear background, Sampling, Threshold; 3D: the render's Range and Ramp). Choices of at most four are segmented controls — Thickness, Labels, Sampling, render Mode — so the current value is visible and one press changes it; the 3D features are on/off switches with a one-line hint and their two or three controls inline while on. Look (six entries) and Colormap (a long list) stay menus. Every control of the old layout survives with its `data-testid`; the selects that became segmented controls keep the id on the group (`data-value` is the current choice) and give each option `<id-base>-<value>-<layer>`.

**The surface hidden by MIP.** Measured (the volume-render pick entry above): a 2000 HU surface under a MIP render changed 0 of 125,449 3D-pane pixels, so "Surface" looked broken — the most likely reading of "the ability to have an isosurface … is not available". §7.3.1's MIP is drawn at full alpha over whatever is in front of opaque geometry, and changing that is a rendering change to a shipped picture with its own pinned tests. So the editor says it: while the Surface is on under MIP, a line in the Surface reads "The MIP render covers this surface" with **Show both**, which switches the render to Translucent, where the surface shows inside the volume (845 pixels changed, as with no render). Both the surface and the render now answer a click, and both hints say so.

Rejected: *keeping Window and Slices as two headings inside 2D* — the same split under new names; *collapsible 2D / 3D parts* — every daily control one click further away; *drawing opaque surfaces over a MIP* — it would also put slice planes over the whole MIP, the planes spanning the box from most angles, and changes §7.3.1's pinned depth behaviour; *switching the render to Translucent automatically when the Surface turns on* — a picture changing behind the user's back. Evidence: `props-volume.spec.ts` (the parts, segmented controls, switch hints, Advanced disclosures, unique row labels, the MIP note and Show both writing `{ mode: 'composite' }`), `ct-one-layer.spec.ts`, `volume-render-click.spec.ts`.

## 2026-12-12 — Thumbnails frame and average what a layer shows; a Compare drop frames its pane; annotations can be selected and hidden (§4.5, §4.6, §4.7, §7.5)

The maintainer tested Compare and the annotation tools: the "Planned sites" card (a real `.geo` net of scalp points) was black, a CT's Brain card a white speckle, "the compare drag brings incorrect data", and annotations needed a keyboard on/off, a keyboard delete and a visible state. This entry is the engine half; the app half is the next entry.

**Causes, measured.** *Black point card*: `layerThumbnail` framed a non-volume layer on its dataset's box, and a Gmsh electrode net has no triangles, so that box was `[0,0,0]–[0,0,0]` (a 16-point scalp ring loaded from a `.geo` through the real worker: 0 point-coloured pixels of 6,144, the rest background and the NEU badge). *Speckle*: the thumbnail drew one sample per card pixel; a 0.5 mm volume minified 4:1 onto the card under an 80 HU window is one noise sample per pixel, and a 40 ± 60 checkerboard gave 58 % of its pixels more than 28 levels from mid-gray (`compare.spec.ts`, with the supersampling set to 1). The window itself was right (W80 L40 HU, `lib/looks.ts`). *A wrong layer re-windowed*: a right-drag in a Compare pane changed the **active** layer even when that pane hid it — drop the CT on the left, keep the MRI active, right-drag on the left, and the right pane's MRI changed while the CT under the pointer did not. *Margins*: the slice was fitted to 0.62 × the volume's 3D diagonal on the card's short side, so a head in a 256 mm field filled about a third of the card.

**Decisions.** (1) `layerThumbnail` frames what the layer shows (`view/frame.ts`): a volume's voxels above its background plateau (`clearBackground`'s rule; the whole volume when it has none — no CT-air heuristic, which would crop synthetic ramps and is not needed once the fit is in-plane), a point set's points and labels, else the dataset; a slice fits that box's in-plane extent at 94 %, the 3D camera its extent seen from the camera. (2) A volume thumbnail is drawn at 4× per side and box-averaged (`boxDownsample`), so the card is the local mean. (3) No badge, marks, measurements or rings on a thumbnail (`DrawInput.thumbnail`): §8 requires the badge on every 2D *pane*; a 60 px card is not one, and a mark lying on the thumbnail's plane, or every mark in a point set's 3D thumbnail, is not part of the layer. (4) Right-drag window/level picks among the layers **that pane draws**. (5) `Engine.frameLayer(viewId, layerId)` fits a slice pane to the same box and moves the pane's point to the box centre only when it is outside the box. (6) `VolumeDisplayOverride.opacity` — a volume's opacity in one pane, for a Shift-drop fusion. (7) `Annotations.marks?: boolean` — `false` hides every mark and measurement in every pane and in screenshots, saved with the scene like `crosshair`; absent is shown. (8) `AnnotationRef`, `Engine.annotationAt(x, y)` and `setAnnotationSelection(ref)` — the hit test is the draw's own placement within 6 CSS px; the selection is frame state drawn in `OverlayTheme.select`.

Frozen interfaces: `scene/types.ts` (`opacity?`, `marks?`, `AnnotationRef`) and `api.ts` (three members, stubs on `MockEngine`) change additively; absent fields draw, save and load exactly as before (`serialize.test.ts`).

Rejected: *mipmapped 3D textures for minification* — R32F is not filterable on the golden authority, and a card is drawn once per layer object, so supersampling's cost is paid once; *a thumbnail slab of mean intensity* — it averages along the normal only, and the speckle is in-plane; *minimum point size on thumbnails* — it needs the layer object changed for the shot, which emits `layers` and redraws the strip forever; *the cursor moved to the scan centre on every drop* — it throws away a crosshair the user placed inside the scan; *selection held in the engine with an event* — the host already owns `Delete`, the panels and the toolbar state, and a second owner of "what is selected" is a second source of truth; *hiding as a per-pane flag* — "where did my marks go" must have one answer. Evidence: `test/e2e/compare.spec.ts` (disc thumbnail radius, the averaging bound, no badge, marks absent; the scalp ring ≥ 24 coloured pixels; right-drag target; `frameLayer`), `test/e2e/marks.spec.ts` (hit, selection colour, hidden on screen and in a screenshot; golden `scene-marks-selected`, new), `view/frame.test.ts`, `scene/serialize.test.ts`. No existing golden changed.

## 2026-12-12 — A Compare drop replaces and frames, Shift adds with its own opacity; looks open from their card; `e`, `h` and Delete for annotations (§7.5, §8, §13.5)

The app half of the previous entry. **The drop audit** (the real hidden app, `packages/app/e2e/compare.spec.ts`), path by path:

| Path | Expected | What happened | Fixed |
|---|---|---|---|
| plain card / look card drop | the pane shows that scan alone, in that look | right layers; the view kept its old camera, so a small or off-centre scan landed in a corner or off-screen, and a look on another layer stayed in `layerDisplay` | yes: replace clears every look and calls `frameLayer` |
| Shift-drop | adds on top, view kept | added; no way to see the lower scan through the upper | yes: per-pane opacity slider |
| `1` / `2`, `Shift+1` / `Shift+2` on a card | the same as a drop | the same as a drop (and the same two defects) | as above |
| drop on an unlinked pane | that pane only | that pane only | unchanged; `frameLayer` moves only its own point when it is outside the scan |
| drop after a look was set | the look of the replaced layer goes | it stayed (invisible until that layer came back, then reappeared in its old look) | yes |
| drop of a layer hidden in the layer panel | the scan shows | **nothing drew** while the header and the card's `1` named it | yes: the drop turns the eye on |
| drop of a layer with its own slab | the slab shows, as in the 2×2 | it does; a look without a slab keeps the layer's | not a defect |
| drop of a non-volume layer | it alone | it alone on black (that is what replace means); no Look menu | not a defect |
| A, then B, then A | A alone | A alone, but a look set on B in between survived | yes (looks cleared on replace) |
| a layer opened after a drop | stays out of the pane | **it appeared in the pane** (absent key = shown) | yes: new layers are `false` in every pane that has a map |
| right-drag W/L in a pane | the scan under the pointer | the hidden active layer, in the other pane | yes (engine entry) |
| the other pane, the 2×2 views | untouched | untouched | unchanged |

The three defects that plausibly read as "incorrect data": a hidden layer dropped drew nothing under a header naming it; a layer opened later leaked into a pane that was showing one scan; and a right-drag re-windowed the scan in the *other* pane.

**Decisions.** The strip is one card per layer, all 96×64, one scrolling row; a volume's looks open in a flyout under its card (its `Looks ▾` button or hover), two labelled rows with `looksLikeCt`'s first — no chips, no mixed card sizes. The flyout is outside the scroll container, so it is not clipped and does not grow the strip. A plain drop replaces and frames, keeping the pane's orientation; the point moves to the scan's centre only when outside it, and an unlinked pane moves only its own point (moving the shared cursor from an unlinked pane would move the other pane, which that pane's link state says must not happen). Shift adds without touching the view, with `VolumeDisplayOverride.opacity` per pane on every volume above the first. Each pane header carries its number, filled while active (plus a 2 px accent border), and a Look menu for its base volume (the lowest shown layer that takes looks). In Compare, `0`–`6` act on the active pane's Look menu: Compare has no 3D pane, so the camera presets those digits mean elsewhere have nothing to act on; a focused card keeps `1`/`2` for itself (the strip consumes them). Annotation keys: `e` toggles drawing with the last tool (unbound before; `d`, the obvious letter, is in §13.5's extension pool), `h` hides/shows all annotations (unbound; "hide"), both case-insensitive, so Caps Lock cannot turn either into a second command as `k`/`K` can. Plain `Delete`/`Backspace` delete the selected annotation **only while one is selected** — otherwise they still resolve to nothing, so §13.5's extensions keep them; `Shift+Delete`/`Shift+Backspace` now delete the newest annotation of either kind (order of first arrival). Hiding is scene state (`Annotations.marks`), so a capture and a reopened scene show what the user saw; arming any tool un-hides, so nobody draws into an invisible layer.

Rejected: *a separate "Looks" strip row* — two rows of cards is the mixed-size strip again; *chips per set* — the "floating Auto ›" the maintainer named; *Alt+digit for pane looks* — the Option layer types characters on macOS; *Delete always core* — it would take the key from the sEEG extension's contact delete; *hiding per pane* — see the previous entry. Evidence: `packages/app/e2e/compare.spec.ts` (the table, the DOM image of a points-only net's card ≥ 24 point-colour pixels, the Replace/Add hint, the Look menu and digits), `packages/app/e2e/annotate-tools.spec.ts` (`e`, `Shift+E`, `h`, Hide all, the lit trigger and the eye, click-select and miss, panel select, `Backspace`, `Shift+Backspace` across kinds, toolbar rows and trigger height unchanged), `keyboard/bindings.test.ts`, `store/controller.test.ts`, `modules/modules.test.ts`.

## 2026-12-12 — The Surface opens at the object's boundary, and a level past the cap is built coarser, not refused (§4.4, §6.3, §6.4, §6.5, §4.7, §8)

The maintainer turned **Surface** on for a T1 and got only a toast — "this level would make a surface of more than 16777216 triangles, too many to build; a level inside the image's noise does this" — and no surface: "this needs fixing or better handling". The switch is the clinician's "3D model I can click", so it has to give a usable surface on ordinary data without the user knowing what a level is.

**Measured first** `[MEAS]` (native release `marching_cubes_fit`, a scratch harness not committed; Dice of the filled largest component of `T1 > level` against `final_tissues > 0` filled, `scipy.ndimage`): on ernie's T1 the old default p95 (15991.17) builds 3,012,296 triangles, but it is a level inside the white matter (Dice 0.24 against the head) — the switch never showed the head. On a 240×512×512 0.5 mm T1 on this machine, p95 and every level from 190 to 635 pass 2²⁴ at full resolution: there the cap is reached by size and tissue texture, not noise, so no default level alone fixes the toast.

**The default level** is now `iso3dSuggestedLevel(stats)` (`layers/iso3d.ts`), from `Stats` alone — no UI-thread scan and no new worker statistic. Not a CT: `p2 + 0.1·(p98 − p2)`, BET's robust-range background threshold: 2034.68 on ernie's T1, 5,073,460 triangles at full resolution (30 % of the cap), Dice 0.94; on the 0.5 mm T1 the head at 70.6 (13.7 M, full resolution). A CT (minimum ≤ −500 HU, the presets' signature): Otsu on the 256-bin histogram with bins centred below −1100 HU left out — scan-circle padding at −2048/−3024 is otherwise its own class and Otsu splits padding from air, drawing the scan circle — and the middle of a run of tied splits, so an empty valley between air and tissue gives its centre. Signed data (`p2 < −0.1·p98`): p95, the previous default, because a robust-range level of a z-map encloses everything. Rejected: **Otsu everywhere** — on an MRI the bright, broad tissue class drags it into the tissue (6362 on ernie, Dice 0.83, 9.5 M triangles); **three-class Otsu's lower split** (4569, Dice 0.89); **one rule for MRI and CT** — on a head CT p2 is air (≈ −1000 HU) and p98 bone, so BET's 10 % lands a little above air, in the band where the noise made 29 of 81 levels refuse (entry 2026-12-11), not at the skin; a **new worker statistic** — the 256-bin histogram and the nine percentiles were enough. Not verified on a real CT: `TETRAVOX_CT_TESTDATA` was unset; the CT branch is pinned on a synthetic histogram (`layers/iso3d.test.ts`). `ct_shafts.nii.gz` has no air (minimum 25 HU), so it takes the MRI rule; any level of its 56×48×40 grid is under the cap.

**A level past the cap is built coarser** for a volume's own Surface. `marching_cubes_fit` (§6.3, additive) counts the level's exact triangles from the comparison flags — no positions, stopping at the cap — and if it passes, block-averages the frame by 2, 3, … and builds the first factor whose count fits, in the same world space (reduced affine `A·diag(f)`, translation at the block centre; trailing voxels dropped so every reduced sample is a full block's mean). It crosses the boundary as a trailing `max_reduction: Option<u32>` on `volume_marching_cubes` and `maxReduction?` on the `marchingCubes` op; the payload says `reduction` when it is more than 1. Absent is the old refusal, which a standalone isosurface layer keeps. The engine asks for up to 8× (`ISO3D_MAX_REDUCTION`): a 512×512×282 CT at 8× has at most 1.7 M triangles, so an ordinary volume is never refused. The 0.5 mm T1 at p95 builds at 2× in 0.56 s native, count passes included `[MEAS]`. Averaging rather than a stride, because averaging is what suppresses the noise that made the count explode and a stride can step over a thin bright structure. Rejected: **build-and-fail per factor** (a full-resolution failure is a 0.5 GB build up to the cap before it stops); **a higher cap** (rejected 2026-12-11 for the same reasons); **a decimated full-resolution surface** (building it is the cost the cap exists to avoid).

**Said quietly, in the editor.** `Iso3dStatus` gains `reduction?` and `refused?` (§4.7, additive); the Surface block shows "Simplified N× — at full detail this level is too many triangles (image noise or fine texture)." under its controls, or, for a refusal, "No surface at this level: it runs through image noise, too many triangles even simplified." with the summary reading `not built`, and either offers **Use suggested level** unless the layer is at it. An owned surface's refusal is no longer a toast. This answers the 2026-12-11 objection to an automatic fallback — a surface that silently means something else — by naming it where the level is set.

Evidence: `march::tests` (count = build at every case, block mean at its affine on an oblique anisotropic grid, the smallest fitting factor, a reduced sphere within one reduced voxel of the analytic radius with its centre in place), `tvx-geom` real-data `the_default_surface_level_of_a_t1_builds_at_full_resolution`, `layers/iso3d.test.ts`, `layers/iso.test.ts`, `panels/layers/volume/iso3d.test.ts`, engine `volume-iso3d-reduce.spec.ts` (a 128³ checkerboard-around-a-ball past the cap at full resolution draws the ball from a 2× grid within one reduced voxel, and a drag through five such levels reports nothing), `volume-iso3d-stress.spec.ts` (updated: the Surface builds the 160³ noise level coarser, a standalone iso layer still refuses it once), app `iso3d-reduce.spec.ts` (the note, no toast). The real-data golden and the drag timing pin p95 explicitly now, the level they were measured at.

## 2026-12-12 — A volume's Surface is hidden wherever the volume is (§7.2, §4.7)

A point set's Compare strip card showed a CT's metal Surface (found reviewing a rendered Compare window). A volume's owned surfaces were drawn in every pane whatever the pane's `layerVisibility`, so `layerThumbnail` of another layer showed them; §7.2's `collectDrawItems` now draws them only where the volume is `visibleIn` the view. Engine `compare.spec.ts`: 1774 pixels of the volume's blue Surface in the point set's card before, 0 after `[MEAS]`.

## 2026-12-12 — The Compare pane header leaves the RAD/NEU badge's corner (§8)

A Compare pane's Look menu covered the RAD/NEU badge in the pane's top-right corner, which a pane must show (found reviewing a rendered Compare window). The pane header now stops 28 CSS px short of that corner; the badge is canvas chrome and the header is DOM, so no golden moves. App `compare.spec.ts` asserts the menu's box and the badge's (from `overlay/badge.ts`'s geometry) never meet, in the test window's ~335 px panes and in a 1440 × 900 window's; a narrow pane wraps the menu to a second header row rather than laying it over the layer names.

## 2026-12-12 — A Compare card draws its layer with the eye off (§4.7)

Found reviewing a rendered Compare window: a scene with a T1, a head mesh and two eight-point `.geo` sets showed the second set's card empty. Ruled out in the real hidden app (synthetic volume + `mesh_v2_binary.msh` + two rings, and the real ernie T1, head mesh and eight EEG positions per set): the sequential shots, two point layers sharing an instance buffer (keyed by layer id), a smaller radius (`radiusMm` 0.5), `shape: 'dot'`, opacity 0.5, labels and the first-draw race — every card had its points. Hiding the set with its eye left 0 point-coloured pixels: `#shootLayer` sets only the view's `layerVisibility`, and every runtime also requires `layer.visible`. The shot now swaps in `{ ...layer, visible: true }` through the store and the runtime and puts the original object back in `finally`, with no `layers` event, so the controller's identity check (`thumbnailOf`) sees the same object and does not redraw. Rejected: *a thumbnail flag threaded into every `visibleIn` call* — every `visibleIn` call (nineteen, in ten files) and the direct `layer.visible` reads, for one shot; *`updateLayer` with the eye on and off again* — two `layers` events and a new object, which the strip reads as a display change and redraws forever (the 2026-12-12 minimum-point-size rejection). Evidence: app `compare.spec.ts` "every layer is drawn on its card": the hidden red set's card 0 red pixels before, ≥ 24 after `[MEAS]`; the layer's `visible` is still `false` after the shot.

## 2026-12-12 — A Compare card draws its layer at opacity 1 (§4.7)

Found in the same review: the head mesh (opacity 0.35) read as a dim brown blob on black. A card identifies its layer, it does not preview the blend, so the shot's override (previous entry) also sets `opacity: 1`; the scene's lighting is the shot's as before (the default ambient 0.25 + headlight; no UI changes it). A look's `VolumeDisplayOverride.opacity` still applies, because a look card previews that look. Rejected: *an opacity floor* (e.g. at least 0.7) — a second rule to explain and still not the layer's colour; *keeping the opacity and brightening the card background* — the background is the scene's, and a mesh at 0.35 on grey is as hard to read. Evidence: app `compare.spec.ts` — `mesh_v2_binary.msh` at 0.35: mean luminance of its card pixels (luminance > 20) 61.8 before, 101.0 after `[MEAS]`; the bound is 97.4, the most any pixel can reach composited at 0.35 over the background (`0.35 · 255 + 0.65 · 12.6`) `[DERIVED]`. The real ernie head mesh at 0.35: 61.9 → 138.5 `[MEAS]` (not a test; ernie data, by hand).

## 2026-12-12 — A Compare pane's colour bars start below its header (§8)

Found in the same review: in a Compare pane with a colour bar, the Look menu sat on the bar's title and top value. Measured in the hidden app (`ct_shafts.nii.gz`, colour bars on): the bar's topmost drawn row is 22 CSS px from the pane top `[MEAS]`, under the header's bottom at 46 px when it wraps (the test window's ~335 px panes) and 25 px on one row `[MEAS]`. The header is two flex items (the layers chip, which never wraps inside, and the Look menu), so it is at most two rows: 48 CSS px is the band. In the Compare layout the engine shifts the right-hand stack down by `ceil(48 · DPR)` device px; the bar keeps its length and slot pitch. Rejected: *the app measures its header and tells the engine* — a new frozen `api.ts` member and a resize observer for a height that has two values; *moving the Look menu into the left chip* — the chip still reaches the right edge with long layer names and sits on the title's top rows; *bars at the bottom in Compare* — the corner info and the scale bar own the bottom corners. Evidence: app `compare.spec.ts` "leave the colour bar clear at any pane width" (22 < 46 before, passes after, two rows and one); `overlay/colorbar.test.ts` (the band moves every vertex down by exactly the band). No golden has colour bars in a Compare layout, so none moves.

## 2026-12-12 — The reference dataset changed on the maintainer's machine; the references were regenerated against it

`TETRAVOX_TESTDATA=~/datasets/000/derivatives/SimNIBS/sub-ernie` is no longer the subject every real-data number was taken from. Its `m2m_ernie/` is a different charm run: every file carries mtime 1970-01-01 (extracted from an archive), `ernie.msh` is **174,021,639 B, 797,287 nodes / 1,113,887 tris / 4,463,007 tets** where the pinned file was 184,207,351 B, 847,165 / 1,177,213 / 4,722,625 `[DATA]`; `T1.nii.gz` is 13,109,502 B (was 13,109,495), still float32 with max exactly 65535.0 and `qfac = −1`; `Simulations/` holds `L_Insula/` and `TI_mix_demo/` instead of `Thalamus/`. The maintainer chose the dataset as it is now as the reference. Regenerated with the committed scripts (`mesh_refvalues.py` under SimNIBS 4.6, `nifti_refvalues.py`, `voxelbox_refvalues.py`, `annot_refvalues.py`, `mni_refvalues.py` under SimNIBS 4.6, `tensor_refvalues.py`, which reproduced its files unchanged); `mesh_refvalues.py` and `nifti_refvalues.py` now name the moved files. Headline changes: unique faces 9,509,557 → 8,982,046, exterior faces 128,614 → 112,064, tag-differing interior 1,048,599 → 1,001,823 (numpy over SimNIBS's reader, which reproduced the old file's three numbers exactly first); GM tets 1,340,029 → 1,337,567; the internal-air surface tag 1099 is gone (18 names in `.msh.opt`, was 19); `ernie_TDCS_1_scalar.msh` 420,249,153 → 397,138,713 B with 32 triangles / 96 tets per electrode tag; `final_tissues` mean 1.5025 → 1.5326; mid-axial cap triangles 62,966 → 51,159 and the surface `OrientReport` 696/510/10,311/41 → 523/363/7,783/20 `[M2Max]` (product-measured, as before: no other reader reports them). Equivalents taken from the same subject: `L_Insula_TI.msh` for "exactly one scalar field" (was `Thalamus_TI.msh`), `leadfields/ernie_ROI.msh` for "0 triangles" (was `grey_Thalamus_TI.msh`; WM + GM, so its boundary has an interface), `TI_mix_demo_TI_subject_TI_max.nii.gz` for the TI volume. **Cases that lost their file and now skip with the path**: the float32 label volume (`segmentation/labeling.nii.gz`), the DK40 annotation, the contour reference (`lh.pial.gii`), the face-key-width mesh over 2²¹ nodes (`ernie_seeg.msh` / `ernie-seeg.msh` — no mesh in the dataset has more than 802,319 nodes, so only the synthetic half of that test runs), `label_prep/`, and `qsiprep/sub-CHN` (the aseg/dseg ids stay committed). Two properties changed: `lh.sphere.reg.gii` now has radius 100 like fsaverage's, so the un-normalised nearest neighbour agrees everywhere and the real-data `sphere_map` test can no longer catch a dropped normalisation (the synthetic radii test does); `final_tissues_LUT.txt` has 12 rows, was 14. The app real-data e2e follow: `L_Insula_TI.msh` carries the per-tissue paint test, `TI_mix_demo`'s TI_max the `ti-field-on-t1` job, `final_tissues.nii.gz` the rich scene's label volume; the fsaverage landmarks and the MNI-nonlinear readout were re-taken with the commands their headers print; the tissue-row census is read from `mesh_refvalues.json`, and its surface-only-tissue row (1099) has no case left. The `ernie_seeg.msh` progress-and-cancel gate, the DK40 annotation and the label-volume Region panel skip with their paths. The engine real-data e2e read their mesh and volume counts from `mesh_refvalues.json` / `nifti_refvalues.json` (`test/e2e/realdata-refs.ts`) instead of literals; `mesh_isolate_refvalues.py` (L_Insula_TI: p90 0.0614468, 133,757 GM tets, 1,134,851 field-only) and `scripts/reference/glyphs.py` (1,399 elements, |E| max 51.80) were re-run; `ernie_ROI.msh` carries the 0-triangle boundary gate and `final_tissues.nii.gz` (uint16, 10 values) the outline-zoom test, so the float32-label case is gone there too. `TI_mix_demo`'s TI_max has a 64 % zero plateau, so §4.4's default clears its background; the two opacity-1 compositing tests now say `clearBackground: { enabled: false }`, since their claim is the opaque composite. Eight real-data SwiftShader goldens were re-taken on this machine (CI has no real data): `derived-contours-oblique`, `derived-r4-mesh-only`, `derived-r4-t1-mesh`, `gate5-overlay-composite-oblique`, `mesh-clip-caps-ernie`, `mesh-isolate-field-ernie`, `slice-ernie-2x2`, `slice-showin3d-composite`. Rejected: taking the missing cases from `sub-101` or `sub-LA` (provenance not stated as public, so nothing about them is pinned) and from `sub-MNI152` (a different subject under a different root; a later change can). The git-ignored `data/ernie/` (`scripts/fetch-data.sh`, 2026-08-29) still holds the earlier subset byte for byte, and `docs/BENCHMARKS.md` says its tables predate the change. Evidence: `TETRAVOX_TESTDATA=… cargo test --workspace --release` and `pnpm exec vitest run` with it set.

## 2026-12-15 — The mesh `PointLocator` is built by the first `locate`, not by `load_mesh` (§6.4)

`load_mesh` built `build_point_locator` eagerly, so every mesh load paid for it — 159 ms native on ernie (4,463,007 tets, `cargo run --release -p tvx-geom --example measure`) `[M2Max]`, more in wasm, plus the grid's memory — though only hovering or clicking a mesh ever reads it. The first `mesh_locate` now builds it over the already Morton-ordered mesh and caches it on the handle; no later op moves a node or a tet, and isolation never touches it (it indexes the whole mesh). Cost: that first probe misses §8's 50 ms hover budget once (≈ 161 ms native: build + 2 ms locate). Rejected: building it in the background after load — a worker is single-threaded, so it would block the first cut instead. Evidence: `geom::tests::locator_is_built_on_first_locate_and_matches_the_eager_one` (no locator after `load_time`; every tet centroid of `mesh_multifield.msh` gives the eager locator's hit; one build across all probes).

## 2026-12-15 — Compute review: what changes, what stays, and what would reopen single-threaded wasm

A review of the compute path against the synthetic suite (`pnpm bench`, `docs/BENCHMARKS.md` "Synthetic suite") `[M2Max]`. On a 5 M-tet mesh in wasm, the disk read plus the step before parsing is 66 of 640 ms for 180 MB of geometry, and 146 of 1,040 ms for 416 MB with fields. Parsing is 144 and 382 ms. Preparation after parsing is 432 and 512 ms. Peak wasm heap is 1.96× and 1.60× the file.

- **Streaming `.msh` parse: not now.** It can hide only the read and the pre-parse step, 10–14 % of a load. Its real gain is memory: the input bytes are 51–62 % of the peak heap. No reference file comes near §9.2's ceiling (the worst case is ≈ 1.56 GB live). Reopen when a file nears the 4032 MiB ceiling.
- **On-disk cache of prepared meshes: not now.** It writes hundreds of MB per mesh to the user's disk and needs a worker-side write path through §5's allow-lists. Preparation, the step a cache would skip, is about 0.5 s on a 5 M-tet mesh. Reopen if a routine open is dominated by preparation, and put the cache only in the OS cache directory, size-capped.
- **Removing the UI thread's copy of a volume (§5 rule 2): not now.** Probes, the histogram, regions, the volume editor and §13's host all read `VolumeDataset.data` synchronously. Moving them is a frozen-interface rewrite for memory that matters only on very large volumes. `host.scene.sampleVolume` as a §6.5 op stays on the roadmap.
- **Single-threaded wasm (2026-08-27) is amended, not reversed.** Its "permanently" assumed a plain-browser target, which 2026-09-13 retired. The route to threads and more than 4 GiB is now native Rust (an Electron utility process or a native module with `rayon`), not wasm threads. That route costs per-platform native builds, signing, and losing the identical wasm under engine tests. **Reopen it when a real file exceeds §9.2's budgets, or when a routine operation waits more than ≈ 5 s.** Neither happens today.
- Kept, with their original reasons: worker-per-dataset with `terminate()`, the custom engine over NiiVue, no utility worker, a non-cancellable `buildTopology`, and no COOP/COEP.

## 2026-12-15 — The website runs the engine in the page, on small files it ships (§1)

The home page shows the product instead of describing it: five scenes (a field on the cortex, an atlas, a tractogram, a cut-open head, and the four linked panes, which switch between atlas, field and tracts at one point) drawn live by `packages/engine`, which `website/` now depends on as `@tetravox/engine: workspace:*`. No new third-party package comes with it. `vue`, which the site's components import and VitePress already installed, is now declared: undeclared, VitePress links it in for the length of a build and removes it again, so two builds at once broke each other.

**This is not the browser embed coming back.** 2026-09-13 retired embedding Tetravox in other applications' pages, and that stands: there is no protocol, no message transport, no loader for a visitor's files and no compatibility promise. The scenes are part of this site, built with it, and change with the engine in the same commit; `pnpm typecheck` now covers the site, so a change to the engine's interface that breaks a scene is red before a page is. The site also builds the engine with Vite 5 (VitePress 1.6), not the app's Vite; `website/.vitepress/config.ts` drops the one worker option Vite 5 cannot parse and fails the build if that line of the engine changes.

**What a visitor downloads** is prepared by `website/scripts/demo/build.py` from the SimNIBS example head and an OpenNeuro tractogram, and committed under `website/public/demo/` with its `NOTICE`, because the sources are not on a CI machine: 6.8 MB in all. Each scene fetches its own files when it is opened, scrolled to or switched to. The linked panes' fibres are tracked by that script through ernie's own diffusion tensors: the OpenNeuro tractogram is another person's brain and may not be drawn over ernie's scan.

**What it costs** `[MEAS]` (production build, headless Chromium, M2 Max): a first visit to the home page downloads 3.5 MB with the first scene running, two thirds of it the engine's WebAssembly and the cortex, and 0.75 MB without it; the first live frame comes 0.3–0.4 s after navigation from a local server; a scene nobody is moving draws nothing. On a software renderer, a touch screen or a data-saving connection the scene waits for a press, and without WebGL 2 its still picture stays. `website/tests/weight.spec.ts` holds the download budgets and that a guide page never fetches the engine; `live.spec.ts` holds the drawn pixels, the read-out and the left/right marks.

Rejected: *a recorded video* (it cannot be turned, and turning it is the point); *a third-party web viewer* (it would show somebody else's renderer); *the app's own sample data* (tens of megabytes before the first picture).

## 2026-12-16 — Electrodes stand on the skin as solids with a normal, not as bigger balls (§7.2)

A ball whose billboard was depth-tested at its centre lost its lower half to the scalp: every electrode on a head read as a half-moon sunk into it. A bigger ball only hides more skin and still says nothing about which way an electrode faces. An electrode is a short solid standing on the surface, so `disc`, `eeg-electrode` and `stim-electrode` are drawn as instanced profiles of revolution with a foot and an axis, and the worker finds both (`seat_points`, §6.3). `sphere` keeps its shape and gains true depth instead.

**Profiles in code, not a mesh.** The sizes follow the two electrode models used in the maintainer's source-reconstruction work, redrawn from their dimensions; no mesh is copied. A profile is a dozen `[r, z, tone]` nodes in `derived/electrode.ts`, built once per shape, with no asset to license or load and every size a multiple of `radiusMm`. The EEG cap is flat inside its ring: a 0.015 R step there was a wall seen edge-on and rasterised as speckles.

**The outermost surface for the two electrodes.** The nearest triangle of any tissue put 119 of the 187 GSN points moved 5 mm inside ernie's skin on the skull or deeper, where they vanished (`seat_points_matches_simnibs_on_ernie`). An EEG or stimulation electrode is on the skin by definition, so those two shapes take the mesh's outermost tag when it is within reach. Outermost is decided on boxes, which needs no topology: the tag with the largest box diagonal, if that box grown by `reach` holds every other tag's box. The growth lets the electrode and gel tags of a SimNIBS simulation mesh stick out of the scalp; a mesh of two heads side by side has no outermost tag and falls back to the nearest. `disc` keeps the nearest surface, so a disc placed on a cortex stays on it.

**Between meshes, the net's own head first.** The same box rule between open meshes, growth included, gave a net to the wrong head: with a slightly larger head open, even hidden, hardly any electrode of the smaller one's net stayed on it. In two of the six pairs of the four heads at hand one head sticks out of the other's box by only 5.4 and 7.6 mm. So the growth between meshes is 1 mm, which still holds skin and brain in two files together (the skin's box clears the inner tissues by as little as 0.23 mm, at the cut through the neck), and a mesh that at least half of the net's points already lie on comes before any box. A net on its own head touches it with every point; pushed 0 to 9 mm under the skin it touches an inner tissue with at most 40 % of them, so half tells the two apart.

**Outward from the surface's own winding.** "Away from the middle of the mesh" drew TP10 and TP10h of the SPM12 net into the ear: near an ear, a jaw or a neck the middle is on the wrong side. Each tag votes once, `Σ cross·(centroid − centre)` against `Σ |cross|·|centroid − centre|`. For a closed surface the sum does not depend on `centre` (it is six times the enclosed volume), so its sign says which way the winding faces. At a share of 0.05 or more the winding times that sign is outward. Below it the winding is too mixed to trust and the old rule stays. Ernie's scalp scores 0.76, its grey and white matter 0.28 and 0.11, so the threshold must stay low; its spongy bone, at 0.044, keeps the old rule. Checked against SimNIBS's tetrahedra rather than any winding: of the 1,689 points of the 13 shipped nets, the tetrahedra decide 1,687 (a probe 1 mm out lies in no tetrahedron and 1 mm in lies in one). All 1,687 face outward now, against 1,686 with the old rule; the one it got wrong is TP10h. The two the tetrahedra cannot decide are TP8 and TP10, which have no tetrahedron within 2 mm either way along their patch normal; there the vote turns TP10 outward, where the old rule turned it into the ear.

**What it does not catch.** SimNIBS's skin surface runs on into the nose, the sinuses and the ear canals under the same tag. A point on the skin is not affected: of the 2,339 points of the nets shipped with ernie and MNI152, all stand where they are. Pushed 5 mm under the skin, 51 of ernie's 1,689 and 32 of MNI152's 650 stand more than 5 mm from where they belong: 35 and 23 of them beside the ears, the rest at the front, on the wall of a sinus (with the nearest surface of any tissue it was 1,193 and 528). Leaving out the walls that face the middle of the head was tried and dropped: on ernie it took the points facing the wrong way from 32 to 20 and no further, because a cavity has walls facing every way. Telling a cavity from the outside takes a visibility test per point, too much for a net that is 5 mm wrong.

**Per point, and a seat that stays.** The smallest median distance chose one mesh for a whole layer, so two meshes side by side could not both seat their own points: the choice is per point. The store used to drop a net's seat whenever `points` was a new array. Recolouring one point then made every electrode jump off the skin and back, and sent a request each time. The seat is now keyed on what it depends on: the meshes and their transforms, the positions, the patch radii and the outermost flag. While an answer is on its way an unmoved point keeps its seat, a moved one keeps its normal at its new place, and a new one takes the fallback. In a 3D pane the ring, hover and click follow the drawn solid (its middle), and names follow it by (foot − position), since the file's position can be up to 10 mm away. A coordinate past a kilometre or not finite is left unseated, and a radius is capped there: on wasm32 an absurd spread, like an infinite radius, made a grid size zero and the panic killed the mesh's worker.

**Other choices.** The chosen mesh wins whether or not it is shown, so hiding the skin does not move the electrodes. A tet-only mesh has no stored triangles and seats nothing; points then face away from their centroid. Housing grey `(0.17, 0.172, 0.19)` with a rim term, and the point's colour × 0.82, so a black foot keeps a silhouette and a lit cap never clips to white. The underside carries the colour too, because through a see-through head it is all one sees: a base in the housing's tone made every electrode of a montage a black blob from the far side. The solids are drawn before the translucent sheets, and the two markers after them: an electrode behind a see-through brain kept its full colour at every opacity below 1 and read as standing in front of it, while a contact inside a glass brain must stay readable. The engine's default shape for a `.geo` net is the ball, so a job or a scene without a shape keeps its balls, which 3D now shows whole; the app's opening look for a net a person opens is the EEG electrode.

**Cost** `[M2Max]`, best of five: 187 points on ernie's 1,113,887 triangles take 50 ms native for a net near the skin and 62–66 ms for one 5 mm inside it, where more triangles are in reach. In wasm under Node, 256 points take 77 ms and 92–95 ms. The outermost rule costs nothing extra on the same points, because both rules keep each point's nearest triangle of every tag: which tag is outermost is known only when all boxes are. The work is one linear pass over the triangles, which also accumulates every tag's box and vote and looks up a per-cell list of nearby points by each triangle's centroid. A second pass covers the ~0.2–0.3 M triangles within reach plus patch.

Rejected: *bigger or offset balls* (still sunk, still no direction); *a normal from the points alone* (wrong on a cheek or the neck); *the shown mesh only* (toggling visibility would move every electrode); *the outermost tag for every shape* (a disc on a cortex would jump to the scalp); *a stricter vote threshold* (it would drop a folded cortex back to the centre rule).

## 2026-12-16 — An EEG electrode is 1 cm across and 6 mm tall, in the app and in every picture (§7.2)

The maintainer's size. The profile is 1.2 R high instead of 0.95 R, every height above the skin scaled alike, and the app opens a net at `radiusMm` 5 instead of 4; the ernie EEG sample too. The engine's own default stays 4 mm, the ball's, so a job without a radius is unchanged. The site's pictures had used 5 to 9 mm for legibility; they now use 5 everywhere, because an electrode out of scale with the head misleads about what it covers.

**The cut's edge is at most 0.08 R.** It was one CSS pixel whatever the zoom. In a small pane that is 1.3 mm, more than the cap's half height, so the edge replaced the fill: a dark cap on a coloured foot, the reverse of the 3D view.

## 2026-12-17 — A volume that cannot be read correctly is refused with the remedy, never drawn wrong (§3, §5, §6.1, §9.2)

Twenty-six OpenNeuro diffusion files opened correctly in v0.9.1, and a survey of 73 synthetic files found how the readers failed on the rest. Some failures were silent: `dim[1] = 0`, `dim[0] = 0` and a singular or NaN sform opened as a layer that drew nothing, and `vox_offset 0` read voxels from inside the header. The others gave messages a user could not act on: a 2.1 GB series read for a minute and then said "Array buffer allocation failed", a `.hdr` said "unrecognised mesh format", and concatenated gzip said "Junk found after end of compressed data". Each now opens where nibabel, FSL or MRtrix3 put it, or is refused with what to run. `testdata/dwi/` holds one file per case, and its expected values come from nibabel reading the files back.

**Where the tools disagree, follow the one that is right for the file.** A singular sform is kept by nibabel, which then cannot place anything. MRtrix3 skips it for the qform, and so does Tetravox now; the skipped form is named in `affineSkipped`, so `affineSource` stays the one word `fromMeta.ts` matches. `vox_offset 0` in a single file is read from byte 0 by nibabel, FSLeyes and MRtrix3, so their first voxels are the header. FSL's command-line tools read it from byte 352, where the fixture's data is; `fslmeants` reads the marker as 1497.26. With no forms at all Tetravox keeps `diag(pixdim)`, as FSLeyes does; nibabel's Analyze fallback flips x.

**A size limit, not a bigger buffer.** Chromium allocates no `ArrayBuffer` larger than 2³¹ − 2²¹ bytes, and on the packaged app a file 4 MB over that failed only after it had been read in full. The worker now reads the size from the header in the first 544 bytes and refuses at once, naming how many volumes fit and the `fslroi`/`mrconvert` command that extracts them. Streaming frames into wasm would lift the limit; that change goes through every reader, so it is on the roadmap and not here.

**gzip as gzip readers do.** Every member is read and zero padding is ignored, as `gzip -d` and Python do. `DecompressionStream` stops after the first member, so on that one error the worker hands the undecoded file to `flate2`. Every stream error is `io`; one used to arrive as `panic`, which poisons the worker.

Rejected: *a warning that still opens a >2 GiB file* (it cannot open); *nibabel's reading of `vox_offset 0`* (it draws the header); *guessing an affine when none is usable* (a picture in the wrong place is worse than none); *silently keeping only the first gzip member* (a truncated volume that looks whole).

## 2026-12-17 — MRtrix3 tensors open as such, a wrong order says so, and a 4D frame's editor reads that frame (§4.4, §6.1, §7.3, §7.5)

**MRtrix3's order is an option, not a conversion.** `dwi2tensor` writes xx,yy,zz,xy,xz,yz in world axes. Read as FSL, nine real fits drew 0–19 % of their tensors, so a user of MRtrix3 had to run `mrconvert` or see a nearly empty slice. `order: 'mrtrix'` reads the file as written, and the editor pairs it with the world basis. `testdata/dwi/tensor_mrtrix_order.nii.gz` is `tensor_fsl.nii.gz` in that order and those axes, and it draws texel for texel as its source.

**Say when the order is probably wrong; do not switch it.** A real fit is 98–100 % positive definite in its own order and 0–19 % in another, so "fewer than half of at least 16 non-zero tensors" separates them with room either side. The engine then names the order each producer writes. Choosing an order for the user from the same count was rejected. A noisy or masked fit near the threshold would change interpretation on its own, and a six-frame time series must never become tensors because its numbers happen to look like them (§7.3).

**The editor reads the frame on screen.** The histogram, the percentile presets and the threshold editor were given volume 0's `Stats` whatever frame was shown, so 1–99 % on a diffusion-weighted volume took the b0's range, well above the weighted volume's own, and drew it dim. `Engine.layerStats` returns the frame's own; the shell mirrors it into the store when the frame first draws, because its `Stats` arrive with its texture after the step that asked for it. The window is not refitted on a step. Refitting would make every volume look alike and hide the attenuation a user steps through a series to see; a preset applied afterwards fits the frame on screen.

Rejected: *auto-detecting the order* (above); *refitting the window on every frame step* (volumes no longer compare); *a frame-stats field on `VolumeLayer`* (a derived value the scene would serialize and could hold stale).

## 2026-12-18 — A diffusion series over 2 GiB opens, one volume at a time (§4.3, §6.4, §6.5, §9.2)

The maintainer wants files over 2 GiB to open. Two ceilings rule out one array: Chromium allocates no `ArrayBuffer` over 2³¹ − 2²¹ bytes, and a wasm32 allocation stops at 2³¹ − 1. Many smaller buffers are fine: one worker held 300 buffers of 14.6 MB, 4.09 GiB in all, without error `[MEAS]`. So the worker keeps each volume of such a series in its own buffer as the file streams past, and wasm only ever holds one volume. It reads that volume as a one-volume file, the series' own header with its volume count set to 1, so every reader, the affine rule, the scaling and the label detection are the code every other file goes through. The fingerprint is `tvxfp1` over the same three windows `tvx_core` reads, so a session that names the file still finds it.

**The probe reads the frame on screen.** Each `volumeFrame` of such a series returns that volume's samples, and the UI thread keeps the last four beside volume 0. Keeping every volume there would be the same 2 GiB again. The GPU drops a frame's texture with its samples: an ordinary series keeps every frame it has shown, which for a 16 GiB series stepped end to end would be 8 GiB of R16 textures.

**What it costs, and the ceiling.** Moving to another volume re-reads it into wasm, a copy of one volume (14.6 MB for a 1.25 mm series). Peak memory is the file plus a few volumes: the worker's copy for wasm, wasm's own, and the four the UI thread keeps. A file over 16 GiB is still refused from its header: past that, a 16 GB machine would swap.

**Refused on such a series:** tensor glyphs, since the six components of one voxel are in six volumes, and isolating a mesh by it as a label volume. A `.mgz` keeps the limit, because wasm inflates it. A `.nii.gz` with voxels in gzip members after the first is refused with the command that rewrites it, since Chromium's inflater stops at the end of the first member and wasm can no longer be handed the whole file.

Rejected: *a `SharedArrayBuffer`* (no threads, §1); *wasm64* (Rust's `wasm64-unknown-unknown` is a tier-3 target that needs nightly, which §10 forbids); *mapping the file through the main process* (raw bytes never cross IPC, §5); *a downsampled preview* (a different image from the file's); *keeping every frame on the UI thread* (the same ceiling); *re-reading the file from disk for each volume* (a `.nii.gz` would be inflated from the start every time).

Evidence: `packages/wasm/src/framed.test.ts` reads ten committed 4D fixtures (NIfTI-1 little- and big-endian, NIfTI-2, 5D, scaled, `vox_offset 0`, MGH) with the limit lowered to one volume. Every volume's samples, `Stats` and texture bytes equal the whole-file read, and so do the fingerprint, for a file over 8 MiB too, and the header JSON.

## 2026-12-18 — Tetravox is licensed under GPL-3.0-only, from 0.10.0

The maintainer chose the GNU General Public License, version 3, for the whole repository: the app, the engine, the crates, the Python client and the extension SDK. Releases up to 0.9.1 stay under the MIT License they were published with; that grant cannot be withdrawn. Every commit is the maintainer's, so no other contributor had to agree.

**`GPL-3.0-only`, not `-or-later`.** "Version 3" is what was asked for. Widening it later is possible; narrowing is not.

**What it means for the parts.** The runtime dependencies are all under permissive licences that GPL-3.0 code may include. An extension runs inside the app, so a new one needs a GPL-compatible licence; the sEEG and Tract tools extensions are MIT, which is one. Sample data and fonts keep their own licences. Every installer now carries the licence text (`LICENSE.txt` in the app's resources); none did before.

## 2026-12-22 — The SimNIBS sample data is CC BY-NC 4.0; the code stays GPL-3.0-only

The catalogue and the demo NOTICE called the SimNIBS example head GPL-3.0, after the LICENSE of its repository. The
v4.1 release notes and the `readme.txt` in its zip say CC BY-NC 4.0. The terms that come with the data, the stricter
ones, are followed. `NOTICE` at the root lists the data that the code's licence does not cover.

## 2026-12-21 — A browser bundle for the maintainer's own TI-Toolbox website, and for nothing else (§1)

The TI-Toolbox website gets a page that computes a field in the browser and shows it in slices and in 3D. The viewer it needs is this engine, and that site is built with Jekyll, which cannot compile it. `pnpm bundle` therefore writes the engine as one ES module, its worker and its wasm (`packages/engine/bundle.config.mjs`), and the site commits a copy whose `README.md` names the version and commit it was built from.

**This narrows 2026-09-13's native-only decision for one consumer; it does not reverse it.** That decision retired embedding Tetravox in other applications: a protocol, a message transport and a promise to keep both working. None of that returns. The bundle has no interface of its own, is attached to no release, is published to no registry, and promises nothing between two copies: the site updates by replacing the folder and testing its page. The desktop app stays the product and the way another application shows its data.

**Built with what is here.** The app's Vite builds it, so there is no new dependency. It is not Vite's library mode, which would inline the worker and the wasm as text; with a relative base, the module finds its worker and the worker finds its wasm wherever the folder is served. It needs no cross-origin isolation, because the engine uses no threads (§1).

Rejected: *an iframe of the documentation site's live scenes* (they show fixed files and take no values); *an npm package* (that is the compatibility promise); *a second viewer on the website* (NiiVue, or a canvas of its own: two renderers to keep in agreement with each other).

Evidence: `packages/engine/test/e2e/bundle.spec.ts` builds it, serves the folder alone under a nested path, loads it into a plain page and reads a voxel back.

## 2026-12-21 — The 3D view can draw some of the slice planes, not only all of them (§4.5)

A cut head shows its inside on one plane. The 3D view drew the axial, coronal and sagittal planes together or not at all, so a head cut at an axial plane had the other two standing above the cut. `View3D.slicePlanes` names the planes to draw.

**On the 3D view, by pane id.** The planes are the slice panes' planes, so their ids are the names that exist, and an oblique pane is chosen like any other. Two layers on one plane must share it (§7.3), so a list per layer would add nothing but a way to separate a scan from the field over it. Absent means all, which keeps every saved scene as it was.

`View3D.showSlicePlanes` looked like the place for this and is not: no code has ever read it, the engine starts it `false` and the app's stand-in engine `true`, so giving it a meaning now would change scenes already saved. It stays, documented as unread.

The desktop app has no control for it yet: its **Slice planes** switch still means all three. The field is in place for one.

Rejected: *clipping the volume by the surfaces' planes* (a slice plane that is cut away is still computed, and the volume layer has no clip); *unlinking a pane to move its plane out of the way* (2026-12-12: the 3D planes follow the shared cursor only).

## 2026-12-21 — A loaded volume takes new values in place (§4.7, §6.5.2)

A map that is computed while the user watches could only be shown by opening a new dataset for every step: new ids, layers added again, settings copied over, and a worker started and stopped each time. `Engine.setVolumeValues(id, values)` replaces the samples behind the dataset, and everything that is not a value stays.

**General, not made for one page.** The first caller is a web page that adds up precomputed fields as a slider moves. The same call serves a leadfield or a statistic recomputed on a grid, a streamed or filtered map, a label map being edited, and an extension module that computes a volume. It knows nothing of where the numbers come from.

**The worker keeps the samples too**, because marching cubes, label centroids and streamline sampling run there. A swap on the UI thread alone would have updated the slices and left the 3D surface showing the old map. So it is an op, `volumeSetValues`, and a new export. `volume_load_frame` was close, but it parses a file, scans it for labels and copies the samples back, and has already replaced the volume when a later step refuses it.

**`isLabel` and the intensity window are kept.** A slider that passes through zero must not turn a map into an atlas, or rescale its colours under the user. A caller who wants a new window sets it from `ds.stats`.

**A superseded call resolves with the newer one** instead of rejecting `cancelled` as the raw op does. The caller is a slider; being overtaken is normal, not an error to catch on every step.

**The caller's array is copied, not taken**, so a page can compute into one buffer. The copy goes to the worker and comes back as `VolumeDataset.data`, so it is the only one the UI thread makes.

**The texture is made again, not written into.** Formats with a scaled code (R16) can change scale with the values, and one path serves every format. Measured on an M2 Max with float32 maps: 2 mm (91 × 109 × 91) 8 ms from call to landed, 1 mm (182 × 218 × 182) 60 ms, of which the UI thread is held at most 4 ms and 6 ms in Chromium, 3 ms and 15 ms in WebKit. Keeping the texture has little left to save. Five hundred updates of the 2 mm map left the page's heap and the worker's where they were (21 MB and 16 MB); a new dataset per step, with the old one removed, took 32 ms a step instead of 9.

**`volumeSource` builds the first one.** The `bytes` source already opens a volume from memory; what was missing was its 352-byte header, which four test files each wrote by hand. It adds no second way in, and a map opened as zeros is a label volume, as such a file would be.

Not built: *colouring a surface by a volume's values*. The engine has no cheap general path for it, and it is a choice of its own (sampling the texture in the mesh shader, or values per vertex from the worker).

Rejected: *4D and `framed` series* (no caller; which frame, and what happens to the others, has no obvious answer yet); *a new grid or type* (that is a new dataset); *saving the values with a scene* (a scene names files, §4.6).

Evidence: `packages/engine/test/e2e/volume-values.spec.ts` covers the probe and pixels on a sheared grid, refusals, 30 rapid calls with live GL objects counted, a 3D surface that follows, and an isolation that follows. The texture swap, the texture's release, the 3D surface and the isolation were each removed in turn, and a test failed each time.

## 2026-12-21 — A host may turn the RAD/NEU badge off; a scene may not (§4.5, §8)

The badge could not be hidden, so that no image of a brain is shown without saying which side is which. A teaching page that draws its own L and R says it already, and the badge there is an abbreviation its reader does not know. `Annotations.conventionBadge` is now a boolean, on by default.

What the rule protects is kept. The desktop app has no control for it. A saved scene always says `true`, also for an older build, and loading one leaves the live value, so opening a file can never remove the badge. A screenshot always carries it, because an image that leaves the page leaves its marks behind.

Rejected: *an option of `create`* (every other annotation is in `setAnnotations`; a second place to look for one of them).

## 2026-12-21 — The page compiles the wasm once and its workers share the module (§5 rule 1, §6.5)

Every dataset worker fetched and compiled the 1.17 MB module for itself. A web page that opens six files asked its server for it six times, because the requests start together and a server without cache headers gives the browser nothing to reuse. The desktop app reads it from disk but compiled it as often.

`shareWasm` fetches and compiles on the first dataset and posts the `WebAssembly.Module` to each worker. A module is code and holds no state, so what rule 1 protects, one instance and one memory per dataset, is unchanged. The worker is told first that a module is coming, so it can be created at once, and a request sent before the module arrives waits for it.

If the page cannot compile it (a server that does not send `application/wasm`), the workers load their own as before.

Rejected: *`cache: 'force-cache'` in the worker* (a development server would go on serving an old build, `tetravox://` has no HTTP cache, and it saves no compile); *a request that carries the module* (the first request would wait on the page, and cancelling a load that has not been sent would need its own path).
