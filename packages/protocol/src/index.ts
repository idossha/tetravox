/**
 * `@tetravox/protocol` — the dataset-worker protocol.
 *
 * This file is `docs/ARCHITECTURE.md` §6.5 verbatim. **Zero imports; the only runtime code is the type
 * guards plus the two frozen lookup tables §6.5's preamble names — `OP_NAMES` and `OP_TO_EXPORT`, both
 * of which mirror a declaration already in §6.5/§6.5.2.** FROZEN at the end of Phase 0 (§12.3 item 1):
 * changing anything here requires editing `docs/ARCHITECTURE.md` in the same commit and appending a
 * line to `docs/DECISIONS.md`.
 *
 * Every op runs on its dataset's worker (§5 rule 1: worker-per-dataset, one wasm instance each).
 * `handle` is that worker's single dataset unless stated.
 */

// ---------------------------------------------------------------------------------------------
// §6.5 — envelope
// ---------------------------------------------------------------------------------------------

export type Phase = 'read' | 'inflate' | 'parse' | 'topology' | 'index' | 'upload';
export type ErrorCode = 'parse' | 'unsupported' | 'io' | 'oom' | 'cancelled' | 'panic';
export interface WorkerError {
  code: ErrorCode;
  message: string;
}

export type OpName =
  | 'loadVolume'
  | 'loadMesh'
  | 'volumeFrame'
  | 'volumeSetValues'
  | 'volumeTensor'
  | 'surface'
  | 'boundary'
  | 'buildTopology'
  | 'cut'
  | 'isolate'
  | 'field'
  | 'elmToNode'
  | 'locate'
  | 'marchingCubes'
  | 'marchingCubesLabel'
  | 'marchingTets'
  | 'contours'
  | 'labelCentroids'
  | 'meshCentroids'
  // Appended 2026-08-28 for §8's surface coordinate spaces (directed task 8e) — see
  // `docs/DECISIONS.md`. Appended, never reordered: `OP_NAMES` below is iterated.
  | 'nearestVertex'
  | 'vertices'
  | 'sphereMap'
  // Appended 2026-09-06 for §8's surface annotations: a `.annot` / morph file / data-only GIfTI
  // read onto a surface that is already loaded (`docs/DECISIONS.md`).
  | 'attachField'
  | 'free'
  | 'freeMask'
  // Appended 2026-11-05: precomputed tractograms and sampling onto them (§6.3.1).
  | 'loadTractogram'
  | 'tractGeometry'
  | 'tractScalar'
  | 'tractStyle'
  | 'tractProbe'
  | 'tractPoints'
  | 'tractFieldChunk'
  | 'tractAttach'
  | 'tractStructure'
  | 'tractFieldValues'
  | 'tractSetField'
  | 'tractRemoveField'
  | 'volumeSample'
  | 'meshSample'
  // Appended 2026-11-05: §6.3.1's scan of every streamline, one bounded chunk per `tractScanNext`.
  | 'tractScanOpen'
  | 'tractScanNext'
  | 'tractScanClose'
  // Appended 2026-11-06: §7.6's lookup file onto a label volume already open.
  | 'parseLut' // 23 ops
  // Appended 2026-12-16: §7.2's standing solids, seated on a mesh's surface.
  | 'seatPoints';

export interface Req<K extends OpName = OpName> {
  id: number;
  /** Latest-wins key, e.g. `${layerId}:cut`. Opaque to the worker. */
  key: string;
  op: K;
  args: OpArgs[K];
}

export type Res<K extends OpName = OpName> =
  | { id: number; op: K; ok: true; result: OpResult[K]; transfer: ArrayBuffer[]; heapBytes: number }
  | { id: number; op: K; ok: false; error: WorkerError };

export interface Progress {
  kind: 'progress';
  id: number;
  phase: Phase;
  done: number;
  total: number;
}
export interface Cancel {
  kind: 'cancel';
  id: number;
}

/**
 * 2026-12-21, §5 rule 1: the page's one compiled module, for a worker to instantiate. Posted twice:
 * without `module` before any `Req` (it is coming, wait for it), then with it. `null`: it could not be
 * compiled here, so the worker loads its own, as it does when no such message comes.
 */
export interface SharedWasm {
  kind: 'wasm';
  module?: WebAssembly.Module | null;
}

export type ToWorker = Req | Cancel | SharedWasm;
export type FromWorker = Res | Progress;

// ---------------------------------------------------------------------------------------------
// §6.5.1 — shared payload types
// ---------------------------------------------------------------------------------------------

export type PlaneT = { normal: [number, number, number]; offset: number };
/** Length 16, column-major. */
export type Mat4x4 = number[];
export type SurfaceVariant = 'indexed' | 'deindexed';
export type FieldSource = 'node' | 'elm';
export type ComponentSel = 'mag' | 0 | 1 | 2;

