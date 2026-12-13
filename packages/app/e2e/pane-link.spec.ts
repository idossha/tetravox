/**
 * §8's pane link (§4.5, 2026-12-12) in the hidden window: the chain toggle in a slice pane's corner,
 * `k` and `Shift+K`, the wheel and the arrows moving only an unlinked pane, a measurement placed in an
 * unlinked pane landing on that pane's own plane, the coordinate bar reading the pane's own point, and
 * Compare with one pane unlinked. State is read off the engine; the pixels an unlinked pane draws are
 * `packages/engine`'s `test/e2e/pane-link.spec.ts`.
 *
 * The one length asserted, `100 CSS px · DPR · mmPerPx`, is the pane's own scale, read off the view —
 * not off anything the measure tool computed.
 */

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { APP_ROOT, launchApp, packagedUnavailable } from './fixtures';
import type { LaunchTarget } from './fixtures';

const RAMP = resolve(APP_ROOT, '../../testdata/vol_i16.nii.gz');

type Vec3 = [number, number, number];

const shared = async (page: Page): Promise<Vec3> =>
  page.evaluate(() => [...window.__tetravox!.engine!.scene.cursor] as Vec3);

/** A pane's own point, or `null` while it is linked. */
const own = async (page: Page, id: string): Promise<Vec3 | null> =>
  page.evaluate((viewId) => {
    const v = window.__tetravox!.engine!.views.find((x) => x.id === viewId) as
      { cursor?: Vec3 } | undefined;
    return v?.cursor === undefined ? null : ([...v.cursor] as Vec3);
  }, id);

async function centreOf(page: Page, id: string): Promise<{ x: number; y: number }> {
  const box = (await page.getByTestId(`view-cell-${id}`).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function open(): Promise<{ page: Page; close: () => Promise<void> } | null> {
  const target = test.info().project.name as LaunchTarget;
  const unavailable = target === 'packaged' ? packagedUnavailable() : null;
  test.skip(unavailable !== null, unavailable ?? '');
  const app = await launchApp(target, { search: 'engine=real', args: [RAMP] });
  const page = await app.firstWindow();
  await page.waitForFunction(() => (window.__tetravox?.store.getState().layers.length ?? 0) === 1);
  return { page, close: () => app.close() };
}

test('pane link: the corner toggle, k, wheel, arrows, a measurement, and the coordinate bar', async () => {
  const opened = await open();
  if (opened === null) return;
  const { page } = opened;
  try {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.getByTestId('layout-2x2').click();
    const toggle = page.getByTestId('pane-link-axial');
    // Linked by default, everywhere; the 3D pane has no toggle.
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('pane-link-view3d')).toHaveCount(0);
    expect(await own(page, 'axial')).toBeNull();

    // The toggle unlinks at the shared cursor, so nothing moves, and the bar says so.
    const start = await shared(page);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(toggle).toHaveAttribute('data-unlinked', 'true');
    expect(await own(page, 'axial')).toEqual(start);
    await expect(page.getByTestId('coord-unlinked')).toBeVisible();

    // `k` on the active pane links it again, and once more unlinks it.
    await page.getByTestId('view-grid').focus();
    await page.keyboard.press('k');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('coord-unlinked')).toHaveCount(0);
    await page.keyboard.press('k');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');

    // The wheel over the unlinked pane steps its own slice (z), and the shared cursor stays.
    const axial = await centreOf(page, 'axial');
    await page.mouse.move(axial.x, axial.y);
    await page.mouse.wheel(0, -100);
    await page.waitForFunction((z) => {
      const v = window.__tetravox!.engine!.views.find((x) => x.id === 'axial') as
        { cursor?: Vec3 } | undefined;
      return v?.cursor !== undefined && v.cursor[2] !== z;
    }, start[2]);
    expect(await shared(page)).toEqual(start);
    const stepped = (await own(page, 'axial'))!;
    expect(stepped[0]).toBe(start[0]);
    expect(stepped[1]).toBe(start[1]);

    // An arrow nudges it in its own plane (x for axial, neurological), and nothing else.
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await own(page, 'axial'))![0]).toBeGreaterThan(stepped[0]);
    const nudged = (await own(page, 'axial'))!;
    expect(nudged[2]).toBe(stepped[2]);
    expect(await shared(page)).toEqual(start);

    // The coordinate bar reads the pane's own point; Enter moves only the pane.
    await expect(page.getByTestId('coord-input')).toHaveValue(
      nudged.map((v) => v.toFixed(1)).join(' ')
    );
    await page.getByTestId('coord-input').fill('1 2 3');
    await page.getByTestId('coord-input').press('Enter');
    await expect.poll(() => own(page, 'axial')).toEqual([1, 2, 3]);
    expect(await shared(page)).toEqual(start);

    // A measurement in the unlinked pane lies on ITS plane (z = 3), not the shared one, and is as
    // long as the pane's own scale says 100 CSS px is.
    const scale = await page.evaluate(() => {
      const v = window.__tetravox!.engine!.views.find((x) => x.id === 'axial') as {
        camera: { mmPerPx: number };
      };
      return v.camera.mmPerPx * window.devicePixelRatio;
    });
    await page.getByTestId('view-grid').focus();
    await page.keyboard.press('m');
    await page.mouse.click(axial.x - 50, axial.y);
    await page.mouse.click(axial.x + 50, axial.y);
    await expect
      .poll(() => page.evaluate(() => window.__tetravox!.engine!.scene.measurements.length))
      .toBe(1);
    const points = await page.evaluate(
      () => window.__tetravox!.engine!.scene.measurements[0]!.points as Vec3[]
    );
    expect(start[2]).not.toBeCloseTo(3, 3);
    for (const p of points) expect(p[2]).toBeCloseTo(3, 6);
    const dx = points[1]![0] - points[0]![0];
    expect(dx).toBeCloseTo(100 * scale, 6);
    expect(points[1]![1]).toBeCloseTo(points[0]![1], 6);
    await page.keyboard.press('m');

    // Shift+K links every pane.
    await page.keyboard.press('Shift+K');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(await own(page, 'axial')).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await opened.close();
  }
});

