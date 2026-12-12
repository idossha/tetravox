/**
 * `IsoLayerRuntime` under a slider drag — the scheduling half of §4.4's `iso3d`, without a GPU
 * (2026-12-11). The pixels and the GL buffer count are `test/e2e/volume-iso3d-stress.spec.ts`.
 *
 * The worker is a hand-driven fake: each `start` returns a promise the test settles, in the order
 * a single dataset worker would answer (§6.5: one request in flight, results in request order). The
 * GPU store is a `Map` from key to a token, so "what is drawn" and "what is still allocated" are
 * read straight off it.
 */

import { describe, expect, it } from 'vitest';
import { ISO3D_MAX_REDUCTION, IsoLayerRuntime, isoKey, isoKeyPrefix } from './iso';
import type { LayerRuntimeContext } from './runtime';
import type { GpuStore } from '../render/gpu';
import type { ComputeClient } from '@tetravox/wasm';
import type { IsosurfaceLayer, View3D, VolumeDataset } from '../scene/types';

interface Call {
  id: number;
  iso: number;
  maxReduction?: number;
  resolve: (p: unknown) => void;
  reject: (e: unknown) => void;
}

function harness() {
  const surfaces = new Map<string, { key: string }>();
  const calls: Call[] = [];
  const cancelled: number[] = [];
  const errors: string[] = [];
  let next = 1;
  const client = {
    alive: true,
    start: (_key: string, _op: string, args: { iso: number; maxReduction?: number }) => {
      const id = next++;
      let resolve!: (p: unknown) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      calls.push({ id, iso: args.iso, maxReduction: args.maxReduction, resolve, reject });
      return { id, promise };
    },
    cancel: (id: number) => cancelled.push(id),
  } as unknown as ComputeClient;
  const gpu = {
    surface: (k: string) => surfaces.get(k),
    uploadSurface: (k: string) => {
      if (!surfaces.has(k)) surfaces.set(k, { key: k });
      return surfaces.get(k);
    },
    dropSurfacesWithPrefix: (prefix: string, keep?: string) => {
      for (const k of [...surfaces.keys()])
        if (k.startsWith(prefix) && k !== keep) surfaces.delete(k);
    },
  } as unknown as GpuStore;
  const ctx = {
    gpu,
    client: () => client,
    requestRender: () => {},
    track: <T>(p: Promise<T>) => p,
    reportError: (_ds: string, message: string) => errors.push(message),
  } as unknown as LayerRuntimeContext;
  return { surfaces, calls, cancelled, errors, client, ctx };
}

const DS = { kind: 'volume', id: 'ds1', handle: 7 } as unknown as VolumeDataset;
const VIEW3D = { id: 'view3d', kind: '3d' } as unknown as View3D;

function layer(iso: number, extra: Partial<IsosurfaceLayer> = {}): IsosurfaceLayer {
  return {
    id: 'l1#iso3d',
    datasetId: 'ds1',
    name: 'surface',
    kind: 'iso',
    visible: true,
    opacity: 1,
    pickable: true,
    showColorbar: false,
    source: { datasetId: 'ds1', volumeIndex: 0 },
    iso,
    color: [1, 1, 1, 1],
    smooth: true,
    faceMode: 'both',
    ...extra,
  } as IsosurfaceLayer;
}

/** The key of the geometry a draw item carries, or `null` for an empty pane. */
function drawn(rt: IsoLayerRuntime): string | null {
  const [item] = rt.drawItems(VIEW3D);
  return item === undefined ? null : (item as unknown as { geom: { key: string } }).geom.key;
}

const flush = () => new Promise((res) => setTimeout(res, 0));