export interface StatsT {
  min: number;
  max: number;
  mean: number;
  /** 0.1, 1, 2, 5, 50, 95, 98, 99, 99.9 */
  percentiles: [number, number, number, number, number, number, number, number, number];
  histogram: Uint32Array;
  histogramLo: number;
  histogramHi: number;
}

export interface LabelEntryT {
  id: number;
  name: string;
  /** RGBA 0..255 (§4.1). The 0..1 float form exists only past `scene/fromMeta.ts`. */
  color: [number, number, number, number];
}

/** `locate` result; mirrors §6.3 `ProbeHit`. */
export interface ProbeHitT {
  /** ALWAYS the Gmsh element number (§6.2). */
  elementId: number;
  tag: number;
  /** Every node field, interpolated at the point. */
  nodeValues: Record<string, number[]>;
  /** Every element field, at the containing tet. */
  elmValues: Record<string, number[]>;
}

export interface VolumeMeta {
  handle: number;
  name: string;
  /**
   * §4.6 `DatasetRef.fingerprint` — `tvxfp1-<len:16hex>-<hash:16hex>`, digested in the dataset
   * worker over the bytes the loader was handed, before §5 rule 5 drops them
   * (`tvx_core::fingerprint`). The UI thread never sees those bytes (§5 rule 3), so this is the
   * only place the value can come from.
   */
  fingerprint: string;
  dims: [number, number, number];
  nvols: number;
  affine: Mat4x4;
  spacing: [number, number, number];
  dtype: 'u8' | 'i8' | 'u16' | 'i16' | 'u32' | 'i32' | 'f32' | 'f64' | 'rgb24' | 'rgba32';
  sclSlope: number;
  sclInter: number;
  isLabel: boolean;
  intentCode: number;
  units?: string;
  /** OF VOLUME 0 ONLY. Other 4D indices come from `volumeFrame` (§6.5.2). */
  stats: StatsT;
  headerJson: string;
  /** Also volume 0 only. */
  gpu: {
    format: 'R8' | 'R8UI' | 'R16' | 'R16UI' | 'R16F' | 'R32F' | 'RGBA8';
    scale: number;
    offset: number;
    filterable: boolean;
    chunked: boolean;
  };
  /** Parsed from `LoadSource.sidecars.lut`; colours 0..255 (§4.1). */
  labelTable?: LabelEntryT[];
  /**
   * §9.2 (2026-12-18): the series is larger than one buffer can hold, so the worker reads it one
   * volume at a time. `loadVolume`'s `data` is then volume 0's samples only, and each
   * `volumeFrame` brings its own. Absent: `data` holds every volume.
   */
  framed?: boolean;
}

/** `volumeFrame` result — everything that is per-4D-index. */
export interface VolumeFrameT {
  volumeIndex: number;
  gpuBytes: ArrayBuffer;
  gpu: VolumeMeta['gpu'];
  stats: StatsT;
  /**
   * This volume's raw samples, for probes: when `VolumeMeta.framed` (§9.2), and after
   * `volumeSetValues`, where it is the donated buffer handed back.
   */
  data?: ArrayBuffer;
  /** Present iff `isLabel`. */
  labelIds?: Uint32Array;
  /** Present iff `isLabel`. */
  denseIndexOf?: Uint32Array;
}

export interface MeshFieldMeta {
  gmshViewIndex?: number;
  name: string;
  source: FieldSource;
  ncomp: 1 | 3 | 9;
  n: number;
  units?: string;
  partial: boolean;
  stats: StatsT;
}

export interface MeshMeta {
  handle: number;
  name: string;
  /**
   * §4.6 `DatasetRef.fingerprint` — `tvxfp1-<len:16hex>-<hash:16hex>` over the mesh bytes alone;
   * the `.msh.opt` / `_LUT.txt` sidecars are not digested, so recolouring a tag does not make the
   * mesh look like a different file.
   */
  fingerprint: string;
  nNodes: number;
  nTris: number;
  nTets: number;
  hasTris: boolean;
  /**
   * `true` iff the file numbers its elements exactly `1..N` in (tris then tets) order — §6.2's
   * identity rule, which is the case for every reference `.msh` and for every format with no
   * element numbering at all.
   *
   * It is what licenses `gmsh - 1` as the row index into the `field` / `elmToNode` element values
   * for an `ownerElm` / `ownerTet`. When it is `false` that arithmetic is wrong, and a consumer
   * must colour by tag rather than paint every element with another element's value.
   */
  identityElementNumbers: boolean;
  /** Baked into the node coordinates by the loader; identity when none (§4.3). */
  appliedTransform: Mat4x4;
  /** GIfTI CoordinateSystem strings, verbatim (§6.2). */
  dataSpace?: string;
  transformedSpace?: string;
  bounds: { min: [number, number, number]; max: [number, number, number] };
  tags: {
    id: number;
    name?: string;
    /** 0..255 (§4.1). */
    color: [number, number, number, number];
    kind: 'tri' | 'tet';
    count: number;
  }[];
  fields: MeshFieldMeta[];
  skipped: { elemType: number; count: number }[];
  orient: {
    components: number;
    openComponents: number;
    nonManifoldEdges: number;
    flippedComponents: number;
  };
  opt?: {
    tagColor: Record<number, [number, number, number, number]>;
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
  };
  /** Keyed by node-field name (`.annot` / `.label.gii`). */
  labelTables?: Record<string, LabelEntryT[]>;
}

