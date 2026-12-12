/**
 * One CT, one layer (§4.4, §8, 2026-12-12): a brain window in the slices, a translucent bone render
 * and a metal surface in 3D, all on the same layer — and changing the render's look leaves every
 * slice pixel where it was, because the render has its own window (`raycast.scale`).
 *
 * The real engine in the hidden window over `ct_shafts.nii.gz`: HU with soft tissue near 40, shaft
 * bodies near 240 and contacts near 3000 (`scripts/gen-fixtures.py`), and no air — the cropped-CT
 * case whose HU presets used to vanish. Every control is pressed the way a user presses it; the
 * evidence is `readPixels` over each pane's rectangle, compared byte for byte. What the raycast pixels
 * mean is asserted analytically in `packages/engine`'s `volume-raycast.spec.ts`.
 */

import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { APP_ROOT, launchApp, packagedUnavailable } from './fixtures';
import type { LaunchTarget } from './fixtures';

const CT = resolve(APP_ROOT, '../../testdata/ct_shafts.nii.gz');
const SLICES = ['axial', 'coronal', 'sagittal'] as const;

/** Each pane's pixels, straight off the drawing buffer after a settled frame. */
async function panePixels(page: Page, ids: readonly string[]): Promise<Record<string, number[]>> {
  return page.evaluate(async (views) => {
    const engine = window.__tetravox!.engine!;
    await engine.whenSettled();
    const canvas = document.querySelector('canvas')!;
    const gl = canvas.getContext('webgl2')!;
    engine.renderNow();
    const box = canvas.getBoundingClientRect();
    const s = canvas.width / box.width;
    const out: Record<string, number[]> = {};
    for (const id of views) {
      const r = document.querySelector(`[data-testid="view-cell-${id}"]`)!.getBoundingClientRect();
      // Inset by 2 px so a pane border never decides the comparison.
      const x = Math.ceil((r.left - box.left) * s) + 2;
      const w = Math.floor(r.width * s) - 4;
      const h = Math.floor(r.height * s) - 4;
      const y = canvas.height - Math.floor((r.bottom - box.top) * s) + 2;
      const px = new Uint8Array(w * h * 4);
      gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      out[id] = [...px];
    }
    return out;
  }, ids);
}

async function layer(page: Page, id: string): Promise<Record<string, unknown>> {
  return page.evaluate(
    (layerId) =>
      JSON.parse(
        JSON.stringify(window.__tetravox!.store.getState().layers.find((l) => l.id === layerId))
      ) as Record<string, unknown>,
    id
  );
}

test('a brain window in the slices, a bone render and a metal surface on one CT layer', async () => {
  const target = test.info().project.name as LaunchTarget;
  const unavailable = target === 'packaged' ? packagedUnavailable() : null;
  test.skip(unavailable !== null, unavailable ?? '');
  test.setTimeout(180_000);
  const app = await launchApp(target, { search: 'engine=real', args: [CT] });
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.waitForFunction(
      () => (window.__tetravox?.store.getState().layers.length ?? 0) === 1,
      undefined,
      { timeout: 60_000 }
    );
    const id = await page.evaluate(() => window.__tetravox!.store.getState().layers[0]!.id);
    await page.getByTestId('layout-2x2').click();
    await page.click(`[data-testid="layer-name-${id}"]`);

    // Window: the brain preset, from the one menu, on a CT with no air.
    await page.getByTestId(`volume-histogram-${id}-presets`).selectOption('ct-brain');
    // 3D: a metal surface at 2000 HU, and a translucent render with the Bone look.
    await page.getByTestId(`volume-iso3d-toggle-${id}`).click();
    const level = page.getByTestId(`volume-iso3d-level-${id}`);
    // A range input takes only values on its step grid: the one nearest 2000.
    const min = Number(await level.getAttribute('min'));
    const step = Number(await level.getAttribute('step'));
    await level.fill(String(min + Math.round((2000 - min) / step) * step));
    await page.getByTestId(`volume-raycast-toggle-${id}`).click();
    await page.getByTestId(`volume-raycast-${id}`).selectOption('composite');
    await page.getByTestId(`volume-raycast-look-${id}`).selectOption('bone');

    const state = await layer(page, id);
    expect(state['scale']).toEqual({ kind: 'linear', lo: 0, hi: 80 });
    expect(state['raycast']).toEqual({
      mode: 'composite',
      scale: { kind: 'linear', lo: 150, hi: 1500 },
      opacity: { lo: 200, hi: 1000, max: 0.2 },
    });
    const iso3d = state['iso3d'] as { enabled: boolean; iso: number };
    expect(iso3d.enabled).toBe(true);
    expect(Math.abs(iso3d.iso - 2000)).toBeLessThanOrEqual(step);

    const bone = await panePixels(page, [...SLICES, 'view3d']);
    await page.getByTestId(`volume-raycast-look-${id}`).selectOption('skin');
    expect(((await layer(page, id))['raycast'] as { scale: unknown }).scale).toEqual({
      kind: 'linear',
      lo: -300,
      hi: 300,
    });
    const skin = await panePixels(page, [...SLICES, 'view3d']);

    for (const view of SLICES) {
      expect(bone[view]!.length, view).toBeGreaterThan(0);
      // Not a blank pane: the brain window draws the tissue in more than one grey.
      expect(new Set(bone[view]!.filter((_, i) => i % 4 === 0)).size, view).toBeGreaterThan(2);
      expect(skin[view], `${view}: the slice did not change with the render look`).toEqual(
        bone[view]
      );
    }
    // ...while the look did change the 3D picture.
    const changed = bone['view3d']!.filter((v, i) => v !== skin['view3d']![i]).length;
    expect(changed, 'the 3D pane changed with the look').toBeGreaterThan(1000);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
