/**
 * `ViewSpec` round trip (§4.6, P2-07).
 *
 * The point of the test is the *boundary*: the fields listed in {@link ROUND_TRIP_FIELDS} must come
 * back byte-for-byte through `toViewSpec` → `applyViewSpec` → `toViewSpec`, and the four things the
 * audit called out — relative paths, fingerprints, the dataset-id remap, `activeLayerId` — must each
 * be asserted on its own rather than inferred from a scene that happens to look right.
 *
 * Everything below is a pure function. The half that needs a live engine (creating the layers a
 * remap points at, on real files, from a **moved** directory) is `test/e2e/scene-io.spec.ts`.
 */

import { describe, expect, it } from 'vitest';
import {
  ROUND_TRIP_FIELDS,
  SCENE_VERSION,
  applyViewSpec,
  candidatePaths,
  commonDirectory,
  datasetRefs,
  fingerprintFromMeta,
  isRestorableKind,
  joinPath,
  relativePath,
  remapLayer,
  remapViews,
  serializableLayer,
  sidecarPathsFor,
  sidecarRef,
  toViewSpec,
} from './serialize';
import { SceneStore } from './store';
import { paneCursor, paneLayers } from '../view/geometry';
import { defaultMeshLayer, defaultVolumeLayer } from './defaults';
import type {
  DatasetRef,
  Layer,
  MeshDataset,
  Scene,
  SerializableLayer,
  vec3,
  ViewSpec,
  VolumeDataset,
} from './types';

/** A store whose presentation has been moved off every default, so a no-op would fail. */
function movedStore(): SceneStore {
  const store = new SceneStore();
  store.setCursor([-42.5, 18, 6.25]);
  store.setRadiological(true);
  store.setLayout({ kind: '1x3', cells: ['axial', 'coronal', 'sagittal'] });
  store.setBackground([0.1, 0.2, 0.3, 1]);
  store.setLighting({ ambient: 0.5, headlight: false });
  store.setTransparency({ mode: 'peel', peelLayers: 6 });
  store.setAnnotations({ crosshair: false, orientationLabels: false, scaleBar: true });
  store.setView('axial', { mode: 'oblique', normal: [0.5773, 0.5773, 0.5773], up: [0, 0, 1] });
  store.setView('view3d', { showSlicePlanes: true });
  return store;
}

describe('toViewSpec / applyViewSpec', () => {
  it('round-trips every presentation field', () => {
    const source = movedStore();
    const spec = toViewSpec(source.scene);

    const target = new SceneStore();
    applyViewSpec(target, spec);
    const again = toViewSpec(target.scene);

    for (const field of ROUND_TRIP_FIELDS) {
      expect(again[field], field).toEqual(spec[field]);
    }
    // And the fresh store really did move — otherwise the assertion above is vacuous.
    const untouched = toViewSpec(new SceneStore().scene);
    for (const field of ROUND_TRIP_FIELDS) {
      expect(again[field], field).not.toEqual(untouched[field]);
    }
  });

  it('does not merge annotations — a saved scene is a complete description', () => {
    const spec = toViewSpec(movedStore().scene);
    const target = new SceneStore();
    // Move the live scene the *other* way first; none of it may survive the load.
    target.setAnnotations({ crosshair: true, orientationLabels: true, scaleBar: false });
    applyViewSpec(target, spec);
    expect(target.scene.annotations).toEqual(spec.annotations);
    expect(target.scene.annotations.conventionBadge).toBe(true);
  });

  it('the RAD/NEU badge is the host’s: no file turns it off, or on (§4.5)', () => {
    const page = new SceneStore();
    page.setAnnotations({ conventionBadge: false });
    page.setAnnotations({ crosshair: false });
    expect(page.scene.annotations.conventionBadge).toBe(false);
    const spec = toViewSpec(page.scene);
    expect(spec.annotations.conventionBadge).toBe(true);
    applyViewSpec(page, spec);
    expect(page.scene.annotations.conventionBadge).toBe(false);

    const app = new SceneStore();
    applyViewSpec(app, { ...spec, annotations: { ...spec.annotations, conventionBadge: false } });
    expect(app.scene.annotations.conventionBadge).toBe(true);
  });

  it('writes the current version and no datasets for an empty scene', () => {
    const spec = toViewSpec(new SceneStore().scene);
    expect(spec.version).toBe(SCENE_VERSION);
    expect(spec.datasets).toEqual([]);
    expect(spec.layers).toEqual([]);
    expect(spec.activeLayerId).toBeNull();
  });

  it('is JSON-serialisable — `*.tetravox.json` is the persisted form', () => {
    const spec = toViewSpec(movedStore().scene);
    const parsed = JSON.parse(JSON.stringify(spec)) as ViewSpec;
    const target = new SceneStore();
    applyViewSpec(target, parsed);
    expect(toViewSpec(target.scene).slices).toEqual(spec.slices);
    expect(toViewSpec(target.scene).cursor).toEqual(spec.cursor);
  });

  it('leaves layers to the engine — `applyViewSpec` is the view half alone', () => {
    // Restoring a layer means creating its runtime, which is `addLayer`'s job; the store cannot.
    const target = new SceneStore();
    applyViewSpec(target, { ...toViewSpec(movedStore().scene), activeLayerId: 'layer9' });
    expect(target.scene.layers).toEqual([]);
    expect(target.scene.activeLayerId).toBeNull();
  });
});

