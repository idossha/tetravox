/**
 * `@tetravox/engine` — the scene data model.
 *
 * This file is `docs/ARCHITECTURE.md` §4.1–§4.6 verbatim, with **zero imports**. FROZEN at the end of
 * Phase 0 (§12.3 item 2): changing anything here requires editing `docs/ARCHITECTURE.md` in the same
 * commit and appending a line to `docs/DECISIONS.md`.
 */

// ---------------------------------------------------------------------------------------------
// §4.1 Primitives
// ---------------------------------------------------------------------------------------------

export type vec2 = [number, number];
export type vec3 = [number, number, number];
export type vec4 = [number, number, number, number];

// COLOUR CONVENTION (normative, no exceptions): every `vec4` used as a colour anywhere in §4 —
// LabelEntry.color, MeshTag.color, MshOptions.tagColor, MeshLayer.solidColor/edgeColor,
// tagStyle[].color, IsosurfaceLayer.color, GlyphSpec.color, PointsLayer.color, Scene.background — is
// **RGBA in 0..1 floats**. Rust and the §6.5 wire keep `[u8; 4]` / 0..255. The **only** place that
// divides by 255 is `packages/engine/src/scene/fromMeta.ts`; nothing else in the engine, and nothing
// in the app, may convert. `expectPixel` (§11) asserts 0..255 bytes, so the expected value for a
// tag-coloured pixel is the **wire** `[u8;4]`.

/** Column-major, length 16 (gl-matrix layout). */
export type mat4 = Float32Array;
export type quat = [number, number, number, number];
export type TypedArray =
  | Uint8Array
  | Int8Array
  | Uint16Array
  | Int16Array
  | Uint32Array
  | Int32Array
  | Float32Array
  | Float64Array;

export type DatasetId = string;
export type LayerId = string;
export type ViewId = string;
/** wasm-side dataset handle. */
export type Handle = number;
/** wasm-side `BitMask` handle. */
export type MaskId = number;

/** Keep side: `dot(normal, x) + offset >= 0`. */
export interface Plane {
  normal: vec3;
  offset: number;
}
export interface Aabb {
  min: vec3;
  max: vec3;
}
/** Opaque; the engine owns the `Worker`. */
export interface WorkerRef {
  readonly id: number;
}

/** Mirrors protocol `Phase` (§6.5). Duplicated deliberately: `scene/types.ts` has zero imports. */
export type LoadPhase = 'read' | 'inflate' | 'parse' | 'topology' | 'index' | 'upload';

export type ColormapName =
  | 'gray'
  | 'viridis'
  | 'plasma'
  | 'inferno'
  | 'magma'
  | 'cividis'
  | 'turbo'
  | 'jet'
  | 'hot'
  | 'cool'
  | 'bone'
  | 'coolwarm'
  | 'bwr'
  | 'freesurfer-heat'
  /** Default negative branch (§7.6). */
  | 'blue-cyan';

// ---------------------------------------------------------------------------------------------
// §4.2 Scalar display model
// ---------------------------------------------------------------------------------------------

export type Scale =
  | { kind: 'linear'; lo: number; hi: number }
  | {
      kind: 'heat';
      min: number;
      mid: number;
      max: number;
      truncate: boolean;
      inverse: boolean;
      negative: 'mirror' | 'hide' | 'separate';
    };

export interface Threshold {
  lo: number;
  hi: number;
  /** Compare `|v|` instead of `v`. */
  symmetric: boolean;
  mode: 'hide' | 'clamp';
  /** Width of the alpha ramp as a fraction of `hi - lo`; 0 = hard discard. */
  softEdge: number;
}

export type PercentileKey = '0.1' | '1' | '2' | '5' | '50' | '95' | '98' | '99' | '99.9';

/** Always in PHYSICAL units (post `scl_slope`/`scl_inter`). */
export interface Stats {
  min: number;
  max: number;
  mean: number;
  percentiles: Record<PercentileKey, number>;
  /** 256 bins over `[histogramLo, histogramHi]`. */
  histogram: Uint32Array;
  histogramLo: number;
  histogramHi: number;
}

/** 0..1 (converted from the wire's 0..255). */
export interface LabelEntry {
  id: number;
  name: string;
  color: vec4;
}
/**
 * Keyed by id, never indexed by id — SimNIBS/FreeSurfer ids are sparse and reach 530 `[DATA]`.
 */
export interface LabelTable {
  entries: LabelEntry[];
  byId: Map<number, LabelEntry>;
}

// ---------------------------------------------------------------------------------------------
// §4.3 Datasets
// ---------------------------------------------------------------------------------------------

export type GpuScalarFormat = 'R8' | 'R8UI' | 'R16' | 'R16UI' | 'R16F' | 'R32F' | 'RGBA8';

export interface GpuFormatInfo {
  format: GpuScalarFormat;
  /** physical = raw * scale + offset */
  scale: number;
  offset: number;
  /** LINEAR is legal on this format on this GPU. */
  filterable: boolean;
  /** Uploaded as z-slabs (§7.3). */
  chunked: boolean;
}

export interface VolumeDataset {
  kind: 'volume';
  id: DatasetId;
  name: string;
  path?: string;
  dims: vec3;
  nvols: number;
  affine: mat4;
  inverseAffine: mat4;
  spacing: vec3;
  bounds: Aabb;
  dtype: 'u8' | 'i8' | 'u16' | 'i16' | 'u32' | 'i32' | 'f32' | 'f64' | 'rgb24' | 'rgba32';
  /**
   * RAW on-disk samples, `nx*ny*nz*nvols`, i fastest. Kept on the UI thread for probes only; never
   * re-sent to a worker. Volume 0's only when `framed`; read a frame through `frameSamples`.
   */
  data: TypedArray;
  /**
   * 2026-12-21: how many times `Engine.setVolumeValues` has replaced `data` and what is derived from it.
   * Absent: `data` is the file's. Never saved.
   */
  valuesRevision?: number;
  /**
   * §9.2 (2026-12-18): the series is larger than one buffer can hold, so it is read one volume at a
   * time and `data` holds volume 0 only. Absent: `data` holds every volume.
   */
  framed?: boolean;
  /** Identity `(1, 0)` when the header says no scaling. */
  sclSlope: number;
  sclInter: number;
  isLabel: boolean;
  /** Sorted unique ids, present iff `isLabel`. */
  labelIds?: Uint32Array;
  /** id -> dense index (0..labelIds.length-1), present iff `isLabel`. */
  denseIndexOf?: Uint32Array;
  /**
   * §7.6's names, in precedence order: a lookup file, the built-in FreeSurfer table when
   * `assumedLabelTable` holds it, else absent (numbers).
   */
  labelTable?: LabelTable;
  /** Present iff no file named the ids and they pass §7.6's safety test. Absent: nothing assumed. */
  assumedLabelTable?: LabelTable;
  /** The base name of the lookup file behind `labelTable`. Absent: none, or not known to be a file. */
  labelTableFile?: string;
  stats: Stats;
  units?: string;
  /** GPU *description*; the `WebGLTexture` lives in engine-private `GpuResources`. */
  gpu: GpuFormatInfo;
  /** Every raw header field, for the UI header panel. */
  headerJson: string;
  toTemplate?: TemplateSpace;
  worker: WorkerRef;
  handle: Handle;
}

/**
 * §4.3's `toTemplate`, widened for directed task 8 (2026-08-28 — `docs/DECISIONS.md`).
 *
 * Phase 2 shipped this as `{ name, kind: 'affine', matrix }`, and §3 said in one line that
 * "nonlinear warps are out of scope". They are not any more: on a SimNIBS subject the affine is the
 * transform that **does not exist** — `charm` writes no `MNI2conform_12DOF.txt` at all `[DATA]` —
 * while the nonlinear pair `toMNI/Conform2MNI_nonl.nii.gz` / `toMNI/MNI2Conform_nonl.nii.gz` is
 * always there. Keeping the readout affine-only meant that on the reference dataset, the MNI column
 * was permanently greyed out with "not in a template space", which is the honest answer to the
 * question Phase 2 asked and the wrong answer to the question a user asks.
 *
 * The Phase-2 shape is still assignable: `kind` gains `'simnibs'`, everything else is optional and
 * additive.
 *
 * **Directions, once.** `matrix` is **world → template**, as it always was. The two field ids point
 * at ordinary `VolumeDataset`s (4-D, three volumes) loaded through the normal §5 worker path;
 * `forwardFieldId` is subject → template and `inverseFieldId` template → subject. A deformation
 * field's voxel values *are* the target-space coordinates, so both directions are a forward
 * trilinear sample of the appropriate field and neither is an iterative inversion
 * (`view/spaces.ts` derives all of this from `simnibs/utils/transformations.py`).
 */
