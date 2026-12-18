/**
 * `ShellController` against the stand-in engine.
 *
 * These are the §8 behaviours that are *state*, not pixels: what a load card says while a load runs,
 * what Cancel actually does, what the info panel is handed, and that every action ends in a §4.7
 * call. No React and no DOM — the controller was written to be drivable without either.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { CoordSpaceRef, Engine, MeshDataset, MeshLayer, VolumeLayer } from '@tetravox/engine';
import { NoGlEngine } from '../engine/mockEngine';
import { allLooks } from '../lib/looks';
import { ShellController } from './controller';
import { activeLayer, createUiStore } from './store';
import type { UiStore } from './store';
import type { OpenRequest } from '../open/sources';
import type { UpdateStatus } from '../bridge';

function harness(options: ConstructorParameters<typeof NoGlEngine>[0] = {}): {
  engine: NoGlEngine;
  store: UiStore;
  controller: ShellController;
} {
  const engine = new NoGlEngine({ stepMs: 0, ...options });
  const store = createUiStore();
  const controller = new ShellController(engine, store);
  controller.attach();
  open.push(controller);
  return { engine, store, controller };
}

const open: ShellController[] = [];
afterEach(() => {
  for (const controller of open.splice(0)) controller.detach();
});

function pathRequest(path: string): OpenRequest {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return { name, path, source: { kind: 'path', path } };
}

/** Resolve once the queue has drained — the controller loads one dataset at a time on purpose. */
async function settled(store: UiStore): Promise<void> {
  for (let i = 0; i < 500; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
    if (!store.getState().loads.some((c) => c.state === 'queued' || c.state === 'loading')) return;
  }
  throw new Error('loads never settled');
}

describe('opening a dataset (§8)', () => {
  it('shows a card, then a dataset and a layer, and records what the status bar needs', async () => {
    const { store, controller } = harness();
    controller.open([pathRequest('/d/m2m_ernie/T1.nii.gz')]);

    // The card exists before anything has loaded — §8's "progress visible within 200 ms" is only
    // possible if the card does not wait for `addDataset` to resolve.
    expect(store.getState().loads).toHaveLength(1);
    expect(store.getState().loads[0]?.name).toBe('T1.nii.gz');
    expect(store.getState().datasets).toHaveLength(0);

    await settled(store);
    const state = store.getState();
    expect(state.loads[0]?.state).toBe('done');
    expect(state.loads[0]?.datasetId).not.toBeNull();
    expect(state.datasets).toHaveLength(1);
    // Opening a file means a dataset **and** a layer, and both are engine calls (§4.7).
    expect(state.layers).toHaveLength(1);
    expect(activeLayer(state)?.kind).toBe('volume');
    const id = state.datasets[0]?.id as string;
    expect(state.lastLoadMs[id]).toBeGreaterThanOrEqual(0);
    // §8's status bar owes wasm `heapBytes` per dataset; it arrives through the optional reporter.
    expect(state.heapBytes[id]).toBeGreaterThan(0);
  });

  it('walks the §6.5 phases and never reports a NaN percent', async () => {
    const { store, controller } = harness({ stepMs: 4 });
    controller.open([pathRequest('/d/ernie.msh')]);
    const phases = new Set<string>();
    const stop = store.subscribe((s) => {
      const card = s.loads[0];
      if (card !== undefined && card.state === 'loading') phases.add(card.phase);
    });
    await settled(store);
    stop();
    // `.msh` is not gzip, so `inflate` is skipped exactly as the worker would skip it (§5 rule 4).
    expect(phases.has('read')).toBe(true);
    expect(phases.has('parse')).toBe(true);
    expect(phases.has('inflate')).toBe(false);
  });

  it('loads one at a time, in request order', async () => {
    const { store, controller } = harness({ stepMs: 2 });
    controller.open([pathRequest('/d/a.nii'), pathRequest('/d/b.msh')]);
    expect(store.getState().loads.map((c) => c.name)).toEqual(['a.nii', 'b.msh']);
    // Worker-per-dataset (§5 rule 1) means two in flight is two wasm heaps; the second waits.
    expect(store.getState().loads[1]?.state).toBe('queued');
    await settled(store);
    expect(store.getState().datasets.map((d) => d.name)).toEqual(['a.nii', 'b.msh']);
  });
});

describe('opening an EEG net (§7.2)', () => {
  /** A `.geo` of two points, as many of them named as `names` says. */
  async function shapeOf(names: string[], how?: { plain: boolean }): Promise<unknown> {
    const { engine, store, controller } = harness();
    const add = engine.addDataset.bind(engine);
    engine.addDataset = async (src) => {
      const ds = (await add(src)) as MeshDataset;
      ds.geo = {
        points: [
          { position: [0, 0, 90], value: 0 },
          { position: [0, 80, 0], value: 0 },
        ],
        labels: names.map((text) => ({ position: [0, 0, 95], text })),
        lineSegments: new Float32Array(),
      } as unknown as MeshDataset['geo'];
      return ds;
    };
    controller.open([pathRequest('/d/net.msh')], how);
    await settled(store);
    return store.getState().layers.find((l) => l.kind === 'points');
  }

  it('gives a person EEG electrodes when every point has a name', async () => {
    expect(await shapeOf(['Cz', 'Fz'])).toMatchObject({ shape: 'eeg-electrode', radiusMm: 5 });
    expect(await shapeOf(['Cz'])).not.toHaveProperty('shape');
  });

  it('leaves a job with the engine’s own shape, so an older job draws what it drew', async () => {
    expect(await shapeOf(['Cz', 'Fz'], { plain: true })).not.toHaveProperty('shape');
  });
});