// =============================================================================================
// P2-07 (1) — paths relative to the scene file, with an absolute fallback (§4.6)
// =============================================================================================

describe('relativePath / joinPath', () => {
  it('round-trips a path under the directory', () => {
    expect(relativePath('/data/sub-ernie', '/data/sub-ernie/m2m/T1.nii.gz')).toBe('m2m/T1.nii.gz');
    expect(joinPath('/data/sub-ernie', 'm2m/T1.nii.gz')).toBe('/data/sub-ernie/m2m/T1.nii.gz');
  });

  it('climbs with `..` when the file is outside the directory', () => {
    expect(relativePath('/data/scenes', '/data/sub-ernie/T1.nii.gz')).toBe(
      '../sub-ernie/T1.nii.gz'
    );
    expect(joinPath('/data/scenes', '../sub-ernie/T1.nii.gz')).toBe('/data/sub-ernie/T1.nii.gz');
  });

  it('gives up rather than inventing a relative path across roots or protocols', () => {
    // Nothing in common below the root.
    expect(relativePath('/a/b', '/x/y/T1.nii.gz')).toBe('/x/y/T1.nii.gz');
    // A URL is passed to the worker verbatim (`datasets/source.ts`) and is not a path.
    expect(relativePath('/data', 'https://host/T1.nii.gz')).toBe('https://host/T1.nii.gz');
    expect(joinPath('/data', 'https://host/T1.nii.gz')).toBe('https://host/T1.nii.gz');
    // Absolute stays absolute.
    expect(joinPath('/data', '/elsewhere/T1.nii.gz')).toBe('/elsewhere/T1.nii.gz');
  });

  it('treats a Vite `/@fs/` alias as the path it structurally is — the §11 harness depends on it', () => {
    expect(relativePath('/@fs/data/scenes', '/@fs/data/sub/T1.nii.gz')).toBe('../sub/T1.nii.gz');
    expect(joinPath('/@fs/data/scenes', '../sub/T1.nii.gz')).toBe('/@fs/data/sub/T1.nii.gz');
  });

  it('reads a Windows separator, and writes one form', () => {
    expect(relativePath('C:\\data\\sub', 'C:\\data\\sub\\m2m\\T1.nii.gz')).toBe('m2m/T1.nii.gz');
  });
});

describe('commonDirectory', () => {
  it('is the deepest shared directory of the files themselves', () => {
    expect(commonDirectory(['/data/sub/m2m/T1.nii.gz', '/data/sub/m2m/ernie.msh'])).toBe(
      '/data/sub/m2m'
    );
    expect(commonDirectory(['/data/sub/m2m/T1.nii.gz', '/data/sub/sim/x.msh'])).toBe('/data/sub');
  });

  it('is empty when there is nothing usable to share', () => {
    expect(commonDirectory([])).toBe('');
    expect(commonDirectory(['', ''])).toBe('');
    expect(commonDirectory(['https://a/x.nii', 'https://b/y.nii'])).toBe('');
  });
});

describe('datasetRefs', () => {
  const scene = (paths: string[]): Scene =>
    ({
      datasets: new Map(
        paths.map((p, i) => [
          `ds${i + 1}`,
          { id: `ds${i + 1}`, kind: 'volume', name: p.split('/').pop(), path: p },
        ])
      ),
    }) as unknown as Scene;

  it('writes the path relative to the scene directory it is given, and always an absPath', () => {
    const refs = datasetRefs(scene(['/data/sub/m2m/T1.nii.gz']), { sceneDir: '/data/scenes' });
    expect(refs[0]?.path).toBe('../sub/m2m/T1.nii.gz');
    expect(refs[0]?.absPath).toBe('/data/sub/m2m/T1.nii.gz');
  });

  it('falls back to the datasets’ own common directory when no scene directory is set', () => {
    const refs = datasetRefs(scene(['/data/sub/m2m/T1.nii.gz', '/data/sub/m2m/ernie.msh']));
    expect(refs.map((r) => r.path)).toEqual(['T1.nii.gz', 'ernie.msh']);
  });

  it('carries the loader’s fingerprint when there is one, and `""` when there is not', () => {
    const refs = datasetRefs(scene(['/d/a.nii', '/d/b.nii']), {
      fingerprints: new Map([['ds1', '1234-abcd-ef01']]),
    });
    expect(refs[0]?.fingerprint).toBe('1234-abcd-ef01');
    expect(refs[1]?.fingerprint).toBe('');
  });

  it('records the §6.5.1 sidecars, relative to the **dataset**, with an absolute fallback', () => {
    const refs = datasetRefs(scene(['/data/sub/m2m/ernie.msh']), {
      sceneDir: '/data/scenes',
      sidecars: new Map([['ds1', { opt: '/data/sub/m2m/ernie.msh.opt' }]]),
    });
    // The dataset's own path is scene-relative; the sidecar's is dataset-relative, which is what
    // makes a relocated dataset bring its `.msh.opt` along.
    expect(refs[0]?.path).toBe('../sub/m2m/ernie.msh');
    expect(refs[0]?.sidecars?.opt).toEqual({
      path: 'ernie.msh.opt',
      absPath: '/data/sub/m2m/ernie.msh.opt',
    });
    expect(refs[0]?.sidecars?.lut).toBeUndefined();
  });

  it('records attached per-vertex files as `sidecars.fields`, in order, relative to the dataset', () => {
    const refs = datasetRefs(scene(['/data/sub/m2m/surfaces/lh.pial.gii']), {
      sceneDir: '/data/scenes',
      sidecars: new Map([
        [
          'ds1',
          {
            fields: [
              '/data/sub/m2m/segmentation/lh.ernie_DK40.annot',
              '/data/sub/m2m/surfaces/lh.thickness',
            ],
          },
        ],
      ]),
    });
    expect(refs[0]?.sidecars?.fields).toEqual([
      {
        path: '../segmentation/lh.ernie_DK40.annot',
        absPath: '/data/sub/m2m/segmentation/lh.ernie_DK40.annot',
      },
      { path: 'lh.thickness', absPath: '/data/sub/m2m/surfaces/lh.thickness' },
    ]);
    // …and come back against wherever the surface resolved to, absolute fallback included.
    const ref = refs[0] as DatasetRef;
    expect(sidecarPathsFor(ref, '/moved/m2m/surfaces/lh.pial.gii').fields).toEqual([
      '/moved/m2m/segmentation/lh.ernie_DK40.annot',
      '/moved/m2m/surfaces/lh.thickness',
    ]);
    expect(sidecarPathsFor({ ...ref, sidecars: {} }, '/moved/x.gii')).not.toHaveProperty('fields');
  });

  it('omits `sidecars` entirely for a dataset opened without any', () => {
    const refs = datasetRefs(scene(['/d/a.nii']));
    expect(refs[0]).not.toHaveProperty('sidecars');
  });
});

