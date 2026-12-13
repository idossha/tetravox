/**
 * §4.4's `iso3d` under a slider drag — the maintainer's "when manipulating the iso nothing crashes and
 * it updates the visualizer as fast as possible" (2026-12-11).
 *
 * The drag is driven the way the app drives it: one `updateLayer` per `input` event, here 200 of them
 * ten milliseconds apart, through the extremes (below the minimum, above the maximum, ±Infinity, NaN,
 * the f32 overflow `Number.MAX_VALUE`), with the 3D-surface switch, the colour, the opacity, the
 * layer's visibility and a second, label, volume all changing in the middle of builds.
 *
 * Every expectation comes from outside the code under test:
 *
 * * **which surface is on screen** — the fixture's sample is the distance to its centre, so the
 *   surface at level `R` is a sphere of radius `R` mm and its silhouette is `2R / mmPerPx` px wide
 *   under an orthographic camera (`volume-iso3d.spec.ts` derives the same number);
 * * **what was leaked** — WebGL buffers are counted by wrapping `createBuffer` / `deleteBuffer` on the
 *   prototype before the engine exists, so the count is the driver's view rather than the engine's
 *   own bookkeeping;
 * * **what crashed** — `pageerror`, `unhandledrejection`, the engine's `error` events,
 *   `gl.getError()` and `isContextLost()`.
 *
 * The timing half lives in `volume-iso3d-realdata.spec.ts`, on ernie's T1, because a 48³ fixture
 * builds in a few milliseconds and says nothing about how a drag feels.
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readCanvasRect } from '../helpers/pixels';
import type { VolumeIso3d, VolumeLayer } from '../../src/scene/types';

const PANE = 768;
const N = 48;
const R = 12;

declare global {
  interface Window {
    __tvxLiveBuffers?: () => number;
    __tvxRejections?: string[];
  }
}

async function openScene(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Before any script of the page runs, so every buffer the engine ever makes is counted.
  await page.addInitScript(() => {
    const live = new Set<WebGLBuffer>();
    const proto = WebGL2RenderingContext.prototype;
    const create = proto.createBuffer;
    const del = proto.deleteBuffer;
    proto.createBuffer = function (this: WebGL2RenderingContext) {
      const b = create.call(this);
      if (b !== null) live.add(b);
      return b;
    };
    proto.deleteBuffer = function (this: WebGL2RenderingContext, b: WebGLBuffer | null) {
      if (b !== null) live.delete(b);
      del.call(this, b);
    };
    window.__tvxLiveBuffers = () => live.size;
    const rejections: string[] = [];
    window.__tvxRejections = rejections;
    window.addEventListener('unhandledrejection', (e) => rejections.push(String(e.reason)));
  });
  await page.goto('/test/pages/scene.html');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
  return errors;
}

/**
 * Two volumes in one 3D pane: the distance-to-centre sphere (float32) and a uint8 label volume of
 * two concentric shells (intent `NIFTI_INTENT_LABEL`), both 48³ on an identity sform.
 */
async function setup(page: Page): Promise<{ volume: string; label: string; idle: number }> {
  return await page.evaluate(
    async ({ n }) => {
      const engine = window.__tvxEngine!;
      const nifti = (datatype: number, bitpix: number, fill: (d: number) => number) => {
        const bytes = bitpix / 8;
        const buf = new ArrayBuffer(352 + n * n * n * bytes);
        const dv = new DataView(buf);
        dv.setInt32(0, 348, true);
        dv.setInt16(40, 3, true);
        for (let a = 0; a < 3; a += 1) dv.setInt16(42 + a * 2, n, true);
        if (datatype === 2) dv.setInt16(68, 1002, true); // NIFTI_INTENT_LABEL
        dv.setInt16(70, datatype, true);
        dv.setInt16(72, bitpix, true);
        for (let i = 0; i < 8; i += 1) dv.setFloat32(76 + i * 4, 1, true);
        dv.setFloat32(108, 352, true);
        dv.setFloat32(112, 1, true);
        dv.setInt16(254, 1, true);
        dv.setFloat32(280, 1, true);
        dv.setFloat32(300, 1, true);
        dv.setFloat32(320, 1, true);
        for (const [i, ch] of [...'n+1'].entries()) dv.setUint8(344 + i, ch.charCodeAt(0));
        const c = (n - 1) / 2;
        for (let k = 0; k < n; k += 1)
          for (let j = 0; j < n; j += 1)
            for (let i = 0; i < n; i += 1) {
              const at = 352 + (i + n * (j + n * k)) * bytes;
              const v = fill(Math.hypot(i - c, j - c, k - c));
              if (datatype === 16) dv.setFloat32(at, v, true);
              else dv.setUint8(at, v);
            }
        return buf;
      };
      engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
      engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
      await engine.whenSettled();
      engine.renderNow();
      const idle = window.__tvxLiveBuffers!();
      const ds = await engine.addDataset({
        kind: 'bytes',
        name: 'sphere.nii',
        bytes: nifti(16, 32, (d) => d),
      });
      const volume = engine.addLayer({ datasetId: ds.id, kind: 'volume' }).id;
      const lds = await engine.addDataset({
        kind: 'bytes',
        name: 'shells.nii',
        bytes: nifti(2, 8, (d) => (d < 8 ? 1 : d < 16 ? 2 : 0)),
      });
      const label = engine.addLayer({ datasetId: lds.id, kind: 'volume' }).id;
      engine.updateLayer(volume, { showIn3D: false });
      engine.updateLayer(label, { showIn3D: false, visible: false });
      engine.resetView('view3d');
      const cam = engine.scene.view3d.camera;
      engine.setView('view3d', { camera: { ...cam, orthographic: true } });
      await engine.whenSettled();
      return { volume, label, idle };
    },
    { n: N }
  );
}

