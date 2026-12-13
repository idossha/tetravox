/**
 * The Surface switch never dead-ends on §6.3's triangle cap (§4.4, 2026-12-12): turned on for a
 * volume whose full-resolution surface would pass 2²⁴ triangles, it draws a surface built over a 2×
 * grid and says so quietly under its controls — no error toast.
 *
 * The real engine in the hidden window, over a volume written here: 128³ float32, 1 mm, a ball of
 * radius 30 at 0.5 in a background checkerboard of 0.5 and 100.5. Its stats give the default level
 * `p2 + 0.1·(p98 − p2)` = 0.5 + 10 = 10.5, where every background cell is cut into ~12 triangles
 * (~24 M), while the 2×2×2 block means of the checkerboard are all 50.5, so the 2× surface is the
 * ball alone. The pixels and the reduced surface's geometry are asserted analytically in
 * `packages/engine`'s `volume-iso3d-reduce.spec.ts`; this pins the editor's half.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp, packagedUnavailable } from './fixtures';
import type { LaunchTarget } from './fixtures';

const N = 128;
const R = 30;

/** A single-file NIfTI-1, float32, identity sform. */
function checkerBall(): Buffer {
  const buf = Buffer.alloc(352 + N * N * N * 4);
  buf.writeInt32LE(348, 0);
  buf.writeInt16LE(3, 40);
  for (let a = 0; a < 3; a += 1) buf.writeInt16LE(N, 42 + a * 2);
  buf.writeInt16LE(16, 70);
  buf.writeInt16LE(32, 72);
  for (let i = 0; i < 8; i += 1) buf.writeFloatLE(1, 76 + i * 4);
  buf.writeFloatLE(352, 108);
  buf.writeFloatLE(1, 112);
  buf.writeInt16LE(1, 254);
  buf.writeFloatLE(1, 280);
  buf.writeFloatLE(1, 300);
  buf.writeFloatLE(1, 320);
  buf.write('n+1\0', 344, 'latin1');
  const c = (N - 1) / 2;
  for (let k = 0; k < N; k += 1)
    for (let j = 0; j < N; j += 1)
      for (let i = 0; i < N; i += 1) {
        const inBall = Math.hypot(i - c, j - c, k - c) < R;
        const v = inBall ? 0.5 : 0.5 + 100 * ((i + j + k) % 2);
        buf.writeFloatLE(v, 352 + (i + N * (j + N * k)) * 4);
      }
  return buf;
}

test('Surface on a volume past the triangle cap draws a 2× surface, with a note and no toast', async () => {
  const target = test.info().project.name as LaunchTarget;
  const unavailable = target === 'packaged' ? packagedUnavailable() : null;
  test.skip(unavailable !== null, unavailable ?? '');
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'tvx-iso3d-reduce-'));
  const file = join(dir, 'checker_ball.nii');
  writeFileSync(file, checkerBall());
  const app = await launchApp(target, {
    search: 'engine=real',
    args: [`--user-data-dir=${join(dir, 'profile')}`, file],
  });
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
    await page.getByTestId(`volume-iso3d-toggle-${id}`).click();

    const note = page.getByTestId(`volume-iso3d-note-${id}`);
    await expect(note).toHaveAttribute('data-kind', 'reduced', { timeout: 60_000 });
    await expect(note).toContainText('Simplified 2×');
    // Already at the suggested level: there is nothing better to offer.
    await expect(page.getByTestId(`volume-iso3d-suggested-${id}`)).toHaveCount(0);
    await expect(page.getByTestId(`volume-iso3d-summary-${id}`)).toHaveText(/^iso /);

    const got = await page.evaluate((lid) => {
      const { engine, store } = window.__tetravox!;
      const layer = store.getState().layers[0] as { iso3d?: { iso: number } };
      return {
        iso: layer.iso3d?.iso,
        status: engine!.iso3dStatus(lid),
        toasts: store.getState().toasts.map((t) => `${t.title}: ${t.detail}`),
      };
    }, id);
    expect(got.iso).toBeCloseTo(10.5, 3);
    expect(got.status).toEqual({ pending: 0, total: 1, reduction: 2 });
    expect(got.toasts).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