export interface SurfacePayload {
  variant: SurfaceVariant;
  /** 3/vertex. */
  positions: Float32Array;
  /** 3/vertex. */
  normals: Float32Array;
  /** Indexed only. */
  indices?: Uint32Array;
  /**
   * Indexed only: vertex -> INTERNAL 0-based node index (row in `Mesh.nodes`), which is what the §7.4
   * node-field texture is indexed by.
   */
  nodeIndex?: Uint32Array;
  /** Deindexed only: 0|1|2. */
  corner?: Uint8Array;
  /** 1/triangle, Gmsh element number (§6.2). */
  ownerElm: Uint32Array;
  /** 1/triangle. */
  faceTag: Int32Array;
  /** 1/triangle, low 3 bits; absent = fully unmasked. */
  edgeMask?: Uint8Array;
  perTag: { tag: number; first: number; count: number }[];
  orient: MeshMeta['orient'];
  bounds: MeshMeta['bounds'];
  /**
   * `marchingCubes` with `maxReduction` only (2026-12-12): the block-average factor the surface was
   * built at, present when it is more than 1. Absent is full resolution.
   */
  reduction?: number;
}

export interface CutCounts {
  plane: number;
  vertices: number;
  triangles: number;
  edgeSegments: number;
  boundarySegments: number;
}

export type CutResult =
  | { mode: 'buffers'; cuts: CutPayload[] }
  /** `truncated` ⇒ `counts` are REQUIRED sizes and nothing was written (§6.4). */
  | { mode: 'recycled'; truncated: boolean; counts: CutCounts[] };

export interface CutPayload {
  plane: number;
  /** 3/vertex. */
  positions: Float32Array;
  /** 2/vertex (n0, n1). */
  interpNodes: Uint32Array;
  /** 1/vertex. */
  interpT: Float32Array;
  /** 1/triangle. */
  ownerTet: Uint32Array;
  /** 1/triangle. */
  tag: Int32Array;
  /** 1/triangle. */
  edgeMask: Uint8Array;
  /** 6/segment — 2D overlay only. */
  edgeSegments: Float32Array;
  /** 6/segment — 2D overlay only. */
  boundarySegments: Float32Array;
}

/**
 * Sent as `JSON.stringify(criteria)` into `mesh_isolate(criteria_json, …)`, so it contains NO typed
 * arrays and NO ArrayBuffers: a `Uint32Array` stringifies to `{"0":…}` and an `ArrayBuffer` to `{}`.
 * The label volume's samples travel as the separate `labelVolume` argument of the `isolate` op
 * (§6.5.2). Field names and enum encodings are pinned to §6.3's serde attributes: camelCase members,
 * `box` kept as `box`, lowercase enum strings.
 */
export interface IsolateCriteriaT {
  tags?: number[];
  field?: { source: FieldSource; name: string; component: ComponentSel; lo: number; hi: number };
  sphere?: { center: [number, number, number]; radius: number };
  box?: { min: [number, number, number]; max: [number, number, number] };
  labelVolume?: {
    dims: [number, number, number];
    worldToVoxel: Mat4x4;
    dtype: VolumeMeta['dtype'];
    volumeIndex: number;
    /** Plain JSON numbers, NOT a `Uint32Array`. */
    labels: number[];
  };
  combine: 'all' | 'any';
}

/**
 * Sidecars are keyed BY ROLE, never positional: the worker must be able to tell a `_LUT.txt` from a
 * `.msh.opt` without sniffing. `lut` -> `load_volume`/`load_mesh`'s `lut_bytes`; `opt` ->
 * `load_mesh`'s `opt_bytes`.
 */
export type LoadSource =
  /** `tetravox://file/…` */
  | { kind: 'url'; url: string; sidecars?: { lut?: string; opt?: string } }
  | { kind: 'file'; file: File; sidecars?: { lut?: File; opt?: File } }
  | {
      kind: 'bytes';
      name: string;
      bytes: ArrayBuffer;
      sidecars?: { lut?: ArrayBuffer; opt?: ArrayBuffer };
    };

