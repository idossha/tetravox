/**
 * The §4.7 `Engine`, implemented over WebGL2 and one dataset worker per dataset (§5 rule 1).
 *
 * The rules this file is the enforcement point for:
 * * **The UI thread never parses and never runs geometry** (§5 rule 7, AGENTS rule 7). Every array
 *   this file uploads arrived from a worker as a transferable; nothing here de-indexes, generates a
 *   normal, or expands a vertex buffer.
 * * **Raw file bytes never touch the UI thread**: a `DatasetSource` becomes a protocol `LoadSource`
 *   and the worker does the reading. The one bulk array that comes *back* is `VolumeDataset.data`,
 *   which §4.3 keeps on the UI thread for probes and never re-sends.
 * * **`requestRender` never renders synchronously** (§7.2). It sets a dirty bit; one `rAF` per
 *   engine drains all of them and renders each dirty view at most once. Worker results mutate scene
 *   state and call `requestRender()`; they never draw.
 * * **Cancellation is `worker.terminate()`** (§5 rule 6) — there is no abort flag to poll, because
 *   the app is not cross-origin isolated and `SharedArrayBuffer` does not exist.
 */

import { ComputeClient, shareWasm } from '@tetravox/wasm';
import type {
  GeoPayloadT,
  GpuCapsT,
  MeshMeta,
  SurfacePayload,
  VolumeMeta,
  LoadSource,
  TractFormatSel,
} from '@tetravox/protocol';
import type {
  CoordSpaceOption,
  CoordSpaceRef,
  DatasetSource,
  FsaverageSpec,
  Engine,
  EngineEvents,
  EngineOptions,
  Iso3dStatus,
  LabelCentroid,
  LoadProgress,
  NewLayer,
  NewMark,
  NewMeasurement,
  PickResult,
  PointSelection,
  PointToolSpec,
  ProbeResult,
  ProbeRow,
  ScreenshotOptions,
  TractStyleInfo,
} from './api';
import { applyForcedCaps } from './gl/caps';
import type { Capabilities } from './gl/caps';
import { createContext } from './gl/context';
import { MAX_CLIP_PLANES } from './gl/state';
import { Timer } from './gl/timer';
import { capKey, GpuStore, surfaceKey } from './render/gpu';
import { Renderer } from './render/renderer';
import {
  OPAQUE_BLACK,
  OPAQUE_WHITE,
  boxDownsample,
  composeScreenshot,
  encodeImage,
  encodePng,
  frameImage,
  matteOverBlackAndWhite,
  screenshotAnnotations,
  screenshotPlan,
} from './render/screenshot';
import type { Image } from './render/screenshot';
import type { DrawInput } from './render/renderer';
import { CutManager, CUT_KEY_3D_CLIP } from './compute/cut-manager';
import { MeshLayerRuntime } from './layers/mesh';
import { SurfaceLayerRuntime } from './layers/surface';
import { meshView } from './scene/surface';
import type { MeshEmphasis, MeshScaleInfo } from './layers/mesh';
import { createLayerRuntime } from './layers/registry';
import { TRACT_RELOADING, tractFieldOf, TractsLayerRuntime } from './layers/tracts';
import { createIso3dRuntime, derivedIsoLayers } from './layers/iso3d';
import { isoKeyPrefix } from './layers/iso';
import type { Iso3dLayerRuntime } from './layers/iso3d';
import { DerivedStore } from './derived/store';
import { sliceStandIn, standingCentres } from './derived/point-seat';
import { nextMeasurementName } from './derived/measure';
import {
  ARROW_MIN_PX,
  STROKE_STEP_PX,
  STROKE_TOLERANCE_PX,
  decimateStroke,
  polygonAreaMm2,
} from './derived/marks';
import { filterToFont } from './render/font';
import { readGlyphInstances } from './derived/glyph-readback';
import type { GlyphInstance } from './derived/glyph-readback';
import { VolumeLayerRuntime, buildLabelPalette } from './layers/volume';
// §13's point tool (2026-08-30): the pure hit tests, and the `p<index>` id fallback.
import {
  POINT_HIT_3D_PX,
  dotRadiusPxOf,
  pointAtPane,
  pointAtPane3D,
  pointIdAt,
} from './layers/points';
import type { PointPaneHit } from './layers/points';

import { visibleIn } from './layers/runtime';
import type { LayerRuntime, LayerRuntimeContext } from './layers/runtime';
import { multiply4, transformPoint } from './view/m4';
import {
  coordinateSpaceOptions,
  fromSpace as fromCoordSpace,
  probeSpaces,
  toSpace as toCoordSpace,
} from './view/coord-spaces';
import { viewports } from './view/layout';
import type { ViewportRect } from './view/layout';
import { boxCentre, framedCamera3D, framedSliceCamera, layerFrameBounds } from './view/frame';
import { annotationAt as annotationAtPane } from './render/passes/overlay';
import {
  camera3dMatrices,
  centredOnCursor,
  cursorInFrame,
  IN_FRAME_MARGIN_CSS_PX,
  effectiveSliceView,
  fitCamera,
  fitMmPerPx,
  paneCursor,
  paneToWorld,
  planeAnchor,
  planeFromPoints,
  presetNormal,
  presetRotation,
  presetUp,
  rotatePlane,
  sliceBasis,
  slicePlane,
  snapAlong,
  stepMm,
} from './view/geometry';
import {
  adaptiveLevel,
  dolly,
  FRAME_WINDOW,
  InteractionState,
  mmPerPx3D,
  opacityAfterDrag,
  orbit,
  pan3D,
  panBy,
  PointerLayer,
  QUALITY_LEVELS,
  windowLevel,
  zoomAbout,
  zoomAboutCentre,
} from './input';
import {
  CONTOUR_PICK_PX,
  DEFAULT_OVERLAY_THEME,
  cubeFaceAt,
  cubeLayout,
  gizmoHandleAt,
  nearestContourDistanceSqPx,
  overlayMetrics,
  resolveOverlayTheme,
} from './overlay';
import type { CubeFace, GizmoHandle, GizmoSpec, OverlayTheme } from './overlay';
import type { PaneHit, PointerHost } from './input';
import {
  applyAffine,
  fieldFromWire,
  labelTablesFromWire,
  volumeLabelTable,
  meshDatasetFromMeta,
  statsFromWire,
  typedArrayFor,
  volumeDatasetFromMeta,
  tractFieldFromWire,
  tractogramDatasetFromMeta,
} from './scene/fromMeta';
import {
  defaultLayerFor,
  defaultSliceView,
  seedMeshLayerFromOpt,
  seedSurfaceLayerFromOpt,
  surfaceContourColor,
  VIEW3D_ID,
  TRACT_DEFAULT_MAX_POINTS,
  TRACT_DEFAULT_SEED,
  TRACT_FULL_MAX_POINTS,
  TRACT_READ_CHUNK,
  tractFieldScale,
} from './scene/defaults';
import type { MshOptSeed } from './scene/defaults';
import { SceneStore, isSliceView } from './scene/store';
import {
  applyViewSpec,
  fingerprintFromMeta,
  isRestorableKind,
  migrateViewSpec,
  remapLayer,
  remapViews,
  sidecarPathsFor,
  toViewSpec,
} from './scene/serialize';
import type { SidecarPaths } from './scene/serialize';
import {
  looksLikeVolume,
  meshFormatFor,
  sourceName,
  toLoadSource,
  tractFormatFor,
} from './datasets/source';
import { runTractSample, tractSampleName } from './compute/tract-sample';
import type {
  AnnotationRef,
  Annotations,
  Dataset,
  DatasetId,
  DatasetRef,
  Layer,
  LayerId,
  mat4,
  Mark,
  MarkId,
  Measurement,
  MeasurementId,
  MeshDataset,
  MeshLayer,
  QualityLevel,
  Scale,
  Scene,
  SliceMode,
  SliceView,
  VolumeDisplayOverride,
  Stats,
  SurfaceLayer,
  TemplateSpace,
  vec3,
  vec4,
  View,
  View3D,
  ViewId,
  ViewSpec,
  TypedArray,
  VolumeDataset,
  VolumeLayer,
  PointsLayer,
  TractBudget,
  TractFieldInfo,
  TractogramDataset,
  TractScanChunk,
  TractScanOptions,
  TractStructure,
  TractSampleSpec,
} from './scene/types';

type Listener = (payload: never) => void;

/** §7.5's click-consuming tools; `TetravoxEngine.#armed` holds at most one. */
type ArmedTool =
  | { kind: 'measure' }
  | { kind: 'point'; spec: PointToolSpec }
  | { kind: 'mark'; tool: Mark['kind'] };

/**
 * The gizmo's ring radius, as a fraction of the scene's bounding-box diagonal.
 *
 * A fraction rather than a fixed millimetre count because the same gizmo has to be grabbable on a
 * 250 mm head and on an 8 mm fixture; 0.22 of the diagonal is about a third of the way to the edge
 * of a fitted 3D view, which leaves the handles clear of both the geometry and the pane's chrome.
 */
const GIZMO_RADIUS_FRACTION = 0.22;
/** Radians per device pixel of a rotate-handle drag. A 180 degree turn is ~350 px, like the orbit. */
const GIZMO_RAD_PER_PX = 0.009;
/** A volume thumbnail is drawn this many times larger per side and box-averaged down (§4.7). */
const THUMB_SUPERSAMPLE = 4;
/**
 * §8: the top of a Compare pane belongs to the app's pane header — at most two 22 px rows and a
 * 4 px gap from 4 px down (`ViewGrid.tsx`), so the right-hand colour bars start below it.
 */
const COMPARE_HEADER_CSS_PX = 48;
/** How near a click must land to a mark or measurement's drawn line to select it (§7.5). */
export const ANNOTATION_HIT_CSS_PX = 6;

interface DatasetRuntime {
  worker: Worker;
  client: ComputeClient;
  heapBytes: number;
  /** The in-flight load's request id, for `cancelDataset`. */
  loadId: number | null;
  cancelled: boolean;
}

export class TetravoxEngine implements Engine, PointerHost {
  readonly caps: Capabilities;

  readonly #canvas: HTMLCanvasElement;
  readonly #gl: WebGL2RenderingContext;
  /** GPU resources, keyed by dataset (`render/gpu.ts`). */
  readonly #gpu: GpuStore;
  readonly #renderer: Renderer;
  /**
   * E-DERIVED's half of a frame: the GPU resources drawn from the per-pane cuts (§7.4's 2D
   * `fillIn2D` / `contoursIn2D`), the glyph instances, the isosurfaces and the points.
   *
   * It reads cuts through `#cuts` below — the one `CutManager`, not a second requester. E-DERIVED's
   * branch shipped `PaneCutSource` as a stand-in because its stage lands after E-MESH's; the
   * integrator swapped it here, which is the whole of that swap (`derived/cut-source.ts`).
   */
  readonly #derived: DerivedStore;
  readonly #timer: Timer;
  readonly #opts: EngineOptions;