export interface TemplateSpace {
  name: 'MNI152' | 'MNI305';
  /** `'affine'` = the Phase-2 header-derived form; `'simnibs'` = a `toMNI/` folder on disk. */
  kind: 'affine' | 'simnibs';
  /** World RAS mm → template mm. Identity when {@link TemplateSpace.hasAffine} is false. */
  matrix: mat4;
  /**
   * False when no affine transform was found and `matrix` is a placeholder identity — the readout
   * then offers only the nonlinear space, rather than reporting the cursor unchanged as "MNI".
   */
  hasAffine?: boolean;
  /** The file `matrix` came from, e.g. `MNI2conform_12DOF.txt`, for the readout's label. */
  affineFile?: string;
  /**
   * True when a `Conform2MNI_nonl.nii.gz` was **found on disk** for this subject, whether or not it
   * has been loaded yet.
   *
   * Separate from {@link TemplateSpace.forwardFieldId} because the warp is loaded *on demand*, the
   * first time the nonlinear space is selected — and a `<select>` cannot select a disabled option,
   * so an option that is only enabled once the field has loaded can never be the thing that starts
   * the load. The space is therefore offered as soon as the file is known to exist; the readout row
   * says "loading…" for the seconds it takes, and `toSpace` still returns null until it lands.
   */
  nonlinearAvailable?: boolean;
  /** `Conform2MNI_nonl.nii.gz` as a dataset: subject → template. */
  forwardFieldId?: DatasetId;
  /** `MNI2Conform_nonl.nii.gz` as a dataset: template → subject, for typed entry. */
  inverseFieldId?: DatasetId;
}

export interface MeshFieldInfo {
  gmshViewIndex?: number;
  name: string;
  source: 'node' | 'elm';
  ncomp: 1 | 3 | 9;
  n: number;
  units?: string;
  /** True when the file left gaps (filled with NaN, §6.2). */
  partial: boolean;
  /** Of the magnitude when `ncomp > 1`. */
  stats: Stats;
}

export interface MeshTag {
  id: number;
  name?: string;
  /** 0..1 */
  color: vec4;
  kind: 'tri' | 'tet';
  count: number;
}

export interface OrientReport {
  components: number;
  openComponents: number;
  nonManifoldEdges: number;
  flippedComponents: number;
}

export interface MshOptions {
  /** 0..1 (wire form is Rust `Vec<(i32,[u8;4])>` / `Record<number,[u8;4]>`). */
  tagColor: Record<number, vec4>;
  tagVisible: Record<number, boolean>;
  views: {
    name?: string;
    customMin?: number;
    customMax?: number;
    rangeType?: number;
    saturateValues?: boolean;
    colormapNumber?: number;
    showScale?: boolean;
    vectorType?: number;
    /** `View[n].Visible`; absent preserves legacy view defaults. */
    visible?: boolean;
    /** `View[n].ColormapAlphaPower`; preserved metadata, not approximated by the renderer. */
    colormapAlphaPower?: number;
  }[];
}

export interface MeshDataset {
  kind: 'mesh';
  id: DatasetId;
  name: string;
  path?: string;
  /**
   * USER-EDITABLE ADDITIONAL transform; ALWAYS identity on load. **Mesh coordinates are always
   * delivered in world mm with any file transform already applied** (§3), so an agent that finds
   * itself asking "is `transform` already in the vertices?" has the answer: never.
   */
  transform: mat4;
  /**
   * What the loader already baked into the node coordinates (identity for Gmsh/STL/PLY/OBJ; the
   * GIfTI/FreeSurfer matrix when one was applied).
   */
  appliedTransform: mat4;
  /** GIfTI CoordinateSystem strings, verbatim, when the file carried them. */
  dataSpace?: string;
  transformedSpace?: string;
  /** Of the delivered (world-mm) node coordinates, before `transform`. */
  bounds: Aabb;
  nNodes: number;
  nTris: number;
  nTets: number;
  hasTris: boolean;
  fields: MeshFieldInfo[];
  /**
   * `MeshMeta.labelTables` (§6.5.1), keyed by **node-field name** — the `<LabelTable>` of a
   * `.label.gii` or the colortable of a `.annot`.
   *
   * Without this the `.label.gii`'s table stopped at the wire: `MeshLayer.colorMode:'label'` and
   * `MeshLayer.label.table` were implemented in the shader and in `layers/mesh.ts`, and nothing
   * could fill them from a file the user opened. R5's "one Region panel for every labelled thing"
   * names surface annotations as one of its three, so this is the field that makes the third
   * reachable.
   */
  labelTables?: Record<string, LabelTable>;
  /**
   * The non-mesh half of a Gmsh **parsed post-processing view** (`.geo` / `.pos`, §6.2) — points,
   * text labels and line segments. `undefined` for every other format.
   *
   * The view's `ST`/`SQ` triangles are not here: they are this dataset's triangles, with the
   * per-corner values on the node field named `value`. This is what `defaultLayerFor` seeds a
   * points layer from, and it is retained on the dataset so the layer can be rebuilt (a colormap
   * change, a Reset) without re-reading the file.
   */
  geo?: GeoData;
  tags: MeshTag[];
  skipped: { elemType: number; count: number }[];
  opt?: MshOptions;
  orient: OrientReport;
  /** Set by the `buildTopology` op (§6.5). */
  topologyBuilt: boolean;
  worker: WorkerRef;
  handle: Handle;
}

/** §4.3 tractograms (2026-11-05). Bulk arrays stay in the worker, as a mesh's do. */
export interface TractFieldInfo {
  /** The file's own name, or `<source>:<field>:<op>` when sampled. */
  name: string;
  units?: string;
  /** Finite samples only: a NaN is excluded from every statistic. */
  stats: Stats;
  /** Samples with no value, e.g. outside the sampled source. */
  nanCount: number;
  /** `length_mm`, computed at load; a file's own field of that name wins. */
  builtin?: boolean;
  /** dps only: integral with at most 4096 distinct values, offered as a group source. */
  categorical?: boolean;
  /** Came from `Engine.sampleTracts`, recorded in `TractogramDataset.samples`. */
  sampled?: boolean;
}

export interface TractGroupInfo {
  id: number;
  name: string;
  count: number;
  color?: vec4;
}

/** `maxPoints: null` asks for `TRACT_FULL_MAX_POINTS` (§9.2). */
export interface TractBudget {
  maxPoints: number | null;
  seed: number;
}

export interface TractSampleSpec {
  tractogramId: DatasetId;
  sourceId: DatasetId;
  /** Mesh sources; absent for a volume. */
  field?: { source: 'node' | 'elm'; name: string };
  /** Scalar volumes; default 0. */
  volumeIndex?: number;
  /** Anything but `'value'` needs a 3-vector. */
  op: 'value' | 'magnitude' | 'dot' | 'abs-dot' | 'abs-cross';
  /** The frame a 3-frame volume's components are stored in, as for a tensor layer; default `'world'`. */
  basis?: 'world' | 'voxel' | 'fsl';
  /** Default `<source>:<field>:<op>`. */
  name?: string;
}

/** `offsets` has one more entry than held streamlines; `sourceIndex` is each one's index in the file. */
/** §6.3.1: one piece of `Engine.tractScan`, whole streamlines in file order. */
export interface TractScanChunk {
  /** File index of this chunk's first streamline. Chunks arrive in file order with no gaps. */
  firstSource: number;
  /** count + 1 entries, starting at 0. */
  offsets: Uint32Array;
  /** xyz triples, world RAS mm, the same frame as `tractPoints`. */
  positions: Float32Array;
  /** One value per streamline in this chunk: the file's own per-streamline fields and attached tables. */
  streamlineFields: Record<string, Float32Array>;
  /** One value per point in this chunk: TRK scalars and an attached `.tsf`. Not TRX `dpv/`: requesting one rejects. */
  vertexFields: Record<string, Float32Array>;
}
export interface TractScanOptions {
  signal?: AbortSignal;
  /** Names to deliver; absent or empty is geometry only. A name that cannot cover every streamline rejects. */
  fields?: string[];
}

export interface TractStructure {
  offsets: Uint32Array;
  sourceIndex: Uint32Array;
}