// ---------------------------------------------------------------------------------------------
// §6.5.2 — op table. `OpArgs` and `OpResult` are written out in full — one member per `OpName`,
// exhaustive, no index signature — so `Req<'cut'>` and `Res<'cut'>` are fully typed.
// ---------------------------------------------------------------------------------------------

export interface GpuCapsT {
  floatLinear: boolean;
  norm16: boolean;
  max3d: number;
}

export type MeshFormatSel =
  | 'auto'
  | 'msh'
  | 'gii'
  | 'fs'
  | 'stl'
  | 'ply'
  | 'obj'
  | 'geo'
  | 'vtk'
  | 'vtu'
  | 'vtp'
  | 'off'
  | 'medit';

/**
 * One `View "name" { … };` block's census, for the layer panel and the info panel.
 *
 * `skipped` mirrors `MeshMeta.skipped`: a primitive the reader drops is counted, never fatal.
 */
export interface GeoViewCountT {
  name: string;
  points: number;
  labels: number;
  lines: number;
  tris: number;
  /** Values per vertex in the file. Only step 0 is read (§6.2). */
  timeSteps: number;
  skipped: { primitive: string; count: number }[];
}

/**
 * The additive half of `loadMesh`'s result for `format: 'geo'` — a parsed Gmsh post-processing
 * view's **points, text labels and line segments** (§6.2, §6.4).
 *
 * The view's `ST`/`SQ` triangles are NOT here: they are the `Mesh` the same call loaded, with the
 * per-corner values on a node field named `value`, so every mesh op works on them unchanged. This
 * carries only what a `Mesh` has no room for. Every array is de-indexed and in world mm.
 *
 * Views are concatenated, so `points` spans all of them and `pointView` says which view each point
 * came from; the mesh's `tri_tag` is the same 1-based view index.
 */
export interface GeoPayloadT {
  /** 3 floats per point. */
  points: Float32Array;
  /** 1 per point — the `SP` value, or a `VP`'s magnitude. */
  pointValues: Float32Array;
  /** 1 per point: the 0-based view it came from. */
  pointView: Uint32Array;
  /** 3 floats per label — the `T2`/`T3` anchor. */
  labelPositions: Float32Array;
  /** 1 per label, aligned with `labelPositions`. */
  labelTexts: string[];
  /** 6 floats per `SL` segment (two endpoints). */
  lineSegments: Float32Array;
  /** 2 per segment — one value per endpoint. */
  lineValues: Float32Array;
  viewNames: string[];
  views: GeoViewCountT[];
  /** Over points, label anchors, line endpoints and triangle corners. */
  bounds: { min: [number, number, number]; max: [number, number, number] };
}

// §6.3.1 tractograms (2026-11-05).
export type TractFormatSel = 'trx' | 'tck' | 'trk';
export type TractSampleOpT = 'value' | 'magnitude' | 'dot' | 'abs-dot' | 'abs-cross';
export interface TractFieldMeta {
  name: string;
  units?: string;
  stats: StatsT;
  nanCount: number;
  builtin?: boolean;
  categorical?: boolean;
  sampled?: boolean;
}
export interface TractogramMeta {
  handle: number;
  name: string;
  format: TractFormatSel;
  fingerprint: string;
  nStreamlines: number;
  nPoints: number;
  sourceStreamlines: number;
  sourcePoints: number;
  bounds: { min: [number, number, number]; max: [number, number, number] };
  vertexFields: TractFieldMeta[];
  streamlineFields: TractFieldMeta[];
  groups: { id: number; name: string; count: number; color?: [number, number, number] }[];
  notes: string[];
  headerJson: string;
}
export interface TractStyleSpecT {
  filter?: { field: string; lo: number | null; hi: number | null };
  groupField?: string;
  visibleGroups?: number[];
  keepField?: string;
  ends?: boolean;
}
export interface TractGroupRowT {
  id: number;
  name: string;
  count: number;
  color: [number, number, number];
}
export interface TractProbeHitT {
  /** Held index; `streamline` is the file's. */
  held: number;
  streamline: number;
  vertex: number;
  world: [number, number, number];
  distanceMm: number;
  vertexFields: { name: string; value: number; units?: string }[];
  streamlineFields: { name: string; value: number; units?: string }[];
  groups: string[];
}

/** §6.3.1. `offsets` start at 0; each field is one value per streamline or per point of this chunk. */
export interface TractScanChunkT {
  firstSource: number;
  offsets: Uint32Array;
  positions: Float32Array;
  streamlineFields: Record<string, Float32Array>;
  vertexFields: Record<string, Float32Array>;
}

