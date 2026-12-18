/**
 * A click on the volume render moves the cursor to what the user sees (§7.3.1, §7.5, 2026-12-12).
 *
 * The real engine in the hidden window over `ct_shafts.nii.gz`. The point the click must reach is
 * contact B01, whose centre is the fixture's authored entry `(6, −6, −10)` and whose nibabel-read
 * peak is `testdata/manifest.json`'s `snap-b1` case. The 3D camera looks straight down (`S`,
 * orthographic), so the click's ray is vertical through B01: MIP's maximum is the contact's centre
 * (3000 HU over 40 HU tissue; the neighbouring B02 is 1 mm off the ray, ≤ 1000 HU there). The
 * Translucent "Metal" look is opaque from 2000 HU, which the contact's Gaussian (σ 0.85 mm) reaches
 * 0.62 mm from its centre, so that pick is on the contact's upper surface. Tolerances: z within one
 * 0.8 mm voxel; x and y within one 3D-pane pixel, the click's own quantum.
 *
 * Also pinned: the Surface switch builds next to a volume render, and a click on that surface still
 * moves the cursor. What the raycast pick computes is asserted analytically in `packages/engine`'s
 * `volume-raycast-pick.spec.ts`.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { APP_ROOT, launchApp, packagedUnavailable } from './fixtures';
import type { LaunchTarget } from './fixtures';

const CT = resolve(APP_ROOT, '../../testdata/ct_shafts.nii.gz');
const MANIFEST = JSON.parse(
  readFileSync(resolve(APP_ROOT, '../../testdata/manifest.json'), 'utf8')
) as { voxelBox: { cases: { name: string; expectedContact?: { world: number[] } }[] } };
const B01 = MANIFEST.voxelBox.cases.find((c) => c.name === 'snap-b1')!.expectedContact!.world as [
  number,
  number,
  number,
];

type Vec3 = [number, number, number];

/** Click the 3D pane where world `(x, y)` projects; return the cursor and the pane's mm per pixel. */
async function clickWorld(page: Page, x: number, y: number): Promise<{ cursor: Vec3; mm: number }> {
  const at = await page.evaluate(
    ([wx, wy]) => {
      const engine = window.__tetravox!.engine!;
      const cam = engine.scene.view3d.camera;
      const r = document.querySelector('[data-testid="view-cell-view3d"]')!.getBoundingClientRect();
      const mm = (2 * Math.tan((cam.fovYDeg * Math.PI) / 360) * cam.distance) / r.height;
      return {
        x: r.left + r.width / 2 + (wx - cam.target[0]) / mm,
        y: r.top + r.height / 2 - (wy - cam.target[1]) / mm,
        mm,
      };
    },
    [x, y] as const
  );
  await page.mouse.click(at.x, at.y);
  const cursor = await page.evaluate(async () => {
    const engine = window.__tetravox!.engine!;
    await engine.whenSettled();
    return [...engine.scene.cursor] as [number, number, number];
  });
  return { cursor, mm: at.mm };
}

async function setCursor(page: Page, p: Vec3): Promise<void> {
  await page.evaluate((c) => window.__tetravox!.engine!.setCursor(c), p);
}

function expectNear(got: { cursor: Vec3; mm: number }, want: Vec3, zTol: number, label: string) {
  const [x, y, z] = got.cursor;
  expect(Math.abs(x - want[0]), `${label}: x ${x}`).toBeLessThanOrEqual(got.mm);
  expect(Math.abs(y - want[1]), `${label}: y ${y}`).toBeLessThanOrEqual(got.mm);
  expect(Math.abs(z - want[2]), `${label}: z ${z} vs ${want[2]}`).toBeLessThanOrEqual(zTol);
}

test('a click on the volume render, MIP or Translucent, puts the cursor on the contact it shows', async () => {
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
    await page.getByTestId(`volume-raycast-toggle-${id}`).click();
    await page.evaluate(async () => {
      const engine = window.__tetravox!.engine!;
      engine.cameraPreset('view3d', 'S');
      engine.setView('view3d', {
        camera: { ...engine.scene.view3d.camera, orthographic: true },
      });
      await engine.whenSettled();
    });
    const away: Vec3 = [0, 0, 5];
    await setCursor(page, away);

    // MIP: the brightest point under the click is the contact's centre.
    const mip = await clickWorld(page, B01[0], B01[1]);
    expectNear(mip, B01, 0.8, 'MIP');
    // The coordinate field follows.
    await expect(page.getByTestId('coord-input')).toHaveValue(/-?\d/);
    const shown = (await page.getByTestId('coord-input').inputValue()).match(/-?\d+(\.\d+)?/g)!;
    expect(Math.abs(Number(shown[2]) - mip.cursor[2])).toBeLessThan(0.1);

    // Translucent with the Metal look: the contact's opaque surface, just above its centre.
    await page.getByTestId(`volume-raycast-composite-${id}`).click();
    await page.getByTestId(`volume-raycast-look-${id}`).selectOption('metal');
    await setCursor(page, away);
    const comp = await clickWorld(page, B01[0], B01[1]);
    expectNear(comp, B01, 0.8, 'Translucent');
    expect(comp.cursor[2], 'on the near side of the contact').toBeGreaterThan(B01[2]);

    // A metal surface beside the render: it builds, and a click on it still lands on the contact.
    await page.getByTestId(`volume-iso3d-toggle-${id}`).click();
    const level = page.getByTestId(`volume-iso3d-level-${id}`);
    const min = Number(await level.getAttribute('min'));
    const step = Number(await level.getAttribute('step'));
    await level.fill(String(min + Math.round((2000 - min) / step) * step));
    // The build is requested by the next draw, so `iso3dStatus` alone says "none pending" before it
    // starts and the click would land on the surface of the level before. `whenSettled` draws first.
    const built = await page.evaluate(async (lid) => {
      const engine = window.__tetravox!.engine!;
      await engine.whenSettled();
      return engine.iso3dStatus(lid);
    }, id);
    expect(built).toEqual({ pending: 0, total: 1 });
    await setCursor(page, away);
    const surf = await clickWorld(page, B01[0], B01[1]);
    expectNear(surf, B01, 0.8, 'surface beside the render');
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