export interface TractogramDataset {
  kind: 'tractogram';
  id: DatasetId;
  name: string;
  path?: string;
  format: 'trx' | 'tck' | 'trk';
  /** What this copy holds, after the budget. */
  nStreamlines: number;
  nPoints: number;
  /** What the file holds. */
  sourceStreamlines: number;
  sourcePoints: number;
  budget: TractBudget;
  bounds: Aabb;
  /** dpv: one value per point. */
  vertexFields: TractFieldInfo[];
  /** dps: one value per streamline. */
  streamlineFields: TractFieldInfo[];
  /** The file's own named groups (TRX `groups/`). */
  groups: TractGroupInfo[];
  /** Every `sampleTracts` that produced a field, in order. */
  samples: TractSampleSpec[];
  /** Bumped when the worker's arrays are replaced; every field not in `samples` is then gone. */
  generation: number;
  /** Bumped when a field's values change in place. */
  fieldRevision: number;
  /** Non-fatal facts about placement, e.g. an assumed voxel order. */
  notes: string[];
  headerJson: string;
  worker: WorkerRef;
  handle: Handle;
}

export type Dataset = VolumeDataset | MeshDataset | TractogramDataset;

// **Mesh bulk arrays never reach the UI thread.** Nodes/tets/tris/fields stay in the dataset's
// worker; the UI thread sees only draw-ready buffers (uploaded to GL, then dropped) and probe results.

// ---------------------------------------------------------------------------------------------
// §4.4 Layers
// ---------------------------------------------------------------------------------------------

export interface LayerBase {
  id: LayerId;
  datasetId: DatasetId;
  name: string;
  visible: boolean;
  opacity: number;
  pickable: boolean;
  showColorbar: boolean;

  // -------------------------------------------------------------------------------------------
  // Appended for §13's modules (2026-08-30 — see `docs/DECISIONS.md`). Optional, and absent means
  // exactly what every layer written before today said: nobody but the core owns this layer.
  // -------------------------------------------------------------------------------------------

  /**
   * The id of the module whose edits this layer carries (`<vendor>.<name>`), or absent for a
   * core-owned layer.
   *
   * A plain `string`, not a union, and **nothing in the engine reads it**: §4.4 is the scene model,
   * not the app's module table, so this is a tag the engine carries and never interprets. It exists
   * because §4.6 reassigns every `LayerId` on load, so a module looking for its own layer after a
   * scene opens has nothing else to match on — dataset, kind and name are shared by two subjects'
   * contact layers, and by two runs of the same one.
   *
   * The app uses it to put a read-only summary row where the core property editor would go, so a
   * module's invariants (per-point colour, radius, ordering) cannot be edited around its back.
   */
  module?: string;
}

export interface VolumeLayer extends LayerBase {
  kind: 'volume';
  /** 0 unless `nvols > 1`. Changing it is a `volumeFrame` op (§6.5.2): new texture bytes + new Stats. */
  volumeIndex: number;
  /**
   * §7.3: absent means scalar frames. Explicit opt-in avoids treating six-frame time series as DTI.
   * `order` is the producer's component order: FSL `dtifit` / SimNIBS, NIfTI SYMMATRIX, or MRtrix3
   * `dwi2tensor` (xx,yy,zz,xy,xz,yz, stored in world axes, so `basis: 'world'`).
   */
  tensor?: {
    order: 'fsl' | 'nifti' | 'mrtrix';
    basis: 'fsl' | 'voxel' | 'world';
    stride: 1 | 2 | 4 | 8;
    minFA: number;
  };
  /** `string` = user `.json` colormap id (§7.6). */
  colormap: ColormapName | string;
  colormapNegative?: ColormapName | string;
  scale: Scale;
  threshold: Threshold;
  /** Forced to `'nearest'` when `dataset.isLabel`. */
  interpolation: 'linear' | 'nearest';
  labelMode: 'fill' | 'outline' | 'both';
  /** Render-target px (§7.0.5). */
  outlineWidthPx: number;
  /** `undefined` = all. */
  visibleLabels?: Uint32Array;
  labelOpacity?: Record<number, number>;
  /**
   * R5's colour picker: per-label colour overrides, id → 0..1 RGBA, beating the dataset's
   * `LabelTable` (added 2026-08-27 by the Phase-2 integrator — see `docs/DECISIONS.md`).
   *
   * It is on the **layer** and not on the table because §4.6 does not serialise a `LabelTable` (it
   * is re-derived from the LUT on load), and R5 requires that "edits persist in the scene". A plain
   * `Record<number, vec4>` rather than a patched table for the same reason: this is the whole of the
   * edit, it is JSON as it stands, and the file's own colours stay readable underneath it, which is
   * what makes a per-row Reset possible at all.
   */
  labelColors?: Record<number, vec4>;
  /** `'numbers'` declines §7.6's assumed FreeSurfer names. Absent: they apply when they pass. */
  labelNames?: 'numbers';
  /**
   * R5's selection: the labels drawn with the outline emphasis (added 2026-08-27, as above).
   *
   * A plain array, unlike `visibleLabels`' `Uint32Array`: a selection is a handful of ids that a
   * panel edits click by click, not a filter over up to 65535 of them, and keeping it JSON keeps
   * `SerializableLayer` a straight `Omit` of one field rather than two.
   */
  selectedLabels?: number[];
  showIn3D: boolean;
  /** `'f32'` forces R32F, guarded by `caps.floatLinear`. */
  precision: 'auto' | 'f32';
  /**
   * The volume's **3D surface** (directed task 2, 2026-08-28 — see `docs/DECISIONS.md`).
   *
   * Additive and optional: absent means the volume has no isosurface, which is what every layer
   * written before this field said and still says. Present and `enabled`, it makes the volume layer
   * the **owner** of one or more linked `IsosurfaceLayer`s that the engine derives — it does not add
   * rows to `Scene.layers`. That ownership is the whole point: the surfaces follow the volume's 4D
   * `volumeIndex`, its `visible` flag and (for a label volume) its `visibleLabels` /
   * `selectedLabels` / `labelColors`, and they go when the volume goes.
   *
   * `iso` and `color` describe the **scalar** case: one surface at one level. For a label volume the
   * engine derives one surface per visible-or-selected region at `label − 0.5` in that region's LUT
   * colour (`labelColors` first), so neither field is read.
   */
  iso3d?: VolumeIso3d;
  /**
   * Freeview's "Clear background" (§7.3, 2026-11-02): scalar voxels whose physical value is at or
   * below `value` draw nothing, so the pane background shows through instead of the colormap's
   * bottom colour. `value` absent = the volume's background level (`backgroundLevel`: its low
   * plateau, else its minimum). **Absent = off**, the previous picture. `defaultVolumeLayer` turns it
   * on for a volume that has a low plateau (`hasBackgroundFill`).
   * Ignored for label volumes and tensor glyphs.
   */
  clearBackground?: VolumeClearBackground;
  /**
   * Thick-slab projection in slice panes (§7.3, 2026-12-12): maximum, minimum or mean of the
   * physical values along the plane normal over `thicknessMm` centred on the plane, before the
   * scale and threshold. **Absent = the single-sample slice**, the previous picture. Ignored for
   * label volumes and tensor glyphs. A `showIn3D` plane shows the same slab image.
   */
  slab?: VolumeSlab;
  /**
   * The volume rendered **as a volume** in 3D panes (§7.3.1, 2026-12-12). Absent = not raycast,
   * the previous picture. Scalar volumes only: ignored for label volumes, RGB and tensor glyphs.
   */
  raycast?: VolumeRaycast;
}

/** §4.4's `VolumeLayer.raycast`. Plain JSON. */
export interface VolumeRaycast {
  /**
   * `'mip'`: per pixel, the largest value the ray meets that passes the layer's threshold.
   * `'composite'` (2026-12-12): front-to-back accumulation, colour from the layer's LUT and opacity
   * from `opacity`.
   */
  mode: 'mip' | 'composite';
  /** `'composite'` only. Absent = `defaultRaycastOpacity` of the render's window (`scale` below). */
  opacity?: VolumeRaycastOpacity;
  /**
   * The render's own colour window (2026-12-12), so the slices can be re-windowed without changing
   * the 3D picture. **Absent = the layer's `scale`**, the previous picture.
   */
  scale?: Scale;
}

/**
 * §7.3.1's opacity ramp, in physical units: 0 at or below `lo`, rising linearly to `max` at `hi`
 * and flat above. `max` is the opacity of **one millimetre** of material, 0..1.
 */
export interface VolumeRaycastOpacity {
  lo: number;
  hi: number;
  max: number;
}

/** §4.4's `VolumeLayer.slab`. Plain JSON. */
export interface VolumeSlab {
  mode: 'max' | 'min' | 'mean';
  thicknessMm: number;
}

/** §4.4's `VolumeLayer.clearBackground`. Plain JSON. */
export interface VolumeClearBackground {
  enabled: boolean;
  value?: number;
}

