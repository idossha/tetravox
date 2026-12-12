/**
 * §7.3.1's raycast on real volumes (2026-12-12) — AGENTS rule 2's real-data half. Skips, never
 * fails, when its variable is unset.
 *
 * * `m2m_ernie/T1.nii.gz` (`TETRAVOX_TESTDATA`) — float32 with a max of exactly 65535.0: a MIP
 *   under the default window must paint a large part of the pane, only in the `gray` LUT's greys
 *   (r = g = b: no label palette, no stray colour), and saturate where the head is brighter than the
 *   window's top; a composite under the default ramp likewise paints greys. The timing test prints
 *   §9.1's orbit measurement (empty, MIP, composite) at a 1536² pane (a 768 px pane at DPR 2) on the
 *   ANGLE leg.
 * * `TETRAVOX_CT_TESTDATA` — one CT NIfTI. Patient-derived on the reference machine, so nothing is
 *   pinned about it beyond what holds on any CT: bone is the brightest thing in a CT, so a MIP over
 *   a bone window paints, and paints greys only.
 *
 * ```sh
 * export TETRAVOX_TESTDATA=/Users/idohaber/datasets/000/derivatives/SimNIBS/sub-ernie
 * export TETRAVOX_CT_TESTDATA=/path/to/a/ct.nii.gz
 * ```
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const ROOT = process.env.TETRAVOX_TESTDATA ?? '';
const CT = process.env.TETRAVOX_CT_TESTDATA ?? '';

interface Painted {
  painted: number;
  nonGrey: number;
  brightest: number;
  total: number;
  errors: string[];
}

async function mip(page: Page, url: string, patch: object, pane = 512): Promise<Painted> {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto('/test/pages/scene.html');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
  const r = await page.evaluate(
    async ([u, p, size]) => {
      const engine = window.__tvxEngine!;
      const canvas = document.querySelector('canvas')!;
      canvas.width = size as number;
      canvas.height = size as number;
      const ds = await engine.addDataset({ kind: 'path', path: u as string });
      const layer = engine.addLayer({ datasetId: ds.id, kind: 'volume' });
      engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
      engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
      // Black, so a translucent composite pixel is still r = g = b.
      engine.setTheme({ background: [0, 0, 0, 1] });
      engine.updateLayer(layer.id, { showIn3D: false, ...(p as object) } as never);
      engine.resetView('view3d');
      await engine.whenSettled();
      engine.renderNow();
      const gl = canvas.getContext('webgl2')!;
      const n = (size as number) ** 2;
      const px = new Uint8Array(n * 4);
      gl.readPixels(0, 0, size as number, size as number, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const bg = engine.scene.background.map((c) => Math.round(c * 255));
      let painted = 0;
      let nonGrey = 0;
      let brightest = 0;
      for (let i = 0; i < n; i += 1) {
        const [r0, g0, b0] = [px[i * 4]!, px[i * 4 + 1]!, px[i * 4 + 2]!];
        if (r0 === bg[0] && g0 === bg[1] && b0 === bg[2]) continue;
        painted += 1;
        if (r0 !== g0 || g0 !== b0) nonGrey += 1;
        brightest = Math.max(brightest, r0);
      }
      return { painted, nonGrey, brightest, total: n, errors: window.__tvxErrors ?? [] };
    },
    [url, patch, pane] as const
  );
  expect(pageErrors).toEqual([]);
  return r;
}

test.describe('T1', () => {
  test.skip(ROOT === '', 'TETRAVOX_TESTDATA is unset');
  const T1 = `/@fs${ROOT}/m2m_ernie/T1.nii.gz`;

  test('a MIP of the T1 paints the head in greys and saturates above the window', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const r = await mip(page, T1, { raycast: { mode: 'mip' } });
    expect(r.errors).toEqual([]);
    expect(r.painted / r.total, 'the head covers a real part of the pane').toBeGreaterThan(0.2);
    // The orientation badge is the only non-LUT thing left with chrome off, and it is tiny.
    expect(r.nonGrey / r.total).toBeLessThan(0.005);
    expect(r.brightest, 'voxels above the window top saturate').toBe(255);
  });

  test('a composite of the T1 with the default ramp paints the head in greys', async ({ page }) => {
    test.setTimeout(120_000);
    const r = await mip(page, T1, { raycast: { mode: 'composite' } });
    expect(r.errors).toEqual([]);
    // The default ramp starts a quarter of the way up the window, so less of the pane than a MIP.
    expect(r.painted / r.total).toBeGreaterThan(0.1);
    expect(r.nonGrey / r.total).toBeLessThan(0.005);
  });

  test('§9.1 measurement: orbit frame time at 1536² with and without a raycast @angle', async ({
    page,
  }, info) => {
    test.skip(info.project.name !== 'chromium-angle', 'a frame time is only meaningful on a GPU');
    test.setTimeout(180_000);
    await mip(page, T1, {}, 1536);
    const ms = await page.evaluate(async () => {
      const engine = window.__tvxEngine!;
      const gl = document.querySelector('canvas')!.getContext('webgl2')!;
      const one = new Uint8Array(4);
      const orbit = (): number[] => {
        const times: number[] = [];
        const cam = engine.scene.view3d.camera;
        for (let i = 0; i < 40; i += 1) {
          const a = (i / 40) * Math.PI;
          const rotation = [0, Math.sin(a / 2), 0, Math.cos(a / 2)] as [
            number,
            number,
            number,
            number,
          ];
          engine.setView('view3d', { camera: { ...cam, rotation } });
          const t0 = performance.now();
          engine.renderNow();
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
          times.push(performance.now() - t0);
        }
        return times.slice(5).sort((x, y) => x - y);
      };
      const layer = engine.scene.layers[0]!;
      const base = orbit();
      engine.updateLayer(layer.id, { raycast: { mode: 'mip' } } as never);
      await engine.whenSettled();
      const withMip = orbit();
      engine.updateLayer(layer.id, { raycast: { mode: 'composite' } } as never);
      await engine.whenSettled();
      const withComposite = orbit();
      const med = (t: number[]): number => t[Math.floor(t.length / 2)]!;
      const ds = engine.scene.datasets.get(layer.datasetId)!;
      return {
        renderer: engine.caps.renderer,
        dims: 'dims' in ds ? ds.dims : null,
        baseMedianMs: med(base),
        mipMedianMs: med(withMip),
        mipMaxMs: withMip[withMip.length - 1],
        compositeMedianMs: med(withComposite),
        compositeMaxMs: withComposite[withComposite.length - 1],
      };
    });
    console.log(`raycast orbit timing: ${JSON.stringify(ms)}`);
    expect(ms.mipMedianMs).toBeGreaterThan(0);
  });
});

test.describe('CT', () => {
  test.skip(CT === '', 'TETRAVOX_CT_TESTDATA is unset');

  test('a MIP over a bone window paints, in greys only', async ({ page }) => {
    test.setTimeout(120_000);
    const r = await mip(page, `/@fs${CT}`, {
      raycast: { mode: 'mip' },
      scale: { kind: 'linear', lo: -600, hi: 2200 },
    });
    expect(r.errors).toEqual([]);
    expect(r.painted / r.total).toBeGreaterThan(0.05);
    expect(r.nonGrey / r.total).toBeLessThan(0.005);
  });
});