export interface OpArgs {
  volumeTensor: {
    handle: number;
    order: 'fsl' | 'nifti' | 'mrtrix';
    basis: 'fsl' | 'voxel' | 'world';
    stride: number;
    max3d: number;
  };
  loadVolume: { source: LoadSource; caps: GpuCapsT; wantLinear: boolean };
  loadMesh: { source: LoadSource; format: MeshFormatSel };
  volumeFrame: {
    handle: number;
    volumeIndex: number;
    caps: GpuCapsT;
    wantLinear: boolean;
  };
  /**
   * 2026-12-21: new samples for a one-volume dataset, same grid and dtype. `values` is their bytes, i
   * fastest, and is **donated** (§5 rule 2); it comes back as the result's `data`.
   */
  volumeSetValues: {
    handle: number;
    values: ArrayBuffer;
    caps: GpuCapsT;
    wantLinear: boolean;
  };
  surface: { handle: number; variant: SurfaceVariant; maskId?: number };
  boundary: { handle: number; maskId?: number; variant: SurfaceVariant };
  buildTopology: { handle: number };
  /** `planes` is at most 6. `recycle: true` ⇒ the worker passes its `CutOut` pool (§6.4). */
  cut: { handle: number; planes: PlaneT[]; maskId?: number; recycle?: boolean };
  /**
   * `labelVolume` is required iff `criteria.labelVolume` is set, is **cloned not transferred**
   * (§5 rule 2), and is the only bulk argument any op takes.
   */
  isolate: { handle: number; criteria: IsolateCriteriaT; labelVolume?: ArrayBuffer };
  field: { handle: number; source: FieldSource; name: string; component: ComponentSel };
  elmToNode: { handle: number; direction: 'elmToNode' | 'nodeToElm'; name: string };
  locate: { handle: number; world: [number, number, number] };
  /**
   * The mesh node nearest a world point (§8's surface spaces). Distinct from `locate`, which finds
   * the containing **tet**: a surface has no tets, and "which vertex is this" is what a
   * `sphere.reg` lookup keys on.
   */
  nearestVertex: { handle: number; world: [number, number, number] };
  /**
   * Node coordinates by index, world mm (§3). `indices` omitted = **every** node in file order,
   * which is how an fsaverage sphere's directions reach another dataset's worker for `sphereMap`.
   */
  vertices: { handle: number; indices?: Uint32Array };
  /**
   * Subject `sphere.reg` vertex -> nearest fsaverage `sphere` vertex, on the unit sphere.
   *
   * `handle` is the **subject's** registered sphere; `target` is the fsaverage sphere's node
   * coordinates as flat xyz triples, read out of that file's own worker with `vertices`. It is not
   * a second handle because §5 rule 1 gives one worker one dataset, so no single wasm instance ever
   * holds both surfaces. Cloned, not transferred: the caller keeps the fsaverage directions to map
   * a second hemisphere or a second subject without re-reading the file.
   */
  sphereMap: { handle: number; target: Float32Array };
  /**
   * Per-vertex data from a **second file** onto the surface `handle` holds (§6.2): a FreeSurfer
   * `.annot`, a morph file (`curv` / `sulc` / `thickness` …) or a data-only `.func` / `.shape` /
   * `.label.gii`. The worker fetches `source` itself, exactly as it does for `loadMesh` — no byte
   * crosses the UI thread (§5 rule 3) — and the vertex count is checked against the mesh before
   * anything is kept: a mismatch is `Error::Parse` naming both counts, and the mesh is untouched.
   * A field with the same name (the same file attached twice) is replaced, table and all.
   */
  attachField: { handle: number; source: LoadSource };
  marchingCubes: {
    handle: number;
    volumeIndex: number;
    iso: number;
    smooth: boolean;
    /**
     * Appended 2026-12-12 (§6.3's `marching_cubes_fit`). Absent: a level past the triangle cap is
     * refused, as before. Present: it is built over the volume block-averaged by the smallest factor
     * up to this one that fits, and the payload's `reduction` says which.
     */
    maxReduction?: number;
  };
  /**
   * One **region** of a label volume, isolated at the sample (§6.3's `marching_cubes_label`;
   * appended 2026-08-28 for §4.4's `VolumeLayer.iso3d` — see `docs/DECISIONS.md`).
   *
   * Not `marchingCubes` at `label - 0.5`: a label volume's samples are ids, so that level set is the
   * union of every id at or above it, and SimNIBS ids do not nest (`final_tissues` is 1 WM, 2 GM,
   * 3 CSF, 5 scalp, 7 compact bone … `[DATA]`). The worker reads the volume through
   * `value == label ? 1 : 0` and marches at 0.5 instead.
   */
  marchingCubesLabel: { handle: number; volumeIndex: number; label: number; smooth: boolean };
  marchingTets: {
    handle: number;
    source: FieldSource;
    name: string;
    component: ComponentSel;
    iso: number;
    maskId?: number;
  };
  contours: {
    handle: number;
    plane: PlaneT;
    maskId?: number;
    annotation?: string;
    /**
     * A node field to value each segment by (2026-09-18, additive): the result then carries
     * `values`. Ignored when `annotation` is given — an outline is categorical or scalar, not both.
     */
    field?: { name: string; component: ComponentSel };
  };
  labelCentroids: { handle: number; volumeIndex: number };
  /**
   * Volumetric `GlyphSpec` origins (§7.4). `stride` keeps every `stride`-th tet that survives
   * `maskId` and `tags` — filtering happens **first**, so a small tag still gets glyphs — and
   * `stride: 0` is a parse error. `tags` absent means every tag.
   */
  meshCentroids: { handle: number; maskId?: number; stride: number; tags?: number[] };
  free: { handle: number };
  freeMask: { handle: number; maskId: number };
  /** `maxPoints: null` keeps every point. The engine chooses the number (§9.2). */
  loadTractogram: {
    source: LoadSource;
    format: TractFormatSel;
    maxPoints: number | null;
    seed: number;
  };
  tractGeometry: { handle: number };
  tractScalar: { handle: number; kind: 'vertex' | 'streamline'; name: string };
  tractStyle: { handle: number; spec: TractStyleSpecT };
  /** `streamline` restricts to the held streamline a pick named (§7.4.1). */
  tractProbe: {
    handle: number;
    world: [number, number, number];
    radiusMm: number;
    streamline?: number;
  };
  tractPoints: { handle: number; first: number; count: number; tangents: boolean };
  /** `values` is donated (§5 rule 2). */
  tractFieldChunk: {
    handle: number;
    name: string;
    units?: string;
    first: number;
    values: Float32Array;
    done: boolean;
  };
  /** A sidecar's bytes stay in this worker (§5 rule 3). */
  tractAttach: { handle: number; source: LoadSource };
  tractStructure: { handle: number };
  tractFieldValues: {
    handle: number;
    kind: 'vertex' | 'streamline';
    name: string;
    first: number;
    count: number;
  };
  /** `values` is donated (§5 rule 2). */
  tractSetField: { handle: number; name: string; units?: string; values: Float32Array };
  tractRemoveField: { handle: number; kind: 'vertex' | 'streamline'; name: string };
  /** `sidecars` are the attached files that supply `fields`; absent names come from the file. */
  tractScanOpen: {
    handle: number;
    source: LoadSource;
    format: TractFormatSel;
    fields: string[];
    sidecars: LoadSource[];
    chunkPoints: number;
  };
  tractScanNext: { scan: number };
  tractScanClose: { scan: number };
  /** The worker fetches `source` itself, as for `attachField`. A file with no rows is `parse`. */
  parseLut: { source: LoadSource };
  /** `points` and `tangents` are donated (§5 rule 2). */
  volumeSample: {
    handle: number;
    points: Float32Array;
    tangents?: Float32Array;
    volumeIndex: number;
    op: TractSampleOpT;
    basis: 'world' | 'voxel' | 'fsl';
  };
  /** `points` and `tangents` are donated (§5 rule 2). */
  meshSample: {
    handle: number;
    points: Float32Array;
    tangents?: Float32Array;
    source: FieldSource;
    name: string;
    op: TractSampleOpT;
  };
  /**
   * 2026-12-16, §6.3 `seat_points`. `points` (3 each) and `patch` (1 each, mm) in the mesh's own
   * frame; `centre` says which way is out only where a surface's own winding does not. Both arrays
   * are donated.
   */
  seatPoints: {
    handle: number;
    points: Float32Array;
    patch: Float32Array;
    centre: [number, number, number];
    reachMm: number;
    /** The mesh's outermost tag first, within reach (§6.3). Absent = the nearest tag. */
    outermost?: boolean;
  };
}