/** §4.4's `VolumeLayer.iso3d`. Plain JSON, so `SerializableLayer` needs no new `Omit`. */
export interface VolumeIso3d {
  /** The **3D surface** switch. `false` keeps the settings without building anything. */
  enabled: boolean;
  /** Scalar volumes only: the level, in physical units. Defaults to `iso3dSuggestedLevel` (§4.4). */
  iso: number;
  /** Scalar volumes only: 0..1 RGBA, like every colour in §4.1. */
  color: vec4;
  /** A multiplier on `LayerBase.opacity` for the surfaces (1 = follow the layer slider exactly). */
  opacity: number;
  /** Smooth (per-vertex) shading; `false` is faceted. */
  smooth: boolean;
  faceMode: 'cull' | 'both';
}

export interface ClipPlane {
  plane: Plane;
  enabled: boolean;
  /**
   * The plane's `offset` tracks the cursor (added 2026-08-27 by the Phase-2 integrator — see
   * `docs/DECISIONS.md`).
   *
   * On the layer rather than in the app's UI store because a saved scene that reopens with the
   * plane where it was but no longer following is a scene that did not round-trip. The arithmetic
   * stays outside React either way (`panels/layers/mesh/state.ts`'s `planesThroughCursor`); this
   * field is what makes the answer survive `serialize()` / `load()`.
   */
  followCursor?: boolean;
}

export interface IsolateSpec {
  tags?: number[];
  field?: {
    source: 'node' | 'elm';
    name: string;
    component: 'mag' | 0 | 1 | 2;
    lo: number;
    hi: number;
  };
  sphere?: { center: vec3; radius: number };
  box?: Aabb;
  labelVolume?: { datasetId: DatasetId; volumeIndex: number; labels: number[] };
  combine: 'all' | 'any';
}

/**
 * How a magnitude becomes an arrow length (added 2026-08-28 — see `docs/DECISIONS.md`).
 *
 * The maths is `derived/glyph-scale.ts`; this is only the state. Every mode sends
 * {@link GlyphScaling.normalizeTo}'s magnitude to exactly {@link GlyphScaling.lengthMm}, which is
 * what the overlay legend line and the colour bar's scaling word both quote.
 */
export interface GlyphScaling {
  /** `'log'` is log10 of |E| above {@link GlyphScaling.logFloor}. */
  mode: 'fixed' | 'linear' | 'sqrt' | 'log';
  /** The length, in **millimetres**, of an arrow at the reference magnitude. */
  lengthMm: number;
  /**
   * The magnitude that maps to `lengthMm`: the field's 99th percentile, its maximum, an explicit
   * value in field units, or `null` for "`lengthMm` per unit of |E|".
   */
  normalizeTo: 'p99' | 'max' | number | null;
  /** `'log'` only, in field units: at and below it an arrow has zero length and is not drawn. */
  logFloor: number;
}

export interface GlyphSpec {
  field: { source: 'node' | 'elm'; name: string };
  shape: 'arrow' | 'line';
  subsample: { everyNth: number } | { maxCount: number };
  /**
   * The legacy strings are still read (`'fixed'`; `'byMagnitude'` = linear, normalised to the field
   * max) so a scene saved before 2026-08-28 round-trips unchanged; new specs carry the object.
   */
  scale: 'fixed' | 'byMagnitude' | GlyphScaling;
  /** Superseded by `scale.lengthMm` when `scale` is an object; kept for the legacy strings. */
  lengthMm: number;
  colorBy: 'magnitude' | 'solid';
  /** 0..1 */
  color: vec4;
  /**
   * @deprecated The 2026-08-28 spelling is {@link GlyphSpec.onCutPlaneOnly}; either being `true`
   * restricts the origins to the slab. It was never implemented under this name (the renderer
   * ignored it outright), which is what the directed task 7 verification found.
   */
  clipToCutPlane: boolean;
  /**
   * Density, third knob (added 2026-08-28): keep only origins within
   * {@link GlyphSpec.cutSlabMm} of the layer's first enabled clip plane. Inert when the layer has
   * none — there is no other "active cut plane" in a 3D pane, and the app's control says so.
   */
  onCutPlaneOnly?: boolean;
  /** Half-thickness, in mm, of the {@link GlyphSpec.onCutPlaneOnly} slab. Default 1. */
  cutSlabMm?: number;
  /**
   * Fraction of the arrow's length taken by the head, 0..0.9 (added 2026-08-28). `0` and
   * `shape: 'line'` are the same picture. Default 0.3, the shape every earlier golden has.
   */
  headProportion?: number;
  /**
   * Draw the glyphs in the 2D slice panes too (added 2026-08-29). Each pane's own cut supplies the
   * origins — one per cut triangle, so the arrows lie exactly on the slice — and the vector is
   * **projected into the slice plane** before it is scaled and coloured: an arrow's length and
   * colour there read the in-plane component, and a vector normal to the slice draws nothing. The
   * pane's corner legend says `IN-PLANE`. Density is `subsample` over the cut's triangles, so
   * `maxCount` means the same thing per pane as it does in 3D. Default off.
   */
  in2D?: boolean;
  /**
   * Where the origins come from (§7.4; added 2026-08-27 — see `docs/DECISIONS.md`).
   *
   * `'surface'` — the default, and what an absent field means — reads them off the de-indexed
   * `SurfacePayload` the layer already has: one origin per surface triangle, with its element number
   * from the same `ownerElm` table §7.2.3 uses. `'volume'` reads them from §6.5.2's `meshCentroids`:
   * **one origin per interior tet**, which is the case a field over all 5,900,498 elements of
   * `ernie_TDCS_1_scalar.msh` invites and which no surface can serve.
   *
   * Both stay inside §7.4's "**No new geometry from WASM**" — `meshCentroids` returns *points*, one
   * per tet, and the renderer binds them as an origin table exactly as it binds the surface's
   * positions. {@link GlyphSpec.subsample} is the density knob in both: for `'volume'` it becomes
   * the op's own `stride`, so a 4.7 M-element mesh never ships 4.7 M origins over the wire.
   */
  origins?: 'surface' | 'volume';
}

export interface MeshLayer extends LayerBase {
  kind: 'mesh';
  colorMode: 'tag' | 'field' | 'solid' | 'label';
  /** 0..1, like every colour in §4 (§4.1). */
  solidColor: vec4;
  field?: { source: 'node' | 'elm'; name: string; component: 'mag' | 0 | 1 | 2 };
  label?: {
    name: string;
    table: LabelTable;
    mode: 'fill' | 'outline' | 'both';
    outlineWidthPx: number;
    visibleLabels?: Uint32Array;
  };
  colormap: ColormapName | string;
  colormapNegative?: ColormapName | string;
  scale: Scale;
  threshold: Threshold;
  /**
   * Per-tag overrides of the layer's look. `colorMode` is the **per-tissue colour source**: absent
   * follows the layer's `colorMode`; `'field'` paints this tag by the layer's `field` even when the
   * layer colours by tag or solid; `'color'` paints it with its fixed colour (`color`, else the
   * dataset's tag colour) even when the layer colours by field. One mesh can therefore show the
   * field inside the grey matter and a fixed skull colour around it, in 3D, in the 2D cut and on a
   * clip cap alike.
   */
  tagStyle: Record<
    number,
    { visible: boolean; opacity: number; color?: vec4 /* 0..1 */; colorMode?: 'field' | 'color' }
  >;
  edges: { surface: boolean; caps: boolean };
  /** 0..1 */
  edgeColor: vec4;
  edgeWidthPx: number;
  flatShading: boolean;
  /** `'both'` forced when `orient.openComponents > 0`. */
  faceMode: 'cull' | 'both';
  clip: { planes: ClipPlane[] /* max 6 */; caps: boolean; capColorMode: 'inherit' | 'tag' };
  isolate?: IsolateSpec;
  glyphs?: GlyphSpec;
  contoursIn2D: boolean;
  contourWidthPx: number;
  fillIn2D: boolean;
  /**
   * The 2D contour's own colour (§7.4, directed task 12), 0..1.
   *
   * `undefined` means "the layer's `edgeColor`", which is what every mesh contour was before this
   * field existed — so a tet mesh, whose contours are tissue boundaries and belong to the wireframe
   * the user already styled, is unaffected. A **surface** layer is seeded with one entry of
   * `SURFACE_CONTOUR_PALETTE` at load, because a surface's contour is the only thing that layer
   * draws in a 2D pane and Freeview's answer to "which outline is which" is one colour per surface.
   */
  contourColor?: vec4;
  /**
   * §4.4 (2026-10-30): **per-field display state and metadata**, keyed by field name (a node and an
   * element field of one name share an entry). Optional; absent is the behaviour before it existed.
   * The layer's own `colormap` / `scale` / `threshold` are always what draws the ACTIVE field; an
   * entry is read when its field becomes active and written for the field being left.
   */
  fields?: Record<string, MeshFieldDisplay>;
}