interface Measured {
  buffers: number;
  status: { pending: number; total: number; reduction?: number; refused?: string };
  expectedPx: number;
  marchingCubes: number;
  lastLayersEventPending: number | null;
  glError: number;
  lost: boolean;
  errors: string[];
  rejections: string[];
}

/** Settle, render, and read everything the assertions need. */
async function measure(page: Page, volume: string): Promise<Measured> {
  return await page.evaluate(async (id) => {
    const engine = window.__tvxEngine!;
    await engine.whenSettled();
    engine.renderNow();
    // A build that finished on the last frame is noticed on this one (`Iso3dLayerRuntime`).
    await engine.whenSettled();
    engine.renderNow();
    const gl = (document.querySelector('#gl') as HTMLCanvasElement).getContext('webgl2')!;
    const cam = engine.scene.view3d.camera;
    const halfH = Math.tan(((cam.fovYDeg * Math.PI) / 180) * 0.5) * cam.distance;
    return {
      buffers: window.__tvxLiveBuffers!(),
      status: engine.iso3dStatus(id),
      expectedPx: (2 * 12 * 768) / (2 * halfH),
      marchingCubes: (window.__tvxOps ?? []).filter((o) => o === 'marchingCubes').length,
      lastLayersEventPending:
        (window as unknown as { __lastPending?: number }).__lastPending ?? null,
      glError: gl.getError(),
      lost: gl.isContextLost(),
      errors: window.__tvxErrors ?? [],
      rejections: window.__tvxRejections ?? [],
    };
  }, volume);
}

function silhouetteWidth(row: Uint8Array): number {
  let first = -1;
  let last = -1;
  for (let x = 0; x < PANE; x += 1) {
    const o = x * 4;
    if ((row[o] ?? 0) > 40 || (row[o + 1] ?? 0) > 40 || (row[o + 2] ?? 0) > 40) {
      if (first < 0) first = x;
      last = x;
    }
  }
  return first < 0 ? 0 : last - first + 1;
}

function expectClean(m: Measured, errors: string[]): void {
  expect(errors, 'no uncaught exception').toEqual([]);
  expect(m.rejections, 'no unhandled rejection').toEqual([]);
  expect(m.errors, 'no engine error (a worker crash is one)').toEqual([]);
  expect(m.glError, 'gl.getError() is NO_ERROR').toBe(0);
  expect(m.lost, 'the context is alive').toBe(false);
}

test.setTimeout(120_000);