describe('sidecarRef / sidecarPathsFor — a sidecar travels with its dataset (§4.6, §7.6)', () => {
  it('resolves against wherever the dataset resolved to, not where it used to be', () => {
    const ref: DatasetRef = {
      id: 'ds1',
      kind: 'mesh',
      name: 'ernie.msh',
      path: 'm2m/ernie.msh',
      absPath: '/old/m2m/ernie.msh',
      fingerprint: '',
      sidecars: { opt: sidecarRef('/old/m2m/ernie.msh', '/old/m2m/ernie.msh.opt') },
    };
    // The pair moved together — the relocate dialog's normal case.
    expect(sidecarPathsFor(ref, '/new/place/ernie.msh')).toEqual({
      opt: '/new/place/ernie.msh.opt',
    });
    // Nothing moved: the same answer, by the same route.
    expect(sidecarPathsFor(ref, '/old/m2m/ernie.msh')).toEqual({ opt: '/old/m2m/ernie.msh.opt' });
  });

  it('falls back to the absolute path when there is nothing dataset-relative to say', () => {
    const ref: DatasetRef = {
      id: 'ds1',
      kind: 'volume',
      name: 'labeling.nii.gz',
      path: 'labeling.nii.gz',
      fingerprint: '',
      // A LUT the user picked from somewhere else entirely: no relative path expresses it, so
      // `relativePath` returns the absolute one and both fields agree.
      sidecars: { lut: sidecarRef('/data/seg/labeling.nii.gz', '/elsewhere/labeling_LUT.txt') },
    };
    expect(sidecarPathsFor(ref, '/data/seg/labeling.nii.gz').lut).toBe(
      '/elsewhere/labeling_LUT.txt'
    );
  });

  it('says nothing for a ref that has no sidecars', () => {
    const ref: DatasetRef = {
      id: 'ds1',
      kind: 'volume',
      name: 'a.nii',
      path: 'a.nii',
      fingerprint: '',
    };
    expect(sidecarPathsFor(ref, '/d/a.nii')).toEqual({});
  });
});

describe('candidatePaths — the resolution order §4.6 gives', () => {
  const ref = {
    id: 'ds1',
    kind: 'volume' as const,
    name: 'T1.nii.gz',
    path: '../sub/T1.nii.gz',
    absPath: '/old/sub/T1.nii.gz',
    fingerprint: '',
  };

  it('tries the scene-relative path first and the absolute one second', () => {
    expect(candidatePaths(ref, '/new/scenes')).toEqual([
      '/new/sub/T1.nii.gz',
      '/old/sub/T1.nii.gz',
    ]);
  });

  it('never repeats the same path twice', () => {
    expect(candidatePaths({ ...ref, path: '/old/sub/T1.nii.gz' }, null)).toEqual([
      '/old/sub/T1.nii.gz',
    ]);
  });
});

describe('fingerprintFromMeta — W-WASM gap 1, read defensively', () => {
  it('takes a string and nothing else', () => {
    expect(fingerprintFromMeta({ fingerprint: 'abc' })).toBe('abc');
    expect(fingerprintFromMeta({ fingerprint: 42 })).toBe('');
    expect(fingerprintFromMeta({})).toBe('');
    expect(fingerprintFromMeta(null)).toBe('');
  });
});