test('pane link: in Compare, an unlinked pane keeps its point while a click in the other moves the shared cursor', async () => {
  const opened = await open();
  if (opened === null) return;
  const { page } = opened;
  try {
    await page.getByTestId('layout-compare').click();
    await expect(page.getByTestId('view-grid')).toHaveAttribute('data-layout', 'compare');
    // The toggle sits in the pane header, beside the orientation picker.
    const toggleA = page
      .getByTestId('compare-mode-compare-a')
      .locator('..')
      .getByTestId('pane-link-compare-a');
    await toggleA.click();
    await expect(toggleA).toHaveAttribute('aria-pressed', 'false');
    const pinned = (await own(page, 'compare-a'))!;

    // A click in the linked right pane moves the shared cursor; the left pane keeps its point.
    const right = await centreOf(page, 'compare-b');
    const before = await shared(page);
    await page.mouse.click(right.x + 40, right.y - 30);
    await expect.poll(() => shared(page)).not.toEqual(before);
    expect(await own(page, 'compare-a')).toEqual(pinned);
    expect(await own(page, 'compare-b')).toBeNull();

    // And it is saved with the scene: the pane's point, nothing on the linked one.
    const panes = await page.evaluate(() => window.__tetravox!.engine!.serialize().compare?.panes);
    expect(panes?.find((p) => p.id === 'compare-a')?.cursor).toEqual(pinned);
    expect(panes?.find((p) => p.id === 'compare-b')).not.toHaveProperty('cursor');
  } finally {
    await opened.close();
  }
});

/**
 * The same state from a `--job` (`docs/AUTOMATION.md`): `linked: false` unlinks a pane at the cursor
 * that action set, `viewCursor` gives a pane its own point, read back from the scene the job saved.
 * compare.spec.ts's launch, kept to what this needs.
 */
test('pane link from a job: `linked` and `viewCursor`, kept by the saved scene', async () => {
  test.skip(test.info().project.name !== 'dev', 'a --job run launches the dev build either way');
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'tetravox-pane-link-job-'));
  try {
    const outDir = join(dir, 'out');
    mkdirSync(outDir);
    const job = {
      scene: { files: [RAMP], preset: 'plain' },
      window: { width: 800, height: 500 },
      actions: [
        { type: 'set', cursor: [-5, 13, 0], view: 'axial', linked: false },
        { type: 'set', cursor: [-4, 14, 1] },
        { type: 'set', view: 'coronal', viewCursor: [-6, 12.5, 0.5] },
        { type: 'save-scene', out: 'scene' },
      ],
    };
    writeFileSync(join(dir, 'job.json'), JSON.stringify(job));
    const electron = resolve(APP_ROOT, '..', '..', 'node_modules', '.bin', 'electron');
    const code = await new Promise<number>((done) => {
      const child = spawn(
        electron,
        [
          APP_ROOT,
          `--user-data-dir=${join(dir, 'profile')}`,
          '--force-device-scale-factor=1',
          ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : []),
          '--job',
          join(dir, 'job.json'),
          '--out',
          outDir,
        ],
        { cwd: APP_ROOT, stdio: 'ignore' }
      );
      child.on('close', (c) => done(c ?? -1));
    });
    const result = JSON.parse(readFileSync(join(outDir, 'job-result.json'), 'utf8')) as {
      ok: boolean;
      errors: string[];
      warnings: string[];
    };
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.ok).toBe(true);
    expect(code).toBe(0);
    const scene = JSON.parse(readFileSync(join(outDir, 'scene.tetravox.json'), 'utf8')) as {
      cursor: Vec3;
      slices: { id: string; cursor?: Vec3 }[];
    };
    const cursorOf = (id: string): Vec3 | undefined =>
      scene.slices.find((s) => s.id === id)?.cursor;
    expect(scene.cursor).toEqual([-4, 14, 1]);
    expect(cursorOf('axial')).toEqual([-5, 13, 0]);
    expect(cursorOf('coronal')).toEqual([-6, 12.5, 0.5]);
    expect(scene.slices.find((s) => s.id === 'sagittal')).not.toHaveProperty('cursor');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
