import type { SceneRequest, SceneSnapshot } from '../../../shared/scene-api-protocol';
/**
 * The only place the shell talks to the `Engine` (§8: "Everything the UI can do must be reachable
 * from the `Engine` API alone. No logic in React.").
 *
 * React components call methods on this object and read the store; they never hold an `Engine`. That
 * keeps two properties testable without a DOM: every user action is a §4.7 call, and every piece of
 * rendered state came from an engine event.
 *
 * The one piece of real sequencing here is the load queue. `addDataset` resolves at the *end* of a
 * load while `progress` carries the `datasetId` from the first phase, so a card exists before it knows
 * its own id — and Cancel can be pressed in that window. Loads therefore run **one at a time**: with
 * worker-per-dataset (§5 rule 1), two 492 MB meshes in flight is two wasm heaps at once (§9.2), and
 * sequencing also makes "this progress event belongs to the one unbound card" unambiguous.
 */

import type {
  Camera3D,
  CameraPreset,
  CoordSpaceOption,
  CoordSpaceRef,
  Dataset,
  DatasetId,
  DatasetRef,
  Engine,
  Iso3dStatus,
  Layer,
  LayerId,
  LayoutKind,
  LoadProgress,
  AnnotationRef,
  Mark,
  MeshDataset,
  MeshLayer,
  NewLayer,
  PointsLayer,
  PointToolEvent,
  ProbeResult,
  ScreenshotOptions,
  Stats,
  SurfaceLayer,
  TemplateSpace,
  TractSampleSpec,
  TractsLayer,
  TractStyleInfo,
  vec3,
  View,
  ViewId,
  ViewSpec,
  VolumeDisplayOverride,
  VolumeLayer,
} from '@tetravox/engine';
import { tractFieldScale } from '@tetravox/engine';
import { allLooks, orderedLooks, paneBase, pickLook, thumbKey } from '../lib/looks';
import type { LookId } from '../lib/looks';
import {
  measurementFocus,
  parseTextAffine,
  // Modules (2026-08-30, §13.1): the §4.3 bounded local read `host.scene.peakCentroid` is.
  peakCentroid,
  // §4.3's third read shape, appended 2026-09-03 with `host.scene.sampleVolume`.
  MAX_SAMPLE_POINTS,
  sampleVolumeAt,
  sidecarPathsFor,
  subjectToMniAffine,
} from '@tetravox/engine';
import type { CoordSpace, DialogKind, RelocateRow, SettingsTab, UiStore } from './store';

/**
 * How many points `host.scene.sampleVolume` does between yields (2026-09-03).
 *
 * 65,536 trilinear samples is ~1 ms, so 2,000,000 points is ~31 slices — under a frame budget each,
 * never the reason one drops.
 */
const MODULE_SAMPLE_CHUNK = 65_536;

/**
 * `host.capture.setView`'s anatomical names → §7.5's own preset letters (2026-09-03). Written out
 * rather than derived from the first letter: `'posterior'` and `'anterior'` would both be `A`.
 */
const MODULE_VIEW_PRESETS: Record<string, CameraPreset> = {
  anterior: 'A',
  posterior: 'P',
  left: 'L',
  right: 'R',
  superior: 'S',
  inferior: 'I',
};
import type { ScreenshotDefaults } from '../../../preload/index';
import {
  activeLayer,
  collapseAllAction,
  datasetOf,
  layersTopFirst,
  pruneCollapsed,
  readoutPoint,
  sameSpace,
  selectedPanelTab,
  templateSource,
  WORLD_SPACE,
} from './store';
import { requestFromPath } from '../open/sources';
import type { OpenRequest } from '../open/sources';
import type { Command } from '../keyboard/keymap';
import {
  COMPARE_PANES,
  TOOLBAR_LAYOUTS,
  layoutCells,
  migrateSpecLayout,
  nextLayout,
} from '../lib/layout';
import { clampPanelWidth, savePanelPrefs } from '../lib/panels';
import { composeFigure, type FigureOptions, type FigurePanel } from '../lib/figure';
import * as loads from '../lib/loads';
import * as toasts from '../lib/toasts';
import { pushFrame } from '../lib/metrics';
import { formatTriple, parseTriple } from '../lib/coords';
import { readPngInfo } from '../lib/png';
import { baseName, hemisphereOf, isSurfaceDataName, isTractDataName } from '../lib/sidecars';
import {
  defaultScenePath,
  dirName,
  layersToRestore,
  parseScene,
  relocationCandidates,
  // Modules (2026-08-30, §13.2), appended: the blocks a scene file carried.
  sceneExtensions,
  serialiseScene,
} from '../lib/scene';
import { formatLut, fromLabelEntries, lutFileName } from '../lib/lut';
import type { LutEntry, LutFormat } from '../lib/lut';
import { bridge } from '../bridge';
// A-PROPS, appended: the clip-plane 'follow cursor' arithmetic, kept pure and unit-tested beside the
// editor that offers it (§8 forbids logic in React, not a pure function the controller calls).
import {
  adjacentFieldKey,
  anyPlaneFollowsCursor,
  fieldKey,
  planesThroughCursor,
  selectField,
  setClipFollowsCursor,
} from '../panels/layers/mesh/state';
import type { RegionStat, SelectionState } from '../panels/regions/regions';
import type {
  ModuleActionResult,
  ModuleProgress,
  ModuleStatus,
  SampleProgress,
  SceneCommand,
  UpdateStatus,
} from '../bridge';
import type { SubjectSpacesReply, SurfaceSpacesReply } from '../../../preload/index';
import { applyTheme, enginePatch, isThemeChoice, resolveTheme } from '../theme/theme';
import type { ThemeChoice } from '../theme/theme';
// Modules (2026-08-30, §13). Appended per the shared-file rule. Nothing here names a module: the
// shell reads every module-specific fact out of a manifest.
import type { ComponentType } from 'react';
import type { ModuleManifest } from '../../../modules/manifest-types';
import { manifestFor } from '../../../modules/manifests';
import { MODULES, enabledModules, registrationFor, setInstalledModules } from '../modules/registry';
// Extensions (§13.8, 2026-08-30): the loader for modules that arrived from outside the build, and
// the manifest fetch `main.tsx` runs at boot — an install changes the disk, so it runs again here.
import { registrationsFor } from '../modules/installed';
import { loadInstalledManifests } from '../modules/installedBoot';
import type { ModuleRegistration } from '../modules/registry';
import { createModuleHost, disposeModuleHost } from '../modules/hostImpl';
import type { ModuleHostDeps } from '../modules/hostImpl';
import { ModuleHostError } from '../modules/host';
import type {
  ExtensionBlock,
  ModuleHost,
  ModuleInstance,
  ModulePlacement,
  ModuleSceneEvent,
  ModuleTracts,
} from '../modules/host';
import { resolveModuleKey } from '../modules/keys';
import type { ModuleKeyEvent } from '../modules/keys';
import { readerClaim } from '../modules/readers';
import type { ReaderClaim } from '../modules/readers';
import { instantiateSiblings } from '../modules/siblings';
import { createHostFiles } from '../modules/hostFiles';
import { moduleOfLayer } from '../modules/ownership';
import { anyModuleDirty, dirtyModuleIds } from './store';