// =============================================================================================
// P2-07 (2) — layers: JSON-safe out, dataset-id remapped back in
// =============================================================================================

const volumeDataset = (id: string): VolumeDataset =>
  ({
    kind: 'volume',
    id,
    name: `${id}.nii.gz`,
    isLabel: false,
    stats: { percentiles: { '1': 5, '2': 10, '5': 20, '98': 90 }, min: 0, max: 100 },
  }) as unknown as VolumeDataset;

const meshDataset = (id: string): MeshDataset =>
  ({
    kind: 'mesh',
    id,
    name: `${id}.msh`,
    tags: [
      { id: 2, name: 'GM', color: [0.5, 0.5, 0.5, 1], kind: 'tet', count: 4 },
      { id: 5, name: 'Scalp', color: [1, 0.8, 0.7, 1], kind: 'tri', count: 8 },
    ],
    orient: { components: 1, openComponents: 0, nonManifoldEdges: 0, flippedComponents: 0 },
  }) as unknown as MeshDataset;

describe('serializableLayer (§4.6 SerializableLayer)', () => {
  it('retains explicit tensor conventions and leaves old scalar scenes unchanged', () => {
    const scalar = defaultVolumeLayer('layer1', volumeDataset('ds1'));
    expect(serializableLayer(scalar)).not.toHaveProperty('tensor');
    const tensor = {
      order: 'nifti' as const,
      basis: 'world' as const,
      stride: 4 as const,
      minFA: 0.2,
    };
    const saved = JSON.parse(JSON.stringify(serializableLayer({ ...scalar, tensor })));
    expect(remapLayer(saved, new Map([['ds1', 'restored']]))).toMatchObject({
      datasetId: 'restored',
      tensor,
    });
  });
  it('turns `visibleLabels` into a plain array — a Uint32Array is not JSON', () => {
    const layer: Layer = {
      ...defaultVolumeLayer('layer1', volumeDataset('ds1')),
      visibleLabels: Uint32Array.from([3, 17, 530]),
    };
    const out = serializableLayer(layer) as { visibleLabels?: number[] };
    expect(out.visibleLabels).toEqual([3, 17, 530]);
    // The trap this exists for: JSON.stringify turns a typed array into {"0":3,...} without a word.
    expect(JSON.parse(JSON.stringify(out.visibleLabels))).toEqual([3, 17, 530]);
  });

  it('drops `MeshLayer.label.table` — §4.6 re-derives it from the dataset and its LUT', () => {
    const mesh = defaultMeshLayer('layer2', meshDataset('ds2'));
    const layer: Layer = {
      ...mesh,
      colorMode: 'label',
      label: {
        name: 'DK40',
        table: { entries: [{ id: 1, name: 'a', color: [1, 0, 0, 1] }], byId: new Map() },
        mode: 'outline',
        outlineWidthPx: 2,
        visibleLabels: Uint32Array.from([1]),
      },
    };
    const out = serializableLayer(layer) as { label?: Record<string, unknown> };
    expect(out.label).toEqual({
      name: 'DK40',
      mode: 'outline',
      outlineWidthPx: 2,
      visibleLabels: [1],
    });
    // A Map stringifies to `{}`, which is how a table would silently become an empty one.
    expect(JSON.stringify(out.label)).not.toContain('byId');
  });

  it('carries R5’s recolour and selection: `labelColors` and `selectedLabels` survive JSON', () => {
    // The two fields `f668a49` added to the frozen `VolumeLayer` **for R5**, whose stated
    // justification is "the edit round-trips because layers are serialised". Nothing asserted it:
    // `serialize.test.ts` covered `visibleLabels` + `labelOpacity` and `scene-io.spec.ts` covered
    // the mesh side's `tagStyle`, so R5's "selection persists through scene save/load" had no test
    // for the half it was added for. They were given JSON shapes on purpose (a plain record and a
    // plain array), which is exactly the property that has to be pinned — a `Map` or a
    // `Uint32Array` here would stringify to `{}` and lose the edit without a word.
    const layer: Layer = {
      ...defaultVolumeLayer('layer1', volumeDataset('ds1')),
      labelColors: { 1: [0.1, 0.7, 0.3, 1], 530: [0, 0, 1, 0.5] },
      selectedLabels: [1, 2, 530],
    };
    const parsed = JSON.parse(JSON.stringify(serializableLayer(layer))) as SerializableLayer;
    const patch = remapLayer(parsed, new Map([['ds1', 'ds9']])) as {
      labelColors?: Record<number, number[]>;
      selectedLabels?: number[];
    };
    expect(patch.labelColors).toEqual({ 1: [0.1, 0.7, 0.3, 1], 530: [0, 0, 1, 0.5] });
    expect(patch.selectedLabels).toEqual([1, 2, 530]);
  });

  it('carries R5’s volume-side selection: `visibleLabels` and `labelOpacity` survive JSON', () => {
    // Hiding and muting regions is §4.4's `visibleLabels` / `labelOpacity`, and both are on the
    // layer, so both round-trip with it. (A per-label **colour** edit on a volume has nowhere on
    // `VolumeLayer` to live; it is filed as a frozen-interface need — see the report.)
    const layer: Layer = {
      ...defaultVolumeLayer('layer1', volumeDataset('ds1')),
      visibleLabels: Uint32Array.from([2, 5, 530]),
      labelOpacity: { 2: 0.4, 530: 0 },
    };
    const parsed = JSON.parse(JSON.stringify(serializableLayer(layer))) as SerializableLayer;
    const patch = remapLayer(parsed, new Map([['ds1', 'ds9']])) as {
      visibleLabels?: Uint32Array;
      labelOpacity?: Record<number, number>;
    };
    expect([...(patch.visibleLabels ?? [])]).toEqual([2, 5, 530]);
    expect(patch.labelOpacity).toEqual({ 2: 0.4, 530: 0 });
  });

  it('carries R5’s edits: `tagStyle` colour, visibility and opacity survive JSON', () => {
    const mesh = defaultMeshLayer('layer3', meshDataset('ds3'));
    const layer: Layer = {
      ...mesh,
      tagStyle: {
        2: { visible: false, opacity: 0.35, color: [0.1, 0.2, 0.3, 1] },
        5: { visible: true, opacity: 1 },
      },
    };
    const parsed = JSON.parse(JSON.stringify(serializableLayer(layer))) as SerializableLayer;
    expect((parsed as unknown as { tagStyle: Record<string, unknown> }).tagStyle).toEqual({
      2: { visible: false, opacity: 0.35, color: [0.1, 0.2, 0.3, 1] },
      5: { visible: true, opacity: 1 },
    });
  });
});