/** One field's entry in {@link MeshLayer.fields}. Every member is optional. */
export interface MeshFieldDisplay {
  units?: string; // shown beside the name; a `.msh` carries none, so absent shows the bare name
  label?: string; // display name; absent = the field's own name
  colormap?: ColormapName | string;
  colormapNegative?: ColormapName | string;
  scale?: Scale;
  threshold?: Threshold;
}

export interface IsosurfaceLayer extends LayerBase {
  kind: 'iso';
  source: {
    datasetId: DatasetId;
    volumeIndex?: number;
    /**
     * **One region of a label volume**, isolated at the sample (appended 2026-08-28 for §4.4's
     * `VolumeLayer.iso3d` — see `docs/DECISIONS.md`).
     *
     * Present means the surface comes from §6.5.2's `marchingCubesLabel` rather than
     * `marchingCubes`, and `iso` is unread. It has to be its own op, not a level: a label volume's
     * samples are ids, so `value >= k - 0.5` is the union of every id at or above `k`, and SimNIBS
     * ids do not nest.
     */
    label?: number;
    field?: { source: 'node' | 'elm'; name: string; component: 'mag' | 0 | 1 | 2 };
  };
  iso: number;
  /** 0..1 */
  color: vec4;
  smooth: boolean;
  faceMode: 'cull' | 'both';
}

/**
 * How a point is drawn. `sphere` and `dot` are the two markers a points layer has always had; the
 * other three are solids that stand on a surface, their axis along its normal: the two electrodes on
 * the head's outermost one, `disc` on the nearest (§7.2).
 */
export type PointShape = 'sphere' | 'dot' | 'disc' | 'eeg-electrode' | 'stim-electrode';

export interface PointsLayer extends LayerBase {
  kind: 'points';
  points: {
    name?: string;
    position: vec3;
    color?: vec4 /* 0..1 */;
    radiusMm?: number;
    /**
     * The point's scalar, if it has one — an `SP`'s value, or a `VP`'s magnitude (§6.2). Kept
     * alongside the colour rather than baked into it so `colorMode: 'value'` can be recomputed
     * when the colormap or the scale changes, which is what makes the editor's colormap picker
     * work without reloading the file.
     */
    value?: number;

    // -----------------------------------------------------------------------------------------
    // Appended for §13's modules (2026-08-30 — see `docs/DECISIONS.md`). All three are optional,
    // and a points layer with none of them behaves exactly as it did: the array index stays the
    // engine's own key (`ProbeRow.labelId`, `nearestPoint`), and nothing here changes a pixel.
    // -----------------------------------------------------------------------------------------

    /**
     * A **stable identity** for this point, unique within the layer.
     *
     * The array index is the engine's transient key and cannot be an identity: deleting the second
     * of twelve contacts renumbers ten of them, and a selection or an undo step holding an index
     * then points at the wrong electrode. An id survives an insertion, a deletion and a whole
     * `points` array replacement, which is what a point-editing tool selects by.
     *
     * The engine mints `p<n>` for points it places; an importer mints its own (`c<n>` for a row
     * read out of a table). Nothing derives meaning from the string.
     */
    id?: string;

    /**
     * Which set this point belongs to — an sEEG electrode, a montage, a parcel.
     *
     * Uninterpreted by the engine, exactly like {@link LayerBase.module}: it exists so that one
     * points layer can hold twelve shafts without twelve layers, each of which would mount a full
     * property editor, add a `[`/`]` stop and take a probe row of its own (§4.4).
     */
    group?: string;

    /**
     * This point's 1-based position **within its {@link group}** — contact 1 is the deepest.
     *
     * Separate from the array order because the array is drawing order and the ordinal is anatomy:
     * a contact inserted between 4 and 5 lands wherever the editor put it in the array and is still
     * ordinal 5 once the shaft is renumbered.
     */
    ordinal?: number;

    /**
     * Which way the point faces, away from the surface it stands on; need not be a unit vector. Only
     * the solid shapes read it. Absent, the engine takes the surface's normal there (§7.2).
     */
    normal?: vec3;
  }[];
  shape: PointShape;
  radiusMm: number;
  /** 0..1 */
  color: vec4;
  showLabels: boolean;

  // -------------------------------------------------------------------------------------------
  // Appended for parsed Gmsh views (`.geo` / `.pos`, directed task 6). Every field is OPTIONAL or
  // has a default that reproduces the previous behaviour exactly, so a Phase-2 scene that names a
  // points layer loads unchanged (ARCHITECTURE §4.4, DECISIONS 2026-08-28).
  // -------------------------------------------------------------------------------------------

  /**
   * Free-standing 3D text labels, screen-projected in the overlay pass (§7.2 pass 3).
   *
   * Separate from `points[].name` because a parsed view's `T3` anchors are independent of its
   * `SP`s: SimNIBS puts each label 5 mm above its electrode so the text does not sit inside the
   * sphere, and a net with more labels than points (or none) is a legal file. When the two counts
   * match the loader ALSO copies the text onto `points[].name`, so the probe row names the
   * electrode under the crosshair.
   */
  labels?: { position: vec3; text: string }[];
  /** Multiplier on the overlay font's size for {@link PointsLayer.labels}. Default 1. */
  labelScale?: number;
  /** 0..1. Defaults to {@link PointsLayer.color} when absent. */
  labelColor?: vec4;
  /**
   * `SL` line segments, **6 floats per segment** (two world-mm endpoints) — the same packing the
   * `contours` op returns, so they draw through the §7.0.6 screen-space quad expansion and get a
   * constant screen width like a 2D contour.
   */
  lineSegments?: Float32Array;
  /** Render-target pixels, like every other `*WidthPx` (§7.0.5). Default 2. */
  lineWidthPx?: number;
  /** 0..1. Defaults to {@link PointsLayer.color} when absent. */
  lineColor?: vec4;
  /**
   * `'solid'` (the default, and the Phase-2 behaviour) paints every point {@link PointsLayer.color};
   * `'value'` runs `points[].value` through {@link PointsLayer.colormap} over
   * {@link PointsLayer.valueRange}.
   *
   * Named `valueMode` and not `colorMode` on purpose. `MeshLayer.colorMode` is a *different*
   * four-value union on the same `Layer` union, and TypeScript widens a spread of
   * `Partial<Layer>` to the union of both — which made every `addLayer({ ...patch })` call site
   * stop compiling (`packages/app`'s scene restore is the one that caught it).
   */
  valueMode?: 'solid' | 'value';
  colormap?: ColormapName | string;
  /** The value range `colorMode: 'value'` maps across. Absent = the layer's own min..max. */
  valueRange?: { lo: number; hi: number };

  // -------------------------------------------------------------------------------------------
  // Appended for §13's modules (2026-08-30 — see `docs/DECISIONS.md`). Both are optional and both
  // default to the behaviour a points layer has had since Phase 2, so no existing scene and no
  // §11 golden moves.
  // -------------------------------------------------------------------------------------------

  /**
   * How visible a point is in a 2D pane it is **not** on — 0 or absent keeps today's hard cull.
   *
   * §7.2's 2D rule is the sphere ∩ plane disc, and a point further than its own radius from the
   * plane is dropped entirely (`shaders/points.ts`), which is what makes a points layer sweep with
   * the cursor. That is right for a net of scalp electrodes and wrong for a depth electrode: a
   * shaft is 12 contacts on a line that no single slice contains, so scrolling through it shows one
   * contact at a time and never the shaft. Above 0 the off-slice points are drawn as well — the
   * **full-radius** disc at this alpha, projected onto the plane, exactly as Slicer's slice
   * projection draws them — so the shaft stays visible while the slice moves through it.
   *
   * `shape: 'dot'` ghosts at its constant pixel radius, because that is the radius it draws at when
   * it is on the slice; there is no second size to fade to.
   *
   * **The labels do not follow.** A label is text, and text drawn for every point of a 187-electrode
   * net projected onto one axial slice is the unreadable smear §7.2's slab rule exists to prevent,
   * so labels stay slab-culled even when the discs are ghosted. §7.2 states that divergence.
   */
  offPlaneOpacity?: number;

  /**
   * Where the in-pane text comes from — `'labels'` (the default, and the Phase-2 behaviour) draws
   * {@link PointsLayer.labels}; `'names'` draws `points[].name` at each point's own position.
   *
   * `labels` is a Gmsh `T3` array: independent anchors, lifted 5 mm off the electrodes, and a legal
   * file may carry more of them than there are points or none at all (§6.2). A layer whose text
   * simply *is* its points' names had to maintain a parallel array to say so — one that §4.6 does
   * not even serialise, since `labels` is re-derived from the dataset on load. `'names'` is the
   * other, equally common case stated once.
   */
  labelSource?: 'labels' | 'names';