test('a 200-step iso drag through every extreme ends on the last level, clean and unleaked', async ({
  page,
}) => {
  const errors = await openScene(page);
  const { volume, label } = await setup(page);

  // The reference: one build at R, settled. Its buffer count is what one surface costs.
  await page.evaluate(
    ({ id, r }) => {
      const engine = window.__tvxEngine!;
      engine.on('layers', () => {
        (window as unknown as { __lastPending?: number }).__lastPending =
          engine.iso3dStatus(id).pending;
      });
      const spec: VolumeIso3d = {
        enabled: true,
        iso: r,
        color: [0.6, 0.3, 0.1, 1],
        opacity: 1,
        smooth: true,
        faceMode: 'both',
      };
      engine.updateLayer(id, { iso3d: spec });
    },
    { id: volume, r: R }
  );
  const one = await measure(page, volume);
  expectClean(one, errors);
  expect(one.status).toEqual({ pending: 0, total: 1 });
  const oneWidth = silhouetteWidth(await readCanvasRect(page, 0, PANE / 2, PANE, 1));
  const voxelPx = one.expectedPx / (2 * R);
  expect(Math.abs(oneWidth - one.expectedPx)).toBeLessThanOrEqual(voxelPx + 1);

  // The drag. `max` of the fixture is the corner distance, `hypot(23.5, 23.5, 23.5)` = 40.70.
  const ops = await page.evaluate(
    async ({ id, labelId, r }) => {
      const engine = window.__tvxEngine!;
      const before = (window.__tvxOps ?? []).filter((o) => o === 'marchingCubes').length;
      const specOf = (): VolumeIso3d =>
        (engine.scene.layers.find((l) => l.id === id) as VolumeLayer).iso3d!;
      const extremes = [
        -1,
        0,
        0.5,
        40.7,
        41,
        1e9,
        Number.MAX_VALUE,
        Infinity,
        -Infinity,
        NaN,
        -0,
        1e-38,
      ];
      const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
      for (let step = 0; step < 200; step += 1) {
        const iso =
          step % 17 === 0 ? extremes[(step / 17) % extremes.length]! : 2 + ((step * 7) % 37);
        engine.updateLayer(id, { iso3d: { ...specOf(), iso } });
        if (step === 40) engine.updateLayer(id, { iso3d: { ...specOf(), enabled: false } });
        if (step === 43) engine.updateLayer(id, { iso3d: { ...specOf(), enabled: true } });
        if (step === 60) engine.updateLayer(id, { iso3d: { ...specOf(), color: [0, 1, 0, 1] } });
        if (step === 61) engine.updateLayer(id, { iso3d: { ...specOf(), opacity: 0.4 } });
        if (step === 80) engine.updateLayer(id, { visible: false });
        if (step === 84) engine.updateLayer(id, { visible: true });
        if (step === 100) {
          engine.updateLayer(labelId, { visible: true });
          const ls = engine.scene.layers.find((l) => l.id === labelId) as VolumeLayer;
          const { defaultIso3d } = window.__tvxEngineModule!;
          const ds = engine.scene.datasets.get(ls.datasetId);
          if (ds?.kind === 'volume') engine.updateLayer(labelId, { iso3d: defaultIso3d(ds) });
        }
        if (step === 103) engine.updateLayer(labelId, { visibleLabels: Uint32Array.from([2]) });
        if (step === 106) engine.updateLayer(labelId, { visibleLabels: undefined });
        if (step === 110) engine.updateLayer(labelId, { visible: false });
        if (step === 150) engine.updateLayer(id, { iso3d: { ...specOf(), opacity: 1 } });
        if (step === 151)
          engine.updateLayer(id, { iso3d: { ...specOf(), color: [0.6, 0.3, 0.1, 1] } });
        await sleep(10);
      }
      // Release: the last level the user let go at.
      engine.updateLayer(id, { iso3d: { ...specOf(), iso: r } });
      return { before };
    },
    { id: volume, labelId: label, r: R }
  );

  const after = await measure(page, volume);
  expectClean(after, errors);
  expect(after.status, 'the progress row has nothing left to show').toEqual({
    pending: 0,
    total: 1,
  });
  expect(after.lastLayersEventPending, 'the last event the panel saw said "done"').toBe(0);
  const width = silhouetteWidth(await readCanvasRect(page, 0, PANE / 2, PANE, 1));
  expect(
    Math.abs(width - after.expectedPx),
    'the surface on screen is the LAST level'
  ).toBeLessThanOrEqual(voxelPx + 1);
  // A 48³ level builds in about a millisecond, so nearly every input gets its own build here; the
  // coalescing that matters is measured on T1 (`volume-iso3d-realdata.spec.ts`).
  console.log('marchingCubes during the drag', after.marchingCubes - ops.before);
  // No surface outlives being superseded: the volume ends owning what one build costs, and the
  // label volume (hidden again) owns its two regions' surfaces at most.
  console.log('live GL buffers (one build / after drag)', one.buffers, after.buffers);
  expect(after.buffers).toBeLessThanOrEqual(one.buffers + 2 * 3);
});