describe('remapLayer — the dataset-id remap a load cannot work without', () => {
  const idMap = new Map([
    ['ds1', 'ds7'],
    ['ds2', 'ds8'],
  ]);

  it('rewrites the layer’s own dataset and returns it as an addLayer patch, without the old id', () => {
    const layer = serializableLayer(defaultVolumeLayer('layer1', volumeDataset('ds1')));
    const patch = remapLayer(layer, idMap);
    expect(patch?.datasetId).toBe('ds7');
    expect((patch as unknown as { id?: string }).id).toBeUndefined();
  });

  it('restores `visibleLabels` as a Uint32Array, not the array JSON held', () => {
    const layer = serializableLayer({
      ...defaultVolumeLayer('layer1', volumeDataset('ds1')),
      visibleLabels: Uint32Array.from([1, 2]),
    });
    const patch = remapLayer(JSON.parse(JSON.stringify(layer)) as SerializableLayer, idMap);
    expect((patch as { visibleLabels?: Uint32Array }).visibleLabels).toBeInstanceOf(Uint32Array);
    expect([...((patch as { visibleLabels?: Uint32Array }).visibleLabels ?? [])]).toEqual([1, 2]);
  });

  it('rewrites the SECOND dataset a mesh layer names — `isolate.labelVolume`', () => {
    const mesh = defaultMeshLayer('layer2', meshDataset('ds2'));
    const layer = serializableLayer({
      ...mesh,
      isolate: {
        combine: 'all',
        labelVolume: { datasetId: 'ds1', volumeIndex: 0, labels: [17] },
      },
    });
    const patch = remapLayer(layer, idMap) as { isolate?: { labelVolume?: { datasetId: string } } };
    expect(patch.isolate?.labelVolume?.datasetId).toBe('ds7');
  });

  it('drops an isolation whose label volume did not come back, rather than pointing at a stranger', () => {
    const mesh = defaultMeshLayer('layer2', meshDataset('ds2'));
    const layer = serializableLayer({
      ...mesh,
      isolate: {
        combine: 'all',
        labelVolume: { datasetId: 'dsGone', volumeIndex: 0, labels: [17] },
      },
    });
    const patch = remapLayer(layer, idMap) as { isolate?: { labelVolume?: unknown } };
    expect(patch.isolate?.labelVolume).toBeUndefined();
  });

  it('returns null when the layer’s own dataset did not resolve', () => {
    const layer = serializableLayer(defaultVolumeLayer('layer1', volumeDataset('dsGone')));
    expect(remapLayer(layer, idMap)).toBeNull();
  });

  it('claims every kind `defaultLayerFor` can seed — all four (directed task 13)', () => {
    // It used to exclude `iso` and `points` on the grounds that `addLayer` derives a layer's kind
    // from its dataset. That stopped being true when `defaultLayerFor` gained its `kind` parameter,
    // and the stale answer silently dropped every isosurface and every electrode-position layer
    // from a reopened scene.
    expect(isRestorableKind('volume')).toBe(true);
    expect(isRestorableKind('mesh')).toBe(true);
    expect(isRestorableKind('iso')).toBe(true);
    expect(isRestorableKind('points')).toBe(true);
  });
});

