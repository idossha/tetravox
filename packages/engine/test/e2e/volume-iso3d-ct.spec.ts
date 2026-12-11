/**
 * §4.4's `iso3d` on a real CT, across its whole range (2026-12-11) — the maintainer's crash: a CT
 * dragged to −890 HU trapped the dataset worker (`RuntimeError: unreachable`, Rust's
 * `capacity_overflow` growing the triangle soup past wasm32's 2 GiB `isize::MAX`), the toast said
 * "The loader crashed", and the progress row stayed at "building 0%".
 *
 * **Skipped, never failed, when `TETRAVOX_CT_TESTDATA` is unset.** It names one CT NIfTI. The
 * reference machine's is patient-derived and stays out of the repository, so nothing here pins a
 * number about it: the assertions are properties that hold on any CT — no crash, every refusal is a
 * reported, recoverable `TENSOR` error, nothing stays pending, and the dataset still builds
 * afterwards. Timings and heap are printed. The synthetic half (a noise volume past the cap) is
 * `volume-iso3d-stress.spec.ts`.
 *
 * ANGLE only: SwiftShader drawing a 12 M-triangle surface every frame measures the rasteriser.
 *
 * ```sh
 * export TETRAVOX_CT_TESTDATA=/path/to/a/ct.nii.gz
 * ```
 */

import { expect, test } from '@playwright/test';

const CT = process.env.TETRAVOX_CT_TESTDATA ?? '';

test.skip(CT === '', 'TETRAVOX_CT_TESTDATA is unset');

test('CT: a drag across the whole range never crashes, and refusals are answers @angle', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chromium-angle', 'timing a 12 M-triangle surface needs a GPU');
  test.setTimeout(300_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto('/test/pages/scene.html');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);

  const out = await page.evaluate(async (url) => {
    const engine = window.__tvxEngine!;
    const ds = await engine.addDataset({ kind: 'path', path: url });
    if (ds.kind !== 'volume') throw new Error('not a volume');
    const layer = engine.addLayer({ datasetId: ds.id, kind: 'volume' });
    const { defaultIso3d } = window.__tvxEngineModule!;
    const base = { ...defaultIso3d(ds), iso: -400 };
    engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
    engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
    engine.updateLayer(layer.id, { showIn3D: false });
    engine.resetView('view3d');
    const settle = async (): Promise<void> => {
      await engine.whenSettled();
      engine.renderNow();
      await engine.whenSettled();
      engine.renderNow();
    };
    const heap: number[] = [];
    const level = async (iso: number): Promise<number> => {
      const t0 = performance.now();
      engine.updateLayer(layer.id, { iso3d: { ...base, iso } });
      await settle();
      heap.push(engine.heapBytes(ds.id) ?? -1);
      return Math.round(performance.now() - t0);
    };
    // One change at a time, settled: skin, bone, the field-of-view edge, and the worst level (air).
    const single: Record<string, number> = {};
    for (const iso of [-400, 300, 1000, -3000, -990, -400]) single[String(iso)] = await level(iso);
    const refusedSingle = (window.__tvxErrors ?? []).length;

    // The drag: min to max in 90 input events, 33 ms apart, then rest at the worst level.
    const lo = ds.stats.min;
    const hi = ds.stats.max;
    const steps = 90;
    for (let i = 0; i < steps; i += 1) {
      engine.updateLayer(layer.id, { iso3d: { ...base, iso: lo + ((hi - lo) * i) / (steps - 1) } });
      engine.renderNow();
      await new Promise((res) => setTimeout(res, 33));
    }
    engine.updateLayer(layer.id, { iso3d: { ...base, iso: -990 } });
    const release = performance.now();
    await settle();
    const releaseMs = Math.round(performance.now() - release);
    const atWorst = engine.iso3dStatus(layer.id);
    // And back to a level that builds: the worker is still the dataset's.
    const back = await level(-400);
    return {
      range: [lo, hi],
      single,
      refusedSingle,
      releaseToSettledMs: releaseMs,
      atWorst,
      back,
      status: engine.iso3dStatus(layer.id),
      heapMB: heap.map((b) => Math.round(b / 2 ** 20)),
      errors: window.__tvxErrors ?? [],
    };
  }, `/@fs${CT}`);
  console.log('CT iso', JSON.stringify(out));

  expect(pageErrors).toEqual([]);
  // Every error is a refusal the user can act on — never the worker dying (`panic` / `oom`).
  for (const e of out.errors) expect(e).toMatch(/^TENSOR: .*triangles/);
  expect(out.refusedSingle, 'the worst level is refused, in words').toBeGreaterThanOrEqual(1);
  expect(out.atWorst, 'resting on a refused level leaves nothing pending').toEqual({
    pending: 0,
    total: 1,
  });
  expect(out.status).toEqual({ pending: 0, total: 1 });
  expect(Math.min(...out.heapMB), 'the worker answered every settle').toBeGreaterThan(0);
});
