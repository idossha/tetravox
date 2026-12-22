---
layout: page
title: Architecture
permalink: /ARCHITECTURE.html
nav_order: 7
---

# Tetravox — Architecture Contract

> Desktop viewer for **voxel volumes** (NIfTI, FreeSurfer MGH/MGZ, NRRD, MetaImage), **finite-element /
> surface meshes** (Gmsh `.msh`, GIfTI, FreeSurfer, STL/PLY/OBJ) and **precomputed tractograms** (TRX, MRtrix
> TCK, TrackVis TRK) with a linked **3D view + sagittal/axial/coronal 2D slices**. macOS + Linux.

This file is the **contract**. Deviating from it requires editing this file in the same commit and appending
an entry to `docs/DECISIONS.md`. Section numbers are cited from code comments and tests — do not renumber.

Project documentation stays in the core Markdown roster: this contract states current behavior,
`docs/DECISIONS.md` records intent and rationale, `docs/ROADMAP.md` tracks open work, and the existing
purpose-named manuals hold operating and verification guidance. Consolidate task notes into those
files; do not create dated requirement, plan, or report Markdown. Capture assets and their executable
jobs/manifests remain separate from prose. This prevents parallel histories from drifting.

Measured figures live in `docs/BENCHMARKS.md`; this file states the *rules*, and quotes a number only where
the number is the reason for a rule.

---

## 1. Stack decisions (settled)

| Concern | Decision | Why |
|---|---|---|
| Shell / packaging | **Electron ≥ 42** (electron-vite, electron-builder → `.dmg`, `.AppImage`, `.deb`) | One Chromium build ⇒ identical WebGL2/ESSL **semantics** on macOS and Linux. *Not* identical GPU availability: Chromium M137 removed the automatic SwiftShader WebGL fallback, so a blocklisted driver yields `getContext('webgl2') === null`. The floor is 42 because Electron supports only the latest three majors, and because 42 is where the `electron` package stops shipping a `postinstall` (§12.2). Tauri's WebKitGTK WebGL2 is inconsistent — rejected. |
| Rendering | **Custom WebGL2 engine in TypeScript** (`packages/engine`), no three.js, no NiiVue | Small specialised primitive set (3D-texture slices with N composited layers, tet clip + exact caps, ID picking). One context / one depth buffer for volumes *and* meshes. WebGPU is a later backend behind the `GpuBackend` boundary. |
| Heavy compute | **Rust → WASM** (`crates/`), **one worker + one wasm instance per dataset** | Parsing 184–497 MB `.msh`, face extraction over 4.7–13.2 M tets, plane cuts, marching cubes, isolation masks. The pure-Rust crates carry no wasm-specific code, so the same code builds native/CLI. |
| WASM threading | **Single-threaded, permanently** | wasm threads need `SharedArrayBuffer` ⇒ `crossOriginIsolated` ⇒ COOP/COEP, plus `-Zbuild-std` on nightly, and nightly is forbidden (§10). Parallelism is worker-per-dataset. `rayon` is not a dependency and must not become one. Reopened only by a file over §9.2's budgets or a routine wait over ≈ 5 s, and then as native Rust, not wasm threads (`docs/DECISIONS.md` 2026-12-15). |
| Cross-origin isolation | **Not enabled.** `tetravox://` is served **without** COOP/COEP | Follows from single-threaded WASM. The consequence is load-bearing and stated once here: **`SharedArrayBuffer` is `undefined` in the workers.** A synchronous wasm call therefore cannot be signalled from another thread, so cancelling an in-flight call is `worker.terminate()`, never a polled abort flag (§5 rule 6). |
| UI | **React 19 + TypeScript + Tailwind**; small Zustand store | UI is chrome only — all rendering is imperative in the engine. |
| Math | `gl-matrix` | Column-major `mat4` as `Float32Array(16)`. |
| Tests | `cargo test` · `vitest` · Playwright (Chromium headless **and** Electron) with **analytic pixel assertions + goldens** (§11) | An agent cannot judge a PNG; it can judge a number. |

**Non-goals:** WebGPU, DICOM, 4D playback (loading a 4D NIfTI and picking a volume index *is* in
scope), **third-party runtime-loaded plugins** (first-party extensions, downloaded
through File ▸ Extensions…, are §13), computing tractography (tracking, streamline editing or
virtual-dissection drawing, connectome computation), wasm64, wasm threads, two-file `.hdr`/`.img`. (Auto-update left
this list on 2026-08-31 — narrowed, not simply withdrawn: §12.4's updates are opt-in per click,
and *unattended* download-and-install stays a non-goal. **Tractography was narrowed on 2026-11-05**:
*displaying, filtering, probing and field-mapping precomputed tractograms* is in scope, §4.3, §4.4, §6.3.1 and
§7.4.1. No layout, file name or field name of any particular toolbox may be assumed. Selecting streamlines by
region and browsing a connectome are extensions on `scene.tracts`, §13.1, and stay out of the application.)

**Native-only integration (2026-09-13).** The browser embed and postMessage contract are retired.
External applications open local `.tetravox.json` files through the native executable; batch rendering
uses `--job`. External applications may also use the native scene API below. Workers retain HTTP loading for engine tests and existing dataset sources. Remote browsing
and Range requests remain outside scope. Native and test hosts share the WebGL2 engine, and so do the
documentation site's own scenes, over the same HTTP loading; the site is not an integration surface.
**One narrow exception (2026-12-21):** `pnpm bundle` builds the engine as one ES module with its worker and
wasm beside it, for the maintainer's own TI-Toolbox website, which pins a copy. It is the engine's ordinary
interface and nothing more: no protocol, no published package, no compatibility between copies.

---

## 2. Repository layout (pnpm + cargo workspaces)

```
tetravox/
├── Cargo.toml / Cargo.lock       # cargo workspace; lockfile committed and FROZEN (§12.3)
├── package.json / pnpm-lock.yaml # pnpm workspace root; lockfile committed and FROZEN
├── rust-toolchain.toml           # pinned stable; nightly is forbidden
├── crates/
│   ├── tvx-core/                 # shared types: Plane, BitMask, Field, LabelTable, Aabb, Error, ProgressSink
│   ├── tvx-nifti/                # NIfTI-1/2, MGH/MGZ, NRRD, MetaImage readers (+gzip), stats, GPU payload selection
│   ├── tvx-mesh-io/              # Gmsh .msh v2/v4.1, .msh.opt, .geo/.pos views, GIfTI, FreeSurfer, STL/PLY/OBJ, VTK, OFF, MEDIT
│   ├── tvx-geom/                 # surfaces, boundary extraction, Morton order, tet blocks, plane cut, isolation,
│   │                             #   marching cubes/tets, elm↔node, contours, point location, orientation
│   ├── tvx-tract/                # TRX, TCK, TRK stream parsers; display budget; GPU packing; tangents (§6.3.1)
│   └── tvx-wasm/                 # wasm-bindgen bindings (handle-based) → packages/wasm/pkg (git-ignored)
├── packages/
│   ├── protocol/                 # @tetravox/protocol — worker envelope + every op args/result type (§6.5). FROZEN.
│   ├── wasm/                     # @tetravox/wasm — HAND-WRITTEN package.json; imports ./pkg/tvx_wasm.js
│   ├── engine/                   # @tetravox/engine — WebGL2 renderer, scene model, views, interaction, colormaps
│   └── app/                      # @tetravox/app — Electron main/preload/renderer (React UI), packaging config
├── python/                       # the automation client (docs/AUTOMATION.md)
├── testdata/                     # synthetic fixtures from scripts/gen-fixtures.py + manifest.json (committed)
├── scripts/                      # build-wasm.sh, gen-fixtures.py, bench.ts, refvalues/, reference/
├── docs/                         # ARCHITECTURE.md (this), DECISIONS.md, ROADMAP.md, TESTING.md,
│                                 #   BENCHMARKS.md, USER_GUIDE.md, AUTOMATION.md, MANAGED-MODE.md
└── .github/workflows/ci.yml      # the matrix in §12
```

Rules:
* `packages/wasm/pkg` is **never** a pnpm workspace member. wasm-pack writes a `pkg/package.json` named after
  the crate and a `pkg/.gitignore` containing `*`; the hand-written `@tetravox/wasm` wraps it. `pnpm wasm` is
  a prerequisite of `pnpm build` / `pnpm test` / `pnpm typecheck`.
* `wasm-bindgen` is pinned exactly in `Cargo.toml` and wasm-pack's version in `scripts/build-wasm.sh`.
* Real-data tests are gated by `TETRAVOX_TESTDATA`. Skipped, not failed, when unset.

---

## 3. Coordinate conventions

* **World space = scanner RAS millimetres.** Everything renders in world space.
* Volume `affine: mat4` maps voxel index `(i,j,k,1)` → world. Voxel centres are at integer indices. Source
  order: `sform` when `sform_code > 0`; else the **qform** rebuilt from `(quatern_b, quatern_c, quatern_d)`
  with `a = sqrt(max(0, 1 − b² − c² − d²))`,
  ```
  R = [[a²+b²−c²−d², 2(bc−ad),     2(bd+ac)    ],
       [2(bc+ad),     a²+c²−b²−d², 2(cd−ab)    ],
       [2(bd−ac),     2(cd+ab),    a²+d²−b²−c²]]
  M[:3,0] = R[:,0]·pixdim[1];  M[:3,1] = R[:,1]·pixdim[2];
  M[:3,2] = R[:,2]·pixdim[3]·qfac        where qfac = (pixdim[0] < 0 ? −1 : +1)
  M[:3,3] = (qoffset_x, qoffset_y, qoffset_z)
  ```
  else `diag(pixdim[1..3], 1)`. **`qfac` applies to the third column only.** Every volume in the reference
  dataset has `pixdim[0] = −1`; dropping `qfac` costs 2.0 mm/voxel of affine error and an A↔P flip.
  **A form that cannot place voxels is skipped** (2026-12-17): an sform or qform with a non-finite entry or a
  singular 3×3 (`|det| ≤ 1e-12`) falls through to the next source, and `header_json` names it in
  `affineSkipped` beside the one-word `affineSource`. With no usable source (`pixdim` zero or non-finite
  too) the file is `Error::Parse("no usable voxel-to-world transform…")`, never drawn nowhere. nibabel keeps a
  singular sform and FSLeyes refuses it; MRtrix3 falls back to the qform for a NaN, as here
  (`testdata/dwi/hdr_sform_*`). With both codes 0 this is FSLeyes's reading; MRtrix3 centres the grid,
  and nibabel's Analyze fallback also flips x.
* **Matrix layout, once, for the whole contract.** A Rust `[[f64; 4]; 4]` is **row-major** (`m[row][col]`, so
  `m[i][3]` is the translation). A wire `Mat4x4` (§6.5.1) is **flat, length 16, column-major**, so
  `w[12..15]` is the translation: `w[col * 4 + row] = m[row][col]`. Every crossing of that boundary
  transposes. Nothing deserialised straight off the wire may be typed `[[f64; 4]; 4]` — §6.3's
  `LabelVolumeCriteria.world_to_voxel` is `[f64; 16]` for that reason.
* `scl_slope`/`scl_inter` are **not** folded into the samples (§6.1); they are carried and applied in the
  shader and in the CPU probe path.
* **Tractograms are delivered in world RAS mm, whatever the file stored** (§6.3.1), so they overlay any
  loaded volume or mesh in the same frame. TRX `positions` and TCK points already are; TRK `voxmm` goes through
  `vox_to_ras` honouring `voxel_order`. A file that cannot be placed is refused, never drawn at a guess.
* Gmsh/SimNIBS meshes are already in the subject's world mm; loaded as-is. GIfTI applies
  `CoordinateSystemTransformMatrix` when `TransformedSpace == NIFTI_XFORM_SCANNER_ANAT`. FreeSurfer binary
  surfaces are in *tkr-RAS*; with a companion volume apply `vox2ras · inv(vox2ras-tkr)`, else load as-is.
  **Node coordinates handed to the engine are always world mm with the file's transform already applied**,
  reported in `MeshMeta.appliedTransform`; `MeshDataset.transform` is a separate, user-editable *additional*
  transform starting at identity (§4.3).
* 2D views: the plane is **derived from the cursor and the view basis**, never stored (§4.5). Presets: axial
  `normal = +Z`, coronal `−Y`, sagittal `−X`; screen-up is `+Y` for axial and `+Z` for the other two. A plane
  and its opposite normal are the same plane — the sign picks which side the camera sits on — and
  `(+Z, −Y, −X)` is the only preset triple satisfying §11's three mandatory orientation tests.
* Handedness: `right = cross(up, normal)` in **neurological** (subject left on screen left, the default).
  `radiological` negates `right` only — a mirror about the vertical screen axis, never touching `up`. This is
  the only definition, and it is what makes the flag well-defined for oblique planes.
* Cursor = one world point shared by all views. `hover` is a second, transient world point (§8).

**The four coordinate spaces the read-out offers** (§8's selector is `Engine.coordinateSpaces()`):

* **World RAS** — always available.
* **Voxel `ijk`, per volume** — `inverseAffine · world`.
* **FreeSurfer `tkr-RAS`, per volume** — derived from dims and spacing alone: `vox2ras-tkr` discards the
  file's affine and rebuilds one with the volume centre at the origin and FreeSurfer's fixed direction
  cosines,
  ```
  vox2ras_tkr = [[-dx,  0,  0,  dx*Nx/2],
                 [  0,  0, dz, -dz*Nz/2],
                 [  0,-dy,  0,  dy*Ny/2],
                 [  0,  0,  0,        1]]
  ```
  and `worldToTkr = vox2ras_tkr · inv(affine)`. It is defined for **every** volume, which is also its trap:
  a 1 mm and a 0.5 mm volume of one subject are *different* tkr spaces, so a tkr triple is always reported
  with the volume it belongs to and never for "the scene".
* **MNI**, from a SimNIBS `m2m_*/toMNI/` folder, **affine and nonlinear reported separately, never merged**.
  `charm` writes no `MNI2conform_*DOF.txt` at all on the reference subject, so the affine space is commonly
  absent while the warps are present.
  * *Affine*: `MNI2conform_*DOF.txt` is a whitespace-separated, row-major 4×4 mapping **MNI → subject**, so
    world → MNI is the **inverse of the file**. 12-DOF is preferred over 6-DOF.
  * *Nonlinear*: a deformation field's voxel values *are* the target space's coordinates. Subject → MNI is
    subject mm → the field's voxel index through `inv(field.affine)`, then **trilinear** interpolation
    clamped at the edge. MNI → subject is not an inversion: it is the same forward sample of the *other*
    file, `MNI2Conform_nonl.nii.gz`, so typed entry is exact rather than a fixed-point iteration. Verified
    against SimNIBS to 1e-3 mm.

**Surfaces add two more read-outs.** A surface's **vertex index** is the row in the file's own pointset, and
it is shared by every surface of one hemisphere from one subject — which is what makes a `sphere.reg` →
fsaverage `sphere` lookup a property of the *hemisphere* rather than of the displayed surface.
**fsaverage is a lookup, not a transform**: with a subject `sphere.reg` and an fsaverage `sphere` both on
disk, the correspondence is the nearest fsaverage vertex to each subject vertex **on the unit sphere** —
both files normalised first, because their radii are 1 and ~100 and the radius spread swamps the chord
between true neighbours (§6.3). Nothing is bundled; the fsaverage subject comes from
`AppSettings.freesurferSubjectsDir` (§8), the **hemisphere comes from the file name** (`lh.` / `rh.`) because
a SimNIBS GIfTI pointset carries no `AnatomicalStructurePrimary`, and the read-out omits the row when it is
not there. An fsaverage coordinate is quoted in **fsaverage's own tkr-RAS** and labelled with the surface it
came from (`fsaverage lh.pial`) rather than called "RAS".

---

## 4. Data model (engine, TypeScript)

`packages/engine/src/scene/types.ts` is exactly §4.1–§4.6, with **zero imports**. Frozen (§12.3).

### 4.1 Primitives

```ts
export type vec2 = [number, number];
export type vec3 = [number, number, number];
export type vec4 = [number, number, number, number];
export type mat4 = Float32Array;                    // column-major, length 16 (gl-matrix layout)
export type quat = [number, number, number, number];
export type TypedArray =
  | Uint8Array | Int8Array | Uint16Array | Int16Array
  | Uint32Array | Int32Array | Float32Array | Float64Array;

export type DatasetId = string;
export type LayerId = string;
export type ViewId = string;
export type Handle = number;                        // wasm-side dataset handle
export type MaskId = number;                        // wasm-side BitMask handle

export interface Plane { normal: vec3; offset: number }   // keep side: dot(normal, x) + offset >= 0
export interface Aabb { min: vec3; max: vec3 }
export interface WorkerRef { readonly id: number }        // opaque; the engine owns the Worker

// Mirrors protocol `Phase` (§6.5). Duplicated deliberately: scene/types.ts has zero imports.
export type LoadPhase = 'read' | 'inflate' | 'parse' | 'topology' | 'index' | 'upload';

export type ColormapName =
  | 'gray' | 'viridis' | 'plasma' | 'inferno' | 'magma' | 'cividis' | 'turbo' | 'jet'
  | 'hot' | 'cool' | 'bone' | 'coolwarm' | 'bwr' | 'freesurfer-heat'
  | 'blue-cyan';                                    // default negative branch (§7.6)
```

**Colour range — one rule, one conversion point.** Every `vec4` used as a colour anywhere in §4 is **RGBA in
0..1 floats**. Everything Rust-side (§6.0 `LabelEntry.color: [u8;4]`, `MshOptions.tag_color`) and everything
on the §6.5 wire is **0..255**. The **only** place that divides by 255 is
`packages/engine/src/scene/fromMeta.ts`; nothing else in the engine and nothing in the app may convert.
`expectPixel` (§11) asserts 0..255 bytes, so the expected value for a tag-coloured pixel is the **wire**
`[u8;4]` — `round(engineColor·255)` and the wire value must agree exactly.

### 4.2 Scalar display model

```ts
export type Scale =
  | { kind: 'linear'; lo: number; hi: number }
  | { kind: 'heat'; min: number; mid: number; max: number;
      truncate: boolean; inverse: boolean; negative: 'mirror' | 'hide' | 'separate' };

export interface Threshold {
  lo: number; hi: number;
  symmetric: boolean;                 // compare |v| instead of v
  mode: 'hide' | 'clamp';
  softEdge: number;                   // width of the alpha ramp as a fraction of `hi - lo`; 0 = hard discard
                                      // `lo`/`hi` may be ±Infinity (an open bound, serialised as null); the
                                      // ramp is then a fraction of the layer's `scale` span instead (2026-09-18)
}

export type PercentileKey = '0.1' | '1' | '2' | '5' | '50' | '95' | '98' | '99' | '99.9';

export interface Stats {                            // always in PHYSICAL units (post scl_slope/scl_inter)
  min: number; max: number; mean: number;
  percentiles: Record<PercentileKey, number>;
  histogram: Uint32Array;                           // 256 bins over [histogramLo, histogramHi]
  histogramLo: number; histogramHi: number;
}

export interface LabelEntry { id: number; name: string; color: vec4 }   // 0..1
export interface LabelTable { entries: LabelEntry[]; byId: Map<number, LabelEntry> }
```

`LabelTable` is keyed by id, never indexed by id — SimNIBS/FreeSurfer ids are sparse and reach 530.

### 4.3 Datasets

```ts
export type GpuScalarFormat = 'R8' | 'R8UI' | 'R16' | 'R16UI' | 'R16F' | 'R32F' | 'RGBA8';
export interface GpuFormatInfo {
  format: GpuScalarFormat;
  scale: number; offset: number;      // physical = raw * scale + offset
  filterable: boolean;                // LINEAR is legal on this format on this GPU
  chunked: boolean;                   // uploaded as z-slabs (§7.3)
}

export interface VolumeDataset {
  kind: 'volume'; id: DatasetId; name: string; path?: string;
  dims: vec3; nvols: number;
  affine: mat4; inverseAffine: mat4; spacing: vec3; bounds: Aabb;
  dtype: 'u8' | 'i8' | 'u16' | 'i16' | 'u32' | 'i32' | 'f32' | 'f64' | 'rgb24' | 'rgba32';
  data: TypedArray;                   // RAW on-disk samples, nx*ny*nz*nvols, i fastest. Kept on the UI thread
                                      // for probes AND BOUNDED LOCAL READS; never re-sent to a worker.
  valuesRevision?: number;            // 2026-12-21: replacements by `setVolumeValues` (§4.7). Absent: as loaded
  framed?: boolean;                   // §9.2 (2026-12-18): read one volume at a time; `data` is volume 0's
                                      // only, and every reader goes through `datasets/frames.ts`. Absent: all
  sclSlope: number; sclInter: number;  // identity (1, 0) when the header says no scaling
  isLabel: boolean;
  labelIds?: Uint32Array;             // sorted unique ids, present iff isLabel
  denseIndexOf?: Uint32Array;         // id -> dense index, present iff isLabel
  labelTable?: LabelTable;            // §7.6's precedence: a lookup file, else assumed FreeSurfer, else absent
  assumedLabelTable?: LabelTable;     // 2026-11-06: present iff no file named the ids and §7.6's safety test passed
  labelTableFile?: string;            // 2026-11-06: base name of the lookup file behind `labelTable`
  stats: Stats;
  units?: string;
  gpu: GpuFormatInfo;                 // GPU *description*; the WebGLTexture lives in engine-private GpuResources
  headerJson: string;                 // every raw header field, for the UI header panel
  toTemplate?: TemplateSpace;
  worker: WorkerRef; handle: Handle;
}

export interface TemplateSpace {
  name: 'MNI152' | 'MNI305';
  kind: 'affine' | 'simnibs';       // 'affine' = derived from sform/qform_code 4; 'simnibs' = a toMNI/ folder
  matrix: mat4;                     // WORLD -> TEMPLATE. Identity when hasAffine is false.
  hasAffine?: boolean;              // false => `matrix` is a placeholder and the affine space is disabled
  affineFile?: string;              // e.g. 'MNI2conform_12DOF.txt', for the read-out's label
  nonlinearAvailable?: boolean;     // a warp exists ON DISK — the space is offered before it loads
  forwardFieldId?: DatasetId;       // Conform2MNI_nonl.nii.gz as a dataset: subject -> template
  inverseFieldId?: DatasetId;       // MNI2Conform_nonl.nii.gz as a dataset: template -> subject
}

export interface MeshFieldInfo {
  gmshViewIndex?: number;             // reliable static Gmsh view identity; absent when ambiguous
  name: string; source: 'node' | 'elm'; ncomp: 1 | 3 | 9; n: number;
  units?: string; partial: boolean;   // true when the file left gaps (filled with NaN, §6.2)
  stats: Stats;                       // of the magnitude when ncomp > 1
}
export interface MeshTag { id: number; name?: string; color: vec4; kind: 'tri' | 'tet'; count: number }
export interface OrientReport {
  components: number; openComponents: number; nonManifoldEdges: number; flippedComponents: number;
}
export interface MshOptions {
  tagColor: Record<number, vec4>;
  tagVisible: Record<number, boolean>;
  views: { name?: string; customMin?: number; customMax?: number; rangeType?: number;
           saturateValues?: boolean; colormapNumber?: number; showScale?: boolean; vectorType?: number;
           visible?: boolean; colormapAlphaPower?: number }[];   // the last two added 2026-09-18, additive
}

export interface MeshDataset {
  kind: 'mesh'; id: DatasetId; name: string; path?: string;
  transform: mat4;                    // USER-EDITABLE ADDITIONAL transform; ALWAYS identity on load
  appliedTransform: mat4;             // what the loader baked into the node coordinates (§3)
  dataSpace?: string;                 // GIfTI CoordinateSystem strings, verbatim, when the file carried them
  transformedSpace?: string;
  bounds: Aabb;                       // of the delivered (world-mm) node coordinates, before `transform`
  nNodes: number; nTris: number; nTets: number; hasTris: boolean;
  identityElementNumbers: boolean;    // §6.2's identity rule holds ⇒ `gmsh - 1` is a valid element row
  fields: MeshFieldInfo[];
  tags: MeshTag[];
  skipped: { elemType: number; count: number }[];
  opt?: MshOptions;
  orient: OrientReport;
  topologyBuilt: boolean;             // set by the buildTopology op (§6.5)
  worker: WorkerRef; handle: Handle;
}

// §4.3 tractograms (2026-11-05). Bulk arrays stay in the worker, exactly as a mesh's do.
export interface TractFieldInfo {
  name: string;                       // the file's own name, or `<source>:<field>:<op>` when sampled
  units?: string;                     // carried from the source; never inferred from a name
  stats: Stats;                       // finite samples only: a NaN is excluded from every statistic
  nanCount: number;                   // samples with no value (outside the sampled source)
  builtin?: boolean;                  // `length_mm`, computed at load; a file's own field of that name wins
  categorical?: boolean;              // dps only: integral with <= 4096 distinct values, offered as a group source
  sampled?: boolean;                  // came from `Engine.sampleTracts`, recorded in `samples`
}
export interface TractGroupInfo { id: number; name: string; count: number; color?: vec4 }
export interface TractBudget { maxPoints: number | null; seed: number }   // null = up to TRACT_FULL_MAX_POINTS

export interface TractSampleSpec {
  tractogramId: DatasetId; sourceId: DatasetId;
  field?: { source: 'node' | 'elm'; name: string };    // mesh sources; absent for a volume
  volumeIndex?: number;                                // scalar volumes; default 0
  op: 'value' | 'magnitude' | 'dot' | 'abs-dot' | 'abs-cross';   // anything but 'value' needs a 3-vector
  basis?: 'world' | 'voxel' | 'fsl';                   // the frame a 3-frame volume is stored in; default 'world'
  name?: string;                                       // default `<source>:<field>:<op>`
}

export interface TractogramDataset {
  kind: 'tractogram'; id: DatasetId; name: string; path?: string;
  format: 'trx' | 'tck' | 'trk';
  nStreamlines: number; nPoints: number;               // what this copy holds, after the budget
  sourceStreamlines: number; sourcePoints: number;     // what the file holds
  budget: TractBudget;
  bounds: Aabb;
  vertexFields: TractFieldInfo[];                      // dpv: one value per point
  streamlineFields: TractFieldInfo[];                  // dps: one value per streamline
  groups: TractGroupInfo[];                            // the file's own named groups (TRX `groups/`)
  samples: TractSampleSpec[];                          // every `sampleTracts` that produced a field, in order
  generation: number;                                  // bumped when the worker's arrays are replaced; only `samples` and attachments return
  fieldRevision: number;                               // bumped when a field's values change in place
  notes: string[];                                     // non-fatal facts about placement, e.g. an assumed voxel order
  headerJson: string;
  worker: WorkerRef; handle: Handle;
}

export interface TractStructure { offsets: Uint32Array; sourceIndex: Uint32Array }  // offsets: held + 1 entries
export interface TractScanChunk { firstSource: number; offsets: Uint32Array; positions: Float32Array;   // 2026-11-05, §6.3.1
                                  streamlineFields: Record<string, Float32Array>; vertexFields: Record<string, Float32Array> }
export interface TractScanOptions { signal?: AbortSignal; fields?: string[] }   // absent fields = geometry only

export type Dataset = VolumeDataset | MeshDataset | TractogramDataset;
```

**`MeshDataset.transform` is never already in the vertices.** The loader bakes the file's own transform into
the node coordinates and reports it in `appliedTransform`; `transform` is an *additional* one the user may
edit, applied on top by the engine's model matrix and serialised in `ViewSpec`.

**A tractogram's bulk arrays never reach the UI thread either.** Positions, offsets and fields stay in its
worker; the UI thread sees the §7.4.1 draw buffers (uploaded, then dropped), per-streamline style bytes, probe
results, and the bounded relay chunks of §5 rule 2. A tractogram has no user transform in v1: sampling and the
overlay both depend on it being in the one world frame.

**Mesh bulk arrays never reach the UI thread.** Nodes/tets/tris/fields stay in the dataset's worker; the UI
thread sees only draw-ready buffers (uploaded to GL, then dropped) and probe results.

**`VolumeDataset.data` is for probes and bounded local reads — a whole-volume scan is still not a probe**
(2026-08-30). A probe is one voxel; a point tool that snaps a contact to the local intensity peak needs the
*neighbourhood*, which on a 0.5 mm CT at a 1.5 mm radius is a few hundred voxels and well under a millisecond.
`derived/voxel-box.ts` is the whole of that permission and it carries the bound with it:
`sampleVoxelBox(ds, world, radiusMm)` returns the physical values (`raw * sclSlope + sclInter`, applied once)
in a box whose half-extent is `max(trunc(radiusMm / spacing), 1)` voxels **per axis**, clipped to the volume
and capped at `MAX_BOX_VOXELS` = 32 voxels on an axis; it returns `null` for `rgb24`/`rgba32`, whose samples
are interleaved components with no single value, and for a point outside the volume — never a clamp, because
a snap that silently pulled a click back inside the head would be worse than one that refused. `peakCentroid`
is the one consumer the engine ships: the intensity-weighted centroid of that box above the **midpoint of its
own range** (`clip(v − (max − ½(max − min)), 0)`), computed in voxel indices and mapped through the affine, so
it is sub-voxel and needs no absolute threshold. It is `null` on a flat box, where there is no peak to report.

**A third read shape: sampling at arbitrary points** (2026-09-03). A probe is one voxel and a bounded box is a
neighbourhood; neither answers "what is the intensity along this 120 mm oblique line at 0.1 mm steps", which is
the question a reslice or a QC profile asks. `derived/volume-sample.ts` is that permission and carries its bound
the same way: `sampleVolumeAt(ds, worldPoints, opts)` returns one value per `xyz` triple — trilinear at
`order: 1`, nearest at `order: 0`, `raw * sclSlope + sclInter` applied once — capped at `MAX_SAMPLE_POINTS` =
**2,000,000 points** per call, and refusing a length that is not whole triples rather than dropping the tail.
Outside the volume is **`NaN`**, not a clamp, for the same reason `sampleVoxelBox` refuses: a clamp reports the
face voxel for a point 40 mm outside the head, and `NaN` is a gap every consumer already handles. A caller that
wants more than the cap wants a §6.5 op in the dataset's worker. `host.scene.sampleVolume` (§13.1) is the one
consumer the app ships, and it slices the call so the loop yields rather than blocking (§5 rule 6).

**That half-extent is a parity rule, not a numerical preference** (2026-08-30): it is
`SEEGContactEditor.snapToMetal`'s `rad_vox = np.maximum((radius_mm / spacing).astype(int), 1)`, character for
character — truncation, floor of one voxel. §13's sEEG extension tells users it reproduces the 3D Slicer editor's
workflow "so the two can be used on the same subject interchangeably", and a snap is interchangeable only if
it searches the same neighbourhood. `ceil` differs on every non-integer `radius / spacing`: at the extension's
default 1.5 mm it is 5×5×5 on a 1 mm CT where Slicer is 3×3×3. Two things here are deliberately **not**
Slicer's, and both are argued in `DECISIONS.md`: the query's voxel index is rounded HALF-UP (`Math.round`)
where Python's `round` is half-to-even, and a **flat** box answers `null` where Slicer's `+ 1e-6` in the
threshold makes it return the box centroid.
Both are pure and exported from `@tetravox/engine`, so the app's no-GL engine gives the same answers. The cap
is what makes this an exception rather than a hole: without it "read `data` on the UI thread" is a door to a
512³ loop inside a `pointermove`, and §5's worker-per-dataset arrangement leaks through it. A caller who wants
more than a box asks a worker (§6.5).

### 4.4 Layers

```ts
export interface LayerBase {
  id: LayerId; datasetId: DatasetId; name: string;
  visible: boolean; opacity: number; pickable: boolean; showColorbar: boolean;
  module?: string;                    // §13: the module that owns this layer's edits. A TAG the engine
                                      // never interprets; absent = core-owned
}

export interface VolumeLayer extends LayerBase {
  kind: 'volume';
  volumeIndex: number;                                  // 0 unless nvols > 1. Changing it is a `volumeFrame` op
  tensor?: { order: 'fsl' | 'nifti' | 'mrtrix'; basis: 'fsl' | 'voxel' | 'world'; stride: 1 | 2 | 4 | 8; minFA: number };
  colormap: ColormapName | string;                      // string = user .json colormap id (§7.6)
  colormapNegative?: ColormapName | string;
  scale: Scale; threshold: Threshold;
  interpolation: 'linear' | 'nearest';                  // forced to 'nearest' when dataset.isLabel
  labelMode: 'fill' | 'outline' | 'both';
  outlineWidthPx: number;                               // render-target px (§7.0.5)
  visibleLabels?: Uint32Array;                          // undefined = all
  labelOpacity?: Record<number, number>;
  labelColors?: Record<number, vec4>;                   // per-label override, beating the LabelTable
  labelNames?: 'numbers';                               // 2026-11-06: declines §7.6's assumed names; absent = they apply when they pass
  selectedLabels?: number[];                            // the outline-emphasis set
  showIn3D: boolean;
  precision: 'auto' | 'f32';                            // 'f32' forces R32F, guarded by caps.floatLinear
  iso3d?: VolumeIso3d;                                  // the volume's 3D SURFACE — additive, optional
  clearBackground?: VolumeClearBackground;              // Freeview's "Clear background" — additive; absent = off
  slab?: VolumeSlab;                                    // 2026-12-12: thick-slab projection in slice panes; absent = one sample
  raycast?: VolumeRaycast;                              // §7.3.1, the volume drawn as a volume in 3D — additive; absent = not drawn
}

export interface VolumeRaycast {
  mode: 'mip' | 'composite';                            // maximum intensity projection | front-to-back accumulation
  opacity?: VolumeRaycastOpacity;                       // 'composite' only; absent = defaultRaycastOpacity(raycastScale)
  scale?: Scale;                                        // 2026-12-12: the render's own colour window; absent = the layer's scale
}

export interface VolumeRaycastOpacity {                 // §7.3.1's opacity ramp, physical units
  lo: number;                                           // opacity 0 at and below
  hi: number;                                           // opacity `max` at and above, linear between
  max: number;                                          // 0..1, the opacity of ONE MILLIMETRE of material
}

export interface VolumeClearBackground {
  enabled: boolean;
  value?: number;                                       // physical units; absent = backgroundLevel(stats)
}

export interface VolumeSlab {
  mode: 'max' | 'min' | 'mean';                         // MIP, MinIP, mean of the physical values
  thicknessMm: number;                                  // centred on the plane; clamped by §7.3's tap cap
}

export interface VolumeIso3d {
  enabled: boolean;                                     // the "3D surface" switch
  iso: number;                                          // scalar volumes only; default = iso3dSuggestedLevel (below)
  color: vec4;                                          // scalar volumes only
  opacity: number;                                      // the surfaces', not the slice's
  smooth: boolean;
  faceMode: 'cull' | 'both';
}

export interface ClipPlane { plane: Plane; enabled: boolean; followCursor?: boolean }

export interface IsolateSpec {
  tags?: number[];
  field?: { source: 'node' | 'elm'; name: string; component: 'mag' | 0 | 1 | 2; lo: number; hi: number };
  sphere?: { center: vec3; radius: number };
  box?: Aabb;
  labelVolume?: { datasetId: DatasetId; volumeIndex: number; labels: number[] };
  combine: 'all' | 'any';
}

/** How a magnitude becomes a length (§7.4). Maths: `derived/glyph-scale.ts`. */
export interface GlyphScaling {
  mode: 'fixed' | 'linear' | 'sqrt' | 'log';   // 'log' is log10 of |E| above logFloor
  lengthMm: number;                            // the length AT the reference magnitude
  normalizeTo: 'p99' | 'max' | number | null;  // the reference; null = lengthMm per unit of |E|
  logFloor: number;                            // field units; at or below it the arrow is dropped
}

export interface GlyphSpec {
  field: { source: 'node' | 'elm'; name: string };
  shape: 'arrow' | 'line';
  subsample: { everyNth: number } | { maxCount: number };
  /** The strings are legacy: 'fixed', and 'byMagnitude' = linear normalised to the field max. */
  scale: 'fixed' | 'byMagnitude' | GlyphScaling;
  lengthMm: number;                            // superseded by scale.lengthMm in the object form
  colorBy: 'magnitude' | 'solid'; color: vec4;
  clipToCutPlane: boolean;                     // @deprecated spelling of onCutPlaneOnly
  onCutPlaneOnly?: boolean;                    // density: origins within cutSlabMm of the cut plane
  cutSlabMm?: number;                          // half-thickness of that slab, mm. Default 1
  headProportion?: number;                     // 0..0.9 of the length. Default 0.3
  origins?: 'surface' | 'volume';              // absent = 'surface' (§7.4)
}

export interface MeshLayer extends LayerBase {
  kind: 'mesh';
  colorMode: 'tag' | 'field' | 'solid' | 'label';
  solidColor: vec4;
  field?: { source: 'node' | 'elm'; name: string; component: 'mag' | 0 | 1 | 2 };
  label?: { name: string; table: LabelTable; mode: 'fill' | 'outline' | 'both';
            outlineWidthPx: number; visibleLabels?: Uint32Array };
  colormap: ColormapName | string; colormapNegative?: ColormapName | string;
  scale: Scale; threshold: Threshold;
  tagStyle: Record<number, { visible: boolean; opacity: number; color?: vec4 }>;
  edges: { surface: boolean; caps: boolean };
  edgeColor: vec4; edgeWidthPx: number;
  flatShading: boolean;
  faceMode: 'cull' | 'both';                            // 'both' forced when orient.openComponents > 0
  clip: { planes: ClipPlane[] /* max 6 */; caps: boolean; capColorMode: 'inherit' | 'tag' };
  isolate?: IsolateSpec;
  glyphs?: GlyphSpec;
  contoursIn2D: boolean; contourWidthPx: number; fillIn2D: boolean;
  contourColor?: vec4;                                  // undefined = edgeColor; seeded per surface (§7.4)
  fields?: Record<string, MeshFieldDisplay>;            // 2026-10-30, additive: per-field state, by NAME
}

export interface MeshFieldDisplay {                     // every member optional
  units?: string; label?: string;                       // display only; never guessed when absent.
                                                        // label markup: `X_{sub}` = subscript, nothing else
  colormap?: ColormapName | string; colormapNegative?: ColormapName | string;
  scale?: Scale; threshold?: Threshold;                 // the field's own window, remembered
}

export interface IsosurfaceLayer extends LayerBase {
  kind: 'iso';
  source: { datasetId: DatasetId; volumeIndex?: number;
            field?: { source: 'node' | 'elm'; name: string; component: 'mag' | 0 | 1 | 2 } };
  iso: number; color: vec4; smooth: boolean; faceMode: 'cull' | 'both';
}

// 2026-12-16 (§7.2): `sphere` and `dot` are the two markers; the other three are solids that stand on
// a surface, the electrodes on the outermost and `disc` on the nearest. A shape this build does not
// know draws as a `sphere`.
export type PointShape = 'sphere' | 'dot' | 'disc' | 'eeg-electrode' | 'stim-electrode';

export interface PointsLayer extends LayerBase {
  kind: 'points';
  points: { name?: string; position: vec3; color?: vec4; radiusMm?: number; value?: number;
            // §13 (2026-08-30). All optional; the array index stays the ENGINE's key (ProbeRow.labelId,
            // nearestPoint) and a tool's selection is by `id`, which survives array replacement.
            id?: string;              // stable identity, unique within the layer
            group?: string;           // the set it belongs to — an sEEG electrode, a montage
            ordinal?: number;         // 1-based position within `group`; 1 = deepest contact
            normal?: vec3 }[];        // 2026-12-16: outward, any length; read by the solids only.
                                      // Absent = the seat's (§7.2)
  shape: PointShape; radiusMm: number; color: vec4; showLabels: boolean;

  // A Gmsh parsed view's extras (§6.2). EVERY field below is optional and absent reproduces the
  // behaviour of a plain points layer exactly, so an existing scene loads unchanged.
  labels?: { position: vec3; text: string }[];   // free-standing 3D text, drawn in §7.2's overlay
  labelScale?: number; labelColor?: vec4;        // default 1; default `color`
  lineSegments?: Float32Array;                   // 6/segment — `SL`, drawn like a §7.0.6 contour
  lineWidthPx?: number; lineColor?: vec4;        // default 2 render-target px; default `color`
  // `valueMode`, NOT `colorMode`: `MeshLayer.colorMode` is a different union on the same `Layer`
  // union, and a spread of `Partial<Layer>` widens to both. Resolved on the CPU in `packPoints`.
  valueMode?: 'solid' | 'value';
  colormap?: ColormapName | string;
  valueRange?: { lo: number; hi: number };       // absent = the layer's own min..max

  // §13 (2026-08-30). Both optional; both default to the Phase-2 behaviour, so no golden moves.
  offPlaneOpacity?: number;                      // 0/absent = today's 2D cull; > 0 draws the off-slice
                                                 // points as full-radius discs at this alpha
  labelSource?: 'labels' | 'names';              // 'labels' (default) = the `labels` array;
                                                 // 'names' = points[].name at each point's position

  // §13's sEEG UX wave (2026-08-30, second pass). Three more, same rule: absent is today.
  lineColors?: Float32Array;                     // 4/segment RGBA, parallel to `lineSegments`;
                                                 // absent = the single `lineColor`. Short = ignored
  labelColorSource?: 'layer' | 'points';         // 'layer' (default) = `labelColor ?? color`;
                                                 // 'points' = each name in its point's own `color`
  dotRadiusPx?: number;                          // `shape:'dot'` screen radius, CSS px; absent = 4
}

// §4.4 / §7.4 / §8 surface-layer contract: a triangle sheet with no tets
// — a hemisphere, an STL shell — is a **surface**, its own kind, not a mesh with the tet controls hidden.
// One colour source at a time; no tagStyle, isolate, glyphs, fillIn2D or caps. `scene/surface.ts`
// projects it onto `MeshLayer` for §7.4's shared triangle passes; `layers/surface.ts` wraps the mesh
// runtime around that projection. Not backward compatible: a scene saved before this date that held a
// `mesh` layer over a tet-less dataset opens it as a mesh layer still (the kind is stored), not migrated.
export interface SurfaceLayer extends LayerBase {
  kind: 'surface';
  colorMode: 'solid' | 'overlay' | 'annotation';
  solidColor: vec4;                                     // seeded from SURFACE_CONTOUR_PALETTE in load order
  overlay?: { name: string; component: 'mag' | 0 | 1 | 2 };   // a node field of the dataset
  annotation?: { name: string; table: LabelTable; mode: 'fill' | 'outline' | 'both';
                 outlineWidthPx: number; visibleLabels?: Uint32Array };   // a dataset label table
  colormap: ColormapName | string; colormapNegative?: ColormapName | string;
  scale: Scale; threshold: Threshold;
  flatShading: boolean; faceMode: 'cull' | 'both';
  edges: boolean; edgeColor: vec4; edgeWidthPx: number;
  clip: { planes: ClipPlane[] /* max 6 */ };            // planes only: a sheet has no interior to cap
  contoursIn2D: boolean; contourWidthPx: number; contourColor: vec4;   // its whole 2D presence
}

// §7.4.1 (2026-11-05). `field` names a dpv for 'vertex' and a dps for 'streamline'. `threshold` gates
// fragments in those two modes only; `streamlineFilter` and `visibleGroups` hide whole streamlines in all.
export interface TractsLayer extends LayerBase {
  kind: 'tracts';
  colorMode: 'direction' | 'ends' | 'solid' | 'vertex' | 'streamline' | 'group';  // direction = local tangent; ends = |last − first|
  solidColor: vec4;
  field?: string;
  colormap: ColormapName | string; colormapNegative?: ColormapName | string;
  scale: Scale; threshold: Threshold;
  streamlineFilter?: { field: string; lo: number | null; hi: number | null };   // inclusive; null = open
  groupField?: string;                                  // a categorical dps; absent = the file's `groups`
  visibleGroups?: number[];                             // group ids; absent = all
  keepField?: string;                                   // a dps: draw only where finite and > 0, on top of the filter; missing hides nothing
  lineWidthPx: number;                                  // CSS px; <= 1 is the LINE_STRIP fast path
  slabMm: number;                                       // half-thickness drawn in a 2D pane; 0 = not drawn
}

export type Layer = VolumeLayer | MeshLayer | IsosurfaceLayer | PointsLayer | SurfaceLayer | TractsLayer;
```

Layers are ordered bottom→top and appear in every view unless a view's `layerVisibility` says otherwise.

**`VolumeLayer.iso3d` — the volume layer *owns* its isosurfaces, and they are derived, never stored.**
`layers/iso3d.ts`'s `derivedIsoLayers(layer, ds)` is a pure function from the volume layer to the
`IsosurfaceLayer`s it implies; the engine reconciles one runtime per returned layer, keyed by the owning
layer's id, and hands them to §7.2 through `DrawInput.ownedRuntimes`. They are **not** rows in
`Scene.layers`, carry no row in §8's layer panel, and a click on one reports the owning volume layer (§7.2.3,
2026-12-11). Re-running the
derivation is what makes the surfaces follow `volumeIndex`, `visible`, `visibleLabels`, `selectedLabels` and
`labelColors`, and drop with the layer. Only the `iso3d` block is persisted.

* **Scalar volumes**: one surface at `iso`, in `color`. The default level (2026-12-12; it was p95) is
  `iso3dSuggestedLevel(stats)`, the object's outer boundary against its background, from `Stats` alone: on a CT
  (minimum ≤ −500 HU) Otsu's split of the 256-bin histogram with bins centred below −1100 HU (scan-circle padding)
  left out, at the middle of a run of tied splits; on anything else `p2 + 0.1·(p98 − p2)`, the robust-range
  background threshold; on signed data (`p2 < −0.1·p98`) p95. On ernie's T1 it is 2034.68, a head surface of
  5,073,460 triangles that spans the labelled head, where p95 (15991.17) was 3,012,296 triangles inside the white
  matter `[MEAS]` (`tvx-geom` real-data test). A `[min, max]` midpoint is an empty surface on a head volume, which
  is mostly background. A scene that names a level keeps it. The editor's slider spans `Stats.histogramLo/Hi`.
* **Label volumes**: one surface **per visible-or-selected region** at `label − 0.5`, in that region's colour
  (`labelColors` first, then the dataset's `LabelTable`). Background id 0 never gets one; `iso` and `color`
  are unread. An empty `selectedLabels` is "no narrowing", not "nothing".
* The surfaces draw in **3D panes only**: a slice pane already draws the volume, and a second,
  differently-thresholded cross-section over it is what §7.4's `contoursIn2D` is for.
* **Not yet**: an isosurface has no clip plane — §7.2's iso draw disables clip distances.
* **A level change keeps the last finished surface on screen until the next one lands** (2026-12-11). Each
  surface runtime (`layers/iso.ts`) owns its `GpuStore` entries — the key starts
  `${datasetId}|iso|${layerId}|` — holds **one** of them, and frees the rest when a new level lands. A level
  that was already running when the slider moved on is shown as a step of the drag, unless the level asked for
  is already on screen; latest-wins (§5 rule 6) keeps at most one build queued behind the running one. A
  hidden region keeps its last surface, so showing it again is not a rebuild; turning the 3D surface off,
  removing the layer and closing the dataset free every one. `iso3dStatus().pending` counts surfaces whose
  level on screen is not the one asked for. Pinned by `layers/iso.test.ts` and
  `test/e2e/volume-iso3d-stress.spec.ts` (a 200-step drag through ±∞, NaN and both ends of the range).
* **A level the worker refuses is an answer** (2026-12-11). §6.3's triangle cap comes back as `unsupported`,
  which does not poison the worker (§5 rule 8): the runtime reports it once through `reportError`, if it is
  still the level asked for, keeps the last surface on screen, clears `pending`, and does not ask for that
  level again until the level changes. A runtime whose worker is gone asks it nothing, so the progress row
  cannot spin on a dead dataset.
* **A volume's own surface is built coarser rather than refused** (2026-12-12). Its `marchingCubes` carries
  `maxReduction: 8` (`ISO3D_MAX_REDUCTION`), so a level past §6.3's cap is built over the volume block-averaged
  by the smallest factor that fits (`marching_cubes_fit`), in the same world space; at 8× a 512×512×282 CT has a
  tenth of the cap's triangles at most, so an ordinary volume is never refused. `iso3dStatus` reports the factor
  of the surface on screen as `reduction` and a refusal as `refused`; §8 shows both inline under the Surface's
  controls, and an owned surface's refusal is **not** a toast. A standalone `IsosurfaceLayer` is not coarsened
  and still refuses (a fallback with no editor to say so is a surface that silently means something else).
* **A pane that hides a volume hides its surfaces** (2026-12-12). §7.2 draws a volume's owned runtimes only where
  the volume itself is `visibleIn` the view — a Compare pane, a 3D view's `layerVisibility`, a `layerThumbnail` of
  another layer.

**`VolumeLayer.raycast` — the volume itself in the 3D pane** (2026-12-12). Present, a 3D pane raycasts the
volume's box (§7.3.1); absent, nothing is raycast, which is every scene written before the field. `mode: 'mip'`
draws, per pixel, the largest value along the ray that passes the layer's own gate, coloured through the
layer's own LUT — so the 3D picture reads in the same colours, window and threshold as the slices. It sits
beside `iso3d` and `showIn3D`, not instead of them: all three may be on at once. **Scalar volumes only**: a
label volume, an RGB volume and tensor glyphs ignore the field, and §8 does not offer the control for them
(`layers/volume.ts#raycastSupported`). Plain JSON, so §4.6 saves it and a job's `set` patch writes it:
`{ "type": "set", "layer": "T1.nii.gz", "patch": { "raycast": { "mode": "mip" } } }`. `mode: 'composite'`
(2026-12-12) accumulates front to back instead: colour from the same LUT, opacity from `opacity` — a ramp of
its own, **not** the LUT's alpha, so the window can be tuned for the slices without making the volume fog.
`max` is per millimetre, so the picture does not change with the step. Absent `opacity` is
`render/raycast-math.ts#defaultRaycastOpacity(scale)`: from a quarter of the way up the window to its top
(`lo`/`hi` for a linear scale, `min`/`max` for heat), at 0.1 per mm — computed at draw time, so it follows the
window until the user edits the ramp. `opacity` is ignored under `'mip'`, and kept, so switching back to
composite keeps the user's ramp. `scale` (2026-12-12) is the render's **own colour window**, in either mode: the
LUT the rays read is baked from it instead of the layer's `scale`, and the default ramp follows it
(`render/raycast-math.ts#raycastScale`), so the slices can show a brain window while the 3D pane shows bone.
Absent, the render colours through the layer's `scale` — the previous picture, and every scene written before
the field. The colormap, threshold gate and `clearBackground` stay the layer's.

**R5's four per-region edits are layer state, and that is what makes them persist.** §4.6 does not serialise
a `LabelTable` — it is re-derived from the dataset and its LUT on load — so an edited colour written into the
table would be lost on the next open. `labelColors` is therefore an *override*: the file's own colours stay
readable underneath it, a per-row Reset is deleting a key, and "Save LUT…" writes the override merged over
the table. `selectedLabels` is a plain `number[]`, unlike `visibleLabels`' `Uint32Array`: a selection is a
handful of ids a panel edits click by click, not a filter over up to 65535 of them.

**`MeshLayer.fields` — one mesh, several fields, each with its own window** (2026-10-30). A simulation
mesh carries several element fields in different units — TI-Toolbox's `<montage>_TI.msh` holds `TI_max`
(V/m), `hf_peak` (V/m) and `hf_sar` ((V/m)²) — and `colormap` / `scale` / `threshold` are one per layer, so
before this a switch from `TI_max` to `hf_sar` either kept a V/m window on a (V/m)² field or threw the
user's window away. The rule: **the layer's own `colormap`, `scale` and `threshold` always draw the active
field** (`field.name`), exactly as before; `fields[name]` is read when that field becomes active and
written for the field being left. The app's `selectField` patch is the only writer: it stores the left
field's colormap (and, for its magnitude view only, its scale and threshold — a signed component's ±max
window is not the magnitude's), then restores the arriving field's entry, and a field with no
`scale`/`threshold` in its entry gets what every field got before — its own `Stats` min…max with no
threshold, keeping the layer's colormap. Entries are keyed by **field name**, so a node and an element
field of one name share one (the units of a quantity do not depend on where it is sampled).
`units` and `label` are **display only**: the field picker, §8's colour bar title (`label ?? name`, units
after it, drawn **case- and `_`-exact** — `V/m` folded to `V/M` reads as mega) and §4.7's `ProbeRow.fields[].units` read them, falling back to `MeshFieldInfo.units` — which a
`.msh` never sets — and otherwise to nothing; a unit is never inferred from a name. A host writes the
block like any other layer field, in a scene file (§4.6) or a job's `set` patch:

```json
"fields": {
  "TI_max":  { "units": "V/m", "label": "TI_{max}" },
  "hf_peak": { "units": "V/m", "label": "HF_{peak}" },
  "hf_sar":  { "units": "(V/m)^2", "colormap": "viridis", "scale": { "kind": "linear", "lo": 0, "hi": 0.2 } }
}
```

**`label` has exactly one piece of markup: `X_{sub}`** — `"TI_{max}"` displays `TI` with subscript `max`
(HTML `<sub>` in the picker, field header and probe readout; in the bitmap colour bar the base is raised
three font pixels over a same-size subscript, because an integer-magnified 5×7 font has no smaller size).
`derived/field-label.ts#labelParts` is the one parser. A `_` not followed by `{…}` is literal, so a bare
field name such as `TI_max` — which is what shows when there is no `label` — is never turned into a
subscript; a native `<option>` shows `plainLabel` (`TI_max`). `label` is display only: `fields` keys,
`field.name` and the saved file keep the field's own name.

Absent, nothing reads it and no patch writes it until the user switches fields, so no existing scene or
golden changes. Pinned by `mesh/state.test.ts` ("per-field display state"), `mesh-colorbar.test.ts`,
`roundtrip.test.ts` (nested `threshold`s through JSON) and `e2e/multifield.spec.ts` on
`testdata/mesh_multifield.msh`.

**A points layer's eight §13 fields, and what "additive" guarantees here** (2026-08-30).
`LayerBase.module`, `points[].id` / `.group` / `.ordinal`, `PointsLayer.offPlaneOpacity`, `.labelSource`,
`.lineColors`, `.labelColorSource` and `.dotRadiusPx` are every one of them optional, and **absent
reproduces the previous behaviour exactly** — that is the whole of §12.3's additive rule, and for these
fields it is checkable: `module`, `group` and `ordinal` are read by nobody in the engine, `id` is read only
by a tool's selection, and the five rendering fields all default to the branch the shader and the overlay
took before they existed. No existing scene changes and no §11 golden moves.

**One layer is a whole implant, so the line and the name need the electrode's colour.** `points[].group` is
what lets twelve electrodes share one layer (see the identity paragraph below), and the price of that was a
single `lineColor` across every shaft and a single `labelColor` across every name — a picture whose discs
say which electrode a contact belongs to and whose lines and names, six pixels away, do not.
**`lineColors`** is four floats per segment, parallel to `lineSegments`'s six; per *segment* rather than per
group because the engine has no group concept — a flat array of endpoints admits no other statement — and an
array shorter than `4 · segments` is **ignored** rather than half-applied, because a shaft coloured for three
segments and grey for the rest lies about which electrode the rest belongs to. It is a `Float32Array`, so
§4.6 drops it exactly as it drops `lineSegments`, and whoever rebuilds the segments rebuilds it beside them.
**`labelColorSource: 'points'`** draws each name in its own point's `color` — the colour `packPoints` already
gives that point's disc, so a marker and its name cannot disagree — and only `labelSource: 'names'` can
honour it, since a `labels` entry is free-standing `T3` text with no point behind it.

**`dotRadiusPx` is the `dot` branch's size, and there is one of it.** CSS pixels, because that is the unit
the constant it replaces (`DOT_RADIUS_PX` = 4) is authored in; clamped to 0.5…64 px, because a scene file is
editable text and `NaN` deletes the quad rather than resizing it. `overlay/point-ring.ts#dotRadiusPxOf` is
the single function the shader uniform (`uDotPx = dotRadiusPxOf(layer) · uiScale`), the selection ring and
`pointAtPane`'s grab radius all read, so a bigger marker is a bigger target: a 12 px disc with an 8 px grab
would put the hit boundary a third of the way inside the thing the user is aiming at. **`dot` covers the 3D
pane too from 2026-09-05**, and the same three-way agreement holds there: `pointAtPane3D`'s grab radius is
`max(POINT_HIT_3D_PX, dotRadiusPxOf(layer) · uiScale)`, so the 14 px floor stays for a small dot and a large
one is grabbable across its whole face. `shape: 'sphere'` does
not read it — a sphere's size is `radiusMm`, which is also its cross-section, its billboard, its label slab
and its probe radius, and a second size for one of those five would disagree with the other four.

**The 2D cull and the ghost.** §7.2's 2D rule for a points layer is the sphere ∩ plane disc, and a point
further than its own radius from the plane is dropped entirely — which is what makes a points layer sweep
with the cursor. `offPlaneOpacity > 0` adds the other case: the off-slice points are also drawn, as the
**full-radius** disc projected onto the plane at that alpha (`shape: 'dot'` at its constant pixel radius,
which is the size it draws at on-slice). A depth electrode is twelve contacts on a line no single slice
contains, so under the cull alone the shaft is never visible as a shaft. **The labels do not follow the
discs**: they stay slab-culled at `max(radiusMm, 1 mm)` even when the discs are ghosted, because a whole net's
names projected onto one slice is exactly the smear the slab rule exists to prevent. §7.2 states that
divergence beside the rule it diverges from.

**Identity: the index is the engine's, the id is the tool's.** `points[]` is an array and the index is what
the engine keys on — `ProbeRow.labelId`, `nearestPoint`, the instance row. It cannot also be an identity:
deleting the second of twelve contacts renumbers ten of them, so a selection or an undo step holding an index
afterwards names the wrong electrode. `id` is the identity a tool selects by and survives an insertion, a
deletion, and a wholesale `points` replacement.

**`VolumeLayer.slab` — a thick slab instead of a plane, in the slice panes** (2026-12-12). A scalar volume
can show each 2D pane as the maximum (MIP: vessels, electrode shafts), minimum (MinIP: veins, airways) or
mean (noise) of its **physical** values along the plane normal over `thicknessMm`, centred on the plane. The
projected value is what `scale`, `threshold` and `clearBackground` then see. Absent is the single-sample
slice and the plain slice program, so no existing scene or §11 golden changes. Label volumes, tensor glyphs
and RGB volumes ignore it, because a maximum of label ids or of packed colours names nothing. A `showIn3D`
plane is drawn by the same program with that plane's normal, so it shows **the same slab image** as the pane
it mirrors: two different pictures of one plane, depending on the pane, would be the less defensible choice.
§7.3 has the taps and the cap. **The probe still reads the centre voxel**: §8's readout says so beside the
value instead of reporting a projected number the info panel cannot reproduce from the retained array.
Plain JSON, saved with the scene and settable by a `--job` `set` patch like any other layer field.

### 4.5 Views, layout, scene

```ts
export type SliceMode = 'axial' | 'coronal' | 'sagittal' | 'oblique';

export interface SliceView {
  id: ViewId; mode: SliceMode;
  normal: vec3;                                  // unit, world RAS. Presets lock it (§3).
  up: vec3;                                      // unit, in-plane, screen up. Re-orthogonalised on load:
                                                 //   up ← normalize(up − (up·n)n); rejected if |up × n| < 1e-4
  camera: { center: vec2; mmPerPx: number };     // in-plane pan/zoom, relative to the SCENE BOUNDS centre
  layerVisibility?: Record<LayerId, boolean>;
  cursor?: vec3;                                 // 2026-12-12: present = UNLINKED, the pane's own point
  layerDisplay?: Record<LayerId, VolumeDisplayOverride>;   // 2026-12-12: a volume's look in this pane only
}
export interface VolumeDisplayOverride {         // each field present replaces the layer's, in that pane
  scale?: Scale; colormap?: ColormapName | string; slab?: VolumeSlab;
  opacity?: number;                              // 2026-12-12: a volume added on top, in that pane only
}
// The plane is DERIVED, never stored as a plane: plane = { normal, offset: -dot(normal, p) },
// p = paneCursor(view, scene.cursor) = view.cursor ?? scene.cursor. Absent everywhere = one point.

export interface Camera3D {
  target: vec3; distance: number; rotation: quat;
  fovYDeg: number; orthographic: boolean;
  near: number; far: number;                     // near = max(1 mm, fitRadius/1000), far = fitRadius * 8
}
export interface View3D { id: ViewId; camera: Camera3D; showSlicePlanes: boolean;
                          layerVisibility?: Record<LayerId, boolean>;
                          slicePlanes?: ViewId[] }        // 2026-12-21: which `Scene.slices` planes; absent = all
export type View = SliceView | View3D;

export type LayoutKind = '1x1' | '1x3' | '1x3-horizontal' | '2x2' | '3d-only'
                      | '1+3'          // 3D large on the left, the three slices stacked at 2/3 : 1/3
                      | '3d+1'         // the 3D pane and one slice, side by side
                      | 'compare';     // two of `Scene.compare`, side by side (2026-12-12)
export interface Layout { kind: LayoutKind; cells: ViewId[] }

export interface Annotations {
  orientationLabels: boolean; cornerInfo: boolean; 
  conventionBadge: boolean;      // 2026-12-21: on by default; the host's choice, never a scene's (§8)
  scaleBar: boolean; colorbars: boolean; crosshair: boolean;
  orientationCube: boolean;      // the 3D pane's clickable A/P/L/R/S/I cube
  marks?: boolean;               // 2026-12-12: false hides every mark and measurement; absent = shown
}

export interface QualityLevel {
  name: 'full' | 'interacting' | 'reduced';
  dprScale: number;                 // 1 = one device pixel per CSS px
  msaa: 0 | 2 | 4;
  capDecimation: number;            // 1 = exact
  oit: boolean;
}

/** A distance or an angle the user placed. World RAS millimetres — never pane pixels, so it is the
 *  same length at every zoom, in either convention, and read off the 3D pane. `points` is 2 for
 *  `'distance'` and 3 for `'angle'`, whose vertex is `points[1]`. */
export interface Measurement {
  id: MeasurementId;
  kind: 'distance' | 'angle';
  name: string;                                     // `M1`, `M2`, … unless renamed
  points: vec3[];
  color?: vec4;                                     // absent = OverlayTheme.measure
  viewId?: ViewId;                                  // the pane the points were placed in
}

export interface Scene {
  version: 1;
  datasets: Map<DatasetId, Dataset>;
  layers: Layer[];                                  // bottom → top
  activeLayerId: LayerId | null;
  slices: SliceView[];                              // independent of layout, so '3d-only' keeps plane state
  view3d: View3D;
  layout: Layout;
  cursor: vec3;
  hover: vec3 | null;
  radiological: boolean;
  background: vec4;
  lighting: { ambient: number; headlight: boolean };
  annotations: Annotations;
  transparency: { mode: 'twoPhase' | 'sorted' | 'peel'; peelLayers?: number };
  quality: QualityLevel;
  measurements: Measurement[];                      // §7.5's measure tool
  compare?: SliceView[];                            // 'compare' panes; absent until first chosen
  marks: Mark[];                                    // §7.5's arrow / pen / lasso (2026-12-12)
}

/** An annotation drawn in a 2D pane (2026-12-12). World RAS mm; every point on the plane of `normal`. */
export interface Mark {
  id: MarkId;
  kind: 'arrow' | 'pen' | 'lasso';
  points: vec3[];                                   // arrow: [tail, head]; pen: open; lasso: closed
  normal: vec3;                                     // unit normal of the plane it was drawn on
  text?: string;                                    // an arrow's label, in the overlay font's charset
  viewId?: ViewId;
}

/** One mark or measurement, by id: what a click selects and `Delete` removes (2026-12-12). */
export interface AnnotationRef { kind: 'mark' | 'measurement'; id: MarkId | MeasurementId }
```

**A measurement is scene state.** Not a layer: it has no dataset, nothing colours it, and nothing about it
belongs in the layer panel's stacking order. Not host chrome either — it is exactly the kind of edit that
must persist through save/load. So it is a field on `Scene`, serialised by §4.6, drawn by §7.2's pass 3 in
**every pane that contains its points**, and listed in §8's measurement panel. The points are **world RAS
millimetres**: a 2D click becomes one through `paneToWorld` (the pointer ray ∩ that pane's derived plane), a
3D click through §7.2.3's `pick`. A screen-space measurement scaled by `mmPerPx` would be right only for a
point that happens to lie on the plane it was clicked in, and silently wrong for every 3D pick.

**A mark is scene state for the same reasons** (2026-12-12): an arrow with a label, a freehand pen stroke, or a
closed lasso, drawn by dragging in a 2D pane (§7.5) and named `marks` because `annotations` is the chrome
toggles. Its points are world RAS mm on the plane of the pane it was drawn in, and it keeps that plane's
`normal`, so a 2D pane draws it only when its own plane is that plane (normals parallel, every point within
`MEASURE_SLAB_MM`) and a lasso's area is the shoelace sum in that plane's own 2D coordinates
(`derived/marks.ts`). It is a vector outline only: a lasso never makes a voxel mask.

**`Annotations.marks: false` hides every mark and measurement** (2026-12-12) in every pane, the 3D one included,
and in `screenshot`, which keeps the flag through its `include` override, so a capture matches the screen. It is
a view toggle: nothing is deleted, a hidden annotation answers no `annotationAt`, and a draft being drawn is still
drawn. It lives in `Annotations` because it is the same kind of thing as `crosshair` — what the panes show — and
so it is saved with the scene like them; absent is shown, so every scene saved before it opens as it was, and an
older build ignores the key and shows them.

`Scene` is the **runtime** graph: it holds TypedArrays, GPU handles and worker handles, and is *not*
JSON-serialisable. GL objects live in an engine-private map keyed by `DatasetId`, declared in
`packages/engine/src/gl/resources.ts` (not part of the frozen `scene/types.ts`):

```ts
export interface GpuResources {
  volumeTexture?: WebGLTexture;      // one 3D texture per (dataset, selected 4D index)
  paletteTexture?: WebGLTexture;     // N×1 RGBA8, label datasets only
  nodeFieldTexture?: WebGLTexture;   // 2D R32F, mesh datasets — cap interpolation + de-indexed field lookup
  indexed?: MeshGeometry; deindexed?: MeshGeometry;
  capBuffers?: [MeshGeometry, MeshGeometry];   // double-buffered, grown by doubling (§7.4)
}
export interface MeshGeometry { vao: WebGLVertexArrayObject; buffers: WebGLBuffer[];
                                perTag: { tag: number; first: number; count: number }[];
                                cacheKey: string /* `${datasetId}|${maskId ?? ''}|${generation}|${clipStateHash}` */ }
```

**`SliceView.camera.center` is measured from the scene bounding-box centre, not from the cursor.** With the
cursor as the in-plane origin, setting the cursor moves the **image** under a crosshair pinned to the pane
centre — the behaviour R3 forbids, and what made left-click-to-set-cursor impossible to write, because the
point the user clicked slid away from the pointer as the click landed. With a cursor-independent anchor,
`center` is a pure pan, the crosshair is drawn where the cursor projects, and a left-drag leaves every
non-crosshair pixel byte-identical (a 3D pick is the one cursor move that may also pan, and only a pane the cursor left, §7.5, 2026-12-12). The anchor is **derived, never stored** — the centre of `Scene`'s dataset
bounds — so it changes only when a dataset is added or removed. `resetView` sets `center = [0, 0]`, framing
the **data**. The along-normal component of the plane is still the pane's point's alone (`paneCursor`, below).

**A slice pane is linked or unlinked** (2026-12-12). Linked — `SliceView.cursor` absent, the default and
everything a scene saved before this field holds — the pane cuts through `scene.cursor`, exactly as every pane did
before. Unlinked, it cuts through its own point `cursor` (world RAS mm): its plane, its crosshair, its corner info
and every 2D hit test come from that point, a click, wheel step, arrow, PgUp/PgDn, plane-from-3-points or typed
coordinate made **in that pane** moves only it (`Engine.setView(id, { cursor })`, emitting `paneCursor`), and a
cursor move from anywhere else — another pane, a 3D click, a job, an extension's `setCursor` — leaves it where it
is, including the §7.5 out-of-frame pan. `setView(id, { cursor: undefined })` links it again and removes the key,
so it snaps back to the shared slice. Unlinking at the shared cursor moves nothing. **One helper decides the
point**: `paneCursor(view, scene.cursor)` (`view/geometry.ts`), and the renderer hands an unlinked pane a frame
whose `scene.cursor` is its own point (`render/renderer.ts`'s `paneInput`, for both the draw and the pick), so no
pass knows panes can be unlinked. `scene.cursor` itself stays the one shared point: the 3D pane, its crosshair and
its `showSlicePlanes` / `showIn3D` planes, measurements' and marks' jump-to, the point tool's host jump, the
probe's `cursor` event and every extension read it and nothing else. The 3D planes following the shared cursor
only is deliberate: a plane per unlinked pane would put a plane in the 3D view that the pane beside it may not be
showing a moment later, and the simplest picture to explain is "3D shows the linked slices". An **older build**
reads the field through `remapViews`' spread and ignores it — every pane opens linked — and re-saving from it keeps
the key, so the newer build reopens the pane unlinked where it was. A malformed point in a file opens linked.

**The 3D view chooses its slice planes** (2026-12-21). `View3D.slicePlanes` lists the slice panes whose planes the
`showIn3D` layers draw there. Absent draws every one, the picture before the field; `[]` draws none. It is a filter
and nothing else: a plane still follows the shared cursor, a pane is unchanged by leaving the list, a layer still
opts in with `showIn3D`, and a plane that is not drawn is not picked. With a surface clipped at the same place it
shows a head cut by one plane. An id naming no slice pane is ignored, a malformed list in a file draws every plane,
and an older build ignores the field and draws them all. `showSlicePlanes` is read by nothing and stays for old files.

**A pane can show a volume in its own look** (2026-12-12). `SliceView.layerDisplay[layerId]` names the window
(`scale`), `colormap` and thick `slab` that volume layer is drawn with **in that pane only** — the same CT as Bone
on the left and Soft tissue on the right. Each field present replaces the layer's for that pane's draw, colour bar
and pick; an absent field, an absent entry and an absent map are the layer's own look, so every scene saved before
the field draws exactly as before. The three fields are the display a reader compares side by side; threshold,
interpolation, clear-background and the label fields stay the layer's, because they say which voxels exist or how
the data is sampled, not how it looks. **`opacity`** (2026-12-12) is the fourth: §8's Compare adds a volume on top
of another in one pane (fusion), and how strongly it covers the one below is that pane's choice — the same CT at
40 % over the MRI on the left and alone on the right. A label, tensor or RGB volume ignores the entry, as it ignores
those fields on the layer. **One substitution decides it**: `paneLayers(view, scene.layers)` (`view/geometry.ts`),
which the renderer applies in the same `paneInput` that hands an unlinked pane its point, and `collectDrawItems` /
`collectPickItems` take a volume item's layer from that substituted list — so the slice pass, the slab, the colour
bar and the pick's discards all see the pane's look and no pass knows panes can have one. Values never change: the
probe, the info panel and a pick's `value` read the dataset. A right-drag (§7.5) in a pane whose look has a
`scale` re-windows that look (`setView`), not the layer — the picture under the pointer is the one that changes.
`setView(id, { layerDisplay: undefined })` removes the key. The layer panel keeps editing the layer's own look.
An **older build** reads the key through `remapViews`' spread, ignores it — every pane shows the layer's own look —
and keeps it on re-save.

**Compare's panes are not slices** (2026-12-12). The `'compare'` layout shows two independent slice views,
`compare-a` (left) and `compare-b` (right), each with its own `mode`, camera and `layerVisibility` — so the left
can be a sagittal CT and the right a coronal MRI. They live in `Scene.compare`, never in `slices`: the app builds
2×2 and 1+3 from the first three of `slices` by mode, the 3D view draws a plane per entry of `slices`, and a
build predating Compare reads `slices` as it always did — a fourth entry there would push a canonical pane out of
2×2, add a plane to every 3D view and reach older builds. `Engine.setLayout` with kind `'compare'` creates a pane
its cells name that does not exist yet (the first cell sagittal, the second coronal, each with the camera of the
canonical pane of that mode); the panes then persist through other layouts, as `slices` do. They share
`scene.cursor` with every other pane unless unlinked (above); a pane's `layerVisibility` hides a layer from its draw **and its pick**
(§7.2.3). `Engine.views`, `setView`, `resetView` and every per-view member see them like any slice view.

### 4.6 ViewSpec — the persisted form (`*.tetravox.json`)

```ts
export interface SidecarRef {
  path: string;                     // relative to the DATASET's directory, not to the scene file
  absPath?: string;                 // fallback when the relative path misses
}
export interface DatasetRef {
  id: DatasetId; kind: 'volume' | 'mesh' | 'tractogram'; name: string;
  path: string;                     // relative to the scene file
  absPath?: string;
  fingerprint: string;              // `tvxfp1-<len:16hex>-<hash:16hex>` — see below
  sidecars?: { lut?: SidecarRef; opt?: SidecarRef; fields?: SidecarRef[] };   // `fields` appended 2026-09-06
  tract?: { maxPoints?: number | null; seed?: number;   // 2026-11-05, tractogram refs only; absent = defaults
            samples?: TractSampleSpec[] };              // sourceId names another DatasetRef.id in this file
}
export type SerializableLayer =
  Omit<Layer, 'visibleLabels'> & { visibleLabels?: number[]; label?: { name: string; mode: string;
                                   outlineWidthPx: number; visibleLabels?: number[] };
                                   annotation?: { name: string; mode: string;          // 2026-09-06: a
                                   outlineWidthPx: number; visibleLabels?: number[] } };  // surface's, sans table

export interface ViewSpec {
  version: 1 | 2;                   // `migrateViewSpec` upgrades a 1; a version ABOVE the current one is refused
  datasets: DatasetRef[];
  layers: SerializableLayer[];
  activeLayerId: LayerId | null;
  slices: SliceView[]; view3d: View3D; layout: Layout;
  cursor: vec3; radiological: boolean; background: vec4;
  lighting: Scene['lighting']; annotations: Annotations;
  transparency: Scene['transparency'];
  theme?: 'system' | 'light' | 'dark';   // v2, optional — the app's, not the engine's
  measurements?: Measurement[];          // v2, optional: absent = NONE, never "keep what the live scene had"
  marks?: Mark[];                        // 2026-12-12, optional: absent = NONE; written only when non-empty
  extensions?: Record<string, { module: string; version: number;   // §13 module blocks, optional, absent = NONE.
                                moduleVersion: string; data: unknown }>;  // written by the APP, like `theme`
  compare?: { panes: SliceView[]; active: boolean };   // 2026-12-12: `Scene.compare`; absent = no panes
}
```

**JSON has no infinity.** `Threshold.lo`/`.hi` default to `∓Infinity`, and `JSON.stringify` turns those into
`null` without a word. They are written as `null` deliberately and read back as the bound the null stands for.
The same holds one level down, for each `MeshLayer.fields[name].threshold` (§4.4, 2026-10-30); an entry
that is not an object is dropped on load rather than handed to the editor.

**What is not serialised, and why.** `LabelTable`s are re-derived from the dataset and its LUT on load. A
points layer's `labels` and `lineSegments` are re-derived from the parsed `.geo` views (§6.2) — and
`lineSegments` is a `Float32Array`, which `JSON.stringify` turns into `{"0":…}`, so persisting it would write
megabytes that restore garbage. Everything the *user* chose about a points layer is persisted. `measurements`
is the opposite case: it is plain JSON, there is nothing to re-derive it from, and it is written as-is.

**`marks` (2026-12-12)** is plain JSON like `measurements`, with two differences. `serialize()` leaves the key
out when there are none, so a scene without marks saves byte-for-byte as before. And `applyViewSpec` reads it
through `readMarks`, which drops any entry that is not well formed (unknown kind, too few points, a non-finite
coordinate, no normal), because a file is untrusted and one bad entry must not cost the load. An older build
ignores the key: the scene opens without its marks, and re-saving from that build drops them.

**Per-layer fields ride the spread, and that is a guarantee, not an accident** (2026-08-30). `serializableLayer`
is `{ ...layer }` minus the two derived points fields and plus the JSON forms of `threshold` /
`visibleLabels` / `label`; `remapLayer` is the same spread with the dataset ids remapped. So **every**
kind-specific field — including one this build has never heard of — survives save → load → `addLayer`. It was
already true, it was undocumented, and §13 depends on it: a scene re-saved by an older build must keep an
extension's points with their `id`, `group` and `ordinal` even though that build drops the `extensions` block it
cannot describe. It is stated here so that a future `SerializableLayer` narrowed to an explicit field list is
recognised as the breaking change it would be, and it is pinned by `roundtrip.test.ts`, which asserts deep
equality over every key of a fully-populated layer of each kind.

**`extensions` — §13's per-module blocks, written by the app.** Typed on `ViewSpec` exactly like `theme`, and
for the same reason: it belongs to the file, but `Engine.serialize()` cannot produce it. `toViewSpec`
enumerates `Scene` fields, and there is no extension state in `Scene` — `LayerBase.module` is a tag the engine
never interprets — so the **app** writes this field on save and hands each block back to its extension on load,
carrying an unknown extension's block forward verbatim. §13.2 owns the rules: ≤ 256 KiB of JSON per block, and
never a `LayerId` or `DatasetId` inside one, because both are reassigned on load. An extension finds its layer
again through `LayerBase.module`.

**`sidecars` — because "re-derived from the dataset and its LUT" needs the LUT.** `ernie.msh` carries no
`$PhysicalNames`, so `ernie.msh.opt` is the only source of the tissue names and colours the head is drawn in,
and a label volume's names and colours come from its `_LUT.txt`. None of that lives in `Layer`, so a
`DatasetRef` recording only `path` reopened the same file as a different-looking dataset. `SidecarRef.path`
is relative to **the dataset**, not the scene file, because a sidecar travels with the file it describes.
`Engine.load` derives the paths from wherever each dataset resolved to (`sidecarPathsFor`, exported so a host
that owns the filesystem can admit exactly the same paths). **Reading a sidecar is best-effort**: one that is
not beside this copy of the file is a missing table, never a failed load.

**`sidecars.fields` (2026-09-06) — the per-vertex files a surface had attached after it opened**, in the
order they were attached: `Engine.attachSurfaceData`'s `.annot` / morph file / data-only GIfTI. The same
dataset-relative anchor as the other two roles — SimNIBS writes `segmentation/lh.ernie_DK40.annot` a directory
away from `surfaces/lh.pial.gii`, and `../segmentation/…` survives a move of `m2m_ernie` where a scene-relative
path would not. `Engine.load` re-attaches them best-effort, in order, before the layers are restored, so a
`MeshLayer.label.name` that names one of them finds its table again (`addLayer` looks the table up **by that
name** first, and only then falls back to the seeded first table). Absent from every scene saved before it.

**`tract` — what makes a sampled field a saved one** (2026-11-05). A sampled field's values are not in the scene
file; its recipe is. `Engine.load` loads every dataset, then replays `samples` in order against the remapped
ids, and only then attaches a layer naming the result, so a scene with a tractogram, a volume and a sample step
reopens to the same picture. The budget and seed reproduce the same subset of streamlines, because selection is a
pure function of them (§6.3.1). A sample whose source is missing is reported in the load's failure list, and the
rest of the scene still opens. A build predating this field reports the dataset as failed and loads the others.

**`compare` — the Compare panes, and a `layout` every build can show** (2026-12-12). `panes` is
`Scene.compare` with its `layerVisibility` remapped on load like any view's; `active` says the scene was saved
in the `'compare'` layout. While it is, `layout` is written as the canonical `'2x2'` (the three `slices` and
`view3d`), and `applyViewSpec` restores `{ kind: 'compare', cells: panes' ids }` from `compare` instead. The
reason is the older build: one predating Compare has no grid for an unknown `LayoutKind` (the app's
`layoutGrid` returns nothing and the window fails to render), so it is given a 2×2 it can show and ignores
`compare`, which it also drops if it re-saves the file. A file without `compare` opens exactly as before and
leaves no panes behind (`roundtrip`: `serialize.test.ts`, `test/e2e/compare.spec.ts`).

**`SliceView.layerDisplay` — a pane's own look of a volume** (2026-12-12, §4.5). Written on the pane in
`slices` or `compare.panes` only while it holds one, so a scene without looks saves byte for byte as before; read
back through `remapViews`, which remaps its layer ids like `layerVisibility`'s, drops an entry naming no restored
layer, and keeps only the well-formed fields of each look (a linear or heat `scale` of finite numbers, a string
`colormap`, a `slab` of a known mode and positive finite thickness, an `opacity` in 0..1) — a file is untrusted, and a bad look costs that
look, never the load. An older build ignores it and keeps it on re-save (§4.5).

**`SliceView.cursor` — an unlinked pane's own point** (2026-12-12, §4.5). Written on the pane in `slices` or
`compare.panes` only while it is unlinked, so an all-linked scene saves byte for byte as before; read back
through `remapViews`, which drops a point that is not three finite numbers rather than fail the load. An older
build ignores it and keeps it on re-save (§4.5).

**`fingerprint` — `tvxfp1`, normative.** The producer is `tvx_core::fingerprint` (§6.0), called by
`load_volume` / `load_mesh` over the bytes the loader was handed and **before** the parser frees them (§5
rule 5). §5 rule 3 forbids the UI thread from ever seeing those bytes, so it cannot be computed anywhere else.

```text
fingerprint(bytes) = "tvxfp1-" ++ hex16(len) ++ "-" ++ hex16(h)
```

* `len` is `bytes.len()` as a u64, 16 lower-case hex digits.
* `h` is **FNV-1a-64** (offset basis `0xcbf29ce484222325`, prime `0x100000001b3`) over a canonical stream,
  finished with MurmurHash3's `fmix64` avalanche, formatted the same way.
* The canonical stream is the 8 bytes of `len` **little-endian**, then the sampled chunks in ascending offset
  order.
* The chunks are the whole slice when `len ≤ 8 MiB`; otherwise exactly three 1 MiB windows — at `0`, at
  `len/2 − 512 KiB`, and at `len − 1 MiB`. Above 8 MiB those never overlap, so any file is digested over 3 MiB
  (8.9 ms on the 184 MB `ernie.msh`).

This **identifies** a file; it does not authenticate one. The algorithm is written out rather than delegated
to a hasher's default because the string is persisted and has to mean the same thing on every platform and in
every future build; it uses only `^`, `*` and shifts on u64, so it is identical on wasm32 and native. Two
files of different length always differ. An edit to a file larger than 8 MiB that touches none of the three
windows is **not** detected — the accepted price of not reading 180 MB twice for a dialog. The digest is of
the bytes the loader was handed, i.e. **after** `.gz` inflation, so a `.nii` and a `.nii.gz` of one volume
share a fingerprint. Sidecars are **not** digested: recolouring a tissue must not make the file look
different. A tractogram is hashed while it streams (`tvx_core::fingerprint::Streaming`, §6.3.1), to the same
string `fingerprint(&bytes)` gives, because a 10 GB file is never whole in memory.

### 4.7 Engine facade

`packages/engine/src/api.ts` is exactly this interface. Frozen (§12.3). It imports the §4.1–§4.6 types from
`./scene/types`, `Capabilities` from `./gl/caps` (§7.1), and the concrete `TetravoxEngine` from `./engine` —
the single **value** import, so `create()` can return a working engine synchronously. `./engine` imports back
with `import type` only, so there is no runtime cycle.

**Everything the UI can do must be reachable from the `Engine` API alone** (§8). That is why `resetView`,
`cameraPreset`, `setAnnotations`, `heapBytes` and `renderNow` are part of the interface rather than optional
extras the app duck-types, and why `nudgeCursor`, `labelCentroids`, `contourAtScreen`, the measure members and
the coordinate-space members live here: each is engine geometry the app is forbidden to re-derive.
`MockEngine` implements the interface with no GL — a *compile-time* proof that it is implementable without a
context; the behavioural no-GL engine the app is developed against is `packages/app`'s `NoGlEngine`.

```ts
export type DatasetSource =                     // maps 1:1 onto protocol `LoadSource` (§6.5.1)
  | { kind: 'path'; path: string; sidecars?: { lut?: string; opt?: string } }
  | { kind: 'file'; file: File; sidecars?: { lut?: File; opt?: File } }
  | { kind: 'bytes'; name: string; bytes: ArrayBuffer;
      sidecars?: { lut?: ArrayBuffer; opt?: ArrayBuffer } };

export type NewLayer = { datasetId: DatasetId; kind: Layer['kind'] } & Partial<Layer>;
export type CameraPreset = 1 | 2 | 3 | 4 | 5 | 6 | 'A' | 'P' | 'L' | 'R' | 'S' | 'I';   // §7.5

export type CoordSpaceRef =
  | { space: 'world' }
  | { space: 'voxel'; datasetId: DatasetId }
  | { space: 'tkr'; datasetId: DatasetId }
  | { space: 'mni-affine'; datasetId: DatasetId }
  | { space: 'mni-nonlinear'; datasetId: DatasetId };
export interface CoordSpaceOption {
  ref: CoordSpaceRef; label: string; decimals: number;
  enabled: boolean; reason?: string; loading?: boolean;
}
export interface FsaverageSpec {
  surfaceId: DatasetId;         // the subject surface being looked at
  subjectSphereId: DatasetId;   // that hemisphere's sphere.reg
  fsavgSphereId: DatasetId;     // fsaverage/surf/<hemi>.sphere
  fsavgSurfaceId?: DatasetId;   // fsaverage/surf/<hemi>.pial — the coordinate that is quoted
  targetName?: string;
}

export interface PickResult {
  layerId: LayerId; datasetId: DatasetId;
  elementId: number;                            // Gmsh element number (§6.2), plane index for slice quads, or
                                                //   a held streamline's index for tracts (§7.4.1)
  elementKind: 'tri' | 'tet' | 'slice' | 'streamline';   // 'slice'/'streamline' from the layer kind; else bit 24
                                                //   — a volume layer's own iso3d surface is 'tri', elementId 0
  world: vec3; depth: number;
}
export interface ProbeRow {
  layerId: LayerId; layerName: string; kind: Layer['kind'];
  voxel?: vec3; value?: number | vec3;
  labelId?: number; labelName?: string;
  elementId?: number; tag?: number; tagName?: string;
  fields?: { name: string; value: number | number[]; units?: string; label?: string }[];   // §4.4 `MeshLayer.fields`
  vertex?: number; vertexWorld?: vec3;                          // surfaces (§3)
  fsavgVertex?: number; fsavgWorld?: vec3; fsavgSpace?: string;
  streamline?: number;                                          // tracts: the index IN THE FILE (§7.4.1)
  streamlineFields?: { name: string; value: number; units?: string }[];  // dps; `fields` holds the dpv
  groups?: string[];                                            // every group holding this streamline
}
export interface ProbeResult { world: vec3; mni?: vec3; tkr?: vec3; tkrVolume?: string;
                               mniNonlinear?: vec3; rows: ProbeRow[] }
export interface LabelCentroid { id: number; centroid: vec3; count: number }   // world RAS

// §13's point tool (2026-08-30). Additive; absent, nothing here is armed.
export interface PointToolSpec {
  layerId: LayerId;
  mode: 'select' | 'place';                     // 'place': EVERY left click appends, with no hit test
  template?: { color?: vec4; radiusMm?: number; group?: string };
}
export interface PointSelection { layerId: LayerId; pointId: string; index: number }   // id is the identity
export interface PointToolEvent {
  layerId: LayerId;
  kind: 'placed' | 'selected' | 'dragEnd' | 'cleared';
  pointId: string | null;                       // null with index −1 for 'cleared'
  index: number;
  world?: vec3; viewId?: ViewId;
}

export interface ScreenshotOptions {
  target: 'view' | 'grid'; viewId?: ViewId;
  width?: number; height?: number; scale?: number; dpi?: number;   // dpi written to the PNG pHYs chunk
  background: 'scene' | 'white' | 'transparent';
  include: { colorbar: boolean; orientationLabels: boolean; crosshair: boolean;
             cornerInfo: boolean; scaleBar: boolean; orientationCube: boolean };
  autoTrim: boolean;
}
export interface LoadProgress { datasetId: DatasetId; phase: LoadPhase; done: number; total: number }

export interface EngineEvents {
  cursor: vec3;
  hover: vec3 | null;
  pick: PickResult | null;
  probe: { world: vec3; result: ProbeResult };   // an ASYNC row landed for a point that is still current
  layers: Layer[];
  datasets: Dataset[];
  measurements: Measurement[];
  pointTool: PointToolEvent;                     // §13's point tool did something (2026-08-30)
  marks: Mark[];                                 // 2026-12-12: Scene.marks changed
  arrowLabel: { viewId: ViewId; x: number; y: number } | null;   // an arrow waits for its label at its tail
                                                 //   (CSS px from the canvas top-left); null once done
  progress: LoadProgress;
  frame: { viewId: ViewId; cpuMs: number; gpuMs?: number; quality: QualityLevel['name'] };
  quality: QualityLevel;
  error: { code: string; message: string; datasetId?: DatasetId };
}

export interface EngineOptions {
  dpr?: number; deterministic?: boolean;        // deterministic: fixed clock, no timer query, sync render (§11)
  forceDiscardClip?: boolean;                   // §7.4 fallback-path test axis
  forceCaps?: Partial<Pick<Capabilities, 'norm16' | 'floatLinear' | 'clipDistance' | 'timerQuery'>>;
                                                // §7.1 test axis; may only REMOVE a capability, never add one
  aa?: 'auto' | 'off';
}

export interface Engine {
  readonly caps: Capabilities;                  // §7.1
  readonly scene: Readonly<Scene>;
  readonly views: ReadonlyArray<View>;

  addDataset(src: DatasetSource): Promise<Dataset>;
  removeDataset(id: DatasetId): void;           // terminates that dataset's worker (§5)
  cancelDataset(id: DatasetId): void;           // cancels an in-flight load

  addLayer(spec: NewLayer): Layer;
  removeLayer(id: LayerId): void;
  updateLayer<T extends Layer>(id: LayerId, patch: Partial<T>): void;
  reorderLayers(order: LayerId[]): void;
  setActiveLayer(id: LayerId | null): void;

  setCursor(world: vec3): void;
  stepCursor(viewId: ViewId, steps: number): void;            // ±1 voxel along the view normal (§7.5)
  nudgeCursor(viewId: ViewId, dx: number, dy: number): void;  // ±1 step IN THE PLANE (§7.5 arrows)
  setLayout(layout: Layout): void;
  setView(id: ViewId, patch: Partial<SliceView> | Partial<View3D>): void;
  setRadiological(on: boolean): void;

  pick(viewId: ViewId, px: number, py: number): PickResult | null;
  setCursorFromPick(viewId: ViewId, px: number, py: number): boolean;
  contourAtScreen(viewId: ViewId, px: number, py: number): LayerId | null;   // §7.4
  probe(world: vec3): ProbeResult;
  layerStats(layerId: LayerId): Stats | undefined;   // §7.5: the shown 4D frame's Stats (2026-12-17)

  coordinateSpaces(): CoordSpaceOption[];                     // §3, §8's selector
  toSpace(ref: CoordSpaceRef, world: vec3): vec3 | null;      // null, never a fallback, when unresolvable
  fromSpace(ref: CoordSpaceRef, value: vec3): vec3 | null;
  setTemplateSpace(datasetId: DatasetId, space: TemplateSpace | null): void;
  attachFsaverage(spec: FsaverageSpec | { surfaceId: DatasetId; clear: true }): Promise<boolean>;
  sampleTracts(spec: TractSampleSpec,           // 2026-11-05: a new per-vertex field on the tractogram (§6.3.1)
               onProgress?: (done: number, total: number) => void): Promise<TractFieldInfo>;
  setTractBudget(datasetId: DatasetId, maxPoints: number | null): Promise<TractogramDataset>;
                                                //   re-reads the file at that budget and replays `samples`
  attachTractFile(datasetId: DatasetId, src: DatasetSource): Promise<TractFieldInfo[]>;  // §6.3.1; a sidecar in `ViewSpec`
  tractStructure(datasetId: DatasetId): Promise<TractStructure>;
  tractPoints(datasetId: DatasetId, first: number, count: number): Promise<Float32Array>;  // <= TRACT_READ_CHUNK
  tractFieldValues(datasetId: DatasetId, kind: 'vertex' | 'streamline', name: string, first: number, count: number): Promise<Float32Array>;  // <= TRACT_READ_CHUNK
  setTractStreamlineField(datasetId: DatasetId, field: { name: string; values: Float32Array; units?: string }): Promise<TractFieldInfo>;  // not saved
  removeTractField(datasetId: DatasetId, kind: 'vertex' | 'streamline', name: string): Promise<void>;
  tractScan(datasetId: DatasetId, onChunk: (chunk: TractScanChunk) => void | Promise<void>,   // 2026-11-05: §6.3.1
            opts?: TractScanOptions): Promise<{ streamlines: number; points: number }>;      // every streamline; not saved, not budgeted
  tractStyleInfo(layerId: LayerId): TractStyleInfo | null;   // visible count + group rows; null until landed
  attachSurfaceData(datasetId: DatasetId, src: DatasetSource): Promise<MeshDataset>;   // 2026-09-06: §6.5.2's
                                                //   `attachField` on that dataset's worker; grows `fields` /
                                                //   `labelTables` in place, changes no layer, remembers the path
                                                //   as `DatasetRef.sidecars.fields`
  attachLabelNames(datasetId: DatasetId, src: DatasetSource): Promise<VolumeDataset>;   // 2026-11-06: §6.5.2's
                                                //   `parseLut` on that worker; replaces `labelTable` in place and
                                                //   remembers the path as `DatasetRef.sidecars.lut`
  setVolumeValues(datasetId: DatasetId, values: TypedArray): Promise<VolumeDataset>;   // 2026-12-21: §6.5.2's
                                                //   `volumeSetValues`; new samples on the same grid, in place; not saved

  setMeasureMode(on: boolean): void;            // while on, a left-click PLACES A POINT in any pane
  measureMode(): boolean;
  addMeasurement(spec: NewMeasurement): Measurement;   // the engine assigns the id and the `M<n>` name
  removeMeasurement(id: MeasurementId): void;
  cancelMeasurement(): void;                    // Esc — drops the gesture, keeps what is placed

  setMarkTool(kind: Mark['kind'] | null): void; // 2026-12-12: arrow / pen / lasso; a 2D drag draws it.
  markTool(): Mark['kind'] | null;              //   Arming displaces measure + point tool; null disarms
  addMark(spec: NewMark): Mark;                 //   only a mark tool. The engine assigns the id.
  removeMark(id: MarkId): void;
  cancelMark(): void;                           // Esc — drops the stroke, or the arrow awaiting its label
  commitArrow(text: string): Mark | null;       // the arrow awaiting its label, with `text` ('' = none)

  setPointTool(spec: PointToolSpec | null): void;   // §13; arming disarms measure mode and vice versa,
                                                //   materialises `p<index>` ids, and null clears + emits 'cleared'
  pointTool(): PointToolSpec | null;
  pointAtScreen(viewId: ViewId, px: number, py: number): PointSelection | null;   // CSS px, like pick()
  paneAt(x: number, y: number): PaneHit | null;                                  // canvas DEVICE px, top-left
  setPointSelection(sel: { layerId: LayerId; pointId: string } | null): void;     // by ID, never by index
  pointSelection(): PointSelection | null;      // re-resolved against the current points[]

  labelCentroids(layerId: LayerId): Promise<LabelCentroid[]>;      // §6.5.2's op
  resetView(viewId: ViewId): void;              // §7.5 `r`: refit to the scene bounds
  cameraPreset(viewId: ViewId, preset: CameraPreset): void;
  setAnnotations(patch: Partial<Annotations>): void;
  setTheme(patch: Partial<OverlayTheme>): void; // the colours §7.2 pass 3 draws its chrome in. NOT part of
                                                //   Scene: a theme belongs to the window, so §4.6 never
                                                //   serialises one. Defaults are DEFAULT_OVERLAY_THEME.
  heapBytes(id: DatasetId): number | undefined; // from that dataset's last Res (§6.5.2)
  iso3dStatus(layerId: LayerId): Iso3dStatus;   // {pending, total}, {0,0} when the layer owns none; appended
                                                //   2026-12-12: reduction? (the factor of a coarsened surface
                                                //   on screen) and refused? (why the level has none), §4.4

  requestRender(viewId?: ViewId): void;
  renderNow(): void;                            // draw synchronously — §11 readback, screenshot path
  whenSettled(): Promise<void>;                 // §7.2 — every golden test awaits this
  screenshot(opts: ScreenshotOptions): Promise<Blob>;
  readPixel(viewId: ViewId, px: number, py: number): Uint8Array;   // RGBA8, backs expectPixel (§11)

  serialize(): ViewSpec;
  load(spec: ViewSpec, resolve: (r: DatasetRef) => string | null, signal?: AbortSignal): Promise<void>;

  on<E extends keyof EngineEvents>(e: E, cb: (p: EngineEvents[E]) => void): () => void;
  destroy(): void;

  setSliceMode(viewId: ViewId, mode: SliceMode): void;   // 2026-12-12: a 2D pane on a preset normal/up
  layerThumbnail(layerId: LayerId, opts?: { width?: number; height?: number;
                                            display?: VolumeDisplayOverride }): Promise<Blob | null>;
                                                //   2026-12-12: one layer alone, PNG, default 96×64 device px
  frameLayer(viewId: ViewId, layerId: LayerId): void;          // 2026-12-12: fit a slice pane to one layer
  annotationAt(x: number, y: number): AnnotationRef | null;   // 2026-12-12: canvas CSS px, top-left
  setAnnotationSelection(ref: AnnotationRef | null): void;    // 2026-12-12: drawn in OverlayTheme.select
}

export function create(canvas: HTMLCanvasElement, opts?: EngineOptions): Engine;
```

**The `probe` event closes the hole in "a mesh probe is at most one round trip stale".** `probe()` is
synchronous while `locate` and `nearestVertex` are worker calls, so the row the `cursor` event's probe
returns is the one from *before* the click. A runtime calls `probeLanded(world)` when an async row lands and
the engine re-emits it as `probe` if that point is still the cursor or the hover. It is its own event and not
a second `cursor` because the app's `cursor` handler also clears the coordinate bar's draft, and a probe
landing must not delete what a user is typing.

**The point tool's five members are the same shape as measure mode's, and for the same reason.** Only the
engine can turn a pane pixel into a world point, and §8 forbids the app deriving one — so the *mode* is engine
state, the app (or a §13 extension) owns the button that arms it, and `input/pointer.ts` is where a click becomes
a placement or a grab (§7.5 has the grammar). Three things are decided here rather than in a host:
**selection is by `points[].id`**, so it survives the `points` replacement every edit is — the engine re-finds
it after each `updateLayer` and emits `cleared` when the id has gone, rather than leaving a ring on whatever
took that index; **arming materialises ids**, giving a layer whose points carry none a `p<index>` each, so the
tool, the selection and the saved scene name the same contact by the same string; and **a ghost is never
hit**, because a ghost is the projection of a point on another slice and dragging one would move a contact in
a plane it is not in. `pointAtScreen` is the hit rule on its own, for a host that wants to ask without
selecting — and **`paneAt` (2026-09-05) is what makes it usable by one**: every hit test on this facade is
*per pane* and takes pane-local coordinates, while a host that owns the pointer has a canvas coordinate and
no way to turn one into the other. It is the pointer layer's own existing question made public (canvas device
pixels in, `{ viewId, is3D, x, y, width, height }` pane-local device pixels out, `null` in a layout's gaps),
not a second implementation of §4.5's viewport arithmetic. Without it an embedded host must guess the active
pane, which is wrong in every layout with more than one. The rings the tool shows are `DrawInput.pointSelection`/`pointHot` (§7.2), which are *not* on this
facade: a ring is not something the UI does.

**`paneCursor` and `SliceView.cursor` are §4.5's pane link** (2026-12-12). There is no link member: `setView(id,
{ cursor: p })` unlinks a slice pane at `p` (or moves an unlinked one), `setView(id, { cursor: undefined })`
links it, and the `paneCursor` event says so, `{ viewId, world | null }`, because the pointer layer moves an
unlinked pane's point inside the engine and the app's coordinate bar reads it. `stepCursor`, `nudgeCursor`,
`setCursorFromScreen` and `pick` act on the pane's own point; `setCursor` and `setCursorFromPick` act on the
shared one, as before.

**`setSliceMode` and `layerThumbnail` are §8's Compare layout** (2026-12-12). `setSliceMode` was already on
the concrete engine (§7.5's way back from oblique); a Compare pane's orientation picker needs it, and the preset
`{normal, up}` is engine geometry the app may not re-derive. `layerThumbnail` draws one layer **alone**, with no
chrome: a volume cut axially through the centre of what it draws, any other kind in the 3D view. **Since
2026-12-12 both are framed on what the layer shows** (`view/frame.ts`): a volume on its voxels above the background
plateau `clearBackground` uses (the whole volume when it has none), a point set on its points and labels (a Gmsh
electrode net has no triangles, so its dataset box was empty and its points fell outside the frame — the black
"Planned sites" card), anything else on its dataset; the slice is fitted to that box's in-plane extent and the 3D
camera to its extent as seen from the camera, not to the corner-to-corner diagonal. A volume is drawn at 4× per
side and box-averaged down, so a noisy scan minified onto a card shows its local mean rather than one sample per
card pixel (a bone-kernel CT under an 80 HU window read as white speckle). A thumbnail carries no RAD/NEU badge and
no marks, measurements or rings: §8's chrome is required on panes, and a thumbnail is a picture of a layer, not a
pane. A thumbnail draws its layer **even with the layer's eye off, and at opacity 1** (2026-12-12): the card
identifies the layer rather than previewing a blend — a head mesh at 0.35 over the card's black was a dim blob —
and §8's drop shows a hidden layer, so its card must show what the drop will. A look's own `display.opacity` is
still drawn. The override is swapped in and the
original layer object restored inside the shot, with no `layers` event, so the strip sees no change. It reuses `screenshot`'s technique — the drawing buffer is resized to the requested size, the frame
drawn and read, and every override (layout, cursor, annotations, the view's camera and `layerVisibility`)
restored inside one task, so the panes on screen never show it — and it re-draws while that draw started
worker requests, so the image is the settled one. It is not live: the app asks for one per layer while in
Compare, and again when the layer object changes (§8). `null` for an unknown layer. `display` (2026-12-12) draws
a volume in that §4.5 per-pane look, set on the shot's view for the shot only, so the strip can show a preset as
it will look; absent is the layer's own look.

**`frameLayer`** (2026-12-12) is §8's Compare drop: the slice pane's camera fits that same box in its own plane,
centred on it, `mmPerPx` clamped to §7.5's range and remembered as the pane's fit; the orientation is untouched.
The pane's point — its own when unlinked, the shared cursor when linked — moves to the box centre **only when it
lies outside the box**, so a crosshair inside the scan stays where the user put it and a pane is never framed on a
scan whose slice it cannot show. Moving the shared cursor moves every linked pane, which is what linked means.
**`annotationAt` / `setAnnotationSelection`** (2026-12-12) are §7.5's annotation selection: the hit test is the
draw's own placement (`placeOnPane` in `render/passes/overlay.ts`), within `ANNOTATION_HIT_CSS_PX` = 6 CSS px of a
drawn segment, nearest wins, and the selection is frame state (never `Scene`) drawn in `OverlayTheme.select`;
an id that no longer exists draws nothing. The host owns which one is selected and what `Delete` does.

**The mark members (2026-12-12) are measure mode's shape plus one hand-off.** The engine owns the tool and turns
the drag into world points; the label of an arrow is typed into a DOM field the **app** owns, because the
engine draws nothing outside the canvas. So a finished arrow drag is not yet a mark: the engine keeps it as a
draft, emits `arrowLabel` with where its tail is on the canvas, and the host answers with `commitArrow(text)`
or `cancelMark()`. `addMark` is the programmatic twin, as `addMeasurement` is. The `marks` event is its own for
`measurements`' reason, and a `PointToolEvent.reason` of `'mark'` says an annotation tool displaced the point
tool.

`attachFsaverage` composes three §6.5 ops — `vertices` on the fsaverage sphere, `sphereMap` on the subject's,
`vertices` on the fsaverage surface — and caches all three, so a second surface of the same hemisphere costs
nothing. It resolves `false` rather than throwing on every miss, including a node-count mismatch: nothing
about fsaverage is bundled, so "there is none here" is the ordinary answer. `setTemplateSpace` exists because
the engine **cannot** find a registration itself — §5 keeps the filesystem in Electron's main process, and a
`toMNI/` folder is *beside* the volume — so the host discovers it, loads the warps through the ordinary
`addDataset`, and hands the result back.

**Computed volumes** (2026-12-21). `volumeSource(name, dims, affine, data)`, exported beside the facade, makes a
`DatasetSource` of an array: the bytes of a NIfTI-1 file, so it opens as any file does, §6.1's label test included.
A map opened as zeros would therefore be a label volume; open it with values of the kind it will show.
`setVolumeValues` then replaces the samples of a one-volume dataset:

* `values` has the type and length of `VolumeDataset.data`, raw and i fastest. It is copied before the call returns.
* **Kept:** the dataset object and id, grid, scaling, `isLabel`, and every layer setting, the intensity window
  included. **Replaced:** `data`, `stats`, `gpu`, `labelIds`, `denseIndexOf`, the texture. **Rebuilt from them:**
  probes (a `probe` event at the cursor), `labelCentroids`, iso and `iso3d` surfaces (the old one stays until the
  new one lands), and mesh isolations by its labels. A `datasets` event follows.
* **Latest wins** (§5 rule 6). Values still waiting are dropped when newer ones come, and a dropped call settles
  with the newer one, so every promise means "values at least this new are shown".
* It rejects and changes nothing for a wrong length or type, a 4D or `framed` series, and values that are not ids
  given to a label volume. A pending call rejects when the dataset is removed.
* Not saved: a `ViewSpec` names the file. A tract field sampled from the volume (§6.3.1) is a copy and stays.

---

## 5. Process / thread architecture

```
┌──────────────────── Electron main ─────────────────────┐
│ protocol.registerSchemesAsPrivileged([{ scheme:        │
│   'tetravox', privileges:{ standard, secure,           │   ipc (small JSON only):
│   supportFetchAPI, stream, corsEnabled }}])            │   openDialog() -> string[]
│ protocol.handle('tetravox', …)                         │   getDroppedFilePath(File) -> string
│   tetravox://app/…   renderer bundle + *_bg.wasm       │   menu / window / CLI argv
│                      (content-type: application/wasm)  │
│   tetravox://file/<percent-encoded absolute path>      │
│                      streaming Response over the disk  │
│ win.loadURL('tetravox://app/index.html')  — NEVER loadFile()
└───────────────────────────┬────────────────────────────┘
                            │ contextBridge (preload)
┌───────────────────────────▼────────────────────────────┐
│ Renderer (UI thread)                                   │        postMessage (transferables)
│  React chrome · @tetravox/engine (WebGL2)              │◄──────────────────────────────────────┐
│  holds: GPU textures/VBOs, VolumeDataset.data (probes) │                                       │
│  holds: NO mesh bulk arrays, NO raw file bytes         │                                       │
└────────────────────────────────────────────────────────┘                                       │
        ▲ spawns one worker per dataset                                                          │
┌───────┴─────────────────────────────────────────────────────────────────────────────────────┴──┐
│ dataset worker  (module Worker under the tetravox:// origin, one wasm instance)                 │
│   fetch('tetravox://file/…')  →  DecompressionStream('gzip') when .gz  →  Uint8Array  →  WASM   │
│   owns exactly one parsed dataset by handle. Closing the dataset = worker.terminate().          │
│   ops: §6.5.  progress + cancel are part of the protocol.                                       │
└─────────────────────────────────────────────────────────────────────────────────────────────────┘
```

Rules:

1. **Worker-per-dataset.** Each volume or mesh gets its own Web Worker and its own WASM instance.
   `removeDataset(id)` ⇒ `worker.terminate()`. That is the only way to give wasm linear memory back:
   `WebAssembly.Memory` has `grow` and no shrink, and Rust's wasm dlmalloc keeps freed pages, so a worker's
   high-water mark is permanent for its lifetime.
   **The compiled module is shared, the instance is not** (2026-12-21). The page fetches and compiles the wasm once
   (`shareWasm`) and posts the `WebAssembly.Module` to each worker, which instantiates it with a memory of its
   own; terminating one frees that memory as before. If the page cannot compile it, each worker loads its own.
2. **No utility worker.** The only cross-dataset op is `isolate` with a `labelVolume` criterion, evaluated in
   the *mesh* worker from a copy of the label volume the UI thread already holds for probes (27 MB) — cheaper
   than shipping 4.7 M tet centroids (56 MB) the other way. A second cross-dataset op gets the utility
   worker, and that is an ARCHITECTURE.md edit.
   **Sampling onto a tractogram is not such an op, and needs no utility worker** (2026-11-05). Each step runs on
   one dataset's worker, as `sphereMap` does: `tractPoints` reads a chunk of at most `TRACT_SAMPLE_CHUNK`
   (1,000,000) points from the tractogram's worker, `volumeSample` or `meshSample` evaluates it in the source's
   worker, and `tractFieldChunk` writes the values back. The UI thread only relays one bounded chunk at a time and
   never computes on it (AGENTS rule 6). Those three ops' `points`, `tangents` and `values` are **donated** in the
   §6.5.2 table, because nothing on the UI thread keeps them.
   **That copy is structured-cloned, never transferred.** `VolumeDataset.data` is retained on the UI thread
   for probes; putting it in a transfer list detaches it and every subsequent probe throws or reads garbage.
   **General rule: `Req.args` buffers are never added to a transfer list unless the §6.5.2 op table marks the
   argument as donated.** Rule 2's sampling ops do, and `volumeSetValues`, whose copy of the caller's array goes
   to the worker and comes back as `VolumeDataset.data`.
3. **Bytes never cross IPC and never touch the UI thread.** Electron IPC *copies* ArrayBuffers; only
   `MessagePort` transfers across processes. IPC carries dialogs, menus, paths and CLI args. The worker
   fetches `tetravox://file/…` itself.
4. **Gzip in the worker.** `.gz` is inflated with a streaming `DecompressionStream('gzip')` piped from the
   fetch body. The Rust readers *also* sniff `1f 8b` and inflate with `flate2`, so the crates stay usable
   natively and in plain-browser mode. Chromium's stream stops at the end of the first member and errors
   on whatever follows; on that error alone the worker reads the file again **undecoded** and lets
   `flate2` inflate every member (§6.1). A stream that ends early is an `io` error worded as an incomplete
   file. Every read error is `io`, never the `panic` that poisons a worker.
5. **Input bytes are copied into WASM once** and the input buffer is dropped before the parser returns; the
   inflate output is dropped too.
6. **Latest-wins and cancellation.** Latest-wins is keyed on the caller-supplied opaque `key`
   (`"${layerId}:cut"`) and drops *queued* requests. An in-flight WASM call **runs to completion** — WASM is
   not preemptible, and without `SharedArrayBuffer` (§1) there is no buffer a second thread can write that the
   running call could poll; while a synchronous wasm call runs, the worker's event loop cannot process a
   `Cancel` anyway.
   **Therefore: the only cancellation mechanism is `worker.terminate()`.** `Engine.cancelDataset(id)`
   terminates that dataset's worker and the compute client synthesises
   `{ ok: false, error: { code: 'cancelled' } }`. A load has nothing worth keeping, so this is free. The other
   long ops — `buildTopology`, `marchingCubes`, `marchingTets` — are **not** cancellable: terminating would
   throw away a parsed 492 MB mesh to save under two seconds. `ProgressSink::aborted()` survives in
   `tvx-core` for the native/CLI build; the wasm implementation always returns `false`, and no §6.4 export
   takes an abort argument.
7. **Results are owned buffers, never views** (§6.4).
8. A wasm `panic!` or `Error::OutOfMemory` poisons the module: the client tears down the worker, marks the
   dataset failed, and emits `error`. It never retries into the same instance.
9. **`tetravox://file/` reads only user-named paths.** A privileged scheme with `supportFetchAPI` is reachable
   from every module Worker under the origin, so an unrestricted `tetravox://file/<path>` is an
   arbitrary-file-read primitive. Main keeps an allow-list of resolved, symlink-flattened absolute paths and
   admits one only from a user gesture — the Open dialog, a drop, macOS `open-file`, CLI argv — then answers
   anything else with 403. Preload exposes `allowPath(path)`, never a read. Requests are checked against the
   *resolved* form of what they asked for, so neither `..` nor a symlink walks out of the set.
   The worker also fetches sidecars, which are derived sibling paths and not user-named, so `allowPath` on a
   dataset must admit that dataset's sidecars at the same time. The document's CSP carries
   `connect-src 'self' tetravox:` because `tetravox://file` is a *different host* from `tetravox://app`.
10. **Writing is a second, narrower allow-list, and only main puts anything on it.** Scene writes go
    to `scene-io.ts`'s `writable` set, which the Save sheet fills. The single carve-out from "being able to
    read `T1.nii.gz` must never imply being able to overwrite it" is the app's own scene format: **main
    handing the renderer a `*.tetravox.json` to open** admits that path for writing
    (`scene-io.ts#allowOpenedScene`), because opening a scene *is* naming the file ⌘S will save over. It is
    one compound extension, matched on the whole suffix (`isScenePath`), so §7.6's `_LUT.json` is not a scene
    and gains nothing. Nothing else widens that list.

    **It is minted at main-owned delivery points, never by a read.** `showOpenSceneDialog`'s result;
    `menu.ts#sendOpenScene`, which is the scene half of the `tetravox:opened` routing (argv, `open-file`, a
    second instance, File ▸ Open Recent, Sample Data); the `tetravox:startup-scene` drain;
    validated native scene API `open-scene` dispatch; and `tetravox:dropped-path`, which **preload** sends
    from `getDroppedFilePath` — `webUtils.getPathForFile`
    answers only for a `File` the user really dragged, so that path is a gesture main can trust and renderer
    script cannot manufacture one. `readSceneFile` admits **nothing** (2026-08-30): `tetravox:allow-path`
    takes any existing absolute path with no gesture, so a write derived from a read was a write the renderer
    could mint for any scene file on the disk — read it, then overwrite it, with no dialog anywhere.
11. **Extension file IO is five channels, and a module-scoped write list** (`main/module-io.ts`, registered from
    main like `registerJobIpc()`; §13). Small text only, paths in both directions, and each one narrower than
    a door that is already open:

    | Channel | What it does |
    |---|---|
    | `tetravox:module-read-text` | UTF-8 text of a path **already on the read allow-list**, ≤ 1 MiB, extensions `.tsv .csv .json .txt .fcsv`. It admits nothing and has no write twin — a policy restatement of what `readSceneFile` (8 MiB, any allow-listed path, no content check) and `tetravox:subject-spaces` already return. |
    | `tetravox:module-open-dialog` | An Open sheet with the reader's title and filters; the result is allow-listed exactly like File ▸ Open's. |
    | `tetravox:module-save-dialog` | A Save sheet whose result admits the chosen path **and** the writer's declared same-directory siblings for writing. |
    | `tetravox:module-write-text` | UTF-8 text, ≤ 8 MiB, to a path on **that extension's** list, `.part` + rename, with an optional main-side `.bak` copy first. Extensions `.tsv .csv .json .txt .fcsv .svg .html` (2026-09-03) — the channel had **no** filter before, so an extension holding a `{name}`-derived sibling admission could write an executable beside the table the user named. |
    | `tetravox:module-write-binary` | **Figure bytes** — `.png` or `.pdf` (`.pdf` appended 2026-09-03) — ≤ 32 MiB, to a path on that extension's list. Everything else is `module-write-text`'s, unchanged and the same code path; the two differ only in the extension list and the cap, and main picks which from the channel it was called on rather than from the shape of an argument. A multi-page QC figure is a PDF and not a tall raster, which is what the second extension buys; the path admission is untouched. |

    The write list is `Map<moduleId, …>`, separate from `scene-io.ts`'s `writable`: an extension cannot write over
    a scene, the scene channel cannot write an extension's files, and one extension's Save sheet admits nothing for
    another. A **sibling template** (`{name}.{stamp}.bak`, `{stem}_editlog.json`) must match
    `^[A-Za-z0-9_.{}-]{1,96}$` before substitution, and after substituting `{name}` (the basename), `{stem}`
    (it without its extension chain) and `{stamp}` (`YYYYMMDD-HHMMSS`) must still be a plain name — no
    separator, no `..`, no brace left over — so a sibling is always in the chosen file's own directory. A
    stamped template is admitted as a *shape*, because the backup a later save mints carries its own moment.

    **A `{derivatives}` template is the second sibling class** (2026-09-03), and it is the one that is not
    beside anything: `{derivatives}/tetravox/sub-{id}/ieeg/figures/sub-{id}_desc-spacing_qc.svg`. The token
    resolves to an ancestor of the chosen file **named** `derivatives` — an extension already inside a
    derivative keeps its figures in that tree — or else to `<bidsroot>/derivatives`, where an ancestor holds
    `dataset_description.json`; at most eight ascents, and **dropped** when neither is found, because an
    extension writing `tetravox/sub-01/…` into whatever directory a user happened to save into is a
    derivative tree in the wrong place. Beside `{name}`, `{stem}` and `{stamp}`, a template may name the
    anchor's own BIDS entities — `{sub}` is `sub-P076`, `{id}` its label, `{space}` the `space-` label — and a
    token the anchor does not carry drops the template rather than substituting an empty string. Every
    segment is re-validated against the plain-name rule **after** substitution, so a hostile anchor name
    cannot climb back out of the subtree; a derivatives target is admitted as an exact path and never as a
    stamped shape; and the write creates the directories under it (`mkdir -p`, the line a `--job` `out` name
    already needed), which it may do because they are the only admitted paths outside the directory the user
    chose. The consent sheet says "in the dataset's derivatives folder" for one of these rather than "beside
    the file you save", which would understate what the manifest grants.
    The `.bak` is copied **in main**, from the file about to be replaced, so backup bytes never cross IPC; the
    write goes to `<path>.part` and is renamed, the `sample-data.ts` precedent, so an interrupted save leaves
    the previous table rather than half the new one; and the written path is allow-listed for reading, as
    `writeSceneFile` does. A writer that declared no `{name}.{stamp}.bak` gets no backup and still saves.

    **Sibling discovery stays in the renderer.** `modules/hostFiles.ts` instantiates the manifest's patterns
    for an anchor path and probes each candidate with `bridge().allowPath` — the `open/sources.ts#firstAllowed`
    precedent, where `allowPath` returning null *is* the existence check. A main-side resolver would add no
    admission-policy gain over that status quo, and no listing or glob IPC exists or is wanted.

    **An admission belongs to the editing session that earned it, not to the process** (2026-08-30). A sixth
    channel, `tetravox:module-clear-writes`, drops one extension's whole list; the renderer sends it from
    `deactivateModule`, which is also where the extension's own `savePath` dies, so the next save shows a sheet
    anyway. Main drops **every** extension's list where it replaces the document itself — `sendOpenScene` and
    `sendSceneCommand('new'|'open')`. Without this, saving subject A's `electrodes.tsv` left A's table and
    the `<anchor>.<stamp>.bak` *shape* beside it writable for the rest of the session, including after the
    user moved to subject B. It is inert for a `--job` run, whose `out` admissions come from the envelope
    before there is a window and whose actions activate extensions in whatever order they are listed. This
    scopes **accidents**: a compromised renderer simply never sends it, and the durable answer is a narrower
    `allowPath` (`docs/ROADMAP.md`).

    **The folder channel** (2026-11-05), for an export that is a folder of plain files and any size: `tetravox:module-{choose-folder,folder-create,folder-write,folder-close,folder-abort}`. The sheet admits one directory, canonicalised, for that module and window; every later call names a random token main issued and checks both. **Main is what keeps a file in the folder**, whatever the renderer sends: a name is one segment of `[A-Za-z0-9_.-]{1,96}`, no `..`, no leading dot, no Windows device name, ending in an extension from the manifest's writer, which never includes `.part`, a wildcard or a file a double-click runs. The folder's real path must still be what was granted at `create` and `close`, a target that is a link or a directory is refused even with `overwrite`, and a `.part` that exists is removed rather than followed, then opened exclusively. Node has no `openat`, so a swap between that check and the rename by another process with the user's rights stays possible: that process needed no help from us. A file is written to `<name>.part` and renamed on `close`, which refuses an existing file unless `overwrite` was given. At most 32 are open at once, ≤ 64 MiB per `write`, with no limit on the file. A failed write removes the `.part` rather than leave a short file. `module-clear-writes`, disable, remove, a new document, a closed window and a crashed renderer all revoke the grants and abort their files. A `--job` run is refused, having no one to answer the sheet.
12. **Unsaved extension edits interrupt a window close.** The renderer pushes `tetravox:set-document-edited`
    (from an extension's `ui.setDirty`, never from `sceneDirty`, which any cursor click sets); main calls
    `win.setDocumentEdited` with it and keeps the flag per window. A `BrowserWindow 'close'` on a window
    holding that flag is `preventDefault`ed and answered with a two-button `dialog.showMessageBox`
    **{Discard, Cancel}** — and no Save: saving is the extension's own Save sheet and `module-write-text`, and a
    Save button here would be a second write path driven from main. Discard clears the flag and destroys the
    window; Cancel leaves it open. The handler is **not installed on a `--job` window** — a batch render has
    nobody to answer a box and would hang to the watchdog — and it is inert under `TETRAVOX_E2E_DISCARD=1`,
    which is how a windowless e2e tears down a window it deliberately made dirty (AGENTS rule 8). That seam
    is honoured **only when `app.isPackaged` is false** (2026-08-30): it is ambient environment, and a
    dotfile or a launcher exporting it must not be able to switch off a shipped build's only guard on
    unsaved edits. `installCloseGuard` takes `packaged` from main, so `shouldPromptOnClose` stays pure.
13. **Installing an extension is nine channels and a third `tetravox://` host** (`main/module-store.ts`,
    `main/protocol.ts`; §13.8, 2026-08-30). `tetravox:module-{catalog,statuses,manifests,install,cancel,
    enable,disable,remove,reveal-dir}` plus a `tetravox:module-progress` push, mirroring §8's Sample Data
    block one door further in. **No path crosses this bridge in either direction.** The renderer sends an id
    and a version and receives card states, progress numbers and manifests — which are data, no DOM type and
    nothing to execute. An extension's *code* is reachable only as `tetravox://module/<id>/<version>/<file>`, off
    a `Map<string, string>` that only `enableModule()` fills, and only after re-hashing every file against
    the install receipt. So the renderer cannot name an extension file, cannot read one, and cannot make one
    reachable; the one thing it can do is ask, and the sheet the user answers is what the ask is for.
    `script-src` therefore gains the **host source** `tetravox://module` and nothing else — the scheme form
    `tetravox:` would also admit `tetravox://file/…`, which is every path the user has ever opened.
    `enableModule`/`disableModule`/`removeModule` are also where rule 11's write list is revoked, in main,
    rather than over the renderer-cooperative channel.

14. **Updating the app is five invoke channels, one status push, and a menu push** (`main/updater.ts`,
    §12.4, 2026-08-31). `tetravox:update-{state,check,download,install,skip}` in; `tetravox:update-status`
    (one small `UpdateStatus` object — phase, two version strings, progress numbers, plain-text notes) and
    `tetravox:open-updates` (the File ▸ Check for Updates… click, carrying nothing) out. The feed, the
    download and the installer live entirely in main; the renderer can *ask* but the only bytes that move
    are main's own. What the ask can reach is phase-gated in main — no download before a check announced,
    no install before a download landed, and unsaved extension edits raise rule 12's Discard/Cancel *before*
    `quitAndInstall` (on Windows and the AppImage the installer runs before `app.quit()`, so the ordinary
    close guard would ask too late). The channels do not prove a human click — a hostile renderer could
    invoke them — but the worst it can reach is a restart into the sha512-verified artefact of a release
    the pinned `idossha/tetravox` feed published, which is the app the user would have gotten anyway. The
    boot status is **pulled** (`updateStatus`), like `startupPaths` and for the same race.
15. **Native application only (2026-09-13).** The browser host is retired. External applications
    launch the executable with a local scene path; `--job` remains the batch automation surface.
    No live external control channel is provided. This removes the duplicate browser lifecycle and
    host protocol while preserving the native renderer and worker architecture.

---

## 6. Rust crates — public API contract

Crate dependency direction (no cycles): `tvx-core` ← `tvx-nifti` ← `tvx-geom`; `tvx-core` ← `tvx-mesh-io` ←
`tvx-geom`; `tvx-wasm` depends on all four.

### 6.0 `tvx-core` — shared types

```rust
pub struct Plane { pub normal: [f32; 3], pub offset: f32 }          // keep side: normal·x + offset >= 0

pub struct BitMask { bits: Vec<u8>, len: usize }   // u8, not u64: `as_bytes` cannot borrow a
                                                   // Vec<u64> as &[u8] without `unsafe` (forbidden)
impl BitMask {
    pub fn new_all(len: usize, value: bool) -> Self;
    pub fn get(&self, i: usize) -> bool;
    pub fn set(&mut self, i: usize, v: bool);
    pub fn count_ones(&self) -> usize;
    pub fn len(&self) -> usize;
    pub fn as_bytes(&self) -> &[u8];
    pub fn from_bytes(len: usize, bytes: &[u8]) -> Result<Self>;
}

pub struct FieldStats {
    pub min: f32, pub max: f32, pub mean: f64,
    pub percentiles: [f32; 9],      // 0.1, 1, 2, 5, 50, 95, 98, 99, 99.9  (fixed order)
    pub histogram: [u32; 256],
    pub histogram_lo: f32, pub histogram_hi: f32,
}
pub const PERCENTILES: [f32; 9] = [0.1, 1.0, 2.0, 5.0, 50.0, 95.0, 98.0, 99.0, 99.9];

pub struct Field {
    pub name: String,
    pub ncomp: usize,               // 1 | 3 | 9
    pub data: Vec<f32>,             // n * ncomp, row-major
    pub units: Option<String>,
    pub partial: bool,              // gaps filled with NaN (§6.2)
    pub stats: FieldStats,          // of the magnitude when ncomp > 1
}

pub struct LabelEntry { pub id: u32, pub name: String, pub color: [u8; 4] }
pub struct LabelTable { pub entries: Vec<LabelEntry> }
impl LabelTable {
    pub fn get(&self, id: u32) -> Option<&LabelEntry>;
    pub fn parse_freesurfer(text: &str) -> Result<Self>;   // FreeSurferColorLUT.txt
    pub fn parse_simnibs(text: &str) -> Result<Self>;      // "#No. Label Name: R G B A"
    pub fn parse_itksnap(text: &str) -> Result<Self>;
    pub fn parse_generic(text: &str) -> Result<Self>;      // "id r g b [a] [name]"
}

pub struct Aabb { pub min: [f32; 3], pub max: [f32; 3] }

/// §4.6's `tvxfp1-…`. Lives here, not in a loader, so every loader produces the same string by
/// construction. `fingerprint::{TAG, FULL_LIMIT, CHUNK, sample_ranges}` expose its constants for tests.
pub fn fingerprint(bytes: &[u8]) -> String;

#[derive(thiserror::Error, Debug)]
pub enum Error {
    #[error("parse: {0}")]        Parse(String),
    #[error("unsupported: {0}")]  Unsupported(String),
    #[error("io: {0}")]           Io(String),
    #[error("out of memory: {0}")] OutOfMemory(String),
    #[error("cancelled")]         Cancelled,
}
pub type Result<T> = std::result::Result<T, Error>;

/// `tvx-wasm` implements this over a `js_sys::Function`, with `aborted()` returning `false`
/// unconditionally — there is no SharedArrayBuffer to poll (§1, §5 rule 6).
pub trait ProgressSink {
    fn report(&mut self, phase: Phase, done: u64, total: u64);
    fn aborted(&self) -> bool;
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Phase { Read, Inflate, Parse, Topology, Index, Upload }
pub struct NoProgress;
```

### 6.1 `tvx-nifti`

```rust
pub enum DataType { U8, I8, U16, I16, U32, I32, F32, F64, Rgb24, Rgba32 }
pub enum VolumeData { U8(Vec<u8>), I8(Vec<i8>), U16(Vec<u16>), I16(Vec<i16>),
                      U32(Vec<u32>), I32(Vec<i32>), F32(Vec<f32>), F64(Vec<f64>),
                      Rgb24(Vec<u8>), Rgba32(Vec<u8>) }

pub struct Volume {
    pub dims: [usize; 3], pub nvols: usize,
    pub affine: [[f64; 4]; 4], pub spacing: [f64; 3],
    pub datatype: DataType, pub data: VolumeData,       // RAW samples; slope/inter NOT applied
    pub scl_slope: f32, pub scl_inter: f32,             // normalised to (1.0, 0.0) when inapplicable
    pub cal_min: f32, pub cal_max: f32,
    pub intent_code: i16, pub intent_name: String, pub descrip: String,
    pub xyz_units: Units, pub is_label: bool,
    pub header_json: String,
}

pub struct GpuPayload { pub format: GpuFormat, pub bytes: Vec<u8>, pub scale: f32, pub offset: f32,
                        pub filterable: bool }
pub enum GpuFormat { R8, R8Ui, R16, R16Ui, R16F, R32F, Rgba8 }
pub struct GpuCaps { pub float_linear: bool, pub norm16: bool, pub max_3d: u32 }

pub struct Units { pub space: SpaceUnit, pub time: TimeUnit }
pub enum SpaceUnit { Unknown, Meter, Millimeter, Micron }
pub enum TimeUnit  { Unknown, Second, Millisecond, Microsecond, Hz, Ppm, Rads }

pub struct LabelIndex { pub ids: Vec<u32>, pub dense_of: Vec<u32> }   // dense_of[id] -> index; cap 65535

pub fn read_nifti(bytes: Vec<u8>, p: &mut dyn ProgressSink) -> Result<Volume>;
pub fn read_mgh(bytes: Vec<u8>, p: &mut dyn ProgressSink) -> Result<Volume>;        // .mgh / .mgz
pub fn read_nrrd(bytes: Vec<u8>, p: &mut dyn ProgressSink) -> Result<Volume>;       // .nrrd (attached)
pub fn read_metaimage(bytes: Vec<u8>, p: &mut dyn ProgressSink) -> Result<Volume>;  // .mha (attached)

pub enum VolumeFormat { Nifti, Mgh, Nrrd, MetaImage }
/// Content first (NIfTI `sizeof_hdr`, MGH big-endian `version = 1`, `NRRD000x`, a MetaImage `Key = Value`
/// line), `hint_ext` only for bytes the content cannot place. A gzip member is peeked, not inflated.
pub fn sniff_volume(bytes: &[u8], hint_ext: Option<&str>) -> Result<VolumeFormat>;
/// `None` = sniff. Every format yields the same `Volume`; a gzip member is inflated exactly once.
pub fn read_volume(bytes: Vec<u8>, format: Option<VolumeFormat>, p: &mut dyn ProgressSink) -> Result<Volume>;

impl Volume {
    pub fn stats(&self, vol: usize) -> FieldStats;                    // PHYSICAL units
    pub fn label_index(&self, vol: usize) -> Result<LabelIndex>;
    pub fn gpu_payload(&self, vol: usize, caps: &GpuCaps, want_linear: bool) -> Result<GpuPayload>;
    pub fn sample_nearest(&self, vol: usize, world: [f32; 3]) -> Option<f32>;   // physical units
    pub fn replace_samples(&mut self, bytes: &[u8]) -> Result<VolumeData>;      // 2026-12-21: LE, same dtype and
                                                                    // count; keeps `is_label`; returns the old ones
}
```

Rules:

* **Formats:** NIfTI-1 (348) and NIfTI-2 (540), `.nii`/`.nii.gz` (magic sniff), little- and big-endian.
  Accepted datatypes: uint8, int8, uint16, int16, uint32, int32, float32, float64 (→ f32 at GPU time only),
  RGB24, RGBA32. `Error::Unsupported` **by name** for complex64/128, int64, uint64, each naming the
  conversion (`fslmaths … -odt float`, `fslcomplex -realabs`, their MRtrix3 spellings). Two-file `ni1` ⇒
  `Error::Unsupported("two-file NIfTI")`, and an ANALYZE 7.5 header (no magic) ⇒ `Unsupported("ANALYZE
  7.5")`, both naming `fslchfiletype NIFTI_GZ` / `mrconvert`; the engine routes `.hdr`/`.img` names to
  the volume reader so the message is this one, not "unrecognised mesh format" (`looksLikeVolume`).
  `dim[0] = 0` or a declared spatial `dim ≤ 0` is `Error::Parse`, never an empty volume. A single-file
  `vox_offset` below 352 (NIfTI-2: 544) reads from 352, as FSL's command-line tools do; nibabel, FSLeyes
  and MRtrix3 read 0 from byte 0. gzip is **every member** (`cat a.gz b.gz`, bgzip) with zero padding after the last ignored, as
  `gzip -d` does; other trailing bytes are `Error::Parse` naming them. Inflating past
  `MAX_INFLATED` (2³¹ − 2²¹, §9.2) is `Error::Unsupported`, which does not poison the instance.
* **One `Volume` from every reader.** `read_mgh`, `read_nrrd` and `read_metaimage` share `read_nifti`'s
  datatype decode, slope/inter rule, `is_label` test and stats (`common::finish`); each carries
  `scl_slope/inter = (1, 0)`, `cal_min/max = 0`, `intent_code = 0`, a short `descrip` (`"MGH"`, the NRRD
  `content:`, `"MetaImage"`), `xyz_units = Millimeter` (NRRD: `space units` when given), and **every parsed
  header field in `header_json`** with an `affineSource` string saying what the affine was built from.
  * **MGH/MGZ** — big-endian throughout; `version` must be 1; the fixed header is padded to **284 bytes** and
    the samples start there; `nvols = nframes`; types `UCHAR 0`, `INT 1`, `FLOAT 3`, `SHORT 4`, `USHRT 10`
    (`LONG`, `BITMAP`, `TENSOR` are `Unsupported` by name). The affine is nibabel's `MGHHeader.get_affine`:
    `M = [x_ras y_ras z_ras]·diag(delta)`, `t = Pxyz_c − M·(dims/2)` (float division), and when
    `goodRASFlag == 0` nibabel's default geometry (`delta = 1`, LIA cosines `[[-1,0,0],[0,0,1],[0,-1,0]]`,
    `Pxyz_c = 0`). The optional footer (`TR`, `flip_angle`, `TE`, `TI`, `FoV`) is parsed into `header_json`.
  * **NRRD** — **attached header only**: a `data file:` field (`.nhdr`) is `Unsupported` naming the sibling
    file. `dimension` 3 or 4; every spelling of the eight scalar types; encodings `raw`, `gzip`/`gz`,
    `ascii`/`txt`/`text` (`bzip2`, `hex` `Unsupported` by name); `endian`, `byte skip`, `line skip`.
    Spatial axes are the `kinds` `domain`/`space` axes (else the non-`none` `space directions`, else the first
    three); a non-spatial **last** axis is `nvols`; a non-spatial **first** axis is read only as
    `3-color`/`4-color` over `uint8` → RGB24/RGBA32, anything else channel-first is `Unsupported`. Affine =
    `space directions` columns + `space origin`, `spacing = |column|`, converted to RAS by negating the rows
    whose `space` letter is L, P or I (`left-posterior-superior` → flip x, y); **no `space` reads as LPS**, as
    ITK does; a non-anatomical space is taken as-is. `measurement frame`, `centerings` and comments are ignored.
  * **MetaImage** — **`.mha` only**: `ElementDataFile` other than `LOCAL` (`.mhd`) is `Unsupported` naming
    the sibling file. `NDims` 3 or 4 (4th = `nvols`), `MET_UCHAR/CHAR/USHORT/SHORT/UINT/INT/FLOAT/DOUBLE`,
    `ElementNumberOfChannels` 1, or 3/4 over `MET_UCHAR` → RGB24/RGBA32; `BinaryData`,
    `BinaryDataByteOrderMSB`, `CompressedData` (one **zlib** stream of `CompressedDataSize` bytes),
    `HeaderSize` (`-1` = the last N bytes). `TransformMatrix` holds the per-axis direction vectors
    consecutively (the direction matrix column-major, as ITK writes it); the affine is
    `[TransformMatrix·diag(ElementSpacing) | Offset]` with the **x and y rows negated** (LPS → RAS), i.e.
    exactly `sitk` direction/origin/spacing converted the way a SimpleITK→nibabel bridge does.
* **Scaling is never folded.** Apply slope/inter only when
  `slope.is_finite() && slope != 0.0 && inter.is_finite() && (slope != 1.0 || inter != 0.0)`; otherwise
  normalise to `(1.0, 0.0)`. The affine is carried in `GpuPayload{scale, offset}` and applied as
  `v = raw*scale + offset` in the fragment shader and in the probe path. Widening to f32 happens only for
  float64 input and RGB24 → RGBA8. The NaN guard stays — NaN slopes occur in the wild — but no reference file
  exercises it, so the fixture must. (Reading `nib.load(p).header` reports NaN for files whose on-disk value
  is 1.0: `Nifti1Image.from_file_map` calls `set_slope_inter(None, None)` after handing scaling to the array
  proxy. Read the raw 348-byte header.)
* **`is_label`** = all sample values integral ∧ min ≥ 0 ∧ (`intent_code == 1002` ∨ (unique count ≤ 4096 ∧
  (unique count ≤ 255 ∨ piecewise constant))). *Piecewise constant*: at least 50 % of adjacent same-row
  sample pairs, excluding background–background pairs, are equal — an atlas repeats its value voxel to
  voxel, a non-negative integer MRI with hundreds of grey levels does not.
  **The dtype must not be part of the test**: `segmentation/labeling.nii.gz` is float32 with 57 integral
  unique values spanning 0…530 and is a genuine atlas.
* **Stats** are exact: one O(n) pass into a 65536-bin histogram over `[min, max]` gives the percentiles
  (exact for integer dtypes, ≤ 1/65536 relative error for float); the 256-bin display histogram is derived
  from it. No sampling — sampling is not deterministic.
* **`gpu_payload` selection ladder, first match wins:**

  | # | Input | Format | Filter | Note |
  |---|---|---|---|---|
  | 1 | `is_label`, `max_dense_index ≤ 255` | `R8UI` | NEAREST | dense index remap, not raw id |
  | 2 | `is_label`, `≤ 65535` | `R16UI` | NEAREST | `> 65535` ⇒ `Error::Unsupported` |
  | 3 | u8 / i8 | `R8` | LINEAR | normalised, scale/offset to physical |
  | 4 | u16 / i16, `caps.norm16` | `R16` | LINEAR | `scale=(max−min)/65535`, `offset=min`; exact for any 16-bit input |
  | 5 | u16 / i16, `caps.float_linear` | `R32F` | LINEAR | |
  | 6 | u16 / i16, neither | `R8` | LINEAR | "reduced precision" in the status bar. **Never `R16UI`** for a non-label layer — that is the silent black-slice case |
  | 7 | u32 / i32, `caps.norm16` | `R16` | LINEAR | display only; probes read the CPU array |
  | 8 | f32 / f64, finite range, `caps.norm16` | `R16` | LINEAR | normalised over exact `[min,max]`, no clamping |
  | 9 | f32 / f64 with NaN/Inf, or `precision:'f32'`, `caps.float_linear` | `R32F` | LINEAR | |
  | 10 | RGB24 / RGBA32 | `RGBA8` | LINEAR | |

  `R16F` stays in the enum only as a fallback for float data whose range **and** precision have both been
  checked. It is **not** the default, and the reason is precision: half-float has an 11-bit mantissa, so even
  normalised into [0,1] it delivers ~2048 distinct levels in the top binade against R16's 65536 uniform ones.
  `want_linear` is false when the layer is a label or `interpolation === 'nearest'`.
* Volumes whose `max(dims) > caps.max_3d` fail loudly at load with a downsample offer — never a silently
  incomplete texture at draw time.
* Every reader (`read_nifti`, `read_mgh`, `read_nrrd`, `read_metaimage`, `read_volume`) **takes ownership of
  the byte vector and frees it before returning**, so §4.6's `fingerprint` is taken by the caller over
  `&bytes` on the line above the call. Each reports `Read` → `Inflate` → `Parse` → `Index` like `read_nifti`.

**Opt-in diffusion tensors (2026-09-19).** Six float32/float64 components can be interpreted through
`tensor::tensor_payload(v: &Volume, order: TensorOrder, basis: TensorBasis, stride: usize,
max_3d: usize) -> Result<TensorPayload>`. `TensorOrder::{Fsl,Nifti,Mrtrix}` means respectively
xx,xy,xz,yy,yz,zz, xx,xy,yy,xz,yz,zz and MRtrix3 `dwi2tensor`'s xx,yy,zz,xy,xz,yz (2026-12-17), which
MRtrix3 stores in world axes, so its natural basis is World. `TensorBasis::{Fsl,Voxel,World}` is independent:
FSL uses normalised affine columns and flips their X column when the determinant is positive;
Voxel uses those columns without the flip; World uses scanner RAS. Sheared voxel bases are rejected.
Header scaling is applied once to all components. Finite positive-definite matrices yield ellipsoids;
all other voxels yield no glyph. The source data, raw header and scalar frames remain unchanged.
`TensorPayload { dims: [usize;3], data: Vec<f32>, nonzero: usize, drawn: usize }` counts the sampled
tensors that are finite and not all zero, and those that were positive definite and got a glyph
(2026-12-17): a real fit is 98–100 % positive definite in its own order and 0–19 % in another. `data` packs eight R32F z-slabs: six symmetric inverse
shape entries, an exact 24-bit RGB integer, and FA. Radius ratios are eigenvalues divided by their
maximum, with a display-only 0.02 lower bound. Strides are 1/2/4/8; the regular grid samples voxel
indices 0,stride,2×stride. Dimensions must fit max3d and a payload is limited to 128 MiB.
`tests/tensors.rs` pins this against NumPy, including the gated Ernie tensor and T1 alignment.

### 6.2 `tvx-mesh-io`

```rust
pub struct ElmField { pub name: String, pub ncomp: usize,
                      pub tri: Vec<f32>, pub tet: Vec<f32>,        // split by element kind, row-major
                      pub units: Option<String>, pub partial: bool,
                      pub stats: FieldStats }

pub struct Mesh {
    pub nodes: Vec<[f32; 3]>,
    pub tris: Vec<[u32; 3]>,  pub tri_tags: Vec<i32>,
    pub tets: Vec<[u32; 4]>,  pub tet_tags: Vec<i32>,
    pub tri_edge_mask: Option<Vec<u8>>,        // low 3 bits per tri; Some only from n-gon triangulation
    pub node_fields: Vec<Field>,
    pub elm_fields: Vec<ElmField>,
    pub gmsh_field_order: Vec<(bool, String)>, // (is_node, name); empty for temporal/other formats
    pub physical_names: Vec<(i32, String)>,
    pub gmsh_node_numbers: Option<Vec<u64>>,
    pub gmsh_elm_numbers: Option<Vec<u64>>,    // per element, in (tris then tets) order.
                                               //   `None` == the identity numbering; see the rule below.
    pub tet_perm: Vec<u32>,                    // Morton order -> original file row (§6.3)
    pub skipped: Vec<(u32, u64)>,              // (gmsh element type, count) for types we drop
    pub bounds: Aabb,
    pub label_table: Option<LabelTable>,       // a `.label.gii`'s <LabelTable>; None elsewhere
}

pub struct MshOptions {
    pub tag_color: Vec<(i32, [u8; 4])>,
    pub tag_visible: Vec<(i32, bool)>,
    pub views: Vec<MshView>,
    pub tag_name: Vec<(i32, String)>,          // `Physical Volume(" GM",2)`, verbatim, in file order
}
pub struct MshView { pub name: Option<String>, pub custom_min: Option<f32>, pub custom_max: Option<f32>,
                     pub range_type: Option<i32>, pub saturate_values: Option<bool>,
                     pub colormap_number: Option<i32>, pub show_scale: Option<bool>,
                     pub vector_type: Option<i32>,
                     pub visible: Option<bool>, pub colormap_alpha_power: Option<f32> }   // 2026-09-18

pub fn read_msh(bytes: Vec<u8>, p: &mut dyn ProgressSink) -> Result<Mesh>;
pub fn read_msh_opt(bytes: &[u8]) -> Result<MshOptions>;
pub fn read_gifti(bytes: Vec<u8>, p: &mut dyn ProgressSink) -> Result<Mesh>;
pub fn read_fs_surface(bytes: Vec<u8>) -> Result<Mesh>;
pub fn read_fs_curv(bytes: &[u8]) -> Result<Field>;
pub fn read_fs_annot(bytes: &[u8]) -> Result<(Field, LabelTable)>;   // Field = DENSE 0..N-1 indices
pub struct NodeData { pub fields: Vec<Field>, pub label_table: Option<(String, LabelTable)> }   // 2026-09-06
pub fn read_node_data(bytes: &[u8], name: &str) -> Result<NodeData>;   // .annot | morph file | data-only GIfTI,
                                                                       //   by content; `name` = base name = field name
pub fn read_stl(bytes: Vec<u8>) -> Result<Mesh>;
pub fn read_ply(bytes: Vec<u8>) -> Result<Mesh>;
pub fn read_obj(bytes: Vec<u8>) -> Result<Mesh>;
pub fn read_vtk(bytes: Vec<u8>, p: &mut dyn ProgressSink) -> Result<Mesh>;      // legacy `.vtk`
pub fn read_vtk_xml(bytes: Vec<u8>, p: &mut dyn ProgressSink) -> Result<Mesh>;  // `.vtu` / `.vtp`
pub fn read_off(bytes: Vec<u8>) -> Result<Mesh>;
pub fn read_medit(bytes: Vec<u8>) -> Result<Mesh>;                              // MEDIT `.mesh`
pub fn read_geo_view(bytes: Vec<u8>) -> Result<Vec<GeoView>>;   // Gmsh parsed views: `.geo` / `.pos`
pub fn sniff(bytes: &[u8], hint_ext: Option<&str>) -> Result<Format>;
pub enum Format { Msh, Gifti, FsSurface, Stl, Ply, Obj, Geo, Vtk, VtkXml, Off, Medit }

/// One `View "name" { … };` block. De-indexed: a parsed view has no node table.
pub struct GeoView {
    pub name: String,
    pub points: Vec<[f32; 3]>,   pub point_values: Vec<f32>,       // 1 per point
    pub labels: Vec<([f32; 3], String)>,                            // T2/T3 anchors + strings
    pub lines: Vec<[[f32; 3]; 2]>, pub line_values: Vec<f32>,       // 2 per segment
    pub tris: Vec<[[f32; 3]; 3]>,  pub tri_values: Vec<f32>,        // 3 per triangle
    pub skipped: Vec<(String, u64)>,
    pub time_steps: usize,
    pub bounds: Aabb,
}

// Exact FieldStats over field values (§6.0's "no sampling" rule). Named here because tvx-geom's
// elm_to_node / node_to_elm build a Field / ElmField and every such struct carries `stats`.
pub fn field_stats(values: &[f32], ncomp: usize) -> FieldStats;
pub fn field_stats_parts(parts: &[&[f32]], ncomp: usize) -> FieldStats;
```

**Gmsh v2 binary layout (the SimNIBS default, header `2.2 1 8`) — normative:**

* `$Nodes` records are `i32 id + 3×f64`. `$Elements` blocks are `[elm_type: i32, count: i32, n_tags: i32]`
  followed by `count` records of `i32 id + n_tags×i32 + nodes_per_type×i32`. The skip for an unsupported type
  is `count × (1 + n_tags + nodes_per_type) × 4` bytes. (SimNIBS's own reader hard-codes 2 tags into a 3 — do
  not copy it.)
* `$NodeData`/`$ElementData` records are `i32 id + ncomp×f64`. Header tag counts are variable: read
  `n_string_tags` / `n_real_tags` / `n_integer_tags` and skip the extras. `ncomp = integer_tags[1]`,
  `nr = integer_tags[2]`; `integer_tags[0]` is the time-step index and `> 1` step ⇒ `Error::Unsupported`.
* Values are read as f64 and narrowed to f32 **streaming, per block** — never "read all f64 then map".
* Ids are 1-based and may be non-contiguous. **Scatter by id** through an `elm_number → index` map (fast path
  when ids are exactly `1..N`, the SimNIBS case); positional order is not guaranteed by the format and is
  wrong for cropped meshes. Gaps ⇒ `f32::NAN` and `partial = true`.
* **Gmsh element numbers — normative, because `owner_elm` / `owner_tet` / `PickResult.elementId` all key on
  them.** `gmsh_elm_numbers` is `Some` only when the file's numbering is *not* the identity. It is `None` —
  the fast path — when the file numbers elements exactly `1..N` in (tris then tets) order, and then
  ```
  gmsh number of tri i = i + 1
  gmsh number of tet j = n_tris + tet_perm[j] + 1        // j is the Morton index (§6.3)
  ```
  which is why the Morton permutation must be kept, and why `None` costs nothing instead of 47.2 MB on ernie.
  This is the case for **every** reference `.msh`. The same synthesised `1..N` applies to formats with no
  element numbering at all (STL/PLY/OBJ/GIfTI/FreeSurfer), again with `None`.
  `owner_elm` is `u32`; a file whose largest element number exceeds `u32::MAX` is
  `Error::Unsupported("element numbers exceed u32")`, checked at parse time, never truncated.
* Only element types 2 (tri3) and 4 (tet4) are kept; everything else is counted into `skipped`, not an error.
* `read_msh` **takes ownership of the byte vector and frees it (and any inflate output) before returning.**
  §4.6's `fingerprint` is taken by the caller before the call, over the mesh bytes alone.
* Tag names and colours, in order: `$PhysicalNames` → sibling `<mesh>_LUT.txt` → sibling `<mesh>.msh.opt`
  (`Physical Volume(" GM",2)` + `Mesh.Color.<Ordinal>`) → deterministic glasbey-like palette. Rule:
  **surface tag `1xxx` inherits the colour of volume tag `1xxx − 1000`**.
* Gmsh 4.1 ascii+binary is supported; SimNIBS refuses v4, so its fixtures must be generated with Gmsh itself.

**Gmsh parsed post-processing views (`.geo` / `.pos`) — normative.** This is *not* the Gmsh scripting
language. A parsed view is a literal dump of primitives, which is how SimNIBS writes
`m2m_*/eeg_positions/*.geo` (`View""{ SP(x,y,z){v}; T3(x,y,z,style){"E001"}; … };` — an empty, unspaced view
name).

* **Coordinates are component-major, not interleaved.** A primitive with `n` vertices lists
  `x1..xn, y1..yn, z1..zn`, and only then, inside the braces, one value per vertex per time step. This is
  silent for `n = 1`, so an `SP`-only fixture cannot catch it; `testdata/view_electrodes.geo` carries an `ST`
  whose three corners are distinguishable.
* Primitives read: `SP`/`VP` (points), `SL`/`VL` (segments), `ST`/`VT` (triangles), `SQ`/`VQ` (quads, fanned
  `(0,1,2)+(0,2,3)`), `T2`/`T3` (text, style int read and discarded). Everything else is **counted into
  `skipped`, not an error**.
* **Vector primitives reduce to their magnitude** — the display path is a scalar colormap.
* **Only time step 0 is read**, and `time_steps` reports how many the file had.
* Gmsh **option statements** trailing a view (`View[myView].PointSize=6;`) are display hints, not data, and
  are skipped to their `;`.
* A `.geo` carrying **geometry commands** (`Point(`, `Line(`, …) is `Error::Unsupported` **naming the
  command**. It is CAD input, not data; an empty view would look like a corrupt file. `sniff` recognises a
  parsed view by its leading `View` token, but the loader routes `.geo`/`.pos` by extension anyway, so that
  this message is the one the user sees.

**GIfTI:** XML via `quick-xml`. `Encoding` ∈ {`ASCII`, `Base64Binary`, `GZipBase64Binary`};
`ExternalFileBinary` ⇒ `Error::Unsupported`. **`GZipBase64Binary` is a zlib stream, not gzip — use
`ZlibDecoder`, not `GzDecoder`.** Honour `Endian` and `ArrayIndexingOrder`; apply
`CoordinateSystemTransformMatrix` when `TransformedSpace == NIFTI_XFORM_SCANNER_ANAT`, and record
`DataSpace`/`TransformedSpace` in the dataset. `.func/.shape/.label.gii` become node `Field`s keyed by
`Intent`; `<LabelTable>` becomes a `LabelTable`, and a `NIFTI_INTENT_LABEL` array is **remapped to dense
0..N−1 through that table at parse time** — the renderer's label palette is an `N × 2` texture indexed by
position in `LabelTable.entries`, and a `<LabelTable>` key is an arbitrary sparse integer. The original key
stays in `LabelEntry.id`; a value the table does not name maps to dense 0. A `.func`/`.shape` array is a
continuous scalar and is never remapped.

**FreeSurfer:** triangle-file magic is `0xFFFFFE` **big-endian**, coordinates big-endian f32; the quad file
is also read. `read_fs_curv` reads the new format (magic `0xFFFFFF`). `read_fs_annot` remaps packed-RGB
annotation values to **dense 0..N−1** through the embedded colortable at parse time and returns that
colortable, with the original id preserved in `LabelEntry.id`. Unassigned vertices (`-1`) map to dense index
0 with a transparent entry.

**Per-vertex files are not datasets (2026-09-06).** A `.annot`, a morph file (`curv`, `sulc`, `thickness`, …)
and a data-only `.func` / `.shape` / `.label.gii` carry no geometry and name their surface only by vertex count.
`read_node_data` reads any of them by content — GIfTI by its XML, an `.annot` by the name's extension, anything
else as a morph file, whose new format has a magic and whose old format has none — into `NodeData`: the fields
**named after the file** (`lh.ernie_DK40.annot`, not the reader's `annot`, so two overlays never collide; a GIfTI
with several arrays names each `<file>:<array>`), and the table keyed to the field that holds its dense indices.
The wasm export that consumes it (`mesh_attach_field`, §6.4) checks every field's count against the loaded
surface **before** keeping anything: a mismatch is `Error::Parse` naming both counts and the mesh is untouched.

Loaders that triangulate n-gons (`read_fs_surface` quad file, `read_ply`, `read_obj`, `read_vtk`,
`read_vtk_xml`, `read_off`) must emit a matching `tri_edge_mask`, and only when an n-gon really occurred.
`read_msh`, `read_stl` and `read_medit` emit `None`, which the engine maps to the constant-attribute fast
path.

**General-purpose mesh formats (VTK legacy, VTK XML, OFF, MEDIT) — normative.** All four produce nodes in
f32 mm, 0-based ids validated against the node count at parse time, `label_table: None`, no
`physical_names`, identity `tet_perm`, `gmsh_*_numbers: None` (the synthesised `1..N` rule above).

* **VTK legacy `.vtk`** (`# vtk DataFile Version x.y`): `DATASET POLYDATA` (`POINTS` + `POLYGONS`; `VERTICES`
  / `LINES` / `TRIANGLE_STRIPS` are counted into `skipped` as VTK types 2 / 4 / 6 and keep their cell-data
  rows) and `DATASET UNSTRUCTURED_GRID` (`POINTS` + `CELLS` + `CELL_TYPES`, both the classic
  `count, i…` stream and the VTK 9 `OFFSETS` / `CONNECTIVITY` sub-arrays). Any other `DATASET` is
  `Error::Unsupported`. **BINARY payloads are big-endian regardless of host.** Cell types kept: 5 triangle,
  7 polygon, 9 quad, 8 pixel (reordered `0,1,3,2`) → `tris`, fanned with a mask when not a triangle;
  10 tetra → `tets`. Every other type is counted into `skipped` under its **VTK** cell-type code (the `.msh`
  and MEDIT readers use Gmsh codes there). `POINT_DATA` / `CELL_DATA` attributes `SCALARS name type [ncomp]`
  (+ `LOOKUP_TABLE default`), `VECTORS`, `NORMALS` (kept as a 3-component field), `TENSORS` and
  `FIELD FieldData n` arrays become `node_fields` / `elm_fields`; `TEXTURE_COORDINATES`, `COLOR_SCALARS`
  and `LOOKUP_TABLE` tables are read and dropped; VTK ≥ 8 `METADATA` blocks are skipped.
* **VTK XML `.vtu` / `.vtp`** (`<VTKFile type="UnstructuredGrid"|"PolyData">`): `format="ascii"`,
  `"binary"` (base64 inline) and `"appended"` (raw or base64 after the `_` of `<AppendedData>`);
  `byte_order` honoured, little-endian by default; `header_type` `UInt32` (default) or `UInt64`. An
  uncompressed array is `[nbytes][data]`. With `compressor="vtkZLibDataCompressor"` the header is
  `[nblocks, blocksize, last_size, csize_0 … csize_{nblocks−1}]` followed by that many zlib streams, and
  **inline base64 encodes the header and the block data as two separate runs** (padding may sit between
  them), so the header is decoded first and the data run starts at the next 4-character boundary. Same
  cell-type mapping as legacy; a PolyData's cells are in `Verts, Lines, Polys, Strips` order. Several
  `<Piece>`s concatenate with node-index offsets; an array missing from some piece is NaN-padded with
  `partial = true`.
* **Cell-data tag rule (VTK legacy and XML).** A cell array named, case-insensitively, `material`, `tag`,
  `tags`, `region`, `label`, `labels`, `gmsh:physical`, `ElementTag`, `elem_tags`, `medit:ref` or `ref`, with
  one component, becomes `tri_tags` / `tet_tags` (values rounded to `i32`) **and** stays an `ElmField`. The
  first such array wins; a file with none has tag 0 throughout.
* **OFF** (`[ST][C][N][4][n]OFF`, counts on the header line or the next, `#` comments): vertices take the
  first three coordinates (divided by `w` for `4OFF`), extra colour / normal / texture columns are ignored,
  n-gon faces are fanned with a mask. Tag 0 throughout.
* **MEDIT `.mesh`** (ASCII, `MeshVersionFormatted`): `Vertices`, `Triangles`, `Tetrahedra`; **each record's
  trailing reference integer is its `tri_tags` / `tet_tags` entry.** `Edges`, `Quadrilaterals`, `Hexahedra`,
  `Prisms`, `Pyramids` are counted into `skipped` under Gmsh element types 1 / 3 / 5 / 6 / 7; any other block
  is skipped silently. Binary `.meshb` (leading native-i32 keyword code 1) is `Error::Unsupported`.
* `sniff` recognises each by content — `# vtk DataFile`, `<VTKFile`, a leading `…OFF` word,
  `MeshVersionFormatted` (or the `.meshb` magic) — and by extension hint `vtk`, `vtu`, `vtp`, `off`,
  `mesh` / `meshb`.

### 6.3 `tvx-geom`

```rust
pub enum SurfaceVariant { Indexed, Deindexed }
pub struct TagRange { pub tag: i32, pub first: u32, pub count: u32 }

pub struct SurfaceBuffers {
    pub variant: SurfaceVariant,
    pub positions: Vec<f32>,            // 3 per vertex
    pub normals: Vec<f32>,              // 3 per vertex (smooth for Indexed, face for Deindexed)
    pub indices: Option<Vec<u32>>,      // Some iff Indexed
    pub node_index: Option<Vec<u32>>,   // Some iff Indexed: vertex -> INTERNAL 0-based node index (the row in
                                        //   `Mesh.nodes`). NOT a Gmsh node number.
    pub corner: Option<Vec<u8>>,        // Some iff Deindexed: 0|1|2 corner ordinal
    pub owner_elm: Vec<u32>,            // 1 per triangle: Gmsh element number
    pub face_tag: Vec<i32>,             // 1 per triangle
    pub edge_mask: Option<Vec<u8>>,     // 1 per triangle, low 3 bits; None = fully unmasked
    pub per_tag: Vec<TagRange>,         // ranges into `indices` (Indexed) or vertices (Deindexed)
    pub orient: OrientReport,
    pub bounds: Aabb,
}
pub struct OrientReport { pub components: u32, pub open_components: u32,
                          pub non_manifold_edges: u64, pub flipped_components: u32 }

pub struct TetTopology { pub faces: Vec<[u32; 3]>, pub face_tets: Vec<[i32; 2]> }
pub struct TetBlocks { pub blk: usize, pub aabb: Vec<f32> }   // 6 f32 per block: (cx,cy,cz, ex,ey,ez)
pub struct PointLocator { cell: [f32; 3], dims: [u32; 3], origin: [f32; 3],
                          starts: Vec<u32>, items: Vec<u32> }

pub struct CutInterp { pub n0: u32, pub n1: u32, pub t: f32 }
pub struct Cut {
    pub plane: usize,                   // index into the `planes` slice
    pub positions: Vec<f32>,            // 3 per vertex, de-indexed triangles
    pub interp: Vec<CutInterp>,         // 1 per vertex
    pub owner_tet: Vec<u32>,            // 1 per triangle: Gmsh element number
    pub tag: Vec<i32>,                  // 1 per triangle
    pub edge_mask: Vec<u8>,             // 1 per triangle, low 3 bits
    pub edge_segments: Vec<f32>,        // 6 per segment — 2D overlay only (§7.4)
    pub boundary_segments: Vec<f32>,    // 6 per segment — tag-boundary contours for the 2D overlay
}

// Isolation criteria. This struct crosses the wasm boundary as JSON (§6.4 `mesh_isolate`), so every serde
// attribute below is part of the frozen contract and pins it to §6.5.1 `IsolateCriteriaT` name for name.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IsolateCriteria {
    pub tags: Option<Vec<i32>>,
    pub field: Option<FieldRange>,
    pub sphere: Option<Sphere>,
    #[serde(rename = "box")]
    pub bbox: Option<Aabb>,
    pub label_volume: Option<LabelVolumeCriteria>,
    pub combine: Combine,
}
// FieldRange { source, name, component, lo, hi }; Sphere { center, radius };
// FieldSource = "node" | "elm"; Component = "mag" | 0 | 1 | 2 (untagged); Combine = "all" | "any".

/// The sample array is NOT part of this struct: it arrives as `mesh_isolate`'s separate
/// `label_volume: Option<Vec<u8>>` argument, because neither an ArrayBuffer nor a Uint32Array
/// survives `JSON.stringify`. `world_to_voxel` is a §6.5.1 `Mat4x4` — FLAT, length 16, column-major —
/// and is deliberately NOT `[[f64; 4]; 4]`: serde accepts that only from a nested array-of-arrays.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LabelVolumeCriteria { pub dims: [usize; 3], pub world_to_voxel: [f64; 16],
                                 pub dtype: String, pub volume_index: usize, pub labels: Vec<u32> }

pub struct ProbeHit {
    pub gmsh_elm: u32,                  // what the UI shows; ALWAYS the Gmsh element number (§6.2)
    pub tet_index: u32,                 // internal Morton-ordered tet index; never leaves the worker
    pub tag: i32,
    pub node_values: Vec<(String, Vec<f32>)>,   // every node field, barycentrically interpolated at `p`
    pub elm_values: Vec<(String, Vec<f32>)>,    // every element field, at the containing tet
}

pub struct LabelCentroid { pub id: u32, pub centroid: [f32; 3], pub count: u64 }

/// Glyph origins for a VOLUMETRIC `GlyphSpec` (§7.4). Points, not geometry.
pub struct Centroids { pub positions: Vec<f32>,   // 3 per origin
                       pub owner_tet: Vec<u32> }  // 1 per origin: Gmsh element number

// --- load-time (called inside loadMesh, not exported individually — see §6.4)
pub fn morton_reorder(mesh: &mut Mesh) -> Vec<u32>;                   // returns tet_perm
pub fn build_tet_blocks(mesh: &Mesh, blk: usize /* default 64 */) -> TetBlocks;
pub fn build_point_locator(mesh: &Mesh) -> PointLocator;            // lazily, by the first locate
pub fn orient_surface(nodes: &[[f32; 3]], tris: &mut Vec<[u32; 3]>) -> OrientReport;
pub fn vertex_normals(nodes: &[[f32; 3]], tris: &[[u32; 3]]) -> Vec<f32>;
pub fn face_normals(nodes: &[[f32; 3]], tris: &[[u32; 3]]) -> Vec<f32>;

// --- exported ops (§6.4)
pub fn tag_surfaces(mesh: &Mesh, variant: SurfaceVariant, p: &mut dyn ProgressSink)
    -> Result<SurfaceBuffers>;
pub fn extract_boundary(mesh: &Mesh, topo: Option<&TetTopology>, mask: Option<&BitMask>,
                        variant: SurfaceVariant, p: &mut dyn ProgressSink) -> Result<SurfaceBuffers>;
pub fn build_topology(mesh: &Mesh, p: &mut dyn ProgressSink) -> Result<TetTopology>;
pub fn plane_cut(mesh: &Mesh, blocks: &TetBlocks, planes: &[Plane] /* max 6 */,
                 mask: Option<&BitMask>) -> Result<Vec<Cut>>;
pub fn isolate(mesh: &Mesh, crit: &IsolateCriteria, label_volume: Option<&VolumeData>,
               p: &mut dyn ProgressSink) -> Result<BitMask>;
pub fn elm_to_node(mesh: &Mesh, field: &ElmField) -> Result<Field>;    // volume-weighted mean of adjacent tets
pub fn node_to_elm(mesh: &Mesh, field: &Field) -> Result<ElmField>;
pub fn marching_cubes(vol: &Volume, vol_index: usize, iso: f32, smooth: bool,
                      p: &mut dyn ProgressSink) -> Result<SurfaceBuffers>;
/// ONE REGION of a label volume, isolated at the sample: reads the volume through
/// `value == label ? 1 : 0` (physical units, half-unit tolerance) and marches at 0.5. Separate from
/// `marching_cubes`, and not an `iso` a caller could pass, because a label volume's samples are ids:
/// `value >= k - 0.5` is the union of every id at or above `k`, and SimNIBS ids do not nest.
pub fn marching_cubes_label(vol: &Volume, vol_index: usize, label: f32, smooth: bool,
                            p: &mut dyn ProgressSink) -> Result<SurfaceBuffers>;
pub fn marching_tets(mesh: &Mesh, node_field: &[f32], iso: f32, mask: Option<&BitMask>,
                     p: &mut dyn ProgressSink) -> Result<SurfaceBuffers>;
/// 2026-12-12: `marching_cubes`, or past the cap the same level over the frame block-averaged by the smallest
/// factor in 2..=max_reduction that fits; returns the factor (1 = full resolution, identical to marching_cubes).
pub fn marching_cubes_fit(vol: &Volume, vol_index: usize, iso: f32, smooth: bool, max_reduction: usize,
                          p: &mut dyn ProgressSink) -> Result<(SurfaceBuffers, usize)>;
pub fn surface_contours(mesh: &Mesh, plane: &Plane, mask: Option<&BitMask>) -> Result<Vec<f32>>;
pub fn labeled_surface_contours(mesh: &Mesh, plane: &Plane, mask: Option<&BitMask>,
                                 labels: &[f32]) -> Result<(Vec<f32>, Vec<u32>)>;
pub fn valued_surface_contours(mesh: &Mesh, plane: &Plane, mask: Option<&BitMask>,   // 2026-09-18
                               values: &[f32]) -> Result<(Vec<f32>, Vec<f32>)>;      // two endpoint values per segment
pub fn locate_point(mesh: &Mesh, grid: &PointLocator, p: [f32; 3]) -> Option<ProbeHit>;
pub fn nearest_vertex(nodes: &[[f32; 3]], p: [f32; 3]) -> Option<(u32, [f32; 3])>;
pub fn sphere_map(source: &[[f32; 3]], target: &[[f32; 3]]) -> Vec<u32>;
/// 2026-12-16, §7.2's standing solids. Per point: the nearest stored triangle within `reach` — with
/// `outermost`, a triangle of the outermost tag first when one is within reach — the foot on it, and the
/// area-weighted normal of the same-tag triangles whose centroid lies within `patch[i]` of the foot and
/// that face the way the nearest one does. Outermost tag: the one with the largest box diagonal, if that
/// box grown by `reach` holds every other tag's box; else none. Outward: each tag votes once,
/// `Σ cross·(centroid − centre)` against `Σ |cross|·|centroid − centre|`; at a share ≥ 0.05 outward is
/// the winding times the vote's sign, below it away from `centre`. Zero-area triangles are never
/// nearest; a point with a coordinate past 1 km (or not finite) is left unseated, and `patch` is capped at
/// 1 km. Unseated: foot = point, normal 0, distance ∞.
pub struct Seats { pub foot: Vec<f32>, pub normal: Vec<f32>, pub distance: Vec<f32> }   // 3, 3, 1 per point
pub fn seat_points(nodes: &[[f32; 3]], tris: &[[u32; 3]], tags: &[i32], points: &[f32], patch: &[f32],
                   centre: [f32; 3], reach: f32, outermost: bool) -> Seats;
pub fn label_centroids(vol: &Volume, vol_index: usize) -> Result<Vec<LabelCentroid>>;
pub fn tet_centroids(mesh: &Mesh, mask: Option<&BitMask>, stride: usize,
                     tags: Option<&[i32]>) -> Result<Centroids>;
```

Rules:

* **Default 3D representation of a mesh that has surface elements is its own tagged triangles.** SimNIBS
  invariant: the stored tris are exactly the exterior ∪ inter-tissue-interface face set — verified 0 missing
  / 0 extra on `ernie.msh` (112,064 + 1,001,823 = 1,113,887 on the reference dataset since 2026-12-12;
  128,614 + 1,048,599 = 1,177,213 on the earlier one) and `ernie-seeg.msh` (202,318 + 2,427,261 =
  2,629,579, earlier dataset only). This is a **real-data test**, so a mesh violating it fails loudly instead of rendering a hole.
  Deriving the same surfaces from tets yields 2,225,812 faces — every interface twice. `tag_surfaces`
  therefore takes **no topology** and does no geometry work beyond grouping and normals.
* `extract_boundary` serves (a) tri-less tet meshes — the leadfield `ernie_ROI.msh` has 1,843,516 tets and
  **0 tris** (as `grey_Thalamus_TI.msh` did before 2026-12-12), and renders empty without it — and (b) post-isolation / post-clip boundaries. With `topo = None` it
  does a one-shot sort of the 4·N canonical face keys, keeps singletons and tag-differing pairs, and **drops
  the key buffer before returning**.
* **Unique faces without a packed key.** Counting sort on the face's *minimum vertex* into an `n_nodes + 1`
  count array, then sort within buckets on the remaining `(v1, v2)` pair. A 3×21-bit u64 key aliases distinct
  faces on both SEEG meshes (> 2²¹ nodes), silently merging them as interior and deleting real boundary
  faces. `TetTopology` carries no `tet_faces` — nothing consumes it, and it is 75.6 MB on ernie.
* **`build_topology` is explicit, awaitable and progress-reporting.** It is called eagerly *after the first
  frame*, and only when isolation or clipping needs it — never lazily from inside a drag.
* **Spatial locality at load.** After parsing, tets are reordered by the 30-bit Morton code of their centroid
  (3 × 10-bit radix passes); `tet_tags` and every tet-side `elm_fields` entry are permuted with them.
  `tet_perm` and `gmsh_elm_numbers` preserve the mapping back. **The UI always reports Gmsh element numbers,
  never internal indices.** This is load-bearing: SimNIBS writes elements grouped by physical tag, so with
  file order a per-64-block AABB reject at the mid-axial plane visits 4,722,624 of 4,722,625 tets.
* `plane_cut` visits a block iff `|n·c + offset| <= ex·|nx| + ey·|ny| + ez·|nz|`, then runs the per-tet
  kernel on survivors: 4 node signs → 1 triangle (1-3 split) or 2 triangles (2-2 split). It takes no
  topology; `boundary_segments` adjacency is built locally over the cut tets only. With multiple planes, each
  `Cut` is clipped by the *other* planes. Output must be **bit-identical with and without the block index**.
* **`Cut.edge_mask` emission rule (normative).** Bit *i* means "the edge opposite vertex *i* is a real
  element edge". A 1-3 split emits one triangle, mask `0b111`. A 2-2 split emits quad `(a,b,c,d)` in
  cut-polygon order as `(a,b,c)` and `(a,c,d)`; the diagonal is `a–c`, opposite `b` in the first ⇒ `0b101`,
  and opposite `d` in the second ⇒ `0b011`.
* `tag_surfaces` / `extract_boundary` output on a tet mesh is always fully unmasked (`edge_mask = None`).
* **De-indexing, normal generation and any vertex-buffer expansion are geometry**: they happen here, in the
  worker, and arrive as transferables. The engine never builds a vertex buffer element-by-element.
* `isolate` evaluates `label_volume` by sampling the cloned label volume (§5 rule 2) at tet centroids through
  `world_to_voxel` (nearest); a `dtype`/`dims`/byte-length mismatch is `Error::Parse`.
* **`tet_centroids` is the origin source for a volumetric `GlyphSpec`** (§7.4). Surface glyphs read
  `SurfaceBuffers.positions` + `owner_elm` and cut-plane glyphs read `Cut.positions` + `owner_tet`; interior
  glyphs with no cut plane had neither, and §7.4 forbids new geometry from WASM, so this returns one **point**
  per tet and nothing else. The centroid is the arithmetic mean of the four node positions (`+` and `÷` only,
  so it is portable); output is in **Morton order**, which is what makes a strided subsample spatially spread
  rather than clustered by physical tag. `mask` and `tags` filter **first** and `stride` then keeps every
  `stride`-th survivor, so a rare tag still gets glyphs; `stride = 0` is `Error::Parse` and an unused tag is
  an empty result, not an error.
* **`locate_point` rejects a candidate by its AABB before evaluating barycentric coordinates.** The locator's
  cells must be at least as large as the largest tet, so a candidate can be ~60 mm from the probe point — and
  an f32 barycentric test on a **sliver** tet (6·V ≈ 1e-8 mm³, of which ernie has many) is pure cancellation
  at that distance: it returned four positive weights for 2 of 48 sampled tet centroids. The AABB test is
  exact, so it can only remove wrong answers.
* **`locate_point` returns the whole probe, not an index.** The one round trip §8 budgets at ≤ 50 ms gathers
  the tag and every node/element field value at the point; splitting the gather would double the latency.
* **`nearest_vertex` is a linear scan, and `sphere_map` is not.** One is a single query per pick (0.31 ms
  over 245,762 vertices, against a permanent index nothing else would read); the other is 245,762 queries
  against 163,842 targets — 4.0e10 evaluations brute force, ~50 s. `sphere_map` buckets the target directions
  into a uniform 64³ grid over `[-1, 1]³` and scans rings outward, stopping when the best distance found is
  no larger than the distance to the boundary of the scanned box. That stop is **exact**, so the output is
  bit-identical to brute force (42 ms measured). Both tie-break to the lowest index.
* **`sphere_map` normalises both sides, and that is a correctness requirement.** `lh.sphere.reg.gii` has
  radius 1.0 ± 8.2e-8; `fsaverage/surf/lh.sphere` has radius 99.99…100.01. On exactly concentric spheres the
  Euclidean argmin would equal the angular argmin, but that 0.0157 radius spread perturbs `|a − b|²` by ~3.1
  while the angular term at the ~0.003 chord separating true neighbours is ~9e-4 — three orders of magnitude
  of noise over the signal. Raw and normalised disagree on **every** sampled ernie vertex. The real-data test
  asserts both, so a regression that drops the normalisation lands on the values it names as wrong.
* **`marching_cubes` / `marching_cubes_label` / `marching_tets` stop at 2²⁴ triangles** (2026-12-11) and
  return `Error::Unsupported`, never a partial surface and never a trap. A CT marched near air or water is
  scanner noise in every cell — 91 M triangles at −1000 HU on the reference CT `[MEAS]` — and growing a soup
  that size overflowed wasm32's 2 GiB per-allocation limit (`capacity_overflow`), trapping the worker and
  failing its dataset. 2²⁴ keeps one surface near 0.5 GB and still builds the same CT's skin (12.6 M at
  −400 HU).
* **`marching_cubes` welds through the edge, not a key sort** (2026-12-11). The vertex on a cut edge is
  remembered by the edge's lower voxel and one of seven directions (each Freudenthal tet is a corner chain
  `0 ⊂ a ⊂ b ⊂ 7`) for the two z-planes a row of cells touches, so a weld is one array read and output is
  written straight into the payload's arrays — no triangle soup, no key array, no sort. Triangles, their
  order, every position and normal are bit-identical to the soup-and-sort weld; welded vertices are numbered
  in first-use order instead of key order. The unsmoothed surface is byte-identical.
* **`marching_cubes_fit` chooses its factor by counting, never by building and failing** (2026-12-12). The count
  reads the same comparison flags the build does and adds each crossed cell's triangles from a 256-entry table
  (a Freudenthal tet with 1 or 3 corners `>= iso` is one triangle, with 2 it is two), stopping as soon as it passes
  the cap: no positions, no allocation past two planes. Past the cap, the frame is averaged over `f`×`f`×`f`
  blocks of finite physical samples (a block with none stays non-finite) for `f = 2, 3, …`, and the first whose
  count fits is built. Trailing voxels that do not fill a block are dropped, so the reduced voxel `(I, J, K)` is
  the exact mean of a full block and its affine is `A · diag(f)` with the translation moved to the block's centre,
  `t + A · ((f−1)/2)·(1, 1, 1)`: the reduced surface is in the same world space (a sphere's reduced vertices are
  within one reduced voxel of the analytic radius, `march::tests`). Averaging, not striding, because it suppresses
  the noise that made the full count explode and keeps a thin bright structure that a stride could step over.
  A reduced surface's `owner_elm` numbers the reduced grid's cells.
* **Determinism.** Geometry outputs are byte-identical across native and wasm builds; they use only
  `+ − × ÷ sqrt` and integer ops. Any function using a transcendental is marked `#[doc(hidden)] //
  non-portable` and excluded from cross-build golden tests. No `HashMap` iteration order appears in any
  output.

### 6.3.1 `tvx-tract` — tractograms (2026-11-05)

Depends on the workspace's `tvx-core`, `tvx-mesh-io`, `tvx-nifti` and `tvx-geom`, plus `flate2` and `serde_json` only: no zip crate (§12.3). Every format is a **push parser**,
fed chunks so a file larger than wasm32's address space can still be scanned; bytes are dropped as they are read.

```rust
pub enum TractFormat { Trx, Tck, Trk }
pub struct LoadOptions { pub max_points: Option<u64>, pub seed: u32 }   // None = keep everything
pub struct TractField { pub name: String, pub values: Vec<f32>, pub units: Option<String>, pub stats: FieldStats,
                        pub nan_count: u64, pub builtin: bool, pub categorical: bool, pub sampled: bool }
pub struct TractGroup { pub id: u32, pub name: String, pub streamlines: Vec<u32>, pub color: Option<[u8; 3]> }
pub struct Tractogram {
    pub positions: Vec<f32>,        // 3/point, world RAS mm
    pub offsets: Vec<u32>,          // S + 1
    pub source_index: Vec<u32>,     // S: this streamline's index in the file
    pub source_streamlines: u64, pub source_points: u64,
    pub vertex_fields: Vec<TractField>, pub streamline_fields: Vec<TractField>, pub groups: Vec<TractGroup>,
    pub bounds: Aabb, pub streamline_boxes: Vec<[f32; 6]>,   // per streamline, keeps a probe off most points
    pub notes: Vec<String>, pub header_json: String, pub fingerprint: String,
}
pub fn format_for_name(name: &str) -> Option<TractFormat>;
pub struct Loader;
impl Loader {
    pub fn new(format: TractFormat, total_len: u64, options: LoadOptions) -> Result<Self>;
    pub fn push(&mut self, chunk: &[u8]) -> Result<()>;
    pub fn end_pass(&mut self) -> Result<bool>;   // true = feed the file from the start once more
    pub fn finish(self) -> Result<Tractogram>;
}
pub struct ScanChunk { pub first_source: u64, pub offsets: Vec<u32>, pub positions: Vec<f32>,   // 2026-11-05
                       pub streamline_fields: Vec<(String, Vec<f32>)>, pub vertex_fields: Vec<(String, Vec<f32>)> }
pub struct TractScanner;
impl TractScanner {
    pub fn new(t: &Tractogram, format: TractFormat, total_len: u64, fields: Vec<String>, chunk_points: u32) -> Result<Self>;
    pub fn attach_begin(&mut self, name: &str) -> Result<u32>;
    pub fn attach_hungry(&self, at: u32) -> bool;
    pub fn attach_push(&mut self, at: u32, chunk: &[u8]) -> Result<()>;
    pub fn attach_end(&mut self, at: u32) -> Result<()>;
    pub fn push(&mut self, chunk: &[u8]) -> Result<()>;
    pub fn end_pass(&mut self) -> Result<bool>;
    pub fn ready(&mut self) -> Result<bool>;
    pub fn take(&mut self) -> Result<Option<ScanChunk>>;
    pub fn finish(self) -> Result<(u64, u64)>;      // (streamlines, points) delivered
    pub fn retained_bytes(&mut self) -> usize;
}
pub fn tangents_into(positions: &[f32], offsets: &[u32], first: usize, out: &mut [f32]);   // central; one-sided at ends
pub enum SampleOp { Value, Magnitude, Dot, AbsDot, AbsCross }
pub fn reduce_vector(op: SampleOp, v: [f32; 3], t: [f32; 3]) -> f32;   // NaN in => NaN out
pub fn sample_volume(v: &Volume, points: &[f32], tangents: Option<&[f32]>, frame: usize, op: SampleOp, basis: TensorBasis) -> Result<(Vec<f32>, u32)>;
pub fn sample_mesh(mesh: &Mesh, sampler: &TetSampler, points: &[f32], tangents: Option<&[f32]>, source: &str, name: &str, op: SampleOp) -> Result<(Vec<f32>, u32)>;
pub struct GpuGeometry { pub vertices: Vec<u8>, pub streamline_ids: Vec<u32>, pub indices: Vec<u32>,
                         pub origin: [f32; 3], pub quantum: f32 }
pub fn gpu_geometry(t: &Tractogram) -> GpuGeometry;   // §7.4.1
```

* **TRX** — a forward zip reader, stored and deflated (raw `flate2::Decompress`), zip64 local sizes and data
  descriptors on deflated entries. `header.json` needs `NB_VERTICES`, `NB_STREAMLINES`, `VOXEL_TO_RASMM`,
  `DIMENSIONS`; positions are `positions.3.{float16,float32,float64}`; offsets are
  `offsets.{uint32,uint64,int32,int64}` with S or S + 1 entries; `dpv/` and `dps/` take every numeric dtype, and
  a multi-component field `name.3.float32` becomes `name[0]`, `name[1]`, `name[2]`. `groups/*` are named index
  lists; a streamline may be in several. `dpg/` and any field entry with a dtype outside that list (`bit`) are not
  read, and `notes` names them. Fields are `f32`, so an integer above 2²⁴ is rounded, and `notes` says so. Zip
  order is not fixed, so an entry met before what it depends on is skipped and read on a **later pass** `end_pass`
  asks for: `offsets` needs `header.json`, and `positions` and `dpv/` need `offsets`, so at most three passes. A
  stored entry with a data descriptor has no findable end when read forward, so it is refused by name. The zip form
  only: an unzipped TRX directory is not a file a dataset source can name.
* **TCK** — `mrtrix tracks`, `key: value` lines to `END`, `datatype` Float32LE/BE or Float64LE/BE, `file: . <offset>`
  in the same file only. NaN triplet ends a streamline, inf ends the file; a truncated file keeps the streamlines
  that completed and says so in `notes`. So does a `count` that disagrees with the data, which wins, and empty
  streamlines, which are dropped as nibabel drops them, so indices count the rest.
* **TRK** — TrackVis v2, either endianness; v1 has no `vox_to_ras`, so it is refused as unplaceable. World = `vox_to_ras · reorder · (voxmm ÷ voxel_size − ½)`, where
  `reorder` maps `voxel_order` onto the axes `vox_to_ras` implies, matching nibabel's
  `get_affine_trackvis_to_rasmm` (the independent reference). Per-point scalars and per-track properties become
  dpv and dps, with nibabel's multi-value name encoding honoured. An all-zero or `[3][3] == 0` `vox_to_ras` is
  **refused**: such a file cannot be placed. An empty `voxel_order` assumes `LPS`, TrackVis's own default, and
  says so in `notes`.
* **Sidecars** (`SidecarLoader`, 2026-11-06). Data a tractogram keeps beside itself, read forward and aligned through
  `source_index`, so a budgeted copy takes only its own streamlines. A **`.tsf`** (`mrtrix track scalars`, the same
  datatypes and delimiters as TCK) is one value per point; every held streamline's length is checked and the totals
  must equal the file's, so one from another tractogram is refused, while a differing `timestamp` alone is a note. A
  **`.txt`, `.csv` or `.tsv`** is per streamline: one row of S (`tcksift2`), S rows of one, or S rows of up to 64
  columns (`tck2connectome -out_assignments`), with `#` comments and an optional header row. Rows of unequal length are
  refused and pointed at `.tsf`. Names are the file's stem, `stem[c]` or the header's. Empty TCK streamlines are skipped
  on both sides, so the two stay aligned. Only `.tsf` is routed from File ▸ Open; the others are too generic to claim,
  and come through the panel's Attach file…. Testing them against the format's own writer: `testdata/mrtrix_small*`.
* **Scan** (`TractScanner`, 2026-11-05). Every streamline of the file in file order, for numbers that must cover the
  file, with memory that does not follow it. It re-reads the file through the same parsers keeping everything, and
  drains closed streamlines into chunks, so what it retains is about one chunk (`chunk_points`, plus one push, or the
  longest streamline if that is longer) however long the file is. A chunk stops at the first streamline that reaches
  `chunk_points`. Concatenating them reproduces `load_bytes` with `max_points: None` byte for byte, in positions,
  offsets and field values (`tests/scan.rs`), so empty-streamline and truncation rules are a load's: TCK drops empties,
  TRK and TRX keep them, an unfinished streamline is not delivered. A budget cannot change it, because the scan never
  reads the held copy. **`source_points` is the file's total at any budget**, including thinned, with one wrinkle a scan
  does not share: a truncated TRK counts its unfinished streamline's declared points there, where `finish` counts what
  was delivered. `fields` empty is geometry only. A file's own per-streamline fields and an attached table cover every
  streamline, the table held whole for the session (per-streamline, so bounded by the streamline count, not points).
  Per point: TRK scalars arrive with their points, and an attached **`.tsf` is read in step** from its own stream, each
  length checked against the geometry, so it holds no more than a chunk either. `length_mm` is computed when the file
  has none, as a load does. **TRX** keeps `header.json`, one `u32` length per streamline and requested `dps/` whole
  (bounded by streamlines), then streams `positions` from its zip member with nothing buffered beyond the chunk; a
  member order that puts positions first costs a later pass, as a load's does, and a `dps/` after the positions costs
  one too, because a chunk must carry its fields. **TRX `dpv/` cannot be delivered and a request rejects by name**: it
  is a separate zip member, so staying in step would need a second forward reader per field. Any requested name not in
  the file or an attached sidecar also rejects, because a sampled or `setStreamlineField` field exists for held
  streamlines only. The wrong length is a load's error, and a changed file fails the fingerprint at `finish`, after its
  chunks: a consumer's numbers are only good once the promise resolves.
* **Budget.** A streamline is kept when `fmix32(index ^ seed) < p · 2³²`, `p = min(1, max_points ÷ estimate)`, where
  `estimate` is an upper bound on the file's points (exact for TRX, derived from the length for TCK and TRK). So
  selection is **uniform and metric-neutral** (it reads no field and no length), **deterministic** for a seed, and
  **nested**: a larger budget keeps a superset, so a sampled scene's subset does not shuffle under a reload.
  `max_points` is therefore honoured in expectation, never exceeded by more than sampling noise.
* **Sampling.** `tvx_nifti::VolumeSampler` is trilinear on physical values, NaN outside `[0, n−1]` on any axis (the
  `sampleVolumeAt` rule, §4.3, and scipy `map_coordinates(order=1, mode='constant', cval=nan)`). A label volume reads
  its nearest voxel, as its display does, because a blend of two ids is not a label. A 3-frame volume is a
  vector, each component interpolated separately, with no sign alignment. Its storage frame is not in the file, so
  `basis` states it, under the tensor rule in §6.1 (`tensor::basis_rotation`): `world` for MRtrix, `fsl` for dtifit's
  `V1`, `voxel` for the affine's columns. `dot`, `abs-dot` and `abs-cross` use it, and a sheared affine refuses the
  two voxel frames. `tvx_geom::TetSampler` is exact
  point-in-tet with a lazily built AABB-bucket grid; an element field is piecewise constant, a node field
  barycentric, tris are not sampled. No maths anywhere names a stimulation quantity. Units follow the source: a mesh field's own, or the
  `MeshLayer.fields` entry a host wrote. A volume's are not carried, because NIfTI's `xyzt_units` say what a voxel's
  *size* is in and not what its value is in, and `mm` on FA would be wrong. The nodes are `f32` (§6.2), so a point
  within one rounding of a shared face can land in the neighbouring tet.

### 6.4 `tvx-wasm` — worker-side exports

**No export takes an abort argument.** Cancellation is `worker.terminate()` (§1, §5 rule 6); `on_progress`
is present wherever an op can exceed one frame, and is called at section boundaries (every ~1 M records).
**The one exception is a tract scan** (2026-11-05): terminating would kill the dataset the scan runs beside, which a
load has not yet got. It needs no abort flag either, since no call is in flight between `tractScanNext`s: the
consumer simply stops asking and `tractScanClose` frees the session. No call is long: bytes go in by 256 KiB and an op
returns with no chunk after 64 MiB, so other ops run within a chunk's time.

```rust
// `load_volume` and `volume_frame` take `GpuCaps` flattened into scalars: the caps come from
// `probeCapabilities()` on the UI thread and travel in the op args (§6.5.2). Both loaders call
// `tvx_core::fingerprint(&bytes)` BEFORE handing the vector to the parser — it is the only field of
// either meta that cannot be recovered from the parsed dataset, because the bytes are gone by then.
// `load_volume` takes no format argument: the bytes are NIfTI-1/2, MGH/MGZ, NRRD or MetaImage and
// `tvx_nifti::read_volume(bytes, None, …)` sniffs them by content (§6.1), so NIfTI bytes behave
// exactly as before the other formats existed.
#[wasm_bindgen] pub fn load_volume(bytes: Vec<u8>, lut_bytes: Option<Vec<u8>>,
                                   float_linear: bool, norm16: bool, max_3d: u32, want_linear: bool,
                                   on_progress: &js_sys::Function) -> Result<JsValue, JsValue>;
// `format` is §6.5's `MeshFormatSel`: `auto|msh|gii|fs|stl|ply|obj|geo|vtk|vtu|vtp|off|medit`
// (`vtu` and `vtp` both dispatch to `read_vtk_xml`). `"geo"` is the Gmsh parsed-view path: `read_geo_view`, then the
// views' triangles folded into ONE de-indexed `Mesh` (a `tri_tag` per view, per-corner values on a node
// field named `value`), and the points / labels / `SL` segments returned as the additive `geo` half of
// the result (§6.5.1 `GeoPayloadT`). No new op and no new export — a parsed view's triangles are a
// surface, so `surface` / `field` / `contours` / `cut` / `locate` work unchanged. An electrode net
// legitimately yields 0 nodes and 0 triangles.
#[wasm_bindgen] pub fn load_mesh(bytes: Vec<u8>, format: &str, opt_bytes: Option<Vec<u8>>,
                                 lut_bytes: Option<Vec<u8>>,
                                 on_progress: &js_sys::Function) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn volume_frame(handle: u32, vol_index: u32, float_linear: bool, norm16: bool,
                                    max_3d: u32, want_linear: bool) -> Result<JsValue, JsValue>;
// §9.2 (2026-12-18): replaces the volume behind `handle` with a one-volume file of the same grid and
// dtype; returns `{ data }`, its raw samples. Not an op: the worker calls it for a `framed` series.
#[wasm_bindgen] pub fn volume_load_frame(handle: u32, bytes: Vec<u8>) -> Result<JsValue, JsValue>;
// 2026-12-21: `replace_samples`, then `volume_frame` of volume 0. Refused values leave the old ones in place.
#[wasm_bindgen] pub fn volume_set_values(handle: u32, values: Vec<u8>, float_linear: bool, norm16: bool,
                                         max_3d: u32, want_linear: bool) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn mesh_surface(handle: u32, mask_id: Option<u32>, variant: &str,
                                    on_progress: &js_sys::Function) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn mesh_boundary(handle: u32, mask_id: Option<u32>, variant: &str,
                                     on_progress: &js_sys::Function) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn mesh_build_topology(handle: u32,
                                           on_progress: &js_sys::Function) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn mesh_cut(handle: u32, planes: &[f32] /* 4 per plane, ≤ 6 planes */,
                                mask_id: Option<u32>, out: Option<CutOut>) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn mesh_isolate(handle: u32, criteria_json: &str, label_volume: Option<Vec<u8>>,
                                    on_progress: &js_sys::Function) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn mesh_field(handle: u32, source: &str, name: &str,
                                  component: &str) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn mesh_convert_field(handle: u32, direction: &str, source_name: &str)
                                         -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn mesh_locate(handle: u32, x: f32, y: f32, z: f32) -> Result<JsValue, JsValue>;
// §3's surface coordinate spaces. `mesh_nearest_vertex` returns `{ vertex, coord }` or
// `{ vertex: null }`; `vertex` is the INTERNAL 0-based node index. `mesh_vertices` with
// `indices = undefined` returns every node in file order. `surface_sphere_map` takes the fsaverage
// sphere's coordinates as a flat `&[f32]` rather than a second handle: §5 rule 1 gives one worker one
// dataset, so no wasm instance holds both surfaces.
#[wasm_bindgen] pub fn mesh_nearest_vertex(handle: u32, x: f32, y: f32, z: f32) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn mesh_vertices(handle: u32, indices: Option<Vec<u32>>) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn surface_sphere_map(handle: u32, target: &[f32]) -> Result<JsValue, JsValue>;
// 2026-12-16: §6.3 `seat_points` over the handle's stored triangles; points, patches and centre in its own frame.
#[wasm_bindgen] pub fn mesh_seat_points(handle: u32, points: &[f32], patch: &[f32], cx: f32, cy: f32, cz: f32,
                                        reach: f32, outermost: bool) -> Result<JsValue, JsValue>;   // { foot; normal; distance }
// 2026-09-06: §6.2's `read_node_data` onto the surface `handle` holds. `name` is the file's base name — the
// extension hint and the field name. A same-named field is replaced, table and all. Returns the ADDITIONS,
// `{ fields: MeshFieldMeta[]; labelTables?: Record<name, LabelEntryT[]> }`, never the whole meta.
#[wasm_bindgen] pub fn mesh_attach_field(handle: u32, bytes: Vec<u8>, name: &str) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn volume_marching_cubes(handle: u32, vol_index: u32, iso: f32, smooth: bool,
                                             on_progress: &js_sys::Function,
                                             max_reduction: Option<u32>)   // trailing: 2026-12-12
                                             -> Result<JsValue, JsValue>;
// max_reduction absent: §6.3's marching_cubes, refused past the cap. Present: marching_cubes_fit, and the
// SurfacePayload carries `reduction` when the factor is more than 1.
#[wasm_bindgen] pub fn volume_marching_cubes_label(handle: u32, vol_index: u32, label: f32, smooth: bool,
                                                   on_progress: &js_sys::Function) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn mesh_marching_tets(handle: u32, source: &str, name: &str, component: &str,
                                          iso: f32, mask_id: Option<u32>,
                                          on_progress: &js_sys::Function) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn mesh_contours(handle: u32, plane: &[f32], mask_id: Option<u32>, annotation: Option<String>,
                                     field: Option<String>, component: Option<String>)   // trailing two: 2026-09-18
                                    -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn volume_tensor(handle: u32, order: &str, basis: &str, stride: u32, max_3d: u32) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn volume_label_centroids(handle: u32, vol_index: u32) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn mesh_centroids(handle: u32, mask_id: Option<u32>, stride: u32,
                                      tags: Option<Vec<i32>>) -> Result<JsValue, JsValue>;
// §6.3.1 (2026-11-05). `loadTractogram` drives the first four from the worker's own stream loop.
#[wasm_bindgen] pub fn tract_stream_begin(format: &str, total_len: f64, max_points: Option<f64>, seed: u32) -> Result<u32, JsValue>;
#[wasm_bindgen] pub fn tract_stream_push(stream: u32, chunk: &[u8]) -> Result<(), JsValue>;
#[wasm_bindgen] pub fn tract_stream_end_pass(stream: u32) -> Result<bool, JsValue>;
#[wasm_bindgen] pub fn tract_stream_finish(stream: u32) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn tract_geometry(handle: u32) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn tract_scalar(handle: u32, kind: &str, name: &str) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn tract_style(handle: u32, spec_json: &str) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn tract_probe(handle: u32, x: f32, y: f32, z: f32, radius_mm: f32, streamline: Option<u32>) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn tract_points(handle: u32, first: u32, count: u32, tangents: bool) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn tract_attach_begin(handle: u32, name: &str) -> Result<u32, JsValue>;
#[wasm_bindgen] pub fn tract_attach_push(handle: u32, stream: u32, chunk: &[u8]) -> Result<(), JsValue>;
#[wasm_bindgen] pub fn tract_attach_finish(handle: u32, stream: u32) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn tract_structure(handle: u32) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn tract_field_values(handle: u32, kind: &str, name: &str, first: u32, count: u32) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn tract_set_field(handle: u32, name: &str, units: Option<String>, values: &[f32]) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn tract_remove_field(handle: u32, kind: &str, name: &str) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn tract_field_chunk(handle: u32, name: &str, units: Option<String>, first: u32, values: &[f32], done: bool) -> Result<JsValue, JsValue>;
// §6.3.1's scan (2026-11-05). The worker drives all but the first, `tract_scan_take` and `tract_scan_close`, itself.
#[wasm_bindgen] pub fn tract_scan_begin(handle: u32, format: &str, total_len: f64, fields_json: &str, chunk_points: u32) -> Result<u32, JsValue>;
#[wasm_bindgen] pub fn tract_scan_attach_begin(scan: u32, name: &str) -> Result<u32, JsValue>;
#[wasm_bindgen] pub fn tract_scan_attach_hungry(scan: u32, at: u32) -> Result<bool, JsValue>;
#[wasm_bindgen] pub fn tract_scan_attach_push(scan: u32, at: u32, chunk: &[u8]) -> Result<(), JsValue>;
#[wasm_bindgen] pub fn tract_scan_attach_end(scan: u32, at: u32) -> Result<(), JsValue>;
#[wasm_bindgen] pub fn tract_scan_push(scan: u32, chunk: &[u8]) -> Result<(), JsValue>;
#[wasm_bindgen] pub fn tract_scan_end_pass(scan: u32) -> Result<bool, JsValue>;
#[wasm_bindgen] pub fn tract_scan_ready(scan: u32) -> Result<bool, JsValue>;
#[wasm_bindgen] pub fn tract_scan_take(scan: u32) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn tract_scan_finish(scan: u32) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn tract_scan_close(scan: u32);
#[wasm_bindgen] pub fn volume_sample(handle: u32, points: &[f32], tangents: Option<Vec<f32>>, volume_index: u32, op: &str, basis: &str) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn mesh_sample(handle: u32, points: &[f32], tangents: Option<Vec<f32>>, source: &str, name: &str, op: &str) -> Result<JsValue, JsValue>;
#[wasm_bindgen] pub fn free(handle: u32);
#[wasm_bindgen] pub fn free_mask(handle: u32, mask_id: u32);
#[wasm_bindgen] pub fn wasm_heap_bytes() -> u32;      // stamped onto every Res (§6.5), backs the §9 memory bar

// Liveness. No op maps to these; `tvx_version` is the cheapest possible check that the module the
// worker instantiated is the crate the build produced.
#[wasm_bindgen] pub fn tvx_version() -> String;                // env!("CARGO_PKG_VERSION")
#[wasm_bindgen] pub fn tvx_ping(x: u32) -> u32;                // 32-bit avalanche; predictable in JS
#[wasm_bindgen] pub fn tvx_ping_bytes(bytes: Vec<u8>) -> u32;

/// Recycled cut arena. ONE instance covers ALL planes of a `mesh_cut` call: each array is packed
/// plane-major, and `plane_offsets` (4 u32 per plane, plus one terminating quad) gives, per plane, the
/// start offsets into (vertices, triangles, edge segments, boundary segments). A JS constructor is
/// mandatory — the worker allocates and owns these arrays; wasm only `copy_from`s into them.
#[wasm_bindgen]
pub struct CutOut {
    pub positions: js_sys::Float32Array,        // 3/vertex
    pub interp_n: js_sys::Uint32Array,          // 2/vertex
    pub interp_t: js_sys::Float32Array,         // 1/vertex
    pub owner_tet: js_sys::Uint32Array,         // 1/triangle
    pub tag: js_sys::Int32Array,                // 1/triangle
    pub edge_mask: js_sys::Uint8Array,          // 1/triangle
    pub edge_segments: js_sys::Float32Array,    // 6/segment
    pub boundary_segments: js_sys::Float32Array,// 6/segment
    pub plane_offsets: js_sys::Uint32Array,     // 4*(nplanes+1)
}
```

**Rust functions with no wasm export, and why:**

| Rust fn | Reason |
|---|---|
| `morton_reorder`, `build_tet_blocks`, `build_point_locator`, `orient_surface`, `vertex_normals`, `face_normals` | Run inside `load_mesh` / `mesh_surface`; load-time invariants, not client-callable state. `build_point_locator` is the exception in timing only: the first `mesh_locate` builds it on the (already Morton-ordered) mesh and caches it on the handle, so a load that never probes never pays for it (2026-12-15) |
| `read_msh_opt` | Run inside `load_mesh` from the optional sibling bytes; result appears as `MeshMeta.opt` |
| `read_msh` / `read_gifti` / `read_fs_*` / `read_stl` / `read_ply` / `read_obj` / `read_vtk` / `read_vtk_xml` / `read_off` / `read_medit` / `sniff` | Dispatched by `load_mesh(format)` |
| `read_volume` (→ `read_nifti` / `read_mgh` / `read_nrrd` / `read_metaimage`, `sniff_volume`) | Run inside `load_volume`, sniffed by content |
| `Volume::sample_nearest` | Probes are served from the UI thread's retained `data` array (§4.3); native/CLI only |
| `Volume::stats` / `label_index` / `gpu_payload` | `load_volume` runs them for index 0, `volume_frame` for any other |
| `LabelTable::parse_*` | Sidecar LUT text is parsed in the worker as part of `load_volume` / `load_mesh`. The **worker** fetches the sidecar; the crates never touch the filesystem |
| `elm_to_node` / `node_to_elm` | Both reachable through `mesh_convert_field(direction)` |
| `BitMask::*`, `Field`, `Plane`, `Aabb`, `Error`, `ProgressSink` | Types and helpers, not operations |

**Memory rules for results (never violated):**

> Bulk results are returned either as `Vec<T>` — wasm-bindgen already `.slice()`s into a fresh transferable
> ArrayBuffer, so the worker transfers `result.buffer` **as-is** — or, for hot-path recycled buffers, by
> passing `js_sys::*Array`s the worker owns and writing with `copy_from` (one memcpy, no wasm-side output
> allocation). **Never** hand a `js_sys::*Array::view()` onto `wasm.memory.buffer` across a call boundary:
> `memory.grow` detaches every outstanding view. Never use `&mut [MaybeUninit<T>]` for outputs — two copies.

**The two `mesh_cut` paths, normatively.**

* `out: None` — **buffers path.** Returns `{ mode: 'buffers', cuts: CutPayload[] }`, one entry per plane,
  every array a freshly allocated transferable. This is the correctness reference and the only path a golden
  test uses.
* `out: Some(pool)` — **recycled path**, for a cut-plane drag at ≥ 30 fps. wasm `copy_from`s every plane's
  data into the caller-owned arrays back to back, fills `plane_offsets`, and returns
  `{ mode: 'recycled', truncated: false, counts: […] }`. If any array is too small, **nothing is written**:
  the call returns `truncated: true` with `counts` holding the *required* capacities, and the worker grows
  the pool (doubling) and re-calls. This is the only overflow protocol; a partially-filled pool is never
  returned.
* Both paths produce the same `edge_segments` / `boundary_segments`. There is no 3D-caps-only path.

## 6.5 Worker protocol

`packages/protocol/src/index.ts` is exactly this. Zero imports, and its only runtime code is the type guards
plus **two frozen lookup tables that mirror declarations in this section**: `OP_NAMES` (the `OpName` union as
an array, in declaration order) and `OP_TO_EXPORT` (the op → §6.4 export map). The op→export mapping is the
one seam TypeScript cannot check on its own — a renamed export is a runtime `undefined` otherwise — so it is
data here and `packages/wasm/src/index.test.ts` asserts it against the real module. Nothing else runtime.
**FROZEN (§12.3).**

```ts
export type Phase = 'read' | 'inflate' | 'parse' | 'topology' | 'index' | 'upload';
export type ErrorCode = 'parse' | 'unsupported' | 'io' | 'oom' | 'cancelled' | 'panic';
export interface WorkerError { code: ErrorCode; message: string }

export type OpName =
  | 'loadVolume' | 'loadMesh' | 'volumeFrame' | 'surface' | 'boundary' | 'buildTopology' | 'cut' | 'isolate'
  | 'field' | 'elmToNode' | 'locate' | 'marchingCubes' | 'marchingCubesLabel' | 'marchingTets' | 'contours'
  | 'labelCentroids' | 'meshCentroids' | 'nearestVertex' | 'vertices' | 'sphereMap' | 'attachField'
  | 'free' | 'freeMask'                                            // 23 ops (`attachField` appended 2026-09-06)
  | 'loadTractogram' | 'tractGeometry' | 'tractScalar' | 'tractStyle' | 'tractProbe' | 'tractPoints'
  | 'tractFieldChunk' | 'volumeSample' | 'meshSample'              // appended 2026-11-05: §6.3.1
  | 'tractAttach' | 'tractStructure' | 'tractFieldValues' | 'tractSetField' | 'tractRemoveField'    // appended 2026-11-06
  | 'tractScanOpen' | 'tractScanNext' | 'tractScanClose'    // appended 2026-11-05: §6.3.1's scan
  | 'parseLut'                                              // appended 2026-11-06: §7.6's "Load names…"
  | 'seatPoints'                                            // appended 2026-12-16: §7.2's standing solids
  | 'volumeSetValues';                                      // appended 2026-12-21: §4.7's `setVolumeValues`

export interface Req<K extends OpName = OpName> {
  id: number;
  key: string;            // latest-wins key, e.g. `${layerId}:cut`. Opaque to the worker.
  op: K;
  args: OpArgs[K];
}
export type Res<K extends OpName = OpName> =
  | { id: number; op: K; ok: true;  result: OpResult[K]; transfer: ArrayBuffer[]; heapBytes: number }
  | { id: number; op: K; ok: false; error: WorkerError };
export interface Progress { kind: 'progress'; id: number; phase: Phase; done: number; total: number }
export interface Cancel   { kind: 'cancel'; id: number }

// 2026-12-21, §5 rule 1: posted before any `Req` without `module` (it is coming, wait), then with it. `null`: load
// your own, as a worker that is never sent one does.
export interface SharedWasm { kind: 'wasm'; module?: WebAssembly.Module | null }
export type ToWorker   = Req | Cancel | SharedWasm;
export type FromWorker = Res | Progress;
```

### 6.5.1 Shared payload types

Every type below mirrors a §4 or §6 struct; the differences from §4 are the ones that matter:

* **Colours are 0..255** on the wire, 0..1 in §4 (§4.1).
* **`Mat4x4 = number[]`, length 16, column-major** (§3).
* `VolumeMeta.stats` and `.gpu` describe **volume 0 only**; other 4D indices come from `volumeFrame`.
* `VolumeMeta.framed` (§9.2): the series is read one volume at a time. `loadVolume`'s `data` is volume 0's
  samples only and each `volumeFrame` carries its own as `VolumeFrameT.data`; `fingerprint`, `nvols` and
  `headerJson` describe the whole file, as for any other.
* `SurfacePayload.nodeIndex` and `CutPayload.interpNodes` carry **internal** 0-based node indices;
  `ownerElm` / `ownerTet` carry **Gmsh element numbers** (§6.2).
* Typed arrays travel as transferables. `IsolateCriteriaT` is `JSON.stringify`d into `mesh_isolate`, so it
  contains **no** typed arrays and **no** ArrayBuffers — a `Uint32Array` stringifies to `{"0":…}` and an
  ArrayBuffer to `{}`. The label volume's samples travel as the separate `labelVolume` op argument. Its field
  names and enum encodings are pinned to §6.3's serde attributes: camelCase members, `box` kept as `box`,
  lowercase enum strings.
* Sidecars are keyed **by role**, never positional, so the worker can tell a `_LUT.txt` from a `.msh.opt`
  without sniffing: `lut` → `load_volume`/`load_mesh`'s `lut_bytes`, `opt` → `load_mesh`'s `opt_bytes`.
* `GeoPayloadT` is the additive `geo` half of a `loadMesh` result, present **only** for `format: 'geo'`. Its
  ST/SQ triangles are *not* in it — they are the `Mesh` the same call loaded, with the per-corner values on
  the node field named `value`. Every array in it is de-indexed, world mm.

```ts
export type PlaneT = { normal: [number, number, number]; offset: number };
export type Mat4x4 = number[];                       // length 16, column-major
export type SurfaceVariant = 'indexed' | 'deindexed';
export type FieldSource = 'node' | 'elm';
export type ComponentSel = 'mag' | 0 | 1 | 2;

export interface StatsT { min; max; mean: number;
  percentiles: [number × 9];                         // 0.1, 1, 2, 5, 50, 95, 98, 99, 99.9
  histogram: Uint32Array; histogramLo; histogramHi: number }
export interface LabelEntryT { id: number; name: string; color: [number × 4] }   // RGBA 0..255
export interface ProbeHitT { elementId: number; tag: number;      // mirrors §6.3 `ProbeHit`
  nodeValues: Record<string, number[]>; elmValues: Record<string, number[]> }

export interface VolumeMeta { handle; name; fingerprint; dims; nvols; affine: Mat4x4; spacing;
  dtype; sclSlope; sclInter; isLabel; intentCode; units?; stats: StatsT; headerJson;
  gpu: { format; scale; offset; filterable; chunked }; labelTable?: LabelEntryT[]; framed?: boolean }
export interface VolumeFrameT { volumeIndex: number; gpuBytes: ArrayBuffer; gpu: VolumeMeta['gpu'];
  stats: StatsT; labelIds?: Uint32Array; denseIndexOf?: Uint32Array;   // present iff isLabel
  data?: ArrayBuffer }                                 // when VolumeMeta.framed, and from `volumeSetValues`
export interface MeshMeta { handle; name; fingerprint; nNodes; nTris; nTets; hasTris;
  appliedTransform: Mat4x4; dataSpace?; transformedSpace?; bounds; tags; fields: MeshFieldMeta[];
  skipped; orient; opt?; labelTables?: Record<string, LabelEntryT[]> }   // labelTables keyed by node-field name

export interface SurfacePayload { variant: SurfaceVariant;
  positions: Float32Array; normals: Float32Array;    // 3/vertex
  indices?: Uint32Array; nodeIndex?: Uint32Array;    // indexed only
  corner?: Uint8Array;                               // deindexed only: 0|1|2
  ownerElm: Uint32Array; faceTag: Int32Array; edgeMask?: Uint8Array;   // 1/triangle
  perTag: { tag; first; count: number }[]; orient; bounds;
  reduction?: number }                               // 2026-12-12: marchingCubes with maxReduction, factor > 1

export type CutResult =
  | { mode: 'buffers';  cuts: CutPayload[] }
  | { mode: 'recycled'; truncated: boolean; counts: CutCounts[] };   // truncated ⇒ counts are REQUIRED sizes
export interface CutPayload { plane: number;
  positions: Float32Array; interpNodes: Uint32Array; interpT: Float32Array;   // per vertex
  ownerTet: Uint32Array; tag: Int32Array; edgeMask: Uint8Array;               // per triangle
  edgeSegments: Float32Array; boundarySegments: Float32Array }                // 6/segment, 2D overlay only

export interface GeoPayloadT { points; pointValues; pointView;   // 3/point, 1/point, 1/point (view index)
  labelPositions: Float32Array; labelTexts: string[];
  lineSegments: Float32Array; lineValues: Float32Array;           // 6/segment, 2/segment
  viewNames: string[]; views: { name; points; labels; lines; tris; timeSteps; skipped }[]; bounds }

export type LoadSource =
  | { kind: 'url';   url: string;   sidecars?: { lut?: string; opt?: string } }      // tetravox://file/…
  | { kind: 'file';  file: File;    sidecars?: { lut?: File; opt?: File } }
  | { kind: 'bytes'; name: string; bytes: ArrayBuffer;
      sidecars?: { lut?: ArrayBuffer; opt?: ArrayBuffer } };
```

**Worked isolation example — the exact bytes on the wire.** Isolate ernie's grey matter (tet tag 2) to the
tets whose `TI_max` is in [0.2, 0.6] *and* which fall inside `final_tissues.nii.gz` labels {2, 3}:

```jsonc
// Req.args of op "isolate":
{
  "handle": 7,
  "criteria": {
    "tags": [2],
    "field": { "source": "elm", "name": "TI_max", "component": "mag", "lo": 0.2, "hi": 0.6 },
    "labelVolume": {
      "dims": [256, 256, 208],
      "worldToVoxel": [0,-1,0,0, 0,0,1,0, 1,0,0,0, 99.737457,-154.1875,143.642273,1],
      "dtype": "u16", "volumeIndex": 0, "labels": [2, 3]
    },
    "combine": "all"
  },
  "labelVolume": /* ArrayBuffer, 256*256*208*2 = 27,262,976 bytes, structured-CLONED (§5 rule 2) */
}
```

The worker calls `mesh_isolate(7, JSON.stringify(args.criteria), new Uint8Array(args.labelVolume), onProgress)`.
Rust deserialises that string straight into §6.3's `IsolateCriteria` and reinterprets the byte argument as
`u16` per `dtype`. `worldToVoxel` is flat, length 16, column-major, and §6.3 types it `[f64; 16]` so serde
reads the 16 numbers literally — a `[[f64; 4]; 4]` there would fail with `invalid type: integer 0, expected
an array of length 4` on this exact payload (§3).

### 6.5.2 Op table

Every op runs on its dataset's worker. `handle` is that worker's single dataset unless stated.

| op | args | result | notes |
|---|---|---|---|
| `loadVolume` | `{ source: LoadSource; caps; wantLinear }` | `{ meta: VolumeMeta; data; gpuBytes: ArrayBuffer; labelIds?; denseIndexOf? }` | `data` = raw samples for probes; `gpuBytes` = the `gpu_payload` texture bytes |
| `loadMesh` | `{ source: LoadSource; format: 'auto'\|'msh'\|'gii'\|'fs'\|'stl'\|'ply'\|'obj'\|'geo'\|'vtk'\|'vtu'\|'vtp'\|'off'\|'medit' }` | `{ meta: MeshMeta; geo?: GeoPayloadT }` | no bulk arrays; Morton reorder + `TetBlocks` built here (the `PointLocator` by the first `locate`). `geo` present **only** for `'geo'` |
| `volumeTensor` | `{ handle; order: "fsl" \| "nifti" \| "mrtrix"; basis: "fsl" \| "voxel" \| "world"; stride; max3d }` | `{ dims: [number,number,number]; gpuBytes: ArrayBuffer; nonzero?; drawn? }` | `volume_tensor`; opt-in tensor glyph texture, computed in the dataset worker |
| `volumeFrame` | `{ handle; volumeIndex; caps; wantLinear }` | `VolumeFrameT` | the **only** way to display a 4D index ≠ 0 |
| `volumeSetValues` | `{ handle; values: ArrayBuffer /* donated */; caps; wantLinear }` | `VolumeFrameT` | (2026-12-21) new samples for a one-volume dataset, same dtype and count; `data` is `values` handed back |
| `surface` | `{ handle; variant; maskId? }` | `SurfacePayload` | `tag_surfaces` when `hasTris`, else `extract_boundary` |
| `boundary` | `{ handle; maskId?; variant }` | `SurfacePayload` | always `extract_boundary`; used after isolation/clip |
| `buildTopology` | `{ handle }` | `{ faces; boundaryFaces }` | explicit, awaitable, progress-reporting |
| `cut` | `{ handle; planes: PlaneT[] /* ≤6 */; maskId?; recycle? }` | `CutResult` | one `Cut` per plane, each clipped by the others. `recycle: true` ⇒ the `'recycled'` variant (§6.4) |
| `isolate` | `{ handle; criteria: IsolateCriteriaT; labelVolume?: ArrayBuffer }` | `{ maskId; visibleTets; generation }` | client owns `maskId` and must `freeMask`. `labelVolume` is **cloned not transferred** (§5 rule 2), and is the only bulk argument any op takes |
| `field` | `{ handle; source; name; component }` | `{ values: Float32Array; stats; n; partial }` | **ordering is part of the contract.** `node` ⇒ one value per INTERNAL node index. `elm` ⇒ `[tris…, tets…]` in the **file's element order**, so row `i` is the file's `i`-th element and, when `identityElementNumbers`, its Gmsh number is `i + 1` — which is what makes `ownerElm`/`ownerTet` a usable key. The tet block is **un-permuted** on the way out |
| `elmToNode` | `{ handle; direction: 'elmToNode' \| 'nodeToElm'; name }` | `{ name; values; stats }` | `nodeToElm` uses `field`'s element order |
| `locate` | `{ handle; world }` | `{ hit: ProbeHitT \| null }` | one round trip; `elementId` is always a Gmsh element number. Latest-wins on its own key |
| `marchingCubes` | `{ handle; volumeIndex; iso; smooth; maxReduction? }` | `SurfacePayload` | `maxReduction` appended 2026-12-12: absent refuses past §6.3's cap as before; present builds over a block-averaged grid (§6.3 `marching_cubes_fit`) |
| `marchingCubesLabel` | `{ handle; volumeIndex; label; smooth }` | `SurfacePayload` | §4.4's `VolumeLayer.iso3d` on a label volume |
| `marchingTets` | `{ handle; source; name; component; iso; maskId? }` | `SurfacePayload` | |
| `contours` | `{ handle; plane: PlaneT; maskId?; annotation?; field?: { name; component } }` | `{ segments: Float32Array; labels?; values?: Float32Array }` | 6 floats per segment; `values` contains two interpolated node-field values per segment, in endpoint order, for the scalar-coloured outline — present only when `field` was asked for. **Stored triangles only.** A tri-less tet mesh answers with **zero** segments, legitimately — its `contoursIn2D` tissue boundaries are `cut` → `boundarySegments`, which arrive with `fillIn2D`'s polygons on the same latest-wins key. Two producers, not interchangeable |
| `labelCentroids` | `{ handle; volumeIndex }` | `{ centroids: { id; centroid; count }[] }` | |
| `meshCentroids` | `{ handle; maskId?; stride; tags? }` | `{ positions: Float32Array; ownerTet: Uint32Array }` | glyph origins for a **volumetric** `GlyphSpec` (§7.4), Morton order, no geometry. `maskId`/`tags` filter first, then every `stride`-th survivor; `stride: 0` is `Error::Parse`. Also serves the region panel's jump-to-centroid for a mesh tissue tag |
| `nearestVertex` | `{ handle; world }` | `{ vertex: number \| null; coord? }` | the mesh **node** nearest a world point. Not `locate`: that finds the containing tet, and a surface has none |
| `vertices` | `{ handle; indices?: Uint32Array }` | `{ positions: Float32Array }` | `indices` omitted = **every** node in file order, which is how one surface's coordinates reach another dataset's worker. An index past the end is `Error::Parse`, never a zeroed coordinate |
| `sphereMap` | `{ handle; target: Float32Array }` | `{ map: Uint32Array }` | subject `sphere.reg` vertex → nearest fsaverage `sphere` vertex. `handle` is the **subject's** sphere; `target` is the fsaverage sphere's flat xyz triples, read from its own worker with `vertices` — not two handles, because §5 rule 1 gives one worker one dataset. **Cloned, not transferred**: the caller keeps the directions for the other hemisphere |
| `attachField` | `{ handle; source: LoadSource }` | `{ fields: MeshFieldMeta[]; labelTables? }` | (2026-09-06) per-vertex data from a **second file** onto the surface `handle` holds — a `.annot`, a morph file, a data-only GIfTI (§6.2 `read_node_data`). The worker fetches `source` itself, as for `loadMesh`; the vertex count is checked before anything is kept, a mismatch is `parse` naming both counts, and the reply is the **additions only**, keyed as §6.5.1 keys `labelTables`. `source.sidecars` is ignored |
| `parseLut` | `{ source: LoadSource }` | `{ entries: LabelEntryT[] }` | (2026-11-06) §7.6's parsers over a file named after the load. The worker fetches `source` itself; a file with no rows is `parse` |
| `loadTractogram` | `{ source: LoadSource; format: 'trx'\|'tck'\|'trk'; maxPoints: number \| null; seed }` | `{ meta: TractogramMeta }` | (2026-11-05) worker streams `source` through `tract_stream_*`; `.gz` and an unknown length cost one extra pass for the length. `maxPoints` null means `TRACT_FULL_MAX_POINTS`, chosen by the engine. Cancellation is `terminate()` |
| `tractGeometry` | `{ handle }` | `{ vertices: Uint8Array; streamlineIds: Uint32Array; indices: Uint32Array; origin; quantum }` | §7.4.1's draw buffers |
| `tractScalar` | `{ handle; kind: 'vertex' \| 'streamline'; name }` | `{ values: Uint16Array; lo; hi }` | one per **point** either way; `65535` = NaN, `lo`/`hi` the 0…65534 range |
| `tractStyle` | `{ handle; spec: { filter?; groupField?; visibleGroups?; keepField?; ends? } }` | `{ rgba: Uint8Array; visibleStreamlines: number; groups: { id; name; count; color }[] }` | 4/streamline: group colour plus visibility. The worker keeps the visibility for `tractProbe` |
| `tractProbe` | `{ handle; world; radiusMm; streamline? }` | `{ hit: { streamline; held; vertex; world; distanceMm; vertexFields; streamlineFields; groups } \| null }` | `streamline` restricts to the held streamline a pick named; otherwise the nearest visible point within `radiusMm`. Linear in points, latest-wins |
| `tractPoints` | `{ handle; first; count; tangents }` | `{ positions: Float32Array; tangents?: Float32Array }` | §5 rule 2's relay, count ≤ `TRACT_SAMPLE_CHUNK` |
| `tractFieldChunk` | `{ handle; name; units?; first; values /* donated */; done }` | `{ field?: TractFieldMeta }` | creates the field on `first: 0`, replaces one of that name; `done` computes the stats |
| `tractAttach` | `{ handle; source }` | `{ kind: 'vertex' \| 'streamline'; fields: TractFieldMeta[]; notes: string[] }` | streams the file (`tract_attach_begin/push/finish`) |
| `tractStructure` | `{ handle }` | `{ offsets: Uint32Array; sourceIndex: Uint32Array }` | |
| `tractFieldValues` | `{ handle; kind; name; first; count }` | `{ values: Float32Array }` | |
| `tractSetField` | `{ handle; name; units?; values /* donated */ }` | `{ field: TractFieldMeta }` | one value per held streamline |
| `tractRemoveField` | `{ handle; kind; name }` | `{}` | a built-in stays |
| `tractScanOpen` | `{ handle; source; format; fields; sidecars; chunkPoints }` | `{ scan: number }` | §6.3.1. `tract_scan_begin`. Reads attached tables to their end, and `.gz` or an unknown length costs a pass as a load does. `sidecars` are the attached files that supply `fields` |
| `tractScanNext` | `{ scan }` | `{ chunk?: { firstSource; offsets; positions; streamlineFields; vertexFields }; done?: { streamlines; points } }` | `tract_scan_take`. Neither member means it yielded after 64 MiB with nothing to show (a TRX pass), so ask again. Arrays are fresh and transferred. A closed session is `cancelled`; a `free` of the handle closes it |
| `tractScanClose` | `{ scan }` | `{}` | `tract_scan_close`. Idempotent |
| `volumeSample` | `{ handle; points /* donated */; tangents? /* donated */; volumeIndex; op; basis }` | `{ values: Float32Array; outside: number }` | §6.3.1 |
| `meshSample` | `{ handle; points /* donated */; tangents? /* donated */; source; name; op }` | `{ values: Float32Array; outside: number }` | §6.3.1. The first call builds the grid |
| `seatPoints` | `{ handle; points /* donated */; patch /* donated */; centre; reachMm; outermost? }` | `{ foot; normal; distance: Float32Array }` | (2026-12-16) §6.3 `seat_points`, in the mesh's own frame; `distance` is `Infinity` out of reach. Stored triangles only: a tet-only mesh is not asked |
| `free` | `{ handle }` | `{}` | the client then calls `worker.terminate()` |
| `freeMask` | `{ handle; maskId }` | `{}` | masks are also dropped when the mesh handle is freed |

`OpArgs` and `OpResult` are written out in full — one member per `OpName`, exhaustive, no index signature —
so `Req<'cut'>` and `Res<'cut'>` are fully typed. `OP_TO_EXPORT` maps each op to its §6.4 export one-to-one
(`loadVolume`→`load_volume`, `elmToNode`→`mesh_convert_field`, `sphereMap`→`surface_sphere_map`, and so on);
`wasm_heap_bytes()` is the only export without an op.

Lifecycle rules:
* Progress messages carry the same `id` as their `Req`. A `Cancel` with that `id` drops the request if it is
  still **queued**. If it is in flight there is no abort flag to set (§5 rule 6): for `loadVolume`/`loadMesh`
  the client terminates the worker and synthesises a `cancelled` error; every other op runs to completion and
  its result is discarded.
* **`generation`** is a `u32` counter per mesh handle, incremented by the worker on every successful
  `isolate` and stamped into `MeshGeometry.cacheKey` (§4.5), so a re-isolation to a numerically identical
  mask still invalidates cached geometry. A `surface`/`boundary`/`cut`/`marchingTets` naming a `maskId` from
  an older generation is `Error::Parse`, never a silent stale draw.
* Masks: the client frees eagerly on every isolation change; the worker drops all masks when its handle is
  freed. A stale `maskId` is `Error::Parse`, never silent.
* Every successful `Res` carries `heapBytes` from `wasm_heap_bytes()`.

---

## 7. Engine (WebGL2) — rendering contract

### 7.0 Antialiasing & target chain

1. **AA is per-view and 3D-only.** 2D slice views draw one screen-filling quad with no interior geometric
   edges; they render single-sample. Every visible edge in a 2D view is shader-derived, and MSAA cannot touch
   it (item 5).
2. **The canvas is created with `antialias: true` and passes 1–3 render directly to the default
   framebuffer** — `SAMPLES = 4`, `SAMPLE_BUFFERS = 1` with no FBO chain. Do not build an MSAA FBO chain.
3. `Framebuffer` (§7.1) carries `samples: number` even while unused, and allocates via
   `renderbufferStorageMultisample` when `samples > 0`. OIT forces the main render offscreen and the free
   canvas MSAA disappears there; without the field that is a breaking rewrite.
4. **Hard GL constraints:**
   * `MAX_SAMPLES = 4` on ANGLE/Metal; `samples = 8` ⇒ `INVALID_OPERATION`. Choose the count from
     `getInternalformatParameter(RENDERBUFFER, fmt, SAMPLES)` per format, take the first entry, expose it as
     a quality setting clamped to that list.
   * **Integer formats support zero sample counts**: that query returns `[]` for `RGBA32UI`/`RGBA8UI`/`R32UI`
     and `renderbufferStorageMultisample` on them is `INVALID_OPERATION` (so is `samples = 1`). The pick
     target is allocated with `texStorage2D` / `renderbufferStorage`, never the multisample entry point.
   * `blitFramebuffer` cannot resolve **and** rescale in one call: MS→SS with a size change ⇒
     `INVALID_OPERATION`. Resolve and SSAA downsample are two steps.
   * MS→SS blit of `DEPTH_BUFFER_BIT` is `NO_ERROR`, so the overlay pass may run after the resolve and still
     depth-test.
5. **MSAA is coverage-only and does not antialias this design's dominant edges.** WebGL2 is GLSL ES 3.00 with
   no per-sample shading: `sample in` fails to compile and `gl_SampleID` is undeclared. `fwidth` compiles
   fine. Each of these needs its own analytic AA, in the shader:
   * §7.4 barycentric wireframe: `smoothstep(0, fwidth(bary)·w, min3(bary))`.
   * §7.3 label outlines: derive a distance-to-boundary from the neighbour-label test and `fwidth`-scale the
     smoothstep, not a binary "different label ⇒ outline colour".
   * §7.3 threshold edges: `discard` kills all samples, so thresholded boundaries stay hard at any sample
     count. Ramp alpha over `Threshold.softEdge`, §4.2's definition verbatim.
   * `outlineWidthPx`, `contourWidthPx`, `edgeWidthPx` are in **render-target** pixels and must be scaled by
     the DPR/SSAA factor.
6. **`gl.lineWidth()` is a no-op** — `ALIASED_LINE_WIDTH_RANGE` is `[1,1]`. Every `*WidthPx` knob on
   line-drawn geometry (`contourWidthPx`, crosshair, gizmo, annotation lines) is implemented as instanced
   screen-space quad expansion, never `LINES` + `lineWidth`. `outlineWidthPx` and `edgeWidthPx` are
   fragment-shader based and unaffected.
7. **Progressive refinement (later, but the API shape is settled).** Because per-sample shading is
   unavailable and MSAA caps at 4, jittered-projection accumulation is the only thing that fixes shading
   aliasing together with wireframe/outline/threshold edges: accumulate 8–16 jittered frames into an RGBA16F
   target while the camera is still. `requestRender()` is therefore a **converging state machine**, not
   single-shot, and `whenSettled()` resolves only after convergence.
8. **Goldens use `aa: 'off'`.** MSAA resolve is driver-dependent and §12's golden authority is SwiftShader
   while release rendering is ANGLE/Metal.

### 7.1 GL kit and capabilities (`packages/engine/src/gl/`)

Thin wrappers: `Program` (compile/link, uniform cache, `#include`-style chunks, **variant cache keyed on
`(colorMode, flatShading, isLabel, activeClipPlaneCount)`**), `Buffer`, `VertexArray`, `Texture2D` /
`Texture3D`, `Framebuffer`, `Timer`. Single shared context per engine; **no per-frame allocations**.

```ts
export interface Capabilities {
  renderer: string; vendor: string;             // WEBGL_debug_renderer_info
  isSoftware: boolean;                          // /SwiftShader|llvmpipe|softpipe/i
  floatLinear: boolean;                         // OES_texture_float_linear
  norm16: boolean;                              // EXT_texture_norm16
  clipDistance: boolean;                        // WEBGL_clip_cull_distance
  maxClipDistances: number;
  colorBufferFloat: boolean; colorBufferHalfFloat: boolean; floatBlend: boolean;
  drawBuffersIndexed: boolean;
  timerQuery: boolean;                          // EXT_disjoint_timer_query_webgl2
  max3d: number; maxSamples: number; maxDrawBuffers: number;
  maxTextureImageUnits: number; maxVaryingVectors: number;
}
export function probeCapabilities(gl: WebGL2RenderingContext): Capabilities;
```

Rules:
* `probeCapabilities` runs **once, at context creation, before any texture exists**, and is cached.
  `getExtension` is a *request*, not a query — it must be **called**, or the feature is unavailable even
  where the driver has it.
* **Invariant:** never leave `TEXTURE_MIN/MAG_FILTER = LINEAR` on a format `caps` says is not filterable.
  The texture becomes incomplete and samples 0 **with no GL error**.
* Binding an integer texture to a `sampler3D` uniform is `INVALID_OPERATION`, so the slice shader has two
  compiled variants keyed off `isLabel`, not a uniform switch.
* **REQUIRED = WebGL2 core only.** Each optional extension has a named fallback: no `OES_texture_float_linear`
  ⇒ force `interpolation:'nearest'` on R32F layers and flag it in the layer panel; no `EXT_texture_norm16` ⇒
  the §6.1 ladder steps to R32F or R8; no `WEBGL_clip_cull_distance` ⇒ the `discard` clip path (§7.4); no
  timer query ⇒ wall-clock frame time only.
* **Never use `gl_CullDistance`; a lint forbids the identifier.** `MAX_CULL_DISTANCES_WEBGL` is 0 on
  ANGLE/Metal but **8 under headless SwiftShader** — CI goldens would pass while every real Mac fails.
* **The two renderer classes differ, and the golden authority is the weaker one:**

  | Capability | ANGLE/Metal | SwiftShader |
  |---|---|---|
  | `EXT_texture_norm16` | **true** | **false** |
  | `MAX_CULL_DISTANCES_WEBGL` | 0 | 8 |
  | `MAX_VARYING_VECTORS` | 30 | 31 |

  The `norm16` row is the consequential one: under SwiftShader every `caps.norm16` row of the §6.1 ladder
  falls through, so a float32 T1 is **R32F in every golden and R16 in the shipping renderer**. §11 states
  what follows.
* **`EngineOptions.forceCaps`** exists so the branch the golden authority never takes is still tested:
  `create(canvas, { forceCaps: { norm16: false } })` overrides the probe result after it runs. The
  macOS/ANGLE leg runs an analytic `expectPixel` test with `forceCaps` unset (R16 path) and one with
  `norm16: false` (R32F path). `forceCaps` may only ever *remove* a capability, never add one.
* `Capabilities` is surfaced verbatim in the §8 status bar, in scene JSON dumps and in bench output.
* `getContext('webgl2') === null` ⇒ a real error screen naming `chrome://gpu`, never a white window.

### 7.2 Passes per frame, frame pump, transparency, picking

**Pass order (per view):**

1. **Opaque** — volume base slices (2D: the slice; 3D: the plane of each `SliceView` whose owning volume
   layer has `showIn3D`), opaque meshes, opaque isosurfaces, points, a points layer's `SL` segments, and the
   cut caps of opaque layers. The segments draw through §7.4's contour program; §4.4's `lineColors`
   (2026-08-30) adds a fourth per-instance attribute and the program's one variant, `CONTOUR_COLORS` — at 0,
   which is every mesh contour and every layer without the array, the fragment is `uColor` verbatim and the
   compiled shader is the one every golden was captured with; at 1 the uniform becomes a
   `vec4(1, 1, 1, opacity)` tint, so the layer's opacity still reaches a per-segment colour.
   * **Points in a 2D pane are the sphere ∩ plane disc**, radius `sqrt(r² − d²)` for a signed plane distance
     `d`, drawn *on* the plane; a point with `|d| ≥ r` is not on this slice and the vertex shader drops it
     off screen. `shape: 'dot'` is culled by the same world rule and then drawn at a constant screen
     radius — **4 CSS px** unless §4.4's `dotRadiusPx` says otherwise (2026-08-30), through
     `uDotPx = dotRadiusPxOf(layer) · uiScale`, which is the same expression the selection ring and the
     CPU hit test read so the three cannot answer different sizes. §4.4's **`offPlaneOpacity > 0` adds the second case**: the dropped points are drawn as
     well, at the **full** radius `r` (a `dot` at its same 4 px) and at that alpha, through a `uGhostAlpha`
     uniform on the existing `POINTS_2D` program rather than a third variant — `derived.ts` already writes
     per-layer uniforms there, and the value is clamped to 0…1 because a scene file is editable text. At 0,
     which is what absent means, the shader takes the cull branch verbatim and the pixels are the ones every
     §11 golden was captured with.
   * **Points in a 3D pane are a view-aligned billboard**, shaded as a hemisphere so a `sphere` reads as a
     ball. **`shape: 'dot'` is a screen-space disc there as well (2026-09-05)**, and it has to be arrived at
     differently: a slice pane has a constant `mmPerPx` and can convert pixels to millimetres, while a 3D
     pane under perspective has no such number, so the dot's quad is expanded **in clip space** —
     `clip.xy += aCorner · (uDotPx · 2 / uViewportPx) · clip.w` — which is exactly `uDotPx` device pixels of
     radius at every depth and, with `w = 1`, under an orthographic projection too. `clip.z` is untouched, so
     the disc is depth-tested at its own centre and an electrode behind the scalp is still hidden by it. A 3D
     dot is **flat**: the hemisphere's shading darkens the marker's own colour towards its rim, and a layer
     whose colour *is* its state (an EEG net where a hue means a channel) must not have a gradient across it.
     `uDotPx` is 0 for a `sphere`, which is the branch every existing golden was captured with.
   * **A `sphere` writes its true depth (2026-12-16).** The billboard used to be depth-tested at its centre's
     plane, so a ball on the skin lost its lower half to the scalp and read as a half-moon. The fragment
     shader now offsets the world point towards the eye by `z · radiusMm` (the hemisphere's own `z`) and
     writes that depth, so a ball sunk 2 mm into the skin still shows its cap above it, where the flat
     billboard was under the skin everywhere. `dot` keeps `gl_FragCoord.z`.
   * **`disc`, `eeg-electrode` and `stim-electrode` are solids (2026-12-16)** — one instanced draw per layer of
     a profile of revolution built once in code (`derived/electrode.ts`, 32 sides): foot at the point's
     *seat*, axis along its normal, scaled by `radiusMm`, with a skirt `0.15 R` below the skin so a seat a
     fraction of a millimetre off never shows a gap. Per-vertex tone picks the point's colour (× 0.82 so a
     lit cap never clips to white), a darker shade of it, a dark ring, or the housing grey `(0.17, 0.172,
     0.19)` with a rim term so a black foot still has a silhouette. Headlight shading. Proportions: `disc`
     0.16 R with a bevel; `eeg-electrode` a flared foot, a 0.97 R cap with a stepped rim and a dark ring
     round a flat coloured centre, 1.2 R high, so 10 mm across and 6 mm tall at `radiusMm` 5; `stim-electrode` a 0.35 R housing ring of inner radius 0.86 R
     round a 0.055 R dome. The underside carries the colour too (the point's colour inside 0.86 R, the
     housing out to R; `disc` the colour to its edge), because through a see-through head it is all one
     sees. A shape this build does not know draws as a `sphere`.
   * **Where each is drawn (2026-12-16).** The solids are drawn **before** the mesh pass (`DerivedPass.runSolids`,
     opaque state, then `passes/mesh.ts`), so a translucent surface in front of an electrode blends over
     it with its own opacity: an electrode behind a 0.3 cortex is `0.3·cortex + 0.7·electrode`, and at
     1.0 it is gone. Being opaque and depth-tested, their place among the pass-1 draws does not change a
     pixel. `sphere` and `dot` stay where they were, in the derived pass after the translucent sheets, so a
     contact inside a glass brain stays readable: a marker is a location to find, an electrode is an
     object in the scene. A solid's layer opacity is unchanged: pass 1 does not blend, before or after. In
     a 3D pane the ring, hover and click are at the middle of the drawn solid (foot + axis × half its
     height), and a name moves by (foot − position) when it comes from the points' names or from labels
     paired one to one with the points; unpaired labels stay where the file put them.
   * **A solid in a 2D pane is its cut (2026-12-16).** The same seat and axis as in 3D, and the same profile:
     one quad per point on the plane (`shaders/solids.ts` `SOLIDS_SLICE_*`), round the cut of the solid's
     bounding sphere about its middle (`solidBound`, the foot's rim at the skin), and the fragment's (radius,
     height) about the axis tested even-odd against the profile, so the slice and the 3D mesh cannot disagree.
     Nothing below the skin: the skirt is for the 3D seam. Flat: the housing grey `(0.17, 0.172, 0.19)` where
     `SOLID_HOUSING` says (the EEG electrode below 0.5 R, the stimulation electrode outside 0.86 R), the
     point's colour elsewhere; a one-CSS-pixel edge of at most 0.08 R, dark round the colour and in the colour × 0.8 round the
     housing, so a foot shows on the black outside a head. A point whose bounding sphere the plane misses is
     culled, or with `offPlaneOpacity` drawn as that sphere's full disc at that alpha. The ring, the hit test
     and the name slab use that sphere (`sliceStandIn`), and the names move to its middle.
   * **The seat (2026-12-16).** Per point and per open mesh with triangles, shown or hidden, in its own
     frame: §6.3 `seat_points` (reach 10 mm, patch `max(5 mm, radiusMm)`), outward by the tag's winding
     vote. The two electrodes ask for the outermost tag (`outermost`), so a point a few millimetres inside
     the scalp still stands on it and not on the skull; `disc` takes the nearest surface, so a disc on a
     cortex stays there. Across meshes the choice is per point, each only within reach: for the two
     electrodes first a mesh that at least half of the layer's points already lie on (0.5 mm), so a net
     stays on its own head with a larger one open; then the outermost mesh, whose world box holds every
     other's to 1 mm; then, and for `disc` at once, the nearest. A mesh that failed takes no part. A point
     out of every reach keeps its place and faces away from the points' centroid. `points[].normal`
     overrides the seat's normal unless its length is 0.
     The store asks again only when what the seat depends on changed — the meshes and their transforms,
     the positions, the patch radii, the outermost flag — never for a colour, name, value, id or label.
     While an answer is on its way an unmoved point keeps its seat whatever happened to the others, a
     moved point (same id, or same index when neither has one) stands at its new place with its old
     normal, and a new point takes the fallback. The request is tracked, so idle and `--job` wait for it.
     The engine's default shape for a `.geo` net is `sphere`, so a job or a scene without a shape keeps
     its balls; the app's opening look for a net a person opens is `eeg-electrode` at 5 mm.
2. **Transparent, scene-wide, two phases:**
   * **2a — back faces:** `cullFace(FRONT)`, depth test on, depth write off; objects sorted back-to-front by
     the depth of their **far** extent.
   * **2b — front faces:** `cullFace(BACK)`, depth test on, depth write off; objects sorted back-to-front by
     the depth of their **near** extent.
   * Translucent **isosurfaces** (`passes/derived.ts`, which runs after the mesh pass) take 2a then 2b as
     well (two-sided surfaces use the depth selection below), unsorted among themselves — a `SurfacePayload` carries no bounds, and the per-region surfaces of
     one label volume share a box anyway. A `cull` surface has no back sheet and joins 2b only.

   **Resolve sheets before blending** (2026-09-04). Closed outward-oriented shells retain the
   facing split above, but only the nearest sheet within each facing group contributes. Open or
   `faceMode:'both'` surfaces cannot rely on outward winding: they instead resolve the nearest two
   depth layers per tag (or isosurface) with culling disabled, blend the second in 2a and the nearest
   in 2b, after the closed-shell split. Far/near tag-bound sorting remains as above.

   A reusable depth24 texture holds the nearest sheet; a second holds the next distinct depth for
   two-sided surfaces. The same shader performs each prepass and colour draw, including clipping
   and zero-alpha discard. Colour fragments must match the resolved depth within one depth24 step.
   Separate attachments preserve scene depth and canvas antialiasing. Opaque rendering, smooth
   normals and explicit edge controls are unchanged; no CPU geometry or triangle sorting is added.
   This remains a bounded two-sheet approximation: deeper folds are omitted, and intersecting tags
   still use object sorting. Full scene-wide multilayer transparency remains future work.

   Cut caps are drawn **in the same pass as their owning layer, with that layer's opacity**; in the
   transparent pass a cap is a single sheet — `CULL_FACE` disabled, sorted by the clip plane's depth at the
   object centre. *Invariant:* a cap must exist wherever the clip discards geometry.

   **Volume raycast** (2026-12-12, §7.3.1), 3D panes only: after pass 2 and before pass 3, one full-pane
   draw per raycast layer in layer order, `SRC_ALPHA, ONE_MINUS_SRC_ALPHA` over everything drawn so far,
   depth test off (`render/passes/raycast.ts`, in `GL_STATE.blend2d`). Pass 3 therefore draws the crosshair
   and the chrome over it. Before its draws the pass blits the pane's depth into a single-sample
   `DEPTH24_STENCIL8` texture (§7.0.4's MS→SS depth blit; Chromium backs a `stencil: false` canvas with
   packed depth-stencil, and a `DEPTH_COMPONENT24` target fails the blit on SwiftShader and ANGLE/Metal),
   and every ray ends at the world point that depth unprojects to — so an opaque mesh, slice plane, electrode
   or isosurface inside the volume hides what is behind it, for MIP and composite alike. Pass 2 writes no
   depth, so the copy is pass 1's opaque work only. **Stated limits:** a **translucent** mesh or surface is
   drawn before the raycast and does not write depth, so the volume composites **over** it even where the
   mesh is in front — the raycast is not interleaved with pass 2's sorted geometry, and pass 1/2 are not
   split for it; and two raycast volumes composite in layer order, not by depth. The raycast is pickable
   (2026-12-12, §7.3.1's **Pick**; until then a click went through it to whatever geometry was under it).

3. **Overlay** — crosshair, cut-plane gizmo, contours on slices, glyph labels, a points layer's 3D text
   labels, measurements, annotations, orientation letters, corner info, RAD/NEU badge, colour bars, scale
   bar, orientation cube. **All clip distances disabled** in this pass, or the gizmo gets clipped by the
   plane it manipulates. Every colour in this pass comes from `DrawInput.theme` (an `OverlayTheme`), not from
   a constant; the **halo inverts** with the theme rather than shifting, because its job is contrast against
   anatomy. The field is optional and absent means `DEFAULT_OVERLAY_THEME`, so §11's goldens do not move.
   * **Measurements** are drawn in **every pane that contains their points**, and "contains" differs by pane
     kind: a 3D pane contains any point in front of its eye, a 2D pane only points within `MEASURE_SLAB_MM`
     (0.5 mm) of its plane — a segment whose far end is 40 mm away would put a line across an image it has
     nothing to do with. Both kinds project through the pane's **own** view-projection. The segment is
     screen-space quad expansion at a constant width (§7.0.6), every endpoint carries a marker, and the label
     is the mm/degree value in the pass-3 bitmap font — hence `MM` and `DEG`, the only spellings its
     `A-Z 0-9 .,:-+/()` alphabet has. A segment's label is lifted off its midpoint; an **angle's** is pushed
     out along the **bisector**, the direction furthest from both arms, because a label lifted straight up
     from a vertex whose arm also goes straight up is drawn over that arm.
   * **Marks** (2026-12-12) follow the measurements' rule — every mark in the 3D pane, and in a 2D pane only
     those drawn on that pane's plane (normals parallel and every point within `MEASURE_SLAB_MM`) — and the
     same quad segments. An arrow has a filled head and its label off the tail, away from the head, in the
     user's case (exact text); a pen stroke has square joints; a lasso is closed and labelled with its area
     as `<n> MM^2` at its vertices' mean. Each kind has its own `OverlayTheme` colour (`arrow`, `pen`,
     `lasso`), one default each because the panes are dark in both themes. The font gained `? ! < > = % # '`
     (appended cells, so every older glyph is unchanged).
   * **`PointsLayer.labels`** are *text at a world position* — a Gmsh `T3`, `E001` above the electrode it
     names. There is no 3D-text geometry: the anchor is projected through the pane's own view-projection and
     the string is drawn as flat overlay glyphs with the standard halo. **They are NOT occlusion-tested** —
     §7.2.3's pick target carries element ids, not depth, and is rendered *after* this pass, so hiding one
     would need a `readPixels` stall per pane per frame. What is dropped is what is free: an anchor behind
     the eye or outside the pane, and — in a 2D pane — every anchor further than one point radius from the
     slice, because a 187-electrode net projected whole onto one axial slice is a smear of names belonging to
     slices 80 mm away.
   * **`PointsLayer.labelSource`** (2026-08-30) picks which array that text comes from: `'labels'` —
     absent, and every layer written before the field — is the `labels` array above; `'names'` draws
     `points[].name` at each point's **own** position, dropping the points that have no name. One
     resolver, `pointLabelAnchors`, so the pass has no branch inside its loop and §11 can assert
     which strings a layer emits with no GL context. **The slab rule does not follow the ghost**: a
     layer with `offPlaneOpacity > 0` draws its off-slice discs and still drops every label further
     than `max(radiusMm, 1 mm)` from the plane. The two 2D rules diverge deliberately — a disc at
     0.6 alpha is a legible hint of where the shaft goes, and a whole shaft's worth of names on one
     slice is the smear this bullet's slab exists to prevent.
   * **`PointsLayer.labelColorSource`** (2026-08-30) picks *whose* colour that text is drawn in:
     `'layer'` — absent, and every layer written before the field — is `labelColor ?? color` for
     every label; `'points'` draws each name in its own point's `color`, which is the colour
     `packPoints` gives that point's disc, so a marker and its name cannot end up different colours.
     It applies to `labelSource: 'names'` alone: a `labels` entry is free-standing `T3` text with no
     point behind it. The layer's `opacity` fades whichever colour won, applied once in
     `drawPointLabels` rather than pre-multiplied into one of the two by the caller.
   * **Point selection and hover rings** (§13's point editing, 2026-08-30). `DrawInput.pointSelection`
     and `pointHot` name a points layer and an **array index**; the pass draws a ring around that
     point in `OverlayTheme.select` — a new theme field, engine default only, so no app token work
     and no golden moves — at the **drawn disc's radius plus 2 px**, the selection's 2 px wide and
     the hover's 1. The radius comes from `discRadiusPx`, which restates the vertex shader's rule on
     the CPU (cross-section, `dot` pixels, ghost's full radius) and returns `null` for a point the
     pane culls: **a ring is only ever drawn where the disc is**, because a ring around something
     invisible claims the tool has selected something the user cannot see. A stale index or a hidden
     layer draws nothing rather than being clamped — a ring around the *wrong* contact is worse than
     no ring, and after a delete the two are one array replacement apart. A hover ring that names the
     selected point is dropped, so the user never sees two concentric circles a pixel apart. In a 3D
     pane the radius is measured the way the billboard is built: the projected distance from the
     centre to a point `radiusMm` along the camera's right, off `viewProj`'s rows.
   * The **scale bar** (2D panes) and the **orientation cube** (3D panes) both take the pane's
     **bottom-right** corner, which they can never contend for. The bar's length is snapped to
     `1 / 2 / 5 / 10 / 20 / 50 / 100 mm` so it lands in 60…160 px, and the **drawn length is exactly
     `mm / mmPerPx`**, which §11 asserts off the framebuffer at two zooms: a bar is a promise about a
     distance, so it is measured, never eyeballed. The cube is drawn with its **own orthographic
     projection** of a unit cube — never the pane's view-projection, or it would change size with the dolly
     and be clipped by the near plane — at `half/√3` per unit, so no rotation can push a corner out of its
     box. `cubeFaces` produces the picture *and* the hit test; a click goes through `Engine.cameraPreset`, so
     the cube and §7.5's `1..6` keys cannot diverge.
4. **Pick (on demand)** — §7.2.3.

**Frame pump:**

* `requestRender(viewId?)` sets a dirty bit; it **never** renders synchronously. One `requestAnimationFrame`
  callback per engine drains all dirty bits and renders each dirty view **at most once**. Chromium coalesces
  `pointermove`/`wheel` to one dispatch per frame, but discrete events and — the real hazard — **worker
  `message` and IPC callbacks are ordinary tasks and never frame-aligned**, so latest-wins results would
  otherwise each drive an off-vsync render mid-gesture. Worker results mutate scene state and call
  `requestRender()`; they never draw.
* **Budget is stated per cadence:** ≤ 8 ms at 60 Hz, ≤ 5 ms at 120 Hz. On a ProMotion display Chrome drives
  rAF at 120 Hz; the pump skips alternate vsyncs when the last full-quality frame exceeded ~6 ms.
* **`interacting` state** lives on the engine (not in React): entered on pointerdown / wheel / key-repeat /
  gizmo drag, left `settleMs` (default 120 ms) after the last input. Leaving it triggers exactly one
  full-quality re-render.
  **Forbidden in the fallback set: any knob that changes displayed *values* rather than displayed
  *resolution*.** `interpolation` is a reading, not a rendering setting. **Nor is a display feature the user
  switched on** — element edges are the worked example, and `QualityLevel` has no `edges` field for exactly
  the reason it has no `interpolation` one. A level may never change `MeshLayer.label` emphasis, nor the
  *geometry variant* a layer requested — a drag that swapped the de-indexed surface for the indexed one
  would re-upload mid-gesture and re-shade every fragment, which is a different picture rather than a
  cheaper one.
  **Which knobs are live** — because a level nothing reads is a status bar announcing a degradation that
  never happened:

  | Knob | State |
  |---|---|
  | `dprScale` | live, and 1 at **every** level, so it never changes anything: the host owns `canvas.width/height` (§8) |
  | `msaa` | not yet — `antialias` is a *context* attribute; changing it per frame needs §7.0.7's accumulation target |
  | `capDecimation` | not yet — needs `plane_cut` to emit fewer cap triangles |

  No knob is live today, so `interacting` is currently a *gesture in flight* and not a degradation, and §8's
  status bar says so in those words.
* **Automatic degradation:** when the median full-quality frame over the last 30 frames exceeds the budget,
  drop one `QualityLevel` and **surface it in the status bar**. Never degrade silently.
* **Main-thread budget rule:** no single main-thread call may exceed `frameBudget / 2` while interacting.
  This is what forces the chunked texture upload in §7.3 and the async cap path in §6.3.
* **`whenSettled()`** resolves after `interacting` has cleared, all pending worker requests for visible
  layers have landed, any accumulation has converged, and one full-quality frame has completed. Every golden
  screenshot and every `screenshot()` call awaits it and renders at full quality regardless of the current
  `QualityLevel`. Without this the adaptive pump makes every golden test racy.

**Depth:**

* Standard OpenGL NDC (−1..1). **`EXT_clip_control` is not used and reverse-Z is not used.** Measured on
  ANGLE/Metal with a 24-bit buffer at near = 1 / far = 2000: 0.02 mm of separation resolves 100 % of pixels —
  three orders finer than any geometry here — while reverse-Z + `ZERO_TO_ONE` turns the coplanar
  slice-layer case from 4.4 % dropout into 98.9 %.
* The 3D camera fits `near = max(1 mm, fitRadius/1000)` and `far = fitRadius × 8`; never a fixed
  sub-millimetre near plane (0.01 mm breaks ordering even at 0.1 mm separation).

### 7.2.3 Pick pass

* Target: **two single-sample `R32UI` colour attachments** (`COLOR_ATTACHMENT0` = id, `COLOR_ATTACHMENT1` =
  depth-as-uint) + a `DEPTH_COMPONENT24` renderbuffer, sized to the *same* device-pixel dimensions as the
  colour target so ids are 1:1 with displayed pixels. `clearBufferuiv([0,0,0,0])`;
  `readPixels(RED_INTEGER, UNSIGNED_INT)` returns the exact value; 1×1 sync readback is 0.031 ms — no PBO
  needed. `RED_INTEGER`/`UNSIGNED_INT` is the *implementation-defined* read format
  (`IMPLEMENTATION_COLOR_READ_FORMAT`) — read the enum, do not hardcode. Two R32UI attachments are 37.3 MB at
  2880×1620 against 74.6 MB for the rejected single `RGBA32UI`.
* Payload: `id = (layerIndex + 1) << 25 | kindBit << 24 | (gmshElementNumber & 0x00FFFFFF)`.
  **0 means miss** — hence the zero clear. `kindBit` is 0 for a triangle and 1 for a tet (cut caps), which is
  what sources `PickResult.elementKind`; `'slice'` comes from the layer's kind. Layer index gets 7 bits.
  The element field is a **Gmsh element number**, not an internal index, and Gmsh numbers a mesh's tris
  **and** tets in one sequence, so the budget is the combined count — `ernie-seeg.msh` reaches 15,787,627,
  i.e. 94 % of the 16,777,215 cap. A mesh whose largest element number exceeds the cap falls back to per-tag
  pick ids and reports the tag only; that is the trigger, never a tet count.
* **Depth is read from a second colour attachment, never from the depth attachment.** WebGL2 restricts
  `readPixels` to RGBA / RGBA_INTEGER and the implementation-defined format; `DEPTH_COMPONENT` is not a legal
  read format. `COLOR_ATTACHMENT1` is written as `floatBitsToUint(gl_FragCoord.z)`. The engine keeps the
  `viewProj` used by the pick draw and unprojects with it:
  `world = inverse(viewProj) · (2(px+0.5)/w − 1, 2(py+0.5)/h − 1, 2z − 1, 1)`. At near = 1 mm, far = 1000 mm,
  z_eye = 500 mm the float32 window-z quantum reconstructs to ~0.008 mm — three orders below the 1 mm voxel,
  so no world-position attachment is needed.
* **Element ids come from a per-vertex `uint` attribute.** WebGL2 has no `gl_PrimitiveID`. Cut caps and
  flat-shaded field geometry are already de-indexed and carry `ownerElm`; indexed tag-surface draws use a
  de-indexed pick-only VAO with `gl_VertexID / 3`.
* The pick pass reproduces **every** discard of the main pass: the up-to-6 clip planes (same enable set),
  §7.3 threshold/label discards, the isolation `BitMask`, and face culling. Otherwise double-click lands on
  geometry the user cannot see.
* Pick only layers with `visible && pickable && opacity >= pickOpacityMin` (default 0.25) **and shown in
  that pane** by its `layerVisibility` (2026-12-12; Phase 1 ignored it, and a Compare pane then answered
  with a layer it hides), depth-tested, nearest wins. Volume slice quads participate (`elementKind: 'slice'`, `elementId` = plane index) —
  clicking a slice plane in the 3D view is the primary Freeview gesture.
* **Isosurfaces participate** (2026-12-11; until then they were kept out because they have no element to
  name). A click on the surface a volume shows in 3D must move the cursor there, and "nothing to name" is
  answered by naming nothing: `elementId` is 0 and `elementKind` is `'tri'`. A standalone `iso` layer picks
  under its own index when `pickable`; a volume's `iso3d` surfaces pick under the **volume layer's** index,
  with `kindBit` 1 so a hit tells the surface from that volume's slice quad (kindBit 0), and follow the volume
  layer's `pickable`. The opacity test is on the surface's own opacity (layer × `iso3d.opacity` × region). The
  draw reproduces the main pass's: world-space positions, no clip, culled only for `faceMode: 'cull'`
  (`render/passes/pick.ts`'s `#drawIso`, `MESH_PICK_VS` with `TVX_NO_OWNER`).
* **Volume raycasts participate** (2026-12-12) after the GPU pass, on the CPU (§7.3.1's **Pick**): a hit
  nearer than the GPU's, or on a pixel the GPU missed, answers as the volume layer with `elementKind:
  'volume'`.
* **2D views use no GPU pick**: cursor = pointer ray ∩ that view's derived slice plane, on the CPU.
* Cost: `gl.scissor` a 9×9 rect around the pointer with the *unmodified* projection, then a 9×9 `readPixels`;
  resolve by taking the nearest non-zero id within a 3–5 px radius. The sync stall is on demand and outside
  the §9 frame budget. The pick target is cached and invalidated on camera/scene change.

### 7.3 Volume slice shader

**Slice geometry is owned by the plane, not by any volume.** For each slice plane the engine builds exactly
one quad in the `(right, up)` basis, centred on the cursor's projection and sized to the **scene**
bounding-sphere radius; every volume layer on that plane is drawn from that same VAO through the same vertex
shader, with per-volume extent handled in the fragment shader. Two coplanar quads with different vertex data
do **not** produce identical interpolated depth — measured 1.6 %–11.8 % overlay-pixel dropout on ANGLE/Metal
at scene scale — so identical geometry is the correctness mechanism, not an optimisation. All slice vertex
shaders declare `invariant gl_Position;`.

* **2D views:** `DEPTH_TEST` disabled for the whole slice-layer pass; compositing order is layer order
  (bottom→top) with `SRC_ALPHA, ONE_MINUS_SRC_ALPHA` — **across kinds**: a mesh layer's 2D fill is one
  more sheet in that order, interleaved with the volume slices by `render/renderer.ts`, so the layer the
  panel shows on top is on top of the picture. Contours and points sit above every sheet (§7.4).
* **3D views (`showIn3D`):** `DEPTH_TEST` on, `depthFunc(LEQUAL)`, `depthMask(true)` for every slice layer of
  that plane. Shared geometry + shared vertex shader ⇒ bit-identical depth ⇒ LEQUAL passes for all layers.
  **Do not use a separate full-plane depth prepass** — it would occlude meshes behind the plane where no
  volume layer draws. Additionally discard fragments outside the owning layer's world AABB so `showIn3D`
  planes terminate at the data.
* **One draw per (layer, plane).** There is no single-pass N-layer shader: ESSL 3.00 forbids indexing a
  sampler array with anything but a constant expression; layers need heterogeneous sampler types (`sampler3D`
  scalars vs `usampler3D` labels) and per-layer filtering; `MAX_TEXTURE_IMAGE_UNITS = 16` caps single-pass at
  ~14 layers; and perf is a wash (3 layers: 1.10 ms single-pass vs 1.04 ms three draws).
* Fragment: `voxel = inverseAffine · world`, `texcoord = (voxel + 0.5)/dims`; `sampler3D` (trilinear) for
  scalars, `usampler3D` (nearest) for labels; `v = raw·scale + offset`; window/threshold/colormap through a
  256×1 RGBA8 LUT (512×1 signed when `scale.negative === 'separate'`); `discard` outside `[0,1]³`, outside
  `visibleLabels`, and below threshold; symmetric thresholds compare `|v|`. The threshold ramp uses
  `Threshold.softEdge`, §4.2's definition verbatim, so
  `alpha = smoothstep(lo, lo + softEdge*(hi-lo), v)` on the low edge and its mirror on the high edge — a
  fraction of the scalar range, not a count of histogram bins.
* **`clearBackground`** (2026-11-02, Freeview's *Clear background*): a scalar fragment whose decoded `v` is
  `<= uClearBelow` is discarded **before** the threshold gate, so the pane background shows through and the
  pick pass (same body) cannot land on it. `uClearBelow` is the cut-off — `value`, else
  `backgroundLevel(stats)`: the low plateau `p5` when `p1 === p5`, else `min`, plus one fine-histogram bin
  `(max − min)/65536` because a float-path percentile is its bin's lower edge — plus the payload's slack:
  half a code on R8/R16, `|cut|·2⁻¹⁰` on R16F, `|cut|·2⁻²²` on R32F. Off, absent, labels and tensors send
  `−1e30`. `defaultVolumeLayer` seeds `{ enabled: true }` exactly when `hasBackgroundFill` (a non-label,
  non-RGB, non-constant volume with `p1 === p5`): ernie's `T1.nii.gz` (minimum −41.8 from 0.1 % ringing,
  50 % exactly 0) qualifies; a z-map or a ramp does not.
* **Label outlines — normative formula.** Let `duv = (inverseAffine · dFdx(worldPos)) / dims` and
  `dvv = (inverseAffine · dFdy(worldPos)) / dims` (the texture-space extent of one screen pixel). Sample the
  label at `texcoord ± 0.5 · outlineWidthPx · duv` and `± 0.5 · outlineWidthPx · dvv`, clamped to `[0,1]³`;
  a fragment whose centre label differs from any tap is outline. The drawn band is then `outlineWidthPx`
  wide — the `0.5` is because both sides of the boundary are flagged. **4 taps. Do not re-derive the step
  from voxel size.**
  The step is screen-relative on purpose: it keeps the outline a constant screen width at any zoom and stays
  correct on `showIn3D` planes under perspective. Simulated across 0.05 → 10 mm/px, **0 of 12,663 / 38,744 /
  46,602 / 19,332 / 7,099 / 1,706 / 554 fill-boundary pixels were uncovered**. The voxel-space step yields a
  **12.87 px** band at 0.05 mm/px — a 13× regression — and cannot recover a distance from 4 binary taps
  anyway. 8 taps buy nothing: 2.00 px axis-aligned / 2.69 px at 45° with 4 taps vs 2.00 / 2.76 with 8, at
  12 % more slice-composite cost.
* **Label texture path:** labels upload as a **dense index remap** (cap 65535) in R8UI/R16UI with an
  `N×1 RGBA8` palette, `usampler3D`, NEAREST forced. Outline detection compares dense indices; the info panel
  maps back to the original id.
* **Upload:** `texStorage3D` + per-z-slab `texSubImage3D` (slabs ≤ 32 MB, yielding between slabs) for any
  texture over ~64 MB, which also renders progressively. This is a load-time hitch, not an interactive one,
  so **do not build a per-frame upload budget scheduler**. The justification for the format ladder is
  filterability and VRAM, not upload milliseconds.

**Tensor slices (2026-09-19).** Absent `VolumeLayer.tensor` reproduces the scalar renderer. Explicit
`tensor` selects §6.1's packed worker texture; no eigensolver or vertex expansion runs on the UI thread.
Tensor keys include dataset, component order, basis and spacing; scalar frame keys are unchanged.
The nearest glyph grid point is projected onto the slice. Its ellipsoid silhouette is the minimum of
the inverse-shape quadratic along the plane normal, with maximum radius 0.42 times the grid's minimum
world spacing. Colour is absolute principal direction in world RAS (red L/R, green A/P, blue S/I);
isotropic tensors use neutral grey. A square-root radial shade reveals the silhouette. Min FA controls
visibility, and picking runs the identical silhouette/FA discard. The 3D pane displays these same slice
planes, not a free-standing glyph cloud. Tensor mode suppresses scalar colour bars, windowing and
scalar isosurfaces, retaining those settings for a return to scalar mode. Probe fields show all six
physical tensor components. Layer settings serialize with the scene. Six-frame files never opt in
implicitly, even when a SYMMATRIX header provides an order hint: a volume count is not a tensor intent.
The engine does say when the chosen order is probably wrong (2026-12-17): if at least 16 sampled tensors
are non-zero and fewer than half of them are positive definite, it emits a `TENSOR` error naming the
order each producer writes (FSL `dtifit` and SimNIBS, MRtrix3 `dwi2tensor`, NIfTI SYMMATRIX). It never
switches the order itself.

**Thick slab (2026-12-12, §4.4's `slab`).** A third variant key of the slice program, `SLAB`, replaces the
scalar decode with `SLAB_DECODE` (`shaders/chunks/slab.ts`); without it the preprocessed source is the
plain slice, token for token, so no golden moves. `render/passes/slab.ts` decides everything on the CPU from
the plane's own normal `n` (the 2D pane's view, or the `showIn3D` plane): the voxel size along it is
`1 / |M⁻¹ n|`, the outer two taps sit exactly at ±`thicknessMm`/2, and `taps = ceil(thickness / voxel) + 1`,
so neighbouring taps are never more than a voxel apart and an oblique plane needs nothing special. A slab
under one voxel is a single tap at the plane, the plain slice. **The cap is `SLAB_MAX_TAPS` = 64 taps**; a
thicker slab is clamped to 63 voxels along the normal, and §8's field stops there. 64 was measured against
§9.1 row 25; 128 costs 1.4× as much on the same bench. Each tap is decoded by the ladder's own multiply
(`textureLod` level 0, since the loop is non-uniform control flow) and projected before the LUT, so every
§6.1 row works unchanged; a tap outside `[0,1]³` is **skipped**, not read as zero or clamped to the edge.
The pick program runs the same body (§7.2.3), so a pixel the slab draws is pickable and one it gates out is
not, in 2D and 3D alike. Pinned by `slab.test.ts` (taps, clamp, voxel along an oblique normal) and
`slice-slab.spec.ts` (`vol_slab.nii.gz`, a z-ramp with one bright voxel: max / min / mean at z0 ± T/2 and z0,
the voxel found inside the slab and not outside, skipped edge taps, under-a-voxel equals the plain slice,
an oblique normal, pick, `showIn3D`, on R16 / R32F / R8, plus the `slice-slab-mip` golden).

### 7.3.1 Volume raycast (2026-12-12)

**One full-pane triangle per raycast layer; each fragment builds its own ray.** The ray runs from the near
plane to the far plane through `inverse(viewProj)` at the pixel centre, so the orthographic and perspective
cameras, and an eye inside the volume, are one path with no box geometry to cull or wind. The ray is clipped
to the volume's box in **texture space** (`tc = (inverseAffine · world + 0.5) / dims`, the slab test against
`[0,1]³`): an affine maps a segment to a segment with the same parameter, so an oblique or mirrored affine
needs nothing else, and the box is the voxel-centre lattice padded by half a voxel — the same extent §7.3's
slice discards outside of. Box geometry with back-face culling was rejected because the visible face set
flips with the affine's handedness and the eye can be inside the box.

* **Step:** half the smallest voxel edge, in mm (`render/raycast-math.ts#raycastStepMm`), the segment split
  into `n = ceil(length / step)` equal steps sampled at their midpoints; **`n ≤ RAYCAST_MAX_STEPS` = 1024**,
  past which the step grows. 1024 covers a 256³ volume's diagonal (887 half-voxel steps).
* **Values are the slice's.** The program declares §7.3's uniforms and `bindSliceSampling` sets them, so
  the texture, its filter (`interpolation`, vetoed by `filterable` per §7.1's invariant), `LADDER_DECODE`,
  `clearBackground`, the `Threshold` gate and the LUT are the slice's own. The gate is `VALUE_GATE` with each
  `discard` turned into `return false`, one source for both.
* **MIP:** the largest decoded value among the samples the gate passes (so a `hide` threshold bounds the
  maximum, and a voxel the slice would clear never wins), then `LUT(max)`; the fragment is that colour at
  `lut.a · gateAlpha · layer.opacity`, and is discarded when no sample passed. A ray in a signed volume
  projects the largest value, not the largest magnitude.
* **Composite** (2026-12-12): front to back, premultiplied. Each sample the gate passes contributes
  `α = (1 − (1 − ramp(v))^Δ) · lut.a · gateAlpha` with `Δ` the step in mm and `ramp` §4.4's `opacity`, so
  `L` mm of material at the ramp's top has `α = 1 − (1 − max)^L = 1 − exp(−σL)`, `σ = −ln(1 − max)`,
  whatever the step (`render/raycast-math.ts#rampOpacity`, `#stepAlpha`). `C += (1 − A) α · LUT(v)`,
  `A += (1 − A) α`; the loop stops at `A ≥ 0.99`. The fragment is `(C / A, A · layer.opacity)` through the
  same `SRC_ALPHA` blend, i.e. `C + background · (1 − A)` at full layer opacity. Discarded when `A = 0`.
  Lighting is not applied: colour is the LUT's, unshaded.
* **Depth:** `t1 = min(t1, t_depth)`, `t_depth` the stored depth unprojected through `inverse(viewProj)` and
  projected onto the ray (§7.2's depth copy). At the far plane `t_depth = 1`, so an empty pane changes
  nothing.
* **Orbit:** no reduced-resolution path. At a 1536² pane on an M2 Max a composite of a 256×256×208 volume
  costs ~6 ms (§9.1 row 24), inside the 8 ms budget at full resolution, so a second render target and its
  upsample are not paid for.
* Scalar, non-RGB, non-tensor volumes only; the label path's integer texture never reaches this program.
* The CPU statement of the ray set-up is `render/raycast-math.ts#rayThroughBox`; the shader is its
  transliteration, and `test/e2e/volume-raycast.spec.ts` is what pins the GLSL.
* **Pick** (2026-12-12): a click on a raycast lands on the point the picture shows, through the same
  `pick` as geometry (§7.2.3), with `elementKind: 'volume'` and `elementId` 0. The clicked pixel's ray is
  marched **on the CPU** over `VolumeDataset.data` (§4.3 keeps it on the UI thread for probes; one ray of at
  most `RAYCAST_MAX_STEPS` samples is a probe, not geometry), with this section's step count, the slice's gate
  (`render/raycast-math.ts#applyGate`, `VALUE_GATE`'s statement) and LUT alpha, the render's own window and
  ramp, and the texture's filter and edge clamp (`render/raycast-pick.ts`). **MIP** lands on the first step
  holding the maximum — the sample the shader keeps. **Composite** lands on the first step at which the
  accumulated opacity reaches **half of what the whole ray accumulates** (stopping at 0.99 as the shader does):
  the depth at which the pixel's colour is half formed, which is on an opaque boundary for a dense ramp and
  inside a haze for a thin one. A pixel whose drawn alpha (`A` or `lut.a · gateAlpha`, times layer opacity)
  is below `pickOpacityMin` picks nothing. **Depth:** the GPU pick runs first; its hit's point projected on
  the ray ends the march, as opaque depth ends the picture's ray, so a pickable surface or mesh in front wins
  and a render in front of it wins. Raycast layers follow §7.2.3's `visible && pickable && opacity ≥
  pickOpacityMin` and the pane's `layerVisibility`; nearest wins between them. **Stated limit:** geometry
  the GPU pick does not draw — a layer with `pickable: false`, a points layer — does not end the march,
  although it ends the picture's ray; a click there reaches the render behind it, as it reaches geometry
  behind such a layer today. Pinned by `render/raycast-pick.test.ts` and `test/e2e/volume-raycast-pick.spec.ts`.

### 7.4 Mesh shaders

* **Two geometry variants per mesh layer, both built in the worker:**
  * **indexed (default, always built):** one shared vertex buffer — `position`, smooth `normal`, optional
    per-node `scalar` — plus one index buffer, drawn as one sub-range per tag with the tag colour as a
    **uniform**. Covers `colorMode: 'tag' | 'solid'` and `field.source === 'node'`. `tagStyle[tag].visible`
    becomes skipping a sub-draw (free).
    **There is no per-vertex `tag` attribute**: 1,048,599 of ernie's 1,177,213 interface faces are shared
    between two tissue tags, so a per-vertex tag is ill-defined on shared nodes.
  * **de-indexed (lazy, cached):** built in the worker on first use of `field.source === 'elm'`,
    `edges.surface`, or `colorMode: 'label'`. Attributes are **`position` + `normal` + `corner` (1 byte)**
    only, drawn with `drawArrays`; barycentric comes from `corner`, the per-face scalar from
    `texelFetch(elmFieldTex, …)` at `gl_VertexID / 3`, and the label id likewise. Switching which field or
    component is displayed is a **texture swap**, always free.
    Rejected shortcuts, so nobody re-litigates: duplicating only the provoking vertex (ES flat shading is
    last-vertex with no `glProvokingVertex`, and ANGLE has shipped provoking-vertex bugs), and a separate
    `GL_LINES` wireframe (line width is clamped to 1 px, §7.0.6).
  * Cache key `(dataset, maskId, generation, clip state)`. Isolation or clip changes invalidate both variants.
  * **UX consequence (§8):** the first toggle of `edges.surface`, the first switch to an element field, and
    the first `colorMode:'label'` on a given mask are **async loads with a progress state**, not instant
    checkboxes. They are free thereafter.
* **Clipping:** up to 6 world-space planes. Primary path is hardware `gl_ClipDistance` via
  `WEBGL_clip_cull_distance`; the `vec4`-uniform + `discard` shader is a **compile-time-selected fallback**.
  Both paths must be pixel-identical under the same goldens (`EngineOptions.forceDiscardClip` / env
  `TETRAVOX_FORCE_DISCARD_CLIP=1` is a Playwright axis, §11).
  * Sign convention is byte-for-byte §6.0's `Plane`: `gl_ClipDistance[i] = dot(plane.normal, worldPos) +
    plane.offset`, keep `>= 0`. No negation, no separate GPU convention.
  * `Program` emits **N variants keyed on the active plane count** N ∈ 0..6. At N = 0: no `#extension`, no
    redeclaration. At N > 0: `#extension GL_ANGLE_clip_cull_distance : require` (`require`, not `enable`, so
    a driver lacking it fails at compile time and trips the fallback rather than rendering unclipped) +
    `out highp float gl_ClipDistance[N];` + N **unrolled constant-index** assignments. Why specialise: on
    ANGLE/Metal each clip distance consumes one **full varying vector** out of `MAX_VARYING_VECTORS = 30`,
    so a blanket `[6]` costs 20 % of the varying budget on every mesh program forever.
  * The GL kit tracks `CLIP_DISTANCE0_WEBGL + i` as render state — it is global and survives `useProgram`.
    Reset **per pass**: opaque and transparent mesh draws enable exactly that layer's active planes; the pick
    pass enables the same set; the overlay pass disables all.
  * **Cap rule (this is the one that breaks the product):** when drawing the cap geometry generated by plane
    *i*, **disable `CLIP_DISTANCE(i)` for that draw** while leaving the others enabled. Cap vertices lie
    exactly on plane *i*; measured on ANGLE/Metal, `gl_ClipDistance == 0.0` keeps the primitive (16384/16384
    px) and `gl_ClipDistance == −1e-7` deletes it entirely (0/16384 px). CPU f32 interpolation vs
    vertex-shader recomputation straddles zero per vertex and drops cap triangles wholesale. The same applies
    to `fillIn2D` cut polygons.
* **Element edges — one mechanism, masked barycentric, for surfaces and caps alike (no extra draw call).**
  Every triangle carries a 3-bit `edgeMask`; bit *i* means "the edge opposite vertex *i* is a real element
  edge". The shader computes `d = bary / fwidth(bary)`, sets `d[i] = 1e9` for cleared bits, and shades
  `1 − smoothstep(w − 0.5, w + 0.5, min(d))` with `w = edgeWidthPx`. Cleared bits are excluded from the
  `min`, so a suppressed edge never contributes and slivers do not flood. Default mask `0b111`; when a whole
  draw is unmasked the attribute array is **disabled** and a constant vertex attribute supplied, so the
  common case costs zero memory. Corner ordinal comes from the 1-byte `corner` attribute expanded in the
  vertex shader — never three floats per vertex. **Cap edges use the same shader.** `Cut.edge_segments` is
  **not** used in the 3D passes — it exists for the 2D overlay.
* **Caps** come from `plane_cut` (exact per-element polygons), drawn with the same material
  (`capColorMode`). A cap vertex's scalar for `colorMode:'field'`: node fields live in a 2D R32F texture, and
  the vertex shader does `texelFetch` + `mix` from the `ivec2` `interpNodes` attribute plus the float
  `interpT`, so changing the displayed field costs zero re-cut. **Cap normals are the (negated) clip-plane
  normal, generated engine-side; `Cut` carries no normal buffer.**
* **Cap upload:** a pre-sized, double-buffered VBO set, written with `bufferSubData` after an orphaning
  `bufferData(null)` — never a fresh sized `bufferData` per frame. Buffers grow by doubling and never shrink
  during a drag. `plane_cut` stays **exact, always**: at ~13 ms there is no coarse-while-held proxy (it would
  add a visible pop on release and a second code path to the feature the product is judged on). Latest-wins
  (§5) is the only drag mechanism.
* **Lighting:** headlight Blinn-Phong with configurable ambient; flat shading optional; two-sided lighting.
* **Surfaces on 2D slices:** `contours` line segments drawn in the overlay pass as instanced screen-space
  quads; tet cut polygons drawn in the opaque pass with tag/field colour when `fillIn2D`.
  A **surface** layer — a triangle-only mesh, `nTets === 0`: GIfTI, FreeSurfer, STL/PLY/OBJ, OFF, `.vtp`, `.geo`
  triangles — is `kind: 'surface'` (2026-09-06, R1/R2) and opens `colorMode: 'solid'` with `solidColor` **and**
  `contourColor` from `SURFACE_CONTOUR_PALETTE` (`scene/defaults.ts`) in load order, first entry Freeview
  yellow, `contoursIn2D: true` and `contourWidthPx: 1.5`. It is drawn by these same passes through
  `scene/surface.ts`'s `meshView` projection (`solid`→`solid`, `overlay`→`field` on a node field,
  `annotation`→`label`, never `fillIn2D`, never caps). A tet mesh's defaults do not move: `fillIn2D: true`,
  width 1, no `contourColor`. Clicking within
  `CONTOUR_PICK_PX` of a drawn contour in a 2D pane makes that layer active (`Engine.contourAtScreen`, a CPU
  nearest-segment test over the same segments the frame drew — the pick pass draws no lines).
* **Winding:** any triangle set rendered with `faceMode:'cull'` or in the transparency phase split passes
  through `orient_surface` first. The engine sets `faceMode:'both'` automatically when
  `orient.openComponents > 0` — which is every tag of ernie, four of whose ten tags `orient_surface` flips.
* **Glyphs** (`GlyphSpec`): one instanced draw of a shared cone+shaft VAO with per-instance
  origin/direction/magnitude, in the opaque pass. No new geometry from WASM. Origins restricted to visible
  tags and, when a cut plane is active and `onCutPlaneOnly`, to origins within `cutSlabMm` of the layer's
  **first enabled clip plane** — the only cut plane a 3D pane has. One template per
  `(shape, headProportion)`, built on first use; `shape: 'line'` is the same template with no head.
  **Length is `GlyphScaling`** (§4.4), and the shader carries the model term for term: `fixed` → `lengthMm`;
  `linear` → `lengthMm·m/R`; `sqrt` → `lengthMm·sqrt(m/R)`; `log` → `lengthMm·log10(m/f)/log10(R/f)` and 0 at
  or below the floor `f`, where `R` is `normalizeTo`'s magnitude. Every mode sends `R` to exactly `lengthMm`,
  which is what makes the overlay **legend line** and the **glyph colour bar** (titled with the scaling) true
  statements rather than labels. `derived/glyph-scale.ts` is the single implementation; the app editor states
  the same sentence from it. **`normalizeTo` defaults to `p99`, not `max`**: on `ernie_TDCS_1_scalar.msh` the
  maximum is 57.79 V/m against a p99 of 3.846, so an electrode-gel outlier normalising the whole brain drew
  every cortical arrow at under 2 % of `lengthMm`.
  **`GlyphSpec.origins` names which of the two origin tables the instance reads, and it is a compile-time
  variant (`TVX_GLYPH_VOLUME`), never a uniform** — the two tables are indexed differently, so a runtime
  branch would cost a texture fetch per instance to decide something constant for the draw.
  * `'surface'` (the default, and what an absent field means) reads the layer's de-indexed
    `SurfacePayload`: instance *g* takes triangle `first + g·stride`, averages its three vertices, and reads
    `ownerElm` for the field row. The **restriction to visible tags is per-instance**, off the same tag-LUT
    alpha R5's hide edits, so a hidden tissue's arrows vanish with its surface.
  * `'volume'` reads §6.5.2's `meshCentroids`: one origin per **tet**, so the interior of a mesh gets glyphs
    at all. Points, not geometry, so "no new geometry from WASM" holds. Here the **restriction to visible
    tags is per-request**: the op's `tags` argument carries the visible **tet** tags (tri tags are excluded —
    `tags` is an allow-list over tet tags, so a tri tag is dead weight at best and, where a mesh numbers a
    tri tag the same as a tet tag, re-admits a tissue the user hid), and `subsample` becomes the op's own
    `stride`. Every tet tag hidden is an **empty request the engine does not make**: an absent `tags` means
    "no filter" to the op, so the draw is skipped instead.

### 7.4.1 Tract lines (2026-11-05)

**GPU layout, 18 bytes per point.** A `vertices` buffer of 8 bytes per point: position as `i16 × 3` at `quantum` mm
about `origin` (0.01 mm, widened only for an extent past ±327 mm), plus the unit tangent as octahedral `i8 × 2`. `streamlineIds`, 4
bytes: the held index, used for picking and the style lookup. `indices`, 4 bytes: LINE_STRIP with **primitive
restart**, always on in WebGL2, `0xFFFFFFFF` between streamlines. `scalar`, 2 bytes, present only in a scalar mode:
`u16` normalised over the field's own range, `65535` = NaN. One scalar is on the GPU at a time and switching one
touches nothing else. Per-streamline style is an `RGBA8` table (rgb group colour, a visibility), 4 bytes per
streamline, rewritten without re-uploading a vertex.

**Colour.** `direction`: `|tangent|` as RGB, so R is L-R, G is A-P, B is S-I, in world axes. `solid`: `solidColor`.
`vertex` and `streamline`: the §7.6 LUT under `scale`, with `threshold` as §7.4's gate; a streamline value is expanded
to its points by the worker, so both are one shader path. `group`: the table's rgb. No lighting and no depth cue: a
pixel is a function of the data alone, which is what lets §11 assert it. A segment touching a NaN point is **neutral
grey** `(128,128,128)` under no threshold; an active threshold hides it, because a missing value passes no test.

**Width.** `lineWidthPx ≤ 1` is one device-pixel-rule `LINE_STRIP`, the only form cheap enough at 10⁷ segments. Above
that, `gl.lineWidth` being a no-op, it is instanced screen-space quads over the same buffers with attribute divisors,
one instance per consecutive point pair, collapsed when the pair's `streamlineIds` differ. No second vertex buffer.

**Passes.** Opaque tracts draw in §7.2 pass 1 after the slices and before `MeshPass`, depth writes on, so an opaque or a
translucent mesh composites correctly around them. `opacity < 1` draws after the derived pass, depth-tested with writes
off, unsorted. In a 2D pane a tracts layer takes its place in §7.3's layer order, depth off, and the plane distance over
`slabMm` is written to clip-space z, so the rasteriser clips to the slab with no `discard` and no extension;
`slabMm: 0` draws nothing. 3D clip planes do not apply in v1.

**Picking.** §7.2.3's payload, with the element field holding the **held** streamline index (at most 16,777,215, far
above the point budget's streamline count) and `kindBit` 0. The id reaches the fragment as a `flat` varying in the pick variant **only**: on
ANGLE/Metal a flat varying on a `LINE_STRIP` measured 103 ms against 7 ms over 8 M points, so the frame's program must not
carry one. A pick is on demand and outside the frame budget (§7.2.3). It reproduces the threshold and the style table's
visibility. `PickResult.elementKind` is `'streamline'`, and `elementId` is that held index; `ProbeRow.streamline` is
the file's index, which survives a budget change. A 2D pane has no GPU pick (§7.2.3): `tractProbe` finds the nearest
visible point within `radiusMm` of the cursor.

### 7.5 Views & interaction

Layouts: `1x1`, `1x3`, `1x3-horizontal`, `2x2`, `3d-only`, `1+3`, `3d+1`, `compare`; `mosaic` is out of scope.

**The app offers combined layouts and direct anatomical views.** The toolbar and `x` cycle offer
`2x2`, `1+3` and `3d-only`, in that order. Separate Sagittal, Coronal and Axial buttons show the named
slice alone (`1x1`), retaining all slice/camera state and the cursor. The selected button is pressed only
while its pane is displayed alone. This supersedes the always-visible 3D catalogue rule (2026-09-04):
explicit single-slice inspection now takes precedence. `3d+1` is no longer offered; saved scenes using it
migrate to `1+3`, as do `1x3` / `1x3-horizontal`. Existing `1x1` scenes retain their selected pane.
The engine's layout kinds remain accepted for automation and backward compatibility.

**Compare is the toolbar's fourth layout and is not in the `x` cycle** (2026-12-12): two independent slice panes
side by side, the left half and the right half of the canvas (§4.5). Zoom, pan, wheel and arrows work per pane as
in any slice pane, against the one shared cursor unless the pane is unlinked (next).

**Every slice pane can be unlinked** (2026-12-12, §4.5), the three canonical ones and the two Compare panes: a
chain toggle in the pane's top-left corner (§8), `k` for the active pane, `Shift+K` to link every pane. An
unlinked pane's click, drag, wheel, arrows and PgUp/PgDn move its own point and nothing else, and its crosshair is
drawn there; a measurement, mark or point-tool placement in it lands on its own plane under the pointer
(`worldAtScreen` asks `paneCursor`). A 3D click moves the shared cursor and pans only linked panes. The 3D pane
has no link: its crosshair and slice planes are the shared cursor's. Linking snaps the pane back. `k` and `K`
are outside §13.5's pool.

Every view has its own camera. 2D cameras are orthographic, pan/zoom only — **orientation comes from the
view's `{normal, up}`**, and in-plane rotation is `up` rotated about `normal` (there is no separate roll:
that would be a second source of truth). 3D camera: orbit (arcball) / pan / dolly, `fit()` to scene bounds,
presets (A/P/L/R/S/I), orthographic toggle.

**Slice stepping, defined once so it needs no rewrite for oblique:**
`step_mm = max over voxel axes a of |dot(normal, A[:,a])|`, where `A` is the 3×3 of the topmost visible
volume layer's affine (this reduces to voxel spacing for canonical views on an axis-aligned volume). Fall
back to `min(spacing)` of any volume, else **1 mm (configurable)** for mesh-only scenes — never
`bboxDiagonal / 256`, which made one wheel notch mean a different distance per file (1.32 mm on `ernie.msh`,
0.53 mm on `lh.central.gii`) for a gesture whose whole purpose is to sweep at a predictable rate. Wheel /
PgUp / PgDn do `cursor += normal · step · k`, then **snap the cursor's along-normal component to the nearest
voxel plane** of that layer to stop drift over repeated steps. Stepping never requires a volume: with a mesh
alone the scene bounds come from the meshes and the wheel sweeps the mesh's cross-section (R4).

**The arrows and PgUp/PgDn are two different steps, and the snap is per direction.** PgUp/PgDn and the wheel
step along the plane **normal**. The **arrows nudge the cursor in the plane**:
`cursor += right · step_right · dx + up · step_up · dy`, where `right`/`up` are
`sliceBasis(view, radiological)` — so pressing → moves the crosshair toward screen-right in either
convention, and one press lands exactly where a one-`step_mm` drag to the right lands. Each axis takes
`step_mm` computed for its own direction and is snapped onto the voxel grid **along that direction alone**,
never by rounding all three voxel indices: rounding drags the cursor sideways to the nearest voxel centre,
which is a movement the user did not ask for. This is `Engine.nudgeCursor` (§4.7).

Input (Freeview-like):
* **2D** — left-click/drag sets the cursor, and a click that lands on a surface **contour** also makes that
  surface the active layer (`contourAtScreen`, §7.4); wheel = slice ±1 (⌘/Ctrl+wheel = zoom); right-drag =
  window/level on the **active** layer, falling back to the topmost non-label volume layer — on that pane's
  own look of it when the pane has one with a `scale` (§4.5, 2026-12-12). **Both only among the layers that
  pane draws** (2026-12-12): a Compare pane showing the CT alone re-windows the CT, never the hidden MRI that
  happens to be active; middle/space-drag
  = pan; arrows nudge the cursor; PgUp/PgDn slice.
* **3D** — left-drag orbit, right pan, wheel dolly, and a **left click** = `setCursorFromPick`
  (2026-12-11; until then only a double-click did it). A click is a left press released within
  `CLICK_SLOP_PX` = 4 device px of where it went down (`input/gestures.ts`'s `'click'` event); past that it
  is an orbit and nothing is picked, so a small drag never jumps the slices. The cursor moves to the nearest
  surface, slice plane or streamline under the pointer — the three slice panes re-cut through it and their
  crosshairs follow — and a click on nothing moves nothing. `space`+click is not a click (R3's pan
  modifier); `Shift` and `⌘/Ctrl` never start an orbit, so they are not either. Everything that takes a
  click before the orbit still does, in the same order: the orientation cube, measure mode, the point tool
  and the gizmo. Double-click still sets the cursor.
* **A 3D click or double-click brings each slice pane to the new cursor only if it is out of frame**
  (2026-12-12). Per pane, independently: if the cursor projects at least `IN_FRAME_MARGIN_CSS_PX` =
  **24 CSS px** (× DPR in device px) inside the pane's edges under its current pan (`cursorInFrame`,
  `view/geometry.ts`), the pane does not pan — the crosshair moves and the slice re-cuts, as for any cursor
  move. Otherwise `SliceView.camera.center` becomes the pan that puts the cursor at the pane centre
  (`centredOnCursor`), `mmPerPx` unchanged, oblique panes included. 24 px because a point under the pane
  border or an orientation letter is on screen in name only; a fixed CSS size keeps that band the same
  physical width on every display and pane size. A slice view not in the current layout, or unlinked (§4.5), is
  left alone.
  The maintainer cited CURRY as the reference for this behaviour. It is the gesture's pan (no `ZOOM`
  reference move, a repaint of the panes it moved), done in `Engine.pickToCursor`, the pointer layer's path.
  **`setCursorFromPick` itself does not pan**, so an extension or job that calls it sees the behaviour it
  always had. This is not R3's exception: a click, drag, arrow or wheel in a slice pane still moves the
  crosshair and never the image; only a point chosen in 3D, which may be nowhere on the slice panes'
  screens, brings them to it.
* **The cursor is one point, drawn in every pane, the same way** (2026-12-12). Every pane draws it as two
  rules spanning the pane through the cursor's position — the 3D pane at its projection
  (`overlay/crosshair.ts`'s `drawCrosshair3D`), in the overlay pass, so it stays visible inside an opaque
  surface, and not at all when the projection is behind the eye or off the pane. Until 2026-12-12 the 3D
  pane drew a ±14 px cross; the maintainer chose the 2D look (`docs/DECISIONS.md`). All of them follow
  `Annotations.crosshair` (key `c`), and moving the cursor in any pane moves all of them — every linked one; an
  unlinked slice pane draws its rules at its own point (§4.5, 2026-12-12). There is no separate 3D switch
  (2026-12-11).
* **`Shift`+drag is the active layer's opacity in every pane** — it is a layer gesture, not a camera one.
* **Left-drag never pans** (R3). Pan is middle-drag, `space`+left-drag, or a two-finger trackpad drag —
  which arrives as a `wheel` event with a non-zero `deltaX`, the one honest discriminator against a mouse
  wheel.
* **Zoom is per pane, about the pointer** (R2): `⌘/Ctrl+wheel` — and a trackpad pinch, which Chromium
  delivers as a `wheel` with `ctrlKey: true` — hold the world point under the pointer fixed; `+` / `-` do the
  same about the pane centre; `r`, and `Alt`+double-click on a 2D pane, reset to fit. `mmPerPx` is clamped to
  **[0.01, 20]**, one notch is a factor of 1.2, and the keys act on the pane **under the pointer**.
* The pane a drag belongs to is **latched at `pointerdown`** and held by a pointer capture, so a drag that
  leaves the pane — or the window — keeps driving the pane it started in.
* **Measure mode** (`m`, and §8's Annotate menu). While it is on, a left-click **places a measurement
  point** instead of setting the cursor — in a 2D pane the pointer ray ∩ that pane's derived plane, in the 3D
  pane the §7.2.3 `pick`, so a click on nothing in 3D places nothing rather than inventing a point on the
  near plane. The grammar is three clicks: the first starts the gesture and draws a lone marker, the second
  completes a `'distance'`, and the third **extends that same measurement into an `'angle'`** whose vertex is
  the shared endpoint the second click placed. It stays one measurement throughout, so §8's row changes from
  millimetres to degrees rather than a stray segment being left behind; a fourth click starts a new gesture.
  `Esc` — and leaving the mode — drops whatever is pending and touches nothing already placed. The mode is
  engine state and the half-placed gesture rides on `DrawInput`, never on `Scene`: a `*.tetravox.json` must
  not carry one.
* **The point tool** (§13, `Engine.setPointTool`; an extension arms it, and no core toolbar button does).
  While it is armed a left click is the tool's, in the `#onDown` precedence slot **after measure mode and
  before the gizmo** — the same argument that put measure mode ahead of the gizmo, so a contact in the 3D pane
  is not eaten by a handle the pointer happens to be over. **At most one click-consuming mode is armed**:
  arming the point tool disarms measure mode and `setMeasureMode(true)` disarms the point tool, because a user
  cannot be told which mode a click went to. The engine holds this as **one** armed-tool value (2026-12-12),
  not a flag per tool: arming displaces whatever is armed in one place, so a new tool is one more case there.
  Disarming one tool never disarms another.
  * **The tool is only offered the presses §7.5 does not already bind** (`input/gestures.ts`'s
    `pointToolTakesPress`, 2026-08-30). A left press carrying `Shift`, `space` or a platform modifier
    (`⌘`/`Ctrl`), and **any** press that lands while a gesture is already in flight, never reaches the tool at
    all — in either mode. `Shift`+drag is still the active layer's opacity, `space`+drag is still the pan, a
    `⌘`+click is still not a drag, and a second finger landing mid-drag still ends the drag it interrupted
    rather than grabbing whatever it touched. Gating the *press* and not only the *gesture* is the point: the
    tool's press already selected a contact, moved the crosshair and re-cut three panes before
    `resolveGesture` was ever asked. `Alt` is not reserved by §7.5 and is not gated. **Measure mode is
    deliberately not gated this way**: it is stated above as "while it is on, a left-click places a
    measurement point", without qualification, and narrowing it would be a behaviour change rather than a
    repair.
  * **`place`: every unmodified left click places**, with no hit test first — 2D on the pointer ray ∩ the
    pane's derived plane, 3D on the §7.2.3 `pick`, where a click on nothing places nothing and is still
    swallowed. Contacts
    sit about five pixels apart at a default zoom, and the click that matters most is the one filling the gap
    *between* two that were found; a hit-first rule would answer it by selecting a neighbour. The point is
    `{ ...template, id: 'p<n>', position }`, it becomes the selection, and one `placed` event says so.
  * **`select`: a press hits, and an *on-slice* hit starts a drag.** The rule is within
    `max(disc px, 8 px)` of the disc the pane actually drew, nearest wins; in the 3D
    pane the nearest projected centre within 14 px, and **no drag** in v1. The disc radius is
    `overlay/point-ring.ts`'s `discRadiusPx` — the same function §7.2 sizes the selection ring with, so the
    hit rule cannot drift away from the picture, exactly as `gizmoHandleAt` shares `handlePoints` with the
    gizmo it draws. **Every one of those pixel numbers is a device pixel**, and `Camera2D.mmPerPx` is
    millimetres per device pixel, so a world radius reaches the screen as `radiusMm / mmPerPx` and is
    **not** scaled by `uiScale` again — only the `dot` branch's radius is, because
    `uDotPx = dotRadiusPxOf(layer) · uiScale` is the one authored in CSS pixels (2026-08-30). That radius is
    §4.4's `dotRadiusPx` (absent = 4) and the hit test takes the **layer's** value, so a marker the user made
    bigger is a bigger target: one function, `dotRadiusPxOf`, feeds the shader uniform, the ring and this
    rule. The `8 px` and `14 px` floors stay device pixels deliberately, the same convention as the gizmo's
    `HANDLE_HIT_PX`: the frame's grabbable things use one unit.
  * **A ghost the layer *draws* is hit, and the hit SELECTS without grabbing** (2026-08-30). Until then the
    rule was on-slice only — the disc test was asked with `offPlaneOpacity: 0`, so a point the slice does not
    cut was not hittable at all. Measured on a fifteen-shaft implant with `offPlaneOpacity: 0.6`, that is
    **eighty-two contacts drawn on a slice and about two of them clickable**: every other press fell through
    to R1's cursor-set, which never hit-tests, and reads as "the selection does not update". So `pointAtPane`
    now asks `discRadiusPx` **twice** — once with the ghost off, and, for the points that answers `null` for,
    once with the layer's own `offPlaneOpacity` — and reports which branch answered. The rules that decide it:
    * **only when the layer draws them.** The second branch is entered for `offPlaneOpacity > 0` and nothing
      else, so with ghosting off this test answers exactly what it answered before the branch existed.
      Nothing invisible is grabbable.
    * **the ghost's clickable disc is its FULL drawn radius** `r` — the same number `discRadiusPx` gives the
      shader and the selection ring — under the same `max(disc, 8 px)` floor. One rule, one function, one
      picture.
    * **an on-slice hit beats any ghost at the same pixel**, before distance is compared and across layers as
      well as within one; among ghosts, nearest projected centre wins. A contact the pane really cuts is the
      one the user is looking at.
    * **no drag, ever.** `Engine.pointToolDown` answers `'consumed'` for a ghost hit: the press is the tool's,
      the point becomes the selection, and **no `'point'` gesture starts and no `pointDrag` is taken**. This
      is the surviving half of the old rule and the reason it existed — an off-slice contact has no honest
      plane to be dragged in, and dragging one would move a contact the user cannot see. A host that jumps the
      cursor onto its selection (§13.3's contact extensions do) brings the slice to the contact, and the next
      press on it is an ordinary on-slice grab.
    * **and therefore no `dragEnd`.** A `select`-mode click emits `selected` + `dragEnd` when it grabbed, and
      `selected` **alone** when it hit a ghost. `dragEnd` means "a drag ended", and emitting a zero-length one
      for a gesture that never began would have made it mean "a press landed" — after which every host that
      compares positions at `dragEnd` would be doing so for presses that cannot have moved anything. The
      asymmetry is stated in `api.ts`'s `PointToolEvent` as well as here, because a contract's surprises
      belong in the contract.
  * **The drag is `GestureKind 'point'`**, resolved in `resolveGesture`'s **2D** branch after the ctrl/meta
    and `Shift` tests and before the `space` one, so `Shift`+drag over a contact is still the layer's opacity
    and `space`+drag is still the pan. Each move writes `paneToWorld` into a **replaced** `points` array.
    The gesture's `end` is forwarded to the tool from **all three exits** — `#onUp`, `#onCancel`
    (`pointercancel`, and the window `blur` bound to it) and the second-pointer branch of `down()` — and
    becomes exactly one `dragEnd`, which is what makes one drag one undo step and one dirty mark for the host.
    **A plain click on an on-slice point is a zero-length drag and emits one too**: such a click grabs the
    point under it, so clicking through contacts produces `selected`, `dragEnd`, `selected`, `dragEnd`, …
    (a click on a ghost grabs nothing and emits `selected` alone, above.) "One drag is
    one undo step" is therefore not "every `dragEnd` is an undo step" — a host compares positions against
    the snapshot it took at `selected` and commits only what moved. The engine does not suppress the event:
    the grab really did happen, a host may want it, and a silent exception in a frozen contract is worse
    than a stated one (2026-08-30).
  * **`Esc` is `place` → `select` → off**, in the engine's own keydown beside `cancelMeasurement`'s and before
    the "is the pointer over a pane" test, because the app's `keymap.ts` answers `Escape` unconditionally and
    "core first, extension on null" could never deliver it here. **A disarm that lands mid-drag commits the drag
    first** (2026-08-30): `setPointTool(null)` — whether it came from `Esc` with the button still down or from
    an extension — emits that drag's `dragEnd`, at the position the drag reached, *before* `cleared`. `Esc`
    cannot be gated on "is a gesture running" without ceasing to be the mode key, so the only two honest
    exits are commit and revert; commit is chosen because it makes `Esc` mean what `pointerup` means and keeps
    "one drag is one undo step" true however the drag ended. The scene has already moved by then — every
    intermediate position was written into the layer — so dropping the drag left an edit with no commit
    point: no undo entry, no dirty mark, nothing for the discard guard to ask about.
  * **A `cleared` event says why** (`PointToolEvent.reason`, 2026-08-30): `'esc'`, `'measure'`, `'load'`,
    `'layer'`, `'host'` (an explicit `setPointTool(null)`, and what absent means) or `'selection'` — the last
    of which is not a disarm at all, only `setPointSelection(null)` or a `points` replacement that lost the
    selected id. Six causes shared one event, and a host that re-arms has to tell them apart: re-arming after
    `'measure'` would turn measure mode straight back off, because arming the point tool disarms it, so `m`
    would do nothing at all while such an extension was active. The reason is which of the engine's own routes
    ran and not something a caller supplies, which is why `setPointTool(null)` stays a one-argument member.
  * **Hover** runs the same hit test per 2D move, **only while `select` is armed**, and sets
    `DrawInput.pointHot` and the canvas cursor (`grab` over a point, `crosshair` in `place` mode). The *same*
    test, so a drawn ghost is hot and shows `grab` too: the picture must not say "not clickable" about a
    press that selects. A user who
    is not editing points pays one property read per move, so §8's 16 ms hover budget is untouched.
* **Mark tools** (2026-12-12; §8's Annotate menu, keys `w` arrow, `b` pen, `l` lasso, each a toggle like `m`).
  While one is armed, a left drag in a **2D** pane draws instead of moving the cursor; the 3D pane behaves as if
  nothing were armed. The drag is a `'stroke'` gesture in `input/gestures.ts`, offered only the presses
  `pointToolTakesPress` offers the point tool, so `Shift`, `space` and `⌘`/`Ctrl` keep their §7.5 meanings.
  A pen or lasso stroke keeps a move only once it is `STROKE_STEP_PX` (2 CSS px) from the last one, and on
  release is decimated in screen space (Ramer–Douglas–Peucker at 1 CSS px, the tolerance doubled until at
  most 400 points remain); a lasso closes on release. An arrow is press at the tail, release at the head, then
  a label typed in the app's field (Enter keeps, `Esc` drops the whole arrow); one shorter than 4 CSS px, or
  a pen or lasso with too few points or no area, was a click and leaves nothing. `Esc` drops the stroke in
  progress, in the engine's keydown beside measure mode's. The tool stays armed after each stroke. Arming
  one displaces measure mode and the point tool (`cleared` reason `'mark'`), and `setMarkTool(null)` disarms
  only a mark tool.
* **Selecting and hiding annotations** (2026-12-12). With no tool armed, a plain left press in a pane also asks
  `Engine.annotationAt` for the mark or measurement drawn within 6 CSS px of it (segments, polylines, a closed
  lasso; nearest wins) and selects it, or clears the selection on a miss; the press still moves the cursor. The
  selection is drawn in `OverlayTheme.select` and is not scene state. `Annotations.marks: false` (§4.5) hides
  every mark and measurement in every pane and in screenshots, deletes nothing and is saved with the scene;
  hit-testing finds nothing while they are hidden, and arming any annotation tool shows them again.
* Keys: `r` reset view, `1..6` presets (in Compare, the active pane's look, `0` its own — §8), `c` toggle
  crosshair, `x` cycle layout, `o` orthographic, `k` link / unlink the active slice pane (`Shift+K` link all,
  2026-12-12), `m` measure, `w`/`b`/`l` arrow/pen/lasso, `e` drawing on/off with the last of those four tools,
  `h` hide/show every annotation, `Delete`/`Backspace` delete the selected annotation (only while one is
  selected), `Shift+Delete`/`Shift+Backspace` delete the newest mark or measurement, `Esc` cancel a measurement or a mark, `[`/`]` cycle the active layer, `v` toggle its visibility,
  `Shift+drag` its opacity, `Ctrl+↑/↓` reorder it, `,`/`.` step the active volume layer's 4D index (each step
  is a `volumeFrame` op, so the read-out, the colour bar and the histogram all follow the new `Stats`; the
  editor reads them through `Engine.layerStats`, mirrored into the shell store when the frame first draws,
  2026-12-17). The window stays where it was, so volumes compare under one window; a percentile
  preset applied afterwards uses the frame on screen. When the active layer has no 4D index to step (one
  volume, or drawn as tensors) they step the topmost visible 4D volume; an active mesh keeps them for its
  fields. They also work while a slider, checkbox or menu has the focus, unlike the other keys (2026-12-18).
* Cut plane: sliders (normal preset + free normal + offset) and a draggable gizmo.

### 7.6 Colormaps and LUTs

* Continuous colormaps are a **256×1 RGBA8** texture baked on the CPU from `Scale`. `kind:'heat'`
  (min/mid/max, `truncate`, `inverse`) costs nothing extra in the shader — it is a different bake.
  `negative:'separate'` bakes a **512×1** signed LUT with a dead band around zero; `negative:'mirror'`
  mirrors the positive branch; `negative:'hide'` discards. `bwr`/`coolwarm` centre at 0 when
  `threshold.symmetric`.
* User colormaps: a `.json` array of RGB stops, registered by id.
* **Label LUTs are a separate path** — a 256×1 texture cannot address FreeSurfer/`.annot` ids. See §7.3's
  dense index remap + `N×1 RGBA8` palette.
* LUT parsers: FreeSurfer `FreeSurferColorLUT.txt`, SimNIBS `*_LUT.txt`, ITK-SNAP label description, and a
  generic `id r g b [a] [name]` fallback. Auto-associate `<volume>_LUT.txt` or `<volume>.txt` next to the
  volume; otherwise a deterministic glasbey-like palette. A volume's table whose alpha column is mostly 0 is
  FreeSurfer's inverted one, read as `255 - A` (`volumeLabelTable`); id 0 stays background either way.
* **Names by default (2026-11-06).** A label volume's names come from, in order: a lookup file, then the
  built-in FreeSurfer table (`scene/freesurfer-table.ts`, aseg and DK aparc, generated and checked by
  `scripts/reference/fs_names.py`), then "Label N". The table is assumed only when **all** hold: every nonzero id
  is in it; the ids hold at least two left/right pairs among (2,41) (3,42) (10,49) (11,50) (12,51) (17,53)
  (18,54), or cortical ids in both 1000-1999 and 2000-2999; and they are not contiguous 1..N; and the volume is 3D.
  It fills `VolumeDataset.labelTable` with FreeSurfer's colours, so the panes, Inspect, the region panel, derived
  surfaces and extensions read it like any table; a dataset that fails stays as it was, table absent. The Regions
  section always says where names came from, with Use numbers (`VolumeLayer.labelNames`, saved in the scene) and
  Load names… (`Engine.attachLabelNames`, saved as `sidecars.lut`). `labelNames.test.ts` runs the real aseg's 32
  ids, a mask, a 3-tissue dseg, SimNIBS tissues, 1..100, 1..400 and 1..116, and pins each clause alone.
* **The default mesh tag palette must cover the electrode/gel ranges.** A SimNIBS TDCS mesh carries tri tags
  1101/1102/1501/1502/2101/2102 and tet tags 101/102/501/502 on top of the ten tissue tags, and the SEEG
  meshes add tri 1013–1016 / tet 13–16. A viewer colouring only 1–10 / 1001–1010 renders every electrode and
  gel layer as untagged grey. Tags are **not** contiguous — tag 4 is absent from ernie.
* `<mesh>.msh.opt` seeds tag colours/visibility, field range, colormap and colorbar on open, with a
  "defaults from X.msh.opt" chip and a one-click Reset. The seeding view is the first `View[n].Visible = 1`,
  selecting only an unambiguous source/name identity through `MeshFieldInfo.gmshViewIndex`. The parser
  preserves mixed node/element block order; files with nonzero time-step indices or unsupported `$ElementNodeData` omit this mapping
  because Gmsh can group blocks into logical views. Duplicate source/name fields and unmappable
  visible views do not seed view settings. Multiple visible views select the first; all-hidden views
  seed no view settings. Without any visibility metadata, `View[0]` seeds the legacy range/colormap
  defaults without choosing a field. Triangle-only surfaces use the selected node field as an overlay.
  Explicit scene/layer settings override seeds. `ColormapAlphaPower` is preserved but not rendered
  or converted into a threshold; unsupported palettes retain the default. Gmsh palettes 20–24 map to
  magma, inferno, plasma, viridis and turbo. No producer, filename, ROI or orientation inference applies.


---

## 8. App (Electron) — UX contract

**Everything the UI can do must be reachable from the `Engine` API alone. No logic in React.**

**Regions.** **Left**: layer panel (ordered list, per-row disclosure, eye, opacity slider, per-kind property
editor, 1 px accent border on the active layer, per-dataset **load card** with phase + percent + elapsed +
Cancel; `oneLayerOpen`, off by default, in Settings ▸ Appearance shows only the active layer's editor). **Centre**: view grid (coloured border on the active
view pane). **Right**: **Inspect**, top to
bottom the coordinate bar, the `.msh.opt` defaults chip (§7.6), measurements panel, info panel and the header
behind a disclosure (closed until opened, remembered with the panel prefs). With an extension docked the panel
shows that extension's tabs, or Inspect while the toolbar's Inspect is on (§13.3). **Top**: toolbar — the `Tetravox` menu (Open…, Sample data…,
New, Open scene…, Save, Save as…) and the scene's name in the left column; layout, radiological toggle,
Reset, crosshair, colour bars, the **Annotate** menu, scale bar, orientation cube and screenshot in the centre; the
**extension switcher**, Inspect while an extension is docked, the keyboard sheet (`?`) and settings (`⚙`) in the
right column. **Status bar** along
the bottom, with each active extension's cell **before** the per-dataset cells.

**Annotation tools live behind one `Annotate ▾` menu** (2026-12-12), never a button each: a row per tool
(`Distance / angle`, `M` — measure mode — and the mark tools below), with its key hint. While a tool is armed the trigger is
on and names it (`Measure ▾`); `Esc` behaves as the tool defines. The centre cluster already fills its row at
1440 px and wraps at the 960 px floor, so a control per tool would grow the header (§13.3); `measure.spec.ts`
pins the row count idle and armed at both sizes.

**Compare** (2026-12-12). The toolbar's `Compare` layout (§4.5, §7.5) adds a **layer strip** above the view grid
— in Compare only, so the other layouts keep their height — with one card per layer, top layer first, every card
the same 96×64 CSS px `Engine.layerThumbnail` (framed on what the layer shows, no `RAD`/`NEU` badge — §4.7; the
badge is a pane's, and a card is not a pane) with the layer's name under it, in one horizontally scrolling row.
**A plain drop replaces**: the pane shows that layer alone (every other layer `false` in its
`layerVisibility`), every look it held is cleared, and `Engine.frameLayer` frames it — the pane's orientation is
kept, and its point moves to the scan's centre only when it lies outside the scan (a linked pane moves the
shared cursor, an unlinked one only its own point), so a drop never shows a blank or a corner. **Shift while
dropping adds** the layer on top of what the pane shows and leaves the view alone; each volume above the first
in a pane gets an opacity slider in the header, written to that pane's `layerDisplay[id].opacity` (§4.5), never
to the layer. A drop of a layer whose eye is off turns the eye on, because a pane header must not name a layer
that draws nothing. A layer that appears after a pane was given its layers (an open, a module, a derived layer)
is `false` in that pane, so a pane asked for one scan keeps showing one scan; a scene load restores each pane's
own map instead. The keyboard path is the same action: focus a card, `1` / `2` send it to the left / right pane,
`Shift+1` / `Shift+2` add it; the strip consumes those keys, so neither §7.5's presets nor the pane-look digits
see them. A card is marked (accent border, a `1`/`2` chip) for each pane that shows its layer; a pane with no
`layerVisibility` shows every layer. While a card is dragged over a pane the pane is outlined and says
`Replace pane n` or, with Shift held, `Add to pane n`. Each pane carries a header, the one clickable overlay on the
grid: its number (`1`/`2`, filled while it is the active pane, which also has a 2 px accent border), an
orientation picker (sagittal, coronal, axial), the link toggle, the names of the layers it shows, and — for its
**base volume**, the lowest shown layer that takes looks — a **Look menu** listing the layer's own look (`0`) and
its looks numbered `1`… in the strip's order. In Compare, `0`–`6` pick from the **active** pane's Look menu:
Compare has no 3D pane, so §7.5's camera presets on the same digits have nothing to act on there, and a focused
strip card keeps `1`/`2` for itself. Thumbnails are **not live**: the app
asks for one per layer when Compare is entered and again when that layer's object changes (every `updateLayer`
replaces it, so any display change redraws it), one at a time, and asks for none outside Compare. The 3D view is
not offered as a Compare pane: there is one `View3D`, and a second needs a second camera the model does not
have. Proved by `packages/app/e2e/compare.spec.ts` (drag, Shift-drag, keys, header, refresh, a `--job`; the drop
audit — same-size cards, a points-only net's card counted in the DOM image, the Replace/Add hint, a replace that
clears looks and frames, an add with its opacity, a hidden layer, a later layer, A-B-A, the 2×2 untouched; the
Look menu and the digits) and
`packages/engine/test/e2e/compare.spec.ts` (each pane's pixels from first principles, per-pane pick, thumbnail
pixels including a point set's and an isosurface's, scene round trip, golden `compare-two-panes`).

**Compare looks** (2026-12-12, §4.5's `layerDisplay`). A scalar volume's card has a `Looks ▾` button; it, or
hovering the card, opens a flyout under the card with the volume's looks as cards (80×54 CSS px, caption in one or
two words, no numbers), each the engine's thumbnail of the volume **in that look**, from `lib/looks.ts`, in two
labelled rows: the **CT windows** — Brain, Soft tissue, Bone (the CT window presets' HU numbers, gray) and Bone MIP
(Bone plus a 6 mm `max` slab, clamped to the volume's slab range) — and the **Auto windows** — Contrast (p50–p99.9)
and Hot spots (p95–p99.9 in `hot`). `looksLikeCt` only decides which row comes first, so a cropped CT without air
still reaches the CT looks. Opened by the button (`Enter` from the keyboard, which moves focus to the first look)
the flyout stays until `Esc`, the button, a press elsewhere or a drop; opened by hover it closes when the pointer
leaves. A look that would draw what the layer already draws is not offered. Label, tensor and RGB volumes and
every non-volume kind have no looks. **Dropping a look card** (or `1` / `2` on it, Shift adds) writes that pane's
`layerDisplay` for the layer; **dropping the plain card clears it**. A card is marked for each pane showing the layer in exactly its look. The pane header names each
shown layer and, when the pane has its own look of it, a badge `· Bone` (`Own look` once a right-drag changed its
numbers) with a × back to the layer's look. The header stops 28 CSS px short of the pane's right edge (2026-12-12):
that corner is the engine's RAD/NEU badge, which a pane must show, and the Look menu used to cover it; `compare.spec.ts`
asserts the two boxes never meet, in ~335 px panes and at 1440 × 900; a narrow pane wraps the menu to a second
header row. The header is therefore at most two rows, 48 CSS px from the pane's top, and in the Compare layout the
engine starts each pane's right-hand colour bars that much lower (`DrawInput.paneHeaderPx`, `COMPARE_HEADER_CSS_PX`
× DPR; 2026-12-12): the menu covered the bar's title and top value (`T1 (MM) 3575`). `compare.spec.ts` reads the
bar's topmost drawn row off the drawing buffer and asserts it is below the header and the menu, on two rows and on
one. Other layouts, and a screenshot of one Compare pane (drawn `1x1`), keep the bar under the badge. While a Compare pane holds a look of the active layer, the volume
editor's 2D part says so in one line, and keeps editing the layer's own look. Every card is drawn once per
layer object, like the plain one; a `view: "window"` job capture waits for the strip's cards
(`ShellController.thumbnailsSettled`), because a capture taken while they are drawing photographed empty cards.
A job sets a look with `show: [{ layer, look }]`. Proved by `packages/app/e2e/compare.spec.ts` (a cropped CT
reaches the CT set; Bone left by drag, Soft tissue right by key; badges, card marks, the editor's note, Bone MIP's
slab, the ×, the plain card; a `--job` look saved with the scene), `lib/looks.test.ts`, `store/controller.test.ts`
and `packages/engine/test/e2e/pane-look.spec.ts`.

**Pane link** (2026-12-12, §4.5, §7.5). Every slice pane carries a small chain-link button in its top-left corner
— in Compare, inside the pane header beside the orientation picker — a DOM overlay like that header, never a
toolbar control and never canvas chrome. It is `aria-pressed` while linked; unlinked it turns the warning colour,
shows a broken link and the word "Unlinked", and its tooltip says what clicking does. `k` toggles the active pane
and `Shift+K` links every pane (both in the `?` sheet). While the **active** pane is unlinked the coordinate bar
shows that pane's own point with an "unlinked pane" tag, Enter moves only that pane, and the info panel's cursor
block probes that point; otherwise both read the shared cursor. A job sets it with `set`'s `linked` and
`viewCursor` (`docs/AUTOMATION.md`). Proved by `packages/engine/test/e2e/pane-link.spec.ts` (pixels of the
unlinked and the linked pane after a shared move, a click and PgUp in the unlinked pane, re-linking, the crosshair
at the pane's own point) and `packages/app/e2e/pane-link.spec.ts` (toggle, `k`, wheel, arrow, typed coordinate,
a measurement on the pane's own plane, Compare, a `--job`).

While a tool is armed the trigger is filled with the accent and shows the tool's 12 px icon and name; while
annotations are hidden (`h`) it carries a struck-through eye — both inside the button's text line, so the toolbar
keeps its height and gains no control. `e` re-arms the last tool armed by any route (`Distance / angle` until
then) or disarms the armed one. A row in the Marks or Measurements panel selects its annotation (and a second
click deselects); the selected row is tinted. Since 2026-12-12 the menu holds four tools — `Distance / angle`
(`M`), `Arrow + label` (`W`), `Pen` (`B`), `Lasso` (`L`) — a **Hide all** row (`H`), and a last row,
**Clear all…**, which asks through the app's confirm dialog and then deletes
every mark and measurement (disabled when there are none). There is no undo for a mark: the app has no core
undo stack (only extensions keep one), so a mark is removed by its row's ✕.

The theme is **not** a toolbar control: `system`/`light`/`dark` live in the settings dialog's Appearance tab
(directed task: toolbar consolidation, 2026-08-28), so `⚙` is the single home for every standing preference
and stays the right-most control on the rail however many toggles are added to its left.

**2D view chrome — a laterality-safety requirement, not decoration:**
* Orientation letters `L/R/A/P/S/I` on all four edges of every 2D view, **derived from the affine and the
  radiological flag**, never hardcoded per pane.
* Corner annotation: view name, slice index of the active volume layer, world RAS of the plane.
* A persistent `RAD` / `NEU` badge. The app offers no way to turn it off. A web page that draws its own left and
  right marks may (`Annotations.conventionBadge: false`, 2026-12-21); a scene file always says `true`, loading one
  leaves the live value, and a screenshot carries the badge whatever the screen shows.
* A **scale bar**, bottom-right, snapped to `1 / 2 / 5 / 10 / 20 / 50 / 100 mm` and labelled in millimetres.
  Same argument as the letters: `ZOOM 1.42X` is a ratio to a fit the reader of a saved PNG never saw, so
  without the bar a lesion measured off a screenshot is measured in pixels.
* All of these appear in **every** Playwright golden, so a regression that drops them fails CI (§11).

**3D view chrome:** the same edge letters and corner info, plus an **orientation cube** in the bottom-right —
six shaded faces labelled `A/P/L/R/S/I`, turning with the camera; clicking one snaps to that preset. The edge
letters say which way is up at the edges; the cube says which way the head is *facing* once the camera has
left a preset. `scene/defaults.ts` keeps the bar and the cube **off** — an engine default may not move §11's
goldens — and the app turns both on for its own scene at attach, exactly as it does the colour bars.

**Info panel** is split into two blocks with identical row structure: `Cursor` (last click, persistent) and
`Mouse` (live, blank when the pointer leaves a view). Rows carry per-layer voxel index / value / label name /
element id / tag name / field values. Volume values resolve on the UI thread from the retained typed array
(zero latency); mesh element probes go through the `locate` op as latest-wins on its own key so a hover never
queues behind a cut. Targets: **volume hover ≤ 16 ms, mesh hover ≤ 50 ms.** The first mesh probe after a
load is exempt: it builds the `PointLocator` (§6.4; 159 ms native on ernie `[M2Max]`).
**Every value carries its space.** The world triple beside each block heading is labelled `RAS`;
`tkr-RAS · <volume>`, `MNI (affine)` and `MNI (nonlinear)` get their own labelled lines. A mesh row adds
`vertex <index> · RAS <x y z>` — the nearest node's index and **its own** coordinate, not the probe point —
and a row labelled with the fsaverage surface when a correspondence has been built.

**Coordinate bar** above the info panel: editable `x y z` with a space selector, Enter jumps the cursor, a
copy button yields `-42.0 18.0 6.0`, paste accepts comma- or space-separated triples. The selector is
`Engine.coordinateSpaces()` (§3), not a fixed list: `World RAS`, then `Voxel · <name>` and
`tkr-RAS · <name>` **per loaded volume**, then `MNI152 (affine)` and `MNI152 (nonlinear)` as **two separate
entries** — they are two different numbers and a reader has to be able to say which one they wrote down.
A space that cannot be used is **listed, disabled, with the reason on it** — never hidden ("this subject has
no `MNI2conform_*DOF` affine — SimNIBS 4 writes only the warp", "loading `Conform2MNI_nonl.nii.gz`…"). The
warps are loaded **on demand**, the first time the nonlinear space is selected. Copy yields the triple **in
the selected space**, and Enter converts back through `Engine.fromSpace`. Under the field, every *derived*
space is shown at once, each labelled, so none of them needs a click.

**Measurements panel** (above the info panel): one row per `Scene.measurement` — name, value, a **jump-to**
and a **delete**. A strip rather than an editor, because a measurement is a note, not a layer. Jump-to puts
the cursor on the segment's midpoint (an angle's **vertex**), which is all it takes for every 2D pane to
arrive at it together. The value is formatted by the **engine**'s `formatMeasurementHtml`, the same
arithmetic the overlay label comes from: two answers to "how long is it" is the one failure a measurement
tool cannot have. The panel renders nothing while the mode is off and nothing has been placed.

**Marks panel** (2026-12-12, directly below): one row per `Scene.marks` entry — its kind, an arrow's label, a
lasso's area in mm² (the engine's `formatMarkAreaHtml`, the overlay's arithmetic) or a pen's point count — and
a delete. It renders nothing while no mark tool is armed and nothing has been drawn.

**Colour bars** (required in screenshots): one per visible scalar layer — colormap, numeric ticks at the
scale endpoints and at `mid` for heat, the threshold cut drawn as a notch, the field name, and units from
`Field.units`. Per-layer `showColorbar`, position right/bottom.

**Histogram widget** in the volume and mesh-field property editors: log-y toggle, draggable window and
threshold handles, and the current colormap painted along the x axis. Scalar volumes and mesh fields
share the editor and presets **1–99%, 50–99.9%, 95–99.9%**, offered as **one presets menu** under the plot
(2026-12-12; it shows the matching preset, else "Presets…").

**CT window presets** (2026-12-12): every non-label volume's presets menu also offers Brain 80/40, Subdural 200/75,
Stroke 40/40, Soft tissue 400/40 and Bone 2800/600, as window width / level, in a `CT (HU)` group. A volume whose
data minimum is ≤ −500 (it has air, so it is a CT in Hounsfield units — `presets.ts#looksLikeCt`) lists that group
first; any other lists the percentiles first. The heuristic only orders the menu: a cropped or masked CT has no air
and still reaches the HU windows, and no preset is applied on load (`windowPresetGroups`); the scale is `level − width/2 … level + width/2`, set through the same path as the percentile
presets. These are the one place absolute numbers are typed, because an HU window is absolute by definition. Every
non-label volume shows a `W <width> L <level>` readout of the current scale, which follows a right-drag. DOM only:
`packages/app/src/renderer/src/panels/histogram/presets.ts`.

**Volume property parts** (2026-12-12, superseding the same day's three groups): the volume editor is one panel in
two parts named for where a control acts, under the tensor controls and the 4D frame stepper, each marked by an accent
rule, a small icon and its place ("slice panes", "3D view"), and neither collapsible. **2D** — colormap, histogram
with the window, the one presets menu, the `W … L …` readout and Low/High; **Thickness** (§4.4's `slab`) as a
segmented Off / MIP / MinIP / Mean with its mm field while on; a label volume's **Labels** (segmented Fill / Outline /
Both) and **Outline**; and one collapsed **Advanced** holding Clear background, **Sampling** (segmented Smooth /
Voxels, disabled with its reason when forced) and the Threshold. **3D** — three on/off switches, each with a one-line
hint and its own controls inline only while on: **Slice planes** (`showIn3D`), **Surface** (`iso3d`: Level, Colour,
Opacity; its hint says a click on it sets the crosshair; 2026-12-12: a surface built over a coarser grid says so in
one quiet line, "Simplified N× — at full detail this level is too many triangles (image noise or fine texture).",
and a level with no surface says "No surface at this level: it runs through image noise, too many triangles even
simplified." in the warning colour with the summary reading `not built`; either offers **Use suggested level**,
which sets §4.4's `iso3dSuggestedLevel`, unless the level is already that one) and **Volume render** (`raycast`: **Mode** as segmented MIP /
Translucent, **Look**, Translucent's **Density**; its hint says the same); one collapsed **Advanced**, present while
the render is on, holds the render's **Range** and **Ramp** numbers. A choice of at most four is a segmented control
(`role="radiogroup"`, the group's `data-value` the current one, each option `<group testid>-<value>-<id>`), never a
menu; Look (six entries) and Colormap stay menus. While the Surface is on under a **MIP** render the Surface says the
render covers it (§7.3.1's MIP is drawn at full alpha over everything in front of opaque geometry) and offers **Show
both**, which switches the render to Translucent. No group sits inside a group except the one Advanced per part. No
two rows of the editor share a label: a surface's **Opacity** and a render's **Density** are different words for
different numbers. A label volume's Region panel follows the parts; a tensor volume shows its tensor controls only.

**Volume contrast and visibility** (2026-09-12): scalar volumes group a colormap picker, histogram
and percentile presets **1–99%, 50–99.9%, 95–99.9%**, then vertically stacked Contrast and Threshold
Low/High input rows beneath the spectrum (2026-12-12: Threshold moved to 2D ▸ Advanced, above). Threshold is always available; there is no enable checkbox
or “Use display range” action. An unrestricted threshold displays the dataset min/max (0–100%) and
both threshold markers, independent of the contrast range. Existing finite cutoffs remain exact.
Display edits create a linear scale; threshold edits use signed values, hard edges and hide mode.
No scale-kind, heat, symmetric, clamp/hide or soft-edge controls are exposed. Label volumes omit this
continuous-intensity panel and use tissue visibility/colors and fill/outline controls. Sampling stays
available as Smooth (linear) / Voxels (nearest), with labels forced nearest. The shared engine scale and
threshold models remain available to API rendering; there is no editor compatibility branch.
The threshold editor defaults to Values and offers Percentiles (%); changing units does not patch the
scene. Percentile input maps to intensity using exact stored anchors and linear estimates between them,
with estimation noted in the selector tooltip. Zero and 100 map to min/max; the engine stores intensity
bounds, so switching back to values reflects the selected percentiles. Numeric inputs maintain editable
text while focused, including empty text, and commit valid numbers on blur or Enter. Escape restores
the current value; incomplete text never writes a fabricated zero. Histogram contrast and threshold
bounds have separate staggered L/H grab markers, clamped inside the plot for out-of-range values.
Tooltips identify each bound.
The Slice planes and Surface switches' tooltips distinguish slice
planes from extracted intensity/tissue surfaces. Surface level uses a slider only; build progress
is shown only while work is pending, with no completed “ready 100%” row. Volume-surface controls always
apply smooth shading and two-sided faces; these modes have no UI toggles. A scalar volume's **Volume render**
switch (§4.4's `raycast`, 2026-12-12) writes `{ mode: 'mip' }` on and the field absent off. While on it shows
**Mode** — MIP / Translucent (`'composite'`, the stored value unchanged) — and **Look**: **Auto**, **Bone (CT)**,
**Skin (CT)**, **Metal (CT)**, each writing the render's own window (`raycast.scale`) and opacity ramp in one patch
(`patches.ts#raycastLook`; the HU numbers and their sources are in `docs/DECISIONS.md`, 2026-12-12). Auto is the
volume's p50…p99.9 window with a p50…p99 ramp at 0.05 per mm. The menu reads "Slice window" while the render has
no window of its own and "Custom" once a number was edited. Translucent adds **Density**, the ramp's per-mm `max`.
The 3D part's collapsed **Advanced** holds the raw numbers — **Range** (the render window's low and high, showing the slice window
until the first edit writes its own) and, under Translucent, **Ramp** low and high (showing the window-derived
default until the first edit writes the whole ramp). A look never touches the layer's `scale`, so the slices keep
their window. User intent and rationale are recorded in
`docs/DECISIONS.md` (2026-09-11); behavioral proof is
`packages/app/e2e/props-volume.spec.ts`.

**Slab** (2026-12-12): scalar volumes get a **Thickness** row in the 2D part — Off / MIP / MinIP / Mean and a thickness in mm,
from one smallest voxel to 63 of them (§7.3's cap), with the ceiling shown beside the field. Off removes
`slab`; a mode change keeps the thickness. While a slab is on, each of that layer's info-panel rows carries a
`slab` line naming the mode and thickness and that the value is the centre voxel's. DOM only: the GL corner
annotation is unchanged. Pinned by `patches.test.ts` and `props-volume.spec.ts`.

**Mesh controls** (2026-09-11): show the controls for the selected color source: Tissue, Field,
Solid color, or an attached annotation. Field controls also remain visible when a tissue uses a field
color override. Field selection resets to magnitude, linear field bounds and unrestricted visibility;
component selection appears only for vectors and resets the range and threshold. Scalar fields and vector
magnitudes use the shared contrast/visibility editor. Component x/y/z statistics are not available:
these offer numeric bounds using a conservative signed magnitude range, without a misleading magnitude
histogram or percentile selector. Solid color has no duplicate alpha input; layer opacity remains on
its row. Mesh shading uses the existing smooth and geometry-aware face defaults without UI toggles.
One mesh-edges toggle controls surface and cut edges together; width/color appear when enabled.
Mesh clip edits use filled caps inheriting the layer's color source automatically, without cap controls.
The editor exposes normal presets, free normal, position and cursor following; it has no separate
Reverse cut button. Surface-only layers retain uncapped clipping.
Cross-sections offer Fill and Outline; outline styles appear only when enabled, and cuts follow the
main color source. Attach data remains under More options, clipping and isolation remain available,
and glyph controls appear for vector fields or an active glyph configuration. Single-tissue meshes
omit search and bulk visibility controls while preserving per-tissue manipulation. Obsolete editor
helpers are removed instead of keeping compatibility branches.

**Surface editor** (2026-09-06, R4): a `surface` layer's property editor is its own — **Colour** (one source:
solid / overlay / annotation, with the picker for the chosen one and *Attach file…*), **Regions** (only while an
annotation is shown), **Appearance** (opacity, flat, back faces, edges), **2D outline** (on, width, colour) and
**Clip planes** (planes only). No tissue table, no Isolation, no Glyphs, no cross-section fill, no caps. The
layer row reads `surface` and its summary `<lh|rh> · <n> vertices · <m> triangles`. An attached annotation
becomes the surface's colour source; an attached scalar becomes its overlay with a re-seeded range.
In annotation mode the 2D outlines use the same region palette and visibility as the 3D surface, with
layer opacity applied. Worker `contours` optionally takes `annotation` (the scalar node field name),
and returns dense `labels: Uint32Array` alongside `segments`, one label per six-float segment. Omission
retains the plain contour response. It likewise optionally takes `field: { name, component }` (a node
field) and returns `values: Float32Array`, two endpoint values per segment. Edge-hit values use the
same interpolation as geometry; `CONTOUR_SCALAR` interpolates them along the line before sampling the
surface's baked LUT and applying its hide threshold and soft edge. Partial-field NaNs are discarded. Surface intersections pull the world plane through the transpose
of the dataset transform, then draw the returned model-space endpoints with that transform once.
This applies to node-field mesh coloring and surface overlays. The latest-wins key carries field,
component and mask identity; field-object replacement invalidates stationary-plane geometry. The Rust worker partitions each triangle-plane intersection at
changes of its dominant barycentric vertex, retaining categorical region colors rather than blending
label IDs. Adjacent intervals of the same label within a triangle merge. Per-segment indices transfer
to the GPU and look up the current palette there; palette edits require no new intersection geometry.
Contour caches include annotation, field revision and mask identity so shared datasets cannot reuse
the wrong atlas. Reattaching data requests a render even when slice positions are unchanged.
Solid-color outlines retain the existing uniform color path.

**Parsed-view point names** (2026-09-12): `.geo`/`.pos` points layers use the source dataset filename,
including its extension, rather than a parsed view title such as “view 1”. Internal view names remain
metadata and do not rename the file's layer.

**Region panel** for label volumes, mesh tissue tags and `.annot` layers: search-as-you-type over the
`LabelTable`, per-row eye + colour swatch + count, `Alt+click` to solo, double-click to jump the cursor to
that region's centroid (`labelCentroids` / `meshCentroids`). The same selection wires into
`MeshLayer.isolate.labelVolume.labels`. A mesh's editor is a **tissue table** — name from `$PhysicalNames`,
colour swatch, eye, opacity slider — not a list of checkboxes, backed by `tagStyle`.

**Themes.** `system` / `light` / `dark`, persisted by main in `settings.json` under `userData` (**not**
`localStorage`: every E2E launch gets a fresh `--user-data-dir`, so a preference kept in the profile could
never be tested across a relaunch). `system` follows `prefers-color-scheme` live, and only while it is the
choice. `applyTheme()` stamps `data-theme` and `color-scheme` on `<html>`; every override in `index.css`
keys off that attribute, so the whole window re-themes with no reload and no remount. Main reads the same
file to pick `BrowserWindow.backgroundColor`, so a light-theme launch does not open on a black rectangle.
The engine's chrome is themed separately through `Engine.setTheme` (§4.7), called in the same tick as the DOM
flip. **The view panes stay dark in both themes** — imaging convention: a light viewport changes what a
greyscale T1 and a heat overlay look like — so the overlay palette is keyed off **the pane**, never off the
theme name. One source of truth for the tokens: `renderer/src/theme/tokens.ts`, with
`theme/tokens.test.ts` parsing `index.css` and `main/index.ts` and failing if a hex was edited in only one
place.

**Settings dialog** (`⚙`): preferences for the *machine*, not for the scene, persisted by `main/settings.ts`.
The **FreeSurfer subjects directory** (typed or browsed) is what turns the fsaverage row on; setting it
re-attaches every surface already open, and clearing it drops every correspondence. `coercePatch` exists
because a patch is not a settings object: filling a patch's absent fields with defaults before merging would
silently reset the user's theme every time they set the directory. *Scenes ▸ reopen last scene on launch*
lives here too, off by default.

**Open**: menu / ⌘O / drag-and-drop / CLI args. Drag-and-drop uses `webUtils.getPathForFile` exposed through
the preload as `getDroppedFilePath(file)`; when it returns empty the renderer posts the `File` object itself
to the worker as **`LoadSource.kind: 'file'`** — a `File` is structured-cloneable, so `postMessage` costs
nothing and the renderer never allocates the bytes. **The renderer must never call `file.arrayBuffer()`**:
that is a 492 MB allocation on the thread §5 rule 3 forbids from seeing raw file bytes. The *worker* calls
`file.stream()` / `file.arrayBuffer()`. (`kind: 'bytes'` exists for tests and for a caller that already holds
bytes; it is not the drop path.) File associations are registered by the installer.

**Scene save/load**: `*.tetravox.json` (`ViewSpec`, §4.6). **⌘S** saves — a sheet the first time, defaulting
to `<the first dataset's directory>/<name>.tetravox.json`, in place afterwards; **⇧⌘S** is Save As; the title
bar carries the scene's name and a `•` while it is dirty; **File ▸ Open Recent** lists the last ten. A scene
reaches the app by **every** door a dataset does — a drop, ⌘O, argv, `open-file` from a double-click, a
second instance. `main/menu.ts` splits scenes from datasets on the way in, so the renderer never sniffs a
filename. `docs/USER_GUIDE.md` is the user-facing half.

**Asking before losing work.** `DialogKind` carries a `confirm` case: a promise-resolving question with two
or three buttons, raised by the extension host (`host.ui.confirm`, §13.1) and by the shell's own discard guard.
The **last** button is always the cancelling one, so Escape and a backdrop click — which `DialogFrame` already
routes to `onCancel` — are the same answer as pressing it. The guard runs at every place where work would
otherwise be thrown away without a word: **New**, opening a scene (which is also File ▸ Open Recent and the
drop route, since all three arrive at `openScenePath`), a layer row's **✕**, which closes the dataset an
extension's layers hang off, and **opening another file an extension claims** — an extension's `openPath` replaces what
it is editing and clears its own history, so the reader route (§13.1's `onReader`) is as destructive as New
and asks the same question; cancelling there reports the path as *claimed*, because falling through to the
ordinary dataset load would try an electrodes table as a mesh. An extension's own Open sheet asks for itself,
through `host.ui.confirm`, since the shell never sees that gesture. It is keyed on `UiState.moduleDirty`,
**never** on `sceneDirty`: `sceneDirty` is set
by any cursor click and is deliberately conservative, so it cannot mean "this work is unsaved". The window
title's `•` is the OR of the two. `⌘S` saves the *scene*; while an extension has unsaved work it also says so,
because an extension writes its own files from its own panel.

**Capture dialog layout (§8, 2026-09-04):** compact fields group target/presets, dimensions, background
and annotations beside a bounded preview; figure settings sit below the preview. All three targets,
including their rendered preview, fit without horizontal or vertical scrolling at the app's minimum
960×600 content size. `view-controls.spec.ts` asserts DOM scroll extents and full footer visibility.
Layer opacity sliders and mesh numeric fields shrink within the sidebar; neighboring controls must
remain inside its horizontal bounds, including the narrow-window overlay.
Reset / Home sets the actual shared world cursor to exactly `[0, 0, 0]`, refits every view and retains
layers. Coordinate readouts in other spaces continue to show their conversion of that world point.

**Screenshot**: `screenshot(opts: ScreenshotOptions)` (§4.7) → PNG with the DPI written into the pHYs chunk.
The same path is exposed headlessly by the **automation surface** (`docs/AUTOMATION.md`):
`Tetravox --job job.json --out DIR [--quiet]`, running this engine in an offscreen Electron window. It is a
job *file* rather than a flag-per-option CLI — a scene plus an ordered list of `set` / `screenshot` /
`sweep` / `orbit` / `tween` actions — because the ask includes videos and slice sweeps, and because six
figures from six invocations would parse a 184 MB mesh six times. The single-shot case is the one-action job.

**Status bar**: `Capabilities.renderer`; **fps** = frames drawn in the last second (0 when idle is correct
under render-on-demand); **frame ms** = median CPU frame time over the last 30 rendered frames; **GPU ms**
separately when `caps.timerQuery`; the current `QualityLevel` when below full; **estimated** GPU memory (a
sum of our own allocations — WebGL2 has no memory-query extension); last load time and wasm `heapBytes` per
dataset.

---

**Tractograms in the shell** (2026-11-05). `.trx`, `.tck` and `.trk` take the ordinary open paths: File ▸ Open, a
drop, argv and a scene. The per-kind editor is `panels/layers/tracts/`. It states "displaying N of M" whenever N < M,
offers Load full, and offers Sample onto tracts for any open volume or tet mesh, naming only what the source can
answer. §8's info panel adds the streamline's index in the file, its groups and its per-streamline values.

## 9. Performance & memory budgets

Measured figures live in `docs/BENCHMARKS.md`. This section is the **bars** those figures are read against.
Reference machines: `A` = Apple M1 Pro (16-core GPU), 1440p logical, DPR 2, ANGLE/Metal. `B` = Intel UHD 620
/ Mesa, 1080p, DPR 1 (the low bar). Figures quoted from an M2 Max are *headroom evidence*, not machine-`A`
targets.

### 9.1 Throughput

| # | Metric | Target |
|---|---|---|
| 1 | Load `T1.nii.gz` (float32, 256×256×208) to first frame | < 400 ms (A) |
| 2 | Load `tissue_labeling_upsampled.nii.gz` (uint16, 512×512×416) and slice it | < 1.2 s to first frame (A) |
| 3 | Parse `ernie.msh` (184 MB; 847,165 nodes; 1,177,213 tris; 4,722,625 tets) | < 1.5 s native, < 3 s WASM |
| 4 | `ernie.msh` → first frame with tag surfaces | < 1 s after parse |
| 5 | `Thalamus_TI.msh` (255 MB, one elm field) to first frame with the field coloured | < 5 s (A) |
| 6 | `ernie_seeg.msh` (492 MB; 13,033,527 tets) — declared worst case | < 9 s (A), progress visible within 200 ms, cancel (= `worker.terminate()`) honoured within 500 ms |
| 7 | `flex_*_TI.msh` (397 MB) and `ernie_TDCS_1_scalar.msh` (420 MB, `E` vec3 + `magnE` over 5,900,498 elements) | same class as #6; the TDCS file is the only reference file that exercises vector glyphs and `component: 0\|1\|2` |
| 8 | `morton_reorder` on ernie, WASM | < 250 ms |
| 9 | `build_tet_blocks` on ernie, WASM | < 500 ms |
| 10 | `plane_cut` on ernie, indexed, mid-axial and oblique, WASM | < 15 ms canonical, < 30 ms oblique |
| 11 | Cut-plane drag, worker → transfer → VBO → present, 2×DPR | ≥ 30 fps sustained, full-quality frame within 250 ms of release, < 40 ms input-to-photon, on **A and B** |
| 12 | Orbit ernie tag surfaces, 2×DPR 1440p | 60 fps (≤ 8 ms) at full quality (A); adaptive ladder on B |
| 13 | 6 active clip planes, ernie tag surfaces, 2×DPR 1440p | ≤ 12 ms (A); `scripts/bench.ts` reports **both** clip paths |
| 14 | Slice scrub, T1 + 2 overlays + label outlines | 60 fps at full quality |
| 15 | Slice scrub with T1 + a 5.9 M-element mesh `fillIn2D` + contours | 30 fps, cut latency < 25 ms |
| 16 | First `edges.surface` / element-field build on ernie | < 250 ms, progress shown |
| 17 | `isolate` mask evaluation alone on ernie (4.7 M tets → `BitMask`) | < 100 ms |
| 17b | **Everything the UI waits for after an isolation change**: `isolate` + `extract_boundary` over the survivors + de-index when a de-indexed variant is live | scaled from #19 plus #16. Isolating ernie's GM leaves 1,337,567 tets (1,340,029 on the pre-2026-12-12 dataset) — row 19's workload — so **< 1.5 s + 250 ms**. Rows 17 and 17b must never be conflated: 17 is the predicate, 17b is the rebuild |
| 18 | `marching_cubes` 256×256×208 | < 1 s |
| 19 | Boundary extraction from `grey_Thalamus_TI.msh` (1,340,029 tets, 0 tris) | < 1.5 s WASM |
| 20 | Pointer-to-photon latency, orbit and slice scrub | ≤ 2 frames at the pinned cadence |
| 21 | `tracks_ifod2_200k.tck` (396 MB, 200 k streamlines, 33 M points) at the default budget, open to first frame | < 8 s (A) |
| 22 | Orbit 8 M tract points at 1 px, 2×DPR | ≤ 16 ms (A); `lineWidthPx > 1` is a user's choice and not held to this |
| 23 | `meshSample` on a head mesh, per million points | < 10 s; `volumeSample` < 500 ms |
| 24 | Orbit a MIP or a composite of `T1.nii.gz` (256×256×208, §7.3.1) filling a 1536² pane (a 768 px pane at DPR 2) | ≤ 8 ms at full resolution (A) |
| 25 | Slice scrub with a `slab` at the 64-tap cap on a 256³ volume, three 2D panes, 2×DPR 1440p | row 14's bar: 60 fps at full quality (A). 2.3 ms median `[M2Max]` (`docs/BENCHMARKS.md`, 2026-12-12) |

`scripts/bench.ts` pins `QualityLevel` to **full** so adaptive fallback cannot silently satisfy a bar it was
meant to be measured against, runs the cut at 20 offsets along the normal, and reports the indexed and
de-indexed variants' build times and byte counts separately.

### 9.2 Memory

wasm32 linear memory is hard-capped at 4 GiB, and **4032 MiB is the usable ceiling**. **It grows and never
shrinks** — there is no shrink instruction and Rust's wasm dlmalloc keeps freed pages, so `free(handle)` does
not return RSS. This is why §5 mandates worker-per-dataset with `terminate()`. wasm64 is out of scope:
`wasm64-unknown-unknown` is Tier 3 and needs nightly, and Memory64 also gives up guard-page bounds-check
elision.

**Two rules, because a mesh has two peaks.** The load path (input bytes + retained `Mesh`, input dropped
before `read_msh` returns) and the `buildTopology` path (retained `Mesh` + counting-sort transient +
`TetTopology`) are budgeted separately. They are not the same multiple of the file size.

| Arena | Budget |
|---|---|
| **Load path**, per dataset worker | **< 2 × file size** — ≤ 380 MB for `ernie.msh`, ≤ 480 MB for `Thalamus_TI.msh`, ≤ 800 MB for `ernie_TDCS_1_scalar.msh`, ≤ 1.0 GB for either SEEG mesh |
| **`buildTopology` path**, per dataset worker | **< 3.2 × file size** *live* — ≤ 600 MB live / ≤ 960 MB resident for `ernie.msh`, ≤ 1.6 GB live / ≤ 2.1 GB resident for either SEEG mesh |
| Renderer JS heap (ernie scene) | ≤ 400 MB; **no single ArrayBuffer > 1 GB** |
| GPU (ernie scene) | ≤ 500 MB |
| **Tractogram worker** | holds `12 B × kept points` + fields, never the file. `TRACT_DEFAULT_MAX_POINTS` = **8,000,000** (146 MB GPU at §7.4.1's 18 B/point). "Load full" asks for `TRACT_FULL_MAX_POINTS` = **25,000,000** (450 MB GPU), the most §9.2's 500 MB admits; a larger file stays a labelled subset, never a silent one. The UI always reads "displaying N of M" while N < M |

**Live bytes and resident bytes are two different numbers, and `wasm_heap_bytes()` reports the second.**
Because linear memory never shrinks, when the topology path allocates, the load path's freed input block is
still mapped and dlmalloc reuses only part of it — so the observable peak is the load path's resident total
*plus* the topology arena, not the larger of the two. `buildTopology` is not refused on any reference file.
What keeps the SEEG worst case at 1.56 GB live rather than 2.8 GB is exactly three choices: lazy topology,
counting-sort face extraction, and `TetTopology` without `tet_faces`.

**Component sizes for `ernie.msh`**, measured on the pre-2026-12-12 reference file (847,165 nodes; 1,177,213 tris; 4,722,625 tets; 9,509,557 unique faces; the current one has 797,287 / 1,113,887 / 4,463,007 / 8,982,046):
retained `Mesh` **149.1 MB** (nodes 10.2 + tets 75.6 + tet_tags 18.9 + tris 14.1 + tri_tags 4.7 +
gmsh_node_numbers 6.8 + tet_perm 18.9 + **gmsh_elm_numbers 0**), `TetTopology` 190.2 MB, counting-sort
transient 226.7 MB, plus the 184.2 MB input dropped before `read_msh` returns. `gmsh_elm_numbers` is 0
because §6.2's identity rule applies to every reference `.msh`; a file that *does* need explicit numbers adds
47.2 MB here and 126.3 MB on `ernie-seeg`, and both still fit.

One 512×512×416 volume costs 208 MB as R16 (416 MB as R32F) in VRAM **and the same again** on the CPU for
probes.

**One file's decompressed bytes are at most 2³¹ − 2²¹ = 2,145,386,496 bytes** (2026-12-17,
`packages/wasm/src/size-limit.ts`). The worker reads a file into one `ArrayBuffer` (§5), and Chromium
allocates none larger than PartitionAlloc's direct-map ceiling: on the packaged app a 2,144,000,352-byte
NIfTI opened and a 2,148,000,352-byte one failed with "Array buffer allocation failed" — after reading
all of it, at about 5× its size in peak memory. So `drain` reads the NIfTI-1/-2 or MGH header from the
first 544 decompressed bytes and refuses at once, `unsupported`, when the size it declares is over the
limit — naming the size, the grid and dtype, how many volumes fit and the `fslroi`/`mrconvert` that
extracts them — and refuses any stream that grows past the limit regardless. `tvx-nifti`'s inflate
stops at the same number.

**A series over that limit is read one volume at a time** (2026-12-18, `packages/wasm/src/framed.ts`).
When the header says NIfTI-1, NIfTI-2 or MGH, more than one volume, the header plus one volume within the
limit and at most 16 GiB in all, `drain` keeps each volume in its own `ArrayBuffer` as it streams past
(Chromium holds many of those; one worker held 4.09 GiB of them in a probe) and fingerprints them with
`tvxfp1` over the same windows `tvx_core` reads. The worker hands wasm a one-volume file: the series'
header with `dim[4..7]` (MGH: `nframes`) set to 1, then volume *k*, then anything after the voxels.
`volume_load_frame` swaps another such file in behind the same handle, refusing one whose grid or dtype
differs, so wasm holds one volume and the worker the whole file. Every op that names a `volumeIndex`
(§6.5) swaps the volume it needs in first and passes 0. `volumeFrame` always reads it and returns its
samples as `data`; the UI thread keeps volume 0's in `VolumeDataset.data` and the last four others in
`datasets/frames.ts`, and drops a frame's texture when it drops its samples, so such a series holds at most
five volumes on the GPU (an ordinary series keeps every frame it has shown). The probe, the voxel box, the line sampler and the ray pick read through
`frameSamples`, which answers `null` for one not yet arrived (a probe then shows the voxel without a value).
Refused on such a series: `volumeTensor` (the six components of a voxel are in six volumes, `unsupported`
with the reason; its probe then shows one value), a mesh isolated by it as a label volume (not offered), and
its use as a deformation field (§3; a warp that large does not occur). A file whose voxels continue in
gzip members Chromium does not read is refused with the `gunzip | gzip` that rewrites it, since wasm can no
longer inflate it whole; padding after a complete series is ignored. A `.mgz` is inflated by wasm, so it
keeps the limit.

---

## 10. Conventions

* TypeScript strict; ESLint + Prettier; no `any` in public APIs. Rust: `clippy -D warnings`, `rustfmt`,
  stable toolchain pinned in `rust-toolchain.toml`; **nightly is forbidden**.
* Commit messages: conventional commits (`feat(engine): …`). **Do not add `Co-Authored-By` trailers.**
* Every feature lands with tests per §11.
* Keep dependencies minimal; every new one needs a line in `docs/DECISIONS.md` **and** the coordination in
  §12.3.

---

## 11. Rendering verification

Rule 0: **an agent cannot judge a PNG; it can judge a number.** Every rendering feature ships **two** tests.
`docs/TESTING.md` is the operator's manual for both.

**(1) Analytic pixel assertion — the primary test.** The expected RGBA is computed from first principles,
never from a previous run, on a synthetic fixture. Backed by `engine.readPixel(viewId, x, y)`, with no PNG
round-trip:

```ts
expectPixel(view: ViewId, x: number, y: number, rgba: [number, number, number, number], tol = 1): void;
```

Examples that must exist:
* a synthetic 4×4×4 volume with `v = i` under colormap `gray`, `scale {kind:'linear', lo:0, hi:3}` ⇒ the
  pixel at the cursor is exactly `rgb(85,85,85)` ± 1;
* a 4-tet mesh with tag colours from a fixture LUT ⇒ the cap pixel is exactly the tag colour — the **0..255
  wire value**, which §4.1 requires to round-trip exactly through the engine's 0..1 representation;
* **three mandatory orientation tests** on an *asymmetric* synthetic volume (a bright cube in the
  left-anterior-superior octant only): the bright pixel is on screen-**left** in neurological and
  screen-**right** after `setRadiological(true)`, in each of the three 2D views.

**(2) Golden PNG — regression only.**
* Captured **only** under headless Chromium/SwiftShader, fixed canvas size, `deviceScaleFactor: 1`,
  `aa: 'off'`, `deterministic: true`, with `@playwright/test` pinned to an exact version (it pins the
  SwiftShader build).
* Stored per renderer class under `packages/engine/test/golden/<swiftshader|angle-metal>/`, the class taken
  from the live context (`isSoftware`), never from `process.platform` and never from `headless`.
* Compared with `maxDiffPixelRatio: 0.002` and `threshold: 0.15` — never byte equality; SwiftShader's LLVM
  JIT is not bit-identical across arm64 macOS and x86_64 Linux.
* **`ubuntu-24.04` is the golden authority** (§12). The macOS job runs the same tests at a looser ratio; a
  golden that passes on macOS and fails on ubuntu must be **regenerated on ubuntu**.
* **The golden authority does not have `EXT_texture_norm16`** (§7.1), so every golden pins the R32F/R8 branch
  of the §6.1 ladder — a float32 T1 is R32F in every captured PNG and R16 in the shipping renderer, a
  different quantisation in the very test named "Float volume not black". Goldens therefore cannot cover the
  primary format path; that coverage comes from analytic `expectPixel` tests run **twice** on the
  macOS/ANGLE leg, once with `forceCaps` unset and once with `forceCaps: { norm16: false }`, asserting the
  same physical value within each format's own tolerance. Same pattern as `forceDiscardClip`.
* Regenerating a golden requires a commit body stating **what changed visually**. "Regenerate goldens" is not
  a commit message. Two locks make this deliberate: `updateSnapshots: 'none'` unless
  `TETRAVOX_UPDATE_GOLDENS` is set (so a *missing* golden is a failure, not a silent capture), and
  `expectGolden()` refuses to run in any update mode without that variable.
* Every golden includes the §8 2D chrome (orientation letters, corner info, RAD/NEU badge) and the colour
  bars.
* **A golden captured on a developer's machine is a proposal; ubuntu decides.** `docs/TESTING.md` §3 has the
  loop: CI's failure artefact carries the `*-actual.png` the authority rendered, and that file — not a local
  capture, and never a `-u` re-run — is what gets committed.

**(3) A pane-scale reference renderer.** `expectPixel` proves one pixel; nobody hand-computes 147,456 of
them, and a golden only says "the same as last time". `scripts/reference/` is a second **rendering path** for
§7.3's slice compositing, in pure Python (numpy + nibabel + scipy, no imports from `packages/`), which a test
can point at the **same scene** the engine drew and diff against. It is an independent *path* over a
**shared display model**: the affine, sampling, the anchor and the compositing loop are re-derived from the
prose; the value gate and the colour tables are ported from — and in the tables' case parsed out of — the
TypeScript, so a logic error inside `bakeScale` would be reproduced rather than caught. What guards those is
(1). Tolerances: mean `|Δ| ≤ 2/255` over the footprint mask, ≤ 1 % of footprint pixels above 8/255 on any
channel, and outlines by dilation-tolerant IoU ≥ 0.9.

**Fixture expectations.** `scripts/gen-fixtures.py` writes `testdata/manifest.json` and **commits** it, so
Rust tests assert numbers without needing Python at test time. **Every number in it comes from an
independent reader, never from the writer beside it**: nibabel for NIfTI / MGH / GIfTI / FreeSurfer,
SimpleITK for NRRD / MetaImage (it loads LPS; the manifest stores the RAS affine after the x/y flip),
`simnibs.mesh_io.read_msh` for Gmsh v2.2, the Gmsh Python API for Gmsh v4.1, STL/PLY/OBJ and the ascii
legacy `.vtk` / `.off` / MEDIT `.mesh`, and meshio for VTK legacy + XML and MEDIT (Gmsh 4.14 reads no VTK XML
and no binary legacy VTK; each such gap is a `readerNote` in the manifest). The
handful of expectations no third-party reader produces are marked `"groundTruth": "authored"`. Reference
values for the *real* dataset come from `scripts/refvalues/` and are transcribed into `AGENTS.md`.

**Named tests that must exist (each pins a decision that has already been misread once):**

| Test | Asserts |
|---|---|
| Overlay compositing, 2D | A continuous-scalar overlay over `T1.nii.gz` on an **oblique 2D view**: the overlay's visible pixel count within its own footprint is **exactly 100 %**, asserted as independence over every pixel of the pane (the composite must not change when the layer underneath is hidden or re-windowed). A percentage tolerance would let the coplanar-depth bug ship. The file must be a **continuous scalar** — a label volume takes §7.3's `R8UI` + palette branch instead, where opacity is decided per label |
| Overlay compositing, 3D | The same pair on an oblique plane **in the 3D view** (`showIn3D`), same exact-100 % count under `depthFunc(LEQUAL)`. This is what pins §7.3's shared-plane-geometry rule |
| Label outline zoom | A label volume in `outline` mode at 0.05, 1.0 and 5.0 mm/px: measured perpendicular thickness in **[0.8, 2.9] px** and ≥ 99 % coverage of the fill boundary at each. A voxel-space regression blows the upper bound immediately (12.87 px at 0.05 mm/px). Thickness is twice the median Euclidean distance transform on the band's **ridge**, which has no preferred direction — a run length along a screen axis reads the band's oblique crossing instead |
| Clip-path equivalence | Every clip golden runs twice — `gl_ClipDistance` and `TETRAVOX_FORCE_DISCARD_CLIP=1` — asserting identical pixels |
| Cap diagonal | Axial cut of ernie through the centroid: a pixel assertion in a region containing a known 2-2-split tet shows **no diagonal**, plus a whole-image edge-pixel count against a golden |
| Pick | Double-click a fixed pixel on the scalp of ernie tag surfaces: returned `world` within 1 mm of the reference point, cross-checked by `locate` returning a tet with tag 5; all three 2D slice indices changed as expected; a background click returns `null` |
| Oblique slice | `mode:'oblique'`, `normal = normalize([1,1,1])`, `T1.nii.gz` alone, asserted at named pixels — the derived-plane maths and the slice shader with nothing else in the frame; then the same view with a `MeshLayer` at `contoursIn2D: true` over it |
| Float volume not black | Load the real float32 `T1.nii.gz` and assert a non-black pixel at a known intracranial voxel. Catches the whole `floatLinear`/format-ladder class |
| Transparency (i) | Scalp tag 1005 at opacity 0.35 over opaque GM tag 1002 coloured by a field: **no dark rim** from double-blended back faces |
| Transparency (ii) | GM tag 1002 at opacity 0.5 with an opaque 10 mm sphere at a deep target, diffed against a CPU per-fragment-sorted reference render, reporting max per-pixel delta. This is what decides whether `twoPhase` is enough or depth peeling must land |
| Surface invariant | `tag_surfaces(ernie.msh)` equals the exterior ∪ tag-differing-interior face set exactly: 112,064 + 1,001,823 = 1,113,887 (reference dataset since 2026-12-12); and on `ernie-seeg.msh`, where present, 202,318 + 2,427,261 = 2,629,579 |
| Cut index equivalence | `plane_cut` output is byte-identical with and without `TetBlocks`, for an axial and an oblique plane on ernie |
| qfac | The qform rebuilt from `T1.nii.gz`'s quaternion with `qfac = −1` equals the sform to < 1e-4; dropping `qfac` gives max abs error 2.0 |
| Face-key width | A synthetic mesh with ≥ 2²¹ nodes, plus `ernie_seeg.msh` where present, extract the correct boundary (a u64 packed key silently deletes faces there). The reference dataset since 2026-12-12 has no mesh over 2²¹ nodes, so there only the synthetic half runs |
| Scale bar | The drawn bar is exactly `mm / mmPerPx` pixels long, read off the framebuffer at two zooms |
| Glyphs | Against a numpy reference over `ernie_TDCS_1_scalar.msh`: set equality on the sampled element numbers, origins within 0.01 mm, directions within 1°, lengths equal to the scaling model's |
| Surface contours | `lh.pial.gii`'s three axis-plane contours against a nibabel + numpy reference: segment counts and total contour lengths (skipped where the dataset has no `lh.pial.gii`, as the reference has not since 2026-12-12) |
| Points ghost | A points layer at `offPlaneOpacity: 0.6` over a **known** slice pixel: the off-slice point's pixel is `src·0.6 + dst·0.4` of the layer colour over the tag colour, computed from first principles, and the SAME source over the background where the fixture hides its other tag — so a "ghost" implemented as a fixed dimmed colour passes the first and fails the second. Absent, the same point draws nothing at all. `shape: 'dot'` ghosts at its constant 4 px radius at two zooms an order apart |
| Standing solids | `points-solids.spec.ts` (2026-12-16): a UV sphere of radius 80 mm, orthographic, 24 px/mm. Per solid, seated by the worker: along the axis the centre pixel is `(0.82·c + 0.12)·255 ± 2`; from the side the silhouette is `solidHeight · R` high within 1.5 px; no background pixel between the skin's silhouette and 0.06 R above it across 0.95 R (fails with the skirt at 0); the housing edge has a channel ≥ 25; from below with the head hidden, the base centre is `0.82·c + 0.12` and its rim the housing (the colour for `disc`). Far side of a 0.3 / 0.9 head: `a·head + (1 − a)·electrode` within 2; near side unchanged by the head's opacity. `sphere`: centre `c`, the 0.8 R ring `c·(0.25 + 0.75·0.6)`, R above the skin from the side, and a ball 2 mm sunk into the skin shows `c` at its centre with the skin at 3.8 mm, which only true depth gives. A stim electrode 9 mm off the skin: `pointAtScreen` hits the drawn solid's middle and not the file's position, the selection ring's centre is the middle within 3 px, and its name is drawn above the foot; in a slice the name is above the file's position. An unknown shape draws the ball. Goldens `points-solid-{disc,eeg-electrode,stim-electrode,sphere}`. The seat: `seat.rs` unit tests (plane, reach, sphere normals, two tags, skin over a nearer skull, what sticks out of the scalp, the winding vote with `centre` outside, mixed winding, zero-area triangles, absurd coordinates and radii), `seat-wasm.test.ts` (absurd and infinite points and radii in the real wasm32 module), `point-seat.test.ts` (per-point choice, a net's own head, outermost box, carrying a seat, the tracker's requests and frames, where ring and names go) and `seat_points_matches_simnibs_on_ernie` against `scripts/refvalues/seat_refvalues.json`: SimNIBS `project_points_on_surface` feet for GSN-HydroCel-185 displaced +4 / −3 mm (any tag) and 5 mm inwards (skin only, with `outermost`) within 1e-3 mm, and every shipped `.geo` net's normals facing the side SimNIBS's tetrahedra call outside |
| Point selection ring | The ring's **radius is measured off the framebuffer**, the way the scale bar's length is: every pixel of `OverlayTheme.select` around the point is `disc + 2 px` from its centre, for an on-slice disc and for a ghosted one (which has no cross-section, so only its full radius can produce a ring). A culled point and a stale index draw **no** ring, and a hover ring that names the selected point is dropped |
| Names as labels | `labelSource: 'names'` drawn and **decoded back out of the framebuffer** with §11's glyph matcher; with `labelSource` absent the same layer decodes its `labels` array instead. A ghosted point's disc is drawn and its name is not, which is the 2D-rule divergence §4.4 and §7.2 state |
| Mark tools | `marks.spec.ts`: real drags in an axial pane of `vol_asym.nii`. The stroke colour is at named pixels along a pen stroke, a lasso's four sides and an arrow's shaft and head, and **absent** one slice off; the lasso's area equals `300·240·mmPerPx²` from the pane geometry, and its label, decoded from the framebuffer, prints that number; the arrow's label decodes to the text committed; pen and lasso are drawn in the 3D pane; a two-run pen stroke keeps ≤ 4 points. Golden `scene-marks`. Selection and hiding (2026-12-12): `annotationAt` names the stroke on it and 5 px off it, the measurement on its line and nothing between; the selected stroke is `OverlayTheme.select` at a named pixel with no pen-coloured pixel left; `marks: false` leaves no pen pixel on screen or in a screenshot, keeps the mark and answers no hit. Golden `scene-marks-selected` |
| Thumbnails | `compare.spec.ts` (2026-12-12): an in-page 512² × 3 volume of 0.5 mm voxels, a 60 mm disc of a 40 ± 60 voxel checkerboard on a −1000 plateau. In a 0–80 window its thumbnail's disc radius is 26–32 px (framed on the disc over 94 % of 64 px, not on the 256 mm volume), fewer than 2 % of the inner pixels stray more than 28 from mid-gray (one sample per pixel: 58 %), the badge corner is background, and a measurement and a mark on its plane leave the bytes unchanged. Sixteen points on an 80 mm ring outside their dataset's box give ≥ 24 pixels of their colour. `frameLayer` fits the disc to 94 % of the pane and moves the cursor only from outside it. No golden: a thumbnail is not on the canvas the golden harness photographs |
| Point tool | The drag is asserted as an identity derived from §3 rather than from the engine: a 40 px drag moves the contact `40 · mmPerPx ± 0.05 mm`, the same claim §11 makes of the measurement tool from the other side. Around it, the grammar: in `place` mode **every** click appends (three clicks, three points, none of them a hit test); in `select` mode a press at 0.9 r grabs and one at 1.1 r + the 8 px floor does not; exactly **one** `dragEnd` per drag from each of the three gesture exits, `pointercancel` included; the selection survives an `updateLayer` that replaces `points` and is `cleared` when its id is not in the new array; `Esc` walks `place` → `select` → off; and arming the point tool turns measure mode off |
| Raycast MIP | `testdata/raycast_box.nii.gz` seen along −z through an orthographic camera: the constant column is exactly `LUT(100.5)`, the layered column (100.5, 127.5, 50.5 in ray order) is `LUT(127.5)` — not its first value, not its last — and outside the box and over cleared zero voxels is the background, on R16, R32F and R8 (`forceCaps`), every expected number from `testdata/manifest.json`'s nibabel read-back. Absent `raycast` and a label volume draw nothing. **Composite:** nearest sampling, the constant column at the ramp's top is `c·α + bg·(1 − α)` with `α = 1 − exp(−σL)` and `L` the manifest's path length, on `raycast_box` (1 mm voxels) and `raycast_box_fine` (0.5 mm, so half the step) within 1–2 codes on all three formats, and the two pixels agree. **Depth:** an opaque point inside each column, 4 mm under its top face — the layered column's 100.5 | 127.5 boundary — makes the MIP read `LUT(100.5)` and the composite `c·α(4 mm) + point·(1 − α)`, with and without MSAA, and the frame raises no GL error. **Own window** (2026-12-12): with `raycast.scale` the MIP columns are `LUT` over that window, not the layer's, and re-windowing the layer leaves them byte-identical; golden `volume-raycast-own-window` |
| Raycast pick | In-page 48³ volumes seen along −z through an orthographic camera (`test/e2e/volume-raycast-pick.spec.ts`): a click on a MIP of `100 − \|p − B\|` sets the cursor to the pixel's ray at B's depth within 0.5 mm; a Translucent ball of radius R with a step ramp of density `d` lands `ln(1 − A/2) / ln(1 − d)` below its top, `A = 1 − (1 − d)^chord`, within 1 mm; an opaque `iso3d` sphere in front of the render wins the click and, hidden in the pane, does not; `pickable: false`, hidden and `layerVisibility` answer nothing. No golden |
| Bounded local reads | `sampleVoxelBox` / `peakCentroid` against **numpy twice**: on `testdata/ct_shafts.nii.gz` (three depth electrodes, 3.5 mm pitch, anisotropic spacing so the per-axis half-extent differs, `HU + 1024` on disk so a forgotten `scl_inter` is off by exactly 1024) through `testdata/manifest.json`, and on `m2m_ernie/T1.nii.gz` through `scripts/refvalues/voxelbox_refvalues.json`. Box `ijk0`/`dims`/min/max/sum plus five spot values a transposed window cannot reproduce; the centroid to 1e-4 mm; and the property numpy cannot check — a click 0.8 mm off a contact lands within 0.15 mm of it. Two cases exist for the **parity** rule alone: `off-toward-neighbour`, a mislocalised click where Slicer's `rad_vox` and `ceil` answer 0.86 mm apart, and `default-radius`, the one T1 query with a non-integer radius (on 1 mm spacing every integer radius makes the two rules agree) |

---

## 12. CI and packaging matrix

### 12.1 Jobs

| Job | Runner | Does | Notes |
|---|---|---|---|
| `test` | `ubuntu-24.04` | `cargo test --workspace`, `cargo clippy -- -D warnings`, `pnpm wasm`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm e2e` | **Golden authority** (§11) |
| `test` | `macos-latest` | same | goldens compared at a looser ratio; **push to `main` and `workflow_dispatch` only** |
| `package` | `macos-latest` | `.dmg` + `.zip` **arm64 and x64** | one runner: the config builds both slices, and the smoke test runs the x64 one under Rosetta. macOS has no working software-GL fallback, so a GPU-less Intel runner could build the slice but never render it (docs/RELEASING.md §7) |
| `package` | `ubuntu-24.04` | `.AppImage` + `.deb` + `.tar.gz` x64 | **Linux artefacts are never built on macOS** |
| `package` | `windows-latest` | `.exe` (nsis) x64 | electron-builder makes this from macOS/Linux too — only *signing* needs wine — but this is the only runner that can launch it |
| `package` (optional) | `ubuntu-24.04-arm` | `.AppImage` arm64 | not built today |
| `docs-guard` | `ubuntu-24.04` | `scripts/check-frozen-docs.mjs` on the merge-base diff, plus its own `node --test` fixtures | **`fetch-depth: 0`**; its own job, so it reports before `test` finishes |

**macOS and Linux are the priority platforms; Windows is optional.** The Windows leg is carried
because it costs nothing — a stock `windows-latest` builds an unsigned NSIS installer with no extra
tooling — and both workflows mark it `continue-on-error`, so a Windows failure never blocks a
macOS/Linux release.

The `package` matrix lives in **two** workflows over one definition of the work. `ci.yml`'s `package`
job runs on every push to `main` (and on `workflow_dispatch`) and uploads workflow artefacts, so
`main` always has downloadable builds. `release.yml` runs on a `v*` tag in three stages —
`create-release` makes a **draft** Release first, four `build` jobs attach their own artefacts to it
as each finishes, and `verify` fails if a required asset is not actually attached. Creating the
Release up front is what lets a fast platform publish without waiting for a slow one; `verify` is what
catches a leg that went green and uploaded nothing.

Artefact names are `Tetravox-<version>-<os>-<arch>.<ext>` on every platform and target, where the arch
token is each ecosystem's own spelling of x64 (`x86_64` for the AppImage, `amd64` for the deb).
`docs/RELEASING.md` is the operator's manual: cutting a version with `scripts/release.sh`, the
notarisation switch, the Docker path for Linux artefacts, and what the smoke test does and does not
claim.

**When each `test` leg runs.** The macOS leg is gated by the **matrix itself** —
{% raw %}`os: ${{ github.event_name == 'workflow_dispatch' && fromJSON('[…, "macos-latest"]') || fromJSON('["ubuntu-24.04"]') }}`{% endraw %}
— and **not** by a job-level `if:`: the `matrix` context does not exist in `jobs.<id>.if`, so an `if:`
reading `matrix.os` is an **invalid workflow**, not a false condition, and the run fails in 0 s with no jobs
at all. GitHub bills macOS at **10×** the Linux rate on a private repo, and the golden authority is ubuntu,
so a pull request is already gated on the runner whose pixels decide. macOS remains a hard gate on `main` —
including the packaged `.dmg` e2e, which exists nowhere else — so a PR green on ubuntu can still turn `main`
red; that is the accepted cost.

The `test` job carries **`timeout-minutes: 45`**, and it is part of the same policy. A green leg is ~8 min on
ubuntu and ~5 min on macOS, so the cap never touches a working build; it exists because this suite's
characteristic failure is not a hang but a **slow-motion pile of timeouts** — an engine page that never
publishes `window.__tvxEngine` fails ~120 Playwright tests at 30 s each, on each project, and bills every
second. One such run spent 3 h 14 m of macOS runner time for a defect visible in its first minute.

Every `package` job ends with an **artefact smoke test**: launch the packaged binary with a CLI arg pointing
at a fixture and assert it exits 0 after rendering one frame. That is `scripts/smoke-artefact.mjs` — `--job`
on two committed synthetic fixtures, then `job-result.json` must be `ok` with a real PNG on disk. `--job` is
what makes it CI-safe: it is forced offscreen and is exempt from the single-instance lock, so it needs no
display manager and takes no developer's focus.

**The Windows leg claims less, on purpose.** A hosted `windows-latest` runner has no GPU and no compositor,
so rather than go green on a vacuous render it runs `--version-only`: launch, print a version, exit 0.
Windows is therefore *built and launch-verified* every release, and *rendering on Windows is not covered by
CI* — a real gap, recorded rather than papered over.

**The `docs-guard` job** enforces two rules this file has always stated and could never check.
First, **§12.3**: a frozen interface path in the merge-base diff without **both** `ARCHITECTURE.md`
and `DECISIONS.md` in the same diff fails the job. Both, because one says what the interface now is
and the other says why it changed, and a repository with one and not the other has lost the half
nobody wrote. Item 5 of §12.3 — the Rust signatures — is deliberately *not* enforced by path: it is
a rule about signatures spread over many files, and a `crates/**` trigger would fire on every
implementation change and teach everyone to ignore the job. Item 6 — `modules/host.ts` — **is**
enforced by path from the day it was frozen (2026-08-30), for the reason the four before it are: for
a file that *is* the interface, "the file changed" and "the interface changed" are the same event.
Second, **§13.1**: every extension
manifest's `docs` heading must exist as a `## ` section in `docs/USER_GUIDE.md`, in
`website/scripts/sync.mjs`'s `GUIDE_PAGES`, **and** as a `/guide/<slug>` entry in
`website/.vitepress/config.ts`'s sidebar. The first two because the website's splitter throws on a
section it has no page for — a late, confusing failure this turns into an early, specific one. The
third because nothing else can check it: the sidebar is hand-written, `sync.mjs` neither generates
nor validates it, and `ignoreDeadLinks: false` only catches a sidebar entry with no page, never a
page with no sidebar entry — which builds cleanly and ships linked from nothing. §13.7 item 3 has
always required all three; since 2026-08-30 the job enforces all three.

It is a **separate job** rather than a step of `test` because `actions/checkout@v5` fetches one
commit by default and a merge-base diff needs the history, and because "you changed a frozen
interface and not its documentation" is something a reviewer should read before the test legs
finish. It costs about twenty seconds — node, a diff, two file reads — and no toolchain. With no base
to compare against (a `workflow_dispatch`, a local run) it says so and checks only the rule that
needs no diff; a guard that failed when it could not do half its job would be switched off within a
week. Its own fixtures run first, in the same job (`scripts/check-frozen-docs.test.mjs`, `node --test`).

`pnpm package` on a developer machine produces that platform's artefacts only; Linux artefacts come from CI
or from `scripts/package-linux.sh`, which runs electron-builder inside `electronuserland/builder` with the
wasm pre-built on the host.

### 12.2 Environment pitfalls encoded in the scaffold

* pnpm 10 does **not** run dependency lifecycle scripts by default, so esbuild installs without its platform
  binary and Vite fails with an error that never mentions pnpm. Root `package.json` therefore carries
  `"pnpm": { "onlyBuiltDependencies": ["esbuild", "electron"] }`.
* **`electron`'s binary arrives differently on either side of major 42, and the floor is 42 for that reason
  too.** `npm view electron@<v> scripts` returns `{ postinstall: 'node install.js' }` for 38–41 and
  **nothing** from 42 onward. So on 38–41 the ~100 MB binary is fetched by a `postinstall` that pnpm 10 skips
  — leaving `pnpm exec electron --version` **failing** rather than downloading — while from 42 it is fetched
  on first launch. `onlyBuiltDependencies` covers the first case and is a harmless no-op in the second. CI
  caches `~/.cache/electron` and `~/.cache/ms-playwright` and runs an explicit `pnpm exec electron --version`
  warm-up step **before** the e2e job either way, so a download failure is its own red step. **On Linux it is
  `electron --no-sandbox --version`**: the `chrome-sandbox` helper in the npm tarball is not root-owned
  setuid, and Chromium aborts rather than run unsandboxed — even for `--version`.
* An **Xvfb** is started on the Linux runner and exported as `DISPLAY`; the step waits on `xdpyinfo` first,
  so a display that never came up is a red Xvfb step rather than an unexplained Electron crash three steps
  later.
* **`TETRAVOX_TESTDATA` is unset in CI**, and a step asserts it — real-data tests skip by design.
* Gate: **a clean clone with an empty pnpm store reaches `pnpm e2e` green.**
* macOS signing: Developer ID + notarisation are **live in `release.yml`** (the four secrets are set;
  `docs/RELEASING.md` §4) and a documented fallback keeps unsigned local/fork builds working
  (`scripts/electron-builder.sh`). §12.4's in-app updates ride on the signature — a dev tree's updater
  mode is `'off'`, and a packaged-but-unsigned local build checks but cannot complete a macOS
  install (Squirrel refuses the swap, surfaced as an error). `electron-builder` is pinned to an exact patch version.
* Linux: the AppImage needs `--no-sandbox` or a correctly-owned `chrome-sandbox`; the app detects
  `caps.isSoftware` and surfaces it in the status bar rather than silently running at 2 fps.

### 12.3 Interface and dependency freeze

**Frozen. Changing any of these requires an ARCHITECTURE.md edit in the same commit:**

1. `packages/protocol/src/index.ts` — §6.5.
2. `packages/engine/src/scene/types.ts` — §4.1–§4.6, zero imports.
3. `packages/engine/src/api.ts` — §4.7, plus `MockEngine` satisfying it with no GL.
4. `packages/wasm/src/index.ts` — the client interface; `pkg/tvx_wasm.d.ts` stub committed so `tsc` works
   before the first wasm build.
5. Every Rust signature in §6.0–§6.4.
6. `packages/app/src/renderer/src/modules/host.ts` — §13.1's `ModuleHost` / `ModuleInstance`, frozen from
   2026-08-30 at `MODULE_HOST_VERSION = 1`, when the wiring commit made `tool`, `files` and
   `scene.peakCentroid` real. It is the surface every extension is written against and the one a
   worker-hosted stage 2 (§13.8) would have to honour, so it changes the way `api.ts` does. The
   **manifests** it is paired with (`packages/app/src/modules/**`) are not frozen but are typechecked by
   all three tsconfigs — `tsconfig.node.json`, `tsconfig.web.json`, `tsconfig.e2e.json` — because main
   validates a job action against them before a window exists, and a manifest that only the renderer
   compiled would fail in the process that has no way to report it.

Additive changes are the normal case and are still edits: a new optional field, a new appended op, a new
facade member. **Absent must always reproduce the previous behaviour**, so a scene file or a build that
predates the addition still works — that is what makes "additive" a real guarantee rather than a label.

**Dependency freeze.** Adding a dependency is a coordinated change with both lockfiles regenerated, not an
incidental one, and it needs a line in `docs/DECISIONS.md`.

| Rust | Purpose |
|---|---|
| `thiserror` | `tvx_core::Error` |
| `flate2` (default-features off, `rust_backend`) | gzip **and** zlib inflate — GIfTI `GZipBase64Binary` is zlib |
| `quick-xml`, `base64` | GIfTI |
| `byteorder` | endian-explicit reads (Gmsh binary, FreeSurfer big-endian) |
| `wasm-bindgen` (exact), `js-sys` | `tvx-wasm` |
| `serde`, `serde_json` | meta/criteria JSON across the boundary; TRX `header.json` |
| `criterion` (dev) | benches |

| Node | Purpose |
|---|---|
| `react` (19), `react-dom`, `zustand`, `gl-matrix`, `tailwindcss` (4), `postcss`, `autoprefixer` | UI + math |
| `typescript` (~5.9, **not 7**), `vite` (^7), `electron-vite`, `esbuild` | build. TS 7 is the Go-based compiler and `typescript-eslint` peers `<6.1.0`; `electron-vite` peers `vite ^5 \|\| ^6 \|\| ^7` |
| `electron` (≥ 42, pinned major), `electron-builder` (exact patch) | shell + packaging |
| `electron-updater` (^6) | §12.4's in-app updates: reads the release feed, downloads, sha512-verifies and installs. electron-builder's sibling, so the feed files that CI attaches are the ones it expects. Bundled into `out/main` (`electron.vite.config.ts` excludes it from dependency externalization) because the packaged app ships no `node_modules` |
| `vitest`, `@playwright/test` (exact version — pins SwiftShader) | tests |
| `eslint`, `prettier`, `typescript-eslint` | lint |

**`pnpm-lock.yaml` and `Cargo.lock` are never merged.** On conflict, take `main`'s version and re-run
`pnpm install` / `cargo check --workspace` to regenerate. Worktree branches rebase on `main` before merge.

### 12.4 In-app updates

**Opt-in, never unattended** (2026-08-31; the DECISIONS.md entry of the same date narrows §1's former
"auto-update" non-goal). The app notices a published GitHub Release, says so — an info toast once, a
status-bar pill for as long as it stays true — and does nothing further until the user clicks.

* **Feed.** electron-updater's GitHub provider (`idossha/tetravox`), stated in `electron-builder.yml`'s
  `publish:` block. That block does **not** publish — `--publish never` stays hard-coded in
  `scripts/electron-builder.sh`, and `release.yml`'s own steps remain the only uploader — it embeds
  `app-update.yml` in every packaged app and has electron-builder write `latest-mac.yml` / `latest.yml` /
  `latest-linux.yml` into `release/`, which the release legs attach beside the installers and `verify`
  requires (mac and linux; `latest.yml` is optional exactly as the Windows leg is). A **draft** Release is
  invisible to the feed, so §12.1's human gate is also the update gate: nothing is offered until Publish.
* **Modes** (`main/updater.ts#updateMode`, from facts at launch, never from preference): `'inplace'` —
  macOS (the signed zip beside each dmg is the update artefact; Squirrel.Mac also checks the code
  signature), Windows NSIS, Linux AppImage (`APPIMAGE` set); `'notify'` — a `.deb`/`.tar.gz` install,
  which only reads `latest-linux.yml` over `net.fetch`, compares, and offers the Releases page;
  `'managed'` — a host-managed launch that names a request file (below): the `'notify'` check,
  and a click that hands the install to the host;
  `'off'` — a dev tree (`!app.isPackaged`), every `--job` run, and a managed launch without a request
  file. (A *packaged* unsigned build —
  a contributor's own `pnpm package` — is `'inplace'` and checks; on macOS Squirrel then refuses
  the unsigned swap at install time, surfaced honestly as an 'error' status.)
* **Flow.** A launch check (a few seconds after ready, gated by the `checkForUpdates` setting, silent
  about `skippedUpdateVersion`) pushes one status. Download happens on click (`autoDownload: false`),
  with progress statuses; install happens on click (`quitAndInstall`) — and a downloaded update also
  lands on the next ordinary quit (`autoInstallOnAppQuit: true`), so "Later" is a real answer. A manual
  check (File ▸ Check for Updates…) ignores and clears the skip: asking again is un-skipping. Artefact
  integrity is the feed's sha512 per file, verified by electron-updater before install.
* **A Windows build carries no `publisherName`** (2026-11-06). With one, electron-updater demands a
  signature that validates on Windows from that publisher, and the only certificate here is Apple's, so
  every update is refused. The value is fixed in the installed copy, so a mistake strands that copy
  until a manual install. `scripts/electron-builder.sh` withholds the certificate,
  `scripts/electron-builder.test.mjs` proves it in `docs-guard`, and `verify` will not publish a zip that
  names a publisher (`docs/RELEASING.md` §5).
* **IPC** is §5 rule 14. **Settings** are two ordinary `settings.json` keys (`checkForUpdates`,
  `skippedUpdateVersion`), both renderer-writable — a skip is a preference, not a capability.
* **Tests.** `updater.test.ts` injects the `UpdaterImpl`/`fetchImpl` seams and asserts the refusals
  above; electron-updater itself is loaded only in a packaged `'inplace'` build, by dynamic import.

**Managed mode is a public, versioned API** (2026-09-22): any application (the *host*) may ship
and manage its own private copy. [`docs/MANAGED-MODE.md`](MANAGED-MODE.md) is its specification —
environment variables, activation table, the request/receipt protocol v1 with JSON Schemas, the
host's duties, security and platform notes, and the stability promise — and this section only
summarises it. A host sets `TETRAVOX_MANAGED_BY` (display text) when launching its copy. That launch
never downloads or installs anything itself: the host owns the files and version changes, so the
app cannot replace a pinned installation. A host that also sets `TETRAVOX_MANAGED_UPDATE_REQUEST`
to an absolute path gets `'managed'` mode: the launch check, the skip and the Software Update dialog
work as usual, and **Update to X** asks about unsaved edits, writes
`{protocol: 1, action: "update", id, version, current}` to that path (a temporary file renamed into
place), waits up to 15 s (`MANAGED_RECEIPT_TIMEOUT_MS`) for `<path>.receipt.json` with the same `id`,
and quits on `ok: true`. An `ok: false` receipt's `error` is shown and the app stays open; no receipt
withdraws the request and says the host did not answer. What gets installed is the host's choice (it
verifies and relaunches); the request is consent, not an instruction. Without the request variable
the dialog only identifies the host, as before — so a host predating the handshake is unaffected.
Both variables, the activation rule, the request and receipt fields, `protocol: 1`, the receipt name
and the 15 s deadline change only additively; a breaking change is a new protocol a host opts into.
`updater.test.ts` "managed mode public contract v1" reads the schemas and examples out of
MANAGED-MODE.md and holds the code to them. Windows builds
include a portable x64 ZIP for manager-owned extraction as well as the ordinary NSIS installer;
the ZIP avoids NSIS registry-driven replacement of an unrelated standalone installation.

---

## 13. Extensions

An **extension** is a first-party tool: bigger than a toolbar toggle, smaller than a second application,
owning one kind of data end to end — its own panel, its own keys, its own files, its own undo. It is a
versioned `manifest.json` plus `index.js`, **installed at runtime** through File ▸ Extensions… (§13.8);
nothing ships inside the application (the bundled tier was removed 2026-08-31), and the one compiled-in
entry is the test fixture `tetravox.hello`, reachable only behind the `?modules=` launch query. The sEEG
contact editor is the first product extension; DBS leads, ECoG grids and an ROI tool are the shape of the
next ones. §1's "plugins" non-goal is **narrowed, not withdrawn**: third-party code is still out of scope,
and §13.9 says what admitting untrusted code would cost.

*A note on names (2026-08-31):* the product word is **extension**, everywhere a user or a document reads.
The word `module` survives in the machine surfaces that predate the rename and are frozen against published
extensions and user state — the manifest's keys, the `ModuleHost` API, `tetravox://module`,
`~/.tetravox/modules/`, `@tetravox/module-sdk`, the job-file action `"type": "module"`, the Python
`Job.module()` — and in internal identifiers and file names that mirror them. Those are wire and disk
formats, not vocabulary.

The rule this section exists to hold: **an extension is a directory and one line in a registry.** Nothing
extension-specific may appear in `Shell.tsx`, `Toolbar.tsx`, `keymap.ts`, `StatusBar.tsx` or `controller.ts` —
the shell reads every extension-specific fact out of a manifest. `modules.test.ts` is what keeps that true.

### 13.1 What an extension is, and where it lives

```
packages/app/src/modules/manifest-types.ts        # ModuleManifest, ArgShape — no DOM, no node:
packages/app/src/modules/<id>/manifest.ts         # data only; read by main, the renderer AND scripts
packages/app/src/modules/manifests.ts             # MANIFESTS — the main-safe barrel
packages/app/src/renderer/src/modules/host.ts     # ModuleHost / ModuleInstance — FROZEN, §12.3 item 6
packages/app/src/renderer/src/modules/registry.ts # [{ manifest, load: () => import('./<id>') }]
packages/app/src/renderer/src/modules/hostImpl.ts # createModuleHost — the ONLY file that sees both sides
packages/app/src/renderer/src/modules/<id>/…      # index.ts, Panel.tsx, kernels, tests
```

**A manifest is data, and that is load-bearing.** `main/job.ts` validates a `type: "module"` job action
against `MANIFESTS` **before a window exists** (§13.6), which is what lets a job file report every problem at
once. So manifests carry type annotations and object literals only — erasable syntax, no enums, no namespaces
— and are typechecked by **all three** tsconfigs: `tsconfig.node.json` (no `DOM` in `lib`, so naming a DOM
type is a compile error), `tsconfig.web.json` and `tsconfig.e2e.json`. A vitest reads the sources back and
fails a manifest that imports anything outside its own directory.

**Ids.** An extension id is `<vendor>.<name>` (`tetravox.seeg`). Command, reader, writer and operation ids are
**unprefixed inside a manifest**; the host namespaces them as `<moduleId>/<id>` wherever they leave the
extension, so a manifest never repeats its own id and two extensions may both declare `save`.

**`ModuleHost` is the whole surface.** Scene reads and writes are **synchronous** — they are calls into the
engine through the controller, exactly as every §8 panel's are — and only files, dialogs and confirmations are
promises, because those cross §5's process boundary or wait for a person. An extension receives this object and
imports nothing else: an ESLint wall on `modules/<id>/**` allows `../host`, the shared control kit and
`@tetravox/engine` **types**, and forbids the store, the engine's runtime, `bridge()` and `automation/*`. A
lint rule can be switched off inline, so `modules.test.ts` re-proves the same property by reading the sources.
That wall is the precondition for §13.8, and it means the blast radius of a worker-hosted extension tier is
`hostImpl.ts` and nothing else.

**Frozen (§12.3 item 6), at `MODULE_HOST_VERSION = 1`.** It was pre-freeze for exactly as long as the
reason was dated rather than vague: `scene.peakCentroid` needed the engine's bounded local read, `tool` the
engine's point tool, `files` the main-process channels, and a surface frozen before those existed would have
been frozen around stubs. All three were wired on 2026-08-30 and the surface was declared frozen in that
commit — one governance round, not four. From here it changes additively, with the `ARCHITECTURE.md` edit and
the `DECISIONS.md` entry in the same commit, and absent must reproduce the previous behaviour.

**Five capabilities appended 2026-09-03**, all additive at `hostApi: 1` and all absent-reproduces-the-old
-behaviour by construction, because absent they were not askable. They exist for one shape of work — an
extension that checks an implant and writes a BIDS QC derivative — and each is bounded where the surface it
extends is bounded.

* **`scene.sampleVolume(datasetId, worldPoints, opts?)`** — §4.3's third read shape beside the probe and the
  bounded box: trilinear (`order: 1`, the default) or nearest (`order: 0`) scalar values at arbitrary world
  points, `NaN` outside the volume and never clamped to the face. Capped at **2,000,000 points**, which is
  what keeps it from being a door to the full-volume loop the other two bounds exist to forbid. It runs in
  the renderer, chunked at 65,536 points with a macrotask between slices: §5 rule 6 forbids *blocking* the UI
  thread and a ~1 ms slice does not, but this is not off-thread. The only worker that already holds the
  volume is the §6.5 wasm one and its ops are frozen §6 Rust signatures, so a truly off-thread sampler is a
  new op; the member is a **promise** so that op can replace the loop without touching the signature
  (`docs/ROADMAP.md`).
* **`files.writeBinary(path, bytes, opts?)`** — `writeText`'s figure twin over §5 rule 11's new
  `module-write-binary` channel: `.png` or `.pdf` (2026-09-03), ≤ 32 MiB, same write list, same `.part` +
  rename, same main-side `.bak`.
* **`{derivatives}` writer templates** — §5 rule 11's second sibling class, so a writer can declare
  `{derivatives}/tetravox/sub-{id}/ieeg/figures/…` and the shell resolves the dataset's own derivatives tree.
* **`capture.setView(preset, opts?)`** — §7.5's `1..6` camera presets under their anatomical names
  (`'superior'`, `'left'`, …), in RAS, optionally refitting the scene bounds first, resolving after
  `whenSettled()` so a `capture.screenshot` on the next line photographs the view that was asked for. The
  rotations are the engine's own (`view/geometry.ts#presetRotation`, now exported so `NoGlEngine` uses the
  same table — it carried a stale copy in which `S` put the eye anterior, which nothing had pictured until an
  extension could ask). **Nothing is restored**: an extension taking the four standard views calls this before
  each screenshot, and the user's 3-D view is left at the last preset asked for, because an automatic undo
  would be a second camera move the user never asked for. A 2-D pane has no camera and is refused.
* **`capture.screenshot(opts)`** — §4.7's screenshot, narrowed to target, view, size and background, and
  gated on `moduleSessions.has(id)` rather than `activeModule === id`: since §13.10 an extension in its own
  window is live and answers `false` to `ui.isActive()`. The gate is about who is on screen rather than about
  the picture — a capture reads whatever the user has open, including datasets this extension never loaded.
  Every §4.7 annotation is off except the convention badge.

**`scene.tracts` — what a tract extension is built from** (appended 2026-11-06, additive at `hostApi: 1`).
`structure`, `points` and `field` read a tractogram in chunks of at most `TRACT_READ_CHUNK`; `sample` is §6.3.1's;
`setStreamlineField` (which takes the array, leaving the caller's empty) and `removeField` write one value per held streamline, which colours, filters and groups like a
file's own, and `TractsLayer.keepField` hides by it without taking the user's filter away. The platform never learns
why a streamline was selected: regions, connectomes and statistics are an extension's (`docs/DECISIONS.md`). Such a
field is not saved, so the recipe goes in the scene block, and `TractogramDataset.generation` says when to recompute.
An extension running on a build without this member finds it undefined, and says which Tetravox it needs.

`scan(datasetId, onChunk, opts?)` (appended 2026-11-05) is what a number that must cover the file reads: every
streamline, whatever the budget, in file order, with `onChunk`'s promise as backpressure and memory independent of the
file (§6.3.1). The budget stays a display budget. `opts.fields` names what to deliver, and a name that cannot cover
every streamline rejects rather than being absent: a sampled or `setStreamlineField` field, or a TRX `dpv/`. `signal`
rejects with its reason and frees the session; removing the dataset or changing its budget rejects too. A file changed
on disk rejects at the end, after chunks were delivered, so nothing computed is final until the promise resolves.

`scene.openFile(path)` and `scene.tracts.attachFile(datasetId, path)` (appended 2026-11-05) do what File ▸ Open and the
tract layer's Attach file… do, for a path `files.openDialog` returned or a job's `path` argument: the dataset's worker
reads the file, so no bytes reach this thread, and a failure rejects to the extension instead of raising a toast.

**`files.chooseFolder(writerId, opts?)` — many files, of any size, into a folder the user chose** (appended
2026-11-05, §5 rule 11). `writerId` must name a manifest writer with `directory: true`, its `filters` the extensions,
its `siblings` empty, and the consent sheet says so in its own line. The handle's `create(name, { overwrite? })` gives a
`ModuleFileWriter` of `write` (≤ 64 MiB a call), `close` and `abort`.

**`scene.activePlane()` is the one view fact an extension is given** (appended 2026-08-30). It answers
`{ normal, point }` for the active 2-D pane — the view's normal through the cursor, which is §7.5's own
rule for what a slice pane shows — and `null` for the 3-D pane. It is here rather than derived by an
extension for the reason §8 forbids the app deriving a world point from a pane pixel: `{normal, up}` is
engine state, and an extension reconstructing it from `SliceMode` would be wrong on an oblique view and
would not follow a rotation. Nothing else about a view is offered — not its camera, its zoom or its
per-view layer visibility — because the one thing a panel *beside* the panes has to be able to say is
how far the thing in its list is from the slice the user is looking at.

**`scene.camera()` / `scene.setCamera(patch)` — the 3-D pane's camera, and only that** (appended
2026-09-04; the sentence above is narrowed by exactly this much). `camera()` answers a **copy** of
`Camera3D`, so an extension holding one holds a snapshot rather than an alias of a camera the user is
still orbiting; `setCamera` takes a **patch**, because `near`/`far` are §7.2's, derived from the fit
radius, and an extension restoring a saved pose by writing all seven fields would carry a stale clip
range back with it. It marks the scene dirty, for the reason an orbit does (directed task 13). Both
are always wired, like `activePlane`. A 2-D pane's `{ center, mmPerPx }` and every view's layer
visibility remain unoffered. This is what `capture.setView`'s "nothing is restored" leaves an
extension to do: read the camera, take the four preset shots, put it back.

**`ModuleEvents.probe` — the engine's `probe` event, forwarded** (appended 2026-09-04). `{ world,
result }`, the same payload §8's info panel consumes, whose `ProbeRow`s already carry `layerId`,
`elementId`, `value` and `labelId`. It is the engine's event and not a narrower `pick` of the host's
own, because a second declaration of what a hit *is* would be a second thing to keep in step with
`api.ts` and would carry strictly less. It is **not** replaceable by `on('cursor')` then
`scene.probe(world)`: a mesh row resolves asynchronously, so the probe read on the `cursor` edge is
the one from before the click — the gap this event exists to close.

A member a build does not wire **throws `ModuleHostError`** rather than returning a plausible `null`: "this
build has no point tool" and "nothing is selected" must not be the same answer. Every member is wired in the
shipping build — `ShellController.activateModule` passes the engine's tool, `createHostFiles(manifest,
bridge().allowPath)` and the engine's `peakCentroid` — and the optional dependencies stay because the
distinction is what a harness, and a host version that outruns a build, are built on.

**Versioning.** `MODULE_HOST_VERSION` is an integer and `manifest.hostApi` names the version an extension was
written against. Host changes are additive under §12.3 exactly like `api.ts`; a breaking change bumps the
integer with a `DECISIONS.md` line, and the registry test then refuses every stale manifest.

**Lifecycle.** Registration is build time; activation is lazy — the switcher, a reader hit, a sibling hit
after a dataset lands, or a scene carrying the extension's block. One extension is in the slot at a time
(`UiState.activeModule`, set only once `activate` resolved). `dispose()` runs on deactivate, on `newScene` and
on `ShellController.detach`. An `activate` that throws becomes a toast and leaves the slot empty; it may never
leave a half-built view grid behind. **Deactivating is not destructive**: an extension's edits live in the scene's
layers and its own state in `moduleBlocks`, so re-activating restores through `restoreBlock` — the same code
path opening a scene takes.

**Distribution.** One route: **downloaded**, from its own repository through File ▸ Extensions… — the
extension is verified, consented to per version and loaded over `tetravox://module` (§13.8). (The in-tree,
compiled-in route survives only for the `tetravox.hello` fixture — `CONTRIBUTING.md`, "Adding an
extension" — which is test scaffolding, not a shipped extension.) Everything below this line is the same
either way: the same `ModuleManifest`, the same frozen `ModuleHost`, the same key pool, the same scene
block, the same job envelope.

### 13.2 Persistence

Two halves, and neither is a new scene concept.

**Core-typed layers.** An extension's geometry is ordinary `Scene.layers` — a `PointsLayer` of contacts, not a new
layer kind. So a build without the extension still *draws* the scene, `serialize` still round-trips it, and no
pass, registry or property editor grew a case for it. `LayerBase.module` records the owner.

**One opaque block per extension**, at `ViewSpec.extensions[<moduleId>]`:
`{ module, version, moduleVersion, data }`. It is written by the **app**'s `serialiseScene`, exactly like
`theme` and for the same reason: `Engine.serialize()` enumerates engine fields and an extension's record is not
one of them. Three rules make it portable:

* **A block never contains a `LayerId` or a `DatasetId`.** Both are reassigned on load, so a block holding one
  would point at someone else's layer the second time a scene was opened. An extension finds its own layer by
  `LayerBase.module`.
* **≤ 256 KiB of JSON**, enforced by the host. A block is a *record* — provenance, per-point status, the
  extension's own settings — not a second copy of the data.
* **A block for an extension this build does not have is carried through verbatim.** Opening a colleague's scene
  and re-saving it must not delete their work. A build that *does* have the extension but is older reads the
  block's `version` and decides for itself. Verbatim is the **whole envelope**, not the four fields a given
  build knows about: `sceneExtensions` validates `module` / `version` / `moduleVersion` and re-states them
  over the block it was handed, so a fifth field a later host adds under §12.3's additive rule survives an
  open and a re-save by the build that predates it rather than being stripped from every block in the file.

The read side is strict about the envelope and tolerant about `data`: a block whose key and `module` field
disagree, or whose `version` is not a number, is **dropped**, because handing a malformed block to
`restoreBlock` is an extension crash on file open; `data` is not inspected at all, because it is not ours to
validate.

**Degradation, stated.** A scene re-saved by a build without the extension keeps the layer and every per-point
field — they ride the `{ ...layer }` spread §4.6 promises — and drops `extensions`. An extension reopening such a
scene rebuilds what it can from the layer, marks its provenance unknown, and says so.

### 13.3 The user interface

**One docked slot, a tab in the right panel (2026-11-05).** Not a floating palette: the shell has no floating,
draggable or popover primitive, pane overlays are `pointer-events: none` by contract so a palette over the canvas
would fight the WebGL grid for pointer capture, and a floating editor would cover the pane it asks the user to
click in.

**The row.** With no extension docked there is no row, and Inspect fills the panel. With one docked, a single row
holds the extension's tabs (`manifest.ui.panelTabs`, at most 6; absent, one tab named by its title), then its dirty
dot, ⧉ and ✕, and the panel's chevron. Inspect is the platform's, not the extension's (2026-11-06): it is a toggle in
the toolbar's right cluster beside the switcher, shown only while an extension is docked. On, the panel shows Inspect
and the row is the chevron alone; off, or choosing the extension in the switcher, brings back its last tab. The id
`inspect` stays reserved in a manifest. The slot has the panel's whole height and one scroller.
`host.ui.panelTab()`, `setPanelTab(id)` and `onPanelTab(cb)` publish the choice, and the extension renders the
content that matches. It is kept per extension for the session, across a close and reopen. The panel and Inspect
both stay **mounted** behind the row, so a switch loses no state. Opening the extension's file, choosing it in the
switcher, and `setPanelTab` show its tab; a pane click or a crosshair move never does. Choosing it in the switcher
closes it only when its tab is already showing. In its own window (§13.10) there is no row, so the extension draws
its own nav, and `panelTab()` still reports the last value.

**Widths.** The right panel is 320 px with Inspect alone and 400 px with an extension docked, each remembered
separately, so a saved width is never overwritten by docking. A saved width above 400 px carries over to the docked
one. Whatever is saved, the panel gives way so the views keep 320 px. The limits stay 256 to 640 px.

**Four bounded secondary surfaces, and no fifth:**

1. **One switcher**, in the toolbar's right column, directly above the slot it opens — never a button per
   extension. `Toolbar.tsx` is `flex-wrap`, so a second extension's button in the centre cluster wraps the row at
   1440 px, grows the header and shrinks the view grid: the same canvas-resize class the status bar was pinned
   against. A Playwright assertion pins the toolbar's height unchanged after an activation at 1440×900.
2. **One status-bar cell per active extension, ≤ 40 characters, before the dataset cells.** Two BIDS-named
   datasets already overflow the strip, which does not scroll, and `ml-auto` cannot pull a cell back inside a
   container that has overflowed — after them it would simply not be on screen.
3. **Pool keys**, live only while the extension is active (§13.5), listed in the `?` sheet's Extensions tab.
4. **One `confirm` dialog** with two or three buttons (§8).

**While a contact extension is active, `select` is the resting state of its tool** (2026-08-30). §7.5's R1 is
that a left click in a 2D pane sets the cursor; the point tool only hit-tests while it is armed. So a panel
whose whole job is "click contacts" has to keep its tool armed, or the electrode dropdown, the selection ring
and the crosshair silently stop following the pointer — which is exactly what the owner reported after `Esc`.
The extension therefore re-arms `select` on a `cleared` it did not ask for, reading §7.5's `reason` to tell the
cases apart: after `'esc'` and `'host'` at once, after `'load'` and `'layer'` when the `layers` event says
the new layer exists, never after `'measure'` (the user picked the other click-consuming mode), and not at
all for `'selection'`, which is not a disarm. `Esc` keeps the step that matters — `place` → `select` — and a
click that hits nothing still falls through to R1's cursor-set, because a `select`-mode miss changes nothing.
Leaving the extension is how a user turns the tool off.

**A click on a ghosted contact jumps the slice onto it** (2026-08-30). §7.5 now lets a press select a contact
the layer draws off-slice, and selecting it is all the engine does — the cursor stays where it was, because
moving it is an application decision. The extension's answer to `selected` has always been `setCursor(contact)`,
so the jump is already written: the press selects the ghost, the crosshair lands on the contact, all three
panes re-cut through it, and the marker the user aimed at is now the on-slice one they can drag. That is what
makes the amendment usable rather than merely permitted — without the jump a user would select a contact they
still could not move, and with it "click the thing you can see" is true of every contact on the shaft rather
than of the one or two the current slice happens to cut.

**Extension-owned layers get a read-only summary instead of the core property editor**, and each half prevents a
concrete defect: the core points editor's per-point ↺ deletes the electrode's colour, its 0.5–20 mm radius
slider is also the probe radius and the 2D slab, and every edit reaches `controller.patchLayer` directly,
bypassing the extension's history and its dirty flag so its own Undo would not undo it. Visibility, opacity and
stacking stay on the row: they are the panel's, they cost the extension nothing, and hiding a layer you can see
in a list is the one thing a reader always expects to work.

**Narrow mode (< 1000 px):** the right aside normally becomes a temporary overlay whose backdrop closes on any
click — including the click in a pane an extension just asked for — so **while an extension is active it stays in
flow**. Pinned by an e2e at 960 px.

**Not offered:** floating or detached panels, popovers, extension-drawn canvas overlays, native menu items, left-
column slots, per-extension toolbar buttons.

**An extension's second extension is a library, not a fork** (2026-08-30). `tetravox.seeg` is the first of a
family — DBS leads and ECoG grids are the shape of the next ones — and what those share is not their
geometry but their *data*: a list of named 3-D positions grouped into electrodes, read from a table
and written back to one. So the model, the tolerant reader, the canonical BIDS writer, the editlog
schema, the PCA line primitives, the group palette, the `ContactSet` ⇄ `PointsLayer` bridge and the
snap scoping live in `renderer/src/modules/shared/contacts/**` and **stay in core** — the SDK exposes
them as `sdk.contacts` (§13.8), so an extension gets the host's one instance rather than a fork. The
sEEG editor, an extension in its own repository now, supplies only what is true of a **depth
electrode**: which end is contact 1, what re-fitting a shaft means, and where `seegprep` puts a
subject's files. `shared/contacts/README.md` draws that line and says what a second contact extension
has to bring. Everything under `shared/` is inside §13.1's import wall — the ESLint rule and
`modules.test.ts` both scan it exactly as they scan a compiled-in extension's directory — so a shared
library that reached the store would fail for its own file; a compiled-in extension reaches it as
`../shared/**` beside `../host` and the control kit, and an extension reaches the same code through
`sdk.contacts`.

### 13.4 Test obligations

An extension ships with all of these or it does not ship:

* **`modules.test.ts` covers it for free** — manifest shape, unique ids, semver, `hostApi`, key-pool
  membership, collision with `resolveKey` and with the engine's own keys, the `docs` heading, and the import
  wall — because that test iterates `MANIFESTS` rather than naming an extension.
* **Every kernel is a pure function with a vitest**, and where an algorithm has a numeric reference the
  expectations come from a fixture produced by an independent implementation (§11's rule, applied to extensions).
* **Panel behaviour is a Playwright spec.** vitest runs under `environment: 'node'`, so a claim about layout
  or about a rendered control can only be made against a window.
* **Real data is gated on an environment variable and skips, never fails, when it is unset.**
* **The fixture extension `tetravox.hello`** is compiled into every build and listed only behind
  `?modules=hello` — the `?engine=mock` seam — because `pnpm e2e` drives the production bundle, so a fixture
  excluded from it would prove nothing about the bundle users get. It exercises every part of the host that is
  wired, which is what keeps the surface from rotting between real extensions.

### 13.5 Keys

**The pool** is `a s d f g n p t z Delete Backspace`, unmodified or with Shift, and nothing else. Every one of
them is a key `resolveKey` returns `null` for — except plain `Delete` / `Backspace` **while a core mark or
measurement is selected** (2026-12-12), when the core deletes it; with no annotation selected they reach the
extension as before, and selecting an annotation is always an explicit click, and none is Space, `Esc`, `+`, `=`, `-`, `_` or `r` — the keys
the **engine** binds on the canvas, which no resolver probe would reveal. `modules.test.ts` proves both halves
against the live resolver rather than against this paragraph.

**Resolution order** is: the engine's own canvas bindings; then `keymap.ts`; then, only if that returned
`null` and an extension is active and the target is not editable, the extension resolver. So an extension can never
shadow a documented binding, and adding an extension can never change what any key already does. `Esc` is never an
extension key: `keymap.ts` returns `cancelMeasurement` for it unconditionally and `Shell.tsx` preventDefaults it,
so "core first, extension on null" could not deliver it even if the pool allowed it.

**The one exception to "a plain key stays harmless"** (`keymap.ts`'s rule that an unmodified key never
destroys anything) is `when`: an extension command may be bound with `when: 'selection'` or `when: 'toolArmed'`,
and is then live **only** with an explicit selection or an armed tool. With neither, the key resolves to
nothing at all — not to a command that does nothing. That distinction is the whole of the exception's safety,
and it is unit-tested from both sides.

**Chords are per extension and listed in the `?` sheet's Extensions tab**, generated from the active manifest. Those
rows carry no `Command['kind']`, exactly as the pointer gestures do not, so `bindings.test.ts`'s coverage
assertion keeps meaning what it meant.

### 13.6 Automation

One action type, forever — an envelope, so the job validator and the job runner are each edited once:

```json
{ "type": "module", "module": "tetravox.seeg", "op": "snap", "args": { "scope": "all", "radiusMm": 1.5 } }
```

`module` must be in `MANIFESTS`, `op` a declared operation, and `args` is checked against its `ArgShape` with
unknown keys rejected — all in **main**, before a window exists. `path`-typed arguments join `jobInputPaths`
so they are allow-listed like every other job input. `job-result.json` gains `modules: [{ id, version }]`;
`JOB_SCHEMA_VERSION` does not move, because an unknown action type was already rejected and a job file that
does not use one is unaffected.

**The manifest is the schema, and two of its types are about files rather than values.** `number`, `string`
and `boolean` (each with an optional `?` form) and `vec3?` are checked exactly as the same shapes are checked
anywhere else in the document. A **`path`** (or `path?`) is an *input*: `${VAR}` is expanded, a relative one
resolves against the job file's directory, main allow-lists it before the window opens, and the extension is
handed the resolved path — the treatment `scene.files` have had since the first job ran, for the reason §5
directive A2 gives, which is that the job file naming a path *is* the user naming it. An **`out`** is a name
under `--out`, held to the same rule every other output name is, and admitted — with that extension's declared
writer siblings (§5 rule 11) — to its module-scoped write list, because a batch run has no Save sheet to open
one with; the extension is handed the resolved path there too, so an operation that saves is written once and
does the same thing from a panel and from a job. An `out` can therefore never name the file the job read: it
is under `--out` and nowhere else, so a first save there mints no `.bak` because there is nothing to back up.

`runOperation`'s return value — a plain JSON object, the extension's own report — is recorded as that action's
`result` in `job-result.json`. Without it a `stats` operation could not exist: a job that can only write files
cannot answer a question.

**Every panel action is also an operation.** That is what keeps §8's "there is no automation-only code path"
literally true for extensions: `ModuleInstance.runCommand` is what a button and a key call, `runOperation` is
what a job calls, and an extension that let them diverge would be shipping two products.

Said precisely, because it is a rule a test enforces rather than an aspiration: **a command that changes the
scene and needs neither a live pointer nor a dialog is an operation of the same id**, and its command and its
operation call the same function. Four kinds of command are exempt, and only these four — one that arms a
pointer mode (`add`), one that opens a file sheet (`save-as`), one that moves the session's own undo stack
(`undo`, `redo`), and one that only moves the selection (`next`, `prev`) — plus a command that *is* another
operation's argument (`snap-all` is `snap` with `scope: "all"`). `modules.test.ts` compares each manifest's
commands-without-an-operation against a written list of exemptions **for equality**, so a scene-mutating
command added without one fails the build until somebody writes the operation or writes down why there
cannot be one. That is what closed the gap `tetravox.seeg` shipped with: `flip-tip`, `revert` and `delete`
were panel-only, and a headless renumber of a shaft whose `tip: 'auto'` heuristic guessed wrong therefore had
no remedy at all (DECISIONS, 2026-08-30).

### 13.7 The checklist for adding one

1. A directory under `packages/app/src/modules/<name>/` with `manifest.ts`, and one under
   `renderer/src/modules/<name>/` with `index.ts` and its panel.
2. One line in `MANIFESTS` and one in `MODULES`.
3. A `## ` section in `docs/USER_GUIDE.md` named by the manifest's `docs`, plus its entry in
   `website/scripts/sync.mjs`'s `GUIDE_PAGES` and the site sidebar. The `docs-guard` CI job fails without them.
4. Keys from §13.5's pool, or none.
5. Tests per §13.4.
6. A `docs/DECISIONS.md` entry for anything the extension decides that a reader would otherwise have to infer.
7. Nothing added to `Shell.tsx`, `Toolbar.tsx`, `keymap.ts`, `StatusBar.tsx` or `controller.ts`. If an extension
   seems to need something there, the host is missing a member — add it to `host.ts` under §12.3's rules.

`tetravox.hello` is the worked example; read it before writing a manifest. An extension that ships **separately**
follows the same list with two substitutions — `@tetravox/module-sdk` in place of the relative imports, and a
URL in place of item 3's guide heading (§13.8, settled decision O3).

### 13.8 Downloadable extensions — the shipped design

**One tier, one mechanism** (the *bundled* tier was removed 2026-08-31 — nothing ships inside the
application): an extension is downloaded, verified and consented to at runtime. It is `manifest.json`
plus `index.js` in a versioned directory, re-hashed before it is allowed to run, reaching the switcher
through the registry.

```
~/.tetravox/modules/<id>/<version>/{manifest.json,index.js,tetravox-module.json}   # installed (TETRAVOX_MODULE_DIR)
packages/app/src/modules/manifest-schema.ts        # the JSON carrier's `tsc`
packages/app/src/main/module-store.ts              # catalogue, install, verify, consent, enable, remove
packages/app/src/renderer/src/modules/installed.ts # the loader
packages/app/src/renderer/src/modules/sdk-runtime.ts  # globalThis.__tetravoxModuleSdk
packages/app/src/renderer/src/dialogs/ExtensionsDialog.tsx  # File ▸ Extensions…
scripts/emit-module-sdk.mjs                        # the SDK an extension repository compiles against
```

**Nothing is reachable until it is consented to.** A downloaded extension sits inert: the renderer cannot name a
path, and `tetravox://module/<id>/<version>/<file>` is served out of a map only `module-store.ts#enableModule()`
fills, after re-hashing every file against the install receipt. So an installed-but-unconsented extension 404s
from the scheme — **consent gates execution, not merely the switcher row** — and `disableModule` is a delete
from that map, effective on the next request. §5 rule 13 and the `script-src` grant are recorded in
`docs/DECISIONS.md`; the grant is a **host source**, because the scheme form would also admit
`tetravox://file/…`.

**The consent sheet is derived, never declared.** `manifest-schema.ts#derivePermissions` reads the manifest
the user is about to run — `readers[].extensions`, the writers' filters and sibling templates,
`commands[].key`, `operations[].id`, `sceneBlock` — so the card, the sheet and what the extension can actually do
cannot disagree. Consent is recorded per **version** in `AppSettings.extensions`; an update is new bytes with
a new list, so it asks again. **Nothing is ever pre-consented**: the bundled tier's "installing the app
was the consent" shortcut left with the tier, and the only writer of a consent record is `enableModule`,
behind the sheet the user answered.

**The loader is one variable dynamic import, and it is fragile on purpose.**
`renderer/src/modules/installed.ts` hoists the URL into a `const` and imports the identifier with
`/* @vite-ignore */`. An inline template is rewritten by Vite into a glob helper; the identifier form *without*
the comment is silently rewritten into `__variableDynamicImportRuntimeHelper` over an **empty** glob, which
rejects every URL with no build warning. `scripts/check-module-loader.mjs` therefore asserts the built chunk
still carries the URL literal, carries a variable `import(x)`, and carries no glob helper. The loaded namespace
is shape-checked before it is registered — a downloaded chunk is not typechecked by our build — and a failure
is a toast plus a failed card, never a broken switcher.

**An extension gets the host's own React through one global.** `renderer/src/modules/sdk-runtime.ts` sets
`globalThis.__tetravoxModuleSdk = { hostVersion, react, ModuleHostError, stemOf, contacts }` at boot, before
anything can activate; `@tetravox/module-sdk`'s runtime shim — **inlined** by the extension's own build, so an
extension bundle has no imports at all — reads it. An extension's `Panel` renders inside the app's React tree, so a
second copy would be an "invalid hook call"; `ModuleHostError` must be the same class or `instanceof` is false
across the boundary; `stemOf` must be the same function or an extension computes a `{stem}` main did not admit.
The alternatives (an inline import map, a served second entry) are compared in `docs/DECISIONS.md`.

**Versioning is a gate, not a hope.** A manifest whose `hostApi` is not `MODULE_HOST_VERSION` is listed,
greyed, and says which host it needs; no registration is built for it, so it cannot reach the switcher or a
job. `InstalledManifest.hostApi` is a `number` precisely so a stale value can be *held* in order to be refused.

**The honest posture.** An enabled extension is **trusted renderer code**: it has the DOM and the whole preload
bridge, and a narrower `allowPath` would not contain a malicious one. The trust boundary is the consent sheet
and the registry's pull-request review — the CSP only stops *unconsented* script. §13.9 is what would move
that boundary.

**The catalogue is refreshed, not frozen** (`main/registry.ts`, 2026-08-31). Until then the only
catalogue was the copy the build shipped, so an extension release was invisible until a *core* release
carried a refreshed copy — publishing a one-line extension fix meant cutting a Tetravox. A launch
refresh (gated by the same `checkForUpdates` preference §12.4 uses) and an Extensions…-open refresh
fetch the curated index and cache it under `userData`; any failure leaves the previous answer
standing, so the dialog is still correct with no network.

**The two catalogues are a union, not a precedence** (2026-09-04). "Live replaces shipped" made the
registry a *ceiling*: while it sat at `tetravox.seeg` 0.1.4 and the build shipped 0.2.2, a networked
user was silently **downgraded**, and an id the registry had never listed disappeared from the dialog
altogether. `catalogue()` now answers the dev seam (`TETRAVOX_EXT_INDEX`, the whole catalogue, still
first and unchanged) or else `mergeCatalogue(shipped, cached)`: ids union by `id`, versions union by
version string, and versions come out **ascending by semver** as `newestCompatible` and the dialog
expect. On a version both name the **live** entry's files, hashes and `hostApi` win, and the
divergence is logged with both short hashes. Shipped-wins was weighed and rejected: the registry is
already trusted to introduce *new* versions, so whoever holds it can publish a higher one and be
offered as newest regardless — pinning the shipped bytes buys almost no security and breaks
re-releasing a published version after a bad build, which would strand every user of that build on
the broken bytes. Entry-level presentation (title, summary, description, docs) also comes from the
live entry: cosmetic, never a trust input. The shipped copy is therefore a pure **floor** — it
supplies the ids and versions the live index does not list — and `scripts/refresh-extensions-index.mjs`
raises that floor from the registry in one command at release time (`--check`, `--from <path>`;
deliberately *not* in CI, where it would be a third-party outage turned into a red pull request). The fetched copy is trusted less than the shipped one and bounded accordingly:
`registry.ts#validateIndex` shape-checks every id, version, byte count and hash and requires each
`url` to be **https on a GitHub host**, so an index that arrived over the wire cannot point the
downloader at another server; the body is capped and timed out; the cache is re-validated on every
read. Nothing downstream relaxes — `hostApi` still gates, the sheet still shows the *installed*
manifest's derived permissions, and every file is still re-hashed before it is served.

Distribution: the catalogue — `src/shared/extensions-index.json` shipped, the
`idossha/tetravox-extensions` registry live, `TETRAVOX_EXT_INDEX` as the test seam — is the one route
into the app; `scripts/emit-module-sdk.mjs` emits the SDK an extension repository compiles against.

### 13.9 Stage 3, and what it would cost

A **sandboxed tier** — an extension in a Worker with no DOM and a JSON-only host bridge — is described here as
the path and is not built. It needs: the Worker and the bridge (a mechanical `await` pass over the extensions that
exist by then, not a redesign, which is exactly what the sync-plus-lint-wall design buys); a permission model
with *enforcement* rather than only disclosure; a Restricted Mode for a scene that arrives with an unknown
extension; a §5 rule 9 rewrite that makes `allowPath` the last line rather than the first; and a security review
of the whole path. It is 8–9 engineer-days and a different threat model, and nothing in §13.8 prevents it — the
wall on `modules/<id>/**` exists precisely so that day is a port and not a rewrite. It is the tier that would
let an extension be *untrusted*; until it exists, §13.8's posture is stated plainly rather than implied.

### 13.10 Pop-out windows, and several extensions at once

**An extension's panel shows in one of two places: the §13.3 slot, or its own OS window.** `ModuleHost.ui`
publishes the fact as `placement()` / `setPlacement()` / `onPlacement()`, appended additively at
`MODULE_HOST_VERSION = 1` — absent, every extension was docked, which is exactly what `'docked'` means and what an
extension that never asks still behaves as. A manifest may state a preference and a size in an optional `ui`
block (`popout`, `windowWidth`, `windowHeight`); it is **not a permission** and derives no line in the consent
sheet, because where a panel draws is not a capability.

**Why it exists.** §13.3's slot is one section of a 320 px column, which is the right home for a contact
editor working beside the info panel's Cursor block and the wrong home for two of anything. Three things
follow from a window and from nothing else: several extensions open at once, one per monitor, and an extension
whose panel genuinely needs the room — a time-domain trace, a table of a thousand rows — being usable at all.

**The mechanism is a same-origin popup and a React portal, not a second renderer.** `window.open('',
'tetravox-module-<id>')` from the renderer stays in *this* renderer process and this JS realm, so the panel is
rendered by the same React root, out of the same `ModuleInstance`, over the same `ModuleHost`. That is what
keeps §12.3 item 6's freeze intact: the host stays **synchronous**, and pop-out is a layout change rather than
the execution-model change §13.9 prices. A second `BrowserWindow` with its own renderer was the alternative
and is rejected on correctness, not on cost — it needs a second `activate()` over one scene, and two contact
editors over one electrodes table is a merge conflict, not a feature.

Four consequences the implementation has to honour, each of which is a bug if it is dropped:

1. **The popup's stylesheets are cloned from the opener's head**, and kept in step by a `MutationObserver` —
   a portal moves DOM, never CSS, and a popup document starts empty. The theme attribute and body class are
   mirrored the same way, or a popped-out extension stays in yesterday's palette after a theme switch.
2. **A keystroke has exactly one target document**, so the popup installs its own `handleModuleKey` dispatch
   naming its own extension. That is what makes §13.5 well-defined with several extensions live: the main window's
   keys belong to the one in the slot, a window's keys belong to the one in it, and no two sessions can
   claim one key.
3. **Moving is never destructive.** Popping out, re-docking, and closing the window all keep the instance,
   its undo history, its layers and its scene block — closing the *window* re-docks, and only the slot's ✕ and
   the switcher's toggle unload. Docking a second extension pops the first one out rather than closing it, for
   the same reason: "show me this one too" must not be the gesture that discards unsaved work.
4. **A `--job` window opens none of them.** `windowMode` is `'offscreen'` for a job by definition, and main's
   `setWindowOpenHandler` denies every popup outside `'normal'` mode, so a batch render can never put a
   window on an unattended machine's screen.

**`UiState.activeModule` still means "the extension in the slot"** — every pre-existing caller, key row, golden
and E2E that says "the active module" is unchanged and still correct. The live set and where each one is
showing is the new `UiState.modulePlacement`, which is `{}` for a window with no extension, so a launch that
never pops anything out has the DOM it always had. `ModuleHost.ui.isActive()` likewise keeps its meaning: it
answers "am I in the slot", which is what a panel gating its docked-width chrome wants, and an extension asks
`placement()` for where it is showing.

**The tab row is the docked panel's, not a window's** (§13.3): `panelTab()` keeps working in a window, and the
extension draws its own nav there. Re-docking shows the extension's tab.

**Main's window policy is a whitelist** (`setWindowOpenHandler`). Before pop-out there was no handler, which
is Electron's permissive default; the feature that needs `window.open` is also the occasion to bound it. Only
an empty-document popup whose frame name is `tetravox-module-<id>` is allowed, and it is created with no
preload — an extension window renders a portal and never talks to main, so everything an extension does still travels
the opener's bridge on the opener's channels. An `http(s)` URL goes to the user's browser through
`shell.openExternal`; everything else is denied and logged.


### Progressive scene replacement and selection reuse (2026-09-09; §4.7 / §5)

`Engine.load` accepts an optional `AbortSignal`; absent, callers retain the existing completion promise.
Missing datasets start concurrently in their existing dedicated workers. Each completed dataset restores
its layers immediately, while final layer ordering and default surface palette positions follow the
specification rather than network timing. Explicit surface colors and already adopted layers retain their colors.
A layer requiring another dataset waits for that dependency. All loads settle before a combined error is
reported, leaving successful layers available. Cancellation terminates workers and rejects with
`AbortError`; late results cannot upload geometry, attach layers or restore a stale camera.

An already adopted dataset is reused only when its resolved path/URL and sidecars match. Datasets no
longer selected are disposed. This is an in-memory current-selection cache, not a file freshness cache:
explicit Reset/Reload discards it. Desktop Open Scene clears the scene first. Camera/layout are established once per fresh load;
incremental selection
keeps the current 3D camera. Later dataset arrivals update layer visibility without refitting the camera.
`LoadProgress.name` is optional and identifies the source before adoption.


### Native scene API (§5 / §8)

External programs may load a scene or save the current live scene through `--scene-request=<private JSON file>`.
`sceneApiProtocol: 1` in the application package advertises support. The request carries a protocol version,
unique ID, action and absolute `.tetravox.json` path; a matching receipt reports completion or an error.
Loading uses the existing guarded loader and admits exactly that opened scene for native Save,
as normal user-selected scene opens do (§5 rule 10). Saving uses the existing live serializer and leaves the current
attachment and native Save/Save As behavior unchanged. It does not require a previous API load.

Callers choose paths and create destination directories. No caller names, project layout, naming policy or
application-update policy belongs in this API. An optional `expectedScenePath` rejects a save if another
scene is attached; absent means save the current scene. Existing outputs are preserved unless the caller
explicitly supplies `overwrite: true`. Writes are atomic, and symlink output targets are rejected.

Requests use private local files with bounded reads and correlated replies; no listening service is added.
They queue until the renderer is ready, including after recreating a missing interactive window. Batch jobs
ignore interactive requests; hidden tests never show or focus a window. See [Automation](AUTOMATION.md#native-scene-api) for
request examples and field definitions.