  // -------------------------------------------------------------------------------------------
  // Appended for §13's sEEG UX wave (2026-08-30, second pass — see `docs/DECISIONS.md`). All three
  // are optional and all three default to the behaviour above, so no existing scene changes and no
  // §11 golden moves.
  // -------------------------------------------------------------------------------------------

  /**
   * Per-**segment** RGBA for {@link PointsLayer.lineSegments} — **4 floats per segment**, parallel
   * to its 6-float stride. Absent, and every layer written before today, is the single
   * {@link PointsLayer.lineColor} the segments have always been drawn in.
   *
   * One points layer carries a whole implant (§13: `points[].group` is the electrode), so a single
   * `lineColor` paints fifteen different shafts the same colour and the picture stops saying which
   * line belongs to which contact. Per **segment** and not per group because the engine knows
   * nothing about groups: `lineSegments` is a flat array of endpoints, and a parallel colour array
   * is the only way to say "this segment is that colour" that needs no second concept.
   *
   * An array with fewer than `4 · segments` floats is **ignored** — the layer falls back to
   * `lineColor` — rather than half-applied: a shaft coloured for its first three segments and grey
   * for the rest is a picture that lies about which electrode the rest of it belongs to.
   *
   * Like `lineSegments` it is a `Float32Array`, so §4.6 does not serialise it (`JSON.stringify`
   * makes `{"0":…}` of one); whoever built the segments rebuilds these beside them.
   */
  lineColors?: Float32Array;

  /**
   * Where a name label takes its colour from — `'layer'` (the default, and the behaviour before
   * today) is {@link PointsLayer.labelColor} ?? {@link PointsLayer.color} for every label;
   * `'points'` colours each label by its own point's `color`.
   *
   * Only `labelSource: 'names'` can honour it: a `labels` entry is free-standing text with no point
   * behind it (§6.2), so there is no per-point colour to take. A point with no `color` of its own
   * falls back to the layer's, which is the same fallback `packPoints` uses for the disc — so the
   * label and the marker it names are the same colour by construction.
   */
  labelColorSource?: 'layer' | 'points';

  /**
   * The screen radius of a `shape: 'dot'` marker, in **CSS pixels** — absent is the constant 4 px
   * the dot branch has always drawn at (`overlay/point-ring.ts`'s `DOT_RADIUS_PX`).
   *
   * CSS pixels, not render-target pixels, because that is the unit the constant it replaces is
   * authored in: the shader is sent `uDotPx = dotRadiusPx · uiScale`, and the CPU rule
   * (`discRadiusPx`) multiplies by the same `uiScale`, so the disc, the selection ring and the hit
   * test are one number at every DPR. Clamped to 0.5…64 px on the way in, because a scene file is
   * editable text and a marker larger than the pane is not a size anyone asked for.
   *
   * `shape: 'sphere'` does not read it: a sphere's size is `radiusMm`, which is also its 2D
   * cross-section, its 3D billboard, its label slab and its probe radius.
   */
  dotRadiusPx?: number;
}

/** A parsed view's points, labels and lines, as they sit on a {@link MeshDataset} (§6.5.1). */
export interface GeoData {
  points: { position: vec3; value: number; view: number }[];
  labels: { position: vec3; text: string }[];
  /** 6 floats per segment. */
  lineSegments: Float32Array;
  viewNames: string[];
  views: { name: string; points: number; labels: number; lines: number; tris: number }[];
  bounds: Aabb;
}

/**
 * A **surface** (2026-09-06, `docs/ARCHITECTURE.md` §4.4/§8 R1): a triangle
 * sheet with no tetrahedra — a hemisphere from GIfTI or FreeSurfer, an STL/PLY/OBJ/OFF shell, a
 * `.vtp`. It is what a neuroscientist means by "the pial surface", and it is deliberately **not** a
 * `MeshLayer` with the tet controls greyed out: no tissue tags, no isolation, no glyphs, no 2D fill,
 * no caps. What it has is one colour source at a time — a solid colour, a per-vertex **overlay**
 * (curvature, thickness, a `.func.gii`) or an **annotation** (a `.annot` / `.label.gii` atlas) — its
 * look, its 2D outline and clip planes.
 *
 * The renderer does not know the difference: `scene/surface.ts` projects a `SurfaceLayer` onto the
 * `MeshLayer` shape the triangle passes draw (§7.4), so a surface and a tet mesh's boundary share one
 * shader set. The separation is in the model and the editor, which is where the two are different.
 */
export interface SurfaceLayer extends LayerBase {
  kind: 'surface';
  colorMode: 'solid' | 'overlay' | 'annotation';
  /** 0..1 (§4.1). Seeded from the surface palette in load order (§7.4). */
  solidColor: vec4;
  /** A node field of the dataset (`MeshDataset.fields`, `source: 'node'`). */
  overlay?: { name: string; component: 'mag' | 0 | 1 | 2 };
  /** A label table of the dataset (`MeshDataset.labelTables[name]`), drawn as §7.3's fill/outline. */
  annotation?: {
    name: string;
    table: LabelTable;
    mode: 'fill' | 'outline' | 'both';
    outlineWidthPx: number;
    visibleLabels?: Uint32Array;
  };
  colormap: ColormapName | string;
  colormapNegative?: ColormapName | string;
  scale: Scale;
  threshold: Threshold;
  flatShading: boolean;
  /** `'both'` forced when `orient.openComponents > 0`, as for a mesh. */
  faceMode: 'cull' | 'both';
  edges: boolean;
  /** 0..1 */
  edgeColor: vec4;
  edgeWidthPx: number;
  /** Planes only: a sheet has no interior to cap. */
  clip: { planes: ClipPlane[] /* max 6 */ };
  /** The 2D presence of a surface is its outline (§7.4). */
  contoursIn2D: boolean;
  contourWidthPx: number;
  contourColor: vec4;
}

/**
 * §7.4.1 (2026-11-05). `field` names a dpv for `'vertex'` and a dps for `'streamline'`. `threshold`
 * gates fragments in those two modes only; `streamlineFilter` and `visibleGroups` hide whole
 * streamlines in every mode.
 */
export interface TractsLayer extends LayerBase {
  kind: 'tracts';
  /** `direction` is the local tangent, `ends` the whole streamline's |last − first|. */
  colorMode: 'direction' | 'ends' | 'solid' | 'vertex' | 'streamline' | 'group';
  solidColor: vec4;
  field?: string;
  colormap: ColormapName | string;
  colormapNegative?: ColormapName | string;
  scale: Scale;
  threshold: Threshold;
  /** Inclusive; `null` is an open bound. */
  streamlineFilter?: { field: string; lo: number | null; hi: number | null };
  /** A categorical dps; absent = the file's `groups`. */
  groupField?: string;
  /** Group ids; absent = all. */
  visibleGroups?: number[];
  /**
   * A streamline field: only streamlines where it is finite and above 0 draw. Combines with
   * `streamlineFilter`, so an extension's selection does not take the user's filter away. A field the
   * dataset does not hold hides nothing.
   */
  keepField?: string;
  /** CSS px; at most 1 is the LINE_STRIP fast path. */
  lineWidthPx: number;
  /** Half-thickness drawn in a 2D pane; 0 = not drawn. */
  slabMm: number;
}

export type Layer =
  VolumeLayer | MeshLayer | IsosurfaceLayer | PointsLayer | SurfaceLayer | TractsLayer;

// Layers are ordered bottom→top and appear in every view unless `SliceView.layerVisibility` /
// `View3D.layerVisibility` says otherwise.

// ---------------------------------------------------------------------------------------------
// §4.5 Views, layout, scene
// ---------------------------------------------------------------------------------------------

export type SliceMode = 'axial' | 'coronal' | 'sagittal' | 'oblique';

export interface SliceView {
  id: ViewId;
  mode: SliceMode;
  /** Unit, world RAS. Presets lock it (§3). */
  normal: vec3;
  /**
   * Unit, in-plane, screen up. Re-orthogonalised on load: `up ← normalize(up − (up·n)n)`; rejected if
   * `|up × n| < 1e-4`.
   */
  up: vec3;
  /**
   * In-plane pan/zoom, relative to the **scene bounds centre** — not to the cursor's projection.
   *
   * R3 (*move the crosshair, not the scan*) is why: a pane whose world-to-screen map is a function
   * of `scene.cursor` slides the image whenever the cursor moves, which makes click-to-set-cursor
   * unwritable. See §4.5 and `docs/DECISIONS.md`, 2026-08-27.
   */
  camera: { center: vec2; mmPerPx: number };
  layerVisibility?: Record<LayerId, boolean>;
  /**
   * 2026-12-12, §4.5: present = the pane is **unlinked** and cuts through this point, world RAS mm;
   * absent = linked to `scene.cursor`, as every pane was before.
   */
  cursor?: vec3;
  /**
   * 2026-12-12, §4.5: a volume layer's own look **in this pane only** — each field present replaces
   * the layer's for this pane's draw and pick. Absent, or no entry for a layer, = the layer's look.
   */
  layerDisplay?: Record<LayerId, VolumeDisplayOverride>;
}