/** A fresh identity `mat4`, for a `TemplateSpace` that carries only a warp (directed task 8). */
function identityMat4(): Float32Array {
  const m = new Float32Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

/** Squared-free distance, for the two "is this still the point we asked about" checks above. */
function dist3(a: vec3, b: vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'io';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A request plus the ticket of the card that is already on screen for it. */
type QueuedRequest = OpenRequest & { ticket: number; plain: boolean };

/**
 * One live module (§13.10): what `activate` built, and where its panel is showing.
 *
 * `placement` is mutable state on the session rather than a second map, so "which module is in the
 * slot" is answered by the same object that holds the instance — there is no arrangement in which
 * the two disagree.
 */
interface ModuleSession {
  manifest: ModuleManifest;
  host: ModuleHost;
  instance: ModuleInstance;
  placement: ModulePlacement;
}

/** §4.5: every unlinked slice pane's own point, by view id. */
function paneCursorsOf(views: ReadonlyArray<View>): Record<ViewId, vec3> {
  const out: Record<ViewId, vec3> = {};
  for (const v of views) if ('cursor' in v && v.cursor !== undefined) out[v.id] = v.cursor;
  return out;
}

export class ShellController {
  private readonly unsubscribers: (() => void)[] = [];
  private queue: QueuedRequest[] = [];
  /** Per-vertex files waiting for the surfaces queued ahead of them (`open`). */
  private readonly deferredSurfaceData: OpenRequest[] = [];
  private readonly deferredTractData: OpenRequest[] = [];
  private draining = false;
  private inflight: { ticket: number; datasetId: DatasetId | null } | null = null;
  /** Directed task 8: what main found beside each volume, so the warps can be loaded on demand. */
  private readonly subjectSpaceFiles = new Map<DatasetId, SubjectSpacesReply>();
  /** In-flight (or finished) deformation-field loads, so selecting the space twice loads once. */
  private readonly fieldLoads = new Map<DatasetId, Promise<void>>();
  /** Surfaces whose fsaverage correspondence has been attempted, so a re-render does not retry. */
  private readonly fsaverageAttached = new Set<DatasetId>();
  /** Sphere / fsaverage-surface datasets by path — one load per file, however many surfaces use it. */
  private readonly helperDatasets = new Map<string, DatasetId>();
  private readonly helperLoads = new Map<string, Promise<DatasetId | null>>();
  private ticketSeq = 0;
  private sceneLoad: AbortController | null = null;
  private toastSeq = 0;
  /**
   * Guards `loadTheme`'s screenshot-defaults merge (directed task: unified settings, 2026-08-28)
   * against a race with a caller that edits `screenshotOptions` before that `settings()` round trip
   * resolves — `setScreenshotOptions`/`setScreenshotDefaults` flip this, and a merge that has
   * already lost the race for the user's edit must not clobber it back to the persisted default.
   */
  private screenshotOptionsTouched = false;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  /** The `prefers-color-scheme` subscription, live only while the choice is `'system'`. */
  private themeMedia: { query: MediaQueryList; off: () => void } | null = null;

  constructor(
    private readonly engine: Engine,
    private readonly store: UiStore,
    private readonly now: () => number = () => performance.now()
  ) {}

  // ------------------------------------------------------------------------------------------
  // Lifecycle
  // ------------------------------------------------------------------------------------------

  attach(): void {
    const { engine, store } = this;

    // §8 lists colour bars as chrome of the running product, and ROADMAP Phase 2 makes them
    // "required in screenshots". `scene/defaults.ts` starts them **off** and nothing may change an
    // existing default there — it would move every golden that layer appears in — so the app turns
    // them on for its own scene, once, at attach. The toolbar's `Bars` button is the way back off.
    // Before this, `annotations.colorbars` was false and `setAnnotations` was called from exactly
    // one place (`toggleCrosshair`), so a colour bar could not be seen in the product at all: a
    // mesh coloured by `TI_max` over [1.09e-12, 10.29] was a flat blue head with no scale.
    engine.setAnnotations({
      colorbars: store.getState().colorbars,
      // Directed task 10: same argument as the colour bars above — the engine default stays off so
      // §11's goldens do not move, and the app turns both on for its own scene, once, at attach.
      scaleBar: store.getState().scaleBar,
      orientationCube: store.getState().orientationCube,
    });
    store.setState({
      status: 'ready',
      caps: engine.caps,
      radiological: engine.scene.radiological,
      crosshair: engine.scene.annotations.crosshair,
      colorbars: engine.scene.annotations.colorbars,
      scaleBar: engine.scene.annotations.scaleBar,
      orientationCube: engine.scene.annotations.orientationCube,
      cursor: engine.scene.cursor,
      layoutKind: engine.scene.layout.kind,
      cells: engine.scene.layout.cells,
      activeViewId: engine.scene.layout.cells[0] ?? null,
      quality: engine.scene.quality.name,
      comparePanes: [...(engine.scene.compare ?? [])],
      paneCursors: paneCursorsOf(engine.views),
    });
    // The theme, before anything is drawn: `setThemeChoice` reaches both the CSS variables and
    // `Engine.setTheme`, so the first frame carries the right chrome rather than flipping to it.
    // `loadTheme` then corrects the choice from `settings.json` if the user picked one — a promise,
    // and harmless to be late for, because main opened the window in that same theme's background.
    this.setThemeChoice(this.store.getState().themeChoice, { persist: false });
    void this.loadTheme();
    this.syncLayers();
    this.reprobeCursor();

    this.unsubscribers.push(
      engine.on('datasets', (datasets: Dataset[]) => {
        store.setState({ datasets: [...datasets], heapBytes: this.readHeap(datasets) });
        this.markDirty();
      }),
      engine.on('layers', () => {
        this.hideNewLayersInCompare();
        this.syncLayers();
        this.refreshThumbnails();
        this.markDirty();
      }),
      engine.on('cursor', (world: vec3) => {
        store.setState({ cursor: world, coordDraft: null });
        store.setState({ cursorProbe: engine.probe(readoutPoint(store.getState())) });
        this.markDirty();
      }),
      // §4.5 (2026-12-12): an unlinked pane's own point moved, or a pane was linked or unlinked.
      engine.on('paneCursor', ({ viewId, world }) => {
        const paneCursors = { ...store.getState().paneCursors };
        if (world === null) delete paneCursors[viewId];
        else paneCursors[viewId] = world;
        store.setState({ paneCursors });
        if (store.getState().activeViewId === viewId) {
          store.setState({
            coordDraft: null,
            cursorProbe: engine.probe(readoutPoint(store.getState())),
          });
        }
        this.markDirty();
      }),
      // Directed task 8: an async mesh row (`locate`, `nearestVertex`) landed for a point that is
      // still the cursor or the hover. Only the probe is replaced — not the cursor, and not the
      // coordinate bar's draft, which the `cursor` handler clears and a user may be mid-way through.
      engine.on('probe', ({ world, result }: { world: vec3; result: ProbeResult }) => {
        const state = store.getState();
        if (state.hover !== null && dist3(state.hover, world) < 1e-6) {
          store.setState({ hoverProbe: result });
        }
        if (dist3(readoutPoint(state), world) < 1e-6) store.setState({ cursorProbe: result });
        // Modules (§13.1): the same edge, fanned out to whoever subscribed. It rides the existing
        // subscription rather than a second one so a module and the info panel see one probe in one
        // order, and it is emitted unconditionally — the two `setState`s above are about the app's
        // *cursor* and *hover*, while a module asked for the probe itself.
        this.emitProbe({ world, result });
      }),
      engine.on('hover', (world: vec3 | null) => {
        store.setState({
          hover: world,
          hoverProbe: world === null ? null : engine.probe(world),
        });
      }),
      engine.on('progress', (progress) => this.onProgress(progress)),
      engine.on('frame', (frame) => {
        store.setState((s) => ({
          metrics: pushFrame(s.metrics, { at: this.now(), cpuMs: frame.cpuMs, gpuMs: frame.gpuMs }),
          quality: frame.quality,
        }));
        // §4.5's cameras have no event of their own, and a pan / orbit / dolly is exactly what
        // draws at `interacting` quality (§7.2). That makes an interacting frame the one signal the
        // app already receives for "the user is moving a camera", which is a scene change like any
        // other (directed task 13).
        if (frame.quality === 'interacting') this.markDirty();
        // §7.5: a 4D frame's Stats arrive with its texture, after the step that asked for it, and
        // that texture's first draw is the only event marking the moment; the histogram follows here.
        const frameStats = this.frameStatsNow();
        if (frameStats !== null) store.setState({ frameStats });
        // A right-drag re-windows a pane's own look in the engine (§4.5); the pane badge follows.
        const looks = JSON.stringify(engine.scene.compare?.map((p) => p.layerDisplay) ?? null);
        if (looks !== this.paneLooks) {
          this.paneLooks = looks;
          store.setState({ comparePanes: [...(engine.scene.compare ?? [])] });
        }
      }),
      engine.on('quality', (quality) => store.setState({ quality: quality.name })),
      // Directed task 11: the measurement list. Its own event, so a click in measure mode does not
      // rebuild the layer panel (see `EngineEvents.measurements`).
      engine.on('measurements', (measurements) => {
        this.notePlaced(measurements);
        store.setState({ measurements });
        this.dropStaleSelection();
      }),
      // 2026-12-12: the marks and the arrow waiting for its label, like `measurements`.
      engine.on('marks', (marks) => {
        this.notePlaced(marks);
        store.setState({ marks });
        this.dropStaleSelection();
      }),
      engine.on('arrowLabel', (arrowLabel) => store.setState({ arrowLabel })),
      engine.on('error', (error) => this.onEngineError(error)),
      // Modules (2026-08-30, §13.1), appended: §7.5's point tool, forwarded to the module in the
      // slot. Not a store projection — a `dragEnd` is an edge, and the store holds no point-tool
      // state to diff — so it travels like `measurements`: one engine subscription, fanned out to
      // whoever asked for it.
      engine.on('pointTool', (event: PointToolEvent) => this.emitPointTool(event))
    );

    // §8: "fps = frames drawn in the last second (0 when idle is correct under render-on-demand)".
    // Nothing re-renders when nothing is drawn, so the decay to zero needs its own heartbeat.
    this.tickTimer = setInterval(() => {
      store.setState((s) => ({
        tick: s.tick + 1,
        loads: loads.pruneCards(s.loads, this.now()),
        toasts: toasts.pruneToasts(s.toasts, this.now()),
      }));
    }, 500);

    // Extensions (§13.8, 2026-08-30), appended: the manifests were registered before the first paint
    // (`installedBoot.ts`); this is the half that needs a controller, because a module whose file
    // will not load has to reach a toast and a card. A launch with none is one `moduleStatuses()`
    // round trip that answers `[]`.
    void this.refreshInstalledModules();
  }

  detach(): void {
    this.sceneLoad?.abort();
    this.sceneLoad = null;
    // §13.1: a module's lifetime is the controller's. `Shell.tsx` detaches on unmount and on an
    // engine swap, and a module left holding a disposed engine would be a module drawing into it.
    // Every session, not just the docked one (§13.10) — a popped-out module outlives the slot but
    // not the controller.
    for (const id of [...this.moduleSessions.keys()]) this.deactivateModule(id);
    for (const off of this.unsubscribers.splice(0)) off();
    if (this.tickTimer !== null) clearInterval(this.tickTimer);
    this.tickTimer = null;
    this.themeMedia?.off();
    this.themeMedia = null;
  }

  private readHeap(datasets: readonly Dataset[]): Record<DatasetId, number> {
    const out: Record<DatasetId, number> = {};
    for (const dataset of datasets) {
      const bytes = this.engine.heapBytes(dataset.id);
      if (bytes !== undefined) out[dataset.id] = bytes;
    }
    return out;
  }

  private syncLayers(): void {
    const { engine, store } = this;
    const layers = [...engine.scene.layers];
    // §4.4's `iso3d` progress travels on this event, because a derived surface is not a row in
    // `Scene.layers` and has no event of its own — the engine emits `layers` when one starts or
    // finishes building (directed task 2, 2026-08-28).
    const iso3dPending: Record<LayerId, Iso3dStatus> = {};
    for (const layer of layers) {
      if (layer.kind !== 'volume') continue;
      const status = engine.iso3dStatus(layer.id);
      if (status.total > 0) iso3dPending[layer.id] = status;
    }
    store.setState((s) => ({
      layers,
      activeLayerId: engine.scene.activeLayerId,
      datasets: [...engine.scene.datasets.values()],
      iso3dPending,
      // A-COLLAPSE: forget the disclosure of a layer that is gone, so closing and reopening a
      // dataset does not resurrect a collapsed row. `pruneCollapsed` returns the same object when
      // there is nothing to drop, which keeps the panel from re-rendering on every layers event.
      collapsedLayers: pruneCollapsed(s.collapsedLayers, layers),
    }));
    this.reprobeCursor();
  }

  private reprobeCursor(): void {
    const { engine, store } = this;
    const state = store.getState();
    store.setState({
      cursorProbe: engine.probe(readoutPoint(state)),
      hoverProbe: state.hover === null ? null : engine.probe(state.hover),
    });
  }

  // ------------------------------------------------------------------------------------------
  // Opening
  // ------------------------------------------------------------------------------------------

  /**
   * Queue one or more datasets. Cards appear immediately, in request order. `plain` is a job's: its
   * layers start from the engine's defaults alone, without {@link openingLook}.
   */
  open(requests: readonly OpenRequest[], { plain = false }: { plain?: boolean } = {}): void {
    // Per-vertex data for a surface (a `.annot`, a morph file, a data-only GIfTI) is not a dataset:
    // it is attached to an open surface (§4.7's `attachSurfaceData`, 2026-09-06). Routed here so
    // that ⌘O, a drop, argv and `open-file` all take one path — the same reason `sources.ts` gives.
    //
    // Deferred until the queue has drained, not attached at once: ⌘O with `lh.pial.gii` and
    // `lh.ernie_DK40.annot` both selected — or both on argv — must attach the second to the first,
    // which has not loaded yet when this runs.
    this.deferredSurfaceData.push(...requests.filter((r) => isSurfaceDataName(r.name)));
    this.deferredTractData.push(...requests.filter((r) => isTractDataName(r.name)));
    requests = requests.filter((r) => !isSurfaceDataName(r.name) && !isTractDataName(r.name));
    if (requests.length === 0) {
      void this.drain();
      return;
    }
    const now = this.now();
    const cards = requests.map((r) => loads.newCard(++this.ticketSeq, r.name, r.path, now));
    this.queue.push(
      ...requests.map((r, i) => ({ ...r, ticket: (cards[i] as loads.LoadCard).ticket, plain }))
    );
    this.store.setState((s) => ({ loads: [...s.loads, ...cards] }));
    void this.drain();
  }

  /**
   * The layer panel's "Attach file…": per-vertex files for **this** layer's surface. The dialog
   * route exists because the ⌘O route has to guess the surface — by the active layer, then by
   * hemisphere prefix, then by whichever open surface has the right vertex count — and a user
   * with `lh.central` and `lh.pial` both open should not have to.
   */
  async chooseSurfaceData(layerId: LayerId): Promise<void> {
    const layer = this.store.getState().layers.find((l) => l.id === layerId);
    if (layer === undefined) return;
    const opened = await bridge().openSurfaceDataDialog();
    for (const item of opened) {
      const request = await requestFromPath(item.path);
      if (request !== null) await this.attachSurfaceData(request, layer.datasetId);
    }
  }

  /**
   * Attach one per-vertex file. With a `target`, that surface and no other; without one, the
   * open surfaces in order of likelihood — the active layer's, then those sharing the file's
   * `lh.`/`rh.` prefix, then the rest — and the worker's vertex-count check decides. Every failure
   * message names both counts, so the toast after the last candidate says what did not fit.
   *
   * On success every mesh layer of that surface is recoloured by what arrived: `colorMode:'label'`
   * with the new table for an annotation, the field with a re-seeded scale for a scalar. Opening
   * an overlay *is* asking to see it; the open-time seeding leaves `colorMode` alone because there
   * the user asked to see the surface, not its table.
   */
  /** §6.3.1: sample, then show the new field on the layer that asked. */
  async sampleTracts(
    spec: TractSampleSpec,
    layerId: LayerId,
    onProgress?: (done: number, total: number) => void
  ): Promise<void> {
    try {
      const field = await this.engine.sampleTracts(spec, onProgress);
      this.store.setState({ datasets: [...this.engine.scene.datasets.values()] });
      this.engine.updateLayer<TractsLayer>(layerId, {
        colorMode: 'vertex',
        field: field.name,
        scale: tractFieldScale(field),
      });
    } catch (error: unknown) {
      this.toast('parse', spec.name ?? 'sample', errorMessage(error));
    }
  }

  async setTractBudget(id: DatasetId, maxPoints: number | null): Promise<void> {
    try {
      await this.engine.setTractBudget(id, maxPoints);
      this.store.setState({ datasets: [...this.engine.scene.datasets.values()] });
    } catch (error: unknown) {
      this.toast('parse', id, errorMessage(error));
    }
  }

  tractStyleInfo(layerId: LayerId): TractStyleInfo | null {
    return this.engine.tractStyleInfo(layerId);
  }

  /** The Regions section's "Load names…" (§7.6). */
  async chooseLabelNames(layerId: LayerId): Promise<void> {
    const layer = this.store.getState().layers.find((l) => l.id === layerId);
    if (layer === undefined) return;
    const [item] = await bridge().openLabelNamesDialog();
    if (item === undefined) return;
    const request = await requestFromPath(item.path);
    if (request === null) return;
    try {
      await this.engine.attachLabelNames(layer.datasetId, request.source);
      this.store.setState({ datasets: [...this.engine.scene.datasets.values()] });
    } catch (error: unknown) {
      this.toast('parse', baseName(item.path), errorMessage(error));
    }
  }

  /** The tract panel's "Attach file…": data for **this** layer's tractogram. */
  async chooseTractData(layerId: LayerId): Promise<void> {
    const layer = this.store.getState().layers.find((l) => l.id === layerId);
    if (layer === undefined) return;
    const opened = await bridge().openTractDataDialog();
    for (const item of opened) {
      const request = await requestFromPath(item.path);
      if (request !== null) await this.attachTractData(request, layer.datasetId);
    }
  }

  /**
   * One sidecar. With a `target`, that tractogram; without one, the active layer's first and then
   * whichever open tractogram it fits. The worker checks every streamline's length, so a `.tsf` from
   * another tractogram is refused rather than painted on the wrong streamlines.
   */
  private async attachTractData(request: OpenRequest, target: DatasetId | null): Promise<void> {
    const state = this.store.getState();
    const active = activeLayer(state)?.datasetId;
    const tracts = state.datasets
      .filter((d) => d.kind === 'tractogram' && (target === null || d.id === target))
      .sort((a, b) => Number(b.id === active) - Number(a.id === active));
    if (tracts.length === 0) {
      this.toast('unsupported', request.name, 'open the tractogram it belongs to first');
      return;
    }
    let lastError = '';
    for (const ds of tracts) {
      try {
        const added = await this.engine.attachTractFile(ds.id, request.source);
        this.store.setState({ datasets: [...this.engine.scene.datasets.values()] });
        const names = added.map((f) => f.name).join(', ');
        this.toast('info', request.name, `Attached ${names} to ${ds.name}`);
        return;
      } catch (error: unknown) {
        lastError = errorMessage(error);
      }
    }
    this.toast('parse', request.name, lastError);
  }

  private async attachSurfaceData(request: OpenRequest, target: DatasetId | null): Promise<void> {
    const state = this.store.getState();
    // Every mesh can take one — the worker checks the node count, and a tet mesh's node field is
    // as drawable as a surface's — but a surface is the likely home, so surfaces rank first.
    const surfaces = state.datasets
      .filter((d): d is MeshDataset => d.kind === 'mesh' && d.nNodes > 0)
      .sort((a, b) => Number(a.nTets > 0) - Number(b.nTets > 0));
    let candidates: MeshDataset[];
    if (target !== null) {
      candidates = surfaces.filter((d) => d.id === target);
    } else {
      const active = activeLayer(state);
      const hemi = hemisphereOf(request.name);
      const rank = (d: MeshDataset): number =>
        d.id === active?.datasetId
          ? 0
          : hemi !== null && hemisphereOf(d.name) === hemi
            ? 1
            : hemi !== null && hemisphereOf(d.name) !== null
              ? 3
              : 2;
      candidates = [...surfaces].sort((a, b) => rank(a) - rank(b));
    }
    // A `.annot` names its surface only by vertex count, and ernie's two hemispheres have the same
    // count `[DATA]` — so when both names declare a hemisphere, they must agree; the worker's check
    // cannot tell `rh.ernie_DK40.annot` on `lh.pial.gii` from the right one.
    const hemi = hemisphereOf(request.name);
    const wrongHemisphere = (d: MeshDataset): boolean => {
      const h = hemisphereOf(d.name);
      return hemi !== null && h !== null && h !== hemi;
    };
    if (hemi !== null && candidates.length > 0 && candidates.every(wrongHemisphere)) {
      this.toast('parse', request.name, `${hemi} data, and the surface is the other hemisphere`);
      return;
    }
    candidates = candidates.filter((d) => !wrongHemisphere(d));
    if (candidates.length === 0) {
      this.toast('unsupported', request.name, 'open the surface it belongs to first');
      return;
    }
    let lastError = '';
    for (const ds of candidates) {
      const before = new Set(ds.fields.map((f) => fieldKey(f)));
      try {
        const updated = await this.engine.attachSurfaceData(ds.id, request.source);
        this.store.setState({ datasets: [...this.engine.scene.datasets.values()] });
        await this.showAttached(updated, before);
        return;
      } catch (error: unknown) {
        lastError = errorMessage(error);
      }
    }
    this.toast('parse', request.name, lastError);
  }

  private async showAttached(ds: MeshDataset, before: ReadonlySet<string>): Promise<void> {
    const added = ds.fields.filter((f) => f.source === 'node' && !before.has(fieldKey(f)));
    const first = added[0];
    if (first === undefined) return;
    const table = ds.labelTables?.[first.name];
    // A surface (2026-09-06, R3): the attachment becomes its colour source.
    for (const layer of this.store.getState().layers) {
      if (layer.kind !== 'surface' || layer.datasetId !== ds.id) continue;
      if (table !== undefined) {
        await this.patchLayerAsync<SurfaceLayer>(
          layer.id,
          {
            colorMode: 'annotation',
            showColorbar: false,
            annotation: {
              name: first.name,
              table,
              mode: layer.annotation?.mode ?? 'fill',
              outlineWidthPx: layer.annotation?.outlineWidthPx ?? 1,
            },
          },
          'label'
        );
      } else {
        this.patchLayer<SurfaceLayer>(layer.id, {
          colorMode: 'overlay',
          showColorbar: true,
          overlay: { name: first.name, component: 'mag' },
          scale: { kind: 'linear', lo: first.stats.min, hi: first.stats.max },
        });
      }
    }
    const layers = this.store
      .getState()
      .layers.filter((l): l is MeshLayer => l.kind === 'mesh' && l.datasetId === ds.id);
    for (const layer of layers) {
      if (table !== undefined) {
        await this.patchLayerAsync<MeshLayer>(
          layer.id,
          {
            colorMode: 'label',
            label: {
              name: first.name,
              table,
              mode: layer.label?.mode ?? 'fill',
              outlineWidthPx: layer.label?.outlineWidthPx ?? 1,
            },
          },
          'label'
        );
      } else {
        this.patchLayer(layer.id, selectField(ds, layer, fieldKey(first)));
      }
    }
    this.engine.requestRender();
  }

  async openDialog(): Promise<void> {
    const opened = await bridge().openDialog();
    if (opened.length === 0) return;
    const requests: OpenRequest[] = [];
    for (const item of opened) {
      const request = await requestFromPath(item.path);
      if (request !== null) requests.push(request);
    }
    this.open(requests);
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        const next = this.queue.shift() as QueuedRequest;
        const ticket = next.ticket;
        const card = this.store.getState().loads.find((c) => c.ticket === ticket);
        // Cancelled while queued: never started, so there is no worker to terminate.
        if (card === undefined || card.cancelRequested) {
          this.store.setState((s) => ({
            loads: loads.failCard(s.loads, ticket, 'cancelled before it started', this.now(), true),
          }));
          continue;
        }
        await this.runOne(next, ticket);
      }
      while (this.deferredSurfaceData.length > 0) {
        const request = this.deferredSurfaceData.shift() as OpenRequest;
        await this.attachSurfaceData(request, null);
      }
      while (this.deferredTractData.length > 0) {
        const request = this.deferredTractData.shift() as OpenRequest;
        await this.attachTractData(request, null);
      }
    } finally {
      this.draining = false;
    }
  }

  private async runOne(request: QueuedRequest, ticket: number): Promise<void> {
    const { store, engine } = this;
    this.inflight = { ticket, datasetId: null };
    store.setState((s) => ({ loads: loads.startCard(s.loads, ticket, this.now()) }));
    const startedAt = this.now();
    try {
      // §13.1's `onReader`, before the path is treated as a dataset at all: `open/sources.ts` routes
      // nothing by extension, so a `.tsv` reaches `loadMesh 'auto'` and fails "unsupported". A module
      // that claims the path opens it instead. A claim that comes back **false** falls through to
      // the ordinary load, so a mistaken reader can never make a file unopenable.
      if (request.path !== null && (await this.openThroughModule(request.path))) {
        store.setState((s) => ({ loads: loads.dismissCard(s.loads, ticket) }));
        return;
      }
      const dataset = await engine.addDataset(request.source);
      const elapsed = this.now() - startedAt;
      store.setState((s) => ({
        loads: loads.finishCard(s.loads, ticket, dataset.id, this.now()),
        lastLoadMs: { ...s.lastLoadMs, [dataset.id]: elapsed },
      }));
      // §4.7: a dataset is not a layer. Opening a file means both, and both are engine calls.
      //
      // The kind is the **dataset's own**, which `defaultLayerFor` decides: a Gmsh parsed view with
      // no triangles (every SimNIBS electrode net) is points, not an empty mesh surface. Naming a
      // kind here would have opened `GSN-HydroCel-185.geo` as a blank layer.
      for (const kind of layerKindsFor(dataset)) {
        const look = request.plain ? {} : openingLook(dataset, kind);
        engine.addLayer({ ...look, datasetId: dataset.id, kind });
      }
      engine.requestRender();
      // Directed task 8: ask main whether a SimNIBS `toMNI/` governs this volume. Fire-and-forget —
      // a registration that is not there, or a bridge that is not there, must not fail the load.
      if (dataset.kind === 'volume') void this.attachSubjectSpaces(dataset.id, dataset.path);
      // §13.1's `onSibling`, beside the sidecar discovery whose mechanism it borrows: a module whose
      // patterns match this file's name is offered whatever `allowPath` finds beside it.
      if (dataset.path !== undefined) void this.dispatchSiblings(dataset.path);
      // …and the fsaverage correspondence for a surface, when the subjects directory is set and the
      // spheres are where they should be. Silent on every miss (`attachFsaverage`).
      if (dataset.kind === 'mesh') void this.attachFsaverage(dataset.id, dataset.path);
    } catch (error: unknown) {
      const code = errorCode(error);
      const op = (error as { op?: unknown } | null)?.op;
      const message = toasts.loadErrorText(
        errorMessage(error),
        typeof op === 'string' ? op : undefined,
        code
      );
      store.setState((s) => ({
        loads: loads.failCard(s.loads, ticket, message, this.now(), code === 'cancelled'),
      }));
      if (toasts.isToastWorthy(code)) this.toast(code, request.name, message);
    } finally {
      this.inflight = null;
    }
  }

  private onProgress(progress: LoadProgress): void {
    const inflight = this.inflight;
    if (inflight === null) return;
    if (inflight.datasetId === null) {
      inflight.datasetId = progress.datasetId;
      // Cancel was pressed before the id existed; issue it now that it does (§5 rule 6).
      const card = this.store.getState().loads.find((c) => c.ticket === inflight.ticket);
      if (card?.cancelRequested === true) this.engine.cancelDataset(progress.datasetId);
    }
    this.store.setState((s) => ({
      loads: loads.applyProgress(s.loads, inflight.ticket, progress),
    }));
  }

  private onEngineError(error: { code: string; message: string; datasetId?: DatasetId }): void {
    // A load's failure is reported by the `addDataset` rejection, which carries the request's name;
    // an error for a dataset that is not loading is one only this event knows about.
    if (this.inflight !== null) return;
    if (toasts.isToastWorthy(error.code)) this.toast(error.code, null, error.message);
  }

  /**
   * `Engine.layerStats` for every volume layer past its first frame whose frame has arrived, or
   * `null` when that is what the store already holds. Identity is enough: the engine keeps one
   * `Stats` per frame.
   */
  private frameStatsNow(): Record<LayerId, Stats> | null {
    const prev = this.store.getState().frameStats;
    const next: Record<LayerId, Stats> = {};
    let changed = false;
    for (const layer of this.engine.scene.layers) {
      if (layer.kind !== 'volume' || layer.volumeIndex <= 0) continue;
      const ds = this.engine.scene.datasets.get(layer.datasetId);
      const stats = this.engine.layerStats(layer.id);
      if (stats === undefined || ds?.kind !== 'volume' || stats === ds.stats) continue;
      next[layer.id] = stats;
      if (prev[layer.id] !== stats) changed = true;
    }
    if (!changed && Object.keys(prev).length === Object.keys(next).length) return null;
    return next;
  }

  private toast(code: string, name: string | null, detail: string): void {
    const title = toasts.titleForCode(code);
    this.store.setState((s) => ({
      toasts: toasts.pushToast(s.toasts, {
        id: ++this.toastSeq,
        tone: 'error',
        title: name === null ? title : `${title}: ${name}`,
        detail,
        at: this.now(),
      }),
    }));
  }

  dismissToast(id: number): void {
    this.store.setState((s) => ({ toasts: toasts.dismissToast(s.toasts, id) }));
  }

  /**
   * Cancel a load. §5 rule 6: there is no abort flag to poll, so this ends in `worker.terminate()`
   * inside the engine. A card that has not bound its `datasetId` yet records the intent instead, and
   * `onProgress` issues the call the moment the id arrives.
   */
  cancelLoad(ticket: number): void {
    const card = this.store.getState().loads.find((c) => c.ticket === ticket);
    if (card === undefined || !loads.isActive(card)) return;
    this.store.setState((s) => ({ loads: loads.requestCancel(s.loads, ticket) }));

    if (card.state === 'queued') {
      // Never started, so there is no worker to terminate — and no `addDataset` promise that would
      // ever settle this card. Dropping it from the queue without closing it here is what left the
      // card spinning at "queued" forever.
      this.queue = this.queue.filter((r) => r.ticket !== ticket);
      this.store.setState((s) => ({
        loads: loads.failCard(s.loads, ticket, 'cancelled before it started', this.now(), true),
      }));
      return;
    }
    // In flight. If the id is already known this is the terminate; if it is not, `onProgress` issues
    // it the moment the first progress event reveals the id.
    if (card.datasetId != null) this.engine.cancelDataset(card.datasetId);
  }

  dismissLoad(ticket: number): void {
    this.store.setState((s) => ({ loads: loads.dismissCard(s.loads, ticket) }));
  }

  // ------------------------------------------------------------------------------------------
  // Layers
  // ------------------------------------------------------------------------------------------

  setActiveLayer(id: LayerId | null): void {
    this.engine.setActiveLayer(id);
  }

  toggleVisible(id: LayerId): void {
    const layer = this.store.getState().layers.find((l) => l.id === id);
    if (layer === undefined) return;
    this.engine.updateLayer(id, { visible: !layer.visible });
    this.engine.requestRender();
  }

  setOpacity(id: LayerId, opacity: number): void {
    this.engine.updateLayer(id, { opacity: Math.max(0, Math.min(1, opacity)) });
    this.engine.requestRender();
  }

  removeLayer(id: LayerId): void {
    this.engine.removeLayer(id);
    this.engine.requestRender();
  }

  /** Close the dataset too — §5 rule 1, the only way its wasm linear memory comes back. */
  closeDataset(id: DatasetId): void {
    this.engine.removeDataset(id);
    this.engine.requestRender();
  }

  /** `delta: +1` moves the layer up the visible list (later in the bottom→top array). */
  moveLayer(id: LayerId, delta: -1 | 1): void {
    const order = this.store.getState().layers.map((l) => l.id);
    const from = order.indexOf(id);
    if (from === -1) return;
    const to = from + delta;
    if (to < 0 || to >= order.length) return;
    const next = [...order];
    next.splice(from, 1);
    next.splice(to, 0, id);
    this.engine.reorderLayers(next);
    this.engine.requestRender();
  }

  cycleActiveLayer(delta: -1 | 1): void {
    const state = this.store.getState();
    if (state.layers.length === 0) return;
    const ids = state.layers.map((l) => l.id);
    const current = ids.indexOf(state.activeLayerId ?? '');
    const next =
      current === -1
        ? delta === 1
          ? 0
          : ids.length - 1
        : (current + delta + ids.length) % ids.length;
    this.engine.setActiveLayer(ids[next] as LayerId);
  }

  /** `,` / `.`: the 4D volume of the active volume layer, or the field of the active mesh layer. */
  stepVolumeIndex(delta: -1 | 1): void {
    const state = this.store.getState();
    const layer = activeLayer(state);
    if (layer?.kind === 'mesh') {
      const dataset = datasetOf(state, layer);
      if (dataset?.kind !== 'mesh') return;
      const key = adjacentFieldKey(dataset, layer, delta);
      if (key !== null) void this.selectMeshField(layer.id, key);
      return;
    }
    // Tensor glyphs read all six components at once, so stepping them would change nothing on screen.
    const frames = (l: Layer | null): number => {
      const ds = datasetOf(state, l);
      return l?.kind === 'volume' && l.tensor === undefined && ds?.kind === 'volume' ? ds.nvols : 1;
    };
    const target =
      frames(layer) > 1 ? layer : layersTopFirst(state).find((l) => l.visible && frames(l) > 1);
    if (target?.kind !== 'volume') return;
    const next = target.volumeIndex + delta;
    if (next < 0 || next >= frames(target)) return;
    this.engine.updateLayer<VolumeLayer>(target.id, { volumeIndex: next });
    this.engine.requestRender();
  }

  // ------------------------------------------------------------------------------------------
  // Views
  // ------------------------------------------------------------------------------------------

  setLayout(kind: LayoutKind): void {
    this.markDirty();
    const { engine } = this;
    const preferred = this.store.getState().activeViewId;
    const cells = layoutCells(kind, engine.scene.slices, engine.scene.view3d, preferred);
    engine.setLayout({ kind, cells });
    const activeViewId = cells.includes(preferred ?? '') ? preferred : (cells[0] ?? null);
    this.store.setState({
      layoutKind: kind,
      cells,
      activeViewId,
      comparePanes: [...(engine.scene.compare ?? [])],
    });
    engine.requestRender();
    this.refreshThumbnails();
  }

  isSliceShown(mode: 'sagittal' | 'coronal' | 'axial'): boolean {
    const { layout, slices } = this.engine.scene;
    return (
      layout.kind === '1x1' &&
      slices.some(
        (slice) => (slice.mode === mode || slice.id === mode) && layout.cells[0] === slice.id
      )
    );
  }

  /** §7.5: show one anatomical slice while retaining every view's camera and plane state. */
  showSlice(mode: 'sagittal' | 'coronal' | 'axial'): void {
    const slice = this.engine.scene.slices.find((view) => view.mode === mode || view.id === mode);
    if (slice === undefined) return;
    this.setActiveView(slice.id);
    this.setLayout('1x1');
  }

  cycleLayout(): void {
    this.setLayout(nextLayout(this.store.getState().layoutKind));
  }

  setActiveView(id: ViewId): void {
    const before = readoutPoint(this.store.getState());
    this.store.setState({ activeViewId: id });
    if (readoutPoint(this.store.getState()) !== before) this.reprobeCursor();
  }

  setRadiological(on: boolean): void {
    this.markDirty();
    this.engine.setRadiological(on);
    this.store.setState({ radiological: on });
    this.engine.requestRender();
  }

  // ------------------------------------------------------------------------------------------
  // §8's theme switch (directed task 9, 2026-08-28)
  // ------------------------------------------------------------------------------------------

  /**
   * Adopt the persisted choice, at attach.
   *
   * The value comes from main's `settings.json` over the preload bridge, so it is a promise, so the
   * first paint happens in whatever `data-theme` the window already carried — which main chose for
   * `BrowserWindow.backgroundColor` from the same file. The two agree, so the round trip is
   * invisible; without main's half it would be a flash.
   */
  async loadTheme(): Promise<void> {
    const settings = await bridge().settings();
    this.setThemeChoice(isThemeChoice(settings.theme) ? settings.theme : 'system', {
      persist: false,
    });
    // Directed task 8's other persisted preference, and directed task 13's two, in the same round
    // trip: the recents list the settings dialog mirrors and the reopen-on-launch switch.
    const screenshotDefaults = settings.screenshotDefaults;
    this.store.setState((s) => ({
      freesurferSubjectsDir: settings.freesurferSubjectsDir,
      recentScenes: [...(settings.recentScenes ?? [])],
      reopenLastScene: settings.reopenLastScene ?? false,
      checkForUpdates: settings.checkForUpdates ?? true,
      screenshotDefaults: screenshotDefaults ?? s.screenshotDefaults,
      // Merge the persisted defaults into the live options the screenshot dialog edits, so a
      // background/dpi/autoTrim set once in the settings dialog applies from the very first shot —
      // unless the caller already edited `screenshotOptions` while this round trip was in flight,
      // in which case that edit has the stronger claim (see `screenshotOptionsTouched`).
      screenshotOptions:
        screenshotDefaults === undefined || this.screenshotOptionsTouched
          ? s.screenshotOptions
          : { ...s.screenshotOptions, ...screenshotDefaults },
    }));
    void bridge()
      .configPath()
      .then((path) => this.store.setState({ configPath: path }));
  }

  // ------------------------------------------------------------------------------------------
  // §8's unified settings dialog (directed task: unified settings, 2026-08-28)
  // ------------------------------------------------------------------------------------------

  /** Open the settings dialog on a given tab; also used by "Defaults…" inside the screenshot dialog. */
  openSettingsTab(tab: SettingsTab): void {
    this.store.setState({ settingsTab: tab, dialog: 'settings' });
  }

  // ------------------------------------------------------------------------------------------
  // File ▸ Sample Data… (`main/sample-data.ts`)
  // ------------------------------------------------------------------------------------------

  /** Open the dialog, refreshing the catalogue and cache state from main first. */
  async openSampleData(): Promise<void> {
    this.store.setState({ dialog: 'sampleData' });
    const [{ samples, cacheDir }, statuses] = await Promise.all([
      bridge().sampleCatalog(),
      bridge().sampleStatuses(),
    ]);
    this.store.setState({ samples, sampleCacheDir: cacheDir, sampleStatuses: statuses });
  }

  /** Progress pushed from main. A finished download clears its entry and refreshes the statuses. */
  onSampleProgress(p: SampleProgress): void {
    if (p.state === 'done' || p.state === 'cancelled') {
      this.store.setState((s) => {
        const next = { ...s.sampleProgress };
        delete next[p.id];
        return { sampleProgress: next };
      });
      void bridge()
        .sampleStatuses()
        .then((statuses) => this.store.setState({ sampleStatuses: statuses }));
      return;
    }
    this.store.setState((s) => ({ sampleProgress: { ...s.sampleProgress, [p.id]: p } }));
  }

  /**
   * Download (what is missing) and open one sample. The files arrive through `onOpened`, the same
   * push the Open dialog uses, so this only has to report a failure; the dialog closes on success
   * so the user sees the data, not the catalogue.
   */
  async openSample(id: string): Promise<void> {
    const res = await bridge().sampleOpen(id);
    if (res.ok) {
      this.store.setState((s) => (s.dialog === 'sampleData' ? { dialog: 'none' } : {}));
      return;
    }
    const message = res.error ?? 'download failed';
    this.store.setState((s) => ({
      sampleProgress: {
        ...s.sampleProgress,
        [id]: { id, file: '', received: 0, total: 0, state: 'error', error: message },
      },
    }));
    if (!/cancel|abort/i.test(message)) this.toast('download', 'Sample data', message);
  }

  cancelSample(id: string): void {
    void bridge().sampleCancel(id);
  }

  async removeSample(id: string): Promise<void> {
    const statuses = await bridge().sampleRemove(id);
    this.store.setState({ sampleStatuses: statuses });
  }

  revealSampleCache(): void {
    void bridge().sampleRevealCache();
  }

  /**
   * Persist a screenshot-defaults patch and merge it into the live `screenshotOptions` the
   * screenshot dialog edits, so the Capture tab changes what "Screenshot" and a fresh dialog open
   * both do immediately, not just what a *future* app launch does.
   */
  async setScreenshotDefaults(patch: Partial<ScreenshotDefaults>): Promise<void> {
    this.screenshotOptionsTouched = true;
    this.store.setState((s) => ({
      screenshotDefaults: { ...s.screenshotDefaults, ...patch },
      screenshotOptions: { ...s.screenshotOptions, ...patch },
    }));
    try {
      await bridge().setSettings({
        screenshotDefaults: { ...this.store.getState().screenshotDefaults, ...patch },
      });
    } catch {
      // An unwritable preference still applies to this session (`main/settings.ts`).
    }
  }

  /** The footer's "Reveal" button: show `tetravoxrc` in the OS file manager. */
  async revealConfigFile(): Promise<void> {
    await bridge().revealConfigFile();
  }

  /** §8's settings dialog: "Reopen last scene on launch" (directed task 13). */
  async setReopenLastScene(on: boolean): Promise<void> {
    this.store.setState({ reopenLastScene: on });
    await bridge().setSettings({ reopenLastScene: on });
  }

  // ------------------------------------------------------------------------------------------
  // File ▸ Check for Updates… (§12.4, `main/updater.ts`, 2026-08-31)
  // ------------------------------------------------------------------------------------------

  /**
   * Boot: adopt whatever main already knows. Pulled, like `startupPaths` — a status pushed before
   * React's first commit would be dropped, and the launch check's answer can predate the mount
   * when a heavy scene slows the first paint.
   */
  async loadUpdateStatus(): Promise<void> {
    const status = await bridge().updateStatus?.();
    if (status !== undefined) this.store.setState({ updates: status });
  }

  /**
   * A status pushed from main. The launch check's find opens the Software Update dialog itself —
   * the user asked for updates to surface without digging through a menu — and only on the edge
   * into `available`, so download progress re-pushing sixty statuses re-announces nothing. If some
   * other dialog is already up (a load in progress, Settings, …), opening `'updates'` over it would
   * blindside whatever the user is doing, so that case falls back to the toast the dialog itself
   * would otherwise make redundant.
   */
  onUpdateStatus(status: UpdateStatus): void {
    const prev = this.store.getState().updates;
    const announced = prev?.phase === 'available' && prev.available === status.available;
    this.store.setState((s) => ({
      updates: status,
      ...(status.phase === 'available' && status.auto === true && !announced && s.dialog === 'none'
        ? { dialog: 'updates' as const }
        : {}),
    }));
    if (
      status.phase === 'available' &&
      status.auto === true &&
      !announced &&
      this.store.getState().dialog !== 'updates'
    ) {
      this.store.setState((s) => ({
        toasts: toasts.pushToast(s.toasts, {
          id: ++this.toastSeq,
          tone: 'info',
          title: `Tetravox ${status.available} is available`,
          detail: 'File ▸ Check for Updates… shows the notes and installs it when you are ready.',
          at: this.now(),
        }),
      }));
    }
  }

  /** Open the Software Update dialog; a quiet or previously-failed status re-asks on the way in. */
  openUpdates(): void {
    this.store.setState({ dialog: 'updates' });
    const phase = this.store.getState().updates?.phase;
    if (phase === undefined || phase === 'idle' || phase === 'none' || phase === 'error') {
      void this.checkForUpdates();
    }
  }

  /** Ask the feed now — the dialog's own button, and `openUpdates`'s first move. */
  async checkForUpdates(): Promise<void> {
    const status = await bridge().updateCheck?.();
    if (status !== undefined) this.store.setState({ updates: status });
  }

  /** Download the announced version. Progress and failure both arrive as pushed statuses. */
  downloadUpdate(): void {
    void bridge().updateDownload?.();
  }

  /** Restart into the downloaded version — or, on a notify-only install, open the Releases page. */
  installUpdate(): void {
    void bridge().updateInstall?.();
  }

  /** "Skip this version": quiet about this one until a newer release or a manual check. */
  async skipUpdate(): Promise<void> {
    const version = this.store.getState().updates?.available;
    if (version === undefined) return;
    const status = await bridge().updateSkip?.(version);
    if (status !== undefined) this.store.setState({ updates: status });
    this.store.setState((s) => (s.dialog === 'updates' ? { dialog: 'none' } : {}));
  }

  /** Settings ▸ Startup: "Check for updates on launch" (§12.4). */
  async setCheckForUpdates(on: boolean): Promise<void> {
    this.store.setState({ checkForUpdates: on });
    try {
      await bridge().setSettings({ checkForUpdates: on });
    } catch {
      // An unwritable preference still applies to this session (`main/settings.ts`).
    }
  }

  // ------------------------------------------------------------------------------------------
  // §8's settings dialog — the FreeSurfer subjects directory (directed task 8)
  // ------------------------------------------------------------------------------------------

  /**
   * Persist the subjects directory and re-attach fsaverage to every surface already open.
   *
   * The re-attach is the point: a user sets this *because* they are looking at a surface and want
   * the fsaverage row, and a setting that only took effect on the next file they opened would look
   * broken. `''` clears it, and every correspondence with it.
   */
  async setFreesurferSubjectsDir(dir: string): Promise<void> {
    this.store.setState({ freesurferSubjectsDir: dir });
    try {
      await bridge().setSettings({ freesurferSubjectsDir: dir });
    } catch {
      // An unwritable preference still applies to this session (`main/settings.ts`).
    }
    for (const dataset of this.store.getState().datasets) {
      if (dataset.kind !== 'mesh') continue;
      if (dir.length === 0) {
        void this.engine.attachFsaverage({ surfaceId: dataset.id, clear: true });
      } else {
        this.fsaverageAttached.delete(dataset.id);
        void this.attachFsaverage(dataset.id, dataset.path);
      }
    }
  }

  /** §8's settings dialog Browse button. Returns the chosen directory, or null when cancelled. */
  async browseFreesurferSubjectsDir(): Promise<string | null> {
    const dir = await bridge().chooseDirectory();
    if (dir === null) return null;
    await this.setFreesurferSubjectsDir(dir);
    return dir;
  }

  /**
   * Attach the fsaverage correspondence for one opened surface, when every piece is on disk.
   *
   * Fire-and-forget, and silent on every miss: a `.msh` head model, a surface with no hemisphere in
   * its name, a subject with no `sphere.reg`, an unset subjects directory and a `false` from the
   * engine are all the ordinary case, and none of them is worth a toast. The two spheres and the
   * fsaverage surface load as datasets with **no layer**, exactly like the `toMNI/` warps.
   */
  private async attachFsaverage(datasetId: DatasetId, path: string | undefined): Promise<void> {
    if (path === undefined || this.fsaverageAttached.has(datasetId)) return;
    let reply: SurfaceSpacesReply | null;
    try {
      reply = await bridge().surfaceSpaces(path);
    } catch {
      return;
    }
    if (reply === null) return;
    this.fsaverageAttached.add(datasetId);

    const load = async (p: string): Promise<DatasetId | null> => {
      // One dataset per file, however many surfaces of the hemisphere are open: `lh.sphere` is the
      // same 163,842 vertices for every subject in the session, and re-reading it per surface would
      // be the whole cost of the feature paid again for nothing.
      const cached = this.helperDatasets.get(p);
      if (cached !== undefined) return cached;
      const pending = this.helperLoads.get(p);
      if (pending !== undefined) return await pending;
      const promise = this.engine
        .addDataset({ kind: 'path', path: p })
        .then((ds) => {
          this.helperDatasets.set(p, ds.id);
          return ds.id;
        })
        .catch(() => null);
      this.helperLoads.set(p, promise);
      return await promise;
    };

    const subjectSphereId = await load(reply.subjectSphere.path);
    const fsavgSphereId = await load(reply.fsavgSphere.path);
    if (subjectSphereId === null || fsavgSphereId === null) {
      this.fsaverageAttached.delete(datasetId);
      return;
    }
    const fsavgSurfaceId =
      reply.fsavgSurface === undefined ? null : await load(reply.fsavgSurface.path);

    const ok = await this.engine.attachFsaverage({
      surfaceId: datasetId,
      subjectSphereId,
      fsavgSphereId,
      ...(fsavgSurfaceId !== null ? { fsavgSurfaceId } : {}),
      targetName: reply.targetName,
    });
    if (!ok) this.fsaverageAttached.delete(datasetId);
  }

  /**
   * §8's toolbar switch: System / Light / Dark, applied live and persisted.
   *
   * Live means *live*: the CSS variables flip under the running DOM (no reload, no remount) and the
   * engine's §7.2 chrome flips with them in the same call. Doing only the first is the failure this
   * method exists to prevent — a white toolbar over near-white orientation letters on a dark pane.
   */
  setThemeChoice(choice: ThemeChoice, opts: { persist?: boolean } = {}): void {
    this.store.setState({ themeChoice: choice });
    this.watchSystemTheme(choice);
    this.applyResolvedTheme();
    if (opts.persist !== false) void bridge().setSettings({ theme: choice });
  }

  /** Resolve the current choice, stamp it on the document, and hand it to the engine. */
  private applyResolvedTheme(): void {
    const name = resolveTheme(this.store.getState().themeChoice);
    this.store.setState({ theme: name });
    applyTheme(name);
    this.engine.setTheme(enginePatch(name));
    this.engine.requestRender();
  }

  /**
   * Follow the OS while — and only while — the choice is `'system'`.
   *
   * A listener that stayed attached under an explicit choice would be harmless today (the resolver
   * ignores the system for one) but would fire a render per OS change forever, and it is the kind of
   * subscription that outlives the thing it belonged to. `detach()` drops it either way.
   */
  private watchSystemTheme(choice: ThemeChoice): void {
    this.themeMedia?.off();
    this.themeMedia = null;
    if (choice !== 'system' || typeof globalThis.matchMedia !== 'function') return;
    const query = globalThis.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (): void => this.applyResolvedTheme();
    query.addEventListener('change', onChange);
    this.themeMedia = { query, off: () => query.removeEventListener('change', onChange) };
  }

  toggleCrosshair(): void {
    this.markDirty();
    const next = !this.store.getState().crosshair;
    this.engine.setAnnotations({ crosshair: next });
    this.store.setState({ crosshair: next });
    this.engine.requestRender();
  }

  // -- §8 sidebar collapse (directed task: collapsible panels) ----------------------------------

  /**
   * Chrome only — no engine call. The view grid reflows on its own: `ViewGrid`'s `ResizeObserver`
   * watches its host `<div>`, and collapsing a sidebar is a flex-layout change to that host, exactly
   * like a window resize. `lib/panels.ts` owns the `localStorage` round trip so this file stays free
   * of a storage API, the same split `theme.ts` keeps for `settings.json`.
   */
  setLeftPanelCollapsed(collapsed: boolean): void {
    if (this.store.getState().leftPanelCollapsed === collapsed) return;
    this.store.setState({ leftPanelCollapsed: collapsed });
    this.savePanels();
  }

  private savePanels(): void {
    const s = this.store.getState();
    savePanelPrefs({
      leftPanelCollapsed: s.leftPanelCollapsed,
      rightPanelCollapsed: s.rightPanelCollapsed,
      mouseBlockCollapsed: s.mouseBlockCollapsed,
      oneLayerOpen: s.oneLayerOpen,
      headerBlockCollapsed: s.headerBlockCollapsed,
      leftPanelWidth: s.leftPanelWidth,
      rightPanelWidth: s.rightPanelWidth,
      rightModuleWidth: s.rightModuleWidth,
    });
  }

  /**
   * Chrome only, like collapse. `persist: false` is the live drag — every pointer move updates the
   * width, and only the pointer-up writes `localStorage`.
   */
  setPanelWidth(side: 'left' | 'right', px: number, persist = true): void {
    const width = clampPanelWidth(side, px);
    const state = this.store.getState();
    const key =
      side === 'left'
        ? 'leftPanelWidth'
        : state.activeModule === null
          ? 'rightPanelWidth'
          : 'rightModuleWidth';
    if (state[key] !== width) this.store.setState({ [key]: width });
    if (persist) this.savePanels();
  }

  setRightPanelCollapsed(collapsed: boolean): void {
    if (this.store.getState().rightPanelCollapsed === collapsed) return;
    this.store.setState({ rightPanelCollapsed: collapsed });
    this.savePanels();
  }

  setMouseBlockCollapsed(collapsed: boolean): void {
    if (this.store.getState().mouseBlockCollapsed === collapsed) return;
    this.store.setState({ mouseBlockCollapsed: collapsed });
    this.savePanels();
  }

  toggleMouseBlock(): void {
    this.setMouseBlockCollapsed(!this.store.getState().mouseBlockCollapsed);
  }

  toggleHeaderBlock(): void {
    this.store.setState((s) => ({ headerBlockCollapsed: !s.headerBlockCollapsed }));
    this.savePanels();
  }

  toggleLeftPanel(): void {
    this.setLeftPanelCollapsed(!this.store.getState().leftPanelCollapsed);
  }

  toggleRightPanel(): void {
    this.setRightPanelCollapsed(!this.store.getState().rightPanelCollapsed);
  }

  /**
   * §8's only sanctioned door into the engine's dirty bit for a component that is not otherwise
   * driving scene state — `ViewGrid`'s `ResizeObserver` calls this after it changes the canvas's
   * drawing-buffer size. A canvas resize clears the WebGL drawing buffer per spec (a fresh backing
   * store, transparent black) but sets no dirty bit of its own; without this call the panes stay
   * black until something unrelated later calls `requestRender()`. This does not touch any camera
   * state — `center`/`mmPerPx` are resolution-independent (§7.2's `camera` type), so the next frame
   * redraws the same view, just re-fit to the new viewport rects.
   */
  requestRender(): void {
    this.engine.requestRender();
  }

  /** §8's colour bars — one per visible scalar layer, drawn in the overlay pass (§7.2). */
  // -- measurements (directed task 11, 2026-08-28) ----------------------------------------------

  /**
   * §7.5's `m`, and the toolbar's Annotate ▸ Distance / angle — the same call from both.
   *
   * The mode lives in the engine; the store's copy is a projection kept in step here rather than by
   * an event, because the engine has no `measureMode` event and does not need one: nothing but this
   * method and the key that routes to it can change it.
   */
  toggleMeasureMode(): void {
    this.setMeasureMode(!this.store.getState().measureMode);
  }

  setMeasureMode(on: boolean): void {
    this.engine.setMeasureMode(on);
    this.store.setState({
      measureMode: on,
      markTool: this.engine.markTool(),
      ...(on && { lastAnnotationTool: 'measure' as const }),
    });
    if (on) this.setAnnotationsHidden(false);
    this.engine.requestRender();
  }

  /** `Esc`. Nothing already placed is touched — and the same for a mark being drawn (2026-12-12). */
  cancelMeasurement(): void {
    this.engine.cancelMeasurement();
    this.engine.cancelMark();
  }

  /** §8's panel row delete button. */
  removeMeasurement(id: string): void {
    this.engine.removeMeasurement(id);
  }

  /**
   * `Shift+Backspace` / `Shift+Delete`: delete the newest mark or measurement — the last click,
   * undone. Each list is newest-last; which of the two tails is newer is the order their ids first
   * arrived in (`notePlaced`). A measurement still being extended into an angle is already in its
   * list, so this drops it too.
   */
  removeLastAnnotation(): void {
    const { measurements, marks } = this.store.getState();
    const m = measurements.at(-1);
    const k = marks.at(-1);
    const seq = (id: string | undefined): number =>
      id === undefined ? -1 : (this.placedAt.get(id) ?? 0);
    if (m === undefined && k === undefined) return;
    if (seq(m?.id) >= seq(k?.id)) this.engine.removeMeasurement(m!.id);
    else this.engine.removeMark(k!.id);
  }

  /** Plain `Delete` / `Backspace` with a selection: the selected mark or measurement goes. */
  removeSelectedAnnotation(): void {
    const ref = this.store.getState().annotationSelection;
    if (ref === null) return;
    if (ref.kind === 'mark') this.engine.removeMark(ref.id);
    else this.engine.removeMeasurement(ref.id);
  }

  /** A click on an annotation, or a Marks / Measure panel row: select it (`null` clears). */
  selectAnnotation(ref: AnnotationRef | null): void {
    const current = this.store.getState().annotationSelection;
    if (current?.id === ref?.id && current?.kind === ref?.kind) return;
    this.engine.setAnnotationSelection(ref);
    this.store.setState({ annotationSelection: ref });
    this.engine.requestRender();
  }

  /**
   * A left press on a pane with no tool armed: select the annotation under it, if any, and say
   * whether one was hit. The press still moves the cursor; a miss clears the selection.
   */
  selectAnnotationAt(x: number, y: number): boolean {
    const { annotationsHidden } = this.store.getState();
    const ref = annotationsHidden ? null : this.engine.annotationAt(x, y);
    this.selectAnnotation(ref);
    return ref !== null;
  }

  /** `h`: every mark and measurement hidden or shown, in every pane and in captures. */
  toggleAnnotationsHidden(): void {
    this.setAnnotationsHidden(!this.store.getState().annotationsHidden);
  }

  setAnnotationsHidden(hidden: boolean): void {
    if (hidden === this.store.getState().annotationsHidden) return;
    this.engine.setAnnotations({ marks: !hidden });
    this.store.setState({ annotationsHidden: hidden });
    if (hidden) this.selectAnnotation(null);
    this.markDirty();
    this.engine.requestRender();
  }

  /** `e`: disarm whatever tool is armed, or re-arm the last one (showing annotations again). */
  toggleDrawing(): void {
    const { markTool, measureMode, lastAnnotationTool } = this.store.getState();
    if (markTool !== null) return this.toggleMarkTool(markTool);
    if (measureMode) return this.setMeasureMode(false);
    if (lastAnnotationTool === 'measure') this.setMeasureMode(true);
    else this.toggleMarkTool(lastAnnotationTool);
  }

  /** First-arrival order of every mark and measurement id, for `removeLastAnnotation`. */
  private notePlaced(items: readonly { id: string }[]): void {
    for (const { id } of items) if (!this.placedAt.has(id)) this.placedAt.set(id, ++this.placedSeq);
  }

  private dropStaleSelection(): void {
    const { annotationSelection: ref, marks, measurements } = this.store.getState();
    if (ref === null) return;
    const list: readonly { id: string }[] = ref.kind === 'mark' ? marks : measurements;
    if (!list.some((a) => a.id === ref.id)) this.selectAnnotation(null);
  }

  private placedAt = new Map<string, number>();
  private placedSeq = 0;

  /**
   * §8's panel "Clear all" — and what "New scene" does to measurements.
   *
   * One `removeMeasurement` per row rather than a new §4.7 member: the facade is frozen (§12.3),
   * and `removeMeasurement` already keeps the scene, the draft and `serialize()` (§4.6) honest for
   * each one, so a loop is the additive form of "clear" with nothing new to get wrong.
   */
  clearMeasurements(): void {
    for (const m of [...this.store.getState().measurements]) this.engine.removeMeasurement(m.id);
  }

  // -- marks: the Annotate menu's arrow, pen and lasso (2026-12-12) -----------------------------

  /** `w` / `b` / `l` and their Annotate rows: arm that tool, or disarm it when it is armed. */
  toggleMarkTool(kind: Mark['kind']): void {
    const arm = this.engine.markTool() !== kind;
    this.engine.setMarkTool(arm ? kind : null);
    // Arming displaces measure mode in the engine (§7.5's one armed tool); the projection follows.
    this.store.setState({
      markTool: this.engine.markTool(),
      measureMode: this.engine.measureMode(),
      ...(arm && { lastAnnotationTool: kind }),
    });
    // Drawing into a hidden layer would place marks nobody can see.
    if (arm) this.setAnnotationsHidden(false);
  }

  removeMark(id: string): void {
    this.engine.removeMark(id);
  }

  /** The arrow label field's Enter (and its blur). */
  commitArrow(text: string): void {
    this.engine.commitArrow(text);
  }

  /** The arrow label field's Esc: the whole arrow goes. */
  cancelArrow(): void {
    this.engine.cancelMark();
  }

  /** Annotate ▸ Clear all…: every mark and measurement, after the app's confirm. */
  async clearAnnotations(): Promise<void> {
    const { marks, measurements } = this.store.getState();
    if (marks.length + measurements.length === 0) return;
    const choice = await this.confirmDialog(
      'Clear all annotations?',
      `This deletes ${marks.length} mark${marks.length === 1 ? '' : 's'} and ` +
        `${measurements.length} measurement${measurements.length === 1 ? '' : 's'}.`,
      ['Clear all', 'Cancel']
    );
    if (choice !== 0) return;
    this.clearMarks();
    this.clearMeasurements();
  }

  clearMarks(): void {
    for (const m of [...this.store.getState().marks]) this.engine.removeMark(m.id);
  }

  /**
   * §8's panel row jump-to: put the cursor on the measurement, so every pane slices through it.
   *
   * The midpoint for a segment and the **vertex** for an angle (`measurementFocus`) — the point the
   * measurement is about in each case. Setting the cursor is all it takes: §4.5 derives every 2D
   * pane's plane from the cursor, so all three panes arrive at the measurement together.
   */
  jumpToMeasurement(id: string): void {
    const measurement = this.store.getState().measurements.find((m) => m.id === id);
    if (measurement === undefined) return;
    const focus = measurementFocus(measurement);
    if (focus === null) return;
    this.engine.setCursor(focus);
    this.engine.requestRender();
  }

  toggleColorbars(): void {
    this.markDirty();
    const next = !this.store.getState().colorbars;
    this.engine.setAnnotations({ colorbars: next });
    this.store.setState({ colorbars: next });
    this.engine.requestRender();
  }

  /**
   * §4.5's `scaleBar` — the millimetre rule in every 2D pane (directed task 10, 2026-08-28).
   *
   * A `ZOOM 1.42X` corner line is a ratio to a fit the reader never saw, so without this a lesion
   * measured off a screenshot is measured in pixels.
   */
  toggleScaleBar(): void {
    const next = !this.store.getState().scaleBar;
    this.engine.setAnnotations({ scaleBar: next });
    this.store.setState({ scaleBar: next });
    this.engine.requestRender();
  }

  /** §4.5's `orientationCube` — the 3D pane's clickable A/P/L/R/S/I cube (directed task 10). */
  toggleOrientationCube(): void {
    const next = !this.store.getState().orientationCube;
    this.engine.setAnnotations({ orientationCube: next });
    this.store.setState({ orientationCube: next });
    this.engine.requestRender();
  }

  resetActiveView(): void {
    this.markDirty();
    const viewId = this.store.getState().activeViewId;
    if (viewId === null) return;
    this.engine.resetView(viewId);
    this.engine.requestRender();
  }

  cameraPreset(preset: CameraPreset): void {
    this.markDirty();
    this.engine.cameraPreset(this.engine.scene.view3d.id, preset);
    this.engine.requestRender();
  }

  /**
   * The toolbar's "Reset" — deliberately **not** {@link newScene}'s "Close every dataset" beside it.
   *
   * What "reset" means here, precisely, because nothing else names it:
   *
   *  1. Every view (every 2D slice pane **and** the 3D pane) goes through {@link resetActiveView}'s
   *     `Engine.resetView` — camera/zoom/pan back to the fit-the-scene default (§7.5 `r`), for every
   *     `viewId` in `engine.views`, not just the active one.
   *  2. The cursor/crosshair — the world point every slice is cut through — goes to world origin
   *     `(0, 0, 0)` via `Engine.setCursor`, the same call `CoordinateBar`'s `jumpToCoordinate` uses
   *     to move it from typed input (§3, §8).
   *  3. Any measurement being placed is abandoned (`Engine.cancelMeasurement`, the same call `Esc`
   *     makes) — a half-placed point is transient UI, not scene content.
   *  4. Transient UI overlays reset: the region-panel selection (`regionSelection`) is cleared and
   *     the coordinate bar's in-progress edit (`coordDraft`) is dropped. `hover` is not touched here
   *     — it is a live projection of the pointer position (§4.7's `hover` event) and clears itself
   *     the instant the pointer leaves a pane, never something a click needs to reset for it.
   *
   * What it explicitly does **not** do: unload a dataset, hide/show/reorder a layer, or change any
   * layer property (opacity, window/level, threshold, …). That is `newScene`'s job, and conflating
   * the two would make "Reset" a data-loss button.
   */
  resetAll(): void {
    this.markDirty();
    for (const view of this.engine.views) this.engine.resetView(view.id);
    this.engine.cancelMeasurement();
    this.engine.setCursor([0, 0, 0]);
    this.setCoordDraft(null);
    this.store.setState({ regionSelection: {} });
    this.engine.requestRender();
  }

  toggleOrthographic(): void {
    this.markDirty();
    const view3d = this.engine.scene.view3d;
    this.engine.setView(view3d.id, {
      camera: { ...view3d.camera, orthographic: !view3d.camera.orthographic },
    });
    this.engine.requestRender();
  }

  stepCursor(steps: -1 | 1): void {
    const viewId = this.store.getState().activeViewId;
    if (viewId === null) return;
    this.engine.stepCursor(viewId, steps);
  }

  /**
   * §7.5's arrows — the in-plane nudge (P2-09), as opposed to PgUp/PgDn's {@link stepCursor}.
   *
   * One `Engine` call and no arithmetic: the pane's `right` / `up` basis is engine geometry, and §8
   * puts it there ("everything the UI can do must be reachable from the `Engine` API alone. No logic
   * in React").
   */
  nudgeCursor(dx: -1 | 0 | 1, dy: -1 | 0 | 1): void {
    const viewId = this.store.getState().activeViewId;
    if (viewId === null) return;
    this.engine.nudgeCursor(viewId, dx, dy);
  }

  // ------------------------------------------------------------------------------------------
  // Coordinate bar (§8)
  // ------------------------------------------------------------------------------------------

  /**
   * Directed task 8: the space is a `CoordSpaceRef`, and every conversion is an `Engine` call.
   *
   * Phase 2's three string cases could not name a per-volume space, and §8 forbids React computing
   * one anyway ("everything the UI can do must be reachable from the `Engine` API alone"). So the
   * selector is `engine.coordinateSpaces()`, the readout is `engine.toSpace`, and Enter is
   * `engine.fromSpace` — this controller only decides what to do when one of them says null.
   */
  setCoordSpace(space: CoordSpace): void {
    this.store.setState({ coordSpace: space, coordDraft: null });
    // Selecting the nonlinear MNI space is the trigger that loads the 97 MB warp: nothing else in
    // the app needs it, and paying for it on every subject volume opened would be a second load of
    // the dataset's own size before the first picture is on screen.
    if (space.space === 'mni-nonlinear') void this.ensureDeformationFields(space.datasetId);
  }

  /** §8's selector, straight off the facade. */
  coordinateSpaces(): CoordSpaceOption[] {
    return this.engine.coordinateSpaces();
  }

  setCoordDraft(text: string | null): void {
    this.store.setState({ coordDraft: text });
  }

  /** The space the bar is actually reading in — the chosen one, or world when it stopped resolving. */
  private effectiveSpace(): { ref: CoordSpaceRef; decimals: number } {
    const state = this.store.getState();
    const options = this.engine.coordinateSpaces();
    const match = options.find((o) => sameSpace(o.ref, state.coordSpace) && o.enabled);
    if (match !== undefined) return { ref: match.ref, decimals: match.decimals };
    return { ref: WORLD_SPACE, decimals: 1 };
  }

  /** What the field shows when the user is not editing: the cursor, in the selected space. */
  coordText(): string {
    const state = this.store.getState();
    if (state.coordDraft !== null) return state.coordDraft;
    const { ref, decimals } = this.effectiveSpace();
    const point = readoutPoint(state);
    const value = this.engine.toSpace(ref, point);
    // A ref that stopped resolving falls back to world rather than to a stale or blank triple: the
    // bar is a laterality-safety readout, and an empty one is worse than a correct one in a
    // different space, which the selector is already showing the name of.
    return formatTriple(value ?? point, decimals);
  }

  /** Enter in the coordinate bar. Returns false when the text is not a triple (§8: paste rules). */
  jumpToCoordinate(text: string): boolean {
    const triple = parseTriple(text);
    if (triple === null) return false;
    const world = this.engine.fromSpace(this.effectiveSpace().ref, triple);
    // Null is a transform that cannot accept input (a singular registration, a warp that is not
    // loaded). Jumping to the wrong place is worse than refusing to jump.
    if (world === null) return false;
    // An unlinked active pane takes a typed point as its own (§4.5).
    const { activeViewId, paneCursors } = this.store.getState();
    if (activeViewId !== null && paneCursors[activeViewId] !== undefined) {
      this.engine.setView(activeViewId, { cursor: world });
    } else {
      this.engine.setCursor(world);
    }
    return true;
  }

  // ------------------------------------------------------------------------------------------
  // Template registration (§8's MNI spaces, directed task 8)
  // ------------------------------------------------------------------------------------------

  /**
   * Attach the SimNIBS `toMNI/` registration beside a volume, when there is one.
   *
   * The **affine only**, at this point. The two warps are 97 MB and 230 MB on the reference subject
   * and nothing on screen needs them until the user asks for the nonlinear space, so they are named
   * here and loaded by {@link Controller.ensureDeformationFields}. Until then the selector lists
   * `MNI152 (nonlinear)` disabled, with "no Conform2MNI_nonl.nii.gz loaded for this subject" on it —
   * §8's rule that an unavailable space is greyed with the reason, never hidden.
   */
  private async attachSubjectSpaces(datasetId: DatasetId, path: string | undefined): Promise<void> {
    if (path === undefined) return;
    let reply: SubjectSpacesReply | null;
    try {
      reply = await bridge().subjectSpaces(path);
    } catch {
      return;
    }
    if (reply === null) return;
    this.subjectSpaceFiles.set(datasetId, reply);

    // `MNI2conform_*DOF.txt` is MNI → subject; the readout wants subject → MNI, which is its
    // inverse (`simnibs/utils/transformations.py`, `warp_coordinates`).
    const parsed = reply.affine === undefined ? null : parseTextAffine(reply.affine.text);
    const space: TemplateSpace = {
      name: 'MNI152',
      kind: 'simnibs',
      matrix: parsed === null ? identityMat4() : subjectToMniAffine(parsed),
      hasAffine: parsed !== null,
      nonlinearAvailable: reply.forwardField !== undefined,
      ...(parsed !== null && reply.affine !== undefined ? { affineFile: reply.affine.file } : {}),
    };
    this.engine.setTemplateSpace(datasetId, space);
  }

  /**
   * Load the two deformation fields for a subject, once, on demand.
   *
   * They go through `engine.addDataset` like any other volume — same worker, same `tetravox://file/…`
   * fetch, same fingerprint — but deliberately get **no layer**: nobody wants to look at a warp, and
   * `view/coord-spaces.ts` filters a referenced field out of the space menu for the same reason.
   */
  private async ensureDeformationFields(datasetId: DatasetId): Promise<void> {
    const files = this.subjectSpaceFiles.get(datasetId);
    if (files === undefined || this.fieldLoads.has(datasetId)) return;
    const dataset = this.store.getState().datasets.find((d) => d.id === datasetId);
    const existing = dataset?.kind === 'volume' ? dataset.toTemplate : undefined;
    if (existing?.forwardFieldId !== undefined) return;

    // Each field is attached **as it lands**, not after both. The forward warp is what the readout
    // needs, and it is the smaller of the two (97 MB against 230 MB); making the whole space wait
    // for the return warp would hold the number the user asked for behind one they have not asked
    // for yet.
    const attach = (patch: { forwardFieldId?: DatasetId; inverseFieldId?: DatasetId }): void => {
      const current = this.store.getState().datasets.find((d) => d.id === datasetId);
      const base = current?.kind === 'volume' ? current.toTemplate : undefined;
      if (base === undefined) return;
      this.engine.setTemplateSpace(datasetId, { ...base, ...patch });
    };

    const load = (async (): Promise<void> => {
      try {
        if (files.forwardField !== undefined) {
          const ds = await this.engine.addDataset({ kind: 'path', path: files.forwardField.path });
          attach({ forwardFieldId: ds.id });
        }
        if (files.inverseField !== undefined) {
          const ds = await this.engine.addDataset({ kind: 'path', path: files.inverseField.path });
          attach({ inverseFieldId: ds.id });
        }
      } catch (error: unknown) {
        this.toast(errorCode(error), 'toMNI warp', errorMessage(error));
      }
    })();
    this.fieldLoads.set(datasetId, load);
    await load;
  }

  /**
   * The cursor in one named space, already formatted — for the bar's permanent readout rows.
   *
   * Null when the space does not resolve, which the row renders as its `reason` rather than as a
   * blank: "MNI152 (nonlinear) — loading Conform2MNI_nonl.nii.gz…" is information, "—" is not.
   */
  coordInSpace(ref: CoordSpaceRef): string | null {
    const option = this.engine.coordinateSpaces().find((o) => sameSpace(o.ref, ref));
    const value = this.engine.toSpace(ref, readoutPoint(this.store.getState()));
    return value === null ? null : formatTriple(value, option?.decimals ?? 1);
  }

  /** §8: the copy button yields `-42.0 18.0 6.0`. */
  async copyCoordinate(): Promise<string> {
    const text = this.coordText();
    try {
      await globalThis.navigator?.clipboard?.writeText(text);
    } catch {
      // A denied clipboard is not a reason to lose the value; the field still shows it.
    }
    return text;
  }

  async pasteCoordinate(): Promise<boolean> {
    try {
      const text = await globalThis.navigator?.clipboard?.readText();
      if (typeof text !== 'string') return false;
      this.setCoordDraft(text);
      return this.jumpToCoordinate(text);
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------------------------------
  // Screenshot (§4.7, §8)
  // ------------------------------------------------------------------------------------------

  /**
   * The toolbar's one-click screenshot.
   *
   * Phase 2 gave this a *source* for its options — `UiState.screenshotOptions`, which the §4.7
   * dialog edits — and moved the render, the PNG check and the download into `saveScreenshot`, so
   * the button and the dialog's Save take the same path and the pHYs read-back happens on both.
   * The signature and the outcome are unchanged: it resolves `true` when a PNG was produced.
   */
  screenshot(): Promise<boolean> {
    return this.saveScreenshot(this.snapshotOptions());
  }

  /** The options the dialog last left, or §8's defaults. */
  snapshotOptions(): ScreenshotOptions {
    return this.store.getState().screenshotOptions;
  }

  // ------------------------------------------------------------------------------------------
  // §7.5 keyboard commands
  // ------------------------------------------------------------------------------------------

  runCommand(command: Command): void {
    switch (command.kind) {
      case 'cycleLayout':
        return this.cycleLayout();
      case 'toggleCrosshair':
        return this.toggleCrosshair();
      case 'resetView':
        return this.resetActiveView();
      case 'cameraPreset':
        return this.cameraPreset(command.preset);
      case 'toggleOrthographic':
        return this.toggleOrthographic();
      case 'cycleActiveLayer':
        return this.cycleActiveLayer(command.delta);
      case 'toggleActiveLayerVisible': {
        const id = this.store.getState().activeLayerId;
        if (id !== null) this.toggleVisible(id);
        return;
      }
      case 'reorderActiveLayer': {
        const id = this.store.getState().activeLayerId;
        if (id !== null) this.moveLayer(id, command.delta);
        return;
      }
      case 'stepVolumeIndex':
        return this.stepVolumeIndex(command.delta);
      case 'stepCursor':
        return this.stepCursor(command.steps);
      case 'nudgeCursor':
        return this.nudgeCursor(command.dx, command.dy);
      case 'toggleLeftPanel':
        return this.toggleLeftPanel();
      case 'toggleRightPanel':
        return this.toggleRightPanel();
      case 'toggleMeasure':
        return this.toggleMeasureMode();
      case 'cancelMeasurement':
        return this.cancelMeasurement();
      case 'removeLastAnnotation':
        return this.removeLastAnnotation();
      case 'removeSelectedAnnotation':
        return this.removeSelectedAnnotation();
      case 'toggleDrawing':
        return this.toggleDrawing();
      case 'toggleAnnotationsHidden':
        return this.toggleAnnotationsHidden();
      case 'toggleMarkTool':
        return this.toggleMarkTool(command.tool);
      case 'resetAll':
        return this.resetAll();
      case 'togglePaneLink':
        return this.togglePaneLink();
      case 'linkAllPanes':
        return this.linkAllPanes();
      case 'paneLook':
        return this.applyPaneLook(command.index);
    }
  }

  /**
   * §4.5's pane link (2026-12-12): unlink a slice pane at the shared cursor, so nothing moves until
   * the user moves it, or link it again, which snaps it back to the shared cursor. Defaults to the
   * active pane; the 3D pane has no link.
   */
  togglePaneLink(viewId: ViewId | null = this.store.getState().activeViewId): void {
    const view = this.engine.views.find((v) => v.id === viewId);
    if (view === undefined || !('mode' in view)) return;
    this.markDirty();
    this.engine.setView(view.id, {
      cursor: view.cursor === undefined ? [...this.engine.scene.cursor] : undefined,
    });
  }

  /** Link every unlinked slice pane again. */
  linkAllPanes(): void {
    for (const id of Object.keys(this.store.getState().paneCursors)) {
      this.markDirty();
      this.engine.setView(id, { cursor: undefined });
    }
  }

  /** The combined layouts the §8 toolbar offers. */
  get layouts(): readonly LayoutKind[] {
    return TOOLBAR_LAYOUTS;
  }

  // ------------------------------------------------------------------------------------------
  // §8 property editors, histogram and region panel (A-PROPS) — appended, per the shared-file rule
  // per the shared-file rule. Nothing above this line changed.
  // ------------------------------------------------------------------------------------------

  /**
   * The one call every §8 property control ends in.
   *
   * The editors build a `Partial<Layer>` in a pure function (each kind's own `state.ts`,
   * `panels/layers/volume/patches.ts`, `panels/regions/regions.ts`) and hand it here; §8's "no logic
   * in React" then holds by construction, because React never sees anything but an input event and
   * this method. An empty patch is not a render: a control that resolved to no change must cost
   * nothing.
   */
  patchLayer<T extends Layer>(id: LayerId, patch: Partial<T>): void {
    if (Object.keys(patch).length === 0) return;
    this.engine.updateLayer<T>(id, patch);
    this.engine.requestRender();
  }

  /**
   * The same call, for the three §7.4 switches that are **async loads with a progress state, not
   * instant checkboxes**: the first `edges.surface`, the first element field and the first
   * `colorMode:'label'` on a given mask each make the dataset's worker build the de-indexed geometry
   * variant. The panel shows a pending badge for `key` until the engine has settled — `whenSettled()`
   * (§7.2) is the frozen facade's own "what you asked for is on screen", so the badge cannot outlive
   * the build or clear before it starts.
   */
  async patchLayerAsync<T extends Layer>(
    id: LayerId,
    patch: Partial<T>,
    key: 'edges' | 'elmField' | 'label'
  ): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    this.setMeshPending(id, key, true);
    try {
      this.engine.updateLayer<T>(id, patch);
      this.engine.requestRender();
      await this.engine.whenSettled();
    } finally {
      this.setMeshPending(id, key, false);
    }
  }

  /**
   * Switch a mesh layer's field (§4.4's per-field state rides `selectField`'s patch). §7.4: the first
   * element field builds the de-indexed variant in the worker, so that one is the async switch.
   */
  async selectMeshField(id: LayerId, key: string): Promise<void> {
    const state = this.store.getState();
    const layer = state.layers.find((l) => l.id === id);
    if (layer?.kind !== 'mesh') return;
    const dataset = datasetOf(state, layer);
    if (dataset?.kind !== 'mesh') return;
    const next = selectField(dataset, layer, key);
    if (next.field?.source === 'elm' && layer.field?.source !== 'elm') {
      await this.patchLayerAsync<MeshLayer>(id, next, 'elmField');
      return;
    }
    this.patchLayer(id, next);
  }

  private setMeshPending(id: LayerId, key: string, on: boolean): void {
    this.store.setState((s) => {
      const current = s.meshPending[id] ?? [];
      const next = on
        ? current.includes(key)
          ? current
          : [...current, key]
        : current.filter((k) => k !== key);
      if (next.length === current.length) return {};
      const map = { ...s.meshPending };
      if (next.length === 0) delete map[id];
      else map[id] = next;
      return { meshPending: map };
    });
  }

  /**
   * Jump the cursor to a world point — R5's double-click-to-centroid, and the points panel's "go to
   * this electrode".
   */
  setCursorWorld(world: vec3): void {
    this.engine.setCursor(world);
  }

  /** Region-panel highlight. Chrome only — visibility goes through {@link patchLayer}. */
  selectRegions(layerId: LayerId, selection: SelectionState): void {
    this.store.setState((s) => ({
      regionSelection: { ...s.regionSelection, [layerId]: selection },
    }));
  }

  /** Record a `labelCentroids` (§6.5.2) result for a layer. */
  setRegionStats(layerId: LayerId, stats: readonly RegionStat[]): void {
    this.store.setState((s) => ({
      regionStats: { ...s.regionStats, [layerId]: [...stats] },
    }));
  }

  /**
   * Fill in R5's per-row voxel **count** and centroid, from §4.7's `labelCentroids`.
   *
   * The op runs in the dataset's worker (§4.3 keeps `VolumeDataset.data` on this thread "for probes
   * only", and a scan of 256×256×208 voxels is not a probe) and the engine caches it per
   * `(dataset, volumeIndex)`, so calling this once per mount is one pass over the volume for the
   * whole session. An empty answer — a layer that is not a label volume, or a worker that has gone
   * away — is recorded as such, so the panel stops asking and keeps rendering `—`.
   */
  async loadRegionStats(layerId: LayerId): Promise<void> {
    if (this.store.getState().regionStats[layerId] !== undefined) return;
    const rows = await this.engine.labelCentroids(layerId);
    this.setRegionStats(
      layerId,
      rows.map((r) => ({ id: r.id, count: r.count, centroid: r.centroid }))
    );
  }

  /**
   * 'Follow cursor' for a clip plane: while it is on, the plane's `offset` is re-derived from the
   * cursor on every `cursor` event, so the cut sweeps with the crosshair.
   *
   * The flag is `ClipPlane.followCursor` (§4.4, added by the Phase-2 integrator), so it is one
   * `updateLayer` like every other control and it survives `serialize()` / `load()`. The arithmetic
   * stays out of React either way: `planesThroughCursor` is a pure function in
   * `panels/layers/mesh/state.ts` and this class is its only caller.
   */
  setClipFollowsCursor(layerId: LayerId, index: number, on: boolean): void {
    const layer = this.store.getState().layers.find((l) => l.id === layerId);
    if (layer === undefined || (layer.kind !== 'mesh' && layer.kind !== 'surface')) return;
    this.patchLayer(layerId, setClipFollowsCursor(layer, index, on));
    if (!on) return;
    this.ensureClipCursorSubscription();
    this.applyClipFollowsCursor(layerId);
  }

  /** Move every following plane of `layerId` — or of every layer — through the current cursor. */
  applyClipFollowsCursor(layerId?: LayerId): void {
    const state = this.store.getState();
    const cursor = state.cursor;
    for (const layer of state.layers) {
      if (layerId !== undefined && layer.id !== layerId) continue;
      if (layer.kind !== 'mesh' && layer.kind !== 'surface') continue;
      const patch = planesThroughCursor(layer, cursor);
      if (Object.keys(patch).length > 0) this.engine.updateLayer(layer.id, patch);
    }
    this.engine.requestRender();
  }

  private clipCursorSubscribed = false;

  /**
   * One `cursor` subscription for every following plane, attached on first use and torn down by
   * `detach()` with the rest. One per plane would re-issue the same `updateLayer` once per plane per
   * cursor event.
   *
   * A scene **loaded** from disk can arrive with following planes without anything calling
   * `setClipFollowsCursor`, so `resyncFromEngine` arms this too.
   */
  private ensureClipCursorSubscription(): void {
    if (this.clipCursorSubscribed) return;
    this.clipCursorSubscribed = true;
    this.unsubscribers.push(
      this.engine.on('cursor', () => {
        const layers = this.store.getState().layers;
        if (
          !layers.some(
            (l) => (l.kind === 'mesh' || l.kind === 'surface') && anyPlaneFollowsCursor(l)
          )
        )
          return;
        this.applyClipFollowsCursor();
      })
    );
  }
  // ============================================================================================
  // Phase 2. Appended per the shared-file rule: new methods at
  // the end of the class, no existing signature changed.
  // ============================================================================================

  // ------------------------------------------------------------------------------------------
  // Dialogs (§8)
  // ------------------------------------------------------------------------------------------

  openDialogKind(dialog: DialogKind): void {
    this.store.setState({ dialog });
  }

  closeDialog(): void {
    this.store.setState({ dialog: 'none' });
  }

  toggleKeyboardHelp(): void {
    this.store.setState((s) => ({ dialog: s.dialog === 'keyboard' ? 'none' : 'keyboard' }));
  }

  /** The panes the screenshot dialog's `target: 'view'` selector offers (§4.7). */
  viewIds(): ViewId[] {
    return this.engine.views.map((v) => v.id);
  }

  // ------------------------------------------------------------------------------------------
  // Screenshot, with the whole §4.7 option set (audit P2-06)
  // ------------------------------------------------------------------------------------------

  setScreenshotOptions(options: ScreenshotOptions): void {
    this.screenshotOptionsTouched = true;
    this.store.setState({ screenshotOptions: options });
  }

  /** Render one with these options and hand back the Blob — the dialog's Preview, unfiltered. */
  captureScreenshot(options: ScreenshotOptions): Promise<Blob> {
    return this.engine.screenshot(options);
  }

  /**
   * A multi-panel figure (publication export, 2026-08-29): one `Engine.screenshot` per chosen pane
   * — so every panel keeps its own colour bar, letters and scale bar — assembled by `lib/figure.ts`
   * into one PNG with A/B/C labels and the DPI in `pHYs`. `options` is the per-panel capture
   * (`target`/`viewId` are overridden per pane); `figure` is the page.
   */
  async captureFigure(options: ScreenshotOptions, figure: FigureOptions): Promise<Blob> {
    const panels = figure.panels.length > 0 ? figure.panels : this.viewIds();
    const pngs: FigurePanel[] = [];
    for (const id of panels) {
      const blob = await this.engine.screenshot({ ...options, target: 'view', viewId: id });
      pngs.push({ id, png: new Uint8Array(await blob.arrayBuffer()) });
    }
    const bytes = await composeFigure(pngs, { ...figure, panels }, options.dpi ?? 144);
    return new Blob([bytes.slice()], { type: 'image/png' });
  }

  /**
   * Render and save. §11's obligation lives here rather than only in a test: the PNG's own `pHYs`
   * chunk is **parsed** and compared with the requested DPI, and what was found is recorded on
   * `lastScreenshot`, so a `dpi` the engine silently dropped is visible in the product.
   */
  async saveScreenshot(
    options: ScreenshotOptions,
    figure: FigureOptions | null = null
  ): Promise<boolean> {
    this.screenshotOptionsTouched = true;
    this.store.setState({ screenshotOptions: options, dialog: 'none' });
    const blob =
      figure === null
        ? await this.engine.screenshot(options)
        : await this.captureFigure(options, figure);
    // Reading back a blob this process just produced is not "raw file bytes on the UI thread"
    // (§5 rule 3): nothing was read from disk, and a screenshot is bounded by the canvas.
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const info = readPngInfo(bytes);
    const isPng = info !== null;
    this.store.setState({
      lastScreenshot: {
        bytes: blob.size,
        type: blob.type,
        isPng,
        at: this.now(),
        ...(info === null ? {} : { width: info.width, height: info.height }),
        ...(info?.dpi === undefined ? {} : { dpi: info.dpi }),
        ...(options.dpi === undefined ? {} : { requestedDpi: options.dpi }),
      },
    });
    if (isPng)
      this.download(blob, `tetravox-${figure === null ? '' : 'figure-'}${timestamp()}.png`);
    return isPng;
  }

  /** One `<a download>`, which main turns into a plain write (`installDownloadHandler`). */
  private download(blob: Blob, filename: string): void {
    if (typeof document === 'undefined') return;
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  // ------------------------------------------------------------------------------------------
  // Scene save/load — §4.6, §8, audit P2-07
  // ------------------------------------------------------------------------------------------

  /**
   * Mark the scene as changed since its last save or load — the title bar's `•`.
   *
   * A plain boolean rather than a comparison against the saved `ViewSpec`: `serialize()` walks every
   * layer and dataset, and this runs on the cursor path. Being *conservative* is the design — a
   * drag that ends where it began still marks the scene dirty, because an unnecessary save prompt
   * costs a keystroke and a missed one costs the work.
   *
   * A scene with nothing in it is never dirty: opening the app and moving the crosshair over an
   * empty grid must not offer to save an empty scene.
   */
  private markDirty(): void {
    if (this.store.getState().sceneDirty) return;
    if (this.engine.scene.datasets.size === 0) return;
    this.store.setState({ sceneDirty: true });
    this.syncTitle();
  }

  /**
   * The window title: `<scene name> • — Tetravox` (§8, directed task 13).
   *
   * `document.title` and not an IPC call: Electron mirrors it onto the `BrowserWindow`, so one
   * assignment reaches the title bar, the window menu and the macOS window list, and the E2E can
   * read it from the page it is already driving.
   */
  private syncTitle(): void {
    if (typeof document === 'undefined') return;
    const state = this.store.getState();
    const { sceneFile, sceneDirty } = state;
    // §13.3: a module's unsaved edits mark the title too. They have to be their own flag —
    // `sceneDirty` is set by any cursor click, so it could never mean "the contacts were edited".
    const mark = sceneDirty || anyModuleDirty(state) ? ' •' : '';
    document.title = sceneFile === null ? `Tetravox${mark}` : `${sceneFile.name}${mark} — Tetravox`;
  }

  /** Close every dataset, which is the only way their wasm heaps come back (§5 rule 1). */
  newScene(): void {
    this.sceneLoad?.abort();
    this.sceneLoad = null;
    for (const dataset of [...this.engine.scene.datasets.values()]) {
      this.engine.removeDataset(dataset.id);
    }
    this.store.setState({
      sceneFile: null,
      sceneError: null,
      sceneDirty: false,
      relocate: null,
      dialog: 'none',
      loads: [],
    });
    // "New" is an empty scene, and §4.5's measurements are scene state like everything else here —
    // removing the datasets drops their layers but says nothing about a measurement, which has no
    // dataset to be dropped with (directed task 11).
    this.clearMeasurements();
    this.setMeasureMode(false);
    this.clearMarks();
    this.engine.setMarkTool(null);
    this.store.setState({ markTool: null });
    this.setAnnotationsHidden(false);
    // §13.2: an empty scene carries no module blocks, and the slot empties with it. This is also
    // what `applyScene` relies on to start from nothing before it adopts the file's own blocks.
    this.clearModules();
    this.syncTitle();
    this.engine.requestRender();
    this.syncLayers();
  }

  /** Snapshot the live scene without changing its attachment or native Save behavior. */
  async handleSceneRequest(request: SceneRequest): Promise<SceneSnapshot> {
    if (request.action === 'open-scene') {
      if (!(await this.openScenePath(request.path)))
        throw new Error('Viewer could not open the scene');
      if (this.store.getState().sceneFile?.path !== request.path)
        throw new Error('Viewer scene changed during open');
      return { scenePath: request.path };
    }
    const attached = this.store.getState().sceneFile;
    if (request.expectedScenePath !== undefined && attached?.path !== request.expectedScenePath) {
      throw new Error('Viewer scene does not match expectedScenePath');
    }
    try {
      this.engine.setSceneDir?.(dirName(request.path));
      const text = serialiseScene(this.engine.serialize(), request.path, {
        theme: this.store.getState().themeChoice,
        extensions: this.store.getState().moduleBlocks,
      });
      return { ...(attached ? { scenePath: attached.path } : {}), text };
    } finally {
      this.engine.setSceneDir?.(attached ? dirName(attached.path) : null);
    }
  }

  /** Save to the attached file when there is one, else fall through to Save As. */
  async saveScene(): Promise<boolean> {
    const attached = this.store.getState().sceneFile;
    if (attached === null) return this.saveSceneAs();
    return this.writeScene(attached.path);
  }

  /**
   * ⇧⌘S. The sheet opens on `<first dataset's directory>/<name>.tetravox.json` (directed task 13),
   * so the common gesture — save this beside the data I am looking at — is one keystroke and Enter.
   */
  async saveSceneAs(): Promise<boolean> {
    const path = await bridge().saveSceneDialog(defaultScenePath(this.engine.serialize()));
    if (path === null) return false;
    return this.writeScene(path);
  }

  private async writeScene(path: string): Promise<boolean> {
    // `setSceneDir` is what makes §4.6's `DatasetRef.path` relative to **this** file rather than to
    // the datasets' common directory, so a scene saved somewhere else still resolves relatively.
    this.engine.setSceneDir?.(dirName(path));
    const spec = this.engine.serialize();
    // No `measurements` extra: `Engine.serialize()` writes `Scene.measurements` itself now
    // (directed task 11), so `spec` already carries the live list — see `SceneExtras`.
    const text = serialiseScene(spec, path, {
      theme: this.store.getState().themeChoice,
      // §13.2, and the whole map: blocks belonging to modules this build does not have are written
      // back verbatim rather than dropped.
      extensions: this.store.getState().moduleBlocks,
    });
    const result = await bridge().writeSceneFile(path, text);
    if (!result.ok) {
      const message = result.error ?? 'could not write the scene file';
      this.store.setState({ sceneError: message });
      this.toast('io', baseName(path), message);
      return false;
    }
    const saved = result.path ?? path;
    this.store.setState({
      sceneFile: { path: saved, name: baseName(saved), savedAt: this.now() },
      sceneError: null,
      sceneDirty: false,
    });
    this.syncTitle();
    void this.rememberRecent(saved);
    // ⌘S is the *scene's* (`main/menu.ts`). A module writes its own files from its own panel, so say
    // so plainly rather than letting a user believe the tsv was saved too.
    this.warnModuleUnsaved();
    return true;
  }

  /**
   * Push a path to the head of File ▸ Open Recent, and mirror the list back into the store.
   *
   * Main owns `settings.json` and the menu, so this is one round trip that both persists the entry
   * and rebuilds the menu; the reply is the merged settings, which is what the settings dialog
   * renders. Failure is silent on purpose — a recent-files list that could not be written is not a
   * reason to fail a save that already landed on disk.
   */
  private async rememberRecent(path: string): Promise<void> {
    const settings = await bridge().rememberScene(path);
    if (settings !== null) this.store.setState({ recentScenes: [...settings.recentScenes] });
  }

  /** File ▸ Open Scene…, and the toolbar's scene-open button. */
  async openSceneDialog(): Promise<boolean> {
    const opened = await bridge().openSceneDialog();
    if (opened === null) return false;
    return this.openScenePath(opened.path);
  }

  /**
   * Open a scene file by path.
   *
   * The resolve order is §4.6's, and the relocate dialog appears only for what none of the candidates
   * found: `path` against the scene's own directory, then `absPath`, then the basename beside the
   * scene. `bridge().allowPath` doubles as the existence check — it returns null for a path that does
   * not resolve — which is what keeps the renderer from stat-ing the filesystem itself (§5 rule 9).
   */
  async openScenePath(scenePath: string): Promise<boolean> {
    // §13.3: opening a scene replaces this one, so a module holding unsaved edits is asked first.
    // This single guard covers three of the five sites — Open Scene…, File ▸ Open Recent and the
    // drop route all arrive here.
    if (!(await this.confirmDiscardModuleEdits('Opening a scene'))) return false;
    // A scene that arrives by **drop** has never been through a dialog, so main has not admitted it
    // to the `tetravox://file/…` allow-list and `readSceneFile` would refuse it (directed task 13).
    // The call is idempotent, so the dialog and Open Recent routes — which are already admitted —
    // take the same line, and a path that no longer exists returns null here and is reported as a
    // missing file rather than as a permissions error.
    const admitted = await bridge().allowPath(scenePath);
    if (admitted === null) {
      const message = 'the scene file could not be found';
      this.reportSceneError(message, baseName(scenePath));
      return false;
    }
    const read = await bridge().readSceneFile(admitted.path);
    if (!read.ok || read.text === undefined) {
      const message = read.error ?? 'could not read the scene file';
      this.store.setState({ sceneError: message });
      this.toast('io', baseName(scenePath), message);
      return false;
    }
    const parsed = parseScene(read.text);
    if (!parsed.ok || parsed.spec === undefined) {
      const message = parsed.error ?? 'not a Tetravox scene';
      this.store.setState({ sceneError: message });
      this.toast('parse', baseName(scenePath), message);
      return false;
    }

    const spec = parsed.spec;
    const sceneDir = dirName(scenePath);
    const resolved: Record<string, string> = {};
    const missing: RelocateRow[] = [];
    for (const ref of spec.datasets) {
      const tried = relocationCandidates(ref, sceneDir);
      let found: string | null = null;
      for (const candidate of tried) {
        const allowed = await bridge().allowPath(candidate);
        if (allowed !== null) {
          found = allowed.path;
          break;
        }
      }
      if (found === null) missing.push({ ref, tried, picked: null });
      else resolved[ref.id] = found;
    }

    if (missing.length > 0) {
      // §8: "a missing dataset opens a 'relocate' dialog". The scene is not applied until the user
      // has answered — half a scene with the wrong datasets in it is worse than no scene at all.
      this.store.setState({
        relocate: { spec, scenePath, resolved, missing },
        dialog: 'relocate',
        sceneError: null,
      });
      return false;
    }
    return this.applyScene(spec, scenePath, resolved);
  }

  /** Show a scene failure where §8 shows one: the toolbar's scene slot, and a toast. */
  reportSceneError(message: string, name = 'scene'): void {
    this.store.setState({ sceneError: message });
    this.toast('io', name, message);
  }

  /** The relocate dialog's answer: one path per missing ref, `null` for the ones to skip. */
  async resolveRelocate(paths: readonly (string | null)[]): Promise<boolean> {
    const request = this.store.getState().relocate;
    if (request === null) return false;
    const resolved = { ...request.resolved };
    for (const [index, row] of request.missing.entries()) {
      const path = paths[index] ?? null;
      if (path !== null) resolved[row.ref.id] = path;
    }
    this.store.setState({ relocate: null, dialog: 'none' });
    return this.applyScene(request.spec, request.scenePath, resolved);
  }

  cancelRelocate(): void {
    this.store.setState({ relocate: null, dialog: 'none' });
  }

  /** Open the OS picker for one missing ref; returns the path the user chose, or null. */
  async pickRelocation(ref: DatasetRef): Promise<string | null> {
    const opened = await bridge().relocateDialog(ref.name);
    return opened === null ? null : opened.path;
  }

  /**
   * Hand the spec to `Engine.load`, then reconcile.
   *
   * Two things happen after `load` that are the shell's and not the engine's. **The dataset-id
   * remap**: `load` re-adds datasets with fresh ids, so the spec's ids mean nothing afterwards and
   * the map from one to the other is built from the path each ref resolved to — the same path that
   * was handed to `resolve`. **The layer reconcile** (`lib/scene.ts`): `Engine.load` does not restore
   * `spec.layers` today (audit P2-07, E-SCENE's), so the shell asks for the layers that are missing.
   * When P2-07 lands, `layersToRestore` finds counterparts and returns nothing.
   */
  private async applyScene(
    spec: ViewSpec,
    scenePath: string | null,
    resolved: Record<string, string>
  ): Promise<boolean> {
    this.restoringScene += 1;
    try {
      return await this.restoreScene(spec, scenePath, resolved);
    } finally {
      this.restoringScene -= 1;
    }
  }

  private async restoreScene(
    spec: ViewSpec,
    scenePath: string | null,
    resolved: Record<string, string>
  ): Promise<boolean> {
    this.newScene();
    const load = new AbortController();
    this.sceneLoad = load;
    const current = (): boolean => this.sceneLoad === load && !load.signal.aborted;
    // §5 directive A2: `tetravox://file/…` serves only what main has allow-listed, and `Engine.load`
    // asks the loader for each ref's §6.5.1 sidecars — derived from wherever the dataset resolved
    // to (`sidecarPathsFor`, the engine's own function, so the two cannot drift). Without this the
    // request 403s and the sidecar is silently absent again: the tissue table reads `tag 1099` and
    // the head is the fallback palette. `allowPath` doubles as the existence check, so a sidecar
    // that did not travel with its dataset is simply not listed and the load carries on without it.
    for (const ref of spec.datasets) {
      const path = resolved[ref.id];
      if (path === undefined) continue;
      for (const sidecar of Object.values(sidecarPathsFor(ref, path)).flat()) {
        if (sidecar !== undefined) await bridge().allowPath(sidecar);
        if (!current()) return false;
      }
    }
    if (!current()) return false;
    try {
      await this.engine.load(
        migrateSpecLayout(spec),
        (ref: DatasetRef) => resolved[ref.id] ?? null,
        load.signal
      );
    } catch (error: unknown) {
      if (!current()) return false;
      this.resyncFromEngine();
      const message = errorMessage(error);
      this.store.setState({ sceneError: message });
      this.toast(errorCode(error), scenePath === null ? 'scene' : baseName(scenePath), message);
      return false;
    }

    if (!current()) return false;
    const byPath = new Map<string, DatasetId>();
    for (const dataset of this.engine.scene.datasets.values()) {
      if (dataset.path !== undefined) byPath.set(dataset.path, dataset.id);
    }
    const datasetIdMap = new Map<string, DatasetId>();
    for (const ref of spec.datasets) {
      const path = resolved[ref.id];
      const live = path === undefined ? undefined : byPath.get(path);
      if (live !== undefined) datasetIdMap.set(ref.id, live);
    }

    for (const add of layersToRestore({
      specLayers: spec.layers,
      liveLayers: this.engine.scene.layers,
      datasetIdMap,
    })) {
      this.engine.addLayer({
        ...(add.patch as Partial<Layer>),
        datasetId: add.datasetId,
        kind: add.kind,
      } as NewLayer);
    }

    // §13.2's blocks, **after** `layersToRestore`: a module finds its own layer by `LayerBase.module`
    // and there would be no layer to find before this point.
    await this.restoreModuleBlocks(spec, load.signal);
    if (!current()) return false;

    // §4.6 v2's optional theme: applied when the scene names one, ignored when it does not, so a
    // scene never silently overrides a preference it said nothing about (directed task 13).
    if (spec.theme !== undefined) this.setThemeChoice(spec.theme);

    this.engine.setSceneDir?.(scenePath === null ? null : dirName(scenePath));
    this.engine.requestRender();
    this.resyncFromEngine();
    this.store.setState({
      sceneFile:
        scenePath === null ? null : { path: scenePath, name: baseName(scenePath), savedAt: null },
      sceneError: null,
      // A scene that has just been loaded is exactly the file on disk. The loads above emit
      // `datasets` and `layers`, which mark it dirty, so this must come **after** them.
      sceneDirty: false,
    });
    this.syncTitle();
    if (scenePath !== null) void this.rememberRecent(scenePath);
    return true;
  }

  /**
   * Re-read the scene projections the store caches.
   *
   * `Engine.load` writes cursor, layout and the radiological flag straight into the scene store
   * without emitting `cursor` or `layers` for each, so after a load the UI's projections would still
   * describe the previous scene. Everything read here comes from `engine.scene`; nothing is computed.
   */
  private resyncFromEngine(): void {
    // A loaded scene can bring `followCursor` planes with it (§4.4), and nothing called
    // `setClipFollowsCursor` to arm the subscription for them.
    if (
      this.engine.scene.layers.some(
        (l) => (l.kind === 'mesh' || l.kind === 'surface') && anyPlaneFollowsCursor(l)
      )
    ) {
      this.ensureClipCursorSubscription();
    }
    const { engine, store } = this;
    store.setState({
      radiological: engine.scene.radiological,
      crosshair: engine.scene.annotations.crosshair,
      colorbars: engine.scene.annotations.colorbars,
      scaleBar: engine.scene.annotations.scaleBar,
      orientationCube: engine.scene.annotations.orientationCube,
      annotationsHidden: engine.scene.annotations.marks === false,
      cursor: engine.scene.cursor,
      layoutKind: engine.scene.layout.kind,
      cells: [...engine.scene.layout.cells],
      activeViewId: engine.scene.layout.cells[0] ?? null,
      quality: engine.scene.quality.name,
      comparePanes: [...(engine.scene.compare ?? [])],
      paneCursors: paneCursorsOf(engine.views),
    });
    this.syncLayers();
    this.refreshThumbnails();
  }

  /** The File menu's scene commands, pushed from main (`main/menu.ts`). */
  async runSceneCommand(command: SceneCommand): Promise<void> {
    switch (command) {
      case 'new':
        // §13.3: the menu's New is one of the five guarded sites. `newScene()` itself stays
        // synchronous, so every other caller of it is unchanged.
        return this.requestNewScene();
      case 'open':
        await this.openSceneDialog();
        return;
      case 'save':
        await this.saveScene();
        return;
      case 'saveAs':
        await this.saveSceneAs();
        return;
    }
  }

  // ------------------------------------------------------------------------------------------
  // Coordinate bar — the MNI column (audit P2-10)
  // ------------------------------------------------------------------------------------------

  /** `VolumeDataset.toTemplate` for the MNI column, or null when no loaded volume carries one. */
  templateSource(): ReturnType<typeof templateSource> {
    return templateSource(this.store.getState());
  }

  // ------------------------------------------------------------------------------------------
  // `.msh.opt` defaults chip + Reset (§7.6; audit P2-11)
  // ------------------------------------------------------------------------------------------

  /**
   * Re-seed a mesh layer from its `.msh.opt` sidecar.
   *
   * §7.6: "`<mesh>.msh.opt` seeds tag colours/visibility, field range, colormap and colorbar on open,
   * with a 'defaults from X.msh.opt' chip and a one-click Reset." E-SCENE owns the *seeding* in
   * `scene/fromMeta.ts`; this is the Reset, and it re-applies the same source — `MeshDataset.opt`,
   * which lives on the dataset and is therefore still intact after the user has edited the layer.
   *
   * `MshOptions.tagColor` is already 0..1 (§4.1 converts once, in `fromMeta`), so this copies the
   * colours through without arithmetic. A second `/255` here is exactly the bug §4.1 forbids.
   */
  resetMeshOptDefaults(layerId: LayerId): boolean {
    const state = this.store.getState();
    const layer = state.layers.find((l) => l.id === layerId);
    if (layer === undefined || layer.kind !== 'mesh') return false;
    const dataset = state.datasets.find((d) => d.id === layer.datasetId);
    if (dataset === undefined || dataset.kind !== 'mesh' || dataset.opt === undefined) return false;

    const opt = dataset.opt;
    const tagStyle: MeshLayer['tagStyle'] = {};
    for (const tag of dataset.tags) {
      const color = opt.tagColor[tag.id];
      tagStyle[tag.id] = {
        visible: opt.tagVisible[tag.id] ?? true,
        opacity: 1,
        ...(color === undefined ? {} : { color }),
      };
    }
    const view = opt.views[0];
    const patch: Partial<MeshLayer> = { tagStyle };
    if (view?.customMin !== undefined && view.customMax !== undefined) {
      patch.scale = { kind: 'linear', lo: view.customMin, hi: view.customMax };
    }
    if (view?.showScale !== undefined) patch.showColorbar = view.showScale;
    this.engine.updateLayer<MeshLayer>(layerId, patch);
    this.engine.requestRender();
    return true;
  }

  // ------------------------------------------------------------------------------------------
  // R5 — "Save LUT…": export the edited label colours
  // ------------------------------------------------------------------------------------------

  /**
   * The rows a "Save LUT…" would write for one layer, or null when it has no label table.
   *
   * Three sources, matching R5's "one Region panel for every labelled thing": a label **volume**'s
   * `labelTable`, a mesh layer's `label.table` for `.annot` / `.label.gii`, and a mesh's **tissue
   * tags**, where an edited colour lives on `tagStyle[id].color` and the name on `MeshTag.name`.
   * A-PROPS's colour picker writes into exactly those three places, so this reads edits without
   * needing a second copy of them.
   */
  lutEntriesFor(layerId: LayerId): LutEntry[] | null {
    const state = this.store.getState();
    const layer = state.layers.find((l) => l.id === layerId);
    if (layer === undefined) return null;
    const dataset = state.datasets.find((d) => d.id === layer.datasetId);
    if (dataset === undefined) return null;

    if (layer.kind === 'volume' && dataset.kind === 'volume') {
      const table = dataset.labelTable;
      return table === undefined ? null : fromLabelEntries(table.entries);
    }
    if (layer.kind === 'surface' && dataset.kind === 'mesh') {
      return layer.annotation === undefined
        ? null
        : fromLabelEntries(layer.annotation.table.entries);
    }
    if (layer.kind === 'mesh' && dataset.kind === 'mesh') {
      if (layer.label !== undefined) return fromLabelEntries(layer.label.table.entries);
      if (dataset.tags.length === 0) return null;
      return dataset.tags.map((tag) => ({
        id: tag.id,
        name: tag.name ?? `tag_${tag.id}`,
        color: layer.tagStyle[tag.id]?.color ?? tag.color,
      }));
    }
    return null;
  }

  /** Write a layer's label colours out as a LUT §7.6's own parsers can read back. */
  async saveLut(layerId: LayerId, format: LutFormat = 'simnibs'): Promise<boolean> {
    const entries = this.lutEntriesFor(layerId);
    if (entries === null || entries.length === 0) {
      this.store.setState({ sceneError: 'that layer has no label table to export' });
      return false;
    }
    const layer = this.store.getState().layers.find((l) => l.id === layerId);
    const path = await bridge().saveSceneDialog(lutFileName(layer?.name ?? 'labels'));
    if (path === null) return false;
    const result = await bridge().writeSceneFile(path, formatLut(entries, format));
    if (!result.ok) {
      const message = result.error ?? 'could not write the LUT';
      this.store.setState({ sceneError: message });
      this.toast('io', baseName(path), message);
      return false;
    }
    this.store.setState({ sceneError: null });
    return true;
  }

  // ------------------------------------------------------------------------------------------
  // Header panel (§8: the raw header, `VolumeDataset.headerJson`, verbatim)
  // ------------------------------------------------------------------------------------------

  setHeaderDataset(id: DatasetId | null): void {
    this.store.setState({ headerDatasetId: id });
  }

  // ------------------------------------------------------------------------------------------
  // A-COLLAPSE (appended): the layer panel's disclosures. Chrome only — no §4.7 call belongs
  // here, because whether a row is shut is not something the engine has an opinion about.
  // ------------------------------------------------------------------------------------------

  setLayerCollapsed(id: LayerId, collapsed: boolean): void {
    this.store.setState((s) => {
      if ((s.collapsedLayers[id] === true) === collapsed) return {};
      const next = { ...s.collapsedLayers };
      if (collapsed) next[id] = true;
      else delete next[id];
      return { collapsedLayers: next };
    });
  }

  toggleLayerCollapsed(id: LayerId): void {
    this.setLayerCollapsed(id, this.store.getState().collapsedLayers[id] !== true);
  }

  /** The panel-header control: shut every row while any is open, otherwise open them all. */
  setAllLayersCollapsed(collapsed: boolean): void {
    this.store.setState((s) => {
      if (!collapsed)
        return Object.keys(s.collapsedLayers).length === 0 ? {} : { collapsedLayers: {} };
      const next: Record<LayerId, boolean> = {};
      for (const layer of s.layers) next[layer.id] = true;
      return { collapsedLayers: next };
    });
  }

  toggleAllLayersCollapsed(): void {
    this.setAllLayersCollapsed(collapseAllAction(this.store.getState()) === 'collapse');
  }

  /** Settings ▸ Appearance: the layer panel shows only the active layer's editor. */
  setOneLayerOpen(on: boolean): void {
    if (this.store.getState().oneLayerOpen === on) return;
    this.store.setState({ oneLayerOpen: on });
    this.savePanels();
  }

  // ============================================================================================
  // Modules (2026-08-30; ARCHITECTURE.md §13). Appended per the shared-file rule: new members at
  // the end of the class, nothing above this line reordered or repurposed.
  //
  // Everything here is **generic**. There is no module name in this file, and there must never be
  // one: a module contributes a directory and a line in `modules/registry.ts`, and the shell reads
  // it out of the manifest. `modules.test.ts` is what keeps that honest.
  // ============================================================================================

  /**
   * The live modules, by id — **a map since 2026-08-31** (§13.10).
   *
   * It was one session, because §13.3 said one tool at a time and the slot is one section of one
   * column. Pop-out is what makes several defensible: a module in its own window is not competing
   * for the aside, so the reason for the singleton was the *layout*, not the host. The host was
   * always per-module — `createModuleHost(deps, manifest)` closes over the id, `moduleStatus` and
   * `moduleDirty` are keyed by id, and `ExtensionBlock` is per module — so this is the map those
   * three already implied.
   *
   * At most one session is `placement: 'docked'`, and **that one is `UiState.activeModule`**: every
   * existing caller, key row, golden and E2E that says "the active module" still means the module in
   * the slot, and reads the same field to find it.
   */
  private readonly moduleSessions = new Map<string, ModuleSession>();

  /**
   * The launch query the registry filters fixtures with — the `?engine=mock` seam
   * (`engine/factory.ts`), read once so a unit test (no `location`) and a `--job` window can both
   * set it.
   */
  private moduleSearch: string = globalThis.location?.search ?? '';

  /** Listeners on the app-level scene edges a module can subscribe to (`ModuleEvents`). */
  private readonly sceneListeners = new Set<(event: ModuleSceneEvent) => void>();

  /** Listeners on the engine's `pointTool` event (`ModuleEvents.pointTool`). */
  private readonly pointToolListeners = new Set<(event: PointToolEvent) => void>();

  /** Listeners on the engine's `probe` event (`ModuleEvents.probe`). */
  private readonly probeListeners = new Set<
    (event: { world: vec3; result: ProbeResult }) => void
  >();

  /** The confirm question in flight, paired with its `ConfirmRequest.id`. */
  private pendingConfirm: { id: number; resolve: (choice: 0 | 1 | 2) => void } | null = null;
  private confirmSeq = 0;

  /** Test and `--job` seam: which fixtures the registry offers. See {@link moduleSearch}. */
  setModuleSearch(search: string): void {
    this.moduleSearch = search;
  }

  /** The modules this window offers, in switcher order. */
  modules(): readonly ModuleRegistration[] {
    return enabledModules(this.moduleSearch);
  }

  /** The active module's manifest, or null — what the slot's header and the key rows read. */
  activeModuleManifest(): ModuleManifest | null {
    return this.dockedSession()?.manifest ?? null;
  }

  /** The docked session — the one in the slot, which is `UiState.activeModule` (§13.10). */
  private dockedSession(): ModuleSession | null {
    for (const session of this.moduleSessions.values()) {
      if (session.placement === 'docked') return session;
    }
    return null;
  }

  /**
   * Every live module, in switcher order, with where it is showing (§13.10).
   *
   * What the popped-out windows are rendered from: `Shell.tsx` maps this to one `ModuleWindow` per
   * `placement: 'window'` entry, and the slot renders the docked one exactly as before.
   */
  moduleSessionsInfo(): readonly { manifest: ModuleManifest; placement: ModulePlacement }[] {
    return [...this.moduleSessions.values()].map(({ manifest, placement }) => ({
      manifest,
      placement,
    }));
  }

  /** One live module's panel, by id — the docked one's is {@link modulePanel}. */
  modulePanelFor(id: string): ComponentType | null {
    return this.moduleSessions.get(id)?.instance.Panel ?? null;
  }

  /** Where a module is showing, or `null` when it is not live at all. */
  modulePlacement(id: string): ModulePlacement | null {
    return this.moduleSessions.get(id)?.placement ?? null;
  }

  /**
   * The active module's panel component, or null.
   *
   * `UiState.activeModule` is set only after `activate` resolves, so a component that saw a non-null
   * id can rely on this being non-null in the same render.
   */
  modulePanel(): ComponentType | null {
    return this.dockedSession()?.instance.Panel ?? null;
  }

  /**
   * The active module's host, or null.
   *
   * The wiring's own seam: it is the object `activateModule` built out of the engine, the bridge and
   * this controller, and a test that arms the point tool or asks for a peak centroid through it is
   * testing the wiring rather than a re-creation of it. Read-only in practice — the module holds the
   * same object — and never a way for the shell to act *as* a module: everything here is generic.
   */
  moduleHost(id?: string): ModuleHost | null {
    if (id !== undefined) return this.moduleSessions.get(id)?.host ?? null;
    // No id: the docked module, and — for a build whose only module is in a window — the one live
    // session, so a harness that never docked anything still reaches the host it just activated.
    return (this.dockedSession() ?? [...this.moduleSessions.values()][0])?.host ?? null;
  }

  /**
   * Put a module in the slot, loading it the first time (§13.1).
   *
   * Idempotent for the module that is already there. Another module in the slot is disposed first —
   * which is **not** destructive: a module's edits live in the scene's layers and its own state
   * lives in `moduleBlocks`, so re-activating it restores through `restoreBlock`, exactly as opening
   * a scene does. One code path for "come back to where I was".
   *
   * An `activate` that throws becomes a toast and leaves the slot empty. It must never leave a
   * half-built view grid behind, which is why the store is written only on success.
   */
  async activateModule(id: string, placement: ModulePlacement = 'docked'): Promise<boolean> {
    // Already live: this is a *move*, not a second activation. Re-activating what is already in the
    // slot has always been a no-op and still is; asking for the other placement is the pop-out and
    // the re-dock, and neither disposes anything.
    if (this.moduleSessions.has(id)) {
      this.setModulePlacement(id, placement);
      if (placement === 'docked') this.store.setState({ inspectTabSelected: false });
      return true;
    }
    const registration = registrationFor(id, this.moduleSearch);
    if (registration === null) return false;
    // Only the *slot* is exclusive. A second docked module would have to share one column with the
    // first; a second windowed one has its own window and shares nothing, which is the whole point.
    if (placement === 'docked') this.undockForNewDockedModule();
    let instance: ModuleInstance;
    // Declared outside the `try` so the catch can tear it down (2026-08-30): `activate` may register
    // store projections and a `pointTool` listener and *then* throw — seeg's `createModel`
    // subscribes five before `adoptOrphanLayer`, which a hand-edited scene can make throw — and
    // without this those listeners stayed attached for the life of the window, with no
    // `moduleSession` for `deactivateModule` to reach them through. Every retry leaked another set.
    let host: ModuleHost | null = null;
    try {
      const loaded = await registration.load();
      host = createModuleHost(
        {
          controller: this,
          store: this.store,
          tool: this.moduleTool(),
          // §5 rule 11's channels, with the manifest that names the reader, the writer and the
          // sibling patterns; `allowPath` is the renderer's existing sidecar probe (§13.1).
          files: createHostFiles(registration.manifest, (path) => bridge().allowPath(path)),
          peakCentroid: (datasetId, world, radiusMm) =>
            this.modulePeakCentroid(datasetId, world, radiusMm),
          // §4.3's third read shape and §4.7's screenshot, both bound to the module's id so the
          // gate below can ask "is this extension still live" (2026-09-03).
          sampleVolume: (datasetId, worldPoints, opts) =>
            this.moduleSampleVolume(datasetId, worldPoints, opts),
          tracts: this.moduleTracts(),
          openFile: (path) => this.moduleOpenFile(path),
          capture: {
            setView: (preset, opts) => this.moduleSetView(registration.manifest.id, preset, opts),
            screenshot: (opts) => this.moduleScreenshot(registration.manifest.id, opts),
          },
          panels: this.modulePanels(registration.manifest),
        },
        registration.manifest
      );
      instance = await loaded.activate(host);
    } catch (error: unknown) {
      // Same teardown order as `deactivateModule`, minus the instance there never was one of.
      if (host !== null) disposeModuleHost(host);
      this.toast('io', registration.manifest.title, errorMessage(error));
      return false;
    }
    this.moduleSessions.set(registration.manifest.id, {
      manifest: registration.manifest,
      host,
      instance,
      placement,
    });
    if (placement === 'docked') this.store.setState({ inspectTabSelected: false });
    this.syncModulePlacements();
    // A block this scene already carries is the module's own previous state — from the file it was
    // opened from, or from the last time it was in the slot.
    const block = this.store.getState().moduleBlocks[id];
    if (block !== undefined && instance.restoreBlock !== undefined) {
      try {
        await instance.restoreBlock(block);
      } catch (error: unknown) {
        this.toast('parse', registration.manifest.title, errorMessage(error));
      }
    }
    return true;
  }

  /**
   * Close a module. The module's block and its dirty flag survive — see {@link activateModule}.
   *
   * With no id it is the **docked** one, which is what every pre-2026-08-31 caller meant by "empty
   * the slot" and what the slot's ✕ still means.
   */
  deactivateModule(id?: string): void {
    const target = id ?? this.dockedSession()?.manifest.id;
    if (target === undefined) return;
    const session = this.moduleSessions.get(target);
    if (session === undefined) return;
    this.moduleSessions.delete(target);
    try {
      session.instance.dispose();
    } finally {
      disposeModuleHost(session.host);
      // §5 rule 11 (2026-08-30): the Save sheet's admissions belong to the editing session, not to
      // the process. The instance's own `savePath` has just died with it, so the next save shows a
      // sheet anyway — main should not still be holding the last subject's paths open in the
      // meantime. `?.` because a stand-in bridge need not carry the member.
      bridge().moduleClearWrites?.(session.manifest.id);
      this.syncModulePlacements();
    }
  }

  /** The switcher's toggle: the same module twice is "close it", wherever it is showing. */
  async toggleModule(id: string, placement: ModulePlacement = 'docked'): Promise<void> {
    const state = this.store.getState();
    if (state.activeModule === id && state.inspectTabSelected) {
      // Its panel is out of sight behind Inspect, so selecting it means "show it", not "close it".
      this.showDockedModule();
      return;
    }
    if (this.moduleSessions.has(id)) {
      this.deactivateModule(id);
      return;
    }
    await this.activateModule(id, placement);
  }

  /** The module stays mounted behind Inspect (§13.3). */
  showInspectTab(): void {
    this.store.setState({ inspectTabSelected: true });
  }

  /** The toolbar's Inspect button. It has to be seen to mean anything, so a folded panel opens. */
  toggleInspect(): void {
    const { inspectTabSelected, rightPanelCollapsed } = this.store.getState();
    if (inspectTabSelected && !rightPanelCollapsed) return this.showDockedModule();
    if (rightPanelCollapsed) this.toggleRightPanel();
    this.showInspectTab();
  }

  /** Back to the docked module, whichever of its tabs was last chosen. */
  showDockedModule(): void {
    this.store.setState({ inspectTabSelected: false });
  }

  /** Choose one of a module's declared tabs: the row's click and `host.ui.setPanelTab` alike. */
  setModulePanelTab(id: string, tab: string): void {
    this.store.setState((s) => ({
      modulePanelTabs: { ...s.modulePanelTabs, [id]: tab },
      // A module in its own window has no row here, so it must not take the row from another one.
      inspectTabSelected: s.activeModule === id ? false : s.inspectTabSelected,
    }));
  }

  /** `host.ui`'s tab members, over the store, for one activation (§13.3). */
  private modulePanels(manifest: ModuleManifest): NonNullable<ModuleHostDeps['panels']> {
    const { id } = manifest;
    const current = (): string | null => selectedPanelTab(this.store.getState(), manifest);
    return {
      panelTab: current,
      setPanelTab: (tab) => {
        if (!manifest.ui?.panelTabs?.some((t) => t.id === tab)) {
          throw new ModuleHostError(`${id} declares no panel tab "${tab}"`);
        }
        this.setModulePanelTab(id, tab);
      },
      onPanelTab: (cb) => {
        let last = current();
        return this.store.subscribe(() => {
          const next = current();
          if (next === last || next === null) return;
          last = next;
          cb(next);
        });
      },
    };
  }

  /**
   * Move a live module between the slot and its own window (§13.10).
   *
   * Nothing is unloaded and nothing is re-activated: the instance, its host, its layers, its undo
   * history and its scene block are the same objects on both sides of the move — only which React
   * root renders `Panel` changes, and React reparents it through a portal. That is the property
   * that makes pop-out safe to offer on a module that is mid-edit, and it is why the popped-out
   * window is a *portal target* rather than a second renderer: a second renderer would need a
   * second instance, and two instances of one contact editor over one scene is a merge conflict.
   */
  setModulePlacement(id: string, placement: ModulePlacement): void {
    const session = this.moduleSessions.get(id);
    if (session === undefined || session.placement === placement) return;
    // Docking B while A is docked pops **A** out rather than closing it. The alternative — refusing,
    // or unloading A — would make "show me this one too" a destructive gesture, which is exactly the
    // thing §13.3's guard exists to prevent.
    if (placement === 'docked') {
      this.undockForNewDockedModule();
      this.store.setState({ inspectTabSelected: false });
    }
    session.placement = placement;
    // No call into the host: `host.ui.placement()` and `host.ui.onPlacement()` read and subscribe to
    // `UiState.modulePlacement`, which `syncModulePlacements` writes. One source of truth, and a
    // module that never asks is never told.
    this.syncModulePlacements();
  }

  /** The slot is exclusive: whoever is in it moves to a window before the newcomer takes it. */
  private undockForNewDockedModule(): void {
    const docked = this.dockedSession();
    if (docked === null) return;
    docked.placement = 'window';
  }

  /**
   * Mirror the session map into the store — `activeModule` (the docked one) and `modulePlacement`.
   *
   * One writer for both fields, so they can never disagree about which module is in the slot.
   */
  private syncModulePlacements(): void {
    const placements: Record<string, ModulePlacement> = {};
    for (const [id, session] of this.moduleSessions) placements[id] = session.placement;
    this.store.setState({
      activeModule: this.dockedSession()?.manifest.id ?? null,
      modulePlacement: placements,
    });
  }

  /**
   * Run one of a module's commands — the key map's exit, the panel's exit and the switcher's exit
   * all end here, so a command has exactly one code path however it was asked for.
   */
  async moduleCommand(id: string, command: string, args?: Record<string, unknown>): Promise<void> {
    const session = this.moduleSessions.get(id) ?? null;
    if (session === null) return;
    try {
      await session.instance.runCommand(command, args);
    } catch (error: unknown) {
      this.toast('io', `${session.manifest.title}/${command}`, errorMessage(error));
    }
  }

  /**
   * A key the core §7.5 map did not claim, offered to the active module (§13.5).
   *
   * Returns whether it was consumed, so `Shell.tsx` knows whether to `preventDefault`. The gating
   * lives in `modules/keys.ts`, which is pure and unit-tested; this is only the dispatch.
   */
  handleModuleKey(event: ModuleKeyEvent, id?: string): boolean {
    // With no id this is the **main window's** keystroke, which belongs to the module in the slot.
    // A popped-out window passes its own id: its document has its own key listener, so a module in
    // its own window keeps its keys while another module holds the slot, and neither hears the
    // other's (§13.10). Two windows can never both claim one keystroke — a keystroke has one target
    // document.
    const session = (id === undefined ? this.dockedSession() : this.moduleSessions.get(id)) ?? null;
    if (session === null) return false;
    // §13.5's two gates, read off the engine: a `when: 'selection'` key is live only with a point
    // actually selected, and a `when: 'toolArmed'` one only while the tool is armed. Both are the
    // engine's state rather than the module's belief about it, which is what makes the exception to
    // "a plain key stays harmless" a narrow one.
    const command = resolveModuleKey(session.manifest, event, {
      hasSelection: this.engine.pointSelection() !== null,
      toolArmed: this.engine.pointTool() !== null,
    });
    if (command === null) return false;
    void this.moduleCommand(session.manifest.id, command.id);
    return true;
  }

  // ---- the host's own calls --------------------------------------------------------------------

  /** `host.scene.probe`. */
  probeWorld(world: vec3): ProbeResult {
    return this.engine.probe(world);
  }

  /** `host.scene.toSpace` — §4.7's, unchanged, so a module and the coordinate bar agree. */
  toSpace(ref: CoordSpaceRef, world: vec3): vec3 | null {
    return this.engine.toSpace(ref, world);
  }

  /** `host.scene.fromSpace`. */
  fromSpace(ref: CoordSpaceRef, value: vec3): vec3 | null {
    return this.engine.fromSpace(ref, value);
  }

  /**
   * `host.scene.addLayer`, stamped with the module that owns it.
   *
   * `LayerBase.module` is a declared optional field on the frozen `scene/types.ts` (§4.4), so the
   * stamp is typed rather than smuggled through a spread — and it rides `serialize` → `load` →
   * `addLayer` like every other layer field, which is how a module finds its own layer again after
   * a scene reassigns every id. The engine never interprets it.
   */
  addModuleLayer(moduleId: string, spec: NewLayer): Layer {
    const layer = this.engine.addLayer({ ...spec, module: moduleId });
    this.engine.requestRender();
    return layer;
  }

  /** `host.ui.toast`. Its own entry point because a module's note is not a load failure. */
  moduleToast(kind: 'info' | 'warn' | 'error', title: string, text: string): void {
    this.store.setState((s) => ({
      toasts: toasts.pushToast(s.toasts, {
        id: ++this.toastSeq,
        tone: kind === 'error' ? 'error' : kind === 'warn' ? 'warn' : 'info',
        title,
        detail: text,
        at: this.now(),
      }),
    }));
  }

  /** `host.ui.status` — the module's status-bar cell. `null` removes it. */
  setModuleStatus(id: string, text: string | null): void {
    this.store.setState((s) => {
      if ((s.moduleStatus[id] ?? null) === text) return {};
      const next = { ...s.moduleStatus };
      if (text === null) delete next[id];
      else next[id] = text;
      return { moduleStatus: next };
    });
  }

  /**
   * `host.ui.setDirty` — "this module has unsaved work".
   *
   * Three things follow from it and all three are here rather than in the module: the title's `•`,
   * the OS document-edited flag, and what the discard guard asks about.
   */
  setModuleDirty(id: string, dirty: boolean): void {
    this.store.setState((s) => {
      if ((s.moduleDirty[id] === true) === dirty) return {};
      const next = { ...s.moduleDirty };
      if (dirty) next[id] = true;
      else delete next[id];
      return { moduleDirty: next };
    });
    this.syncTitle();
    this.syncDocumentEdited();
  }

  /**
   * Tell main the window has unsaved work, so the OS close button can ask before it discards it.
   *
   * `setDocumentEdited` is a real preload member with a real main-side handler (§5 rule 12), and the
   * `ABSENT` bridge answers it as a no-op — so this is one call with no cast and no optional chain.
   */
  syncDocumentEdited(): void {
    bridge().setDocumentEdited(anyModuleDirty(this.store.getState()));
  }

  /** `host.scene.block`. */
  moduleBlock(id: string): ExtensionBlock | null {
    return this.store.getState().moduleBlocks[id] ?? null;
  }

  /** `host.scene.setBlock`. `null` drops the block from the scene entirely. */
  setModuleBlock(id: string, block: ExtensionBlock | null): void {
    this.store.setState((s) => {
      const next = { ...s.moduleBlocks };
      if (block === null) delete next[id];
      else next[id] = block;
      return { moduleBlocks: next };
    });
    this.markDirty();
  }

  /**
   * `host.ui.confirm`, and the discard guard's own question (§13.3).
   *
   * Two or three buttons, resolving to the index of the one chosen; the **last** is the cancelling
   * one, which is what `Esc` and a backdrop click pick. A second question replaces the first and
   * resolves it as cancelled: two modal questions at once would be two full-window dialogs, and §8
   * allows one.
   */
  confirmDialog(
    title: string,
    body: string,
    buttons: [string, string] | [string, string, string]
  ): Promise<0 | 1 | 2> {
    const previous = this.pendingConfirm;
    if (previous !== null) {
      this.pendingConfirm = null;
      previous.resolve((buttons.length - 1) as 0 | 1 | 2);
    }
    const id = ++this.confirmSeq;
    return new Promise<0 | 1 | 2>((resolve) => {
      this.pendingConfirm = { id, resolve };
      this.store.setState({ confirm: { id, title, body, buttons }, dialog: 'confirm' });
    });
  }

  /** The dialog's answer. A click on a question that has already been replaced is ignored. */
  resolveConfirm(choice: 0 | 1 | 2): void {
    const request = this.store.getState().confirm;
    const pending = this.pendingConfirm;
    // An answer that does not belong to the question the controller is waiting on is **ignored
    // entirely** — the question is left standing rather than dismissed. Clearing it here would be
    // worse than doing nothing: the awaiting guard would never be answered and the gesture that
    // raised it would hang.
    if (pending === null || request === null || pending.id !== request.id) return;
    this.pendingConfirm = null;
    this.store.setState((s) =>
      s.dialog === 'confirm' ? { dialog: 'none', confirm: null } : { confirm: null }
    );
    pending.resolve(choice);
  }

  /**
   * The app-level scene edges (`ModuleEvents.sceneLoaded` / `sceneCleared`).
   *
   * They are the app's rather than the engine's because opening a scene is one gesture spanning many
   * engine calls, and a module needs the edge, not the six `layers` events the calls emit.
   */
  onSceneEvent(listener: (event: ModuleSceneEvent) => void): () => void {
    this.sceneListeners.add(listener);
    return () => this.sceneListeners.delete(listener);
  }

  private emitSceneEvent(event: ModuleSceneEvent): void {
    for (const listener of [...this.sceneListeners]) listener(event);
  }

  /** `ModuleEvents.pointTool` — the engine's event, subscribed to once in {@link attach}. */
  onPointTool(listener: (event: PointToolEvent) => void): () => void {
    this.pointToolListeners.add(listener);
    return () => this.pointToolListeners.delete(listener);
  }

  private emitPointTool(event: PointToolEvent): void {
    for (const listener of [...this.pointToolListeners]) listener(event);
  }

  /** `host.scene.tracts`: the engine's calls, unchanged, so a progress card or a sample behaves alike. */
  private moduleTracts(): ModuleTracts {
    const engine = this.engine;
    return {
      structure: (id) => engine.tractStructure(id),
      points: (id, first, count) => engine.tractPoints(id, first, count),
      field: (id, kind, name, first, count) =>
        engine.tractFieldValues(id, kind, name, first, count),
      setStreamlineField: async (id, field) => {
        const info = await engine.setTractStreamlineField(id, field);
        this.store.setState({ datasets: [...engine.scene.datasets.values()] });
        return info;
      },
      scan: (id, onChunk, opts) => engine.tractScan(id, onChunk, opts),
      attachFile: async (id, path) => {
        const request = await requestFromPath(path);
        if (request === null) throw new ModuleHostError(`${baseName(path)} is not readable here`);
        const added = await engine.attachTractFile(id, request.source);
        this.store.setState({ datasets: [...engine.scene.datasets.values()] });
        return added;
      },
      removeField: async (id, kind, name) => {
        await engine.removeTractField(id, kind, name);
        this.store.setState({ datasets: [...engine.scene.datasets.values()] });
      },
      sample: async (spec) => {
        const info = await engine.sampleTracts(spec);
        this.store.setState({ datasets: [...engine.scene.datasets.values()] });
        return info;
      },
    };
  }

  /**
   * `ModuleEvents.probe` — the engine's event, subscribed to once in {@link attach}.
   *
   * Its own event and not "subscribe to `cursor`, then call `scene.probe`": a mesh row is resolved
   * asynchronously (`locate`, `nearestVertex`), so the probe a module read on the `cursor` edge is
   * the one from *before* the click. This is the edge that says the real one arrived.
   */
  onProbe(listener: (event: { world: vec3; result: ProbeResult }) => void): () => void {
    this.probeListeners.add(listener);
    return () => this.probeListeners.delete(listener);
  }

  private emitProbe(event: { world: vec3; result: ProbeResult }): void {
    for (const listener of [...this.probeListeners]) listener(event);
  }

  /**
   * `host.tool` — §4.7's five members as the four calls §13.1 publishes.
   *
   * Every one is on the frozen facade, so this is a rename and not a translation; `select` is the
   * one that changes shape, because a module says "this point of this layer" and the engine takes a
   * pair or a null.
   */
  private moduleTool(): ModuleHost['tool'] {
    const { engine } = this;
    return {
      setPointTool: (spec) => engine.setPointTool(spec),
      pointTool: () => engine.pointTool(),
      select: (layerId, pointId) =>
        engine.setPointSelection(pointId === null ? null : { layerId, pointId }),
      selection: () => engine.pointSelection(),
    };
  }

  /**
   * `host.scene.peakCentroid` — the engine's §4.3 helper over the dataset the module names.
   *
   * The dataset lookup is here rather than in the module because `Scene.datasets` is the engine's
   * map and `host.scene` publishes ids; a mesh id and an unknown id are both `null`, which is the
   * same answer `peakCentroid` gives for a query outside the volume.
   */
  private modulePeakCentroid(datasetId: DatasetId, world: vec3, radiusMm: number): vec3 | null {
    const dataset = this.engine.scene.datasets.get(datasetId);
    if (dataset === undefined || dataset.kind !== 'volume') return null;
    return peakCentroid(dataset, world, radiusMm);
  }

  /** `host.scene.openFile`: `runOne`'s dataset and layers, with the failure left to the module. */
  private async moduleOpenFile(path: string): Promise<Dataset> {
    const request = await requestFromPath(path);
    if (request === null) throw new ModuleHostError(`${baseName(path)} is not readable here`);
    const dataset = await this.engine.addDataset(request.source);
    for (const kind of layerKindsFor(dataset)) {
      this.engine.addLayer({ datasetId: dataset.id, kind });
    }
    this.engine.requestRender();
    this.store.setState({ datasets: [...this.engine.scene.datasets.values()] });
    return dataset;
  }

  /**
   * `host.scene.sampleVolume` — §4.3's point sampler over the dataset the module names.
   *
   * **Chunked and yielding, not off-thread.** The loop hands back to the event loop every
   * {@link MODULE_SAMPLE_CHUNK} points, so a 2,000,000-point request is ~30 slices of about a
   * millisecond each rather than one 50 ms stall (§5 rule 6 forbids *blocking* the UI thread).
   *
   * Rejects for an id that is not a volume in this scene, rather than answering an array of zeros.
   */
  private async moduleSampleVolume(
    datasetId: DatasetId,
    worldPoints: Float32Array,
    opts?: { order?: 0 | 1; volumeIndex?: number }
  ): Promise<Float32Array> {
    const dataset = this.engine.scene.datasets.get(datasetId);
    if (dataset === undefined || dataset.kind !== 'volume') {
      throw new ModuleHostError(`${datasetId} is not a volume in this scene`);
    }
    if (worldPoints.length % 3 !== 0) {
      throw new ModuleHostError(
        `${worldPoints.length} floats is not a whole number of xyz triples`
      );
    }
    const count = worldPoints.length / 3;
    if (count > MAX_SAMPLE_POINTS) {
      throw new ModuleHostError(
        `${count} points exceeds the ${MAX_SAMPLE_POINTS}-point cap (§4.3)`
      );
    }
    const out = new Float32Array(count);
    for (let from = 0; from < count; from += MODULE_SAMPLE_CHUNK) {
      const to = Math.min(count, from + MODULE_SAMPLE_CHUNK);
      out.set(sampleVolumeAt(dataset, worldPoints.subarray(from * 3, to * 3), opts ?? {}), from);
      // A macrotask, not a microtask: `await Promise.resolve()` would drain in the same task and
      // yield nothing at all, which is the mistake this comment exists to stop someone repeating.
      if (to < count) await new Promise<void>((done) => setTimeout(done, 0));
    }
    return out;
  }

  /**
   * `host.capture.setView` — §7.5's `1..6` camera presets under their anatomical names.
   *
   * The mapping is the engine's own table (`view/geometry.ts#presetRotation`), reached through the
   * frozen `Engine.cameraPreset`. `fit` runs `resetView` **first**, because refitting after the
   * rotation would frame the bounds of a camera the caller has not seen yet.
   *
   * Awaits `whenSettled()` so a `capture.screenshot` on the next line photographs the view that was
   * asked for. Nothing is restored — see `host.ts`.
   */
  private async moduleSetView(
    moduleId: string,
    preset: 'superior' | 'inferior' | 'left' | 'right' | 'anterior' | 'posterior',
    opts?: { viewId?: string; fit?: boolean }
  ): Promise<void> {
    if (!this.moduleSessions.has(moduleId)) {
      throw new ModuleHostError(`${moduleId} is not active; a camera move needs a live extension`);
    }
    const letter = MODULE_VIEW_PRESETS[preset];
    if (letter === undefined) {
      throw new ModuleHostError(
        `${String(preset)} is not one of ${Object.keys(MODULE_VIEW_PRESETS).join(', ')}`
      );
    }
    // `View` is `SliceView | View3D` and only the slice half has a `mode`, which is the engine's
    // own discriminant — the 3-D view is the one without one.
    const view3d = this.engine.views.find((v) => !('mode' in v)) ?? null;
    const viewId = (opts?.viewId ?? view3d?.id) as ViewId | undefined;
    if (viewId === undefined) throw new ModuleHostError('there is no 3-D view to point');
    if (view3d === null || viewId !== view3d.id) {
      // A slice pane has a `mmPerPx` and a centre, not a camera. Refusing is the §13.1 rule that a
      // member a build cannot honour says so rather than doing nothing and resolving.
      throw new ModuleHostError(`${String(viewId)} is not the 3-D view`);
    }
    if (opts?.fit === true) this.engine.resetView(viewId);
    this.engine.cameraPreset(viewId, letter);
    await this.engine.whenSettled();
  }

  /**
   * `host.capture.screenshot` — §4.7's screenshot, gated on the extension still being live.
   *
   * The gate is `moduleSessions.has(id)`, not `activeModule === id`: since §13.10 an extension may
   * be showing in its own window, which is live and answers `false` to `ui.isActive()`. What the
   * gate is *for* is the other case — a capture is a read of whatever the user has on screen,
   * including datasets and layers this extension never loaded, and an extension that has been
   * deactivated taking one is a screen read nobody asked for.
   *
   * `background: 'theme'` is the scene's own; the default is `'transparent'`, because a figure
   * headed for a report on white paper wants no ground of its own. Everything in the §4.7
   * `include` map is **off** except the convention badge, which §8 says is not optional: an
   * extension's QC figure draws its own annotations, and the app's crosshair in the middle of one
   * is the app's cursor, not the extension's finding.
   */
  private async moduleScreenshot(
    moduleId: string,
    opts: {
      target: 'view' | 'grid';
      viewId?: string;
      width?: number;
      height?: number;
      background?: 'transparent' | 'theme';
    }
  ): Promise<Uint8Array> {
    if (!this.moduleSessions.has(moduleId)) {
      throw new ModuleHostError(`${moduleId} is not active; a screenshot needs a live extension`);
    }
    const views = this.engine.views;
    if (views.length === 0) {
      throw new ModuleHostError('there is no view to capture');
    }
    const viewId = (opts.viewId ?? views[0]?.id) as ViewId;
    if (opts.target === 'view' && !views.some((v) => v.id === viewId)) {
      throw new ModuleHostError(`${String(opts.viewId)} is not a view in this scene`);
    }
    const blob = await this.engine.screenshot({
      target: opts.target,
      ...(opts.target === 'view' ? { viewId } : {}),
      ...(opts.width === undefined ? {} : { width: opts.width }),
      ...(opts.height === undefined ? {} : { height: opts.height }),
      background: opts.background === 'theme' ? 'scene' : 'transparent',
      include: {
        colorbar: false,
        orientationLabels: false,
        crosshair: false,
        cornerInfo: false,
        scaleBar: false,
        orientationCube: false,
      },
      autoTrim: false,
    });
    return new Uint8Array(await blob.arrayBuffer());
  }

  // ---- activation routes other than the switcher ------------------------------------------------

  /**
   * The module that claims this path, if any (§13.1's `onReader`).
   *
   * Extension first, then the manifest's optional `match` over the **basename** — never over the
   * whole path, or a reader for `*_electrodes.tsv` would claim every file under a directory of that
   * name.
   */
  readerFor(path: string): ReaderClaim | null {
    return readerClaim(
      this.modules().map((registration) => registration.manifest),
      path
    );
  }

  /**
   * Give a claimed path to its module. `false` means "not mine after all", and the ordinary dataset
   * load carries on — which is what keeps a reader from turning a mistake into an unopenable file.
   */
  private async openThroughModule(path: string): Promise<boolean> {
    const claim = this.readerFor(path);
    if (claim === null) return false;
    // §13.3's discard guard, on the route that was missing one (2026-08-30). A module's `openPath`
    // replaces what it is editing and clears its own undo history, so File ▸ Open — or a drop — of
    // the next subject's table threw an hour of snapping away with no prompt, while ⌘N on the same
    // state offered Save…/Discard/Cancel. Cancelling answers **true**: the path was claimed, and
    // falling through to `engine.addDataset` would try the table as a mesh and toast "unsupported".
    if (!(await this.confirmDiscardModuleEdits('Opening another file this module edits'))) {
      return true;
    }
    if (!(await this.activateModule(claim.manifest.id))) return false;
    const instance = this.moduleSessions.get(claim.manifest.id)?.instance;
    if (instance?.openPath === undefined) return false;
    try {
      return await instance.openPath(claim.readerId, path);
    } catch (error: unknown) {
      this.toast('parse', baseName(path), errorMessage(error));
      return false;
    }
  }

  /**
   * A dataset landed; tell any module whose sibling patterns match its name (§13.1's `onSibling`).
   *
   * The candidates are probed with `bridge().allowPath`, which is the renderer's existing sibling
   * discovery (`open/sources.ts`'s `firstAllowed`) and doubles as the existence check — no new IPC,
   * and no capability a dataset load did not already have.
   */
  private async dispatchSiblings(anchor: string): Promise<void> {
    for (const registration of this.modules()) {
      const found: Record<string, string | null> = {};
      let any = false;
      for (const spec of registration.manifest.siblings ?? []) {
        for (const candidate of instantiateSiblings(spec, anchor)) {
          const allowed = await bridge().allowPath(candidate.path);
          found[candidate.template] = allowed?.path ?? null;
          if (allowed !== null) any = true;
        }
      }
      if (!any) continue;
      if (!(await this.activateModule(registration.manifest.id))) continue;
      const instance = this.moduleSessions.get(registration.manifest.id)?.instance;
      if (instance?.onSibling === undefined) continue;
      try {
        await instance.onSibling(anchor, found);
      } catch (error: unknown) {
        this.toast('io', registration.manifest.title, errorMessage(error));
      }
    }
  }

  // ---- the discard guard (§13.3) ----------------------------------------------------------------

  /**
   * Ask before throwing a module's unsaved work away, and answer whether to proceed.
   *
   * Call sites: `requestNewScene`, `openScenePath` (which is also Open Recent and the drop route),
   * `requestCloseDataset` — because a layer row's ✕ closes the dataset a module's layers hang off,
   * and would take the edits with it — and `openThroughModule`, since handing a module a second
   * file to edit replaces what it is editing (2026-08-30).
   *
   * `Save…` is offered only when the dirty module declares a `save` command; a three-button question
   * whose first button did nothing would be worse than a two-button one.
   */
  async confirmDiscardModuleEdits(what: string): Promise<boolean> {
    const state = this.store.getState();
    const ids = dirtyModuleIds(state);
    if (ids.length === 0) return true;
    const names = ids.map((id) => manifestFor(id)?.title ?? id).join(', ');
    // The first dirty module that is live and declares `save` — with several live modules, `Save…`
    // has to name one, and offering a button that saves only one of two dirty modules would be
    // worse than the two-button question. `Save…` therefore appears only when *every* dirty module
    // is that one.
    const session = ids.length === 1 ? (this.moduleSessions.get(ids[0] as string) ?? null) : null;
    const canSave = session !== null && session.manifest.commands.some((c) => c.id === 'save');
    const buttons: [string, string] | [string, string, string] = canSave
      ? ['Save…', 'Discard', 'Cancel']
      : ['Discard', 'Cancel'];
    const choice = await this.confirmDialog(
      `Discard unsaved ${names} edits?`,
      `${what} will close them without saving.`,
      buttons
    );
    if (!canSave) return choice === 0;
    if (choice === 0) {
      await this.moduleCommand(session.manifest.id, 'save');
      // A save that did not clear the flag has not saved; do not proceed on its behalf.
      return !anyModuleDirty(this.store.getState());
    }
    return choice === 1;
  }

  /** `New`, guarded. `newScene()` itself stays synchronous — every existing caller is unchanged. */
  async requestNewScene(): Promise<void> {
    if (!(await this.confirmDiscardModuleEdits('Starting a new scene'))) return;
    this.newScene();
  }

  /** A layer row's ✕, guarded: closing the carrier closes the module's layers with it. */
  async requestCloseDataset(id: DatasetId): Promise<void> {
    const owned = this.store
      .getState()
      .layers.some((l) => l.datasetId === id && moduleOfLayer(l) !== null);
    if (owned && !(await this.confirmDiscardModuleEdits('Closing this dataset'))) return;
    this.closeDataset(id);
  }

  /** ⌘S saved the scene; say plainly that a module's own files are not part of that. */
  private warnModuleUnsaved(): void {
    const ids = dirtyModuleIds(this.store.getState());
    if (ids.length === 0) return;
    const names = ids.map((id) => manifestFor(id)?.title ?? id).join(', ');
    this.moduleToast(
      'warn',
      'Scene saved',
      `${names} still has unsaved edits — save them from its own panel.`
    );
  }

  /** Tear the slot down and forget every block: what `newScene` and `detach` both need. */
  private clearModules(): void {
    for (const id of [...this.moduleSessions.keys()]) this.deactivateModule(id);
    this.store.setState({ moduleBlocks: {}, moduleDirty: {}, moduleStatus: {} });
    this.syncDocumentEdited();
    this.emitSceneEvent({ kind: 'cleared' });
  }

  /**
   * `host.scene.activePlane` — the plane the active 2-D pane is showing (§13.1, 2026-08-30).
   *
   * `null` for the 3-D pane and for no active pane at all. The point is the cursor, because §7.5's
   * rule is that a slice pane shows the plane with the view's normal **through the crosshair**; the
   * normal is re-normalised on the way out rather than trusted, since a hand-edited `*.tetravox.json`
   * is where a non-unit one would come from.
   */
  activePlane(): { normal: vec3; point: vec3 } | null {
    const id = this.store.getState().activeViewId;
    if (id === null) return null;
    const slice = this.engine.scene.slices.find((s) => s.id === id);
    if (slice === undefined) return null;
    const n = slice.normal;
    const length = Math.hypot(n[0], n[1], n[2]);
    if (!(length > 0)) return null;
    return {
      normal: [n[0] / length, n[1] / length, n[2] / length],
      point: [...this.engine.scene.cursor] as vec3,
    };
  }

  /**
   * `host.scene.camera` — the 3-D pane's camera (§13.1, 2026-09-04).
   *
   * A **copy**, not `scene.view3d.camera` itself: `Engine.scene` is `Readonly` to the type system
   * and a plain object at runtime, and a module handed the live one could orbit the view by writing
   * a field. The copy is also what makes "read it now, put it back later" a snapshot rather than an
   * alias of whatever the camera became in between.
   */
  moduleCamera(): Camera3D {
    return { ...this.engine.scene.view3d.camera };
  }

  /**
   * `host.scene.setCamera` — a patch over that camera.
   *
   * A patch and not a whole `Camera3D` because `near`/`far` are the engine's (§7.2 derives them from
   * the fit radius) and a module that restored a saved pose by writing all seven fields would carry
   * a stale clip range back with it. `markDirty` for the reason an orbit marks the scene dirty
   * (directed task 13): the camera is scene state that a save writes out.
   */
  setModuleCamera(patch: Partial<Camera3D>): void {
    const view3d = this.engine.scene.view3d;
    this.engine.setView(view3d.id, { camera: { ...view3d.camera, ...patch } });
    this.markDirty();
    this.engine.requestRender();
  }

  /**
   * Adopt the blocks a scene file carried, and hand each one to its module (§13.2).
   *
   * Blocks for modules this build does not have are kept **verbatim** so `serialiseScene` writes
   * them back out — opening and re-saving a colleague's scene must not delete their work.
   */
  private async restoreModuleBlocks(spec: ViewSpec, signal?: AbortSignal): Promise<void> {
    const blocks = sceneExtensions(spec);
    if (Object.keys(blocks).length === 0) return;
    this.store.setState({ moduleBlocks: blocks });
    this.emitSceneEvent({ kind: 'loaded', blocks });
    for (const registration of this.modules()) {
      if (signal?.aborted) return;
      const block = blocks[registration.manifest.id];
      if (block === undefined) continue;
      if (!registration.manifest.activation.includes('onSceneBlock')) continue;
      await this.activateModule(registration.manifest.id);
    }
  }

  // Automation (2026-08-30; ARCHITECTURE.md §13.6). Appended per the shared-file rule.

  /**
   * The active module's instance, or null — what a job's `{ type: 'module' }` action calls
   * `runOperation` on (§13.6).
   *
   * The twin of {@link moduleHost}, and it is here for the same reason: `automation/run.ts` drives
   * the module through the object this controller built, so a job runs the module the window
   * actually has in its slot rather than a second copy it activated for itself. It is not a way for
   * the shell to act *as* a module — what a job reaches through it is what a panel button already
   * calls, `runCommand`'s twin, which is what keeps §8's "there is no automation-only code path"
   * true for modules too.
   */
  moduleInstance(id?: string): ModuleInstance | null {
    if (id !== undefined) return this.moduleSessions.get(id)?.instance ?? null;
    return (this.dockedSession() ?? [...this.moduleSessions.values()][0])?.instance ?? null;
  }

  // ------------------------------------------------------------------------------------------
  // File ▸ Extensions… (`main/module-store.ts`, §13.8, 2026-08-30). Appended per the shared-file
  // rule, and deliberately the Sample Data block's shape: main downloads, hashes, consents and
  // serves; this only asks, mirrors the reply and says what went wrong.
  // ------------------------------------------------------------------------------------------

  /**
   * Re-read the installed set: the manifests, then the registrations they imply.
   *
   * Called at {@link attach} and after every action reply. It is the controller's rather than
   * `main.tsx`'s because a module whose file will not load has to reach a toast and a card, and
   * neither exists before the shell does.
   *
   * **The manifests are re-fetched, not reused.** `main.tsx` registered them before the first paint
   * — the half that has to be synchronous, because `manifestFor` is called while rendering — but
   * that was a snapshot of the disk at launch, and installing a module changes the disk. Without
   * this line an extension installed in *this* session would be consented, served and still absent
   * from the switcher until the next relaunch, because the renderer would never have heard its name.
   */
  async refreshInstalledModules(statuses?: readonly ModuleStatus[]): Promise<void> {
    await loadInstalledManifests();
    const list = statuses ?? (await (bridge().moduleStatuses?.() ?? Promise.resolve([])));
    setInstalledModules(
      registrationsFor(
        list,
        MODULES.map((m) => m.manifest.id),
        (id, reason) => this.markExtensionFailed(id, reason)
      )
    );
    this.store.setState({ extensionStatuses: list });
  }

  /**
   * A module's own file did not load, or did not export `activate`.
   *
   * The card is marked through `extensionProgress` — the same field a failed download writes — so
   * there is one "this extension is broken" surface rather than two. `activateModule`'s existing
   * catch raises the toast; the slot stays empty and the switcher row stays where it was, because a
   * registration is a manifest and the failure is inside `load()`.
   */
  private markExtensionFailed(id: string, reason: string): void {
    this.store.setState((s) => ({
      extensionProgress: {
        ...s.extensionProgress,
        [id]: { id, file: 'index.js', received: 0, total: 0, state: 'error', error: reason },
      },
    }));
  }

  /** Open the dialog, refreshing the catalogue and the card states from main first. */
  async openExtensions(): Promise<void> {
    this.store.setState({ dialog: 'extensions' });
    const [catalogue, statuses] = await Promise.all([
      bridge().moduleCatalog?.() ?? Promise.resolve({ modules: [], dir: '' }),
      bridge().moduleStatuses?.() ?? Promise.resolve([]),
    ]);
    this.store.setState({
      extensions: catalogue.modules,
      extensionDir: catalogue.dir,
      extensionStatuses: statuses,
    });
  }

  /** Install progress pushed from main. A finished install clears its entry, like a sample's. */
  onModuleProgress(p: ModuleProgress): void {
    if (p.state === 'done' || p.state === 'cancelled') {
      this.store.setState((s) => {
        const next = { ...s.extensionProgress };
        delete next[p.id];
        return { extensionProgress: next };
      });
      return;
    }
    this.store.setState((s) => ({ extensionProgress: { ...s.extensionProgress, [p.id]: p } }));
  }

  /**
   * Download and verify one version. **Installing is not enabling** — the files land inert, and the
   * dialog's next step is the consent sheet.
   */
  async installExtension(id: string, version?: string): Promise<boolean> {
    const result = await (bridge().moduleInstall?.(id, version) ??
      Promise.resolve({ ok: false, error: 'no preload bridge', statuses: [] }));
    await this.applyExtensionResult(result, id, 'Install');
    return result.ok;
  }

  cancelExtension(id: string): void {
    void bridge().moduleCancel?.(id);
  }

  /**
   * Record the consent and make the module reachable. **This call is the consent** — main re-hashes
   * every file against the install receipt and only then puts it on the `tetravox://module` map.
   */
  async enableExtension(id: string): Promise<boolean> {
    const result = await (bridge().moduleEnable?.(id) ??
      Promise.resolve({ ok: false, error: 'no preload bridge', statuses: [] }));
    await this.applyExtensionResult(result, id, 'Enable');
    return result.ok;
  }

  /** Withdraw consent. Main empties the protocol map and revokes the write list; this unloads. */
  async disableExtension(id: string): Promise<boolean> {
    // Out of the slot first: a module whose files are about to stop being reachable must not be
    // left holding a host. `deactivateModule` is a no-op for anything else.
    if (this.moduleSessions.has(id)) this.deactivateModule(id);
    const result = await (bridge().moduleDisable?.(id) ??
      Promise.resolve({ ok: false, error: 'no preload bridge', statuses: [] }));
    await this.applyExtensionResult(result, id, 'Disable');
    return result.ok;
  }

  async removeExtension(id: string): Promise<boolean> {
    if (this.moduleSessions.has(id)) this.deactivateModule(id);
    const result = await (bridge().moduleRemove?.(id) ??
      Promise.resolve({ ok: false, error: 'no preload bridge', statuses: [] }));
    await this.applyExtensionResult(result, id, 'Remove');
    return result.ok;
  }

  revealExtensionDir(): void {
    void bridge().moduleRevealDir?.();
  }

  /**
   * Mirror one `ModuleActionResult`: the refreshed statuses, the registrations they imply, and the
   * failure if there was one.
   *
   * Every reply carries the statuses, which is why nothing here asks for them again — and why the
   * registration set is rebuilt from the same array that redrew the card, so the switcher and the
   * dialog can never disagree about what is enabled.
   */
  private async applyExtensionResult(
    result: ModuleActionResult,
    id: string,
    what: string
  ): Promise<void> {
    await this.refreshInstalledModules(result.statuses);
    if (result.ok) {
      this.store.setState((s) => {
        const next = { ...s.extensionProgress };
        delete next[id];
        return { extensionProgress: next };
      });
      return;
    }
    const message = result.error ?? `${what.toLowerCase()} failed`;
    this.markExtensionFailed(id, message);
    if (!/cancel|abort/i.test(message)) this.toast('io', `${what} ${id}`, message);
  }

  // ------------------------------------------------------------------------------------------
  // §8's Compare layout (2026-12-12) — appended, per the shared-file rule.
  // ------------------------------------------------------------------------------------------

  /** A Compare pane's orientation, from its header. */
  setComparePaneMode(viewId: ViewId, mode: 'sagittal' | 'coronal' | 'axial'): void {
    this.markDirty();
    this.engine.setSliceMode(viewId, mode);
    this.store.setState({ comparePanes: [...(this.engine.scene.compare ?? [])] });
  }

  /**
   * §8's drop on a Compare pane, and its keyboard twin. A plain drop **replaces**: pane `index` shows
   * `layerId` alone, every other look it held is cleared, and the pane is framed on the layer
   * (`Engine.frameLayer`). `add` (Shift) puts it on top of what the pane shows, view untouched. A
   * layer hidden in the layer panel is shown again: the drop asked to see it.
   */
  sendLayerToPane(layerId: LayerId, index: number, add = false, look?: LookId): void {
    const id = COMPARE_PANES[index];
    const pane = this.engine.scene.compare?.find((p) => p.id === id);
    const layer = this.engine.scene.layers.find((l) => l.id === layerId);
    if (id === undefined || pane === undefined || layer === undefined) return;
    const ds = this.engine.scene.datasets.get(layer.datasetId);
    // §4.5: a look card writes the pane's own look of that layer; the plain card clears it.
    const display = pickLook(
      add ? pane.layerDisplay?.[layerId] : undefined,
      look === undefined ? undefined : allLooks(layer, ds).find((l) => l.id === look)
    );
    this.markDirty();
    if (!layer.visible) this.engine.updateLayer(layerId, { visible: true });
    if (add) {
      this.engine.setView(id, {
        layerVisibility: { ...pane.layerVisibility, [layerId]: true },
        layerDisplay: withLook(pane.layerDisplay, layerId, display),
      });
    } else {
      this.engine.setView(id, {
        layerVisibility: Object.fromEntries(
          this.engine.scene.layers.map((l) => [l.id, l.id === layerId])
        ),
        layerDisplay: display === undefined ? undefined : { [layerId]: display },
      });
      this.engine.frameLayer(id, layerId);
    }
    this.store.setState({ comparePanes: [...(this.engine.scene.compare ?? [])] });
  }

  /** §8: a Compare pane's badge × — back to the layer's own look in that pane, opacity kept. */
  clearPaneLook(viewId: ViewId, layerId: LayerId): void {
    this.setPaneLook(viewId, layerId, null);
  }

  /** §8: a Compare pane's Look menu — that layer in `look` there, or `null` for its own look. */
  setPaneLook(viewId: ViewId, layerId: LayerId, look: LookId | null): void {
    const pane = this.engine.scene.compare?.find((p) => p.id === viewId);
    const layer = this.engine.scene.layers.find((l) => l.id === layerId);
    if (pane === undefined || layer === undefined) return;
    const ds = this.engine.scene.datasets.get(layer.datasetId);
    const own = pane.layerDisplay?.[layerId];
    const next = pickLook(
      own,
      look === null ? undefined : orderedLooks(layer, ds).find((l) => l.id === look)
    );
    this.markDirty();
    this.engine.setView(viewId, { layerDisplay: withLook(pane.layerDisplay, layerId, next) });
    this.store.setState({ comparePanes: [...(this.engine.scene.compare ?? [])] });
  }

  /**
   * §8's digits in Compare: `0` the active pane's base volume in its own look, `n` its `n`-th look in
   * the Look menu's order. Nothing outside Compare or past the list.
   */
  applyPaneLook(n: number): void {
    const { layoutKind, activeViewId, layers, datasets } = this.store.getState();
    const pane = this.engine.scene.compare?.find((p) => p.id === activeViewId);
    if (layoutKind !== 'compare' || pane === undefined) return;
    const base = paneBase(pane, layers, datasets);
    if (base === undefined) return;
    const look =
      n === 0
        ? null
        : orderedLooks(
            base,
            datasets.find((d) => d.id === base.datasetId)
          )[n - 1]?.id;
    if (look !== undefined) this.setPaneLook(pane.id, base.id, look);
  }

  /** §8: an added layer's opacity slider in a Compare pane header (§4.5's per-pane `opacity`). */
  setPaneOpacity(viewId: ViewId, layerId: LayerId, opacity: number): void {
    const pane = this.engine.scene.compare?.find((p) => p.id === viewId);
    if (pane === undefined) return;
    const own = pane.layerDisplay?.[layerId];
    this.markDirty();
    this.engine.setView(viewId, {
      layerDisplay: withLook(pane.layerDisplay, layerId, {
        ...own,
        opacity: Math.max(0, Math.min(1, opacity)),
      }),
    });
    this.store.setState({ comparePanes: [...(this.engine.scene.compare ?? [])] });
  }

  /**
   * §8: a layer that appears after a Compare pane was given its layers (an open, a module, a
   * derived layer) is hidden there — a pane that was asked for one scan keeps showing one scan.
   * Not during a scene load, which restores each pane's own `layerVisibility`.
   */
  private hideNewLayersInCompare(): void {
    const ids = this.engine.scene.layers.map((l) => l.id);
    const known = this.knownLayerIds;
    this.knownLayerIds = new Set(ids);
    if (this.restoringScene > 0) return;
    const fresh = ids.filter((id) => !known.has(id));
    if (fresh.length === 0) return;
    for (const pane of this.engine.scene.compare ?? []) {
      if (pane.layerVisibility === undefined) continue;
      const missing = fresh.filter((id) => !(id in pane.layerVisibility!));
      if (missing.length === 0) continue;
      this.engine.setView(pane.id, {
        layerVisibility: {
          ...pane.layerVisibility,
          ...Object.fromEntries(missing.map((id) => [id, false])),
        },
      });
    }
    this.store.setState({ comparePanes: [...(this.engine.scene.compare ?? [])] });
  }

  private knownLayerIds = new Set<LayerId>();
  private restoringScene = 0;

  /** Settles when the Compare strip has every thumbnail it is drawing; a window capture waits on it. */
  async thumbnailsSettled(): Promise<void> {
    while (this.thumbnailRun !== null) await this.thumbnailRun;
  }

  /** The Compare panes' looks the store last saw, so the frame handler only writes on a change. */
  private paneLooks = 'null';

  /** The layer object each thumbnail was drawn from: a new object is a display change (§4.4). */
  private readonly thumbnailOf = new Map<LayerId, Layer>();
  private thumbnailRun: Promise<void> | null = null;
  private thumbnailAgain = false;

  /**
   * Draw the Compare strip's missing or stale thumbnails, one at a time, through the engine. A no-op
   * outside Compare, so the strip costs nothing there.
   */
  private refreshThumbnails(): void {
    if (this.store.getState().layoutKind !== 'compare') return;
    if (this.thumbnailRun !== null) {
      this.thumbnailAgain = true;
      return;
    }
    const dpr = globalThis.devicePixelRatio ?? 1;
    this.thumbnailRun = (async () => {
      do {
        this.thumbnailAgain = false;
        const layers = this.engine.scene.layers;
        for (const [key, url] of Object.entries(this.store.getState().thumbnails)) {
          const id = key.split('|')[0]!;
          if (layers.some((l) => l.id === id)) continue;
          URL.revokeObjectURL(url);
          this.thumbnailOf.delete(id);
          this.store.setState((st) => {
            const next = { ...st.thumbnails };
            delete next[key];
            return { thumbnails: next };
          });
        }
        for (const layer of layers) {
          if (this.store.getState().layoutKind !== 'compare') return;
          if (this.thumbnailOf.get(layer.id) === layer) continue;
          // The plain card, then one per look (§8), each drawn in the look it applies.
          const ds = this.engine.scene.datasets.get(layer.datasetId);
          const cards = [undefined, ...allLooks(layer, ds)];
          for (const look of cards) {
            const blob = await this.engine.layerThumbnail(layer.id, {
              width: (look === undefined ? 96 : 80) * dpr,
              height: (look === undefined ? 64 : 54) * dpr,
              ...(look !== undefined && { display: look.display }),
            });
            if (blob === null) continue;
            const key = thumbKey(layer.id, look?.id);
            const url = URL.createObjectURL(blob);
            const old = this.store.getState().thumbnails[key];
            if (old !== undefined) URL.revokeObjectURL(old);
            this.store.setState((st) => ({ thumbnails: { ...st.thumbnails, [key]: url } }));
          }
          this.thumbnailOf.set(layer.id, layer);
        }
      } while (this.thumbnailAgain);
    })()
      .catch((error: unknown) => this.toast('render', 'Thumbnail', String(error)))
      .finally(() => {
        this.thumbnailRun = null;
      });
  }
}

/** A pane's looks with `layerId`'s set to `display`, or removed; `undefined` once none is left. */
function withLook(
  looks: Readonly<Record<LayerId, VolumeDisplayOverride>> | undefined,
  layerId: LayerId,
  display: VolumeDisplayOverride | undefined
): Record<LayerId, VolumeDisplayOverride> | undefined {
  const next = { ...looks };
  if (display === undefined) delete next[layerId];
  else next[layerId] = display;
  return Object.keys(next).length > 0 ? next : undefined;
}

/** A filename-safe ISO timestamp: `:` and `.` are illegal or awkward on at least one platform. */
function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/**
 * The layers a freshly opened dataset gets, bottom→top.
 *
 * A volume is one volume layer and an ordinary mesh is one mesh layer. A Gmsh **parsed
 * post-processing view** (`.geo` / `.pos`) is whichever of the two it actually contains, and a file
 * that contains both gets both:
 *
 * * an electrode net — every SimNIBS `eeg_positions/*.geo` — has no triangles at all, so naming
 *   `'mesh'` unconditionally opened `GSN-HydroCel-185.geo` as a blank surface layer;
 * * a view with `ST`/`SQ` triangles *and* `SP` points is a field on a surface *plus* the markers
 *   drawn over it, and dropping either half silently loses data the file carries.
 *
 * The surface goes first so the markers draw over it, which is §4.4's bottom→top order and what
 * §4.4 means by electrodes over anatomy.
 *
 * Exported so it is a value a test can check, not a conditional buried in a `try`.
 */
export function layerKindsFor(dataset: Dataset): Layer['kind'][] {
  if (dataset.kind === 'volume') return ['volume'];
  if (dataset.kind === 'tractogram') return ['tracts'];
  // R1 (2026-09-06): a triangle sheet with no tets is a surface, its own kind.
  const own: Layer['kind'] = dataset.nTets === 0 && dataset.hasTris ? 'surface' : 'mesh';
  const geo = dataset.geo;
  if (geo === undefined) return [own];
  const kinds: Layer['kind'][] = [];
  if (dataset.hasTris) kinds.push(own);
  if (geo.points.length > 0 || geo.labels.length > 0 || geo.lineSegments.length > 0) {
    kinds.push('points');
  }
  return kinds.length > 0 ? kinds : ['mesh'];
}

/**
 * What a layer starts with when a person opens the file, beyond the engine's defaults: named points
 * are an EEG net, so they stand on the scalp as EEG electrodes 10 mm across (§7.2). Here and not in
 * the engine, because a job or a scene that names no shape must keep drawing what it always drew.
 */
export function openingLook(dataset: Dataset, kind: Layer['kind']): Partial<PointsLayer> {
  const geo = dataset.kind === 'mesh' ? dataset.geo : undefined;
  const named =
    geo !== undefined && geo.points.length > 0 && geo.labels.length === geo.points.length;
  return kind === 'points' && named ? { shape: 'eeg-electrode', radiusMm: 5 } : {};
}
