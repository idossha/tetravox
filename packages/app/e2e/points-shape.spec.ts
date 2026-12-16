/**
 * The points editor's shape pictures (§8, 2026-12-16): pick each of the five, the layer's shape
 * follows, the radius follows only while it is still the old shape's natural one, the arrow keys move
 * the choice, and the choice survives Save As… and Open.
 *
 * Stand-in engine (`?engine=mock`): what is asserted is the layer and the file on disk, not a pixel;
 * the solids' rendering has its own specs. The app has no undo for layer edits, so there is none to
 * test. The panel is also photographed in both themes into `test-results/shots/` for review.
 */

/* eslint-disable no-empty-pattern */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { APP_ROOT, SHOTS_DIR, clickAppMenu, launchApp, packagedUnavailable } from './fixtures';
import type { LaunchTarget } from './fixtures';

const VOLUME = join(resolve(APP_ROOT, '..', '..', 'testdata'), 'vol_u8.nii.gz');

/** The five shapes in the order the editor shows them, with their names and natural radii (mm). */
const SHAPES = [
  ['dot', 'Dot', 4],
  ['disc', 'Disc', 5],
  ['eeg-electrode', 'EEG electrode', 4],
  ['stim-electrode', 'Stimulation electrode', 6.3],
  ['sphere', 'Ball', 4],
] as const;

async function pointsLayer(page: Page): Promise<{ shape: string; radiusMm: number } | null> {
  return page.evaluate(() => {
    const l = window.__tetravox?.store.getState().layers.find((x) => x.kind === 'points');
    return l?.kind === 'points' ? { shape: l.shape, radiusMm: l.radiusMm } : null;
  });
}

test('the points editor: five shape pictures, keys, and a round trip through a scene file', async ({}, info) => {
  const target = info.project.name as LaunchTarget;
  const blocked = target === 'packaged' ? packagedUnavailable() : null;
  test.skip(blocked !== null, blocked ?? '');

  const dir = mkdtempSync(join(tmpdir(), 'tetravox-points-shape-'));
  const scenePath = join(dir, 'net.tetravox.json');
  const app = await launchApp(target, { search: 'engine=mock&mockStepMs=0', args: [VOLUME] });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1400, 900);
    });
    await page.waitForSelector('[data-testid="shell"][data-ready="true"]', { timeout: 30_000 });
    await page.waitForFunction(
      () => (window.__tetravox?.store.getState().layers.length ?? 0) >= 1,
      undefined,
      { timeout: 30_000 }
    );

    const id = await page.evaluate(() => {
      const tv = window.__tetravox;
      const dataset = tv?.store.getState().datasets[0];
      if (tv?.engine == null || dataset === undefined) throw new Error('no dataset');
      return tv.engine.addLayer({
        datasetId: dataset.id,
        kind: 'points',
        name: 'EEG10-10.geo',
        points: [
          { name: 'Fp1', position: [-21.2, 66.9, 12.1] },
          { name: 'Cz', position: [0, -9.2, 100.2] },
          { name: 'Oz', position: [0, -101.3, 18.5] },
        ],
        shape: 'sphere',
        radiusMm: 4,
        color: [1, 0.85, 0.2, 1],
        showLabels: true,
      }).id;
    });
    await page.click(`[data-testid="layer-name-${id}"]`);
    const group = page.getByTestId(`points-shape-${id}`);
    await expect(group).toHaveAttribute('role', 'radiogroup');
    await expect(group).toHaveAttribute('data-value', 'sphere');

    // Each click is one shape; the natural radius follows because nobody set one.
    for (const [shape, name, radius] of SHAPES) {
      await page.getByTestId(`points-shape-${id}-${shape}`).click();
      await expect.poll(() => pointsLayer(page)).toEqual({ shape, radiusMm: radius });
      await expect(page.getByTestId(`points-shape-${id}-${shape}`)).toHaveAttribute(
        'aria-checked',
        'true'
      );
      await expect(page.getByRole('radio', { name, exact: true })).toHaveAttribute('title', name);
      await expect(page.getByTestId(`points-shape-name-${id}`)).toHaveText(name);
    }
    // A dot is sized in pixels, and its radius still says which slices show it.
    await page.getByTestId(`points-shape-${id}-dot`).click();
    await expect(page.getByTestId(`points-dot-px-${id}`)).toBeVisible();
    await expect(page.getByTestId(`points-radius-${id}`)).toBeVisible();

    // The shape's name and the word before it are text: a click on them leaves the names alone.
    const labels = page.getByRole('button', { name: 'labels', exact: true });
    await expect(labels).toHaveAttribute('aria-pressed', 'true');
    await page.getByText('Shape', { exact: true }).click();
    await page.getByTestId(`points-shape-name-${id}`).click();
    await expect(labels).toHaveAttribute('aria-pressed', 'true');

    // Arrow keys move the choice and the focus together, wrapping at the ends.
    await page.getByTestId(`points-shape-${id}-dot`).focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await pointsLayer(page))?.shape).toBe('disc');
    await expect(page.getByTestId(`points-shape-${id}-disc`)).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(async () => (await pointsLayer(page))?.shape).toBe('sphere');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(async () => (await pointsLayer(page))?.shape).toBe('stim-electrode');
    await expect(page.getByTestId(`points-shape-${id}-stim-electrode`)).toBeFocused();

    // A radius the person set stays when the shape changes.
    await page.evaluate((layerId) => {
      window.__tetravox?.controller?.patchLayer(layerId, { radiusMm: 7 });
    }, id);
    await page.getByTestId(`points-shape-${id}-eeg-electrode`).click();
    await expect.poll(() => pointsLayer(page)).toEqual({ shape: 'eeg-electrode', radiusMm: 7 });

    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate(
        (t) => window.__tetravox?.controller?.setThemeChoice(t, { persist: false }),
        theme
      );
      await page.mouse.move(0, 0);
      // The buttons ease their colours over 150 ms; a picture taken inside that is neither theme.
      await page.waitForTimeout(400);
      await page
        .getByTestId(`points-properties-${id}`)
        .screenshot({ path: join(SHOTS_DIR, `points-shape-${theme}.png`) });
    }

    // Save As…, New, Open: the file says the shape, and the reopened layer has it.
    await app.evaluate(async ({ dialog }, path) => {
      dialog.showSaveDialog = (async () => ({
        canceled: false,
        filePath: path,
      })) as typeof dialog.showSaveDialog;
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [path],
      })) as typeof dialog.showOpenDialog;
    }, scenePath);
    await clickAppMenu(page, 'save-as');
    await expect
      .poll(() => {
        try {
          const scene = JSON.parse(readFileSync(scenePath, 'utf8')) as {
            layers: { kind: string; shape?: string }[];
          };
          return scene.layers.find((l) => l.kind === 'points')?.shape ?? null;
        } catch {
          return null;
        }
      })
      .toBe('eeg-electrode');
    await clickAppMenu(page, 'new');
    await expect.poll(() => pointsLayer(page)).toBeNull();
    await clickAppMenu(page, 'open-scene');
    await expect.poll(() => pointsLayer(page)).toEqual({ shape: 'eeg-electrode', radiusMm: 7 });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
