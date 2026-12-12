/**
 * §7.3's thick slab on ernie's `T1.nii.gz`: an axial MIP and MinIP pixel is `LUT(max | min of the
 * voxels along the normal)`, with those voxels read by `Engine.probe` from the UI thread's retained
 * array — not from the texture the fragment sampled. Nearest sampling makes each tap's voxel the
 * probe's voxel. The synthetic half (`slice-slab.spec.ts`) has the exact values on every ladder row;
 * this half is what says the projection holds on a real head, on the R16 path T1 takes on a GPU.
 *
 * Gated on `TETRAVOX_TESTDATA`:
 *   export TETRAVOX_TESTDATA=/Users/idohaber/datasets/000/derivatives/SimNIBS/sub-ernie
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readCanvasPixels } from '../helpers/pixels';

type Vec3 = [number, number, number];

const ROOT = process.env.TETRAVOX_TESTDATA ?? '';
const T1 = 'm2m_ernie/T1.nii.gz';
const PANE = 768;
const MM_PER_PX = 0.37;
const THICKNESS = 4;
const LO = 0;
const HI = 1200;

test.skip(ROOT === '', 'TETRAVOX_TESTDATA is unset');

const clamp01 = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t);
const grey = (v: number): number =>
  Math.round((255 * (Math.min(255, Math.floor(clamp01((v - LO) / (HI - LO)) * 256)) + 0.5)) / 256);

interface Opened {
  layerId: string;
  cursor: Vec3;
  /** World mm per voxel along +z: 1 / |M⁻¹ (0, 0, 1)|. */
  voxelMm: number;
}

async function openT1(page: Page, norm16: boolean): Promise<Opened> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`/test/pages/scene.html${norm16 ? '' : '?norm16=0'}`);
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
  const r = await page.evaluate(
    async ([url, mmPerPx, lo, hi]) => {
      const engine = window.__tvxEngine!;
      const ds = await engine.addDataset({ kind: 'path', path: url as string });
      const layer = engine.addLayer({ datasetId: ds.id, kind: 'volume' });
      engine.setLayout({ kind: '1x1', cells: ['axial'] });
      // A quarter voxel off a slice boundary, as `slice-clear-background-realdata.spec.ts` does.
      const c = engine.scene.cursor;
      engine.setCursor([c[0], c[1], c[2] + 0.25]);
      engine.setView('axial', { camera: { center: [0, 0], mmPerPx: mmPerPx as number } });
      engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
      engine.updateLayer(layer.id, {
        interpolation: 'nearest',
        colormap: 'gray',
        clearBackground: { enabled: false },
        scale: { kind: 'linear', lo: lo as number, hi: hi as number },
      });
      await engine.whenSettled();
      const inv = 'inverseAffine' in ds ? ds.inverseAffine : new Float32Array(16);
      return {
        layerId: layer.id,
        cursor: [...engine.scene.cursor] as [number, number, number],
        voxelMm: 1 / Math.hypot(inv[8]!, inv[9]!, inv[10]!),
        errors: window.__tvxErrors ?? [],
      };
    },
    [`/@fs${ROOT}/${T1}`, MM_PER_PX, LO, HI] as const
  );
  expect(errors).toEqual([]);
  expect(r.errors).toEqual([]);
  return r;
}

for (const norm16 of [true, false]) {
  test(`@angle T1.nii.gz: axial MIP and MinIP are the max and min of the voxels along the normal (norm16 ${norm16})`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const t1 = await openT1(page, norm16);
    // §7.3's taps: the outer two at ±T/2, no further apart than one voxel along the normal.
    const n = Math.ceil(THICKNESS / t1.voxelMm - 1e-6) + 1;
    const offsets = Array.from({ length: n }, (_, i) => (i - (n - 1) / 2) * (THICKNESS / (n - 1)));

    const pts: [number, number][] = [];
    for (let y = 40; y < PANE - 40; y += 19)
      for (let x = 40; x < PANE - 40; x += 19) pts.push([x, y]);
    const world = ([x, y]: [number, number]): Vec3 => [
      t1.cursor[0] + (x + 0.5 - PANE / 2) * MM_PER_PX,
      t1.cursor[1] + (PANE - 1 - y + 0.5 - PANE / 2) * MM_PER_PX,
      t1.cursor[2],
    ];
    const taps = await page.evaluate(
      ([ws, offs]) =>
        (ws as Vec3[]).map((w) =>
          (offs as number[]).map((s) => {
            const row = window.__tvxEngine!.probe([w[0], w[1], w[2] + s]).rows[0];
            return typeof row?.value === 'number' ? row.value : null;
          })
        ),
      [pts.map(world), offsets] as const
    );

    for (const mode of ['max', 'min'] as const) {
      await page.evaluate(
        async ([id, m, t]) => {
          const engine = window.__tvxEngine!;
          engine.updateLayer(id as string, {
            slab: { mode: m as 'max', thicknessMm: t as number },
          });
          await engine.whenSettled();
        },
        [t1.layerId, mode, THICKNESS] as const
      );
      const px = await readCanvasPixels(page, pts);
      let checked = 0;
      let matched = 0;
      let differsFromCentre = 0;
      taps.forEach((vals, i) => {
        if (vals.some((v) => v === null)) return; // a tap outside the volume: skipped by the shader
        const vs = vals as number[];
        const want = mode === 'max' ? Math.max(...vs) : Math.min(...vs);
        const p = px[i]!;
        checked += 1;
        // One grey of slack for the R16 code and a tap that lands on a voxel face.
        if (p[0] === p[1] && p[1] === p[2] && Math.abs(p[0] - grey(want)) <= 1) matched += 1;
        if (grey(want) !== grey(vs[(n - 1) >> 1]!)) differsFromCentre += 1;
      });
      expect(checked, 'pixels inside the head').toBeGreaterThan(800);
      expect(differsFromCentre, 'pixels where the slab is not the plain slice').toBeGreaterThan(
        100
      );
      expect(matched / checked, `${mode}: ${matched} of ${checked} pixels`).toBeGreaterThanOrEqual(
        0.98
      );
    }
  });
}