/** §4.5's `SliceView.layerDisplay` entry. Plain JSON; ignored for label, tensor and RGB volumes. */
export interface VolumeDisplayOverride {
  scale?: Scale;
  colormap?: ColormapName | string;
  slab?: VolumeSlab;
  /** 2026-12-12: the layer's opacity in this pane only — a volume added on top of another. */
  opacity?: number;
}
// The plane is DERIVED, never stored as a plane: plane = { normal, offset: -dot(normal, p) }, where
// p = view.cursor ?? scene.cursor (`paneCursor`, view/geometry.ts).

export interface Camera3D {
  target: vec3;
  distance: number;
  rotation: quat;
  fovYDeg: number;
  orthographic: boolean;
  /** `near = max(1 mm, fitRadius/1000)`, `far = fitRadius * 8` (§7.2). */
  near: number;
  far: number;
}

export interface View3D {
  id: ViewId;
  camera: Camera3D;
  /** Read by nothing: `VolumeLayer.showIn3D` draws the planes and {@link View3D.slicePlanes} picks them. */
  showSlicePlanes: boolean;
  layerVisibility?: Record<LayerId, boolean>;
  /**
   * 2026-12-21, §4.5: the slice panes whose planes `showIn3D` layers draw here, by `SliceView.id`.
   * Absent = every one in `Scene.slices`, as before; `[]` = none.
   */
  slicePlanes?: ViewId[];
}

export type View = SliceView | View3D;

/**
 * **`'1+3'` and `'3d+1'` were appended for directed task 3, 2026-08-28** (see `docs/DECISIONS.md`):
 * "the 3D viewer is always on". The app's *catalogue* — the toolbar and the `x` cycle — offers only
 * the kinds that contain the 3D pane, and migrates a saved scene that names one of the others; the
 * engine's view model is untouched, so `'1x1'` and `'1x3'` remain expressible and remain what §11's
 * single-pane pixel harnesses set.
 */
export type LayoutKind =
  | '1x1'
  | '1x3'
  | '1x3-horizontal'
  | '2x2'
  | '3d-only'
  /** 3D large on the left, the three slices stacked in a narrow column on the right. */
  | '1+3'
  /** The 3D pane and one slice, side by side. */
  | '3d+1'
  /**
   * Two independent slice panes side by side, `cells` naming two of `Scene.compare` (§4.5,
   * 2026-12-12). `Engine.setLayout` creates a named pane that does not exist yet.
   */
  | 'compare';
export interface Layout {
  kind: LayoutKind;
  cells: ViewId[];
}

export interface Annotations {
  orientationLabels: boolean;
  cornerInfo: boolean;
  /**
   * The RAD/NEU badge (§8), on by default. A host that marks left and right itself may turn it off
   * (2026-12-21). The host's choice, never a scene's: a file always says `true`, and loading one leaves
   * the live value. A screenshot always carries the badge.
   */
  conventionBadge: boolean;
  scaleBar: boolean;
  colorbars: boolean;
  crosshair: boolean;
  /**
   * The 3D pane's orientation cube (directed task 10, 2026-08-28; ARCHITECTURE §4.5 / §7.2,
   * `docs/DECISIONS.md`).
   *
   * **Additive, and off by default.** A 3D pane's edge letters say which way is up at the edges;
   * nothing said which way the head is *facing* once the camera left a preset, which is the same
   * laterality-safety gap §8 opened the 2D chrome for. Default `false` for the reason `scaleBar` and
   * `colorbars` are: switching it on by default would move every §11 golden that contains a 3D pane,
   * and that is a `docs/DECISIONS.md` conversation rather than a patch.
   *
   * A scene saved before this field existed deserialises with it absent, which reads as off — the
   * same picture it was saved as.
   */
  orientationCube: boolean;
  /**
   * 2026-12-12: `false` hides every mark and measurement in every pane and in screenshots; nothing
   * is deleted. Absent = shown, so every scene saved before it draws its annotations as before.
   */
  marks?: boolean;
}

export interface QualityLevel {
  name: 'full' | 'interacting' | 'reduced';
  /** 1 = one device pixel per CSS px. */
  dprScale: number;
  msaa: 0 | 2 | 4;
  /**
   * 1 = exact.
   *
   * There is deliberately **no `edges` field**. §7.2's fallback set may change displayed
   * *resolution*, never what is displayed: element edges are a feature the user switched on, so
   * they stay on through orbit / pan / dolly. Same enforcement as `interpolation`'s — the knob has
   * no field, so no level can name it.
   */
  capDecimation: number;
  oit: boolean;
}

/**
 * The **runtime** graph: it holds TypedArrays, GPU handles and worker handles, and is *not*
 * JSON-serialisable. GL objects live in an engine-private map keyed by `DatasetId`, declared in
 * `packages/engine/src/gl/resources.ts` (not part of this frozen file).
 */
// ---------------------------------------------------------------------------------------------
// Measurements — directed task 11 (2026-08-28). Additive; see ARCHITECTURE §4.5 / §7.5 and
// docs/DECISIONS.md.
// ---------------------------------------------------------------------------------------------

export type MeasurementId = string;

/**
 * A distance or an angle the user placed, in **world RAS millimetres** (§3).
 *
 * World points, never pane pixels, and that is the whole design: a measurement placed in the axial
 * pane has to be the same length when the pane is zoomed, when the convention flips to radiological,
 * and when it is looked at from the 3D pane. A screen-space measurement is none of those things —
 * it is a number about the window, not about the subject.
 *
 * `points` carries **two** entries for `'distance'` and **three** for `'angle'`, whose vertex is
 * `points[1]`: the angle is the one at the shared endpoint of the two segments, which is what the
 * three clicks that made it drew.
 */
export interface Measurement {
  id: MeasurementId;
  kind: 'distance' | 'angle';
  /** What §8's measurement panel lists it as — `M1`, `M2`, … unless the user renamed it. */
  name: string;
  /** 2 points for `'distance'`, 3 for `'angle'` (vertex = `points[1]`). World RAS mm. */
  points: vec3[];
  /**
   * A per-measurement colour override, 0..1 like every colour in §4 (§4.1).
   *
   * **Optional, and absent is the normal case**: with no override the overlay draws it in
   * `OverlayTheme.measure`, so every measurement follows the window's theme — which is what
   * "theme-aware" has to mean for something that is saved in the scene and reopened by a reader
   * using the other theme. A colour baked in at placement time would be a light-theme measurement
   * drawn over a dark pane forever.
   */
  color?: vec4;
  /** The pane the points were placed in, for §8's jump-to. Absent for a loaded scene's own. */
  viewId?: ViewId;
}

export interface Scene {
  version: 1;
  datasets: Map<DatasetId, Dataset>;
  /** bottom → top */
  layers: Layer[];
  activeLayerId: LayerId | null;
  /** Independent of layout, so `'3d-only'` keeps plane state. */
  slices: SliceView[];
  view3d: View3D;
  layout: Layout;
  cursor: vec3;
  hover: vec3 | null;
  radiological: boolean;
  /** 0..1 */
  background: vec4;
  lighting: { ambient: number; headlight: boolean };
  annotations: Annotations;
  transparency: { mode: 'twoPhase' | 'sorted' | 'peel'; peelLayers?: number };
  quality: QualityLevel;
  /**
   * The measurements placed in this scene (directed task 11, 2026-08-28) — **scene state**, so they
   * are drawn in every pane that contains them and saved with the scene (§4.6).
   *
   * Not a layer: a measurement has no dataset, nothing colours it, and nothing about it belongs in
   * the layer panel's stacking order. Not host chrome either — R5's rule that "edits persist in the
   * scene" is exactly what a measurement is, and one that vanished on save/load would be a note
   * taken in disappearing ink.
   */
  measurements: Measurement[];
  /**
   * The `'compare'` layout's panes (§4.5, 2026-12-12): slice views with their own mode and
   * `layerVisibility`, kept out of `slices` so the three canonical panes, the 3D view's slice planes
   * and every older build see exactly the slices they always did. Absent until the layout is first
   * chosen; kept, like `slices`, when another layout is.
   */
  compare?: SliceView[];
  /** §7.5's annotation marks (2026-12-12): arrows, pen strokes and lassos. Newest last. */
  marks: Mark[];
}