export interface OpResult {
  /**
   * `nonzero`: sampled tensors that are finite and not all zero; `drawn`: those that were positive
   * definite and got a glyph. Far fewer drawn than nonzero means the component order is wrong.
   */
  volumeTensor: {
    dims: [number, number, number];
    gpuBytes: ArrayBuffer;
    nonzero?: number;
    drawn?: number;
  };
  /** `data` = raw samples for probes; `gpuBytes` = the `gpu_payload` texture bytes. */
  loadVolume: {
    meta: VolumeMeta;
    data: ArrayBuffer;
    gpuBytes: ArrayBuffer;
    labelIds?: Uint32Array;
    denseIndexOf?: Uint32Array;
  };
  /**
   * No bulk arrays; Morton reorder + `TetBlocks` are built here (the `PointLocator` by the
   * first `locate`).
   *
   * **Except for `format: 'geo'`**, where `geo` is present and carries the parsed view's points,
   * labels and line segments — the parts of a `.geo`/`.pos` that are not a mesh (§6.2, §6.5.1
   * `GeoPayloadT`). Absent for every other format, so nothing that loads a `.msh` sees a change.
   */
  loadMesh: { meta: MeshMeta; geo?: GeoPayloadT };
  volumeFrame: VolumeFrameT;
  volumeSetValues: VolumeFrameT;
  surface: SurfacePayload;
  boundary: SurfacePayload;
  buildTopology: { faces: number; boundaryFaces: number };
  cut: CutResult;
  /** The client owns `maskId` and must `freeMask`. */
  isolate: { maskId: number; visibleTets: number; generation: number };
  /**
   * `source: 'node'` ⇒ one value per node, indexed by the INTERNAL node index — the same index
   * `SurfacePayload.nodeIndex` and `CutPayload.interpNodes` carry.
   *
   * `source: 'elm'` ⇒ `[tris…, tets…]` in **the file's element order**, so row `i` is the file's
   * `i`-th element and, when `MeshMeta.identityElementNumbers` is true, its Gmsh number is `i + 1`.
   * That is what makes `ownerElm` / `ownerTet` usable as a lookup key (§6.5.2).
   */
  field: { values: Float32Array; stats: StatsT; n: number; partial: boolean };
  /** `nodeToElm`'s values follow the same element order as `field`'s. */
  elmToNode: { name: string; values: Float32Array; stats: StatsT };
  locate: { hit: ProbeHitT | null };
  /**
   * The **additions only**, never the whole `MeshMeta`: the caller appends `fields` to its
   * `MeshMeta.fields` and merges `labelTables` (keyed by node-field name, as §6.5.1 keys them). A
   * `.annot` and a `.label.gii` contribute one table; a morph file or a `.func.gii` contributes none.
   */
  attachField: { fields: MeshFieldMeta[]; labelTables?: Record<string, LabelEntryT[]> };
  /**
   * `vertex` is the **internal 0-based node index** (the row in `Mesh::nodes`, the numbering
   * `SurfacePayload.nodeIndex` carries and the one a GIfTI/FreeSurfer surface's vertex ids are) —
   * **not** a Gmsh node number. `null` for a mesh with no nodes; a miss is not an error.
   */
  nearestVertex: { vertex: number | null; coord?: [number, number, number] };
  /** 3 floats per requested index, world mm. */
  vertices: { positions: Float32Array };
  /** One entry per node of the subject sphere, in its own vertex order. */
  sphereMap: { map: Uint32Array };
  marchingCubes: SurfacePayload;
  marchingCubesLabel: SurfacePayload;
  marchingTets: SurfacePayload;
  /** 6 floats per segment; `values` has two endpoint values per segment, only with `field`. */
  contours: { segments: Float32Array; labels?: Uint32Array; values?: Float32Array };
  labelCentroids: {
    centroids: { id: number; centroid: [number, number, number]; count: number }[];
  };
  /**
   * 3 floats per origin and one Gmsh element number per origin (§6.2), in Morton order. No
   * triangles and no normals: §7.4's "no new geometry from WASM" is what this op keeps true.
   */
  meshCentroids: { positions: Float32Array; ownerTet: Uint32Array };
  /** The client then calls `worker.terminate()`. */
  free: Record<string, never>;
  /** Masks are also dropped when the mesh handle is freed. */
  freeMask: Record<string, never>;
  loadTractogram: { meta: TractogramMeta };
  /** §7.4.1's draw buffers. `vertices` is 8 bytes per point. */
  tractGeometry: {
    vertices: Uint8Array;
    streamlineIds: Uint32Array;
    indices: Uint32Array;
    origin: [number, number, number];
    quantum: number;
  };
  /** One per point either way; 65535 = NaN, and 0…65534 spans `lo…hi`. */
  tractScalar: { values: Uint16Array; lo: number; hi: number };
  /** 4 bytes per streamline: group rgb, alpha 255 when visible. */
  tractStyle: { rgba: Uint8Array; visibleStreamlines: number; groups: TractGroupRowT[] };
  tractProbe: { hit: TractProbeHitT | null };
  tractPoints: { positions: Float32Array; tangents?: Float32Array };
  /** `field` is present on the chunk with `done: true`. */
  tractFieldChunk: { field?: TractFieldMeta };
  tractAttach: { kind: 'vertex' | 'streamline'; fields: TractFieldMeta[]; notes: string[] };
  tractStructure: { offsets: Uint32Array; sourceIndex: Uint32Array };
  tractFieldValues: { values: Float32Array };
  tractSetField: { field: TractFieldMeta };
  tractRemoveField: Record<string, never>;
  volumeSample: { values: Float32Array; outside: number };
  meshSample: { values: Float32Array; outside: number };
  tractScanOpen: { scan: number };
  /** `chunk`, or `done` at the end, or neither: the worker yielded, so other ops ran, and is not done. */
  tractScanNext: { chunk?: TractScanChunkT; done?: { streamlines: number; points: number } };
  tractScanClose: Record<string, never>;
  parseLut: { entries: LabelEntryT[] };
  /** 3, 3 and 1 per point; `distance` is `Infinity` where no stored triangle is within `reachMm`. */
  seatPoints: { foot: Float32Array; normal: Float32Array; distance: Float32Array };
}