test('removing a volume mid-build frees its surfaces and leaves nothing pending', async ({
  page,
}) => {
  const errors = await openScene(page);
  const { volume, idle } = await setup(page);
  const before = await page.evaluate(async (id) => {
    const engine = window.__tvxEngine!;
    await engine.whenSettled();
    engine.renderNow();
    const withVolume = window.__tvxLiveBuffers!();
    for (let i = 0; i < 20; i += 1) {
      engine.updateLayer(id, {
        iso3d: {
          enabled: true,
          iso: 4 + i,
          color: [1, 1, 1, 1],
          opacity: 1,
          smooth: true,
          faceMode: 'both',
        },
      });
      engine.renderNow();
      await new Promise((res) => setTimeout(res, 5));
    }
    engine.removeLayer(id);
    return { withVolume };
  }, volume);
  const after = await measure(page, volume);
  expectClean(after, errors);
  expect(after.status).toEqual({ pending: 0, total: 0 });
  // The layer's surfaces are gone with it; only the datasets' own resources remain.
  console.log(
    'live GL buffers (idle / with volume / after removal)',
    idle,
    before.withVolume,
    after.buffers
  );
  expect(after.buffers).toBeLessThanOrEqual(before.withVolume);
});

test('a level with no surface (NaN, below min, above max) settles empty with nothing pending', async ({
  page,
}) => {
  const errors = await openScene(page);
  const { volume } = await setup(page);
  for (const iso of [Number.NaN, -1, 41, Infinity]) {
    await page.evaluate(
      ({ id, level }) => {
        window.__tvxEngine!.updateLayer(id, {
          iso3d: {
            enabled: true,
            iso: level,
            color: [1, 1, 1, 1],
            opacity: 1,
            smooth: true,
            faceMode: 'both',
          },
        });
      },
      { id: volume, level: iso }
    );
    const m = await measure(page, volume);
    expectClean(m, errors);
    expect(m.status, `iso ${iso}`).toEqual({ pending: 0, total: 1 });
    const width = silhouetteWidth(await readCanvasRect(page, 0, PANE / 2, PANE, 1));
    expect(width, `iso ${iso} draws nothing`).toBe(0);
  }
});

