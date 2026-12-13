/**
 * §4.4's Surface on a level past §6.3's triangle cap (2026-12-12): built over a block-averaged grid,
 * never refused.
 *
 * The fixture is built in the page and its numbers come from its construction, not from a run:
 *
 * * a 128³ float32 NIfTI, 1 mm, identity sform: a ball of radius `R` voxels at 0.5 inside a
 *   background checkerboard of 0.5 and 100.5 (`0.5 + 100 · ((i + j + k) mod 2)`; the half keeps the
 *   volume from reading as a label volume, whose regions are a different op);
 * * at level 40, every background cell has corners on both sides, and each of its six Freudenthal
 *   tets has corners alternating along its `0 ⊂ a ⊂ b ⊂ 7` chain — two on each side, two
 *   triangles — so the full grid is ~12 triangles × 127³ cells ≈ 24 M, past 2²⁴;
 * * averaged over 2×2×2 blocks the checkerboard is exactly 50.5 (four of each), above 40
 *   everywhere, so the 2× surface is the ball's boundary alone: a sphere, `2R / mmPerPx` px wide under
 *   an orthographic camera, to within one reduced voxel (2 mm) of screen extent plus a pixel.
 *
 * No golden: what is new is which grid the geometry comes from, and the picture is an existing
 * iso draw (`volume-iso3d.spec.ts` holds its golden).
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readCanvasRect } from '../helpers/pixels';
import type { VolumeIso3d } from '../../src/scene/types';

const PANE = 768;
const N = 128;
const R = 30;

async function setup(page: Page): Promise<string> {
  await page.goto('/test/pages/scene.html');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
  return await page.evaluate(
    async ({ n, r }) => {
      const engine = window.__tvxEngine!;
      const buf = new ArrayBuffer(352 + n * n * n * 4);
      const dv = new DataView(buf);
      dv.setInt32(0, 348, true);
      dv.setInt16(40, 3, true);
      for (let a = 0; a < 3; a += 1) dv.setInt16(42 + a * 2, n, true);
      dv.setInt16(70, 16, true); // float32
      dv.setInt16(72, 32, true);
      for (let i = 0; i < 8; i += 1) dv.setFloat32(76 + i * 4, 1, true);
      dv.setFloat32(108, 352, true);
      dv.setFloat32(112, 1, true);
      dv.setInt16(254, 1, true);
      dv.setFloat32(280, 1, true);
      dv.setFloat32(300, 1, true);
      dv.setFloat32(320, 1, true);
      for (const [i, ch] of [...'n+1'].entries()) dv.setUint8(344 + i, ch.charCodeAt(0));
      const samples = new Float32Array(buf, 352);
      const c = (n - 1) / 2;
      for (let k = 0; k < n; k += 1)
        for (let j = 0; j < n; j += 1)
          for (let i = 0; i < n; i += 1) {
            const inBall = Math.hypot(i - c, j - c, k - c) < r;
            samples[i + n * (j + n * k)] = inBall ? 0.5 : 0.5 + 100 * ((i + j + k) % 2);
          }
      engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
      engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
      const ds = await engine.addDataset({ kind: 'bytes', name: 'checker.nii', bytes: buf });
      const id = engine.addLayer({ datasetId: ds.id, kind: 'volume' }).id;
      engine.updateLayer(id, { showIn3D: false });
      engine.resetView('view3d');
      const cam = engine.scene.view3d.camera;
      engine.setView('view3d', { camera: { ...cam, orthographic: true } });
      await engine.whenSettled();
      return id;
    },
    { n: N, r: R }
  );
}

/** Set the level, settle, and read what the assertions need. */
async function at(page: Page, id: string, iso: number) {
  return await page.evaluate(
    async ({ id, iso }) => {
      const engine = window.__tvxEngine!;
      const spec: VolumeIso3d = {
        enabled: true,
        iso,
        color: [0.6, 0.3, 0.1, 1],
        opacity: 1,
        smooth: true,
        faceMode: 'both',
      };
      engine.updateLayer(id, { iso3d: spec });
      await engine.whenSettled();
      engine.renderNow();
      await engine.whenSettled();
      engine.renderNow();
      const cam = engine.scene.view3d.camera;
      const halfH = Math.tan(((cam.fovYDeg * Math.PI) / 180) * 0.5) * cam.distance;
      return {
        status: engine.iso3dStatus(id),
        mmPerPx: (2 * halfH) / 768,
        errors: [...(window.__tvxErrors ?? [])],
      };
    },
    { id, iso }
  );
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

test.setTimeout(120_000);

test('a level whose full surface passes the cap is drawn from a 2× grid, and no error is raised', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  const id = await setup(page);
  const m = await at(page, id, 40);
  expect(m.errors, 'no refusal reported').toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(m.status).toEqual({ pending: 0, total: 1, reduction: 2 });

  const expectedPx = (2 * R) / m.mmPerPx;
  const reducedVoxelPx = 2 / m.mmPerPx;
  const width = silhouetteWidth(await readCanvasRect(page, 0, PANE / 2, PANE, 1));
  expect(Math.abs(width - expectedPx), `width ${width} vs ${expectedPx}`).toBeLessThanOrEqual(
    reducedVoxelPx + 1
  );
  // Nothing of the background checkerboard: the pane's top row is empty.
  expect(silhouetteWidth(await readCanvasRect(page, 0, 2, PANE, 1))).toBe(0);
});

test('a drag through levels past the cap always shows a surface and reports nothing', async ({
  page,
}) => {
  const id = await setup(page);
  for (const iso of [40, 20, 45, 10, 40]) {
    const m = await at(page, id, iso);
    expect(m.errors, `iso ${iso}`).toEqual([]);
    expect(m.status.pending, `iso ${iso}`).toBe(0);
    expect(m.status.refused, `iso ${iso}`).toBeUndefined();
    expect(m.status.reduction, `iso ${iso}`).toBe(2);
    const width = silhouetteWidth(await readCanvasRect(page, 0, PANE / 2, PANE, 1));
    expect(width, `iso ${iso}: something is drawn`).toBeGreaterThan(0);
  }
});