describe('remapViews — `layerVisibility` is keyed by LayerId too', () => {
  it('rewrites the ids and drops the ones the load did not recreate', () => {
    const store = new SceneStore();
    store.setView('axial', { layerVisibility: { layer1: false, layerGone: false } });
    store.setView3D({ ...store.scene.view3d, layerVisibility: { layer1: true } });
    const spec = toViewSpec(store.scene);
    const { slices, view3d } = remapViews(spec, new Map([['layer1', 'layer9']]));
    expect(slices[0]?.layerVisibility).toEqual({ layer9: false });
    expect(view3d.layerVisibility).toEqual({ layer9: true });
  });

  it('leaves a view that names no layer without the field at all', () => {
    const spec = toViewSpec(new SceneStore().scene);
    const { slices } = remapViews(spec, new Map());
    expect('layerVisibility' in (slices[0] ?? {})).toBe(false);
  });

  it('keeps `slicePlanes`, and drops one that is not a list of names (§4.5)', () => {
    const spec = toViewSpec(new SceneStore().scene);
    const read = (slicePlanes: unknown) =>
      remapViews(
        { ...spec, view3d: { ...spec.view3d, slicePlanes } as typeof spec.view3d },
        new Map()
      ).view3d;
    expect(read(['axial']).slicePlanes).toEqual(['axial']);
    expect(read([]).slicePlanes).toEqual([]);
    for (const bad of ['axial', [1], null, { axial: true }])
      expect('slicePlanes' in read(bad), JSON.stringify(bad)).toBe(false);
  });
});

/**
 * A parsed Gmsh view's dataset-derived extras must not reach a scene file (task 6).
 *
 * `lineSegments` is a `Float32Array`, and `JSON.stringify` turns one into `{"0":…}` — a scene that
 * would restore garbage rather than segments, and be megabytes of it for a real `.pos`.
 */
describe('a points layer from a parsed view', () => {
  const layer = {
    id: 'l1',
    datasetId: 'ds1',
    name: 'net',
    visible: true,
    opacity: 1,
    pickable: false,
    showColorbar: false,
    kind: 'points',
    points: [{ position: [1, 2, 3] as [number, number, number], value: 10, name: 'E001' }],
    shape: 'sphere',
    radiusMm: 4,
    color: [1, 0.85, 0.2, 1] as [number, number, number, number],
    showLabels: true,
    labelScale: 2,
    valueMode: 'value',
    colormap: 'turbo',
    labels: [{ position: [1, 2, 8] as [number, number, number], text: 'E001' }],
    lineSegments: new Float32Array([0, 0, 0, 1, 0, 0]),
    // §4.4's `lineColors` (2026-08-30) is the segments' parallel array, and a `Float32Array` for
    // the same reason — so it must leave by the same door.
    lineColors: new Float32Array([1, 0, 0, 1]),
  } as unknown as Layer;

  it('drops the dataset-derived labels and segments, and keeps the user’s knobs', () => {
    const out = serializableLayer(layer) as Record<string, unknown>;
    expect(out.lineSegments).toBeUndefined();
    expect(out.lineColors).toBeUndefined();
    expect(out.labels).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain('"0":');
    // What the user actually chose survives, and so do the points a CSV layer has no other home for.
    expect(out.showLabels).toBe(true);
    expect(out.labelScale).toBe(2);
    expect(out.valueMode).toBe('value');
    expect(out.colormap).toBe('turbo');
    expect((out.points as unknown[]).length).toBe(1);
  });
});

// =============================================================================================
// §4.5 / §4.6's `'compare'` layout (2026-12-12)
// =============================================================================================

describe("the 'compare' layout's panes in a ViewSpec", () => {
  const COMPARE = ['compare-a', 'compare-b'];

  /** A store in Compare: pane A coronal showing layer1 alone, pane B axial with no override. */
  function compareStore(): SceneStore {
    const store = new SceneStore();
    store.setCompare([
      {
        id: 'compare-a',
        mode: 'coronal',
        normal: [0, 1, 0],
        up: [0, 0, 1],
        camera: { center: [3, -4], mmPerPx: 0.3 },
        layerVisibility: { layer1: true, layer2: false },
      },
      {
        id: 'compare-b',
        mode: 'axial',
        normal: [0, 0, 1],
        up: [0, 1, 0],
        camera: { center: [0, 0], mmPerPx: 0.5 },
      },
    ]);
    store.setLayout({ kind: 'compare', cells: COMPARE });
    return store;
  }

  it('an existing scene, which has no `compare`, gains none and opens in its own layout', () => {
    const spec = toViewSpec(movedStore().scene);
    expect('compare' in spec).toBe(false);
    const target = compareStore();
    applyViewSpec(target, spec);
    expect(target.scene.compare).toBeUndefined();
    expect(target.scene.layout).toEqual(spec.layout);
    expect(target.scene.slices.map((s) => s.id)).toEqual(['axial', 'coronal', 'sagittal']);
  });

  it('writes the 2×2 an older build can show, and reopens in Compare with both panes', () => {
    const spec = JSON.parse(JSON.stringify(toViewSpec(compareStore().scene))) as ViewSpec;
    // What a build predating Compare reads: a layout it knows, three canonical slices.
    expect(spec.layout).toEqual({ kind: '2x2', cells: ['axial', 'coronal', 'sagittal', 'view3d'] });
    expect(spec.slices.map((s) => s.id)).toEqual(['axial', 'coronal', 'sagittal']);
    expect(spec.compare?.active).toBe(true);

    const target = new SceneStore();
    applyViewSpec(
      target,
      spec,
      new Map([
        ['layer1', 'layer1'],
        ['layer2', 'layer2'],
      ])
    );
    expect(target.scene.layout).toEqual({ kind: 'compare', cells: COMPARE });
    expect(target.scene.compare).toEqual(compareStore().scene.compare);
  });

  it('keeps the panes, inactive, when the scene was saved in another layout', () => {
    const store = compareStore();
    store.setLayout({ kind: '1+3', cells: ['view3d', 'axial', 'coronal', 'sagittal'] });
    const spec = toViewSpec(store.scene);
    expect(spec.layout.kind).toBe('1+3');
    expect(spec.compare?.active).toBe(false);
    const target = new SceneStore();
    applyViewSpec(target, spec);
    expect(target.scene.layout.kind).toBe('1+3');
    expect(target.scene.compare?.map((p) => p.mode)).toEqual(['coronal', 'axial']);
  });

  it("remaps a pane's `layerVisibility` to the ids the load created", () => {
    const spec = toViewSpec(compareStore().scene);
    const { compare } = remapViews(spec, new Map([['layer1', 'layer7']]));
    // `layer2` names nothing the load created, so it is dropped, as for any view (§4.6).
    expect(compare?.[0]?.layerVisibility).toEqual({ layer7: true });
    expect(compare?.[1]?.layerVisibility).toBeUndefined();
  });

  it('`setView` patches a compare pane like any other view, and `views` lists it', () => {
    const store = compareStore();
    store.setView('compare-b', { mode: 'sagittal' });
    expect(store.view('compare-b')).toMatchObject({ mode: 'sagittal' });
    expect(store.scene.slices.map((s) => s.mode)).toEqual(['axial', 'coronal', 'sagittal']);
  });
});

