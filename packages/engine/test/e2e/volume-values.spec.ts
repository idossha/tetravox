/**
 * §4.7's `setVolumeValues` and `volumeSource` (2026-12-21): a volume from an array, then new values on
 * the same grid while everything about the layer stays.
 *
 * The expected numbers are the arrays the test wrote and a linear grey ramp from 0 to 1, so a value `v`
 * is the byte `255 v`. The GL counts wrap the context, so a texture or buffer that is made and never
 * freed is a number that grows.
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../../..', import.meta.url));
const fixture = (name: string): string => `/@fs${REPO}testdata/${name}`;

async function open(page: Page): Promise<void> {
  await page.goto('/test/pages/scene.html');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
}

test('the probe, the pixels, Stats and the layer after new values, on a sheared grid', async ({
  page,
}) => {
  await open(page);
  const r = await page.evaluate(async () => {
    const engine = window.__tvxEngine!;
    const { volumeSource } = window.__tvxEngineModule!;
    const gl = document.querySelector('canvas')!.getContext('webgl2')!;
    const dims: [number, number, number] = [8, 6, 5];
    // Column-major: anisotropic, sheared, off centre, x flipped.
    const affine = [-2, 0.5, 0, 0, 0.25, 3, 0, 0, 0, 0.5, 2.5, 0, 11, -7, 4, 1];
    const world = (i: number, j: number, k: number): [number, number, number] => [
      -2 * i + 0.25 * j + 11,
      0.5 * i + 3 * j + 0.5 * k - 7,
      2.5 * k + 4,
    ];
    const n = 8 * 6 * 5;
    const ramp = (scale: number): Float32Array =>
      Float32Array.from({ length: n }, (_, q) => ((q + 0.5) / n) * scale);
    const first = ramp(1);
    const ds = await engine.addDataset(volumeSource('map', dims, affine, first));
    if (ds.kind !== 'volume') throw new Error('not a volume');
    const layer = engine.addLayer({
      datasetId: ds.id,
      kind: 'volume',
      interpolation: 'nearest',
      scale: { kind: 'linear', lo: 0, hi: 1 },
      clearBackground: { enabled: false },
    });
    engine.setLayout({ kind: '1x1', cells: ['axial'] });
    engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
    const at: [number, number, number] = [5, 2, 3];
    const q = (3 * 6 + 2) * 8 + 5;
    engine.setCursor(world(...at));
    engine.resetView('axial');
    const see = (): { probe: unknown; px: number[] } => {
      engine.renderNow();
      const { width: w, height: h } = gl.canvas;
      const px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      // Every grey on screen; `nearest` paints each voxel of the slice as one of them.
      const seen = new Set<number>();
      for (let i = 0; i < px.length; i += 4)
        if (px[i] === px[i + 1] && px[i] === px[i + 2]) seen.add(px[i]!);
      const row = engine.probe(world(...at)).rows[0];
      return { probe: [row?.voxel, row?.value], px: [...seen] };
    };
    await engine.whenSettled();
    const before = see();
    const probed: unknown[] = [];
    engine.on('probe', (e) => probed.push(e.result.rows[0]?.value));
    const kept = JSON.stringify(engine.scene.layers);
    const next = ramp(0.5);
    const done = engine.setVolumeValues(ds.id, next);
    next.fill(-9); // The caller's array is its own again as soon as the call returns.
    const same = (await done) === ds;
    await engine.whenSettled();
    const after = see();
    return {
      affine: [...ds.affine],
      affineIn: affine,
      isLabel: ds.isLabel,
      before,
      after,
      q,
      n,
      same,
      probed,
      layer: JSON.stringify(engine.scene.layers) === kept,
      max: ds.stats.max,
      layerMax: engine.layerStats(layer.id)?.max,
      errors: window.__tvxErrors,
    };
  });
  expect(r.affine).toEqual(r.affineIn);
  expect(r.isLabel).toBe(false);
  const v = (r.q + 0.5) / r.n;
  expect(r.before.probe).toEqual([[5, 2, 3], expect.closeTo(v, 6)]);
  expect(r.after.probe).toEqual([[5, 2, 3], expect.closeTo(v / 2, 6)]);
  expect(r.probed.at(-1), 'the info panel is told').toBeCloseTo(v / 2, 6);
  const near = (px: number[], want: number): boolean => px.some((p) => Math.abs(p - want) <= 1);
  expect(near(r.before.px, 255 * v)).toBe(true);
  expect(near(r.after.px, 255 * (v / 2))).toBe(true);
  // The whole axial slice k = 3 is at most (4 · 48) / 240 = 0.8 before and 0.4 after.
  expect(Math.max(...r.before.px)).toBeGreaterThan(255 * 0.75);
  expect(Math.max(...r.after.px)).toBeLessThanOrEqual(255 * 0.4 + 1);
  expect(r.max).toBeCloseTo(((r.n - 0.5) / r.n) * 0.5, 6);
  expect(r.layerMax).toBe(r.max);
  expect(r.same && r.layer).toBe(true);
  expect(r.errors).toEqual([]);
});

test('values that do not fit are refused and the volume stays as it was', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(async (url4d) => {
    const engine = window.__tvxEngine!;
    const { volumeSource } = window.__tvxEngineModule!;
    const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const why = (p: Promise<unknown>): Promise<string> =>
      p.then(
        () => 'accepted',
        (e: Error) => e.message
      );
    const map = await engine.addDataset(
      volumeSource('map', [2, 2, 2], I, Float32Array.from([0.5, 1, 2, 3, 4, 5, 6, 7]))
    );
    const atlas = await engine.addDataset(
      volumeSource('atlas', [2, 2, 2], I, Float32Array.from([0, 0, 1, 1, 2, 2, 7, 7]))
    );
    const series = await engine.addDataset({ kind: 'path', path: url4d });
    engine.addLayer({ datasetId: atlas.id, kind: 'volume' });
    if (map.kind !== 'volume' || atlas.kind !== 'volume') throw new Error('not volumes');
    return {
      length: await why(engine.setVolumeValues(map.id, new Float32Array(7))),
      type: await why(engine.setVolumeValues(map.id, new Float64Array(8))),
      series: await why(engine.setVolumeValues(series.id, new Float32Array(180))),
      missing: await why(engine.setVolumeValues('nope', new Float32Array(8))),
      notIds: await why(engine.setVolumeValues(atlas.id, new Float32Array(8).fill(0.5))),
      map: [...map.data],
      atlas: [...atlas.data],
      label: engine.probe([1, 1, 1]).rows[0]?.labelId,
      centroids: (await engine.labelCentroids(engine.scene.layers[0]!.id)).map((c) => c.id),
      // The worker still holds the old atlas after refusing, and takes good ids next.
      ids: await why(engine.setVolumeValues(atlas.id, Float32Array.from([0, 0, 0, 0, 0, 0, 0, 9]))),
      label2: engine.probe([1, 1, 1]).rows[0]?.labelId,
      labelIds: [...(atlas.labelIds ?? [])],
      centroid2: (await engine.labelCentroids(engine.scene.layers[0]!.id)).find((c) => c.id === 9),
      // Whole numbers in a map do not turn it into a label volume.
      whole: await why(engine.setVolumeValues(map.id, new Float32Array(8))),
      isLabel: map.isLabel,
    };
  }, fixture('vol_4d.nii.gz'));
  expect(r.length).toContain('8 values as Float32Array, not 7');
  expect(r.type).toContain('not 8 as Float64Array');
  expect(r.series).toContain('3 volumes');
  expect(r.missing).toContain('no such volume');
  expect(r.notIds).toContain('integral');
  expect(r.map).toEqual([0.5, 1, 2, 3, 4, 5, 6, 7]);
  expect(r.atlas).toEqual([0, 0, 1, 1, 2, 2, 7, 7]);
  expect(r.label).toBe(7);
  expect(r.centroids.filter((id) => id !== 0)).toEqual([1, 2, 7]);
  expect(r.ids).toBe('accepted');
  expect(r.label2).toBe(9);
  expect(r.labelIds).toEqual([0, 9]);
  expect(r.centroid2).toMatchObject({ count: 1, centroid: [1, 1, 1] });
  expect(r.whole).toBe('accepted');
  expect(r.isLabel).toBe(false);
});

test('rapid updates end on the last one, skip the ones between, and leave nothing on the GPU', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page);
  const r = await page.evaluate(async () => {
    const engine = window.__tvxEngine!;
    const { volumeSource } = window.__tvxEngineModule!;
    const gl = document.querySelector('canvas')!.getContext('webgl2')!;
    let live = 0;
    for (const what of ['Texture', 'Buffer', 'VertexArray'] as const) {
      const make = gl[`create${what}`].bind(gl) as () => WebGLTexture;
      const drop = gl[`delete${what}`].bind(gl) as (t: WebGLTexture | null) => void;
      Object.assign(gl, {
        [`create${what}`]: () => ((live += 1), make()),
        [`delete${what}`]: (t: WebGLTexture | null) => {
          if (t !== null) live -= 1;
          drop(t);
        },
      });
    }
    const N = 64;
    // A ball of radius `radius` mm: 1 at the centre, 0.5 on its surface.
    const ball = (radius: number): Float32Array =>
      Float32Array.from({ length: N ** 3 }, (_, q) => {
        const d = Math.hypot(
          (q % N) - 31.5,
          (Math.floor(q / N) % N) - 31.5,
          Math.floor(q / N / N) - 31.5
        );
        return Math.max(0, 1 - d / (2 * radius));
      });
    const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -31.5, -31.5, -31.5, 1];
    const ds = await engine.addDataset(volumeSource('ball', [N, N, N], I, ball(10)));
    if (ds.kind !== 'volume') throw new Error('not a volume');
    engine.addLayer({
      datasetId: ds.id,
      kind: 'volume',
      iso3d: {
        enabled: true,
        iso: 0.5,
        color: [1, 1, 1, 1],
        opacity: 1,
        smooth: true,
        faceMode: 'cull',
      },
    });
    engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
    engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
    engine.resetView('view3d');
    const { width: w, height: h } = gl.canvas;
    const area = (): number => {
      engine.renderNow();
      const px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i]! > 40) n += 1;
      return n;
    };
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 3; i += 1) {
        engine.renderNow();
        await engine.whenSettled();
      }
    };
    await settle();
    const small = area();
    const liveBefore = live;
    window.__tvxOps!.length = 0;
    const radii = Array.from({ length: 30 }, (_, i) => 10 + (i + 1) / 3);
    const calls = radii.map((radius) => engine.setVolumeValues(ds.id, ball(radius)));
    await calls[0];
    const got = await Promise.all(calls);
    const centre = engine.probe([10, 0, 0]).rows[0]?.value;
    await settle();
    return {
      small,
      big: area(),
      sent: window.__tvxOps!.filter((o) => o === 'volumeSetValues').length,
      all: got.every((d) => d === ds),
      centre,
      liveBefore,
      liveAfter: live,
      errors: window.__tvxErrors,
    };
  });
  expect(r.all).toBe(true);
  expect(r.sent, 'the first runs, the last waited behind it').toBeLessThan(30);
  // Voxel (41.5 → 42) at 10.5 mm, half a voxel off in y and z: 1 − √(10.5² + ½) / 40.
  expect(r.centre).toBeCloseTo(1 - Math.hypot(10.5, 0.5, 0.5) / 40, 5);
  // The 3D surface follows: twice the radius is four times the area, a little more in perspective.
  expect(r.big / r.small).toBeGreaterThan(3.9);
  expect(r.big / r.small).toBeLessThan(4.6);
  expect(r.liveAfter).toBe(r.liveBefore);
  expect(r.errors).toEqual([]);
});

test('closing the volume rejects the values still on their way', async ({ page }) => {
  await open(page);
  const said = await page.evaluate(async () => {
    const engine = window.__tvxEngine!;
    const { volumeSource } = window.__tvxEngineModule!;
    const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const v = Float32Array.from({ length: 64 ** 3 }, (_, i) => i + 0.5);
    const ds = await engine.addDataset(volumeSource('map', [64, 64, 64], I, v));
    const calls = [1, 2, 3].map(() => engine.setVolumeValues(ds.id, v));
    engine.removeDataset(ds.id);
    return (await Promise.allSettled(calls)).map((c) => c.status);
  });
  expect(said).toEqual(['rejected', 'rejected', 'rejected']);
});

test('a mesh isolated by a label volume is isolated again by its new labels', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(async (url) => {
    const engine = window.__tvxEngine!;
    const { volumeSource } = window.__tvxEngineModule!;
    const gl = document.querySelector('canvas')!.getContext('webgl2')!;
    // 24 mm cube around the 20 mm mesh; label 1 where x is below `to`, in mm.
    const upTo = (to: number): Uint8Array =>
      Uint8Array.from({ length: 24 ** 3 }, (_, q) => ((q % 24) - 11.5 < to ? 1 : 0));
    const grid = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -11.5, -11.5, -11.5, 1];
    const labels = await engine.addDataset(volumeSource('labels', [24, 24, 24], grid, upTo(0)));
    const mesh = await engine.addDataset({ kind: 'path', path: url });
    const add = (): string =>
      engine.addLayer({
        datasetId: mesh.id,
        kind: 'mesh',
        isolate: {
          labelVolume: { datasetId: labels.id, volumeIndex: 0, labels: [1] },
          combine: 'all',
        },
      }).id;
    const first = add();
    engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
    engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
    engine.resetView('view3d');
    engine.cameraPreset('view3d', 'A');
    const { width: w, height: h } = gl.canvas;
    const area = async (): Promise<number> => {
      for (let i = 0; i < 4; i += 1) {
        engine.renderNow();
        await engine.whenSettled();
      }
      engine.renderNow();
      const px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i]! + px[i + 1]! + px[i + 2]! > 120) n += 1;
      return n;
    };
    const half = await area();
    await engine.setVolumeValues(labels.id, upTo(99));
    const all = await area();
    // A layer isolated by the new labels from the start is the same picture.
    engine.removeLayer(first);
    add();
    return { half, all, fresh: await area() };
  }, fixture('mesh_tetonly.msh'));
  expect(r.half).toBeGreaterThan(1000);
  expect(r.all / r.half).toBeGreaterThan(1.5);
  expect(r.all).toBe(r.fresh);
});