describe('IsoLayerRuntime — a drag', () => {
  it('keeps the last finished level on screen while the next one builds', async () => {
    const h = harness();
    const rt = new IsoLayerRuntime(layer(10), DS, h.ctx);
    expect(drawn(rt)).toBeNull();
    expect(rt.loading).toBe(true);
    h.calls[0]!.resolve({});
    await flush();
    expect(drawn(rt)).toBe(isoKey(layer(10)));
    expect(rt.loading).toBe(false);

    rt.applyPatch(layer(12));
    // Not an empty pane: the 10 surface, until 12 lands.
    expect(drawn(rt)).toBe(isoKey(layer(10)));
    expect(rt.loading).toBe(true);
    h.calls[1]!.resolve({});
    await flush();
    expect(drawn(rt)).toBe(isoKey(layer(12)));
    // The level it replaced is freed: one surface per layer, however long the drag.
    expect([...h.surfaces.keys()]).toEqual([isoKey(layer(12))]);
  });

  it('shows a superseded level that finishes as a step, then the wanted one', async () => {
    const h = harness();
    const rt = new IsoLayerRuntime(layer(10), DS, h.ctx);
    rt.drawItems(VIEW3D);
    rt.applyPatch(layer(11));
    rt.drawItems(VIEW3D);
    rt.applyPatch(layer(12));
    rt.drawItems(VIEW3D);
    // 10 was running and finishes; 11 was queued and the client superseded it.
    h.calls[0]!.resolve({});
    h.calls[1]!.reject(new Error('superseded'));
    await flush();
    expect(drawn(rt)).toBe(isoKey(layer(10)));
    expect(rt.loading).toBe(true);
    h.calls[2]!.resolve({});
    await flush();
    expect(drawn(rt)).toBe(isoKey(layer(12)));
    expect(rt.loading).toBe(false);
    expect(h.surfaces.size).toBe(1);
  });

  it('drops a level that lands after the drag came back to the one on screen', async () => {
    const h = harness();
    const rt = new IsoLayerRuntime(layer(10), DS, h.ctx);
    rt.drawItems(VIEW3D);
    h.calls[0]!.resolve({});
    await flush();
    rt.applyPatch(layer(20));
    rt.drawItems(VIEW3D);
    rt.applyPatch(layer(10));
    expect(drawn(rt)).toBe(isoKey(layer(10)));
    expect(rt.loading, 'the wanted level is on screen').toBe(false);
    h.calls[1]!.resolve({});
    await flush();
    expect(drawn(rt), 'the late 20 does not overwrite the wanted 10').toBe(isoKey(layer(10)));
    expect([...h.surfaces.keys()]).toEqual([isoKey(layer(10))]);
  });

  it('a disposed runtime cancels its request and never uploads a late result', async () => {
    const h = harness();
    const rt = new IsoLayerRuntime(layer(10), DS, h.ctx);
    rt.drawItems(VIEW3D);
    rt.dispose();
    expect(h.cancelled).toEqual([h.calls[0]!.id]);
    h.calls[0]!.resolve({});
    await flush();
    expect(h.surfaces.size).toBe(0);
  });

  it('a failed build clears `loading` rather than leaving the progress row up', async () => {
    const h = harness();
    const rt = new IsoLayerRuntime(layer(10), DS, h.ctx);
    rt.drawItems(VIEW3D);
    h.calls[0]!.reject(new Error('worker gone'));
    await flush();
    expect(rt.loading).toBe(false);
  });

  it('a level the worker refuses is reported once, asked once, and the last surface stays', async () => {
    const h = harness();
    const rt = new IsoLayerRuntime(layer(10), DS, h.ctx);
    rt.drawItems(VIEW3D);
    h.calls[0]!.resolve({});
    await flush();
    rt.applyPatch(layer(-1000));
    rt.drawItems(VIEW3D);
    // What `ComputeClient` rejects with for §6.3's triangle cap: `Error::Unsupported` → 'unsupported'.
    h.calls[1]!.reject(
      Object.assign(new Error('marchingCubes: unsupported: this level would make … triangles'), {
        code: 'unsupported',
        op: 'marchingCubes',
      })
    );
    await flush();
    expect(h.errors).toEqual(['surface: this level would make … triangles']);
    expect(rt.loading, 'the progress row clears').toBe(false);
    for (let f = 0; f < 5; f += 1) expect(drawn(rt)).toBe(isoKey(layer(10)));
    expect(h.calls.length, 'a refusal is an answer, not asked again every frame').toBe(2);
    rt.applyPatch(layer(12));
    rt.drawItems(VIEW3D);
    expect(h.calls.length, 'a different level is asked for').toBe(3);
  });

  it('a volume’s own surface asks for a reduced grid, says which, and refuses inline (2026-12-12)', async () => {
    const h = harness();
    const plain = new IsoLayerRuntime(layer(10), DS, h.ctx);
    plain.drawItems(VIEW3D);
    expect(h.calls[0]!.maxReduction, 'a standalone iso layer is refused past the cap').toBe(
      undefined
    );
    const rt = new IsoLayerRuntime(layer(10), DS, h.ctx, true);
    rt.drawItems(VIEW3D);
    expect(h.calls[1]!.maxReduction).toBe(ISO3D_MAX_REDUCTION);
    expect(rt.reduction).toBe(1);
    h.calls[1]!.resolve({ reduction: 3 });
    await flush();
    expect(rt.reduction).toBe(3);
    rt.applyPatch(layer(-1000));
    rt.drawItems(VIEW3D);
    h.calls[2]!.reject(
      Object.assign(new Error('marchingCubes: unsupported: too many'), {
        code: 'unsupported',
        op: 'marchingCubes',
      })
    );
    await flush();
    expect(h.errors, 'no toast: the editor shows it').toEqual([]);
    expect(rt.refusal).toBe('too many');
    expect(rt.reduction, 'still describes the surface on screen').toBe(3);
    rt.applyPatch(layer(12));
    expect(rt.refusal, 'a refusal belongs to its level').toBe(null);
    rt.drawItems(VIEW3D);
    h.calls[3]!.resolve({});
    await flush();
    expect(rt.reduction).toBe(1);
  });

  it('a refusal for a level the drag has left is not reported', async () => {
    const h = harness();
    const rt = new IsoLayerRuntime(layer(10), DS, h.ctx);
    rt.drawItems(VIEW3D);
    rt.applyPatch(layer(12));
    h.calls[0]!.reject(Object.assign(new Error('x'), { code: 'unsupported', op: 'marchingCubes' }));
    await flush();
    expect(h.errors).toEqual([]);
  });

  it('asks a dead worker nothing, so the progress row cannot stay up', () => {
    const h = harness();
    (h.client as unknown as { alive: boolean }).alive = false;
    const rt = new IsoLayerRuntime(layer(10), DS, h.ctx);
    for (let f = 0; f < 3; f += 1) rt.drawItems(VIEW3D);
    expect(h.calls.length).toBe(0);
    expect(rt.loading).toBe(false);
  });

  it('is in the pick target exactly when §7.2.3 says a layer is', async () => {
    const h = harness();
    const rt = new IsoLayerRuntime(layer(10), DS, h.ctx);
    rt.drawItems(VIEW3D);
    h.calls[0]!.resolve({});
    await flush();
    expect(rt.pickItems(VIEW3D).map((i) => i.kind)).toEqual(['iso']);
    rt.applyPatch(layer(10, { pickable: false }));
    expect(rt.pickItems(VIEW3D)).toEqual([]);
    rt.applyPatch(layer(10, { opacity: 0.2 }));
    expect(rt.pickItems(VIEW3D)).toEqual([]);
  });

  it('keys every level under the layer’s own prefix, which is what the engine frees', () => {
    expect(isoKey(layer(10)).startsWith(`${isoKeyPrefix('ds1', 'l1#iso3d')}|`)).toBe(true);
    // A region of the same volume layer is a different runtime and a different prefix.
    const region = layer(0.5, { id: 'l1#iso3d:5', source: { datasetId: 'ds1', label: 5 } });
    expect(isoKey(region).startsWith(`${isoKeyPrefix('ds1', 'l1#iso3d')}|`)).toBe(false);
    expect(isoKey(region).startsWith(`${isoKeyPrefix('ds1', 'l1')}#`)).toBe(true);
  });
});