// =============================================================================================
// §4.5's per-pane link (2026-12-12): `SliceView.cursor`, present = unlinked
// =============================================================================================

describe('pane link — SliceView.cursor (§4.5, §4.6)', () => {
  it('paneCursor is the pane’s own point when unlinked, the shared cursor otherwise', () => {
    const shared: vec3 = [1, 2, 3];
    const own: vec3 = [4, 5, 6];
    const view = new SceneStore().scene.slices[0]!;
    expect(paneCursor(view, shared)).toBe(shared);
    expect(paneCursor({ ...view, cursor: own }, shared)).toBe(own);
    expect(paneCursor(new SceneStore().scene.view3d, shared)).toBe(shared);
  });

  it('setView unlinks with a point and links with `cursor: undefined`, leaving no key', () => {
    const store = new SceneStore();
    const before = structuredClone(store.scene.slices);
    store.setView('axial', { cursor: [7, 8, 9] });
    expect(store.view('axial')).toMatchObject({ cursor: [7, 8, 9] });
    store.setView('axial', { cursor: undefined });
    expect(store.scene.slices).toEqual(before);
    expect('cursor' in store.view('axial')!).toBe(false);
  });

  it('an all-linked scene serialises byte for byte as before: no `cursor` key on any pane', () => {
    const json = JSON.stringify(toViewSpec(movedStore().scene).slices);
    expect(json).not.toContain('"cursor"');
  });

  it('round-trips an unlinked pane’s point, canonical and Compare alike', () => {
    const source = movedStore();
    source.setCompare([{ ...source.scene.slices[0]!, id: 'compare-a', cursor: [1.5, -2, 3] }]);
    source.setView('coronal', { cursor: [-4, 5.25, 6] });
    const spec = JSON.parse(JSON.stringify(toViewSpec(source.scene))) as ViewSpec;
    const target = new SceneStore();
    applyViewSpec(target, spec);
    expect(target.view('coronal')).toMatchObject({ cursor: [-4, 5.25, 6] });
    expect(target.view('compare-a')).toMatchObject({ cursor: [1.5, -2, 3] });
    expect('cursor' in target.view('axial')!).toBe(false);
    expect(target.scene.cursor).toEqual(source.scene.cursor);
  });

  it('opens a malformed pane point linked rather than failing the load', () => {
    const spec = toViewSpec(movedStore().scene);
    const bad = [[1, 2], [1, 2, Number.NaN], 'x', [1, 2, null]] as unknown as vec3[];
    for (const cursor of bad) {
      const slices = spec.slices.map((s) => (s.id === 'axial' ? { ...s, cursor } : s));
      const { slices: out } = remapViews({ ...spec, slices }, new Map());
      expect('cursor' in out.find((s) => s.id === 'axial')!, JSON.stringify(cursor)).toBe(false);
    }
  });
});

// =============================================================================================
// §4.5's per-pane look (2026-12-12): `SliceView.layerDisplay`
// =============================================================================================