// ---------------------------------------------------------------------------------------------
// Marks — the Annotate menu's arrow, pen and lasso (2026-12-12). Additive; ARCHITECTURE §4.5 / §7.5.
// ---------------------------------------------------------------------------------------------

export type MarkId = string;

/**
 * A freehand annotation drawn in a 2D pane, in **world RAS millimetres** like a `Measurement`.
 *
 * `points` is `[tail, head]` for `'arrow'`, an open polyline for `'pen'` and a closed one for
 * `'lasso'` (the last point joins the first). Every point lies on the plane the mark was drawn on,
 * whose unit `normal` is kept so a 2D pane shows the mark only when it is on that plane and so a
 * lasso's area is taken in that plane. Named `marks` because `Scene.annotations` is the chrome.
 */
export interface Mark {
  id: MarkId;
  kind: 'arrow' | 'pen' | 'lasso';
  points: vec3[];
  normal: vec3;
  /** An arrow's label, in the overlay font's charset. Absent = none. */
  text?: string;
  /** The pane it was drawn in. */
  viewId?: ViewId;
}

/** One mark or one measurement, by id: what a click selects and `Delete` removes (2026-12-12). */
export interface AnnotationRef {
  kind: 'mark' | 'measurement';
  id: MarkId | MeasurementId;
}

// ---------------------------------------------------------------------------------------------
// §4.6 ViewSpec — the persisted form (`*.tetravox.json`)
// ---------------------------------------------------------------------------------------------

/** One role-keyed sidecar of a `DatasetRef` (§6.5.1's `lut` / `opt`). */
export interface SidecarRef {
  /**
   * Relative to the **dataset's own directory**, not to the scene file.
   *
   * A sidecar lives beside the file it describes — `ernie.msh.opt` beside `ernie.msh`,
   * `labeling_LUT.txt` beside `labeling.nii.gz` — so anchoring it to the dataset is what makes a
   * relocated dataset bring its sidecars with it. Anchoring it to the scene file instead would
   * resolve to the old directory the moment the data moved, which is the case relocation exists for.
   */
  path: string;
  /** Fallback when the dataset-relative path misses, exactly as `DatasetRef.absPath` is. */
  absPath?: string;
}

export interface DatasetRef {
  id: DatasetId;
  kind: 'volume' | 'mesh' | 'tractogram';
  name: string;
  /** Relative to the scene file. */
  path: string;
  /** Fallback when the relative path misses. */
  absPath?: string;
  /** `tvxfp1-<len:16hex>-<hash:16hex>` — see §4.6; produced by `tvx_core::fingerprint`. */
  fingerprint: string;
  /**
   * The §6.5.1 sidecars this dataset was opened with — the `.msh.opt` and the label LUT.
   *
   * §7.6 makes them load-time inputs, not layer state: tissue **names** come from a `.msh.opt`
   * (`ernie.msh` has no `$PhysicalNames` at all), tag colours and visibility are seeded from it, and
   * a label volume's names and colours come from its `_LUT.txt`. None of that is in `Layer`, so a
   * spec that recorded only `path` reopened the same file as a different-looking dataset: the tissue
   * table read `tag 1` … `tag 1099`, the head rendered in the deterministic fallback palette, and a
   * cursor readout that said `515 · Bone-Cortical` said `515 · —`. R5's "persists through scene
   * save/load" was true of the *edits* and false of the table they are edits against.
   */
  sidecars?: {
    lut?: SidecarRef;
    opt?: SidecarRef;
    /**
     * Per-vertex files attached to this surface after it opened (`Engine.attachSurfaceData`,
     * 2026-09-06): a `.annot`, a morph file, a data-only GIfTI. Anchored to the dataset like the
     * other two roles — `segmentation/lh.ernie_DK40.annot` is `../segmentation/…` from
     * `surfaces/lh.pial.gii` — and re-attached best-effort on load, in this order, so a layer whose
     * `label.name` names one of them finds its table again. Absent for every scene saved before it.
     */
    fields?: SidecarRef[];
  };
  /** 2026-11-05, tractogram refs only; absent = defaults. `samples[].sourceId` names a `DatasetRef.id`. */
  tract?: { maxPoints?: number | null; seed?: number; samples?: TractSampleSpec[] };
}

/**
 * `visibleLabels` is the one field that is not JSON as it stands (`Uint32Array`), so it is the one
 * field this type replaces. `labelColors` and `selectedLabels` were deliberately given JSON shapes
 * on `VolumeLayer` itself so they need no entry here — see their doc comments.
 */
export type SerializableLayer = Omit<Layer, 'visibleLabels'> & {
  visibleLabels?: number[];
  label?: {
    name: string;
    mode: string;
    outlineWidthPx: number;
    visibleLabels?: number[];
  };
  /** `SurfaceLayer.annotation` without its table, which is re-derived from the dataset on load. */
  annotation?: {
    name: string;
    mode: string;
    outlineWidthPx: number;
    visibleLabels?: number[];
  };
};

/**
 * `LabelTable`s are **not** serialised; they are re-derived from the dataset and its LUT on load. A
 * missing dataset opens a "relocate" dialog keyed on `fingerprint`.
 */
export interface ViewSpec {
  /**
   * **2** since directed task 13 (2026-08-28). `1` is still readable: {@link migrateViewSpec}
   * (`scene/serialize.ts`) upgrades one in place. The only differences are that a v1 file predates
   * the two optional fields below and may name a layout with no 3D pane (directed task 3), so a v1
   * read that skipped the migration would restore a grid the UI can no longer show. Nothing added
   * in v2 is required, which is why the migration is a version stamp and two defaults rather than a
   * rewrite.
   */
  version: 1 | 2;
  datasets: DatasetRef[];
  layers: SerializableLayer[];
  activeLayerId: LayerId | null;
  slices: SliceView[];
  view3d: View3D;
  layout: Layout;
  cursor: vec3;
  radiological: boolean;
  background: vec4;
  lighting: Scene['lighting'];
  annotations: Annotations;
  transparency: Scene['transparency'];
  /**
   * The theme the scene was saved in — v2, optional, and **not** engine state (directed task 13).
   *
   * `Scene` has no theme: §8's choice lives in `settings.json` and reaches the engine only as a
   * chrome palette, so `serialize()` cannot produce this field and does not. The app writes it on
   * save and applies it on load *when it is there*, which is what lets a scene mailed to a
   * colleague look the way its author left it without a scene that never mentioned a theme
   * overriding the reader's preference.
   */
  theme?: 'system' | 'light' | 'dark';
  /**
   * §4.5's measurements (directed task 11) — v2, optional, and absent means **none**.
   *
   * Task 13 reserved this slot as an opaque `unknown[]` so that a scene saved by a build with
   * measurements survived a round trip through a build without them; task 11 is that build, and
   * this is the single definition. It is no longer carried opaquely by the app: `serialize()`
   * writes `Scene.measurements` and `applyViewSpec` restores it, so the app's carry-forward is now
   * a fallback for a spec the engine never saw rather than the only thing keeping the field alive.
   *
   * Optional because a `*.tetravox.json` written before it existed must still load, which is the
   * additive rule a frozen file is changed under (§12.3).
   */
  measurements?: Measurement[];
  /** §4.5's marks (2026-12-12) — optional, absent means **none**; written only when there are some. */
  marks?: Mark[];
  /**
   * §13's per-module state blocks, keyed by module id — optional, and absent means **none**
   * (2026-08-30, see `docs/DECISIONS.md`).
   *
   * Typed here exactly like {@link ViewSpec.theme}, and for the same reason: it belongs to the file
   * and has to survive a round trip, but `Engine.serialize()` cannot produce it and does not. There
   * is no module state in `Scene` — the engine has no module registry (§4.4's `LayerBase.module` is
   * a tag it never interprets) — so `toViewSpec` enumerates engine fields only and the **app**
   * writes this field on save and hands the blocks back to their modules on load. A build without a
   * module carries that module's block forward verbatim, which is what stops opening a scene in a
   * plain viewer from deleting a colleague's work.
   *
   * `data` is `unknown` because it is the module's, not the engine's; §13.2 caps it at 256 KiB of
   * JSON and forbids it from naming a `LayerId` or a `DatasetId`, both of which are reassigned on
   * load. `version` is the block's schema version and `moduleVersion` the module's own semver, so a
   * module that meets a block from the future can say so instead of guessing.
   */
  extensions?: Record<
    string,
    { module: string; version: number; moduleVersion: string; data: unknown }
  >;
  /**
   * `Scene.compare`, and whether the scene was saved in the `'compare'` layout (§4.6, 2026-12-12).
   * While `active`, `layout` holds the `'2x2'` an older build can show, because a build predating
   * `'compare'` has no grid for an unknown kind. Absent = no compare panes.
   */
  compare?: { panes: SliceView[]; active: boolean };
}