/**
 * Every `OpName`, in the order §6.5 declares them. Runtime data, not a type — the compute client
 * iterates it and the §6.5.2 op→export mapping is asserted exhaustive against it.
 */
export const OP_NAMES = [
  'loadVolume',
  'loadMesh',
  'volumeFrame',
  'volumeSetValues',
  'volumeTensor',
  'surface',
  'boundary',
  'buildTopology',
  'cut',
  'isolate',
  'field',
  'elmToNode',
  'locate',
  'marchingCubes',
  'marchingCubesLabel',
  'marchingTets',
  'contours',
  'labelCentroids',
  'meshCentroids',
  'nearestVertex',
  'vertices',
  'sphereMap',
  'attachField',
  'free',
  'freeMask',
  'loadTractogram',
  'tractGeometry',
  'tractScalar',
  'tractStyle',
  'tractProbe',
  'tractPoints',
  'tractFieldChunk',
  'tractAttach',
  'tractStructure',
  'tractFieldValues',
  'tractSetField',
  'tractRemoveField',
  'volumeSample',
  'meshSample',
  'tractScanOpen',
  'tractScanNext',
  'tractScanClose',
  'parseLut',
  'seatPoints',
] as const satisfies readonly OpName[];

/**
 * Op → §6.4 wasm export, one-to-one and exhaustive (§6.5.2). `wasm_heap_bytes()` is the only export
 * without an op; it is read after every call and stamped onto `Res`.
 */