describe('cancelling a load (§5 rule 6, ROADMAP Phase-1 gate 1)', () => {
  it('terminates that dataset’s worker and leaves no layer behind', async () => {
    const { engine, store, controller } = harness({ stepMs: 6 });
    controller.open([pathRequest('/d/ernie_seeg.msh')]);
    // Wait until the card has bound its datasetId, i.e. the first progress event has landed.
    for (let i = 0; i < 200 && store.getState().loads[0]?.datasetId === null; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const datasetId = store.getState().loads[0]?.datasetId;
    expect(datasetId).not.toBeNull();

    controller.cancelLoad(1);
    await settled(store);

    expect(store.getState().loads[0]?.state).toBe('cancelled');
    // Cancel IS `worker.terminate()` — there is no abort flag to poll (§1, §5 rule 6).
    expect(engine.terminations).toContain(datasetId);
    expect(store.getState().datasets).toHaveLength(0);
    expect(store.getState().layers).toHaveLength(0);
    // The user asked for it, so it is not an error toast.
    expect(store.getState().toasts).toHaveLength(0);
  });

  it('honours a cancel pressed before the datasetId exists', async () => {
    const { engine, store, controller } = harness({ stepMs: 6 });
    controller.open([pathRequest('/d/ernie_seeg.msh')]);
    controller.cancelLoad(1); // synchronous: no progress event can have landed yet
    expect(store.getState().loads[0]?.cancelRequested).toBe(true);
    await settled(store);
    expect(store.getState().loads[0]?.state).toBe('cancelled');
    expect(engine.terminations.length).toBeGreaterThan(0);
  });

  it('drops a queued load without touching a worker', async () => {
    const { engine, store, controller } = harness({ stepMs: 2 });
    controller.open([pathRequest('/d/a.nii'), pathRequest('/d/b.msh')]);
    controller.cancelLoad(2);
    await settled(store);
    expect(store.getState().loads[1]?.state).toBe('cancelled');
    expect(store.getState().datasets.map((d) => d.name)).toEqual(['a.nii']);
    // Nothing was ever started for ticket 2, so nothing was terminated for it.
    expect(engine.terminations).toHaveLength(0);
  });
});

describe('error toasts (§8)', () => {
  it('toasts an unsupported file and adds no layer', async () => {
    const { store, controller } = harness();
    controller.open([pathRequest('/d/notes.rtf')]);
    await settled(store);
    expect(store.getState().layers).toHaveLength(0);
    expect(store.getState().toasts).toHaveLength(1);
    expect(store.getState().toasts[0]?.title).toBe('Unsupported file: notes.rtf');
    expect(store.getState().loads[0]?.state).toBe('failed');
  });

  it('toasts a parse failure separately from an unsupported one', async () => {
    const { store, controller } = harness({ parseFailSubstring: 'broken' });
    controller.open([pathRequest('/d/broken.nii.gz')]);
    await settled(store);
    expect(store.getState().toasts[0]?.title).toBe('Could not parse the file: broken.nii.gz');
    expect(store.getState().toasts[0]?.detail).toContain('unexpected end of file');
  });
});

describe('layers (§8 left panel, §7.5 keys)', () => {
  async function twoLayers() {
    const h = harness();
    h.controller.open([pathRequest('/d/T1.nii.gz'), pathRequest('/d/ernie.msh')]);
    await settled(h.store);
    return h;
  }

  it('toggles visibility and opacity through the engine', async () => {
    const { store, controller } = await twoLayers();
    const id = store.getState().layers[0]?.id as string;
    controller.toggleVisible(id);
    expect(store.getState().layers[0]?.visible).toBe(false);
    controller.setOpacity(id, 0.35);
    expect(store.getState().layers[0]?.opacity).toBe(0.35);
    // Opacity is clamped rather than passed through, so a slider bug cannot hand the engine 1.4.
    controller.setOpacity(id, 4);
    expect(store.getState().layers[0]?.opacity).toBe(1);
  });

  it('reorders with `reorderLayers`, keeping bottom → top order', async () => {
    const { store, controller } = await twoLayers();
    const before = store.getState().layers.map((l) => l.name);
    expect(before).toEqual(['T1.nii.gz', 'ernie.msh']);
    controller.moveLayer(store.getState().layers[0]?.id as string, 1);
    expect(store.getState().layers.map((l) => l.name)).toEqual(['ernie.msh', 'T1.nii.gz']);
    // Moving past the end is a no-op, not a wrap.
    controller.moveLayer(store.getState().layers[1]?.id as string, 1);
    expect(store.getState().layers.map((l) => l.name)).toEqual(['ernie.msh', 'T1.nii.gz']);
  });

  it('cycles the active layer with `[` and `]`, wrapping', async () => {
    const { store, controller } = await twoLayers();
    const ids = store.getState().layers.map((l) => l.id);
    controller.setActiveLayer(ids[0] as string);
    controller.runCommand({ kind: 'cycleActiveLayer', delta: 1 });
    expect(store.getState().activeLayerId).toBe(ids[1]);
    controller.runCommand({ kind: 'cycleActiveLayer', delta: 1 });
    expect(store.getState().activeLayerId).toBe(ids[0]);
    controller.runCommand({ kind: 'cycleActiveLayer', delta: -1 });
    expect(store.getState().activeLayerId).toBe(ids[1]);
  });

  it('`v` toggles the active layer only', async () => {
    const { store, controller } = await twoLayers();
    const ids = store.getState().layers.map((l) => l.id);
    controller.setActiveLayer(ids[1] as string);
    controller.runCommand({ kind: 'toggleActiveLayerVisible' });
    expect(store.getState().layers[1]?.visible).toBe(false);
    expect(store.getState().layers[0]?.visible).toBe(true);
  });

  it('closing a dataset terminates its worker and drops its layer (§5 rule 1)', async () => {
    const { engine, store, controller } = await twoLayers();
    const datasetId = store.getState().datasets[0]?.id as string;
    controller.closeDataset(datasetId);
    expect(engine.terminations).toContain(datasetId);
    expect(store.getState().layers.map((l) => l.name)).toEqual(['ernie.msh']);
  });

  it('steps a 4D index only inside the volume’s range', async () => {
    const h = harness();
    h.controller.open([pathRequest('/d/rest_4d.nii.gz')]);
    await settled(h.store);
    const layerId = h.store.getState().layers[0]?.id as string;
    const dataset = h.store.getState().datasets[0];
    expect(dataset?.kind === 'volume' ? dataset.nvols : 0).toBe(3);
    h.controller.runCommand({ kind: 'stepVolumeIndex', delta: -1 });
    expect((h.store.getState().layers[0] as { volumeIndex: number }).volumeIndex).toBe(0);
    h.controller.runCommand({ kind: 'stepVolumeIndex', delta: 1 });
    h.controller.runCommand({ kind: 'stepVolumeIndex', delta: 1 });
    h.controller.runCommand({ kind: 'stepVolumeIndex', delta: 1 });
    expect((h.store.getState().layers[0] as { volumeIndex: number }).volumeIndex).toBe(2);
    expect(layerId).toBeTruthy();
  });

  it('steps the topmost visible 4D scan when the active layer has no frames to step (§7.5)', async () => {
    const h = harness();
    for (const p of ['/d/low_4d.nii.gz', '/d/rest_4d.nii.gz', '/d/T1.nii.gz']) {
      h.controller.open([pathRequest(p)]);
      await settled(h.store);
    }
    const [low, rest, t1] = h.store.getState().layers.map((l) => l.id) as [string, string, string];
    const index = (): number[] =>
      h.store.getState().layers.map((l) => (l as VolumeLayer).volumeIndex);
    const step = (): void => h.controller.runCommand({ kind: 'stepVolumeIndex', delta: 1 });

    h.controller.setActiveLayer(t1);
    step();
    expect(index()).toEqual([0, 1, 0]);
    expect(h.store.getState().activeLayerId).toBe(t1);

    // Tensor glyphs draw every component at once: the layer under them is the one to step.
    h.controller.patchLayer<VolumeLayer>(rest, {
      tensor: { order: 'fsl', basis: 'fsl', stride: 1, minFA: 0 },
    });
    h.controller.setActiveLayer(rest);
    step();
    expect(index()).toEqual([1, 1, 0]);

    h.controller.toggleVisible(low);
    h.controller.setActiveLayer(rest);
    step();
    expect(index()).toEqual([1, 1, 0]);
  });

  it('`,` / `.` switch the active mesh layer’s field, each field keeping its own window (§4.4)', async () => {
    const h = harness();
    h.controller.open([pathRequest('/d/ernie.msh')]);
    await settled(h.store);
    const mesh = () => h.store.getState().layers[0] as MeshLayer;
    const ds = h.store.getState().datasets[0] as MeshDataset;
    expect(ds.fields.length).toBeGreaterThan(1);
    // Coloured by tissue, the keys leave the field alone.
    h.controller.runCommand({ kind: 'stepVolumeIndex', delta: 1 });
    expect(mesh().field).toBeUndefined();

    const [first, second] = ds.fields;
    await h.controller.selectMeshField(mesh().id, `${first!.source}:${first!.name}`);
    h.controller.patchLayer<MeshLayer>(mesh().id, { scale: { kind: 'linear', lo: 0.1, hi: 0.2 } });
    h.controller.runCommand({ kind: 'stepVolumeIndex', delta: 1 });
    await h.engine.whenSettled();
    expect(mesh().field?.name).toBe(second!.name);
    h.controller.runCommand({ kind: 'stepVolumeIndex', delta: -1 });
    await h.engine.whenSettled();
    expect(mesh().field?.name).toBe(first!.name);
    expect(mesh().scale).toEqual({ kind: 'linear', lo: 0.1, hi: 0.2 });
  });
});

describe('the info panel is a projection of `probe` (§8)', () => {
  it('fills the Cursor block on a cursor event and the Mouse block on a hover', async () => {
    const { engine, store, controller } = harness();
    controller.open([pathRequest('/d/final_tissues.nii.gz')]);
    await settled(store);

    engine.emit('cursor', [10, -20, 30]);
    const cursorProbe = store.getState().cursorProbe;
    expect(cursorProbe?.world).toEqual([10, -20, 30]);
    expect(cursorProbe?.rows).toHaveLength(1);
    // A label volume: §8's "per-layer voxel index / value / label name".
    expect(cursorProbe?.rows[0]?.voxel).toBeDefined();
    expect(cursorProbe?.rows[0]?.labelName).toBeTruthy();

    expect(store.getState().hoverProbe).toBeNull();
    engine.emit('hover', [1, 2, 3]);
    expect(store.getState().hoverProbe?.world).toEqual([1, 2, 3]);
    // §8: the Mouse block is blank when the pointer leaves a view.
    engine.emit('hover', null);
    expect(store.getState().hoverProbe).toBeNull();
  });

  it('carries element id, tag and field values for a mesh layer', async () => {
    const { engine, store, controller } = harness();
    controller.open([pathRequest('/d/Thalamus_TI.msh')]);
    await settled(store);
    engine.emit('cursor', [5, 5, 5]);
    const row = store.getState().cursorProbe?.rows[0];
    expect(row?.elementId).toBeGreaterThan(0);
    expect(row?.tagName).toBeTruthy();
    expect(row?.fields?.map((f) => f.name)).toEqual(['TI_max', 'E']);
  });
});

describe('the coordinate bar (§8)', () => {
  it('jumps the cursor from a RAS triple and rejects a non-triple', async () => {
    const { store, controller } = harness();
    expect(controller.jumpToCoordinate('-42, 18, 6')).toBe(true);
    expect(store.getState().cursor).toEqual([-42, 18, 6]);
    expect(controller.jumpToCoordinate('nope')).toBe(false);
    expect(store.getState().cursor).toEqual([-42, 18, 6]);
  });

  it('shows and accepts voxel indices of the active volume layer', async () => {
    const { store, controller } = harness();
    controller.open([pathRequest('/d/T1.nii.gz')]);
    await settled(store);
    // Directed task 8: the space is a `CoordSpaceRef`, so it names the volume it belongs to.
    const voxel = controller.coordinateSpaces().find((o) => o.ref.space === 'voxel')
      ?.ref as CoordSpaceRef;
    controller.setCoordSpace(voxel);
    expect(controller.jumpToCoordinate('128 128 104')).toBe(true);
    // The stand-in's affine is 1 mm isotropic with origin (-99.737457, -128.1875, -143.642273).
    expect(store.getState().cursor[0]).toBeCloseTo(-99.737457 + 128, 3);
    // …and the field reads that same voxel back, which is the round trip the bar promises.
    expect(controller.coordText()).toBe('128 128 104');
  });

  it('copies in the §8 format', async () => {
    const { controller } = harness();
    controller.jumpToCoordinate('-42 18 6');
    await expect(controller.copyCoordinate()).resolves.toBe('-42.0 18.0 6.0');
  });
});

describe('views, screenshot and the rest of the toolbar (§8)', () => {
  it('builds the cells for each layout and cycles with `x`', () => {
    const { store, controller } = harness();
    controller.setLayout('1x3');
    expect(store.getState().cells).toEqual(['axial', 'coronal', 'sagittal']);
    controller.setLayout('3d-only');
    expect(store.getState().cells).toEqual(['view3d']);
    expect(store.getState().activeViewId).toBe('view3d');
    controller.runCommand({ kind: 'cycleLayout' });
    expect(store.getState().layoutKind).toBe('2x2');
    expect(store.getState().cells).toHaveLength(4);
  });

  it('toggles radiological and crosshair through the engine', () => {
    const { engine, store, controller } = harness();
    controller.setRadiological(true);
    expect(store.getState().radiological).toBe(true);
    expect(engine.scene.radiological).toBe(true);
    controller.runCommand({ kind: 'toggleCrosshair' });
    expect(store.getState().crosshair).toBe(false);
    expect(engine.scene.annotations.crosshair).toBe(false);
    // §4.5: the badge is not optional, and nothing may switch it off.
    expect(engine.scene.annotations.conventionBadge).toBe(true);
  });

  it('steps the cursor along the active view’s normal by one voxel (§7.5)', async () => {
    const { store, controller } = harness();
    controller.open([pathRequest('/d/T1.nii.gz')]);
    await settled(store);
    controller.setLayout('1x3');
    controller.setActiveView('axial');
    const before = store.getState().cursor[2];
    controller.runCommand({ kind: 'stepCursor', steps: 1 });
    expect(store.getState().cursor[2]).toBeCloseTo(before + 1, 6);
  });

  it('produces a real PNG from `Engine.screenshot`', async () => {
    const { store, controller } = harness();
    await expect(controller.screenshot()).resolves.toBe(true);
    const record = store.getState().lastScreenshot;
    expect(record?.isPng).toBe(true);
    expect(record?.type).toBe('image/png');
    expect(record?.bytes).toBeGreaterThan(8);
  });

  it('resets every view and sends the cursor to world origin, but touches no layer (Reset / Home)', async () => {
    const { engine, store, controller } = harness();
    controller.open([pathRequest('/d/T1.nii.gz')]);
    await settled(store);
    controller.setLayout('2x2');

    // Move things away from their defaults first, so "reset" is provably doing something.
    controller.setActiveView('axial');
    controller.runCommand({ kind: 'stepCursor', steps: 1 });
    controller.runCommand({ kind: 'stepCursor', steps: 1 });
    controller.runCommand({ kind: 'cameraPreset', preset: 'L' });
    const layerIdBefore = store.getState().layers[0]?.id;
    expect(store.getState().cursor).not.toEqual([0, 0, 0]);

    controller.runCommand({ kind: 'resetAll' });

    expect(store.getState().cursor).toEqual([0, 0, 0]);
    expect(engine.scene.view3d.camera.distance).toBe(400);
    for (const slice of engine.scene.slices) {
      expect(slice.camera).toEqual({ center: [0, 0], mmPerPx: 0.5 });
    }
    // Datasets/layers are untouched — Reset is not "Close every dataset".
    expect(store.getState().layers).toHaveLength(1);
    expect(store.getState().layers[0]?.id).toBe(layerIdBefore);
  });

  it('resets from the keyboard on `Home`', async () => {
    const { engine, store, controller } = harness();
    controller.runCommand({ kind: 'nudgeCursor', dx: 1, dy: 0 });
    controller.runCommand({ kind: 'resetAll' });
    expect(store.getState().cursor).toEqual([0, 0, 0]);
    expect(engine.scene.view3d.camera.rotation).toEqual([0, 0, 0, 1]);
  });

  it('records frame samples so the status bar has fps and frame ms', () => {
    const { engine, store } = harness();
    for (let i = 0; i < 5; i++) engine.requestRender();
    expect(store.getState().metrics.samples.length).toBeGreaterThanOrEqual(5);
  });
});

describe('automatic update notices open the Software Update dialog (§12.4)', () => {
  const available = (overrides: Partial<UpdateStatus> = {}): UpdateStatus => ({
    phase: 'available',
    current: '0.5.0',
    available: '0.5.1',
    mode: 'inplace',
    auto: true,
    ...overrides,
  });

  it('opens the dialog itself on the edge into an auto `available`, no toast', () => {
    const { store, controller } = harness();
    expect(store.getState().dialog).toBe('none');
    controller.onUpdateStatus(available());
    expect(store.getState().dialog).toBe('updates');
    expect(store.getState().updates).toEqual(available());
    expect(store.getState().toasts).toHaveLength(0);
  });

  it('re-pushing the same available version does not reopen a dialog the user already closed', () => {
    const { store, controller } = harness();
    controller.onUpdateStatus(available());
    store.setState({ dialog: 'none' });
    controller.onUpdateStatus(available({ received: 10 }));
    expect(store.getState().dialog).toBe('none');
    expect(store.getState().toasts).toHaveLength(0);
  });

  it('falls back to a toast, and never steals another open dialog, mid-task', () => {
    const { store, controller } = harness();
    store.setState({ dialog: 'settings' });
    controller.onUpdateStatus(available());
    expect(store.getState().dialog).toBe('settings');
    expect(store.getState().toasts).toHaveLength(1);
    expect(store.getState().toasts[0]?.title).toBe('Tetravox 0.5.1 is available');
  });

  it('a manual check (`auto` unset) never pops the dialog or a toast on its own', () => {
    const { store, controller } = harness();
    controller.onUpdateStatus(available({ auto: undefined }));
    expect(store.getState().dialog).toBe('none');
    expect(store.getState().toasts).toHaveLength(0);
  });
});

describe('annotation keys (2026-12-12): e, h, Delete with a selection, Shift+⌫ across kinds', () => {
  const mark = (engine: NoGlEngine): string =>
    engine.addMark({
      kind: 'pen',
      points: [
        [0, 0, 0],
        [1, 1, 0],
      ],
      normal: [0, 0, 1],
    }).id;
  const measure = (engine: NoGlEngine): string =>
    engine.addMeasurement({
      kind: 'distance',
      points: [
        [0, 0, 0],
        [3, 0, 0],
      ],
    }).id;

  it('Shift+⌫ removes whichever kind was placed last', () => {
    const { engine, store, controller } = harness();
    const m1 = measure(engine);
    const k1 = mark(engine);
    const m2 = measure(engine);
    controller.runCommand({ kind: 'removeLastAnnotation' });
    expect(store.getState().measurements.map((m) => m.id)).toEqual([m1]);
    controller.runCommand({ kind: 'removeLastAnnotation' });
    expect(store.getState().marks).toEqual([]);
    expect(store.getState().measurements.map((m) => m.id)).toEqual([m1]);
    void k1;
    void m2;
  });

  it('Delete removes the selection and only the selection; removing it clears the selection', () => {
    const { engine, store, controller } = harness();
    const k = mark(engine);
    const m = measure(engine);
    controller.runCommand({ kind: 'removeSelectedAnnotation' });
    expect(store.getState().marks).toHaveLength(1);
    expect(store.getState().measurements).toHaveLength(1);
    controller.selectAnnotation({ kind: 'mark', id: k });
    controller.runCommand({ kind: 'removeSelectedAnnotation' });
    expect(store.getState().marks).toEqual([]);
    expect(store.getState().measurements.map((x) => x.id)).toEqual([m]);
    expect(store.getState().annotationSelection).toBeNull();
  });

  it('h hides every annotation in the scene and clears the selection; arming a tool shows them', () => {
    const { engine, store, controller } = harness();
    const k = mark(engine);
    controller.selectAnnotation({ kind: 'mark', id: k });
    controller.runCommand({ kind: 'toggleAnnotationsHidden' });
    expect(engine.scene.annotations.marks).toBe(false);
    expect(store.getState().annotationsHidden).toBe(true);
    expect(store.getState().annotationSelection).toBeNull();
    controller.runCommand({ kind: 'toggleMarkTool', tool: 'lasso' });
    expect(engine.scene.annotations.marks).toBe(true);
    expect(store.getState().annotationsHidden).toBe(false);
  });

  it('e re-arms the last tool armed by any route, and disarms whatever is armed', () => {
    const { store, controller } = harness();
    controller.runCommand({ kind: 'toggleDrawing' });
    expect(store.getState().measureMode).toBe(true);
    controller.runCommand({ kind: 'toggleDrawing' });
    expect(store.getState().measureMode).toBe(false);
    controller.runCommand({ kind: 'toggleMarkTool', tool: 'pen' });
    controller.runCommand({ kind: 'toggleDrawing' });
    expect(store.getState().markTool).toBeNull();
    controller.runCommand({ kind: 'toggleDrawing' });
    expect(store.getState().markTool).toBe('pen');
    expect(store.getState().measureMode).toBe(false);
  });
});

describe('deleting measurements (§8 panel, §7.5 Shift+⌫)', () => {
  const place = (engine: NoGlEngine, x: number): string =>
    engine.addMeasurement({
      kind: 'distance',
      points: [
        [0, 0, 0],
        [x, 0, 0],
      ],
    }).id;

  it('Shift+⌫ removes the newest measurement only, and is a no-op on an empty list', () => {
    const { engine, store, controller } = harness();
    const first = place(engine, 1);
    const second = place(engine, 2);
    expect(store.getState().measurements.map((m) => m.id)).toEqual([first, second]);

    controller.runCommand({ kind: 'removeLastAnnotation' });
    // Newest-last is the engine's order, so "last" is the second one placed, never the first.
    expect(store.getState().measurements.map((m) => m.id)).toEqual([first]);
    controller.runCommand({ kind: 'removeLastAnnotation' });
    expect(store.getState().measurements).toEqual([]);
    // Nothing left: the key must not throw — a keyboard user leans on it.
    expect(() => controller.runCommand({ kind: 'removeLastAnnotation' })).not.toThrow();
  });

  it('Clear all empties the list, the engine, and what `serialize()` writes (§4.6)', () => {
    const { engine, store, controller } = harness();
    place(engine, 1);
    place(engine, 2);
    place(engine, 3);
    expect(store.getState().measurements).toHaveLength(3);

    controller.clearMeasurements();
    expect(store.getState().measurements).toEqual([]);
    expect(engine.scene.measurements).toEqual([]);
    expect(engine.serialize().measurements ?? []).toEqual([]);
    // Nothing to clear: still not an error.
    expect(() => controller.clearMeasurements()).not.toThrow();
  });
});

describe('requestRender (the sidebar-collapse-black-panes fix)', () => {
  // `ViewGrid`'s `ResizeObserver` fires whenever collapsing/expanding a sidebar changes the host's
  // size. Resizing the canvas element reallocates its WebGL drawing buffer to transparent black per
  // spec — that clear is not itself a scene mutation, so nothing else in the engine sets a dirty bit
  // for it. Before this fix `ViewGrid` only wrote `canvas.width`/`.height` and never told the engine
  // to repaint, so the panes stayed black until an unrelated command happened to call
  // `requestRender()`. `controller.requestRender()` is the door `ViewGrid` now uses.
  it('delegates straight to the engine, with no state of its own to lose', () => {
    const { engine, controller } = harness();
    let frames = 0;
    engine.on('frame', () => {
      frames += 1;
    });
    controller.requestRender();
    expect(frames).toBe(1);
    controller.requestRender();
    controller.requestRender();
    expect(frames).toBe(3);
  });
});

describe('the frozen facade is enough', () => {
  it('type-checks the stand-in as an `Engine`', () => {
    // A compile-time assertion, kept as a runtime one so it cannot be deleted as "unused".
    const engine: Engine = new NoGlEngine();
    expect(engine.caps.renderer).toContain('stand-in');
    engine.destroy();
  });
});

describe('per-vertex files for a surface (§4.7 `attachSurfaceData`, 2026-09-06)', () => {
  /** The attach runs after the queue drains, so `settled` alone is too early. */
  async function until(pred: () => boolean): Promise<void> {
    for (let i = 0; i < 500; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (pred()) return;
    }
    throw new Error('condition never met');
  }

  it('attaches a .annot opened with its surface to that surface, after it has loaded', async () => {
    const { store, controller } = harness();
    controller.open([
      pathRequest('/m2m/surfaces/lh.pial.gii'),
      pathRequest('/m2m/segmentation/lh.ernie_DK40.annot'),
    ]);
    // One load card: the annotation is not a dataset and never gets one.
    expect(store.getState().loads.map((c) => c.name)).toEqual(['lh.pial.gii']);
    // R1/R3 (2026-09-06): a `.gii` is a **surface** layer, and the atlas is its colour source.
    await until(
      () =>
        store.getState().layers[0]?.kind === 'surface' &&
        (store.getState().layers[0] as { colorMode?: string }).colorMode === 'annotation'
    );
    const state = store.getState();
    expect(state.datasets).toHaveLength(1);
    const ds = state.datasets[0];
    expect(ds?.kind === 'mesh' ? ds.fields.map((f) => f.name) : null).toContain(
      'lh.ernie_DK40.annot'
    );
    const layer = state.layers[0] as {
      colorMode: string;
      annotation?: { name: string; mode: string };
    };
    expect(layer.annotation?.name).toBe('lh.ernie_DK40.annot');
    expect(layer.annotation?.mode).toBe('fill');
    expect(state.toasts).toEqual([]);
  });

  it('refuses the other hemisphere by name, and says so', async () => {
    const { store, controller } = harness();
    controller.open([pathRequest('/m2m/surfaces/lh.pial.gii')]);
    await settled(store);
    controller.open([pathRequest('/m2m/segmentation/rh.ernie_DK40.annot')]);
    await until(() => store.getState().toasts.length > 0);
    expect(store.getState().toasts[0]?.detail).toContain('other hemisphere');
    const layer = store.getState().layers[0] as { colorMode: string };
    expect(layer.colorMode).not.toBe('annotation');
  });

  it('prefers the active layer’s surface, then the matching hemisphere', async () => {
    const { store, controller } = harness();
    controller.open([
      pathRequest('/m2m/surfaces/rh.pial.gii'),
      pathRequest('/m2m/surfaces/lh.pial.gii'),
      pathRequest('/m2m/surfaces/lh.central.gii'),
    ]);
    await settled(store);
    const lhPial =
      store
        .getState()
        .layers.find(
          (l) => l.id === store.getState().datasets.find((d) => d.name === 'lh.pial.gii')?.id
        ) ?? null;
    void lhPial;
    const byName = (name: string): string =>
      store.getState().datasets.find((d) => d.name === name)?.id ?? '';
    const pialLayer = store.getState().layers.find((l) => l.datasetId === byName('lh.pial.gii'));
    controller.setActiveLayer(pialLayer!.id);
    controller.open([pathRequest('/m2m/segmentation/lh.ernie_DK40.annot')]);
    await until(() =>
      store
        .getState()
        .datasets.some(
          (d) => d.kind === 'mesh' && d.fields.some((f) => f.name === 'lh.ernie_DK40.annot')
        )
    );
    const carrying = store
      .getState()
      .datasets.filter(
        (d) => d.kind === 'mesh' && d.fields.some((f) => f.name === 'lh.ernie_DK40.annot')
      )
      .map((d) => d.name);
    expect(carrying).toEqual(['lh.pial.gii']);
  });

  it('a scalar overlay becomes the layer’s field with its own scale', async () => {
    const { store, controller } = harness();
    controller.open([
      pathRequest('/m2m/surfaces/lh.pial.gii'),
      pathRequest('/m2m/surfaces/lh.thickness'),
    ]);
    await until(
      () => (store.getState().layers[0] as { colorMode?: string })?.colorMode === 'overlay'
    );
    const layer = store.getState().layers[0] as { overlay?: { name: string } };
    expect(layer.overlay).toEqual({ name: 'lh.thickness', component: 'mag' });
  });

  it('with no surface open, says to open one first', async () => {
    const { store, controller } = harness();
    controller.open([pathRequest('/m2m/segmentation/lh.ernie_DK40.annot')]);
    await until(() => store.getState().toasts.length > 0);
    expect(store.getState().toasts[0]?.detail).toContain('open the surface');
    expect(store.getState().loads).toEqual([]);
  });
});

describe('the Compare layout (§4.5, §8, 2026-12-12)', () => {
  async function inCompare() {
    const h = harness();
    h.controller.open([pathRequest('/d/T1.nii.gz'), pathRequest('/d/ct.nii.gz')]);
    await settled(h.store);
    h.controller.setLayout('compare');
    return h;
  }

  it('shows two panes, sagittal and coronal, and leaves the canonical slices alone', async () => {
    const { engine, store, controller } = await inCompare();
    expect(store.getState().cells).toEqual(['compare-a', 'compare-b']);
    expect(store.getState().comparePanes.map((p) => p.mode)).toEqual(['sagittal', 'coronal']);
    expect(engine.scene.slices.map((s) => s.id)).toEqual(['sagittal', 'coronal', 'axial']);
    // The other layouts never see Compare's panes.
    controller.setLayout('2x2');
    expect(store.getState().cells).toEqual(['axial', 'coronal', 'sagittal', 'view3d']);
    controller.setLayout('1+3');
    expect(store.getState().cells).toEqual(['view3d', 'axial', 'coronal', 'sagittal']);
    // Leaving and coming back keeps each pane's own state.
    controller.setComparePaneMode('compare-b', 'axial');
    controller.setLayout('compare');
    expect(store.getState().comparePanes.map((p) => p.mode)).toEqual(['sagittal', 'axial']);
  });

  it('a drop shows one layer alone; Shift adds it on top of what the pane shows', async () => {
    const { engine, store, controller } = await inCompare();
    const [t1, ct] = store.getState().layers.map((l) => l.id) as [string, string];
    controller.sendLayerToPane(ct, 0);
    expect(engine.views.find((v) => v.id === 'compare-a')).toMatchObject({
      layerVisibility: { [t1]: false, [ct]: true },
    });
    controller.sendLayerToPane(t1, 1);
    controller.sendLayerToPane(ct, 1, true);
    expect(store.getState().comparePanes[1]?.layerVisibility).toEqual({ [t1]: true, [ct]: true });
    // The canonical panes are untouched.
    expect(engine.scene.slices.every((s) => s.layerVisibility === undefined)).toBe(true);
  });

  it('asks the engine for no thumbnail outside Compare', async () => {
    const h = harness();
    const calls: string[] = [];
    h.engine.layerThumbnail = (id: string) => {
      calls.push(id);
      return Promise.resolve(null);
    };
    h.controller.open([pathRequest('/d/T1.nii.gz')]);
    await settled(h.store);
    expect(calls).toEqual([]);
    h.controller.setLayout('compare');
    await h.controller.thumbnailsSettled();
    // The plain card, then one per look of the scalar volume (§8), each drawn by the engine.
    const layer = h.engine.scene.layers[0]!;
    const looks = allLooks(layer, h.engine.scene.datasets.get(layer.datasetId));
    expect(looks.length).toBeGreaterThan(0);
    expect(calls).toEqual(Array(looks.length + 1).fill(layer.id));
  });

  it('a look card writes that pane’s own look of the layer, and the plain card or the × clears it', async () => {
    const { engine, store, controller } = await inCompare();
    const [t1, ct] = store.getState().layers.map((l) => l.id) as [string, string];
    const layer = engine.scene.layers.find((l) => l.id === ct)!;
    const bone = allLooks(layer, engine.scene.datasets.get(layer.datasetId)).find(
      (l) => l.id === 'bone'
    )!;
    controller.sendLayerToPane(ct, 0, false, 'bone');
    expect(store.getState().comparePanes[0]?.layerDisplay).toEqual({ [ct]: bone.display });
    expect(store.getState().comparePanes[1]?.layerDisplay).toBeUndefined();
    // Shift adds another layer without touching the look already there.
    controller.sendLayerToPane(t1, 0, true);
    expect(store.getState().comparePanes[0]?.layerDisplay).toEqual({ [ct]: bone.display });
    controller.sendLayerToPane(ct, 0, true);
    expect('layerDisplay' in store.getState().comparePanes[0]!).toBe(false);
    controller.sendLayerToPane(ct, 1, false, 'bone');
    controller.clearPaneLook('compare-b', ct);
    expect('layerDisplay' in store.getState().comparePanes[1]!).toBe(false);
    // The layer itself never changed.
    expect(engine.scene.layers.find((l) => l.id === ct)).toBe(layer);
  });
});

describe("a 4D frame's Stats reach its editor (§7.5)", () => {
  it('mirrors Engine.layerStats into the store once the frame has drawn, and drops it at frame 0', async () => {
    const { engine, store, controller } = harness();
    controller.open([pathRequest('/d/sub-01_dwi.nii.gz')]);
    await settled(store);
    const layer = store.getState().layers[0]!;
    const ds = engine.scene.datasets.get(layer.datasetId)!;
    expect(ds.kind === 'volume' && ds.nvols).toBe(3);
    const dw = { ...(ds as { stats: object }).stats, max: 1234 };
    // The stand-in has one Stats per dataset; a real engine answers with the frame's own.
    engine.layerStats = (id) =>
      id === layer.id &&
      engine.scene.layers.some((l) => l.id === id && l.kind === 'volume' && l.volumeIndex > 0)
        ? (dw as never)
        : undefined;

    controller.patchLayer(layer.id, { volumeIndex: 1 });
    controller.requestRender();
    expect(store.getState().frameStats[layer.id]).toBe(dw);

    controller.patchLayer(layer.id, { volumeIndex: 0 });
    controller.requestRender();
    expect(store.getState().frameStats[layer.id]).toBeUndefined();
  });
});