describe('pane look — SliceView.layerDisplay (§4.5, §4.6)', () => {
  const bone = { scale: { kind: 'linear' as const, lo: -800, hi: 2000 } };

  it('paneLayers substitutes only the fields present, only for that volume, only in that pane', () => {
    const vol = defaultVolumeLayer('layer1', volumeDataset('ds1'));
    const other = { ...defaultVolumeLayer('layer2', volumeDataset('ds2')) };
    const layers: Layer[] = [vol, other];
    const view = new SceneStore().scene.slices[0]!;
    expect(paneLayers(view, layers)).toBe(layers);
    expect(paneLayers({ ...view, layerDisplay: { nope: bone } }, layers)).toBe(layers);
    const out = paneLayers({ ...view, layerDisplay: { layer1: bone } }, layers);
    expect(out[0]).toEqual({ ...vol, scale: bone.scale });
    expect(out[1]).toBe(other);
    expect(layers[0]).toBe(vol);
    const mip = { slab: { mode: 'max' as const, thicknessMm: 6 }, colormap: 'hot' };
    expect(paneLayers({ ...view, layerDisplay: { layer1: mip } }, layers)[0]).toEqual({
      ...vol,
      ...mip,
    });
    // 2026-12-12: an added volume's opacity in this pane only.
    expect(paneLayers({ ...view, layerDisplay: { layer1: { opacity: 0.3 } } }, layers)[0]).toEqual({
      ...vol,
      opacity: 0.3,
    });
  });

  it('setView sets a look and `layerDisplay: undefined` removes the key', () => {
    const store = new SceneStore();
    const before = structuredClone(store.scene.slices);
    store.setView('axial', { layerDisplay: { layer1: bone } });
    expect(store.view('axial')).toMatchObject({ layerDisplay: { layer1: bone } });
    store.setView('axial', { layerDisplay: undefined });
    expect(store.scene.slices).toEqual(before);
  });

  it('no look serialises byte for byte as before: no `layerDisplay` key on any pane', () => {
    expect(JSON.stringify(toViewSpec(movedStore().scene))).not.toContain('layerDisplay');
  });

  it('round-trips a look on a canonical and a Compare pane, remapping its layer id', () => {
    const source = movedStore();
    source.setCompare([{ ...source.scene.slices[0]!, id: 'compare-a', layerDisplay: { a: bone } }]);
    source.setView('coronal', { layerDisplay: { a: { colormap: 'hot' }, gone: bone } });
    const spec = JSON.parse(JSON.stringify(toViewSpec(source.scene))) as ViewSpec;
    const target = new SceneStore();
    applyViewSpec(target, spec, new Map([['a', 'b']]));
    expect(target.view('compare-a')).toMatchObject({ layerDisplay: { b: bone } });
    // `gone` names no layer the load created, so it is dropped, as `layerVisibility` is.
    expect((target.view('coronal') as { layerDisplay?: unknown }).layerDisplay).toEqual({
      b: { colormap: 'hot' },
    });
    expect('layerDisplay' in target.view('axial')!).toBe(false);
  });

  it('keeps the well-formed fields of a malformed look and drops the rest, never the load', () => {
    const spec = toViewSpec(movedStore().scene);
    const layerDisplay = {
      a: { scale: { kind: 'linear', lo: 0, hi: 'x' }, colormap: 'gray' },
      b: { slab: { mode: 'max', thicknessMm: -1 } },
      c: 'bone',
      d: {
        slab: { mode: 'mean', thicknessMm: 4 },
        scale: { kind: 'heat', min: 1, mid: 2, max: 3 },
      },
    } as never;
    const slices = spec.slices.map((s) => (s.id === 'axial' ? { ...s, layerDisplay } : s));
    const ids = new Map(['a', 'b', 'c', 'd'].map((k) => [k, k]));
    const { slices: out } = remapViews({ ...spec, slices }, ids);
    expect(out.find((s) => s.id === 'axial')!.layerDisplay).toEqual({
      a: { colormap: 'gray' },
      d: {
        slab: { mode: 'mean', thicknessMm: 4 },
        scale: { kind: 'heat', min: 1, mid: 2, max: 3 },
      },
    });
    const junk = spec.slices.map((s) => (s.id === 'axial' ? { ...s, layerDisplay: 7 } : s));
    // A pane's opacity (2026-12-12) is kept only as a number in 0..1.
    const fused = {
      a: { opacity: 0.4 },
      b: { opacity: 1.5 },
      c: { opacity: 'half', colormap: 'hot' },
    } as never;
    const withOpacity = spec.slices.map((s) =>
      s.id === 'axial' ? { ...s, layerDisplay: fused } : s
    );
    expect(
      remapViews({ ...spec, slices: withOpacity }, ids).slices.find((s) => s.id === 'axial')!
        .layerDisplay
    ).toEqual({ a: { opacity: 0.4 }, c: { colormap: 'hot' } });
    expect('layerDisplay' in remapViews({ ...spec, slices: junk as never }, ids).slices[0]!).toBe(
      false
    );
  });
});

describe('Annotations.marks — hiding every mark and measurement (§4.5, 2026-12-12)', () => {
  it('is absent by default, so a scene that never hid them saves byte for byte as before', () => {
    expect(JSON.stringify(toViewSpec(movedStore().scene))).not.toContain('"marks":false');
    expect('marks' in new SceneStore().scene.annotations).toBe(false);
  });

  it('round-trips `false` through a saved scene, and absent reopens shown', () => {
    const source = movedStore();
    source.setAnnotations({ marks: false });
    const spec = JSON.parse(JSON.stringify(toViewSpec(source.scene))) as ViewSpec;
    const target = new SceneStore();
    applyViewSpec(target, spec);
    expect(target.scene.annotations.marks).toBe(false);
    delete (spec.annotations as { marks?: boolean }).marks;
    applyViewSpec(target, spec);
    expect(target.scene.annotations.marks).toBeUndefined();
  });
});