  /** The §4.5 scene. Every mutation goes through it; every event is emitted from here. */
  readonly #store = new SceneStore();
  /**
   * The §7.2 pass-3 chrome palette (directed task 9, 2026-08-28).
   *
   * On the engine and not in `Scene`: a theme belongs to the window, not to the scene — see
   * `overlay/theme.ts`. It starts at the Phase-1/2 constants, so an embedder that never calls
   * {@link TetravoxEngine.setTheme} gets exactly the frames it always got.
   */
  #theme: OverlayTheme = DEFAULT_OVERLAY_THEME;
  /** One `LayerRuntime` per layer — all per-kind decisions live there (`layers/`). */
  readonly #layers = new Map<LayerId, LayerRuntime>();
  /**
   * §4.4's `VolumeLayer.iso3d`: the surfaces a volume layer **owns**, keyed by that layer's id
   * (directed task 2, 2026-08-28).
   *
   * Not in `this.#layers`, and not in `Scene.layers`: they are derived from the volume layer on
   * every reconcile (`layers/iso3d.ts`), which is what makes them follow its 4D frame, its
   * visibility and its region edits without a single line of synchronisation. The inner map is
   * keyed by the derived `IsosurfaceLayer.id`, so a label volume whose visible set changed keeps
   * the surfaces it already built and drops only the ones that left.
   */
  readonly #iso3d = new Map<LayerId, Map<LayerId, Iso3dLayerRuntime>>();
  /** One worker per dataset (§5 rule 1). */
  readonly #workers = new Map<DatasetId, DatasetRuntime>();
  /**
   * The engine's one owner of the `cut` op (§6.5.2), keyed by `(datasetId, key)` so §7.4's 3D caps
   * and each 2D pane's cross-section never supersede one another (`compute/cut-manager.ts`).
   */
  readonly #cuts = new CutManager(
    (id) => {
      const rt = this.#workers.get(id);
      const ds = this.#store.dataset(id);
      if (rt === undefined || ds === undefined || ds.kind !== 'mesh') return undefined;
      return { client: rt.client, handle: ds.handle };
    },
    // §7.2: `whenSettled()` waits for "all pending worker requests for visible layers". A cut is
    // one — §7.4's caps are geometry the frame draws — so every golden waits for the cross-section
    // instead of photographing the frame before it exists.
    <T>(p: Promise<T>) => this.#track(p)
  );
  readonly #listeners = new Map<string, Set<Listener>>();

  #nextId = 1;
  /**
   * P2-03's per-view dirty bits. `#dirtyAll` is the scene-wide bit — anything that changes what
   * every pane draws (the cursor, a layer, the layout, the canvas size) sets it; a camera gesture
   * sets one view's bit and the pump repaints that pane alone, over a drawing buffer the context
   * was created with `preserveDrawingBuffer: true` precisely so it survives.
   */
  #dirtyAll = true;
  #dirtyViews = new Set<ViewId>();
  #raf = 0;
  #destroyed = false;
  #cancelSceneLoad: (() => void) | null = null;
  /** §7.2's `interacting` (P2-02): the flag, its 120 ms settle timer, and the one re-render. */
  readonly #interaction: InteractionState;
  /** What `setTractBudget` re-reads, kept because a `File` source has no path to re-open. */
  readonly #tractSources = new Map<DatasetId, { source: LoadSource; format: TractFormatSel }>();
  /** What `setTractBudget` attaches again, kept for the same reason. */
  readonly #tractAttachments = new Map<DatasetId, DatasetSource[]>();
  /** Settles once a budget change has its new copy (`setTractBudget`). */
  readonly #tractReloads = new Map<DatasetId, Promise<void>>();
  /** Which attached file a field came from, for `tractScan`, which reads that file again. */
  readonly #tractAttachedFields = new Map<DatasetId, Map<string, LoadSource>>();
  #scanKeys = 0;
  /** The budget a scene's `DatasetRef.tract` asks of the next load of that path. */
  readonly #tractBudgets = new Map<string, TractBudget>();
  /** §7.5's pointer layer (P2-01). Bound to the canvas for the engine's whole life. */
  readonly #pointer: PointerLayer | null;
  /** The level to go back to when `interacting` clears — `reduced` survives a drag. */
  #restQuality: QualityLevel['name'] = 'full';
  readonly #inFlight = new Set<Promise<unknown>>();
  readonly #frameTimes: number[] = [];
  #lastQuality: QualityLevel['name'] = 'full';
  /** Canvas size at the last frame; a change invalidates every pane's preserved pixels. */
  #lastCanvas = { width: 0, height: 0 };
  /**
   * The last non-empty probe row per layer **at the cursor**, so §8's `Cursor` block keeps its mesh
   * rows while the pointer is off hovering somewhere else.
   *
   * A mesh row is served by `locate`, latest-wins on one key per layer (§6.3), and hovering re-points
   * that key at the hover position — which is exactly what P2-04's ≤ 50 ms target asks for and which
   * would otherwise blank the persistent block every time the mouse moved. Cleared by `setCursor`,
   * so it can never describe a point the cursor has left.
   */
  readonly #cursorRows = new Map<LayerId, ProbeRow>();
  /**
   * Deformation-field dataset ids a `TemplateSpace` names that have not arrived yet, so §8's space
   * selector can distinguish "still loading" from "this subject has no warp" (directed task 8).
   */
  readonly #pendingFields = new Set<DatasetId>();
  /**
   * Built fsaverage correspondences, keyed by the **subject surface** they are attached to
   * (directed task 8). `map[subjectVertex]` is the fsaverage vertex; `positions` are the fsaverage
   * surface's node coordinates, flat xyz, when one was named.
   */
  readonly #fsaverage = new Map<
    DatasetId,
    { map: Uint32Array; positions?: Float32Array; targetName?: string }
  >();
  /** `sphereMap` results, keyed `subjectSphereId|fsavgSphereId` — the 42 ms is paid once. */
  readonly #sphereMaps = new Map<string, Uint32Array>();
  /** `vertices` results for whole surfaces, keyed by dataset id. The fsaverage sphere is 2.0 MB. */
  readonly #allVertices = new Map<DatasetId, Float32Array>();
  /** The view-projection each pane last rendered with, so a pick reuses it exactly (§7.2.3). */
  readonly #lastViewProj = new Map<ViewId, mat4>();
  readonly #lastRects = new Map<ViewId, ViewportRect>();
  /**
   * §4.6's `DatasetRef.fingerprint`, kept per dataset because `scene/types.ts` is frozen and
   * `Dataset` has nowhere to hold it. Filled from the loader's meta when it carries one — see
   * `scene/serialize.ts`'s `fingerprintFromMeta`, and W-WASM's gap 1.
   */
  readonly #fingerprints = new Map<DatasetId, string>();
  /**
   * The §6.5.1 sidecars each dataset was opened with, for `serialize()` (§4.6).
   *
   * Engine-private for the same reason `#fingerprints` is: `Dataset` has nowhere to hold it, and
   * §12.3 freezes `Dataset`. It is a fact about *how the file was opened*, not about the file, and a
   * spec that loses it reopens the same mesh with `tag 1` … `tag 1099` where the names were and the
   * fallback palette where the `.msh.opt` colours were.
   */
  readonly #sidecars = new Map<DatasetId, SidecarPaths>();
  /** The newest `setVolumeValues` of each dataset: a call it superseded settles with it. */
  readonly #volumeValues = new Map<DatasetId, Promise<VolumeDataset>>();
  /** §4.7's `labelCentroids`, cached per `(datasetId, volumeIndex)` — one pass over the volume. */
  readonly #labelCentroids = new Map<string, Promise<LabelCentroid[]>>();
  /** §4.6's "relative to the scene file" — see {@link TetravoxEngine.setSceneDir}. */
  #sceneDir: string | null = null;
  /**
   * §7.5's oblique affordances: which slice view's plane the gizmo manipulates, which handle is hot,
   * and the plane-from-3-points collector.
   *
   * All three are engine-private and none of them is in `Scene`: they are transient interaction
   * state, and a saved `ViewSpec` (§4.6) must not carry "the user was mid-drag on the rotate handle".
   */
  /**
   * The `mmPerPx` each 2D pane was last **fitted** at — R2's corner `×zoom` readout measures against
   * this rather than against a fit recomputed for the pane's current size (`DrawInput.viewFit`).
   */
  readonly #viewFit = new Map<ViewId, number>();
  #gizmoView: ViewId | null = null;
  #gizmoHot: 'none' | GizmoHandle = 'none';
  #planePoints: { viewId: ViewId; points: vec3[] } | null = null;

  /**
   * §7.5's one armed click-consuming tool, or `null`. Single-valued so arming one tool disarms the
   * other in one place (`#arm`); a new tool is one more `kind` here and one teardown line there.
   */
  #armed: ArmedTool | null = null;

  // -- measurements (directed task 11, 2026-08-28) ---------------------------------------------
  /** §7.5's measure mode. Off until §8's toolbar turns it on. */
  get #measureMode(): boolean {
    return this.#armed?.kind === 'measure';
  }
  /**
   * The gesture in progress.
   *
   * `points` is what has been clicked; `id` is the measurement those clicks have already produced,
   * which is what makes the **third** click promote a segment into an angle rather than start a
   * second segment. Cleared by `Esc`, by leaving the mode, and by the third click itself.
   */
  #measureDraft: { viewId: ViewId; points: vec3[]; id: MeasurementId | null } | null = null;
  #measureSeq = 0;
  /**
   * The mark being drawn (2026-12-12): its points in world mm and in pane-local device px (the
   * decimation's space), the plane's normal, and `waiting` once an arrow is drawn and wants a label.
   */
  #markDraft: {
    kind: Mark['kind'];
    viewId: ViewId;
    normal: vec3;
    screen: [number, number][];
    points: vec3[];
    waiting: boolean;
  } | null = null;
  #markSeq = 0;

  /**
   * §13's point highlight: which point is selected, and which one the pointer is over.
   *
   * By **array index**, because that is what `DrawInput` needs and what the overlay pass walks. A
   * tool selects by `points[].id` — an index does not survive an edit — and resolves it to an index
   * on the way in, which is also where a selection that no longer exists becomes `null`.
   *
   * Frame state, never `Scene`: the same reason `#measureDraft` and the gizmo are here.
   */
  #pointSelection: { layerId: LayerId; index: number } | null = null;
  /** §7.5's selected mark or measurement (2026-12-12): frame state, never `Scene`. */
  #annotationSelection: AnnotationRef | null = null;
  /** True only inside `#shootLayer`, so the overlay draws a thumbnail, not a pane. */
  #thumbnailing = false;
  #pointHot: { layerId: LayerId; index: number } | null = null;

  // -- §13's point tool (2026-08-30). §4.7's members; the grammar is §7.5's. --------------------
  /** The armed point tool, or `null` — a view of `#armed`. */
  get #pointTool(): PointToolSpec | null {
    return this.#armed?.kind === 'point' ? this.#armed.spec : null;
  }
  /**
   * The selection, **by id** — the one piece of tool state that outlives an edit.
   *
   * `#pointSelection` above is the same selection as the frame carries it, by index; this is what
   * it is re-resolved from every time `points[]` is replaced. Keeping only the index would move the
   * ring to the neighbour on the next delete, which is the bug §4.4's `id` exists to prevent.
   */
  #pointSelectionId: { layerId: LayerId; pointId: string } | null = null;
  /** The drag in flight: which point the press grabbed, and in which pane. */
  #pointDrag: { layerId: LayerId; pointId: string; viewId: ViewId } | null = null;
  /** Counter behind the `p<n>` ids the engine mints, so a placed point never reuses a name. */
  #pointSeq = 0;

  /** Read-only view of the scene the store owns. */
  get #scene(): Scene {
    return this.#store.scene;
  }

  /** True when anything at all is waiting to be drawn (P2-03). */
  get #dirty(): boolean {
    return this.#dirtyAll || this.#dirtyViews.size > 0;
  }

  /** The things a `LayerRuntime` is allowed to reach (`layers/runtime.ts`). */
  get #layerContext(): LayerRuntimeContext {
    return {
      gpu: this.#gpu,
      client: (id: DatasetId) => this.#workers.get(id)?.client,
      requestRender: () => this.requestRender(),
      track: <T>(p: Promise<T>) => this.#track(p),
      reportError: (datasetId, message) =>
        this.#emit('error', { code: 'TENSOR', datasetId, message }),
      // Appended for E-SLICE (Phase 2): §7.2 pass 1 draws every `showIn3D` plane in a 3D pane, and
      // `volumeFrame` (§6.5.2) needs the same `GpuCapsT` `loadVolume` was issued with.
      slicePlanes: () => {
        const drawn = this.#scene.view3d.slicePlanes;
        return drawn === undefined
          ? this.#scene.slices
          : this.#scene.slices.filter((s) => drawn.includes(s.id));
      },
      gpuCaps: () => this.#gpuCaps(),
      cuts: this.#cuts,
      // §4.4's `IsolateSpec.labelVolume` names another dataset; §5 rule 2 makes it the one
      // cross-dataset op in v1, and the samples are structured-cloned rather than transferred.
      dataset: (id: DatasetId) => this.#store.dataset(id),
      // Directed task 8: an async row landed. Re-emitted as `probe`, never as `cursor`, so a probe
      // arriving cannot clear what the user is typing into the coordinate bar.
      probeLanded: (world: vec3) => this.#onProbeLanded(world),
      layerChanged: () => this.#emit('layers', [...this.#scene.layers]),
      // Directed task 8: the fsaverage vertex a subject vertex maps to, when one has been built.
      // Synchronous by construction — `attachFsaverage` did the worker round trips up front, so the
      // probe path stays a lookup and §8's ≤ 50 ms mesh hover is untouched.
      fsaverageFor: (id: DatasetId, vertex: number) => this.#fsaverageFor(id, vertex),
    };
  }

  #onProbeLanded(world: vec3): void {
    const hover = this.#scene.hover;
    const atCursor = this.#store.views.some(
      (v) => dist3(world, paneCursor(v, this.#scene.cursor)) < 1e-6
    );
    const atHover = hover !== null && dist3(world, hover) < 1e-6;
    if (!atCursor && !atHover) return;
    this.#emit('probe', { world, result: this.probe(world) });
  }

  #fsaverageFor(
    id: DatasetId,
    vertex: number
  ): { fsavgVertex: number; fsavgWorld?: vec3; fsavgSpace?: string } | undefined {
    const corr = this.#fsaverage.get(id);
    if (corr === undefined || vertex < 0 || vertex >= corr.map.length) return undefined;
    const fsavgVertex = corr.map[vertex] as number;
    const named = corr.targetName === undefined ? {} : { fsavgSpace: corr.targetName };
    const p = corr.positions;
    if (p === undefined || (fsavgVertex + 1) * 3 > p.length) return { fsavgVertex, ...named };
    return {
      fsavgVertex,
      ...named,
      fsavgWorld: [
        p[fsavgVertex * 3] as number,
        p[fsavgVertex * 3 + 1] as number,
        p[fsavgVertex * 3 + 2] as number,
      ],
    };
  }

  constructor(canvas: HTMLCanvasElement, opts: EngineOptions = {}) {
    this.#canvas = canvas;
    this.#opts = opts;
    const { gl, caps } = createContext(canvas, {
      // §7.0 item 2: v1 renders passes 1-3 straight to the default framebuffer and relies on canvas
      // MSAA. §7.0 item 8: goldens use `aa: 'off'`, a deterministic mode.
      antialias: opts.aa !== 'off',
      preserveDrawingBuffer: true,
    });
    this.#gl = gl;
    // `forceCaps` may only ever REMOVE a capability (§7.1).
    this.caps = applyForcedCaps(caps, opts.forceCaps);
    this.#gpu = new GpuStore(gl);
    this.#renderer = new Renderer(gl, this.caps);
    this.#derived = new DerivedStore(
      gl,
      this.#cuts,
      (id) => {
        const rt = this.#workers.get(id);
        const ds = this.#store.dataset(id);
        if (rt === undefined || ds === undefined || ds.kind !== 'mesh') return undefined;
        return { client: rt.client, handle: ds.handle };
      },
      () => this.requestRender(),
      (p) => this.#track(p)
    );
    this.#timer = new Timer(gl, this.caps.timerQuery && opts.deterministic !== true);
    // §7.2: entered on input, left `settleMs` after the last one; leaving it triggers **exactly
    // one** full-quality re-render, which is the `#dirtyAll` below and nothing else.
    this.#interaction = new InteractionState({
      onChange: (on) => {
        if (on) {
          this.#restQuality = this.#scene.quality.name;
          this.#applyQuality('interacting');
        } else {
          this.#applyQuality(this.#restQuality);
          this.#dirtyAll = true;
          this.#schedule();
        }
      },
    });
    // §7.5's pointer interaction. `document` is absent under vitest's node environment and in any
    // headless harness that builds an engine over a stub canvas, so the layer is optional — the
    // facade methods it drives are public and work without it.
    this.#pointer =
      typeof globalThis.PointerEvent === 'function' && typeof canvas.addEventListener === 'function'
        ? new PointerLayer(this)
        : null;
    this.#schedule();
  }

  // -----------------------------------------------------------------------------------------
  // Events
  // -----------------------------------------------------------------------------------------

  on<E extends keyof EngineEvents>(e: E, cb: (p: EngineEvents[E]) => void): () => void {
    let set = this.#listeners.get(e);
    if (set === undefined) {
      set = new Set();
      this.#listeners.set(e, set);
    }
    set.add(cb as Listener);
    return () => {
      set?.delete(cb as Listener);
    };
  }

  #emit<E extends keyof EngineEvents>(e: E, payload: EngineEvents[E]): void {
    const set = this.#listeners.get(e);
    if (set === undefined) return;
    for (const cb of [...set]) (cb as (p: EngineEvents[E]) => void)(payload);
  }

  // -----------------------------------------------------------------------------------------
  // Scene accessors
  // -----------------------------------------------------------------------------------------

  get scene(): Readonly<Scene> {
    return this.#store.scene;
  }

  get views(): ReadonlyArray<View> {
    return this.#store.views;
  }

  // -----------------------------------------------------------------------------------------
  // Datasets
  // -----------------------------------------------------------------------------------------

  #gpuCaps(): GpuCapsT {
    return { floatLinear: this.caps.floatLinear, norm16: this.caps.norm16, max3d: this.caps.max3d };
  }

  async addDataset(src: DatasetSource): Promise<Dataset> {
    const id: DatasetId = `ds${this.#nextId++}`;
    const name = sourceName(src);
    const worker = new Worker(new URL('./worker/dataset-worker.ts', import.meta.url), {
      type: 'module',
      name: `tvx-${id}`,
    });
    shareWasm(worker);
    const runtime: DatasetRuntime = {
      worker,
      client: null as never,
      heapBytes: 0,
      loadId: null,
      cancelled: false,
    };
    const client = new ComputeClient({
      worker,
      onProgress: (_reqId, phase, done, total) => {
        this.#emit('progress', { datasetId: id, name, phase, done, total } satisfies LoadProgress);
      },
      onHeapBytes: (bytes) => {
        runtime.heapBytes = bytes;
      },
      onPoisoned: (error) => {
        this.#emit('error', { code: error.code, message: error.message, datasetId: id });
      },
    });
    runtime.client = client;
    this.#workers.set(id, runtime);

    const source = toLoadSource(src);
    const path = src.kind === 'path' ? src.path : undefined;
    // Remembered before the load, because it is what the *host* asked for and nothing downstream
    // reports it back: a `.msh.opt` that turned out not to parse is still the sidecar this dataset
    // was opened with, and a spec that names it will find it again next time.
    if (src.kind === 'path' && src.sidecars !== undefined) {
      const cars: SidecarPaths = {};
      if (src.sidecars.lut !== undefined) cars.lut = src.sidecars.lut;
      if (src.sidecars.opt !== undefined) cars.opt = src.sidecars.opt;
      if (Object.keys(cars).length > 0) this.#sidecars.set(id, cars);
    }

    try {
      const tractFormat = tractFormatFor(name);
      if (tractFormat !== null) {
        return await this.#loadTractogram(id, runtime, source, tractFormat, path);
      }
      if (looksLikeVolume(name)) {
        const req = client.start(`load:${id}`, 'loadVolume', {
          source,
          caps: this.#gpuCaps(),
          // §6.1: `want_linear` is false when the layer is a label or `interpolation === 'nearest'`.
          // The layer does not exist yet at load time — but `want_linear` only gates ladder rows 1-2,
          // which are the *label* rows, so `false` is right for both cases: a label volume takes the
          // dense-index R8UI/R16UI path §7.3 needs, and a scalar volume is unaffected (rows 3-10 do
          // not consult it). Asking for `true` here silently turns a 4-value label volume into a
          // filterable R8 grey ramp.
          wantLinear: false,
        });
        runtime.loadId = req.id;
        const res = await this.#track(req.promise);
        runtime.loadId = null;
        if (runtime.cancelled || this.#destroyed || this.#workers.get(id) !== runtime)
          throw new Error('cancelled');
        return this.#adoptVolume(
          id,
          res.meta,
          res.data,
          res.gpuBytes,
          res.labelIds,
          res.denseIndexOf,
          path
        );
      }
      // `'geo'` rather than `'auto'` for a `.geo`/`.pos`, so a geometry script is rejected by the
      // parsed-view reader (which names the command that gave it away) instead of falling out of
      // `sniff` as "unrecognised mesh format" (`datasets/source.ts`).
      const req = client.start(`load:${id}`, 'loadMesh', {
        source,
        format: meshFormatFor(name),
      });
      runtime.loadId = req.id;
      const res = await this.#track(req.promise);
      runtime.loadId = null;
      if (runtime.cancelled || this.#destroyed || this.#workers.get(id) !== runtime)
        throw new Error('cancelled');
      return await this.#adoptMesh(id, res.meta, path, res.geo);
    } catch (err) {
      this.#teardown(id);
      throw err;
    }
  }

  async #loadTractogram(
    id: DatasetId,
    runtime: DatasetRuntime,
    source: LoadSource,
    format: TractFormatSel,
    path: string | undefined
  ): Promise<TractogramDataset> {
    const budget = (path !== undefined ? this.#tractBudgets.get(path) : undefined) ?? {
      maxPoints: TRACT_DEFAULT_MAX_POINTS,
      seed: TRACT_DEFAULT_SEED,
    };
    if (path !== undefined) this.#tractBudgets.delete(path);
    const req = runtime.client.start(`load:${id}`, 'loadTractogram', {
      source,
      format,
      maxPoints: budget.maxPoints ?? TRACT_FULL_MAX_POINTS,
      seed: budget.seed,
    });
    runtime.loadId = req.id;
    const res = await this.#track(req.promise);
    runtime.loadId = null;
    if (runtime.cancelled || this.#destroyed || this.#workers.get(id) !== runtime)
      throw new Error('cancelled');
    const ds = tractogramDatasetFromMeta(id, res.meta, { id: this.#nextId }, path, budget);
    this.#tractSources.set(id, { source, format });
    this.#fingerprints.set(id, res.meta.fingerprint);
    this.#store.addDataset(ds);
    this.#emit('datasets', [...this.#scene.datasets.values()]);
    this.#onFirstDataset();
    return ds;
  }

  async sampleTracts(
    spec: TractSampleSpec,
    onProgress?: (done: number, total: number) => void
  ): Promise<TractFieldInfo> {
    for (
      let p = this.#tractReloads.get(spec.tractogramId);
      p !== undefined;
      p = this.#tractReloads.get(spec.tractogramId)
    ) {
      await p;
    }
    const tract = this.#scene.datasets.get(spec.tractogramId);
    const source = this.#scene.datasets.get(spec.sourceId);
    if (tract?.kind !== 'tractogram') throw new Error('sampleTracts: not a tractogram');
    if (source === undefined || source.kind === 'tractogram') {
      throw new Error('sampleTracts: the source must be a loaded volume or mesh');
    }
    if (source.kind === 'mesh' && spec.field === undefined) {
      throw new Error('sampleTracts: a mesh source needs a field');
    }
    if (source.kind === 'mesh' && !isIdentity(source.transform)) {
      throw new Error(`${source.name} has a user transform: reset it before sampling onto tracts`);
    }
    const tractClient = this.#workers.get(tract.id)?.client;
    const sourceClient = this.#workers.get(source.id)?.client;
    if (tractClient === undefined || sourceClient === undefined) {
      throw new Error('sampleTracts: a dataset worker is gone');
    }
    const name = spec.name ?? tractSampleName(spec, source.name);
    const units =
      source.kind === 'volume'
        ? // NIfTI's only units are `xyzt_units`: what a voxel's size is in, not what its value is in.
          undefined
        : (this.#scene.layers.flatMap((l) =>
            l.kind === 'mesh' && l.datasetId === source.id
              ? [l.fields?.[spec.field?.name ?? '']?.units]
              : []
          )[0] ?? source.fields.find((f) => f.name === spec.field?.name)?.units);
    const field = await this.#track(
      runTractSample({
        tract: tractClient,
        tractHandle: tract.handle,
        source: sourceClient,
        sourceHandle: source.handle,
        sourceKind: source.kind,
        nPoints: tract.nPoints,
        spec,
        name,
        ...(units === undefined ? {} : { units }),
        ...(onProgress === undefined ? {} : { onProgress }),
      })
    );
    const info = tractFieldFromWire(field);
    tract.vertexFields = [...tract.vertexFields.filter((f) => f.name !== name), info];
    tract.samples = [...tract.samples.filter((f) => (f.name ?? '') !== name), { ...spec, name }];
    this.#tractDatasetChanged(tract.id);
    return info;
  }

  async setTractBudget(id: DatasetId, maxPoints: number | null): Promise<TractogramDataset> {
    const ds = this.#scene.datasets.get(id);
    const rt = this.#workers.get(id);
    const from = this.#tractSources.get(id);
    if (ds?.kind !== 'tractogram' || rt === undefined || from === undefined) {
      throw new Error('setTractBudget: not a loaded tractogram');
    }
    for (let p = this.#tractReloads.get(id); p !== undefined; p = this.#tractReloads.get(id))
      await p;
    // The old copy goes first, because two at once may not fit. Until the new one exists the layer
    // leaves the handle alone and `#tractOf` waits, so nothing can name what was just freed.
    let reloaded = (): void => undefined;
    this.#tractReloads.set(id, new Promise((resolve) => (reloaded = resolve)));
    const freed = rt.client.call(`free:${id}`, 'free', { handle: ds.handle });
    ds.handle = TRACT_RELOADING;
    let samples: typeof ds.samples;
    try {
      await this.#track(freed);
      const res = await this.#track(
        rt.client.call(`load:${id}`, 'loadTractogram', {
          source: from.source,
          format: from.format,
          maxPoints: maxPoints ?? TRACT_FULL_MAX_POINTS,
          seed: ds.budget.seed,
        })
      );
      const next = tractogramDatasetFromMeta(
        id,
        res.meta,
        ds.worker,
        ds.path,
        { maxPoints, seed: ds.budget.seed },
        ds.generation + 1
      );
      samples = ds.samples;
      // Replaced in place, because layers and the panel hold this object.
      Object.assign(ds, next, { samples: [] });
      this.#fingerprints.set(id, res.meta.fingerprint);
    } finally {
      this.#tractReloads.delete(id);
      reloaded();
    }
    this.#tractDatasetChanged(id);
    for (const src of this.#tractAttachments.get(id) ?? []) await this.attachTractFile(id, src);
    for (const sample of samples) await this.sampleTracts(sample);
    return ds;
  }

  async #tractOf(id: DatasetId): Promise<{ ds: TractogramDataset; client: ComputeClient }> {
    // No `await` when nothing is reloading: a yield here could let a reload start behind this read.
    for (let p = this.#tractReloads.get(id); p !== undefined; p = this.#tractReloads.get(id))
      await p;
    const ds = this.#scene.datasets.get(id);
    const client = this.#workers.get(id)?.client;
    if (ds?.kind !== 'tractogram' || client === undefined) {
      throw new Error(`not a loaded tractogram: ${id}`);
    }
    return { ds, client };
  }

  async attachTractFile(datasetId: DatasetId, src: DatasetSource): Promise<TractFieldInfo[]> {
    const { ds, client } = await this.#tractOf(datasetId);
    const res = await this.#track(
      client.call(`attach:${datasetId}:${sourceName(src)}`, 'tractAttach', {
        handle: ds.handle,
        source: toLoadSource(src),
      })
    );
    const added = res.fields.map(tractFieldFromWire);
    const names = new Set(added.map((f) => f.name));
    const origins = this.#tractAttachedFields.get(datasetId) ?? new Map<string, LoadSource>();
    const origin = toLoadSource(src);
    for (const name of names) origins.set(name, origin);
    this.#tractAttachedFields.set(datasetId, origins);
    if (res.kind === 'vertex') {
      ds.vertexFields = [...ds.vertexFields.filter((f) => !names.has(f.name)), ...added];
    } else {
      ds.streamlineFields = [...ds.streamlineFields.filter((f) => !names.has(f.name)), ...added];
    }
    ds.notes = res.notes;
    ds.fieldRevision += 1;
    const sources = this.#tractAttachments.get(datasetId) ?? [];
    const key = sourceName(src);
    this.#tractAttachments.set(datasetId, [...sources.filter((s) => sourceName(s) !== key), src]);
    if (src.kind === 'path') {
      const cars = this.#sidecars.get(datasetId) ?? {};
      const fields = (cars.fields ?? []).filter((p) => p !== src.path);
      this.#sidecars.set(datasetId, { ...cars, fields: [...fields, src.path] });
    }
    this.#tractDatasetChanged(datasetId);
    return added;
  }

  async tractScan(
    datasetId: DatasetId,
    onChunk: (chunk: TractScanChunk) => void | Promise<void>,
    opts: TractScanOptions = {}
  ): Promise<{ streamlines: number; points: number }> {
    const { ds, client } = await this.#tractOf(datasetId);
    const from = this.#tractSources.get(datasetId);
    if (from === undefined) throw new Error(`not a loaded tractogram: ${datasetId}`);
    const { signal } = opts;
    signal?.throwIfAborted();
    const fields = opts.fields ?? [];
    const attached = this.#tractAttachedFields.get(datasetId);
    const sidecars = new Set(fields.flatMap((f) => attached?.get(f) ?? []));
    this.#scanKeys += 1;
    const { scan } = await client.call(`scan-open:${this.#scanKeys}`, 'tractScanOpen', {
      handle: ds.handle,
      source: from.source,
      format: from.format,
      fields,
      sidecars: [...sidecars],
      chunkPoints: TRACT_READ_CHUNK,
    });
    try {
      for (;;) {
        signal?.throwIfAborted();
        const next = await client.call(`scan:${scan}`, 'tractScanNext', { scan });
        if (next.done !== undefined) return next.done;
        if (next.chunk !== undefined) await onChunk(next.chunk);
      }
    } finally {
      // A worker that is gone took the session with it.
      await client.call(`scan-close:${scan}`, 'tractScanClose', { scan }).catch(() => {});
    }
  }

  async tractStructure(datasetId: DatasetId): Promise<TractStructure> {
    const { ds, client } = await this.#tractOf(datasetId);
    return client.call(`structure:${datasetId}`, 'tractStructure', { handle: ds.handle });
  }

  async tractPoints(datasetId: DatasetId, first: number, count: number): Promise<Float32Array> {
    const { ds, client } = await this.#tractOf(datasetId);
    if (count > TRACT_READ_CHUNK) throw new Error(`at most ${TRACT_READ_CHUNK} points per read`);
    const res = await client.call(`points:${datasetId}:${first}`, 'tractPoints', {
      handle: ds.handle,
      first,
      count,
      tangents: false,
    });
    return res.positions;
  }

  async tractFieldValues(
    datasetId: DatasetId,
    kind: 'vertex' | 'streamline',
    name: string,
    first: number,
    count: number
  ): Promise<Float32Array> {
    const { ds, client } = await this.#tractOf(datasetId);
    if (count > TRACT_READ_CHUNK) throw new Error(`at most ${TRACT_READ_CHUNK} values per read`);
    const res = await client.call(`field:${datasetId}:${name}:${first}`, 'tractFieldValues', {
      handle: ds.handle,
      kind,
      name,
      first,
      count,
    });
    return res.values;
  }

  async setTractStreamlineField(
    datasetId: DatasetId,
    field: { name: string; values: Float32Array; units?: string }
  ): Promise<TractFieldInfo> {
    const { ds, client } = await this.#tractOf(datasetId);
    const res = await this.#track(
      client.call(`set-field:${datasetId}:${field.name}`, 'tractSetField', {
        handle: ds.handle,
        name: field.name,
        values: field.values,
        ...(field.units === undefined ? {} : { units: field.units }),
      })
    );
    const info = tractFieldFromWire(res.field);
    this.#tractAttachedFields.get(datasetId)?.delete(field.name);
    ds.streamlineFields = [...ds.streamlineFields.filter((f) => f.name !== field.name), info];
    ds.fieldRevision += 1;
    this.#tractDatasetChanged(datasetId);
    return info;
  }

  async removeTractField(
    datasetId: DatasetId,
    kind: 'vertex' | 'streamline',
    name: string
  ): Promise<void> {
    const { ds, client } = await this.#tractOf(datasetId);
    await this.#track(
      client.call(`remove-field:${datasetId}:${name}`, 'tractRemoveField', {
        handle: ds.handle,
        kind,
        name,
      })
    );
    this.#tractAttachedFields.get(datasetId)?.delete(name);
    const keep = (f: TractFieldInfo): boolean => f.name !== name || f.builtin === true;
    if (kind === 'vertex') {
      ds.vertexFields = ds.vertexFields.filter(keep);
      // Or a saved scene would sample it again.
      ds.samples = ds.samples.filter((s) => s.name !== name);
    } else {
      ds.streamlineFields = ds.streamlineFields.filter(keep);
    }
    ds.fieldRevision += 1;
    this.#tractDatasetChanged(datasetId);
  }

  tractStyleInfo(layerId: LayerId): TractStyleInfo | null {
    const rt = this.#layers.get(layerId);
    return rt instanceof TractsLayerRuntime ? rt.styleInfo() : null;
  }

  #tractDatasetChanged(id: DatasetId): void {
    for (const layer of this.#scene.layers) {
      if (layer.datasetId === id) this.#layers.get(layer.id)?.datasetChanged?.();
    }
    this.#emit('datasets', [...this.#scene.datasets.values()]);
    this.requestRender();
  }

  #track<T>(p: Promise<T>): Promise<T> {
    this.#inFlight.add(p);
    const done = (): void => {
      this.#inFlight.delete(p);
    };
    p.then(done, done);
    return p;
  }

  #adoptVolume(
    id: DatasetId,
    meta: VolumeMeta,
    data: ArrayBuffer,
    gpuBytes: ArrayBuffer,
    labelIds: Uint32Array | undefined,
    denseIndexOf: Uint32Array | undefined,
    path: string | undefined
  ): VolumeDataset {
    const ds = volumeDatasetFromMeta(
      id,
      meta,
      data,
      { id: this.#nextId },
      path,
      labelIds,
      denseIndexOf
    );
    const lut = this.#sidecars.get(id)?.lut;
    if (meta.labelTable !== undefined && lut !== undefined)
      ds.labelTableFile = lut.split(/[/\\]/).pop() as string;
    // §7.3's label path — the dense index remap and its `N x 1 RGBA8` palette (`layers/volume.ts`).
    const palette = buildLabelPalette(ds, labelIds);
    this.#gpu.uploadVolume(`${id}|0`, ds, gpuBytes, meta.gpu, !ds.isLabel, palette);

    this.#fingerprints.set(id, fingerprintFromMeta(meta));
    this.#store.addDataset(ds);
    this.#emit('datasets', [...this.#scene.datasets.values()]);
    this.#onFirstDataset();
    return ds;
  }

  async #adoptMesh(
    id: DatasetId,
    meta: MeshMeta,
    path: string | undefined,
    geo?: GeoPayloadT
  ): Promise<MeshDataset> {
    const ds = meshDatasetFromMeta(id, meta, { id: this.#nextId }, path, geo);
    const rt = this.#workers.get(id);
    if (rt === undefined) throw new Error('dataset worker is gone');

    // §6.3's default 3D representation: the mesh's OWN tagged triangles when it has them, and the
    // derived boundary only when it has none (`grey_Thalamus_TI.msh` — 1,340,029 tets, 0 tris).
    // `tag_surfaces` takes no topology and does no geometry work beyond grouping and normals, which
    // is what keeps this off the `build_topology` path entirely.
    // A parsed view can be points and labels only (every SimNIBS electrode net is): 0 nodes, so
    // there is no surface to extract and nothing to upload. `boundary` on an empty mesh is not a
    // useful question to ask, and the points layer is what will draw this dataset.
    if (ds.nNodes > 0) {
      const payload: SurfacePayload = ds.hasTris
        ? await this.#track(
            rt.client.call(`surface:${id}`, 'surface', { handle: ds.handle, variant: 'indexed' })
          )
        : await this.#track(
            rt.client.call(`surface:${id}`, 'boundary', { handle: ds.handle, variant: 'indexed' })
          );
      if (rt.cancelled || this.#destroyed || this.#workers.get(id) !== rt)
        throw new Error('cancelled');
      this.#gpu.uploadSurface(surfaceKey(id, 'indexed'), payload);
    }
    this.#fingerprints.set(id, fingerprintFromMeta(meta));
    this.#store.addDataset(ds);
    this.#emit('datasets', [...this.#scene.datasets.values()]);
    this.#onFirstDataset();
    return ds;
  }

  /** Centre the cursor and fit the 3D camera the first time there is anything to look at. */
  #onFirstDataset(): void {
    const b = this.#store.bounds();
    const center: vec3 = [
      (b.min[0] + b.max[0]) / 2,
      (b.min[1] + b.max[1]) / 2,
      (b.min[2] + b.max[2]) / 2,
    ];
    if (this.#scene.datasets.size === 1 && this.#cancelSceneLoad === null) {
      this.#store.setView3D({
        ...this.#scene.view3d,
        camera: fitCamera(this.#scene.view3d.camera, b),
      });
      // Fit each 2D pane so the data fills it rather than sitting in a corner.
      const rect = this.#lastRects.get(this.#scene.slices[0]?.id ?? '') ?? null;
      const px = rect !== null ? Math.min(rect.width, rect.height) : 512;
      const mmPerPx = fitMmPerPx(b, px);
      this.#store.setSlices(
        this.#scene.slices.map((s) => ({ ...s, camera: { center: [0, 0], mmPerPx } }))
      );
      for (const s of this.#scene.slices) this.#viewFit.set(s.id, mmPerPx);
      if (this.#scene.compare !== undefined) {
        this.#store.setCompare(
          this.#scene.compare.map((s) => ({ ...s, camera: { center: [0, 0], mmPerPx } }))
        );
        for (const s of this.#scene.compare) this.#viewFit.set(s.id, mmPerPx);
      }
      // **Through `setCursor`, not by assignment.** Every pane's crosshair and corner annotation
      // read `scene.cursor` directly, but §8's info panel and coordinate bar are driven by the
      // `cursor` event alone — so a silent move leaves the app describing world (0,0,0) while the
      // crosshairs describe the bbox centre, and the user reads an intensity ~33 mm from the
      // crosshair they are looking at. It also refreshes the mesh probes for the new point.
      this.setCursor(center);
    }
    this.requestRender();
  }

  removeDataset(id: DatasetId): void {
    // The store re-points a dangling `activeLayerId`; leaving it dangling made `[`/`]` and `v`
    // no-ops until the user clicked another row.
    for (const dropped of this.#store.removeDataset(id)) {
      this.#layers.get(dropped.id)?.dispose();
      this.#layers.delete(dropped.id);
      this.#dropIso3d(dropped.id);
    }
    this.#gpu.dropVolume(id);
    this.#gpu.dropSurfaces(id);
    this.#fingerprints.delete(id);
    this.#volumeValues.delete(id);
    this.#sidecars.delete(id);
    this.#gpu.dropMeshTables(id);
    this.#gpu.dropTractGeometry(id);
    this.#tractSources.delete(id);
    this.#tractAttachedFields.delete(id);
    this.#derived.dropDataset(id);
    this.#cuts.releaseDataset(id);
    for (const key of [...this.#labelCentroids.keys()]) {
      if (key.startsWith(`${id}|`)) this.#labelCentroids.delete(key);
    }
    // Directed task 8: an fsaverage correspondence names four datasets and any of them may be the
    // one that just went. A stale `map` would keep answering with an index into a file that is no
    // longer open, which is exactly the "plausible but wrong" the whole feature is written against.
    this.#fsaverage.delete(id);
    this.#allVertices.delete(id);
    for (const key of [...this.#sphereMaps.keys()]) {
      if (key.split('|').includes(id)) this.#sphereMaps.delete(key);
    }
    this.#teardown(id);
    this.#emit('datasets', [...this.#scene.datasets.values()]);
    this.#emit('layers', [...this.#scene.layers]);
    this.requestRender();
  }

  /**
   * §5 rule 6: cancelling a load is terminating its worker.
   *
   * With **no load in flight this is a no-op**, deliberately. Tearing the worker down here would
   * leave the dataset in the scene with nothing behind it: `locate` probes stop answering and
   * `heapBytes` goes `undefined`, while every pane still draws it. §4.7 scopes this method to "an
   * in-flight load"; `removeDataset` is the one that closes a dataset.
   */
  cancelDataset(id: DatasetId): void {
    const rt = this.#workers.get(id);
    if (rt === undefined || rt.loadId === null) return;
    rt.cancelled = true;
    rt.client.cancel(rt.loadId);
  }

  #teardown(id: DatasetId): void {
    const rt = this.#workers.get(id);
    if (rt === undefined) return;
    rt.client.terminate();
    this.#workers.delete(id);
  }

  /** §8's status bar: `wasm_heap_bytes()` from that dataset's last `Res` (§6.5.2). */
  heapBytes(id: DatasetId): number | undefined {
    return this.#workers.get(id)?.heapBytes;
  }

  // -----------------------------------------------------------------------------------------
  // Layers
  // -----------------------------------------------------------------------------------------

  addLayer(spec: NewLayer): Layer {
    const ds = this.#store.dataset(spec.datasetId);
    if (ds === undefined) throw new Error(`no such dataset: ${spec.datasetId}`);
    const id: LayerId = `layer${this.#nextId++}`;
    const base = defaultLayerFor(id, ds as VolumeDataset | MeshDataset, spec.kind);
    // §7.4's one colour per surface, in load order (directed task 12). `defaultLayerFor` is a pure
    // function of the dataset and cannot know how many surfaces the scene already holds, so the
    // index is applied here — the only place that knows — and only when the caller did not name a
    // colour itself, so a restored scene keeps the colour it was saved with.
    const seeded =
      base.kind === 'mesh' && base.contourColor !== undefined && !('contourColor' in spec)
        ? { ...base, contourColor: surfaceContourColor(this.#surfaceLayerCount()) }
        : base.kind === 'surface' && !('contourColor' in spec) && !('solidColor' in spec)
          ? {
              ...base,
              solidColor: surfaceContourColor(this.#surfaceLayerCount()),
              contourColor: surfaceContourColor(this.#surfaceLayerCount()),
            }
          : base;
    const layer = { ...seeded, ...spec, id, datasetId: ds.id, kind: base.kind } as Layer;
    // A host may name a field without a window: open it at the field's own percentile window (§7.4.1).
    if (layer.kind === 'tracts' && ds.kind === 'tractogram' && !('scale' in spec)) {
      const field = tractFieldOf(layer, ds);
      if (field !== null) layer.scale = tractFieldScale(field.info);
    }
    // §4.6 does not serialise a `LabelTable`, so a `label` that arrives from a scene file carries
    // the user's `mode` / `outlineWidthPx` / `visibleLabels` and **no table**. The table is the one
    // part of it that is re-derived, so it is taken from the layer this dataset seeded — without
    // this, restoring an annotation's settings would replace the table with `undefined` and the
    // layer would render nothing (directed task 13, 2026-08-28).
    //
    // By **name** first (2026-09-06): a surface with two annotations attached carries two tables,
    // and the seeded layer names only the first. The seed is the fallback for a scene saved
    // before `label.name` could name anything but that first table.
    if (layer.kind === 'mesh' && layer.label !== undefined && layer.label.table === undefined) {
      const named = (ds as MeshDataset).labelTables?.[layer.label.name];
      const seeded = base.kind === 'mesh' ? base.label : undefined;
      if (named !== undefined) layer.label = { ...layer.label, table: named };
      else if (seeded === undefined) delete (layer as { label?: unknown }).label;
      else layer.label = { ...layer.label, table: seeded.table };
    }
    // The same for a surface's `annotation` (2026-09-06): by name, else the seeded table, else none.
    if (
      layer.kind === 'surface' &&
      layer.annotation !== undefined &&
      layer.annotation.table === undefined
    ) {
      const named = (ds as MeshDataset).labelTables?.[layer.annotation.name];
      const seeded = base.kind === 'surface' ? base.annotation : undefined;
      if (named !== undefined) layer.annotation = { ...layer.annotation, table: named };
      else if (seeded === undefined) {
        delete (layer as { annotation?: unknown }).annotation;
        if (layer.colorMode === 'annotation') layer.colorMode = 'solid';
      } else layer.annotation = { ...layer.annotation, table: seeded.table };
    }
    this.#store.addLayer(layer);
    this.#syncLabelNames(layer);
    // The runtime is what makes the layer's kind mean anything (`layers/registry.ts`).
    this.#layers.set(id, createLayerRuntime(layer, ds, this.#layerContext));
    this.#reconcileIso3d(layer);
    this.#emit('layers', [...this.#scene.layers]);
    this.requestRender();
    return layer;
  }

  /**
   * How many **surface** layers the scene already holds — the palette index of the next one.
   *
   * A layer counts when it carries a `contourColor`, which `scene/defaults.ts` gives to exactly the
   * triangle-only meshes. Counting layers rather than datasets is deliberate: two layers over one
   * `lh.pial.gii` are two outlines a user has to tell apart, and giving them one colour would
   * defeat the point.
   */
  #surfaceLayerCount(): number {
    return this.#scene.layers.filter(
      (l) => l.kind === 'surface' || (l.kind === 'mesh' && l.contourColor !== undefined)
    ).length;
  }

  removeLayer(id: LayerId): void {
    this.#store.removeLayer(id);
    const rt = this.#layers.get(id);
    rt?.dispose();
    // A standalone isosurface keeps its last level in the `GpuStore` (`layers/iso.ts`).
    if (rt?.kind === 'iso') this.#gpu.dropSurfacesWithPrefix(`${isoKeyPrefix(rt.datasetId, id)}|`);
    this.#layers.delete(id);
    this.#dropIso3d(id);
    this.#derived.dropLayer(id);
    // §13: the tool's layer just went. Disarming here rather than leaving a tool pointed at
    // nothing is what keeps "armed" and "there is something to edit" the same statement.
    if (this.#pointTool?.layerId === id) this.#disarmPointTool('layer');
    this.#emit('layers', [...this.#scene.layers]);
    this.#reconcilePointSelection();
    this.requestRender();
  }

  updateLayer<T extends Layer>(id: LayerId, patch: Partial<T>): void {
    const next = this.#store.updateLayer(id, patch);
    if (next !== undefined) this.#syncLabelNames(next);
    if (next !== undefined) this.#layers.get(id)?.applyPatch(next);
    if (next !== undefined) this.#reconcileIso3d(next);
    this.#emit('layers', [...this.#scene.layers]);
    // §13: a replaced `points` array is the ordinary case for a point-editing tool — every drag
    // move is one — so the selection is re-found by id here, or cleared. See
    // `#reconcilePointSelection`.
    this.#reconcilePointSelection();
    this.requestRender();
  }

  /** §7.6: `VolumeLayer.labelNames` over the dataset's assumed table. A lookup file is never touched. */
  #syncLabelNames(layer: Layer): void {
    if (layer.kind !== 'volume') return;
    const ds = this.#scene.datasets.get(layer.datasetId);
    if (ds?.kind !== 'volume' || ds.assumedLabelTable === undefined) return;
    if (ds.labelTable !== undefined && ds.labelTable !== ds.assumedLabelTable) return;
    const wanted = layer.labelNames === 'numbers' ? undefined : ds.assumedLabelTable;
    if (ds.labelTable === wanted) return;
    ds.labelTable = wanted;
    this.#emit('datasets', [...this.#scene.datasets.values()]);
  }

  reorderLayers(order: LayerId[]): void {
    this.#store.reorderLayers(order);
    this.#emit('layers', [...this.#scene.layers]);
    this.requestRender();
  }

  setActiveLayer(id: LayerId | null): void {
    this.#store.setActiveLayer(id);
    this.#emit('layers', [...this.#scene.layers]);
    this.requestRender();
  }

  /**
   * R5's region selection on a mesh layer: which tissue tags and which `.annot` / `.label.gii`
   * labels are highlighted (§7.4's edges for a tag, a screen-space boundary band for a label).
   *
   * **Engine state, not scene state.** The frozen §4.4 `MeshLayer` has nowhere to put a selection
   * and R5's "selection persists through scene save/load" needs a `ViewSpec` field that does not
   * exist; that is filed with W-WASM. Until it lands a selection is per-session, and this method is
   * the only way to set one.
   */
  setMeshEmphasis(layerId: LayerId, emphasis: MeshEmphasis): void {
    this.#meshRuntime(layerId)?.setEmphasis(emphasis);
  }

  /**
   * The mesh runtime behind a layer id: a mesh layer's own, or the one a surface layer wraps
   * (`layers/surface.ts`, 2026-09-06). Every mesh-side accessor below resolves through here, so a
   * surface answers the colour bar, the loading state and the clip cut exactly as a mesh does.
   */
  #meshRuntime(layerId: LayerId): MeshLayerRuntime | null {
    const rt = this.#layers.get(layerId);
    if (rt instanceof MeshLayerRuntime) return rt;
    if (rt instanceof SurfaceLayerRuntime) return rt.mesh;
    return null;
  }

  /** What that mesh layer's §8 colour bar is made of, or `null` when it is not scalar-coloured. */
  meshColorbarScale(layerId: LayerId): MeshScaleInfo | null {
    return this.#meshRuntime(layerId)?.colorbarScale() ?? null;
  }

  /**
   * §7.4's three async switches, as the progress state §8 asks for: `true` while the geometry
   * variant or the field/label table this layer needs has been asked for and has not landed.
   */
  meshLayerLoading(layerId: LayerId): boolean {
    return this.#meshRuntime(layerId)?.loading ?? false;
  }

  /**
   * §7.4's clip cut for one mesh layer, **copied** out of the manager's arena.
   *
   * §11's *cap diagonal* test is the reason this exists: it has to name a specific 2-2-split quad —
   * two triangles with `edgeMask` `0b101` and `0b011` sharing the diagonal the mask suppresses — and
   * assert that the pixel on that diagonal is *not* the edge colour. That needs the same
   * `Cut.edge_mask` the shader read, not a re-derivation, or the test is only checking itself.
   *
   * The arrays are copies because a {@link CutSnapshot}'s are views into a per-key arena that the
   * next cut overwrites (`compute/cut-manager.ts`), and a test holds them across further requests.
   */
  meshCut(layerId: LayerId): {
    generation: number;
    vertexCount: number;
    triangleCount: number;
    planes: { normal: vec3; offset: number }[];
    planeRanges: { plane: number; firstVertex: number; vertexCount: number }[];
    positions: Float32Array;
    tag: Int32Array;
    ownerTet: Uint32Array;
    edgeMask: Uint8Array;
    capBytes: number;
  } | null {
    const rt = this.#meshRuntime(layerId);
    if (rt === null) return null;
    const snap = this.#cuts.getCut(rt.datasetId, CUT_KEY_3D_CLIP);
    if (snap === null) return null;
    return {
      generation: snap.generation,
      vertexCount: snap.vertexCount,
      triangleCount: snap.triangleCount,
      planes: snap.planes.map((p) => ({
        normal: [p.normal[0], p.normal[1], p.normal[2]] as vec3,
        offset: p.offset,
      })),
      planeRanges: snap.planeRanges.map((r) => ({
        plane: r.plane,
        firstVertex: r.firstVertex,
        vertexCount: r.vertexCount,
      })),
      positions: snap.positions.slice(),
      tag: snap.tag.slice(),
      ownerTet: snap.ownerTet.slice(),
      edgeMask: snap.edgeMask.slice(),
      capBytes: this.#gpu.caps(capKey(layerId))?.bytes ?? 0,
    };
  }

  /**
   * The isolation in force on one mesh layer (§6.5.2's `{ maskId, visibleTets, generation }`).
   *
   * `visibleTets` is what §11's real-data isolation test cross-checks against a numpy count, and
   * §8's region panel shows beside the criteria.
   */
  meshIsolation(
    layerId: LayerId
  ): { maskId: number; visibleTets: number; generation: number } | null {
    const rt = this.#meshRuntime(layerId);
    if (rt === null) return null;
    const state = rt.isolation;
    return state === null
      ? null
      : { maskId: state.maskId, visibleTets: state.visibleTets, generation: state.generation };
  }

  /**
   * §7.4's **active** clip planes of one mesh layer — the gizmo hook.
   *
   * E-SCENE draws the cut-plane gizmo (`overlay/gizmo.ts`, in the overlay pass with every clip
   * distance disabled) and writes a drag back through `updateLayer(id, { clip })`. What it needs
   * from here is which planes are live and **in what order**, because "plane *i*" has to mean one
   * thing in four places: the shader's `uClipPlanes[i]`, the `CLIP_DISTANCE(i)` enable set, §7.4's
   * cap rule, and `CutSnapshot.planeRanges[].plane`. `index` is the position in
   * `MeshLayer.clip.planes` — the array a patch edits — while the row's position in this list is
   * the `i` those four share; a disabled plane occupies the first and not the second.
   *
   * Reading `scene` directly would give the unfiltered array and the two indices would diverge the
   * moment a plane is disabled, which is exactly the bug that exempts the wrong plane from its own
   * cap.
   */
  meshClipPlanes(layerId: LayerId): { index: number; plane: { normal: vec3; offset: number } }[] {
    const found = this.#scene.layers.find((l) => l.id === layerId);
    const layer = found === undefined ? null : meshView(found);
    if (layer === null) return [];
    const out: { index: number; plane: { normal: vec3; offset: number } }[] = [];
    for (const [index, cp] of layer.clip.planes.entries()) {
      if (!cp.enabled) continue;
      out.push({
        index,
        plane: {
          normal: [cp.plane.normal[0], cp.plane.normal[1], cp.plane.normal[2]] as vec3,
          offset: cp.plane.offset,
        },
      });
      if (out.length === MAX_CLIP_PLANES) break;
    }
    return out;
  }

  /** The runtimes in **layer order** (bottom → top, §4.4), which is the order everything consumes. */
  #runtimesInOrder(): LayerRuntime[] {
    const out: LayerRuntime[] = [];
    for (const layer of this.#scene.layers) {
      const rt = this.#layers.get(layer.id);
      if (rt !== undefined) out.push(rt);
      // A volume layer's own 3D surfaces sit directly above it, so §7.2's passes take them in the
      // same bottom→top order everything else consumes and a surface never sorts under its volume.
      const owned = this.#iso3d.get(layer.id);
      if (owned !== undefined) for (const iso of owned.values()) out.push(iso);
    }
    return out;
  }

  /**
   * Bring one volume layer's derived surfaces in line with what it now says (§4.4's `iso3d`).
   *
   * Called from `addLayer` and from every `updateLayer`, because *every* field the derivation reads
   * is one an editor can patch: `visible`, `volumeIndex`, `visibleLabels`, `selectedLabels`,
   * `labelColors`, and `iso3d` itself. Runtimes are keyed by the derived layer id, so an unchanged
   * surface keeps its runtime — and with it its `GpuStore` entry, which is what stops a region-panel
   * click from rebuilding ten tissues' marching cubes.
   */
  #reconcileIso3d(layer: Layer): void {
    if (layer.kind !== 'volume') return;
    const ds = this.#store.dataset(layer.datasetId);
    if (ds === undefined || ds.kind !== 'volume') {
      this.#dropIso3d(layer.id);
      return;
    }
    const wanted = derivedIsoLayers(layer, ds);
    let owned = this.#iso3d.get(layer.id);
    if (wanted.length === 0) {
      this.#dropIso3d(layer.id);
      return;
    }
    if (owned === undefined) {
      owned = new Map<LayerId, Iso3dLayerRuntime>();
      this.#iso3d.set(layer.id, owned);
    }
    const keep = new Set<LayerId>();
    for (const derived of wanted) {
      keep.add(derived.id);
      const existing = owned.get(derived.id);
      if (existing === undefined) {
        owned.set(
          derived.id,
          createIso3dRuntime(derived, ds, this.#layerContext, this.#iso3dChanged)
        );
      } else {
        existing.applyPatch(derived);
      }
    }
    for (const [id, rt] of [...owned]) {
      if (keep.has(id)) continue;
      rt.dispose();
      owned.delete(id);
    }
  }

  /** §7.2's `DrawInput.ownedRuntimes`: each volume layer's derived 3D surfaces, in derivation order. */
  #ownedRuntimes(): ReadonlyMap<LayerId, readonly LayerRuntime[]> {
    const out = new Map<LayerId, readonly LayerRuntime[]>();
    for (const [id, owned] of this.#iso3d) out.set(id, [...owned.values()]);
    return out;
  }

  /** Drop every surface a volume layer owned — it was removed, or its dataset was. */
  #dropIso3d(layerId: LayerId): void {
    const owned = this.#iso3d.get(layerId);
    if (owned === undefined) return;
    for (const rt of owned.values()) {
      rt.dispose();
      // Every level it kept, including a hidden region's (kept so showing it again is not a
      // rebuild). Derived ids are `${layerId}#iso3d…` (`iso3dLayerId`), so this prefix is exact.
      this.#gpu.dropSurfacesWithPrefix(`${isoKeyPrefix(rt.datasetId, layerId)}#`);
    }
    this.#iso3d.delete(layerId);
  }

  /**
   * A derived surface started or finished building.
   *
   * It reaches §8 as a `layers` event because that is the one the app's `syncLayers` already
   * listens to and the one {@link TetravoxEngine.iso3dStatus} is read from — a new event kind for a
   * progress bar would be a frozen-facade change for nothing.
   */
  readonly #iso3dChanged = (): void => {
    this.#emit('layers', [...this.#scene.layers]);
  };

  /**
   * §8's load-card progress for a volume layer's 3D surface: how many of its surfaces are still
   * being built, out of how many it owns.
   *
   * `{ pending: 0, total: 0 }` for a layer with no `iso3d`, so a caller needs no null check to ask.
   */
  iso3dStatus(layerId: LayerId): Iso3dStatus {
    const owned = this.#iso3d.get(layerId);
    if (owned === undefined) return { pending: 0, total: 0 };
    let pending = 0;
    let reduction = 1;
    let refused: string | undefined;
    for (const rt of owned.values()) {
      if (rt.loading) pending += 1;
      reduction = Math.max(reduction, rt.reduction);
      refused ??= rt.refusal ?? undefined;
    }
    return {
      pending,
      total: owned.size,
      ...(reduction > 1 ? { reduction } : {}),
      ...(refused !== undefined ? { refused } : {}),
    };
  }

  // -----------------------------------------------------------------------------------------
  // Cursor, views
  // -----------------------------------------------------------------------------------------

  setCursor(world: vec3): void {
    this.#store.setCursor(world);
    // The memo describes the point the cursor just left; keeping it would let §8's `Cursor` block
    // report the previous click's tissue at the new coordinates.
    this.#cursorRows.clear();
    this.#emit('cursor', world);
    // Anything asynchronous a probe row needs — §6.3's `locate_point` for a mesh layer — is refreshed
    // here, latest-wins on each runtime's own key (§5 rule 6).
    for (const rt of this.#runtimesInOrder()) rt.refreshProbe(world);
    this.requestRender();
  }

  /**
   * §7.5: `cursor += normal · step · k`, then **snap the along-normal component to the nearest voxel
   * plane** of the stepped layer — otherwise repeated steps drift.
   *
   * "Along-normal component", read literally. Phase 1 rounded **all three** voxel indices, which
   * dragged the cursor to the nearest voxel *centre* sideways as well: after a click at an arbitrary
   * in-plane point, one wheel notch on `vol_asym.nii` moved the cursor 0.5 mm across the plane as
   * well as 1 mm along it, and §7.5's "moves the cursor by `step_mm`" was simply false. The snap now
   * solves for the distance **along the normal** that puts the stepping voxel index on an integer,
   * which leaves the in-plane position untouched and is correct for an oblique plane too.
   */
  stepCursor(viewId: ViewId, steps: number): void {
    const view = this.#store.view(viewId);
    if (view === undefined || !isSliceView(view)) return;
    this.#setPaneCursor(
      view,
      this.#alongBy(view.normal, steps, paneCursor(view, this.#scene.cursor))
    );
  }

  /**
   * §4.5 (2026-12-12): a point chosen *in* a pane — click, wheel, arrows, plane-from-3-points — moves
   * that pane's own point when it is unlinked, and the shared cursor otherwise.
   */
  #setPaneCursor(view: SliceView, world: vec3): void {
    if (view.cursor === undefined) {
      this.setCursor(world);
      return;
    }
    this.setView(view.id, { cursor: world });
    for (const rt of this.#runtimesInOrder()) rt.refreshProbe(world);
  }

  /**
   * §7.5's "**arrows nudge the cursor**" — ±1 step **in the view plane**, along the pane's `right`
   * and `up` (P2-09, and the one `api.ts` carve-out from the shared-file rule).
   *
   * §7.5 lists the arrows and PgUp/PgDn as two different bindings and Phase 1 gave both to
   * `stepCursor`, so all four arrows walked the cursor along the plane **normal**: pressing → in the
   * axial pane changed the axial slice instead of moving the crosshair right, and the in-plane nudge
   * §7.5 names existed nowhere. It cannot live in the app — §8 forbids logic in React, and the basis
   * is `sliceBasis(view, radiological)`, engine geometry the app has no business recomputing — so it
   * is an `Engine` member, which is why this is the one frozen-file change E-SCENE owns.
   *
   * The basis is the **radiological-aware** one, the same `paneToWorld` uses: pressing → moves the
   * crosshair toward screen-right in either convention, and a one-step nudge lands exactly where a
   * one-`step_mm` drag to the right lands. Each axis takes its own `step_mm` (§7.5's rule applied to
   * `right` and `up` rather than to the normal), and each is snapped along its own direction, so 100
   * nudges out and 100 back return to the starting point exactly — including on a rotated affine,
   * where the effective step is the voxel-plane spacing along that direction rather than `step_mm`.
   *
   * A diagonal nudge snaps **sequentially**, `right` then `up`. On an axis-aligned volume the two are
   * independent and the order does not matter; on a rotated one the second snap perturbs the first
   * axis's index slightly, which is why the anti-drift property is stated and tested per axis — the
   * form §7.5 and §11 both state it in.
   */
  nudgeCursor(viewId: ViewId, dx: number, dy: number): void {
    const view = this.#store.view(viewId);
    if (view === undefined || !isSliceView(view)) return;
    const { right, up } = sliceBasis(view, this.#scene.radiological);
    const from = paneCursor(view, this.#scene.cursor);
    let next = from;
    if (dx !== 0) next = this.#alongBy(right, dx, next);
    if (dy !== 0) next = this.#alongBy(up, dy, next);
    if (next === from) return;
    this.#setPaneCursor(view, next);
  }

  /**
   * `world + dir · step_mm · steps`, snapped back onto the voxel grid along `dir`.
   *
   * §7.5's slice step and P2-09's in-plane nudge are the same operation in two directions, and the
   * anti-drift snap is what makes repeated steps exact — see `view/geometry.ts`'s `snapAlong`. With
   * no volume in the scene `stepMm` falls back to 1 mm (R4) and there is nothing to snap to.
   */
  #alongBy(dir: vec3, steps: number, from: vec3): vec3 {
    const top = this.#store.topVolume();
    const step = stepMm(dir, top?.ds.affine ?? null, top?.ds.spacing ?? null, this.#store.bounds());
    const moved: vec3 = [
      from[0] + dir[0] * step * steps,
      from[1] + dir[1] * step * steps,
      from[2] + dir[2] * step * steps,
    ];
    return top !== undefined ? snapAlong(top.ds, moved, dir) : moved;
  }

  setLayout(layout: { kind: Scene['layout']['kind']; cells: ViewId[] }): void {
    if (layout.kind === 'compare') this.#ensureComparePanes(layout.cells);
    this.#store.setLayout(layout);
    this.requestRender();
  }

  /**
   * §4.5: a `'compare'` pane is created the first time a layout names it — the first cell sagittal,
   * the second coronal — with the camera of the canonical pane of that mode, so it opens framed.
   */
  #ensureComparePanes(cells: ViewId[]): void {
    const created: SliceView[] = [];
    cells.forEach((id, i) => {
      if (this.#store.view(id) !== undefined) return;
      const mode: SliceMode = i % 2 === 0 ? 'sagittal' : 'coronal';
      const twin = this.#scene.slices.find((s) => s.mode === mode);
      created.push({ ...defaultSliceView(id, mode), ...(twin && { camera: twin.camera }) });
      const fit = twin && this.#viewFit.get(twin.id);
      if (fit !== undefined) this.#viewFit.set(id, fit);
    });
    if (created.length > 0) this.#store.setCompare([...(this.#scene.compare ?? []), ...created]);
  }

  /** P2-03: a view's own camera or plane changes that pane and no other. */
  setView(id: ViewId, patch: Partial<SliceView> | Partial<View3D>): void {
    this.#store.setView(id, patch);
    if (id !== VIEW3D_ID && 'cursor' in patch && this.#store.view(id) !== undefined) {
      this.#emit('paneCursor', { viewId: id, world: patch.cursor ?? null });
    }
    // A camera placed **programmatically** — a spec, a §4.6 scene restore, the app — is the
    // reference the corner `ZOOM` readout measures from: the readout is for a *gesture* off a
    // known place (`zoomViewAt`, `zoomView`), and `resetView` returns to it. Without this the
    // reference was whatever `#onFirstDataset` computed, which depends on whether a frame had
    // rendered (and filled `#lastRects`) before the dataset landed — a race, and one CI lost
    // (2026-08-29): the same scene printed `ZOOM 2.50X` on one machine and nothing on another.
    if (id !== VIEW3D_ID) {
      const camera = (patch as Partial<SliceView>).camera;
      if (camera !== undefined && Number.isFinite(camera.mmPerPx) && camera.mmPerPx > 0) {
        this.#viewFit.set(id, camera.mmPerPx);
      }
    }
    this.requestRender(id);
  }

  /**
   * A **gesture's** camera move — pan, zoom, orbit, dolly. The store write and the repaint of
   * `setView`, without its reference update: a gesture is exactly what the `ZOOM` readout
   * measures *from* the reference, so it must not move it.
   */
  #moveCamera(id: ViewId, patch: Partial<SliceView> | Partial<View3D>): void {
    this.#store.setView(id, patch);
    this.requestRender(id);
  }

  setRadiological(on: boolean): void {
    this.#store.setRadiological(on);
    this.requestRender();
  }

  /** §7.5 `r`. Not in the frozen §4.7 facade; the app duck-types it (see `engine/commands.ts`). */
  resetView(viewId: ViewId): void {
    const b = this.#store.bounds();
    if (viewId === VIEW3D_ID) {
      this.#store.setView3D({
        ...this.#scene.view3d,
        camera: fitCamera(this.#scene.view3d.camera, b),
      });
    } else {
      const rect = this.#lastRects.get(viewId);
      const px = rect !== undefined ? Math.min(rect.width, rect.height) : 512;
      const mmPerPx = fitMmPerPx(b, px);
      this.#store.setView(viewId, { camera: { center: [0, 0], mmPerPx } });
      this.#viewFit.set(viewId, mmPerPx);
    }
    this.requestRender();
  }

  /** §7.5 `1..6`. */
  cameraPreset(viewId: ViewId, preset: number | string): void {
    const table: Record<string, number> = { A: 1, P: 2, L: 3, R: 4, S: 5, I: 6 };
    const index = typeof preset === 'number' ? preset : (table[preset.toUpperCase()] ?? 1);
    if (viewId !== VIEW3D_ID) return;
    this.#store.setView3D({
      ...this.#scene.view3d,
      camera: { ...this.#scene.view3d.camera, rotation: presetRotation(index) },
    });
    this.requestRender();
  }

  /** §7.5 `c` and the §4.5 `Annotations` block. */
  setAnnotations(patch: Partial<Annotations>): void {
    this.#store.setAnnotations(patch);
    this.requestRender();
  }

  /**
   * §8's theme, as far as the chrome the engine draws is concerned (directed task 9, 2026-08-28).
   *
   * `setAnnotations` says *which* chrome is drawn; this says what colour it is drawn in. Both are
   * needed for a theme switch to be honest: the app can retokenise every panel in CSS and the
   * orientation letters would still be near-white with a black halo over a white pane.
   *
   * A patch, like `setAnnotations`: an embedder that only wants the halo inverted sends the halo.
   * `background` is forwarded to `Scene.background` — the one theme field the scene owns, because
   * §4.6 serialises it — and is simply left out by an embedder whose viewport does not follow the
   * theme. The app leaves it out by default: imaging convention keeps the panes dark in both themes.
   */
  setTheme(patch: Partial<OverlayTheme>): void {
    this.#theme = resolveOverlayTheme(patch, this.#theme);
    if (patch.background !== undefined) this.#store.setBackground(this.#theme.background);
    this.requestRender();
  }

  // -----------------------------------------------------------------------------------------
  // R5 — region select / mute / recolour (E-SLICE, Phase 2)
  //
  // All four of R5's per-region edits are now frozen `VolumeLayer` fields and travel through
  // `updateLayer` like any other patch: `visibleLabels`, `labelOpacity`, and — added by the Phase-2
  // integrator from E-SLICE's, A-PROPS's and E-SCENE's identical filings — `labelColors` and
  // `selectedLabels` (§4.4, `docs/DECISIONS.md` 2026-08-27). That is what makes R5's "edits persist
  // in the scene" true (§4.6 serialises layers and does **not** serialise a `LabelTable`) and what
  // lets §8's panel drive all of it "from the `Engine` API alone".
  //
  // The two convenience members below stay because they are what a spec can call in one line; both
  // are `updateLayer` underneath, and neither is on the frozen `Engine` — an app reaches for
  // `updateLayer`.
  // -----------------------------------------------------------------------------------------

  /**
   * R5's colour swatch: override one label's colour on this layer.
   *
   * `color: null` **clears** the override, which is the per-row Reset — the dataset's `LabelTable`
   * still holds the file's own colour underneath, untouched, so there is something to reset to.
   *
   * Returns `false` when the layer is not a label volume, so a panel can tell "not applicable" from
   * "done". An id the atlas does not name is still accepted: `labelIds` is per 4D frame, and
   * refusing here would make the answer depend on which frame is on screen.
   */
  setLabelColor(layerId: LayerId, labelId: number, color: vec4 | null): boolean {
    const rt = this.#layers.get(layerId);
    if (!(rt instanceof VolumeLayerRuntime)) return false;
    const ds = this.#store.dataset(rt.datasetId);
    if (ds === undefined || ds.kind !== 'volume' || !ds.isLabel) return false;
    const next = { ...(rt.layer.labelColors ?? {}) };
    if (color === null) delete next[labelId];
    else next[labelId] = color;
    this.updateLayer<VolumeLayer>(layerId, {
      labelColors: Object.keys(next).length === 0 ? undefined : next,
    });
    return true;
  }

  /** R5's selection: these labels get the emphasis rim in every pane this layer draws in. */
  setSelectedLabels(layerId: LayerId, labelIds: readonly number[]): void {
    const rt = this.#layers.get(layerId);
    if (!(rt instanceof VolumeLayerRuntime)) return;
    this.updateLayer<VolumeLayer>(layerId, { selectedLabels: [...labelIds] });
  }

  /** What {@link setSelectedLabels} last set, so a panel can round-trip its own state. */
  selectedLabels(layerId: LayerId): Uint32Array {
    const rt = this.#layers.get(layerId);
    return rt instanceof VolumeLayerRuntime ? rt.selectedLabels : new Uint32Array(0);
  }

  /**
   * §4.7's `labelCentroids`: every label of a label-volume layer, with its voxel count and world
   * centroid (§6.5.2's op).
   *
   * Cached per `(datasetId, volumeIndex)` — the op is one pass over the volume and a label map does
   * not change under a layer — and shared by every layer drawing that atlas, which is the point of
   * keying it on the dataset rather than on the layer that asked.
   */
  async labelCentroids(layerId: LayerId): Promise<LabelCentroid[]> {
    const rt = this.#layers.get(layerId);
    if (!(rt instanceof VolumeLayerRuntime)) return [];
    const ds = this.#store.dataset(rt.datasetId);
    if (ds === undefined || ds.kind !== 'volume' || !ds.isLabel) return [];
    const volumeIndex = rt.layer.volumeIndex;
    const cacheKey = `${ds.id}|${volumeIndex}`;
    const cached = this.#labelCentroids.get(cacheKey);
    if (cached !== undefined) return cached;
    const client = this.#workers.get(ds.id)?.client;
    if (client === undefined) return [];
    const pending = this.#track(
      client
        .labelCentroids(`labelCentroids:${cacheKey}`, { handle: ds.handle, volumeIndex })
        .then((res) =>
          // The op answers in **voxel** coordinates; §4.1 converts once, and this is that once.
          res.centroids.map((c) => ({
            id: c.id,
            count: c.count,
            centroid: transformPoint(ds.affine, c.centroid) as vec3,
          }))
        )
    );
    this.#labelCentroids.set(cacheKey, pending);
    try {
      return await pending;
    } catch {
      // A terminated worker (§5 rule 1) is not an error here; the panel keeps showing `—`.
      this.#labelCentroids.delete(cacheKey);
      return [];
    }
  }

  /**
   * The `Stats` of the 4D frame a layer currently displays (§8's colour bar and histogram).
   *
   * `VolumeDataset.stats` is volume 0's by contract (§6.5.1); at index k it is the wrong
   * distribution, and P2-05 is exactly the bug of not having anywhere else to ask.
   */
  /**
   * **Test-only** (§11): the glyph instances the next frame would draw, as numbers.
   *
   * `derived/glyph-readback.ts` explains why this exists — everything a glyph *is* happens in the
   * vertex shader, so a golden PNG can only say that arrows appeared, not that they point where the
   * field does. Returns `null` until {@link Engine.retainGlyphSources} has been on for long enough
   * that the ops behind the draw have landed.
   */
  glyphInstances(layerId: LayerId): GlyphInstance[] | null {
    const layer = this.#scene.layers.find((l) => l.id === layerId);
    if (layer === undefined || layer.kind !== 'mesh') return null;
    const ds = this.#scene.datasets.get(layer.datasetId);
    if (ds === undefined || ds.kind !== 'mesh') return null;
    return readGlyphInstances(this.#derived, layer, ds);
  }

  /** **Test-only**: keep the arrays behind the glyph tables so {@link Engine.glyphInstances} can. */
  retainGlyphSources(on: boolean): void {
    this.#derived.retainGlyphSources(on);
  }

  layerStats(layerId: LayerId): Stats | undefined {
    const rt = this.#layers.get(layerId);
    return rt instanceof VolumeLayerRuntime ? rt.stats : undefined;
  }

  // -----------------------------------------------------------------------------------------
  // Picking and probing
  // -----------------------------------------------------------------------------------------

  pick(viewId: ViewId, px: number, py: number): PickResult | null {
    const view = this.#store.view(viewId);
    const rect = this.#lastRects.get(viewId);
    const viewProj = this.#lastViewProj.get(viewId);
    if (view === undefined || rect === undefined || viewProj === undefined) return null;
    // §7.2.3 wants the *pick* geometry to be de-indexed; the 3D mesh path needs that variant, which
    // is requested lazily and is a no-op if it has not landed yet.
    for (const rt of this.#runtimesInOrder()) rt.ensurePickGeometry(view);
    const dpr = this.#dpr();
    const localX = px * dpr;
    const localY = rect.height - py * dpr;
    // The **rendered** view, so §7.2.3's "reproduces every discard of the main pass" also covers
    // where the pane's geometry actually is (R3's anchor).
    const drawn = this.#rendered(view, planeAnchor(this.#store.bounds()));
    const hit = this.#renderer.pick(drawn, rect, viewProj, this.#drawInput(), localX, localY);
    this.#emit('pick', hit);
    // The pick pass scribbles on the default framebuffer's binding and viewport; the next frame
    // must repaint.
    this.requestRender();
    return hit;
  }

  /**
   * §7.4's contour pick (directed task 12): which surface layer's 2D contour is under this pixel.
   *
   * **A CPU nearest-segment test, not the pick pass.** §7.2.3's pass draws mesh triangles and slice
   * quads into an id buffer; a contour is neither — it is an instanced screen-space quad in the
   * *derived* pass, and adding it to the pick pass would mean a second expansion program whose only
   * job is to be 1.5 px wide in a buffer nobody looks at. The segments the frame drew are already
   * in `derived/store.ts`, addressed by the same `(layer, pane)` key, and the arithmetic that put
   * them on screen is `overlay/contours.ts` — a pure function with its own unit tests. So the honest
   * implementation is to run that arithmetic backwards over a few thousand segments, which is what
   * this does.
   *
   * `null` for a 3D pane, for a pane that has not drawn, and for a click that is not within
   * `CONTOUR_PICK_PX` of any contour. Ties go to the **nearest**, and then to the layer drawn last
   * — the one whose line is on top is the one the click landed on.
   */
  contourAtScreen(viewId: ViewId, px: number, py: number): LayerId | null {
    const view = this.#store.view(viewId);
    const rect = this.#lastRects.get(viewId);
    const viewProj = this.#lastViewProj.get(viewId);
    if (view === undefined || rect === undefined || viewProj === undefined) return null;
    if (!isSliceView(view)) return null;
    const dpr = this.#dpr();
    // Pane pixels with the origin at the centre and **y up** — what `(clip.xy / clip.w) · 0.5 ·
    // viewport` produces, and therefore the space `segmentDistanceSqPx` measures in.
    const x = px * dpr - rect.width / 2;
    const y = rect.height / 2 - py * dpr;
    const viewport: [number, number] = [rect.width, rect.height];
    // The pass scales `contourWidthPx` by `DrawInput.uiScale` (§7.0.5), so the pick radius has to
    // read the same number, from the same expression, or a HiDPI line would be hit-tested at CSS width.
    const scale = Math.max(1, Math.round(dpr));
    let best: { id: LayerId; d2: number } | null = null;
    for (const scene of this.#scene.layers) {
      const layer = meshView(scene);
      if (layer === null || !layer.contoursIn2D || !visibleIn(scene, view)) continue;
      if (!layer.pickable) continue;
      const ds = this.#scene.datasets.get(layer.datasetId);
      if (ds === undefined || ds.kind !== 'mesh') continue;
      const segments = this.#derived.paneContourSegments(layer.id, viewId);
      if (segments === null) continue;
      // The same `uViewProj · uModel` the contour program uses, composed once per layer.
      const mvp = multiply4(viewProj, ds.transform);
      const d2 = nearestContourDistanceSqPx(segments, mvp, viewport, x, y);
      const radius = Math.max(CONTOUR_PICK_PX, (layer.contourWidthPx * scale) / 2);
      if (d2 > radius * radius) continue;
      if (best === null || d2 <= best.d2) best = { id: layer.id, d2 };
    }
    return best?.id ?? null;
  }

  setCursorFromPick(viewId: ViewId, px: number, py: number): boolean {
    const hit = this.pick(viewId, px, py);
    if (hit === null) return false;
    if (hit.elementKind === 'streamline') {
      this.#layers.get(hit.layerId)?.notePick?.(hit.world, hit.elementId);
    }
    this.setCursor(hit.world);
    return true;
  }

  /**
   * §4.7's `probe` is **synchronous**, but a mesh probe is a worker round trip (§6.3's
   * `locate_point`). Volume rows are computed here from `VolumeDataset.data`, which §4.3 keeps on
   * the UI thread for exactly this; mesh rows come from the most recent `locate` for that world
   * point, refreshed asynchronously whenever the cursor moves. A mesh row is therefore at most one
   * round trip stale and is omitted entirely until the first result lands.
   */
  probe(world: vec3): ProbeResult {
    const atCursor = dist3(world, this.#scene.cursor) < 1e-6;
    // An isosurface has nothing to say about a point: no voxel, no element, no vertex — its runtime
    // returns a bare row, and a label volume with 24 per-vertebra isosurfaces would put 24 empty
    // "element / tag / vertex —" blocks under the cursor. Those layers are skipped here rather than
    // hidden in the panel so `rows` means the same thing to every reader of `ProbeResult`.
    const probed = this.#runtimesInOrder().filter((rt) => rt.layer.kind !== 'iso');
    const rows = probed.map((rt) => {
      const row = rt.probeRow(world);
      if (!atCursor) return row;
      // P2-04: hovering re-points each mesh layer's single `locate` key at the pointer, so the
      // cursor's own row would blank the moment the mouse moved. Remember the last row that had
      // content; `setCursor` clears it, so it can only ever describe this cursor.
      if (hasProbeContent(row)) {
        this.#cursorRows.set(row.layerId, row);
        return row;
      }
      return this.#cursorRows.get(row.layerId) ?? row;
    });
    // Directed task 8: tkr-RAS and the nonlinear MNI join the affine column that Phase 2 shipped.
    // `probeSpaces` owns which volume each is relative to (`view/coord-spaces.ts`); `#toTemplate`
    // stays as the affine fallback so a scene whose only template lives on a hidden layer still
    // answers, exactly as it did before.
    const spaces = probeSpaces(this.#scene, world);
    const mni = spaces.mni ?? this.#toTemplate(world) ?? undefined;
    return {
      world,
      rows,
      ...(mni !== undefined ? { mni } : {}),
      ...(spaces.tkr !== undefined ? { tkr: spaces.tkr, tkrVolume: spaces.tkrVolume } : {}),
      ...(spaces.mniNonlinear !== undefined ? { mniNonlinear: spaces.mniNonlinear } : {}),
    };
  }

  /**
   * §8's space selector, §4.7's `coordinateSpaces` / `toSpace` / `fromSpace` / `setTemplateSpace`
   * (directed task 8; `docs/DECISIONS.md` 2026-08-28).
   *
   * All four are thin: the policy is in `view/coord-spaces.ts` over a plain `Scene`, so the app's
   * `NoGlEngine` gives the same answers as this one without a GL context, and the unit tests assert
   * the policy without either.
   */
  coordinateSpaces(): CoordSpaceOption[] {
    return coordinateSpaceOptions(this.#scene, this.#pendingFields);
  }

  toSpace(ref: CoordSpaceRef, world: vec3): vec3 | null {
    return toCoordSpace(this.#scene, ref, world);
  }

  fromSpace(ref: CoordSpaceRef, value: vec3): vec3 | null {
    return fromCoordSpace(this.#scene, ref, value);
  }

  /**
   * §4.7's `attachFsaverage` (directed task 8). Three worker ops, composed once and cached.
   *
   * Everything that can go wrong is a `false`, not a throw: nothing about fsaverage is bundled, the
   * files are somewhere the user pointed at, and "this pair does not correspond" has to be as
   * ordinary an answer as "it does".
   */
  async attachFsaverage(
    spec: FsaverageSpec | { surfaceId: DatasetId; clear: true }
  ): Promise<boolean> {
    if ('clear' in spec) {
      this.#fsaverage.delete(spec.surfaceId);
      return false;
    }
    const surface = this.#store.dataset(spec.surfaceId);
    const subjectSphere = this.#store.dataset(spec.subjectSphereId);
    const fsavgSphere = this.#store.dataset(spec.fsavgSphereId);
    if (
      surface?.kind !== 'mesh' ||
      subjectSphere?.kind !== 'mesh' ||
      fsavgSphere?.kind !== 'mesh'
    ) {
      return false;
    }
    // The map is indexed by the SUBJECT SPHERE's node numbering, and it is read with a vertex index
    // that came off the displayed surface. Equal node counts is what makes that the same numbering;
    // checking it is the difference between "no fsaverage row" and a row pointing at a random gyrus.
    if (surface.nNodes !== subjectSphere.nNodes) return false;

    try {
      const key = `${spec.subjectSphereId}|${spec.fsavgSphereId}`;
      let map = this.#sphereMaps.get(key);
      if (map === undefined) {
        const target = await this.#verticesOf(spec.fsavgSphereId);
        if (target === null) return false;
        const client = this.#workers.get(spec.subjectSphereId)?.client;
        if (client === undefined) return false;
        const res = await this.#track(
          client.call(`spheremap:${key}`, 'sphereMap', {
            handle: subjectSphere.handle,
            target,
          })
        );
        map = res.map;
        this.#sphereMaps.set(key, map);
      }
      if (map.length !== surface.nNodes) return false;

      const positions =
        spec.fsavgSurfaceId === undefined
          ? undefined
          : ((await this.#verticesOf(spec.fsavgSurfaceId)) ?? undefined);
      this.#fsaverage.set(spec.surfaceId, {
        map,
        ...(positions !== undefined ? { positions } : {}),
        ...(spec.targetName !== undefined ? { targetName: spec.targetName } : {}),
      });
      this.requestRender();
      return true;
    } catch {
      return false;
    }
  }

  /** Every node coordinate of a mesh dataset, world mm, cached — `vertices` with no index list. */
  /**
   * §4.7's `attachSurfaceData` (2026-09-06): §6.5.2's `attachField` on the dataset's own worker,
   * then the additions merged into the dataset **in place** — the same object every layer runtime
   * and every `datasets` listener already holds, as `setTemplateSpace` mutates a volume. A field
   * with the name of one already there (the same file attached twice) replaces it, as the worker
   * did on its side.
   */
  async attachSurfaceData(datasetId: DatasetId, src: DatasetSource): Promise<MeshDataset> {
    const ds = this.#scene.datasets.get(datasetId);
    if (ds === undefined || ds.kind !== 'mesh')
      throw new Error(`no such mesh dataset: ${datasetId}`);
    const rt = this.#workers.get(datasetId);
    if (rt === undefined) throw new Error('dataset worker is gone');
    const name = sourceName(src);
    const res = await this.#track(
      rt.client.call(`attach:${datasetId}:${name}`, 'attachField', {
        handle: ds.handle,
        source: toLoadSource(src),
      })
    );
    const added = res.fields.map(fieldFromWire);
    const names = new Set(added.map((f) => f.name));
    ds.fields = [...ds.fields.filter((f) => f.source !== 'node' || !names.has(f.name)), ...added];
    const tables = labelTablesFromWire(res.labelTables);
    if (tables !== undefined) ds.labelTables = { ...ds.labelTables, ...tables };
    else if (ds.labelTables !== undefined) {
      // A replaced field that used to carry a table and no longer does.
      for (const n of names) delete ds.labelTables[n];
      if (Object.keys(ds.labelTables).length === 0) delete ds.labelTables;
    }
    if (src.kind === 'path') {
      const cars = this.#sidecars.get(datasetId) ?? {};
      const fields = (cars.fields ?? []).filter((p) => p !== src.path);
      this.#sidecars.set(datasetId, { ...cars, fields: [...fields, src.path] });
    }
    this.#emit('datasets', [...this.#scene.datasets.values()]);
    // Replacing an annotation must repaint unchanged slice planes with the new region field.
    this.requestRender();
    return ds;
  }

  /** §4.7's `attachLabelNames`: §6.5.2's `parseLut` on the dataset's worker, then in place. */
  async attachLabelNames(datasetId: DatasetId, src: DatasetSource): Promise<VolumeDataset> {
    const ds = this.#scene.datasets.get(datasetId);
    if (ds === undefined || ds.kind !== 'volume' || !ds.isLabel)
      throw new Error(`no such label volume: ${datasetId}`);
    const rt = this.#workers.get(datasetId);
    if (rt === undefined) throw new Error('dataset worker is gone');
    const name = sourceName(src);
    const res = await this.#track(
      rt.client.call(`names:${datasetId}:${name}`, 'parseLut', { source: toLoadSource(src) })
    );
    ds.labelTable = volumeLabelTable(res.entries);
    ds.labelTableFile = name;
    if (src.kind === 'path') {
      this.#sidecars.set(datasetId, { ...this.#sidecars.get(datasetId), lut: src.path });
    }
    this.#emit('datasets', [...this.#scene.datasets.values()]);
    this.requestRender();
    return ds;
  }

  /** §4.7's `setVolumeValues`: §6.5.2's `volumeSetValues`, then the dataset in place. */
  setVolumeValues(datasetId: DatasetId, values: TypedArray): Promise<VolumeDataset> {
    const latest: Promise<VolumeDataset> = this.#setVolumeValues(datasetId, values).catch(
      (error: unknown) => {
        const newer = this.#volumeValues.get(datasetId);
        const { code } = error as { code?: string };
        if (code === 'cancelled' && newer !== undefined && newer !== latest) return newer;
        throw error;
      }
    );
    if (this.#scene.datasets.has(datasetId)) this.#volumeValues.set(datasetId, latest);
    return latest;
  }

  async #setVolumeValues(id: DatasetId, values: TypedArray): Promise<VolumeDataset> {
    const ds = this.#store.dataset(id);
    if (ds?.kind !== 'volume') throw new Error(`no such volume: ${id}`);
    if (ds.nvols !== 1 || ds.framed === true)
      throw new Error(`${ds.name} holds ${ds.nvols} volumes; only a single one takes new values`);
    if (values.constructor !== ds.data.constructor || values.length !== ds.data.length)
      throw new Error(
        `${ds.name} takes ${ds.data.length} values as ${ds.data.constructor.name}, ` +
          `not ${values.length} as ${values.constructor.name}`
      );
    const client = this.#workers.get(id)?.client;
    if (client === undefined) throw new Error('dataset worker is gone');
    const frame = await this.#track(
      client.call(`values:${id}`, 'volumeSetValues', {
        handle: ds.handle,
        values: values.slice().buffer as ArrayBuffer,
        caps: this.#gpuCaps(),
        wantLinear: false, // as `loadVolume` asks: it gates only the label rows of §6.1's ladder
      })
    );
    if (this.#destroyed || this.#store.dataset(id) !== ds) throw new Error('cancelled');
    ds.data = typedArrayFor(ds.dtype, frame.data as ArrayBuffer);
    ds.stats = statsFromWire(frame.stats);
    ds.gpu = frame.gpu;
    if (frame.labelIds !== undefined) ds.labelIds = frame.labelIds;
    if (frame.denseIndexOf !== undefined) ds.denseIndexOf = frame.denseIndexOf;
    ds.valuesRevision = (ds.valuesRevision ?? 0) + 1;
    this.#gpu.dropVolumeFrame(`${id}|0`);
    const palette = buildLabelPalette(ds, frame.labelIds);
    this.#gpu.uploadVolume(`${id}|0`, ds, frame.gpuBytes, frame.gpu, !ds.isLabel, palette);
    this.#labelCentroids.delete(`${id}|0`);
    for (const rt of this.#layers.values()) {
      if (rt instanceof MeshLayerRuntime) rt.volumeValuesChanged(id);
      if (!(rt instanceof VolumeLayerRuntime) || rt.datasetId !== id) continue;
      rt.valuesChanged();
      // A label volume's surfaces are one per id, and the ids may have changed.
      this.#reconcileIso3d(rt.layer);
    }
    this.#emit('datasets', [...this.#scene.datasets.values()]);
    this.#onProbeLanded(this.#scene.cursor);
    this.requestRender();
    return ds;
  }

  async #verticesOf(id: DatasetId): Promise<Float32Array | null> {
    const cached = this.#allVertices.get(id);
    if (cached !== undefined) return cached;
    const ds = this.#store.dataset(id);
    const client = this.#workers.get(id)?.client;
    if (ds?.kind !== 'mesh' || client === undefined) return null;
    const res = await this.#track(client.call(`vertices:${id}`, 'vertices', { handle: ds.handle }));
    this.#allVertices.set(id, res.positions);
    return res.positions;
  }

  setTemplateSpace(datasetId: DatasetId, space: TemplateSpace | null): void {
    const ds = this.#scene.datasets.get(datasetId);
    if (ds === undefined || ds.kind !== 'volume') return;
    if (space === null) delete ds.toTemplate;
    else ds.toTemplate = space;
    // The field ids may name datasets that are still loading; remember which, so the selector can
    // say "loading" rather than "not available" for the seconds a 97 MB warp takes.
    this.#pendingFields.clear();
    for (const other of this.#scene.datasets.values()) {
      const t = other.kind === 'volume' ? other.toTemplate : undefined;
      if (t === undefined) continue;
      for (const id of [t.forwardFieldId, t.inverseFieldId]) {
        if (id !== undefined && !this.#scene.datasets.has(id)) this.#pendingFields.add(id);
      }
    }
    this.#emit('datasets', [...this.#scene.datasets.values()]);
  }

  /**
   * §4.7's `ProbeResult.mni` (P2-10) — the cursor through the scene's template transform.
   *
   * The topmost **visible** volume layer first, because that is the one every other readout in §8
   * describes (the corner slice index, the window/level target); any other volume that carries a
   * `toTemplate` second, so a hidden atlas still answers when the layer on top is a mesh field. When
   * nothing claims a template the field is absent and §8's MNI column does not appear.
   */
  #toTemplate(world: vec3): vec3 | null {
    // `hasAffine === false` means `matrix` is a placeholder identity (directed task 8): a SimNIBS
    // subject whose only registration is the warp. Applying it would report the cursor **unchanged**
    // as an MNI coordinate — a wrong number that looks exactly like a right one.
    const usable = (ds: { toTemplate?: TemplateSpace }): boolean =>
      ds.toTemplate !== undefined && ds.toTemplate.hasAffine !== false;
    const top = this.#store.topVolume();
    if (top !== undefined && usable(top.ds)) {
      return applyAffine((top.ds.toTemplate as TemplateSpace).matrix, world);
    }
    for (const ds of this.#scene.datasets.values()) {
      if (ds.kind === 'volume' && usable(ds)) {
        return applyAffine((ds.toTemplate as TemplateSpace).matrix, world);
      }
    }
    return null;
  }

  // -----------------------------------------------------------------------------------------
  // Frame pump
  // -----------------------------------------------------------------------------------------

  /**
   * Device pixels per CSS pixel, **derived from the canvas the embedder sized**.
   *
   * The engine does not resize the canvas: §8's view grid already keeps the drawing buffer the size
   * of its host in device pixels, with a `ResizeObserver`, and two owners of one backing store is a
   * bug waiting to happen — with `devicePixelRatio = 2` the engine would have multiplied
   * `clientWidth` by 2 every frame and the buffer would have run away. So the canvas's size is an
   * input here, and the ratio is read back out of it.
   */
  #dpr(): number {
    if (this.#opts.dpr !== undefined) return this.#opts.dpr;
    const cssW = this.#canvas.clientWidth;
    if (cssW > 0 && this.#canvas.width > 0) return this.#canvas.width / cssW;
    return globalThis.devicePixelRatio ?? 1;
  }

  #currentViewports(): ViewportRect[] {
    return viewports(this.#scene.layout, this.#canvas.width, this.#canvas.height);
  }

  /** Everything a frame (or a pick) needs that is not per-pane (§7.2's `DrawInput`). */
  #drawInput(): DrawInput {
    return {
      scene: this.#scene,
      store: this.#gpu,
      runtimes: this.#layers,
      ownedRuntimes: this.#ownedRuntimes(),
      canvasWidth: this.#canvas.width,
      canvasHeight: this.#canvas.height,
      activeViewId: null,
      uiScale: Math.max(1, Math.round(this.#dpr())),
      paneHeaderPx:
        this.#scene.layout.kind === 'compare' ? Math.ceil(COMPARE_HEADER_CSS_PX * this.#dpr()) : 0,
      showChrome: true,
      theme: this.#theme,
      // §7.5's oblique affordances. `null` whenever no gizmo is shown, which is the default.
      gizmo: this.gizmoSpec(),
      viewFit: this.#viewFit,
      // §7.1's capability, after `forceCaps` — which may only ever remove one — and §7.4's
      // fallback axis. A pass never reads `Capabilities` directly, so a forced removal reaches the
      // shader variant and the `CLIP_DISTANCE` enable set by the same route.
      clipDistance: this.caps.clipDistance,
      forceDiscardClip: this.#opts.forceDiscardClip === true,
      derived: { store: this.#derived },
      // Directed task 11: the half-placed measurement, so the first click is visible before the
      // second one lands. Never in `Scene` — see `DrawInput.measureDraft`.
      measureDraft: this.#measureDraft?.points ?? null,
      // §13's point editing (2026-08-30): the selection and hover rings §7.2 draws in the overlay
      // pass. `null` until something sets them, which is every frame this engine drew before today.
      pointSelection: this.#pointSelection,
      pointHot: this.#pointHot,
      markDraft:
        this.#markDraft === null
          ? null
          : { kind: this.#markDraft.kind, points: this.#markDraft.points },
      thumbnail: this.#thumbnailing,
      annotationSelection: this.#annotationSelection,
    };
  }

  /**
   * §7.2: sets a dirty bit; **never** renders synchronously.
   *
   * P2-03: with a `viewId` it sets **that pane's** bit and no other's. Phase 1 ignored the argument
   * and kept one global bit, so a 2×2 layout paid four panes for a one-pane change — an orbit in the
   * 3D cell redrew three slice panes that had not moved.
   */
  requestRender(viewId?: ViewId): void {
    if (viewId === undefined) this.#dirtyAll = true;
    else this.#dirtyViews.add(viewId);
    this.#schedule();
  }

  #schedule(): void {
    if (this.#destroyed || this.#raf !== 0) return;
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') return;
    this.#raf = raf(() => {
      this.#raf = 0;
      if (this.#dirty) this.#renderFrame();
    });
  }

  #renderFrame(): void {
    if (this.#destroyed) return;
    const gl = this.#gl;
    const rects = this.#currentViewports();
    // A resized canvas has no previous frame worth preserving: the drawing buffer was reallocated
    // and every pane's pixels went with it. Same for a layout change, which `setLayout` marks
    // scene-wide. Everything else may repaint one pane.
    const resized =
      this.#lastCanvas.width !== this.#canvas.width ||
      this.#lastCanvas.height !== this.#canvas.height;
    const all = this.#dirtyAll || resized;
    const dirty = this.#dirtyViews;
    this.#lastCanvas = { width: this.#canvas.width, height: this.#canvas.height };
    this.#dirtyAll = false;
    this.#dirtyViews = new Set();

    const t0 = performance.now();
    this.#timer.begin();

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (all) {
      // The one clear that covers pixels no pane owns. Skipped for a per-pane repaint, or it would
      // erase the three panes this frame is not drawing.
      gl.disable(gl.SCISSOR_TEST);
      const bg = this.#scene.background;
      gl.clearColor(bg[0], bg[1], bg[2], bg[3]);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    }

    const input = this.#drawInput();
    const anchor = planeAnchor(this.#store.bounds());
    this.#lastRects.clear();
    for (const rect of rects) {
      const view = this.#store.view(rect.viewId);
      if (view === undefined) continue;
      // Rectangles are geometry, not paint: they are refreshed for every pane so a pick or a
      // pointer event lands correctly in a pane this frame did not redraw.
      this.#lastRects.set(rect.viewId, rect);
      if (!all && !dirty.has(rect.viewId)) continue;
      const viewProj = this.#renderer.renderView(this.#rendered(view, anchor), rect, input);
      this.#lastViewProj.set(rect.viewId, viewProj);
      const cpuMs = performance.now() - t0;
      this.#emit('frame', {
        viewId: rect.viewId,
        cpuMs,
        gpuMs: this.#timer.lastMs,
        quality: this.#lastQuality,
      });
    }
    this.#timer.end();

    // §7.2's automatic degradation watches the median full-quality frame over the last 30 frames.
    this.#frameTimes.push(performance.now() - t0);
    if (this.#frameTimes.length > FRAME_WINDOW) this.#frameTimes.shift();
    if (!this.#interaction.interacting) {
      const next = adaptiveLevel(this.#frameTimes, this.#scene.quality.name);
      // §7.2: "**never degrade silently**" — `#applyQuality` emits `quality`, which §8's status bar
      // is subscribed to.
      if (next !== null) {
        this.#restQuality = next;
        this.#applyQuality(next);
      }
    }
  }

  /**
   * The view a pane is **rendered** with: `SliceView.camera.center` re-expressed relative to the
   * cursor, which is the frame `sliceViewProj`, the slice quad and the crosshair all speak.
   *
   * See `view/geometry.ts`'s {@link effectiveSliceView} for why the in-plane origin moved off the
   * cursor (R3) and why the compensation lives here rather than in three other owners' files.
   */
  #rendered(view: View, anchor: vec3): View {
    if (!isSliceView(view)) return view;
    return effectiveSliceView(
      view,
      paneCursor(view, this.#scene.cursor),
      anchor,
      this.#scene.radiological
    );
  }

  /** Adopt a `QualityLevel` and tell anyone listening (§7.2: never degrade silently). */
  #applyQuality(name: QualityLevel['name']): void {
    if (this.#scene.quality.name === name) return;
    const level = QUALITY_LEVELS[name];
    this.#store.setQuality(level);
    this.#lastQuality = name;
    this.#emit('quality', level);
  }

  /**
   * §7.2: resolves after `interacting` has cleared, all pending worker requests for visible layers
   * have landed, and one full-quality frame has completed. Every golden awaits this — without it
   * the adaptive pump makes every golden racy.
   *
   * **It always draws at least once, even when nothing is dirty.** Some resources are discovered
   * only *by* a draw and requested lazily from inside it — the element-field table `fillIn2D` reads
   * through `ownerTet`, and the surface tables a glyph's origins come from (`derived/store.ts`).
   * Returning without drawing therefore reported "settled" for a frame whose lazy request had not
   * been made yet, and the next frame changed. Measured on `Thalamus_TI.msh` with `TI_max` on the
   * cut: the frame after `whenSettled()` was the **tag** colouring and the one after that was the
   * colormap — so every pixel assertion and every golden of a field-coloured 2D cut photographed
   * the wrong picture, which is exactly what §11 exists to prevent. Drawing first makes the request
   * register in `#inFlight`, and the loop below then waits for it like any other.
   */
  async whenSettled(): Promise<void> {
    let drew = false;
    for (let guard = 0; guard < 100; guard += 1) {
      if (this.#inFlight.size > 0) {
        await Promise.allSettled([...this.#inFlight]);
        continue;
      }
      if (this.#interaction.interacting) {
        await new Promise((r) => setTimeout(r, 16));
        continue;
      }
      if (this.#dirty) {
        // The **first** repaint goes through the pump: waiting one frame lets the rAF-scheduled
        // render this call would otherwise duplicate happen, and lets a result that is about to
        // land do so before the frame is drawn.
        //
        // Every repaint **after** that is synchronous. The loop reaches here again only because a
        // worker result dirtied the frame again, and there is nothing left for a vsync wait to
        // coalesce — while the wait itself is not free: the R4 sweep pays exactly one per landed
        // cut, and two `await rAF`s per step quantised a 12.9 ms cut plus its draw into 33.3 ms,
        // i.e. two 60 Hz frames, which is a measurement of the display and not of the viewer.
        if (!drew) {
          await new Promise<void>((resolve) => {
            const raf = globalThis.requestAnimationFrame;
            if (typeof raf === 'function') raf(() => resolve());
            else setTimeout(resolve, 16);
          });
        }
        if (this.#dirty) this.#renderFrame();
        drew = true;
        continue;
      }
      if (!drew) {
        // Nothing is dirty and nothing has been drawn under this call: draw once, so a lazy
        // request a draw would make is made and waited for rather than deferred to the caller's
        // next frame.
        this.#renderFrame();
        drew = true;
        continue;
      }
      // §7.2, verbatim: "Every golden screenshot and every `screenshot()` call awaits this and
      // renders at full quality **regardless of the current `QualityLevel`**. Without this the
      // adaptive pump makes every golden test racy."
      //
      // Leaving `interacting` already restores the level the gesture interrupted, so the only case
      // left is the *adaptive* one: 30 slow frames put the scene in `reduced`, which now really does
      // drop `edges` (§7.2's fallback set), and a golden captured there would differ from the same
      // golden on a faster machine. Raising it back to full and drawing once is the sentence above;
      // the pump re-derives the level from the next 30 frames if the machine still warrants it.
      if (this.#scene.quality.name !== 'full') {
        this.#restQuality = 'full';
        this.#applyQuality('full');
        this.renderNow();
      }
      return;
    }
  }

  /**
   * Render right now, outside the pump — the one synchronous path, for pixel readback (§11).
   *
   * Always the **whole** canvas: a caller about to read a pixel back has no way to know which panes
   * P2-03 last repainted, and a screenshot of three preserved panes and one fresh one is a bug that
   * only shows up in the picture.
   */
  renderNow(): void {
    this.#dirtyAll = true;
    this.#renderFrame();
  }

  readPixel(viewId: ViewId, px: number, py: number): Uint8Array {
    const rect = this.#lastRects.get(viewId);
    this.renderNow();
    const gl = this.#gl;
    const out = new Uint8Array(4);
    const r = rect ?? this.#lastRects.get(viewId);
    if (r === undefined) return out;
    const dpr = this.#dpr();
    // §11's convention: top-left origin, like a PNG. `readPixels` is bottom-left.
    const x = r.x + Math.round(px * dpr);
    const y = r.y + r.height - 1 - Math.round(py * dpr);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  }

  /**
   * §4.7's `screenshot`, all of `ScreenshotOptions` (P2-06).
   *
   * Three temporary overrides, each restored in a `finally`, and none of them a second code path:
   *
   * * **`background`** — `'white'` / `'black'` clear to that opaque colour; `'transparent'` draws the frame **twice**,
   *   over black and over white, and solves for the coverage
   *   (`render/screenshot.ts`'s `matteOverBlackAndWhite`). The context is created with `alpha: false`
   *   (`gl/context.ts`), so the drawing buffer has no alpha to read back and clearing to `[0,0,0,0]`
   *   yields an opaque black PNG — which is what Phase 1 shipped. Punching the background colour out
   *   of the pixels instead was rejected for the reason it always is: it cannot tell a background
   *   pixel from a fragment that happens to match it.
   * * **`include`** — the chrome items are drawn *into* the framebuffer (§8, §11), so suppressing one
   *   is an `Annotations` override for the duration of the render, not a post-process.
   * * **`width` / `height` / `scale`** — §7.0.4 forbids a resolve-and-rescale blit, so the frame is
   *   **rendered at the requested size**: the drawing buffer is resized, the frame is drawn, and the
   *   canvas goes back to the size its embedder gave it. All of that happens inside this one task,
   *   so the compositor never sees the intermediate size.
   * * **`target: 'view'`** — the crop rectangle is read from the viewports *at the render size*, so a
   *   pane comes out at exactly the requested pixels rather than upscaled from 384.
   */
  async screenshot(opts: ScreenshotOptions): Promise<Blob> {
    await this.whenSettled();
    const paneRect = opts.viewId !== undefined ? this.paneRect(opts.viewId) : null;
    const plan = screenshotPlan(opts, this.#canvas, paneRect);

    const sceneBackground = this.#store.scene.background;
    const sceneAnnotations = this.#store.scene.annotations;
    const size = { width: this.#canvas.width, height: this.#canvas.height };
    try {
      // A capture matches the screen: annotations hidden there stay hidden here (2026-12-12).
      this.#store.replaceAnnotations({
        ...screenshotAnnotations(opts.include),
        ...(sceneAnnotations.marks === false && { marks: false }),
      });
      if (plan.renderWidth !== size.width || plan.renderHeight !== size.height) {
        this.#canvas.width = plan.renderWidth;
        this.#canvas.height = plan.renderHeight;
      }
      const shoot = (background: vec4 | null): Image => {
        if (background !== null) this.#store.setBackground(background);
        this.renderNow();
        return frameImage(this.#gl, this.#canvas.width, this.#canvas.height);
      };
      let frame: Image;
      if (opts.background === 'transparent') {
        const overBlack = shoot(OPAQUE_BLACK);
        frame = matteOverBlackAndWhite(overBlack, shoot(OPAQUE_WHITE));
      } else {
        frame = shoot(
          opts.background === 'white'
            ? OPAQUE_WHITE
            : opts.background === 'black'
              ? OPAQUE_BLACK
              : null
        );
      }
      const crop =
        opts.target === 'view' && opts.viewId !== undefined
          ? (this.paneRect(opts.viewId) ?? undefined)
          : undefined;
      return await encodeImage(composeScreenshot(frame, opts, plan, crop), opts);
    } finally {
      this.#store.setBackground(sceneBackground);
      this.#store.replaceAnnotations(sceneAnnotations);
      if (this.#canvas.width !== size.width || this.#canvas.height !== size.height) {
        this.#canvas.width = size.width;
        this.#canvas.height = size.height;
      }
      // The drawing buffer was reallocated twice; nothing that was on screen survived it.
      this.renderNow();
    }
  }

  /**
   * §4.7's `layerThumbnail` (2026-12-12): one layer alone, no chrome, for §8's Compare strip. A
   * volume is cut axially through the centre of what it draws and fitted to it in-plane, anything
   * else is drawn in the 3D view framed on what it shows (`view/frame.ts`). A volume is drawn at
   * `THUMB_SUPERSAMPLE`× and box-averaged down, so a noisy scan minified onto a card is its local
   * mean, not one sample per pixel. Like `screenshot`, the canvas is resized and every override
   * restored inside one task, so the panes on screen never show it; it is re-shot while the draw
   * itself started worker requests (a mesh's first 3D geometry), so the image is the settled one.
   */
  async layerThumbnail(
    layerId: LayerId,
    opts: { width?: number; height?: number; display?: VolumeDisplayOverride } = {}
  ): Promise<Blob | null> {
    const width = Math.max(1, Math.round(opts.width ?? 96));
    const height = Math.max(1, Math.round(opts.height ?? 64));
    let image: Image | null = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await this.whenSettled();
      const layer = this.#store.layer(layerId);
      if (layer === undefined) return null;
      image = this.#shootLayer(layer, width, height, opts.display);
      if (this.#inFlight.size === 0) break;
    }
    return image === null ? null : await encodePng(image.rgba, image.width, image.height);
  }

  #shootLayer(layer: Layer, width: number, height: number, display?: VolumeDisplayOverride): Image {
    const scene = this.#scene;
    const saved = {
      layout: scene.layout,
      cursor: scene.cursor,
      annotations: scene.annotations,
      slices: scene.slices,
      view3d: scene.view3d,
      canvas: { width: this.#canvas.width, height: this.#canvas.height },
    };
    const b = layerFrameBounds(layer, this.#store.dataset(layer.datasetId)) ?? this.#store.bounds();
    const centre = boxCentre(b);
    const alone = Object.fromEntries(scene.layers.map((l) => [l.id, l.id === layer.id]));
    const axial = scene.slices.find((s) => s.mode === 'axial') ?? scene.slices[0];
    const viewId = layer.kind === 'volume' && axial !== undefined ? axial.id : scene.view3d.id;
    const k = viewId === scene.view3d.id ? 1 : THUMB_SUPERSAMPLE;
    const savedProj = this.#lastViewProj.get(viewId);
    // A card identifies its layer, so it is drawn even with its eye off and at full opacity (§4.7).
    // The swap is silent and the original object goes back, so the strip sees no layer change.
    const shown = !layer.visible || layer.opacity < 1;
    try {
      if (shown) this.#putLayer({ ...layer, visible: true, opacity: 1 });
      this.#thumbnailing = true;
      this.#store.replaceAnnotations(
        screenshotAnnotations({
          colorbar: false,
          orientationLabels: false,
          crosshair: false,
          cornerInfo: false,
          scaleBar: false,
          orientationCube: false,
        })
      );
      this.#store.setLayout({ kind: '1x1', cells: [viewId] });
      if (viewId === scene.view3d.id) {
        this.#store.setView3D({
          ...scene.view3d,
          camera: framedCamera3D(scene.view3d.camera, b, width * k, height * k),
          layerVisibility: alone,
        });
      } else if (axial !== undefined) {
        this.#store.setCursor(centre);
        this.#store.setView(viewId, {
          camera: framedSliceCamera(
            axial,
            b,
            planeAnchor(this.#store.bounds()),
            scene.radiological,
            width * k,
            height * k
          ),
          layerVisibility: alone,
          cursor: undefined,
          layerDisplay: display === undefined ? undefined : { [layer.id]: display },
        });
      }
      this.#canvas.width = width * k;
      this.#canvas.height = height * k;
      this.renderNow();
      return boxDownsample(frameImage(this.#gl, width * k, height * k), k);
    } finally {
      if (shown) this.#putLayer(layer);
      this.#thumbnailing = false;
      this.#store.setLayout(saved.layout);
      this.#store.setCursor(saved.cursor);
      this.#store.replaceAnnotations(saved.annotations);
      this.#store.setSlices(saved.slices);
      this.#store.setView3D(saved.view3d);
      this.#canvas.width = saved.canvas.width;
      this.#canvas.height = saved.canvas.height;
      this.renderNow();
      if (savedProj === undefined) this.#lastViewProj.delete(viewId);
      else this.#lastViewProj.set(viewId, savedProj);
    }
  }

  #putLayer(layer: Layer): void {
    this.#store.putLayer(layer);
    this.#layers.get(layer.id)?.applyPatch(layer);
  }

  /**
   * §4.7 (2026-12-12): frame a slice pane on what one layer shows — §8's Compare drop. The camera
   * fits that box in the pane's own plane, centred on it; the pane's point (its own when unlinked,
   * the shared cursor when linked) moves to the box centre only when it lies outside the box, so a
   * crosshair inside the scan stays where the user put it. The orientation is untouched.
   */
  frameLayer(viewId: ViewId, layerId: LayerId): void {
    const view = this.#store.view(viewId);
    const layer = this.#store.layer(layerId);
    if (view === undefined || !isSliceView(view) || layer === undefined) return;
    const box = layerFrameBounds(layer, this.#store.dataset(layer.datasetId));
    if (box === null) return;
    const rect = this.paneRect(viewId);
    const camera = framedSliceCamera(
      view,
      box,
      planeAnchor(this.#store.bounds()),
      this.#scene.radiological,
      rect?.width ?? 512,
      rect?.height ?? 512
    );
    const point = paneCursor(view, this.#scene.cursor);
    const inside = [0, 1, 2].every((i) => point[i]! >= box.min[i]! && point[i]! <= box.max[i]!);
    if (!inside && view.cursor !== undefined)
      this.setView(viewId, { camera, cursor: boxCentre(box) });
    else {
      this.setView(viewId, { camera });
      if (!inside) this.setCursor(boxCentre(box));
    }
    this.#viewFit.set(viewId, camera.mmPerPx);
  }

  /**
   * §7.5 (2026-12-12): the mark or measurement drawn under a canvas point (CSS px, top-left), within
   * `ANNOTATION_HIT_CSS_PX`, nearest wins — what a click selects. `null` over nothing, over a pane
   * not drawn yet, and while annotations are hidden.
   */
  annotationAt(x: number, y: number): AnnotationRef | null {
    const dpr = this.#dpr();
    const pane = this.paneAt(x * dpr, y * dpr);
    if (pane === null) return null;
    const view = this.#store.view(pane.viewId);
    const rect = this.#lastRects.get(pane.viewId);
    const viewProj = this.#lastViewProj.get(pane.viewId);
    if (view === undefined || rect === undefined || viewProj === undefined) return null;
    const scene = { ...this.#scene, cursor: paneCursor(view, this.#scene.cursor) };
    return annotationAtPane(
      view,
      rect,
      viewProj,
      scene,
      pane.x,
      pane.y,
      ANNOTATION_HIT_CSS_PX * dpr
    );
  }

  /** §7.5 (2026-12-12): which mark or measurement is drawn selected; `null` for none. */
  setAnnotationSelection(ref: AnnotationRef | null): void {
    this.#annotationSelection = ref;
    this.requestRender();
  }

  // -----------------------------------------------------------------------------------------
  // §7.5's interaction surface (P2-01/P2-02, R1/R2/R3)
  //
  // Every gesture the pointer layer performs is a **public method here**, and the pointer layer is
  // the only caller inside the engine. That is not decoration: §8 requires that "everything the UI
  // can do must be reachable from the `Engine` API alone", and a gesture implemented inside an
  // event handler is reachable from nothing — not from the app, not from a test, not from a script.
  // `TetravoxEngine implements PointerHost` is what keeps the two halves honest.
  //
  // They are appended to the concrete engine rather than to the frozen §4.7 `Engine` (§12.3): the
  // ownership map gives E-SCENE exactly one `api.ts` carve-out and it is P2-09's, not this.
  // -----------------------------------------------------------------------------------------

  /** {@link PointerHost}: the element the pointer layer binds to. */
  get canvas(): HTMLCanvasElement {
    return this.#canvas;
  }

  /** {@link PointerHost}: device pixels per CSS pixel, from the canvas the embedder sized. */
  dpr(): number {
    return this.#dpr();
  }

  /**
   * §7.2: an input happened — raise `interacting` and re-arm its settle timer.
   *
   * Public because §7.2 counts **key repeat** as an interaction and the keyboard lives in the app
   * (`keyboard/keymap.ts` resolves it, `store/controller.ts` executes it). The pointer layer calls
   * this for itself.
   */
  noteInput(): void {
    this.#interaction.note();
  }

  /** §7.2's `interacting`, for the app's status bar and for a test that must not guess. */
  get interacting(): boolean {
    return this.#interaction.interacting;
  }

  /**
   * {@link PointerHost}: which pane covers a canvas point, in **device pixels, top-left origin**.
   *
   * `viewports()` works bottom-left, like `gl.viewport`; pointer events work top-left, like every
   * other coordinate a user sees. §7.5's layout module says the engine converts "at the single
   * point that reads them" — this is that point, and the pane-local coordinates it hands out are
   * top-left from here on.
   */
  paneAt(x: number, y: number): PaneHit | null {
    const h = this.#canvas.height;
    const glY = h - y;
    for (const rect of this.#currentViewports()) {
      if (x < rect.x || x >= rect.x + rect.width) continue;
      if (glY < rect.y || glY >= rect.y + rect.height) continue;
      const view = this.#store.view(rect.viewId);
      if (view === undefined) continue;
      return {
        viewId: rect.viewId,
        is3D: !isSliceView(view),
        x: x - rect.x,
        y: y - (h - rect.y - rect.height),
        width: rect.width,
        height: rect.height,
      };
    }
    return null;
  }

  /** {@link PointerHost}: one pane's rectangle, device pixels, **top-left origin**. */
  paneRect(viewId: ViewId): { x: number; y: number; width: number; height: number } | null {
    for (const rect of this.#currentViewports()) {
      if (rect.viewId !== viewId) continue;
      return {
        x: rect.x,
        y: this.#canvas.height - rect.y - rect.height,
        width: rect.width,
        height: rect.height,
      };
    }
    return null;
  }

  /**
   * R1: the world point at a pane pixel, on that pane's derived slice plane.
   *
   * §7.2.3: "2D views use no GPU pick — cursor = pointer ray ∩ that view's derived slice plane, on
   * the CPU." An orthographic 2D pane makes that intersection a basis change rather than a ray cast.
   */
  worldAtScreen(viewId: ViewId, x: number, y: number): vec3 | null {
    const view = this.#store.view(viewId);
    const rect = this.paneRect(viewId);
    if (view === undefined || rect === null || !isSliceView(view)) return null;
    return paneToWorld(
      view,
      paneCursor(view, this.#scene.cursor),
      planeAnchor(this.#store.bounds()),
      this.#scene.radiological,
      rect,
      x,
      y
    );
  }

  /** R1: left-click / left-drag in a 2D pane sets the cursor to the world point under the pointer. */
  setCursorFromScreen(viewId: ViewId, x: number, y: number): void {
    const world = this.worldAtScreen(viewId, x, y);
    if (world === null) return;
    // Directed task 12: a click that lands on a surface's contour also selects that surface. It
    // never *replaces* setting the cursor — R1 makes left-click the cursor gesture and a click on
    // an outline is still a click at a place — it adds the selection on top, so the layer panel and
    // every active-layer gesture (window/level, `Shift`+drag opacity) follow the eye.
    const hit = this.contourAtScreen(viewId, x, y);
    if (hit !== null && hit !== this.#scene.activeLayerId) this.setActiveLayer(hit);
    this.#setPaneCursor(this.#store.view(viewId) as SliceView, world);
  }

  /**
   * P2-04: the `hover` event, and with it §8's live `Mouse` block.
   *
   * Emitted for 2D panes only. A 3D hover would need a pick — a scissored geometry pass plus a
   * synchronous readback — on **every** `pointermove`, which §8's ≤ 16 ms volume budget does not
   * buy; the 3D pane keeps `double-click = pick` (§7.5) for the same information on demand.
   */
  hoverAtScreen(viewId: ViewId | null, x: number, y: number): void {
    const world = viewId === null ? null : this.worldAtScreen(viewId, x, y);
    if (world === null) {
      if (this.#scene.hover === null) return;
      this.#store.setHover(null);
      this.#emit('hover', null);
      return;
    }
    this.#store.setHover(world);
    this.#emit('hover', world);
    // Latest-wins on each runtime's own key (§5 rule 6), which is what keeps a hover off the queue
    // behind a cut and inside §8's ≤ 50 ms mesh budget.
    for (const rt of this.#runtimesInOrder()) rt.refreshProbe(world);
  }

  /** R3: pan a 2D pane — middle-drag, `space`+drag or a two-finger trackpad drag. Never left-drag. */
  panView(viewId: ViewId, dxPx: number, dyPx: number): void {
    const view = this.#store.view(viewId);
    if (view === undefined) return;
    if (!isSliceView(view)) {
      this.pan3DView(viewId, dxPx, dyPx);
      return;
    }
    this.#moveCamera(viewId, { camera: panBy(view.camera, dxPx, dyPx) });
  }

  /** R2: zoom a pane about a point in it, keeping the world point under that point fixed. */
  zoomViewAt(viewId: ViewId, x: number, y: number, factor: number): void {
    const view = this.#store.view(viewId);
    const rect = this.paneRect(viewId);
    if (view === undefined || rect === null) return;
    if (!isSliceView(view)) {
      this.dollyView(viewId, (Math.log(factor) / Math.log(1.2)) * 100);
      return;
    }
    const offsetX = x + 0.5 - rect.width / 2;
    const offsetY = rect.height / 2 - y - 0.5;
    this.#moveCamera(viewId, { camera: zoomAbout(view.camera, offsetX, offsetY, factor) });
  }

  /** R2: `+` / `-` — the same zoom, about the pane centre. */
  zoomView(viewId: ViewId, factor: number): void {
    const view = this.#store.view(viewId);
    if (view === undefined) return;
    if (!isSliceView(view)) {
      this.dollyView(viewId, (Math.log(factor) / Math.log(1.2)) * 100);
      return;
    }
    this.#moveCamera(viewId, { camera: zoomAboutCentre(view.camera, factor) });
  }

  /**
   * §7.5's wheel: slice ±1. R4's E-SCENE half: **this works with no volume loaded** — `stepMm` falls
   * back to 1 mm and the scene bounds come from the meshes, so a wheel notch sweeps `ernie.msh`
   * exactly as it sweeps `T1.nii.gz`.
   */
  stepSlice(viewId: ViewId, steps: number): void {
    this.stepCursor(viewId, steps);
  }

  /**
   * §7.5's right-drag: window/level on the **active** layer, "falling back to the topmost non-label
   * volume layer".
   *
   * A label volume is excluded on purpose and in both roles: its `Scale` addresses a dense index,
   * not a physical value, so windowing it would slide the palette off the regions it names.
   */
  windowLevelDrag(viewId: ViewId, nx: number, ny: number): void {
    const view = this.#store.view(viewId);
    const target = this.#windowLevelTarget(view);
    if (target === null) return;
    // §4.5: a pane showing the layer in its own window re-windows that, the picture under the drag.
    const display = view !== undefined && isSliceView(view) ? view.layerDisplay : undefined;
    const own = display?.[target.id];
    if (own?.scale !== undefined) {
      const scale = windowLevel(own.scale, nx, ny) as Scale;
      this.setView(viewId, { layerDisplay: { ...display, [target.id]: { ...own, scale } } });
      return;
    }
    this.updateLayer(target.id, { scale: windowLevel(target.scale, nx, ny) as Scale });
  }

  /**
   * The active layer when the pane draws it, else the topmost scalar volume the pane draws
   * (2026-12-12): a right-drag in a Compare pane that shows only the CT never re-windows the hidden
   * MRI that happens to be active.
   */
  #windowLevelTarget(view: View | undefined): { id: LayerId; scale: Scale } | null {
    const drawn = (l: Layer): boolean => (view === undefined ? l.visible : visibleIn(l, view));
    const active = this.#scene.layers.find((l) => l.id === this.#scene.activeLayerId);
    if (
      active !== undefined &&
      drawn(active) &&
      (active.kind === 'volume' || active.kind === 'mesh' || active.kind === 'surface')
    ) {
      const ds = this.#scene.datasets.get(active.datasetId);
      const isLabelVolume =
        active.kind === 'volume' &&
        (active.tensor !== undefined || (ds?.kind === 'volume' && ds.isLabel));
      if (!isLabelVolume) return { id: active.id, scale: active.scale };
    }
    for (let i = this.#scene.layers.length - 1; i >= 0; i -= 1) {
      const l = this.#scene.layers[i];
      if (l === undefined || l.kind !== 'volume' || !drawn(l) || l.tensor !== undefined) continue;
      const ds = this.#scene.datasets.get(l.datasetId);
      if (ds === undefined || ds.kind !== 'volume' || ds.isLabel) continue;
      return { id: l.id, scale: l.scale };
    }
    return null;
  }

  /** §7.5's `Shift+drag`: the active layer's opacity. Dragging up makes it more opaque. */
  opacityDrag(ny: number): void {
    const id = this.#scene.activeLayerId;
    if (id === null) return;
    const layer = this.#scene.layers.find((l) => l.id === id);
    if (layer === undefined) return;
    this.updateLayer(id, { opacity: opacityAfterDrag(layer.opacity, ny) });
  }

  /** §7.5's 3D left-drag: arcball orbit. */
  orbitView(viewId: ViewId, dxPx: number, dyPx: number): void {
    const view = this.#store.view(viewId);
    if (view === undefined || isSliceView(view)) return;
    this.#moveCamera(viewId, { camera: orbit(view.camera, dxPx, dyPx) });
  }

  /** §7.5's 3D right-drag: slide the camera target. */
  pan3DView(viewId: ViewId, dxPx: number, dyPx: number): void {
    const view = this.#store.view(viewId);
    const rect = this.paneRect(viewId);
    if (view === undefined || isSliceView(view) || rect === null) return;
    this.#moveCamera(viewId, { camera: pan3D(view.camera, dxPx, dyPx, rect.height) });
  }

  /** §7.5's 3D wheel: dolly. */
  dollyView(viewId: ViewId, deltaY: number): void {
    const view = this.#store.view(viewId);
    if (view === undefined || isSliceView(view)) return;
    this.#moveCamera(viewId, { camera: dolly(view.camera, deltaY) });
  }

  /**
   * §7.5's 3D click and double-click: `setCursorFromPick`, then a shown slice pane pans to centre
   * the new cursor only if it is out of that pane's frame. The pan is the gesture's, not `setView`'s,
   * so the `ZOOM` reference stays put; `setCursorFromPick` itself does not pan, for hosts and jobs.
   *
   * `pick` takes pane-local **CSS** pixels (it scales by the DPR itself); the pointer layer works in
   * device pixels throughout, so the conversion happens here rather than in four call sites.
   */
  pickToCursor(viewId: ViewId, x: number, y: number): boolean {
    const dpr = this.#dpr();
    if (!this.setCursorFromPick(viewId, x / dpr, y / dpr)) return false;
    const anchor = planeAnchor(this.#store.bounds());
    const { cursor, radiological } = this.#scene;
    for (const s of this.#scene.slices) {
      const rect = this.paneRect(s.id);
      if (rect === null || s.cursor !== undefined) continue;
      if (cursorInFrame(s, cursor, anchor, radiological, rect, IN_FRAME_MARGIN_CSS_PX * dpr))
        continue;
      this.#moveCamera(s.id, { camera: centredOnCursor(s, cursor, anchor, radiological) });
    }
    return true;
  }

  // -----------------------------------------------------------------------------------------
  // §7.5's oblique affordances: the gizmo, its rotate handles, plane-from-3-points, and presets.
  //
  // §7.5 closes with "`mode:'oblique'` is fully supported by the model and the shader path from
  // Phase 1 and gets its **affordances** (gizmo, rotate handles, plane-from-3-points) in Phase 2" —
  // which is to say the plane maths already worked and there was no way to *reach* an oblique plane
  // from the viewer. These four methods are that way, and like the rest of P2-01's surface they are
  // public on the concrete engine rather than on the frozen §4.7 facade.
  // -----------------------------------------------------------------------------------------

  /**
   * Show the cut-plane gizmo for one slice view, or hide it (`null`).
   *
   * The gizmo is drawn in the **3D** pane and manipulates the named 2D pane's plane, which is the
   * only arrangement that makes sense for an oblique view: a gizmo drawn inside the pane whose plane
   * it rotates would be looking at that plane edge-on, i.e. at a line.
   */
  showGizmo(viewId: ViewId | null): void {
    this.#gizmoView = viewId;
    this.#gizmoHot = 'none';
    this.requestRender();
  }

  get gizmoView(): ViewId | null {
    return this.#gizmoView;
  }

  /** The live {@link GizmoSpec}, or `null` when no gizmo is shown. */
  gizmoSpec(): GizmoSpec | null {
    if (this.#gizmoView === null) return null;
    const view = this.#store.view(this.#gizmoView);
    if (view === undefined || !isSliceView(view)) return null;
    const bounds = this.#store.bounds();
    const { right, up } = sliceBasis(view, this.#scene.radiological);
    const diag = Math.hypot(
      bounds.max[0] - bounds.min[0],
      bounds.max[1] - bounds.min[1],
      bounds.max[2] - bounds.min[2]
    );
    return {
      // §4.5: the plane is derived from the cursor, never stored — including here.
      plane: slicePlane(view, this.#scene.cursor),
      center: this.#scene.cursor,
      radiusMm: Math.max(1, diag * GIZMO_RADIUS_FRACTION),
      hot: this.#gizmoHot,
      u: right,
      v: up,
    };
  }

  /**
   * Which gizmo handle a point in the 3D pane is over — device pixels, pane-local, top-left origin.
   *
   * Also latches the highlight, so hovering a handle lights it up: the hit test and the picture are
   * the same three points (`overlay/gizmo.ts`), and a handle that highlights is how a user learns
   * there is something to grab.
   */
  /**
   * Which orientation-cube face a point in the 3D pane is over — device pixels, pane-local,
   * **top-left origin**, like every other pointer entry point (directed task 10, 2026-08-28).
   *
   * `null` when the cube is switched off, when the pane is not the 3D one, or when the point misses
   * the cube's silhouette — which is what lets the pointer layer fall through to an orbit.
   *
   * The layout and the hit test are `overlay/orientation-cube.ts`'s, the same functions that drew
   * the picture, for the reason `gizmoAt` shares `handlePoints` with `drawGizmo`: a face you can see
   * and a face you can click have to be the same four corners.
   */
  orientationCubeAt(viewId: ViewId, x: number, y: number): CubeFace | null {
    if (!this.#scene.annotations.orientationCube) return null;
    const rect = this.paneRect(viewId);
    const view = this.#store.view(viewId);
    if (rect === null || view === undefined || isSliceView(view)) return null;
    const m = overlayMetrics(rect.width, rect.height, Math.max(1, Math.round(this.#dpr())));
    // Overlay items are laid out bottom-left origin; the pointer speaks top-left.
    return cubeFaceAt(cubeLayout(m), view.camera.rotation, x, rect.height - y);
  }

  /**
   * {@link PointerHost}: a click on the cube snaps the camera to that face's preset.
   *
   * Returns whether the click was consumed, so the pointer layer can hand an unconsumed one to the
   * orbit gesture. It goes **through `cameraPreset`** rather than writing a rotation of its own:
   * §7.5's `1..6` keys and the cube must be the same six views, or the picture the cube shows and
   * the picture `A` gives are two different anteriors.
   */
  clickOrientationCube(viewId: ViewId, x: number, y: number): boolean {
    const face = this.orientationCubeAt(viewId, x, y);
    if (face === null) return false;
    this.cameraPreset(viewId, face);
    return true;
  }

  gizmoAt(viewId: ViewId, x: number, y: number): GizmoHandle | null {
    const spec = this.gizmoSpec();
    const rect = this.paneRect(viewId);
    const viewProj = this.#lastViewProj.get(viewId);
    const view = this.#store.view(viewId);
    if (spec === null || rect === null || viewProj === undefined) return null;
    if (view === undefined || isSliceView(view)) return null;
    const hit = gizmoHandleAt(viewProj, rect, spec, x, y);
    if (hit !== this.#gizmoHot && (hit ?? 'none') !== this.#gizmoHot) {
      this.#gizmoHot = hit ?? 'none';
      this.requestRender(viewId);
    }
    return hit;
  }

  /**
   * Drag a gizmo handle: `translate` slides the plane along its normal, `rotateU` / `rotateV` rotate
   * it about its own in-plane axes.
   *
   * Translation moves the **cursor**, not a stored offset — §4.5 derives the plane from the cursor
   * and "one source of truth (the cursor) ⇒ cursor sync is identical for canonical and oblique
   * views". Rotation goes through `rotatePlane`, which carries `up` along rigidly so the pane rotates
   * without also rolling.
   */
  gizmoDrag(handle: GizmoHandle, dxPx: number, dyPx: number): void {
    const viewId = this.#gizmoView;
    if (viewId === null) return;
    const view = this.#store.view(viewId);
    if (view === undefined || !isSliceView(view)) return;
    this.#gizmoHot = handle;
    if (handle === 'translate') {
      const camera = this.#store.scene.view3d.camera;
      const rect = this.paneRect(VIEW3D_ID);
      const mmPerPx = mmPerPx3D(camera, rect?.height ?? 512);
      // Screen-down is world-negative along the normal, so a downward drag pushes the plane away.
      const mm = -dyPx * mmPerPx;
      const c = this.#scene.cursor;
      this.setCursor([
        c[0] + view.normal[0] * mm,
        c[1] + view.normal[1] * mm,
        c[2] + view.normal[2] * mm,
      ]);
      return;
    }
    const { right, up } = sliceBasis(view, this.#scene.radiological);
    // Rotating about `up` is what the handle on `right` sweeps, and vice versa.
    const axis = handle === 'rotateU' ? up : right;
    const angle = (handle === 'rotateU' ? dxPx : -dyPx) * GIZMO_RAD_PER_PX;
    const rotated = rotatePlane(view.normal, view.up, axis, angle);
    this.setView(viewId, { mode: 'oblique', normal: rotated.normal, up: rotated.up });
    // The plane moved, so every pane's geometry did: this is not a one-pane repaint.
    this.requestRender();
  }

  /**
   * §7.5's **plane-from-3-points**: set a pane's plane to the one through three world points, and
   * move the cursor onto it.
   *
   * Returns `false` for three collinear points, where no plane exists (`planeFromPoints`) — a third
   * click on the line through the first two has to fail visibly rather than produce a NaN normal that
   * blanks every pane.
   */
  setViewPlaneFromPoints(viewId: ViewId, a: vec3, b: vec3, c: vec3): boolean {
    const view = this.#store.view(viewId);
    if (view === undefined || !isSliceView(view)) return false;
    const plane = planeFromPoints(a, b, c);
    if (plane === null) return false;
    this.setView(viewId, { mode: 'oblique', normal: plane.normal, up: plane.up });
    // The centroid: on the plane by construction, and the point the three clicks were about.
    const centroid: vec3 = [
      (a[0] + b[0] + c[0]) / 3,
      (a[1] + b[1] + c[1]) / 3,
      (a[2] + b[2] + c[2]) / 3,
    ];
    this.#setPaneCursor(view, centroid);
    return true;
  }

  /**
   * Start (or abandon, with `null`) collecting three clicks for {@link setViewPlaneFromPoints}.
   *
   * The collector is engine-side because the points are **world** points on the panes' current
   * planes, which only the engine can compute (§7.2.3: a 2D cursor is the pointer ray ∩ that view's
   * derived plane). While it is armed, a left-click in any 2D pane contributes a point instead of
   * setting the cursor; the third one sets the plane.
   */
  beginPlaneFromPoints(viewId: ViewId | null): void {
    this.#planePoints = viewId === null ? null : { viewId, points: [] };
  }

  /** How many of the three points have been collected, or `null` when not collecting. */
  get planeFromPointsPending(): number | null {
    return this.#planePoints === null ? null : this.#planePoints.points.length;
  }

  /**
   * Contribute one world point to an armed plane-from-3-points, from a pane pixel.
   *
   * Returns `true` while it is consuming clicks, so the pointer layer knows not to also move the
   * cursor. The collector disarms itself on the third point, whether the plane could be built or not
   * — three collinear clicks end the gesture rather than trapping the user in it.
   */
  addPlanePoint(viewId: ViewId, x: number, y: number): boolean {
    const pending = this.#planePoints;
    if (pending === null) return false;
    const world = this.worldAtScreen(viewId, x, y);
    if (world === null) return true;
    pending.points.push(world);
    if (pending.points.length < 3) {
      this.requestRender();
      return true;
    }
    const [a, b, c] = pending.points as [vec3, vec3, vec3];
    this.#planePoints = null;
    this.setViewPlaneFromPoints(pending.viewId, a, b, c);
    return true;
  }

  // -------------------------------------------------------------------------------------------
  // Measurements — directed task 11 (2026-08-28). §4.5, §4.7, §7.5, §8.
  // -------------------------------------------------------------------------------------------

  /**
   * §7.5's measure mode. While it is on, a left-click **places a point** instead of moving the
   * cursor, in 2D panes and in the 3D pane alike.
   *
   * Leaving the mode abandons the gesture in progress: a dangling half-measurement that survived
   * the button being switched off would reappear on the next click in a mode the user had left.
   */
  setMeasureMode(on: boolean): void {
    if (this.#measureMode === on) return;
    this.#arm(on ? { kind: 'measure' } : null);
  }

  /**
   * §7.5's one-armed-tool invariant (2026-08-30): every tool takes the left click away from the
   * cursor, so arming one disarms whatever else is armed — a user cannot be told which tool a
   * click went to.
   */
  #arm(next: ArmedTool | null): void {
    const prev = this.#armed;
    // Each tool that displaces the point tool has its own §4.7 reason.
    if (prev?.kind === 'point' && next?.kind !== 'point') {
      this.#disarmPointTool(next?.kind === 'mark' ? 'mark' : 'measure');
    }
    // Leaving measure mode abandons the gesture in progress (see `setMeasureMode`).
    if (prev?.kind === 'measure' && next?.kind !== 'measure') this.#measureDraft = null;
    // Leaving a mark tool, or switching to another, drops the stroke in progress.
    if (prev?.kind === 'mark' && (next?.kind !== 'mark' || next.tool !== prev.tool)) {
      this.cancelMark();
    }
    this.#armed = next;
    this.requestRender();
  }

  measureMode(): boolean {
    return this.#measureMode;
  }

  /** Every measurement in the scene, newest last — §8's panel reads this and the event. */
  get measurements(): readonly Measurement[] {
    return this.#scene.measurements;
  }

  /**
   * Place a measurement from world points. The engine assigns the id and, unless one is given, the
   * name (`M1`, `M2`, … — {@link nextMeasurementName}).
   *
   * The points are **copied**, so a caller that reuses its array cannot mutate a placed
   * measurement out from under the scene.
   */
  addMeasurement(spec: NewMeasurement): Measurement {
    this.#measureSeq += 1;
    const measurement: Measurement = {
      id: `meas${this.#measureSeq}`,
      kind: spec.kind,
      name: spec.name ?? nextMeasurementName(this.#scene.measurements),
      points: spec.points.map((p) => [p[0], p[1], p[2]] as vec3),
      ...(spec.color !== undefined ? { color: spec.color } : {}),
      ...(spec.viewId !== undefined ? { viewId: spec.viewId } : {}),
    };
    this.#store.addMeasurement(measurement);
    this.#emitMeasurements();
    return measurement;
  }

  removeMeasurement(id: MeasurementId): void {
    if (!this.#scene.measurements.some((m) => m.id === id)) return;
    if (this.#measureDraft?.id === id) this.#measureDraft = null;
    this.#store.removeMeasurement(id);
    this.#emitMeasurements();
  }

  /** `Esc`. Nothing already placed is touched — only the gesture in progress is dropped. */
  cancelMeasurement(): void {
    if (this.#measureDraft === null) return;
    this.#measureDraft = null;
    this.requestRender();
  }

  /** How many points the gesture in progress holds, or `null` when it is not collecting. */
  get measurePending(): number | null {
    if (!this.#measureMode) return null;
    return this.#measureDraft?.points.length ?? 0;
  }

  /**
   * One click of the measure gesture, from a pane pixel — the pointer layer's entry point, and the
   * only place the three-click grammar lives.
   *
   * The click becomes a **world** point first: in a 2D pane the pointer ray ∩ that pane's derived
   * plane (`worldAtScreen`), in the 3D pane the existing surface `pick` (§7.2.3). A 3D click that
   * hits nothing places nothing — there is no world point behind empty space, and inventing one on
   * the near plane would put a measurement in front of the head.
   *
   * The grammar, in the order the clicks arrive:
   *
   * 1. the first click starts the gesture and is drawn as a lone marker;
   * 2. the second completes a `'distance'`, which is stored immediately — the user has their number
   *    without a third click;
   * 3. the third **extends that same measurement into an `'angle'`**, whose vertex is the shared
   *    endpoint the second click placed. It is one measurement throughout, so the number in §8's
   *    panel changes from millimetres to degrees rather than a stray segment being left behind.
   *
   * A fourth click starts a new gesture. `Esc` (and leaving the mode) drops whatever is pending: an
   * incomplete first click leaves nothing, a completed segment stays a segment.
   *
   * Returns `true` while it is consuming clicks, so the pointer layer knows not to also move the
   * cursor.
   */
  addMeasurePoint(viewId: ViewId, x: number, y: number, is3D: boolean): boolean {
    if (!this.#measureMode) return false;
    const world = is3D
      ? (this.pick(viewId, x / this.#dpr(), y / this.#dpr())?.world ?? null)
      : this.worldAtScreen(viewId, x, y);
    // A click on nothing is swallowed rather than ignored: the mode is on, so it must not fall
    // through to "set the cursor".
    if (world === null) return true;

    const draft = this.#measureDraft;
    if (draft === null || draft.points.length === 0) {
      this.#measureDraft = { viewId, points: [world], id: null };
      this.requestRender();
      return true;
    }
    if (draft.points.length === 1) {
      const points = [...draft.points, world];
      const placed = this.addMeasurement({ kind: 'distance', points, viewId });
      this.#measureDraft = { viewId, points, id: placed.id };
      this.requestRender();
      return true;
    }
    // The third click: promote in place, so the row §8 already shows becomes the angle.
    const id = draft.id;
    if (id !== null) {
      const points = [...draft.points, world];
      this.#store.updateMeasurement(id, { kind: 'angle', points });
      this.#emitMeasurements();
    }
    this.#measureDraft = null;
    this.requestRender();
    return true;
  }

  #emitMeasurements(): void {
    this.#emit('measurements', [...this.#scene.measurements]);
    this.requestRender();
  }

  // -------------------------------------------------------------------------------------------
  // Marks — the Annotate menu's arrow, pen and lasso (2026-12-12). §4.5, §4.7, §7.5, §8.
  // -------------------------------------------------------------------------------------------

  setMarkTool(kind: Mark['kind'] | null): void {
    if (kind === null) {
      // Disarming one tool never disarms another (§7.5).
      if (this.#armed?.kind === 'mark') this.#arm(null);
      return;
    }
    if (this.#armed?.kind === 'mark' && this.#armed.tool === kind) return;
    this.#arm({ kind: 'mark', tool: kind });
  }

  markTool(): Mark['kind'] | null {
    return this.#armed?.kind === 'mark' ? this.#armed.tool : null;
  }

  addMark(spec: NewMark): Mark {
    let id: MarkId;
    do {
      this.#markSeq += 1;
      id = `mark${this.#markSeq}`;
    } while (this.#scene.marks.some((m) => m.id === id));
    const text = spec.text === undefined ? '' : filterToFont(spec.text).kept;
    const mark: Mark = {
      id,
      kind: spec.kind,
      points: spec.points.map((p) => [p[0], p[1], p[2]] as vec3),
      normal: [spec.normal[0], spec.normal[1], spec.normal[2]],
      ...(text !== '' ? { text } : {}),
      ...(spec.viewId !== undefined ? { viewId: spec.viewId } : {}),
    };
    this.#store.addMark(mark);
    this.#emitMarks();
    return mark;
  }

  removeMark(id: MarkId): void {
    if (!this.#scene.marks.some((m) => m.id === id)) return;
    this.#store.removeMark(id);
    this.#emitMarks();
  }

  cancelMark(): void {
    const draft = this.#markDraft;
    if (draft === null) return;
    this.#markDraft = null;
    if (draft.waiting) this.#emit('arrowLabel', null);
    this.requestRender();
  }

  commitArrow(text: string): Mark | null {
    const draft = this.#markDraft;
    if (draft?.waiting !== true) return null;
    this.#markDraft = null;
    this.#emit('arrowLabel', null);
    return this.addMark({
      kind: 'arrow',
      points: draft.points,
      normal: draft.normal,
      text,
      viewId: draft.viewId,
    });
  }

  /** {@link PointerHost}: a mark tool is armed, so a 2D left drag draws. */
  get markArmed(): boolean {
    return this.#armed?.kind === 'mark';
  }

  /** {@link PointerHost}: a stroke is in progress or an arrow waits for its label — what `Esc` drops. */
  get markPending(): boolean {
    return this.#markDraft !== null;
  }

  /** {@link PointerHost}: the press of a stroke, pane-local device px. */
  beginMark(viewId: ViewId, x: number, y: number): void {
    const armed = this.#armed;
    if (armed?.kind !== 'mark') return;
    // A press while an arrow waits for its label keeps that arrow, unlabelled.
    if (this.#markDraft?.waiting === true) this.commitArrow('');
    const view = this.#store.view(viewId);
    const world = this.worldAtScreen(viewId, x, y);
    if (view === undefined || !isSliceView(view) || world === null) return;
    this.#markDraft = {
      kind: armed.tool,
      viewId,
      normal: [view.normal[0], view.normal[1], view.normal[2]],
      screen: [[x, y]],
      points: [world],
      waiting: false,
    };
    this.requestRender();
  }

  /** {@link PointerHost}: one move of a stroke, in the latched pane. */
  extendMark(viewId: ViewId, x: number, y: number): void {
    const draft = this.#markDraft;
    if (draft === null || draft.waiting || draft.viewId !== viewId) return;
    const world = this.worldAtScreen(viewId, x, y);
    if (world === null) return;
    if (draft.kind === 'arrow') {
      draft.screen = [draft.screen[0]!, [x, y]];
      draft.points = [draft.points[0]!, world];
    } else {
      // Thin on the way in so the draft stays cheap; `endMark` decimates properly.
      const last = draft.screen[draft.screen.length - 1]!;
      if (Math.hypot(x - last[0], y - last[1]) < STROKE_STEP_PX * this.#dpr()) return;
      draft.screen.push([x, y]);
      draft.points = [...draft.points, world];
    }
    this.requestRender();
  }

  /**
   * {@link PointerHost}: the stroke's release (`commit`) or its cancellation. A pen or lasso is
   * decimated and stored; an arrow waits for its label (`arrowLabel`). A stroke too small to be one
   * — a click — leaves nothing.
   */
  endMark(commit: boolean): void {
    const draft = this.#markDraft;
    if (draft === null || draft.waiting) return;
    if (!commit) {
      this.cancelMark();
      return;
    }
    const dpr = this.#dpr();
    if (draft.kind === 'arrow') {
      const [tail, head] = draft.screen;
      if (
        head === undefined ||
        Math.hypot(head[0] - tail![0], head[1] - tail![1]) < ARROW_MIN_PX * dpr
      ) {
        this.cancelMark();
        return;
      }
      draft.waiting = true;
      const rect = this.paneRect(draft.viewId);
      this.#emit('arrowLabel', {
        viewId: draft.viewId,
        x: ((rect?.x ?? 0) + tail![0]) / dpr,
        y: ((rect?.y ?? 0) + tail![1]) / dpr,
      });
      this.requestRender();
      return;
    }
    this.#markDraft = null;
    const keep = decimateStroke(draft.screen, STROKE_TOLERANCE_PX * dpr);
    const points = keep.map((i) => draft.points[i]!);
    const spec: NewMark = { kind: draft.kind, points, normal: draft.normal, viewId: draft.viewId };
    const big =
      draft.kind === 'pen'
        ? points.length >= 2
        : points.length >= 3 && polygonAreaMm2(points, draft.normal) > 0;
    if (big) this.addMark(spec);
    else this.requestRender();
  }

  #emitMarks(): void {
    this.#emit('marks', [...this.#scene.marks]);
    this.requestRender();
  }

  // -------------------------------------------------------------------------------------------
  // §13's point highlight (2026-08-30). The render half of point editing: which point wears the
  // selection ring and which wears the hover one.
  // -------------------------------------------------------------------------------------------

  /**
   * Set the rings §7.2 draws — the selected point, the hot one, or neither.
   *
   * **Not on the §4.7 facade**, deliberately, and in the same class of member as `showGizmo` and
   * `gizmoAt`: the facade is what §8's "everything the UI can do must be reachable from the `Engine`
   * API alone" is about, and a *ring* is not something the UI does. It is what the engine's own
   * pointer layer shows while a tool is armed.
   *
   * By **array index**: this is the frame's key into the array the overlay pass walks, and the same
   * shape `DrawInput` carries. `null` clears. Nothing is validated here — an index past the end or a
   * layer that is not a points layer simply draws no ring, which is the behaviour the pass has to
   * have anyway for a highlight that goes stale between the set and the frame.
   *
   * The facade's `setPointSelection({ layerId, pointId })` resolves `points[].id` to an index and
   * calls this, and the armed hover hit test sets the hot half per pointer move. Selection is by id
   * because an index does not survive an edit (§4.4) — this method is the last step, not the
   * interface, and nothing outside the engine holds an index across a call.
   */
  setPointHighlight(
    highlight: {
      selection?: { layerId: LayerId; index: number } | null;
      hot?: { layerId: LayerId; index: number } | null;
    } | null
  ): void {
    // `'selection' in highlight` rather than `highlight.selection ?? …`: the *value* a caller
    // passes to clear one half is `null`, and `??` cannot tell that from "not mentioned". Without
    // this the hover ring could only ever be cleared by clearing the selection with it, and a
    // pointer leaving a contact would take the selection's ring away too (2026-08-30, P2).
    const selection =
      highlight === null
        ? null
        : 'selection' in highlight
          ? (highlight.selection ?? null)
          : this.#pointSelection;
    const hot =
      highlight === null ? null : 'hot' in highlight ? (highlight.hot ?? null) : this.#pointHot;
    // Nothing changed: no render request. A hover hit test runs per pointer move (P2), so this
    // guard is what keeps a pointer crossing one contact from being 60 redundant frames a second.
    const same = (
      a: { layerId: LayerId; index: number } | null,
      b: { layerId: LayerId; index: number } | null
    ): boolean =>
      a === null || b === null ? a === b : a.layerId === b.layerId && a.index === b.index;
    if (same(this.#pointSelection, selection) && same(this.#pointHot, hot)) return;
    this.#pointSelection = selection;
    this.#pointHot = hot;
    this.requestRender();
  }

  /** The selected point, as the frame carries it — by index (§13). */
  pointHighlight(): {
    selection: { layerId: LayerId; index: number } | null;
    hot: { layerId: LayerId; index: number } | null;
  } {
    return { selection: this.#pointSelection, hot: this.#pointHot };
  }

  // -------------------------------------------------------------------------------------------
  // §13's point tool — §4.7's five members, and §7.5's grammar (2026-08-30).
  //
  // The mode is the engine's for the reason measure mode is (`docs/DECISIONS.md`, 2026-08-28):
  // only the engine can turn a pane pixel into a world point, and §8 forbids the app deriving one.
  // Everything below is either that conversion, the hit test, or the bookkeeping that keeps a
  // selection pointing at the same *contact* across an edit.
  // -------------------------------------------------------------------------------------------

  /**
   * §7.5's point tool. See {@link Engine.setPointTool} — this is that member.
   *
   * Three things happen on the way in, and each is a decision stated in §7.5:
   * arming disarms measure mode (one click-consuming mode at a time); the layer's points are given
   * ids if they have none, so every later answer names a contact by a string that survives an edit;
   * and a selection belonging to a *different* layer is dropped, because it is not this tool's.
   */
  setPointTool(spec: PointToolSpec | null): void {
    if (spec === null) {
      this.#disarmPointTool('host');
      return;
    }
    const next: PointToolSpec = {
      layerId: spec.layerId,
      mode: spec.mode,
      ...(spec.template !== undefined ? { template: { ...spec.template } } : {}),
    };
    this.#arm({ kind: 'point', spec: next });
    this.#ensurePointIds(next.layerId);
    if (this.#pointSelectionId !== null && this.#pointSelectionId.layerId !== next.layerId) {
      this.setPointSelection(null);
    }
    this.requestRender();
  }

  /**
   * The disarm half of {@link Engine.setPointTool}, told **why** (§4.7's `PointToolEvent.reason`,
   * 2026-08-30).
   *
   * Private, and the public member is the `'host'` case, because the reason is not something a
   * caller supplies: it is which of the engine's own six routes ran. A host that re-arms has to
   * tell `Esc` (put it back) from measure mode (do not) from a scene load (wait for the layer),
   * and before this it could only guess from the layer list one event later.
   */
  #disarmPointTool(reason: 'esc' | 'measure' | 'load' | 'layer' | 'host' | 'mark'): void {
    const tool = this.#pointTool;
    if (tool === null) return;
    // §13 (2026-08-30, review): a drag still in flight is **committed** on the way out, never
    // dropped. `Esc` is not gated on "is a gesture running" — it cannot be, because it is the
    // documented `place` → `select` → off key and a user presses it with a button down — so a
    // disarm mid-drag used to discard `#pointDrag` and emit only `cleared`. Every intermediate
    // position had already been written into the layer and adopted by the host, and the commit
    // point never arrived: no undo entry, no dirty mark, an edit the user could neither see
    // flagged nor revert. Committing (rather than reverting to the press-time position) makes
    // `Esc` mid-drag mean exactly what `pointerup` means, which is the answer that leaves one
    // undo step per drag however the drag ended.
    //
    // Skipped when the grabbed point no longer resolves: `removeLayer` disarms *after* the layer
    // has gone and `Engine.load` replaces the scene, and there is nothing left to commit there.
    if (
      this.#pointDrag !== null &&
      this.#indexOfPointId(this.#pointDrag.layerId, this.#pointDrag.pointId) !== null
    ) {
      this.endPointDrag();
    }
    this.#armed = null;
    this.#pointDrag = null;
    const layerId = this.#pointSelectionId?.layerId ?? tool.layerId;
    this.#pointSelectionId = null;
    this.setPointHighlight(null);
    // `cleared` on every disarm, selection or not: it is the one event a module can hang
    // "the tool is no longer mine" on, and `Esc` in `select` mode arrives here.
    this.#emit('pointTool', { layerId, kind: 'cleared', pointId: null, index: -1, reason });
    this.requestRender();
  }

  /** What is armed, as a copy — §4.7. */
  pointTool(): PointToolSpec | null {
    const tool = this.#pointTool;
    if (tool === null) return null;
    return {
      layerId: tool.layerId,
      mode: tool.mode,
      ...(tool.template !== undefined ? { template: { ...tool.template } } : {}),
    };
  }

  /**
   * §4.7: which point a **CSS**-pixel pane coordinate would grab, without grabbing it.
   *
   * Since 2026-08-30 that includes a **ghost** the layer draws (§7.5), because a press there now
   * selects — this member answers what a press would find, and an answer that omitted the ghosts
   * would say a visible contact is not there. Whether the hit was a ghost is the pointer layer's
   * business and not §4.7's, so it is dropped here rather than added to the frozen
   * {@link PointSelection}: a host that needs it is asking about a gesture, and gestures are
   * `pointToolDown`'s.
   */
  pointAtScreen(viewId: ViewId, px: number, py: number): PointSelection | null {
    const dpr = this.#dpr();
    const hit = this.#pointAt(viewId, px * dpr, py * dpr);
    if (hit === null) return null;
    return { layerId: hit.layerId, pointId: hit.pointId, index: hit.index };
  }

  /**
   * §4.7: select by id, or clear with `null`.
   *
   * An id that no longer resolves **clears** rather than throwing or holding on: the ordinary way
   * for one to stop resolving is the user deleting that contact, and a selection that outlived its
   * point would put the ring on whatever took its index.
   */
  setPointSelection(sel: { layerId: LayerId; pointId: string } | null): void {
    if (sel === null) {
      const prev = this.#pointSelectionId;
      this.#pointSelectionId = null;
      this.setPointHighlight({ selection: null, hot: null });
      if (prev === null) return;
      this.#emit('pointTool', {
        layerId: prev.layerId,
        kind: 'cleared',
        pointId: null,
        index: -1,
        reason: 'selection',
      });
      return;
    }
    const index = this.#indexOfPointId(sel.layerId, sel.pointId);
    if (index === null) {
      this.setPointSelection(null);
      return;
    }
    this.#pointSelectionId = { layerId: sel.layerId, pointId: sel.pointId };
    this.setPointHighlight({ selection: { layerId: sel.layerId, index } });
    this.#emit('pointTool', {
      layerId: sel.layerId,
      kind: 'selected',
      pointId: sel.pointId,
      index,
    });
  }

  /** §4.7: the selection, re-resolved against the current `points[]`. */
  pointSelection(): PointSelection | null {
    const sel = this.#pointSelectionId;
    if (sel === null) return null;
    const index = this.#indexOfPointId(sel.layerId, sel.pointId);
    if (index === null) return null;
    return { layerId: sel.layerId, pointId: sel.pointId, index };
  }

  // -- the pointer layer's half (`PointerHost`; §7.5) -------------------------------------------

  /** {@link PointerHost}: which point-tool mode is armed, for the `#onDown` slot and the cursor. */
  get pointToolMode(): 'select' | 'place' | null {
    return this.#pointTool?.mode ?? null;
  }

  /**
   * {@link PointerHost}: a left press in a pane while the tool is armed, in **device** pixels.
   *
   * `'consumed'` — the press was the tool's and no gesture follows it: every click in `place` mode
   * (a 3D click that hit nothing places nothing, and is still swallowed — the mode is on, so it
   * must not fall through to "set the cursor"), a 3D `select` click, which selects but starts no
   * drag (v1 has no 3D point drag: that needs a points `PickItem` and a pick shader), and — since
   * 2026-08-30 — a 2D `select` click that hit a **ghost**.
   * `'grabbed'` — a 2D `select` click hit an **on-slice** point: it is now the selection and the
   * caller starts a `'point'` gesture. `'miss'` — nothing here; the press falls through to the
   * gizmo and the gesture machine, exactly as it did before the tool existed.
   *
   * **A ghost hit is select-only, and that asymmetry is deliberate** (§7.5). The contact is off
   * this slice, so there is no honest plane to drag it in: `pointToolDrag` would write the *pane's*
   * plane into a point that does not live there and silently move it. Selecting it is the useful
   * half — a host that jumps the cursor onto the selection (which is what §13.3's contact modules
   * do) brings the slice to the contact, and the very next press on it is an ordinary on-slice grab.
   * Because no gesture starts, **no `dragEnd` is emitted either**: `dragEnd` is a drag's commit
   * point and there was no drag, so a ghost click is one `selected` and nothing else. That is the
   * one place a `select`-mode click does not produce the `selected`/`dragEnd` pair §4.7 documents,
   * and it is stated there and in §7.5 rather than left to be discovered.
   */
  pointToolDown(
    viewId: ViewId,
    x: number,
    y: number,
    is3D: boolean
  ): 'consumed' | 'grabbed' | 'miss' {
    const tool = this.#pointTool;
    if (tool === null) return 'miss';
    if (tool.mode === 'place') {
      this.#placePoint(tool, viewId, x, y, is3D);
      return 'consumed';
    }
    const hit = this.#pointAt(viewId, x, y);
    if (hit === null) return 'miss';
    this.setPointSelection({ layerId: hit.layerId, pointId: hit.pointId });
    if (is3D || hit.ghost) return 'consumed';
    this.#pointDrag = { layerId: hit.layerId, pointId: hit.pointId, viewId };
    return 'grabbed';
  }

  /**
   * {@link PointerHost}: the hover half — the hot ring and the `grab` cursor.
   *
   * Runs **only while `select` mode is armed**, which is what keeps a per-move CPU hit test off
   * §8's 16 ms hover budget for every user who is not editing points. `place` mode has no hot
   * point: every click places, so there is nothing to be over.
   *
   * Returns whether a point is under the pointer, so the DOM layer can set the cursor without
   * asking a second time.
   */
  pointToolHover(viewId: ViewId | null, x: number, y: number): boolean {
    if (this.#pointTool?.mode !== 'select' || viewId === null) {
      this.setPointHighlight({ hot: null });
      return false;
    }
    const hit = this.#pointAt(viewId, x, y);
    this.setPointHighlight({
      hot: hit === null ? null : { layerId: hit.layerId, index: hit.index },
    });
    return hit !== null;
  }

  /**
   * {@link PointerHost}: one move of a `'point'` drag — the grabbed point goes to this pane pixel.
   *
   * Exact and in-plane: `worldAtScreen` is the pointer ray ∩ the pane's derived plane, so the
   * contact lands where the pointer is and its along-normal coordinate is the plane's. The `points`
   * array is **replaced**, never mutated — `derived/store.ts` keys the instance buffer on the
   * array's identity, so mutation would move the point in the scene and not on the screen.
   */
  pointToolDrag(viewId: ViewId, x: number, y: number): void {
    const drag = this.#pointDrag;
    if (drag === null || drag.viewId !== viewId) return;
    const layer = this.#pointsLayer(drag.layerId);
    if (layer === null) return;
    const index = this.#indexOfPointId(drag.layerId, drag.pointId);
    if (index === null) return;
    const world = this.worldAtScreen(viewId, x, y);
    if (world === null) return;
    const points = (layer.points ?? []).map((p, i) =>
      i === index ? { ...p, position: world } : p
    );
    this.updateLayer<PointsLayer>(drag.layerId, { points });
  }

  /**
   * {@link PointerHost}: the `'point'` gesture ended — **once**, from whichever exit ended it.
   *
   * The pointer layer forwards the machine's `end` from `#onUp`, from `#onCancel`
   * (`pointercancel`, and the window `blur` bound to it) and from the second-pointer branch of
   * `down()`. The scene has already moved; this is the commit point, and it is what makes one drag
   * one undo step and one dirty mark for the host.
   *
   * `setPointTool(null)` is the fourth caller (2026-08-30): disarming mid-drag — which `Esc` does,
   * and a module's own disarm can — commits through this same path before `cleared` is emitted, so
   * every exit from a drag is one of the two honest ones and none of them is half.
   */
  endPointDrag(): void {
    const drag = this.#pointDrag;
    if (drag === null) return;
    this.#pointDrag = null;
    const index = this.#indexOfPointId(drag.layerId, drag.pointId);
    const world =
      index === null ? undefined : this.#pointsLayer(drag.layerId)?.points?.[index]?.position;
    this.#emit('pointTool', {
      layerId: drag.layerId,
      kind: 'dragEnd',
      pointId: drag.pointId,
      index: index ?? -1,
      ...(world !== undefined ? { world } : {}),
      viewId: drag.viewId,
    });
  }

  /**
   * {@link PointerHost}: `Esc` while the tool is armed — `place` → `select` → off.
   *
   * Two steps rather than one because the two modes fail differently: a user who armed `place` by
   * mistake wants out of *placing*, not out of the tool, and a user who is done wants out
   * altogether. Handled in the engine's own keydown (before the "is the pointer over a pane" test)
   * for the reason `cancelMeasurement` is: the app's `keymap.ts` answers `Escape` unconditionally,
   * so "core first, module on null" could never deliver it here.
   *
   * Returns whether it consumed the key.
   */
  cancelPointTool(): boolean {
    const tool = this.#pointTool;
    if (tool === null) return false;
    if (tool.mode === 'place') {
      this.setPointTool({ ...tool, mode: 'select' });
      return true;
    }
    this.#disarmPointTool('esc');
    return true;
  }

  // -- the private half -------------------------------------------------------------------------

  /** The points layer with this id, or `null` — a layer that is not one answers `null`, not throws. */
  #pointsLayer(id: LayerId): PointsLayer | null {
    const layer = this.#scene.layers.find((l) => l.id === id);
    return layer !== undefined && layer.kind === 'points' ? layer : null;
  }

  /**
   * Which points layers a hit test may answer for in this pane.
   *
   * The armed layer alone while a tool is armed — a scene may hold a second points layer the tool
   * has no business editing — and every *visible* points layer otherwise, which is what makes
   * `pointAtScreen` useful to a host that has not armed anything.
   */
  #pointLayersFor(view: View): PointsLayer[] {
    const tool = this.#pointTool;
    const layers = this.#scene.layers.filter(
      (l): l is PointsLayer => l.kind === 'points' && visibleIn(l, view)
    );
    return tool === null ? layers : layers.filter((l) => l.id === tool.layerId);
  }

  /**
   * The hit test, in **device** pixels — `pointAtScreen`'s and the pointer layer's one path.
   *
   * Answers a {@link PointSelection} **plus** whether the hit was a ghost (§7.5, 2026-08-30). The
   * flag is internal on purpose: it decides the *grammar* of a press — select, or select and grab —
   * and that is `pointToolDown`'s question, not a member of the frozen selection type.
   */
  #pointAt(viewId: ViewId, x: number, y: number): (PointSelection & { ghost: boolean }) | null {
    const view = this.#store.view(viewId);
    const rect = this.paneRect(viewId);
    if (view === undefined || rect === null) return null;
    const layers = this.#pointLayersFor(view);
    if (layers.length === 0) return null;
    const uiScale = Math.max(1, Math.round(this.#dpr()));

    // Nearest wins between layers, with `pointAtPane`'s own rule applied across them too: an
    // on-slice hit outranks a ghost however much nearer the ghost's centre is. Without the second
    // clause a scene holding two points layers would answer differently from a scene holding one,
    // which is the kind of difference nobody would think to look for.
    let best: { layer: PointsLayer; hit: PointPaneHit } | null = null;
    const beats = (hit: PointPaneHit): boolean => {
      if (best === null) return true;
      if (hit.ghost !== best.hit.ghost) return !hit.ghost;
      return hit.distancePx < best.hit.distancePx;
    };
    if (isSliceView(view)) {
      const place = {
        view,
        cursor: paneCursor(view, this.#scene.cursor),
        anchor: planeAnchor(this.#store.bounds()),
        radiological: this.#scene.radiological,
        rect,
        uiScale,
      };
      for (const layer of layers) {
        // A standing solid is hit where its cut is drawn (§7.2), not at the file's position.
        const seat = this.#derived.seatOf(layer);
        const hit = pointAtPane(seat !== null ? sliceStandIn(layer, seat) : layer, place, x, y);
        if (hit !== null && beats(hit)) best = { layer, hit };
      }
    } else {
      // The 3D pane's projection is the one the **last frame** used, like `pick` (§7.2.3): a hit
      // test against a matrix nothing was drawn with would answer for a picture the user never saw.
      const viewProj = this.#lastViewProj.get(viewId);
      if (viewProj === undefined) return null;
      for (const layer of layers) {
        // The disc IS the target, in 3D as in 2D (2026-09-05). Since the 3D pane draws a `dot`
        // layer at `dotRadiusPx · uiScale` device pixels, a grab radius fixed at
        // `POINT_HIT_3D_PX` would be *smaller* than a marker a host asked to make big — a click
        // inside the disc that misses the point it is plainly on. `Math.max` keeps the floor: a
        // 2 px dot is still grabbable at the 14 px this pane has always used.
        const hitPx =
          layer.shape === 'dot'
            ? Math.max(POINT_HIT_3D_PX, dotRadiusPxOf(layer) * uiScale)
            : POINT_HIT_3D_PX;
        const seat = this.#derived.seatOf(layer);
        const centres = seat !== null ? standingCentres(layer, seat) : undefined;
        const hit = pointAtPane3D(layer, viewProj, rect, x, y, hitPx, centres);
        if (hit !== null && beats(hit)) best = { layer, hit };
      }
    }
    if (best === null) return null;
    return {
      layerId: best.layer.id,
      pointId: pointIdAt(best.layer, best.hit.index),
      index: best.hit.index,
      ghost: best.hit.ghost,
    };
  }

  /** Where a point with this id sits in the layer's array right now, or `null` (§4.4). */
  #indexOfPointId(layerId: LayerId, pointId: string): number | null {
    const layer = this.#pointsLayer(layerId);
    if (layer === null) return null;
    const points = layer.points ?? [];
    for (let i = 0; i < points.length; i += 1) {
      if (pointIdAt(layer, i) === pointId) return i;
    }
    return null;
  }

  /**
   * Give every point an id, once, when a tool arms on the layer (§4.4).
   *
   * Without this the tool's answers would be `p<index>` strings that are *not* in the scene, and a
   * scene saved mid-edit would come back with the selection naming a contact by an index it no
   * longer has. Existing ids are kept; the minted ones skip anything already taken, so a layer that
   * carries `c1`, `p0` and two blanks cannot end up with two `p0`s.
   */
  #ensurePointIds(layerId: LayerId): void {
    const layer = this.#pointsLayer(layerId);
    if (layer === null) return;
    const points = layer.points ?? [];
    if (points.every((p) => typeof p.id === 'string' && p.id.length > 0)) return;
    const taken = new Set(points.map((p) => p.id).filter((id): id is string => id !== undefined));
    let n = 0;
    const next = points.map((p) => {
      if (typeof p.id === 'string' && p.id.length > 0) return p;
      while (taken.has(`p${n}`)) n += 1;
      const id = `p${n}`;
      taken.add(id);
      return { ...p, id };
    });
    this.#pointSeq = Math.max(this.#pointSeq, n + 1);
    this.updateLayer<PointsLayer>(layerId, { points: next });
  }

  /** The next free `p<n>` in this layer — a placed point never reuses a name (§4.4). */
  #mintPointId(layer: PointsLayer): string {
    const taken = new Set((layer.points ?? []).map((_p, i) => pointIdAt(layer, i)));
    while (taken.has(`p${this.#pointSeq}`)) this.#pointSeq += 1;
    const id = `p${this.#pointSeq}`;
    this.#pointSeq += 1;
    return id;
  }

  /**
   * `place` mode's click: append `{ ...template, id, position }` and select it (§7.5).
   *
   * The world point is the same one every other click-consuming mode uses — the pointer ray ∩ the
   * pane's derived plane in 2D, §7.2.3's `pick` in 3D, where a click on nothing places nothing.
   *
   * It emits `placed` and **not** also `selected`: one click is one thing that happened, and a
   * host that wants the selection reads `pointId` off the same event.
   */
  #placePoint(tool: PointToolSpec, viewId: ViewId, x: number, y: number, is3D: boolean): void {
    const world = is3D
      ? (this.pick(viewId, x / this.#dpr(), y / this.#dpr())?.world ?? null)
      : this.worldAtScreen(viewId, x, y);
    if (world === null) return;
    this.#ensurePointIds(tool.layerId);
    const layer = this.#pointsLayer(tool.layerId);
    if (layer === null) return;
    const points = layer.points ?? [];
    const id = this.#mintPointId(layer);
    const index = points.length;
    this.updateLayer<PointsLayer>(tool.layerId, {
      points: [...points, { ...(tool.template ?? {}), id, position: world }],
    });
    this.#emit('pointTool', {
      layerId: tool.layerId,
      kind: 'placed',
      pointId: id,
      index,
      world,
      viewId,
    });
    // Selected, but silently: the placement is the event.
    this.#pointSelectionId = { layerId: tool.layerId, pointId: id };
    this.setPointHighlight({ selection: { layerId: tool.layerId, index }, hot: null });
  }

  /**
   * Re-find the selection after `points[]` changed — or clear it, with a `cleared` event.
   *
   * Called from `updateLayer` and `removeLayer`, which is every route an array can be replaced by:
   * the tool's own drag, a module's delete, an undo. The hover half is dropped rather than
   * re-resolved, because the next pointer move recomputes it and a hot ring left on an index that
   * now belongs to another contact is a lie about what is under the pointer.
   */
  #reconcilePointSelection(): void {
    const sel = this.#pointSelectionId;
    if (sel === null) {
      if (this.#pointHot !== null) this.setPointHighlight({ hot: null });
      return;
    }
    const index = this.#indexOfPointId(sel.layerId, sel.pointId);
    if (index === null) {
      this.#pointSelectionId = null;
      this.#pointDrag = null;
      this.setPointHighlight(null);
      this.#emit('pointTool', {
        layerId: sel.layerId,
        kind: 'cleared',
        pointId: null,
        index: -1,
        reason: 'selection',
      });
      return;
    }
    this.setPointHighlight({ selection: { layerId: sel.layerId, index }, hot: null });
  }

  /**
   * §7.6's "defaults from X.msh.opt": which layer fields the sidecar seeded, and its name.
   *
   * A-SHELL owns the chip and the one-click Reset; this is the metadata it needs, and it is derived
   * rather than stored — the same `seedMeshLayerFromOpt` that produced the layer, asked again. Reset
   * is `defaultMeshLayer` without the seeding, which the app reaches by patching the layer back to
   * the values the chip names.
   */
  optDefaults(datasetId: DatasetId): MshOptSeed | null {
    const ds = this.#store.dataset(datasetId);
    if (ds === undefined || ds.kind !== 'mesh') return null;
    const layer = this.#scene.layers.find(
      (l) => l.datasetId === datasetId && (l.kind === 'mesh' || l.kind === 'surface')
    ) as MeshLayer | SurfaceLayer | undefined;
    if (layer === undefined) return null;
    return layer.kind === 'surface'
      ? seedSurfaceLayerFromOpt(layer, ds).seed
      : seedMeshLayerFromOpt(layer, ds).seed;
  }

  /**
   * §7.5's preset normals, on a **2D** pane — the way back from oblique.
   *
   * `cameraPreset` is the 3D camera's `1..6`; this is its slice-view twin, and it is what makes the
   * oblique affordances safe to offer: a user who has rotated a pane into an unrecognisable
   * orientation needs one action that puts it back, and "reload the scene" is not it.
   */
  setSliceMode(viewId: ViewId, mode: SliceMode): void {
    const view = this.#store.view(viewId);
    if (view === undefined || !isSliceView(view)) return;
    this.setView(viewId, { mode, normal: presetNormal(mode), up: presetUp(mode) });
    this.requestRender();
  }

  // -----------------------------------------------------------------------------------------
  // Serialisation — §4.6 / P2-07. The relocate dialog is the app's half (§8).
  // -----------------------------------------------------------------------------------------

  /**
   * Where the scene file lives, for §4.6's "paths **relative to the scene file**".
   *
   * §4.7's `serialize()` takes no argument and is frozen, so the one thing the engine cannot derive —
   * where the host is about to write the file — is told to it instead. Left `null`, `serialize()`
   * measures relative paths from the datasets' own common directory, which is the best guess
   * available and is exactly right for the common case of a scene saved beside its data. `absPath` is
   * written either way, so nothing depends on this being set.
   */
  setSceneDir(dir: string | null): void {
    this.#sceneDir = dir;
  }

  get sceneDir(): string | null {
    return this.#sceneDir;
  }

  serialize(): ViewSpec {
    return toViewSpec(this.#scene, {
      sceneDir: this.#sceneDir,
      fingerprints: this.#fingerprints,
      sidecars: this.#sidecars,
    });
  }

  /**
   * §4.7's `load` — reuse current data, load missing files concurrently, restore layers as ready.
   *
   * The order is forced. `addDataset` hands back a fresh `DatasetId`, so the spec's ids are stale the
   * moment the first one lands: layers can only be recreated once the old→new map exists, and the
   * views' `layerVisibility` and `activeLayerId` only once the layers have theirs. Phase 1 restored
   * neither and could not have — `scene/serialize.ts` said so.
   *
   * `resolve` is §8's relocate hook: it returns the path to open for a `DatasetRef`, or `null` to
   * skip. A skipped dataset takes its layers with it (`remapLayer` returns `null`), so a partly
   * relocated scene opens as the part that resolved rather than as a scene full of layers pointing at
   * nothing. `scene/serialize.ts`'s `candidatePaths` is the "relative first, absolute fallback"
   * policy a host should try before it asks the user.
   */
  async load(
    input: ViewSpec,
    resolve: (r: DatasetRef) => string | null,
    signal?: AbortSignal
  ): Promise<void> {
    if (signal?.aborted || this.#destroyed)
      throw new DOMException('Scene load cancelled', 'AbortError');
    this.#cancelSceneLoad?.();
    this.#disarmPointTool('load');
    this.cancelMark();
    const spec = migrateViewSpec(input);
    const idMap = new Map<DatasetId, DatasetId>();
    const layerMap = new Map<LayerId, LayerId>();
    const paths = new Map(spec.datasets.map((ref) => [ref.id, resolve(ref)]));
    const retained = new Set<DatasetId>();
    for (const ref of spec.datasets) {
      const path = paths.get(ref.id);
      if (path == null) continue;
      const wanted = sidecarPathsFor(ref, path);
      const found = [...this.#scene.datasets.values()].find(
        (dataset) =>
          dataset.path === path &&
          JSON.stringify(this.#sidecars.get(dataset.id) ?? {}) === JSON.stringify(wanted)
      );
      if (found !== undefined) {
        idMap.set(ref.id, found.id);
        retained.add(found.id);
      }
    }
    const savedCamera = retained.size > 0 ? this.#scene.view3d.camera : null;
    // Reconcile current selection only: deselected datasets release their worker and GPU memory.
    for (const dataset of [...this.#scene.datasets.values()]) {
      if (!retained.has(dataset.id)) this.removeDataset(dataset.id);
    }
    for (const layer of [...this.#scene.layers]) this.removeLayer(layer.id);
    const owned = new Set<DatasetId>();
    const ready = new Set<DatasetId>();
    let activeRestored = false;
    let cancelled = signal?.aborted ?? false;
    const cancel = (): void => {
      cancelled = true;
      for (const id of owned) {
        if (!ready.has(id)) this.removeDataset(id);
      }
    };
    this.#cancelSceneLoad = cancel;
    signal?.addEventListener('abort', cancel, { once: true });
    const check = (): void => {
      if (cancelled || this.#destroyed)
        throw new DOMException('Scene load cancelled', 'AbortError');
    };
    // Camera and layout are established once, before the first dataset can render. Later arrivals
    // only remap layer visibility; they must not reset an orbit made while another file loads.
    const attachReady = (final = false): void => {
      check();
      let surfaceIndex = 0;
      for (const serialized of spec.layers) {
        // Reserve palette positions in document order, including surfaces still loading. Worker
        // completion order must not decide hemisphere colours during progressive restoration.
        const paletteIndex = surfaceIndex;
        if (
          serialized.kind === 'surface' ||
          (serialized.kind === 'mesh' && 'contourColor' in serialized)
        )
          surfaceIndex++;
        if (layerMap.has(serialized.id) || !isRestorableKind(serialized.kind)) continue;
        // An isolate depends on both the mesh and its label volume. Wait for that second dataset,
        // or restore the existing missing-reference fallback after all files settle.
        const dependency =
          serialized.kind === 'mesh'
            ? (serialized as unknown as MeshLayer).isolate?.labelVolume?.datasetId
            : undefined;
        if (!final && dependency !== undefined && !idMap.has(dependency)) continue;
        // A tracts layer may name a sampled field, which exists only once `samples` have replayed.
        if (
          !final &&
          serialized.kind === 'tracts' &&
          (spec.datasets.find((r) => r.id === serialized.datasetId)?.tract?.samples?.length ?? 0) >
            0
        )
          continue;
        const patch = remapLayer(serialized, idMap);
        if (patch === null) continue;
        const seeded =
          patch.kind === 'surface' && !('solidColor' in patch) && !('contourColor' in patch)
            ? {
                ...patch,
                solidColor: surfaceContourColor(paletteIndex),
                contourColor: surfaceContourColor(paletteIndex),
              }
            : patch;
        const created = this.addLayer(seeded as NewLayer);
        layerMap.set(serialized.id, created.id);
      }
      this.#store.reorderLayers(
        spec.layers.flatMap((layer) => {
          const id = layerMap.get(layer.id);
          return id === undefined ? [] : [id];
        })
      );
      const views = remapViews(spec, layerMap);
      this.#store.setView3D({
        ...this.#scene.view3d,
        layerVisibility: views.view3d.layerVisibility,
      });
      // A pane's layer-keyed fields, remapped to the layers that exist so far.
      const keyed = (pane: SliceView, saved: SliceView[] | undefined): SliceView => {
        const from = saved?.find((s) => s.id === pane.id);
        const next: SliceView = { ...pane, layerVisibility: from?.layerVisibility };
        if (from?.layerDisplay === undefined) delete next.layerDisplay;
        else next.layerDisplay = from.layerDisplay;
        return next;
      };
      this.#store.setSlices(this.#scene.slices.map((slice) => keyed(slice, views.slices)));
      if (this.#scene.compare !== undefined) {
        this.#store.setCompare(this.#scene.compare.map((pane) => keyed(pane, views.compare)));
      }
      const active = spec.activeLayerId === null ? null : layerMap.get(spec.activeLayerId);
      if (!activeRestored && active !== undefined) {
        this.#store.setActiveLayer(active);
        activeRestored = true;
      }
      this.#emit('layers', [...this.#scene.layers]);
      this.requestRender();
    };
    try {
      check();
      applyViewSpec(this.#store, spec, layerMap);
      if (savedCamera !== null)
        this.#store.setView3D({ ...this.#scene.view3d, camera: savedCamera });
      attachReady();
      const results = await Promise.allSettled(
        spec.datasets.map(async (ref) => {
          check();
          if (idMap.has(ref.id)) return;
          const path = paths.get(ref.id);
          if (path == null) return;
          const { fields, ...cars } = sidecarPathsFor(ref, path);
          // addDataset registers this worker synchronously before its first await. Keep pending
          // workers too, since they are not yet present in scene.datasets when New is pressed.
          owned.add(`ds${this.#nextId}`);
          if (ref.kind === 'tractogram') {
            this.#tractBudgets.set(path, {
              maxPoints:
                ref.tract?.maxPoints === undefined ? TRACT_DEFAULT_MAX_POINTS : ref.tract.maxPoints,
              seed: ref.tract?.seed ?? TRACT_DEFAULT_SEED,
            });
          }
          const ds = await this.addDataset(
            Object.keys(cars).length > 0
              ? { kind: 'path', path, sidecars: cars }
              : { kind: 'path', path }
          );
          check();
          for (const field of fields ?? []) {
            if (ds.kind === 'volume') break;
            try {
              if (ds.kind === 'mesh') {
                await this.attachSurfaceData(ds.id, { kind: 'path', path: field });
              } else {
                await this.attachTractFile(ds.id, { kind: 'path', path: field });
              }
            } catch {
              /* Optional sidecars remain best-effort. */
            }
            check();
          }
          idMap.set(ref.id, ds.id);
          ready.add(ds.id);
          attachReady();
        })
      );
      check();
      const sampleFailures: string[] = [];
      for (const ref of spec.datasets) {
        const tractogramId = idMap.get(ref.id);
        if (ref.kind !== 'tractogram' || tractogramId === undefined) continue;
        for (const sample of ref.tract?.samples ?? []) {
          check();
          const sourceId = idMap.get(sample.sourceId);
          if (sourceId === undefined) {
            sampleFailures.push(`${ref.name}: ${sample.name ?? 'a sampled field'} has no source`);
            continue;
          }
          const held = this.#scene.datasets.get(tractogramId);
          if (held?.kind === 'tractogram' && held.samples.some((s) => s.name === sample.name))
            continue;
          try {
            await this.sampleTracts({ ...sample, tractogramId, sourceId });
          } catch (e) {
            sampleFailures.push(`${ref.name}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      }
      check();
      attachReady(true);
      // Files finish in any order; the list returns to the document's, so a re-save writes it unchanged.
      for (const ref of spec.datasets) {
        const id = idMap.get(ref.id);
        const ds = id === undefined ? undefined : this.#scene.datasets.get(id);
        if (id === undefined || ds === undefined) continue;
        this.#scene.datasets.delete(id);
        this.#scene.datasets.set(id, ds);
      }
      this.#emit('datasets', [...this.#scene.datasets.values()]);
      this.#emit('measurements', [...this.#scene.measurements]);
      this.#emit('marks', [...this.#scene.marks]);
      this.#emit('cursor', this.#scene.cursor);
      const failures = results.flatMap((result, index) =>
        result.status === 'rejected'
          ? [
              `${spec.datasets[index]?.name ?? 'Dataset'}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`,
            ]
          : []
      );
      failures.push(...sampleFailures);
      if (failures.length > 0) throw new Error(failures.join('; '));
    } finally {
      signal?.removeEventListener('abort', cancel);
      if (this.#cancelSceneLoad === cancel) this.#cancelSceneLoad = null;
    }
  }

  destroy(): void {
    this.#cancelSceneLoad?.();
    this.#destroyed = true;
    if (this.#raf !== 0 && typeof globalThis.cancelAnimationFrame === 'function') {
      globalThis.cancelAnimationFrame(this.#raf);
    }
    this.#pointer?.dispose();
    this.#interaction.cancel();
    this.#cuts.dispose();
    for (const id of [...this.#workers.keys()]) this.#teardown(id);
    for (const rt of this.#layers.values()) rt.dispose();
    for (const owned of this.#iso3d.values()) for (const rt of owned.values()) rt.dispose();
    this.#iso3d.clear();
    this.#layers.clear();
    this.#renderer.dispose();
    this.#derived.dispose();
    this.#gpu.dispose();
    this.#timer.dispose();
    this.#listeners.clear();
    // Two maps that describe GL objects which no longer exist.
    this.#lastViewProj.clear();
    this.#lastRects.clear();
  }
}

/** A probe row that actually says something — anything beyond the layer's own name. */
function hasProbeContent(row: ProbeRow): boolean {
  return (
    row.value !== undefined ||
    row.voxel !== undefined ||
    row.elementId !== undefined ||
    row.streamline !== undefined ||
    row.labelId !== undefined
  );
}

function isIdentity(m: mat4): boolean {
  return m.every((v, i) => Math.abs(v - (i % 5 === 0 ? 1 : 0)) < 1e-9);
}

function dist3(a: vec3, b: vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export { camera3dMatrices, sliceBasis };