test('while the next level builds, the last finished one stays on screen', async ({ page }) => {
  const errors = await openScene(page);
  const { volume } = await setup(page);
  const spec: VolumeIso3d = {
    enabled: true,
    iso: R,
    color: [0.6, 0.3, 0.1, 1],
    opacity: 1,
    smooth: true,
    faceMode: 'both',
  };
  await page.evaluate(({ id, s }) => window.__tvxEngine!.updateLayer(id, { iso3d: s }), {
    id: volume,
    s: spec,
  });
  const settled = await measure(page, volume);
  expectClean(settled, errors);
  // Same task as the patch, so the worker cannot have answered yet: what is drawn is what the
  // runtime draws while a build is outstanding.
  const during = await page.evaluate(
    ({ id, s }) => {
      const engine = window.__tvxEngine!;
      engine.updateLayer(id, { iso3d: { ...s, iso: 6 } });
      engine.renderNow();
      const status = engine.iso3dStatus(id);
      const gl = (document.querySelector('#gl') as HTMLCanvasElement).getContext('webgl2')!;
      const row = new Uint8Array(768 * 4);
      gl.readPixels(0, 384, 768, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
      return { status, row: [...row] };
    },
    { id: volume, s: spec }
  );
  expect(during.status, 'the progress row shows the build').toEqual({ pending: 1, total: 1 });
  const width = silhouetteWidth(Uint8Array.from(during.row));
  const voxelPx = settled.expectedPx / (2 * R);
  expect(
    Math.abs(width - settled.expectedPx),
    'the R surface, not an empty pane'
  ).toBeLessThanOrEqual(voxelPx + 1);
  // And the new level replaces it once it lands: radius 6 is half the width.
  const after = await measure(page, volume);
  expectClean(after, errors);
  const landed = silhouetteWidth(await readCanvasRect(page, 0, PANE / 2, PANE, 1));
  expect(Math.abs(landed - settled.expectedPx / 2)).toBeLessThanOrEqual(voxelPx + 1);
});

/**
 * A level whose surface is too large to build (§6.3's triangle cap) — the CT the maintainer dragged
 * to −890 HU, where scanner noise is tens of millions of triangles and the worker used to trap with
 * `unreachable` and take the dataset with it (2026-12-11).
 *
 * The fixture is a sphere inside noise: the sample is the distance to the centre out to 40 voxels,
 * and `40 + noise(0..100)` beyond, so level `R` is the same clean sphere as above and level 90
 * crosses nearly every cell outside it, ~4 M of them on a 160³ grid — well past 2^24 triangles.
 *
 * Since 2026-12-12 the volume's own Surface builds that level over a block-averaged grid instead
 * of refusing it (`volume-iso3d-reduce.spec.ts` asserts the reduced geometry); a standalone `iso`
 * layer at the same level is still refused, once, and the dataset lives on.
 */
test('a level past the triangle cap is built coarser for the Surface, refused once for an iso layer, and the dataset lives on', async ({
  page,
}) => {
  const errors = await openScene(page);
  const n = 160;
  const volume = await page.evaluate(async (n) => {
    const engine = window.__tvxEngine!;
    const buf = new ArrayBuffer(352 + n * n * n * 4);
    const dv = new DataView(buf);
    dv.setInt32(0, 348, true);
    dv.setInt16(40, 3, true);
    for (let a = 0; a < 3; a += 1) dv.setInt16(42 + a * 2, n, true);
    dv.setInt16(70, 16, true);
    dv.setInt16(72, 32, true);
    for (let i = 0; i < 8; i += 1) dv.setFloat32(76 + i * 4, 1, true);
    dv.setFloat32(108, 352, true);
    dv.setFloat32(112, 1, true);
    dv.setInt16(254, 1, true);
    dv.setFloat32(280, 1, true);
    dv.setFloat32(300, 1, true);
    dv.setFloat32(320, 1, true);
    for (const [i, ch] of [...'n+1'].entries()) dv.setUint8(344 + i, ch.charCodeAt(0));
    const c = (n - 1) / 2;
    let x = 0x2545f491;
    const f = new Float32Array(buf, 352);
    for (let k = 0; k < n; k += 1)
      for (let j = 0; j < n; j += 1)
        for (let i = 0; i < n; i += 1) {
          x ^= x << 13;
          x ^= x >>> 17;
          x ^= x << 5;
          const d = Math.hypot(i - c, j - c, k - c);
          f[i + n * (j + n * k)] = d < 40 ? d : 40 + ((x >>> 0) % 100);
        }
    engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
    engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
    const ds = await engine.addDataset({ kind: 'bytes', name: 'noise.nii', bytes: buf });
    const id = engine.addLayer({ datasetId: ds.id, kind: 'volume' }).id;
    engine.updateLayer(id, { showIn3D: false });
    engine.resetView('view3d');
    const cam = engine.scene.view3d.camera;
    engine.setView('view3d', { camera: { ...cam, orthographic: true } });
    return id;
  }, n);
  const level = (iso: number) =>
    page.evaluate(
      ({ id, iso }) =>
        window.__tvxEngine!.updateLayer(id, {
          iso3d: {
            enabled: true,
            iso,
            color: [0.6, 0.3, 0.1, 1],
            opacity: 1,
            smooth: true,
            faceMode: 'both',
          },
        }),
      { id: volume, iso }
    );

  await level(R);
  const sphere = await measure(page, volume);
  expectClean(sphere, errors);
  const voxelPx = sphere.expectedPx / (2 * R);
  const width = () => readCanvasRect(page, 0, PANE / 2, PANE, 1).then(silhouetteWidth);
  expect(Math.abs((await width()) - sphere.expectedPx)).toBeLessThanOrEqual(voxelPx + 1);

  await level(90);
  const reduced = await measure(page, volume);
  expectClean(reduced, errors);
  expect(reduced.status.pending, 'the progress row clears').toBe(0);
  expect(reduced.status.reduction, 'built over a coarser grid').toBeGreaterThanOrEqual(2);
  expect(reduced.status.refused).toBeUndefined();
  expect(await width(), 'a surface is on screen').toBeGreaterThan(0);

  // A standalone isosurface layer is not coarsened: the same level is refused, once, in words.
  await page.evaluate((id) => {
    const engine = window.__tvxEngine!;
    const ds = engine.scene.layers.find((l) => l.id === id)!.datasetId;
    engine.addLayer({ datasetId: ds, kind: 'iso', iso: 90, color: [0, 1, 0, 1] } as never);
  }, volume);
  const refused = await measure(page, volume);
  expect(errors, 'no uncaught exception').toEqual([]);
  expect(refused.rejections).toEqual([]);
  expect(refused.lost).toBe(false);
  expect(refused.errors, 'one error, saying why, and not "the loader crashed"').toHaveLength(1);
  expect(refused.errors[0]).toMatch(/: .*more than 16777216 triangles/);

  // The worker is alive: the next level builds at full resolution, and nothing is reported twice.
  await level(R / 2);
  const after = await measure(page, volume);
  expectClean({ ...after, errors: [] }, errors);
  expect(after.errors).toHaveLength(1);
  expect(after.status).toEqual({ pending: 0, total: 1 });
  expect(Math.abs((await width()) - sphere.expectedPx / 2)).toBeLessThanOrEqual(voxelPx + 1);
});