export const OP_TO_EXPORT = {
  loadVolume: 'load_volume',
  loadMesh: 'load_mesh',
  volumeFrame: 'volume_frame',
  volumeSetValues: 'volume_set_values',
  volumeTensor: 'volume_tensor',
  surface: 'mesh_surface',
  boundary: 'mesh_boundary',
  buildTopology: 'mesh_build_topology',
  cut: 'mesh_cut',
  isolate: 'mesh_isolate',
  field: 'mesh_field',
  elmToNode: 'mesh_convert_field',
  locate: 'mesh_locate',
  marchingCubes: 'volume_marching_cubes',
  marchingCubesLabel: 'volume_marching_cubes_label',
  marchingTets: 'mesh_marching_tets',
  contours: 'mesh_contours',
  labelCentroids: 'volume_label_centroids',
  meshCentroids: 'mesh_centroids',
  nearestVertex: 'mesh_nearest_vertex',
  vertices: 'mesh_vertices',
  sphereMap: 'surface_sphere_map',
  attachField: 'mesh_attach_field',
  free: 'free',
  freeMask: 'free_mask',
  loadTractogram: 'tract_stream_begin',
  tractGeometry: 'tract_geometry',
  tractScalar: 'tract_scalar',
  tractStyle: 'tract_style',
  tractProbe: 'tract_probe',
  tractPoints: 'tract_points',
  tractFieldChunk: 'tract_field_chunk',
  tractAttach: 'tract_attach_begin',
  tractStructure: 'tract_structure',
  tractFieldValues: 'tract_field_values',
  tractSetField: 'tract_set_field',
  tractRemoveField: 'tract_remove_field',
  volumeSample: 'volume_sample',
  meshSample: 'mesh_sample',
  tractScanOpen: 'tract_scan_begin',
  tractScanNext: 'tract_scan_take',
  tractScanClose: 'tract_scan_close',
  parseLut: 'parse_lut',
  seatPoints: 'mesh_seat_points',
} as const satisfies Record<OpName, string>;

// ---------------------------------------------------------------------------------------------
// Type guards — with OP_NAMES / OP_TO_EXPORT above, the only runtime code §6.5 permits in this file.
// ---------------------------------------------------------------------------------------------

export function isProgress(m: FromWorker): m is Progress {
  return (m as Progress).kind === 'progress';
}

export function isRes(m: FromWorker): m is Res {
  return (m as Progress).kind !== 'progress';
}

export function isCancel(m: ToWorker): m is Cancel {
  return (m as Cancel).kind === 'cancel';
}

export function isReq(m: ToWorker): m is Req {
  return !isCancel(m) && !isSharedWasm(m);
}

export function isSharedWasm(m: ToWorker): m is SharedWasm {
  return (m as SharedWasm).kind === 'wasm';
}

export function isOk<K extends OpName>(r: Res<K>): r is Extract<Res<K>, { ok: true }> {
  return r.ok;
}
