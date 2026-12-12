/**
 * The §8 volume property editor, the histogram widget and the R5 Region panel, end to end.
 *
 * Against the **stand-in** engine (`?engine=mock`), on purpose. §8's rule is "everything the UI can
 * do must be reachable from the `Engine` API alone. No logic in React", and the only way to assert
 * that from outside is to press the control a user would press and then read what reached the
 * engine's scene — which is exactly what `window.__tetravox.store` projects (`layers` is
 * `Scene.layers`, refreshed on every `layers` event). Nothing here asserts a pixel; that is §11's job
 * and the engine owners'.
 *
 * The expected values are **derived** from the dataset the stand-in produced (its `Stats`, its
 * `labelIds`) rather than transcribed, so a change to the fixture can never quietly turn an
 * assertion into a tautology.
 *
 * Runs in both projects (`dev` and `packaged`), like `shell.spec.ts`.
 */

/* eslint-disable no-empty-pattern */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { APP_ROOT, launchApp, offscreenEnv, packagedUnavailable } from './fixtures';
import type { LaunchTarget } from './fixtures';

const TESTDATA = resolve(APP_ROOT, '..', '..', 'testdata');
/** The stand-in reads "labels" in the name and produces a §4.3 label volume, table and all. */
const LABELS = join(TESTDATA, 'labels_simnibs.nii.gz');
/** `_4d` in the name is what makes the stand-in report `nvols > 1` — audit P2-05's spinner. */
const FOUR_D = join(TESTDATA, 'vol_4d.nii.gz');
const CT_NAME = 'ct_hu.nii.gz';

/**
 * A private Chromium user-data directory per run.
 *
 * `src/main/index.ts` takes `app.requestSingleInstanceLock()`, and that lock is scoped to the user
 * data directory — which every Tetravox worktree on this machine shares by default. A second agent
 * running its own app E2E therefore makes **this** launch quit with exit code 0 and forward its argv
 * to the other window, surfacing here as "Target page, context or browser has been closed". A
 * per-run directory scopes the lock to this run; `collectCliPaths` drops it because it starts with
 * `-`, so the §8 argv path is unaffected.
 */
let userDataDir: string | null = null;

async function boot(target: LaunchTarget): Promise<{ app: ElectronApplication; page: Page }> {
  userDataDir = mkdtempSync(join(tmpdir(), 'tvx-props-volume-'));
  // The stand-in reads only the name: `ct_hu` gets a −1024 minimum, which `ct_shafts` (no air) lacks.
  const ct = join(userDataDir, CT_NAME);
  writeFileSync(ct, '');
  const app = await launchApp(target, {
    search: 'engine=mock&mockStepMs=20',
    args: [`--user-data-dir=${userDataDir}`, LABELS, FOUR_D, ct],
  });
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 900);
  });
  await page.waitForSelector('[data-testid="shell"][data-ready="true"]', { timeout: 30_000 });
  await page.waitForFunction(
    () => (window.__tetravox?.store.getState().layers.length ?? 0) >= 3,
    undefined,
    { timeout: 30_000 }
  );
  // macOS uses never-shown windows; Linux CI uses a virtual Xvfb display.
  if (offscreenEnv()?.TETRAVOX_E2E_OFFSCREEN === '1') {
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isVisible())
      )
    ).toBe(true);
  }
  return { app, page };
}

/** Open a part's collapsed §8 "Advanced" disclosure (`2d` or `3d`) if it is not open already. */
async function openAdvanced(page: Page, part: '2d' | '3d', id: string): Promise<void> {
  const section = page.getByTestId(`volume-${part}-advanced-${id}`);
  if ((await section.getAttribute('data-open')) !== 'true')
    await page.getByTestId(`volume-${part}-advanced-${id}-toggle`).click();
  await expect(section).toHaveAttribute('data-open', 'true');
}

async function commitNumber(input: Locator, value: string): Promise<void> {
  await input.fill(value);
  await input.press('Enter');
}

/** The layer of the dataset whose name contains `needle`, as the store holds it. */
async function layerIdFor(page: Page, needle: string): Promise<string> {
  return page.evaluate((n) => {
    const state = window.__tetravox?.store.getState();
    const layer = state?.layers.find((l) => l.name.includes(n));
    if (layer === undefined) throw new Error(`no layer named ${n}`);
    return layer.id;
  }, needle);
}

/** One layer, straight out of the scene the engine owns. */
async function layerState(page: Page, id: string): Promise<Record<string, unknown>> {
  return page.evaluate((layerId) => {
    const layer = window.__tetravox?.store.getState().layers.find((l) => l.id === layerId);
    if (layer === undefined) throw new Error(`no layer ${layerId}`);
    // `visibleLabels` is a `Uint32Array`; Playwright's serialiser turns one into `{0: …}`, which is
    // unassertable. Every typed array crosses as a plain number array, named for what it is.
    const clone = { ...layer } as Record<string, unknown>;
    const visible = 'visibleLabels' in layer ? layer.visibleLabels : undefined;
    clone['visibleLabelsList'] = visible === undefined ? null : [...visible];
    delete clone['visibleLabels'];
    return clone;
  }, id);
}

async function datasetStats(
  page: Page,
  id: string
): Promise<{
  min: number;
  max: number;
  histogramLo: number;
  histogramHi: number;
  percentiles: Record<string, number>;
  labelIds: number[];
}> {
  return page.evaluate((layerId) => {
    const state = window.__tetravox?.store.getState();
    const layer = state?.layers.find((l) => l.id === layerId);
    const ds = state?.datasets.find((d) => d.id === layer?.datasetId);
    if (ds === undefined || ds.kind !== 'volume') throw new Error('no volume dataset');
    return {
      min: ds.stats.min,
      max: ds.stats.max,
      histogramLo: ds.stats.histogramLo,
      histogramHi: ds.stats.histogramHi,
      percentiles: { ...ds.stats.percentiles } as unknown as Record<string, number>,
      labelIds: ds.labelIds === undefined ? [] : [...ds.labelIds],
    };
  }, id);
}

// ------------------------------------------------------------------------------------------------
// One app for the whole file.
//
// `src/main/index.ts` takes `app.requestSingleInstanceLock()`, so a second Electron launched while
// the first is alive **quits immediately with exit code 0** and forwards its argv — which surfaces as
// "Target page, context or browser has been closed" in whichever spec launched second. Booting once
// here, rather than per `describe`, keeps that from ever being a race.
// ------------------------------------------------------------------------------------------------

let app: ElectronApplication;
let page: Page;
let labels: string;
let fourD: string;

test.beforeAll(async ({}, workerInfo) => {
  const target = workerInfo.project.name as LaunchTarget;
  const blocked = target === 'packaged' ? packagedUnavailable() : null;
  test.skip(blocked !== null, blocked ?? '');
  ({ app, page } = await boot(target));
  labels = await layerIdFor(page, 'labels_simnibs');
  fourD = await layerIdFor(page, 'vol_4d');
});

test.afterAll(async () => {
  await app?.close();
  if (userDataDir !== null) rmSync(userDataDir, { recursive: true, force: true });
});

// ------------------------------------------------------------------------------------------------

test.describe('the §8 volume property editor', () => {
  test('every §4.4 kind gets its editor, and a volume gets this one', async () => {
    await expect(page.getByTestId(`volume-properties-${labels}`)).toBeVisible();
    await expect(page.getByTestId(`volume-properties-${fourD}`)).toBeVisible();
  });

  test('the colormap picker is one updateLayer call', async () => {
    await page.getByTestId(`volume-colormap-${fourD}`).selectOption('viridis');
    expect((await layerState(page, fourD))['colormap']).toBe('viridis');
  });

  test('the threshold sits under 2D ▸ Advanced, below the window and its histogram', async () => {
    await expect(page.getByTestId(`volume-threshold-lo-${fourD}`)).toHaveCount(0);
    await openAdvanced(page, '2d', fourD);
    await expect(page.getByTestId(`volume-scale-kind-${fourD}`)).toHaveCount(0);
    await expect(page.getByTestId(`volume-histogram-${labels}`)).toHaveCount(0);
    await expect(page.getByTestId(`volume-colormap-${labels}`)).toHaveCount(0);
    await expect(page.getByTestId(`volume-threshold-enabled-${fourD}`)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Use display range' })).toHaveCount(0);
    const stats = await datasetStats(page, fourD);
    await expect(page.getByTestId(`volume-threshold-lo-${fourD}`)).toHaveValue(String(stats.min));
    await expect(page.getByTestId(`volume-threshold-hi-${fourD}`)).toHaveValue(String(stats.max));
    const histogram = await page.getByTestId(`volume-histogram-${fourD}`).boundingBox();
    const contrast = await page.getByTestId(`volume-scale-lo-${fourD}`).boundingBox();
    const threshold = await page.getByTestId(`volume-threshold-lo-${fourD}`).boundingBox();
    expect(contrast!.y).toBeGreaterThan(histogram!.y + histogram!.height);
    expect(threshold!.y).toBeGreaterThan(contrast!.y + contrast!.height);
    for (const edge of ['windowLo', 'windowHi', 'thresholdLo', 'thresholdHi']) {
      await expect(page.getByTestId(`volume-histogram-${fourD}-grab-${edge}`)).toBeVisible();
    }
  });

  test('numeric drafts may be erased, committed on Enter or blur, and cancelled with Escape', async () => {
    await openAdvanced(page, '2d', fourD);
    for (const field of ['scale', 'threshold']) {
      const input = page.getByTestId(`volume-${field}-lo-${fourD}`);
      const before = (await layerState(page, fourD))[field];
      const original = await input.inputValue();
      await input.fill('');
      await expect(input).toHaveValue('');
      expect((await layerState(page, fourD))[field]).toEqual(before);
      await input.fill('12');
      expect((await layerState(page, fourD))[field]).toEqual(before);
      await input.press('Escape');
      await expect(input).toHaveValue(original);
      expect((await layerState(page, fourD))[field]).toEqual(before);
      await input.fill('');
      await input.press('Tab');
      await expect(input).toHaveValue(original);
      await commitNumber(input, '10');
      expect((await layerState(page, fourD))[field]).toMatchObject({ lo: 10 });
      await input.fill('12');
      await input.press('Tab');
      expect((await layerState(page, fourD))[field]).toMatchObject({ lo: 12 });
    }
    const negative = page.getByTestId(`volume-scale-lo-${fourD}`);
    await negative.fill('');
    await negative.pressSequentially('-1.25');
    await expect(negative).toHaveValue('-1.25');
    await negative.press('Enter');
    expect((await layerState(page, fourD))['scale']).toMatchObject({ lo: -1.25 });
    await commitNumber(page.getByTestId(`volume-threshold-hi-${fourD}`), '5');
    expect((await layerState(page, fourD))['threshold']).toMatchObject({ lo: 5, hi: 5 });
  });

  test('percentile threshold entry changes cutoffs, while switching units preserves visibility', async () => {
    await openAdvanced(page, '2d', fourD);
    const units = page.getByTestId(`volume-threshold-units-${fourD}`);
    const before = (await layerState(page, fourD))['threshold'];
    await units.selectOption('percentiles');
    expect((await layerState(page, fourD))['threshold']).toEqual(before);
    // Raise high first so the lower bound never crosses the current high bound.
    await commitNumber(page.getByTestId(`volume-threshold-hi-${fourD}`), '99.9');
    await commitNumber(page.getByTestId(`volume-threshold-lo-${fourD}`), '95');
    const stats = await datasetStats(page, fourD);
    const expected = {
      lo: stats.percentiles['95'],
      hi: stats.percentiles['99.9'],
      mode: 'hide',
      symmetric: false,
      softEdge: 0,
    };
    expect((await layerState(page, fourD))['threshold']).toEqual(expected);
    await expect(page.getByTestId(`volume-threshold-lo-${fourD}`)).toHaveValue('95');
    await units.selectOption('values');
    expect((await layerState(page, fourD))['threshold']).toEqual(expected);
    await expect(page.getByTestId(`volume-threshold-lo-${fourD}`)).toHaveValue(
      String(stats.percentiles['95'])
    );
    await units.selectOption('percentiles');
    await expect(page.getByTestId(`volume-threshold-lo-${fourD}`)).toHaveValue('95');
    await expect(page.getByTestId(`volume-threshold-hi-${fourD}`)).toHaveValue('99.9');
    expect((await layerState(page, fourD))['threshold']).toEqual(expected);
    await units.selectOption('values');
  });

  test('constant volumes show percentile endpoints and retain an explicitly entered tied rank', async () => {
    await openAdvanced(page, '2d', fourD);
    const saved = await page.evaluate((id) => {
      const tv = window.__tetravox!;
      const state = tv.store.getState();
      const layer = state.layers.find((l) => l.id === id);
      const ds = state.datasets.find((d) => d.id === layer?.datasetId);
      if (layer?.kind !== 'volume' || ds?.kind !== 'volume' || tv.controller === null)
        throw new Error('no volume controller');
      const previous = {
        threshold: { ...layer.threshold },
        stats: {
          min: ds.stats.min,
          max: ds.stats.max,
          histogramLo: ds.stats.histogramLo,
          histogramHi: ds.stats.histogramHi,
          percentiles: { ...ds.stats.percentiles },
        },
      };
      Object.assign(ds.stats, {
        min: 7,
        max: 7,
        histogramLo: 7,
        histogramHi: 7,
        percentiles: {
          '0.1': 7,
          '1': 7,
          '2': 7,
          '5': 7,
          '50': 7,
          '95': 7,
          '98': 7,
          '99': 7,
          '99.9': 7,
        },
      });
      tv.controller.patchLayer(id, {
        threshold: { ...layer.threshold, lo: -Infinity, hi: Infinity },
      });
      return previous;
    }, fourD);
    const units = page.getByTestId(`volume-threshold-units-${fourD}`);
    const low = page.getByTestId(`volume-threshold-lo-${fourD}`);
    const high = page.getByTestId(`volume-threshold-hi-${fourD}`);
    try {
      await units.selectOption('values');
      await expect(low).toHaveValue('7');
      await expect(high).toHaveValue('7');
      await units.selectOption('percentiles');
      await expect(low).toHaveValue('0');
      await expect(high).toHaveValue('100');
      await commitNumber(low, '95');
      await expect(low).toHaveValue('95');
      expect((await layerState(page, fourD))['threshold']).toMatchObject({ lo: 7 });
      await units.selectOption('values');
      await expect(low).toHaveValue('7');
      await units.selectOption('percentiles');
      await expect(low).toHaveValue('95');
      await expect(high).toHaveValue('100');
    } finally {
      await units.selectOption('values');
      await page.evaluate(
        ({ id, saved }) => {
          const tv = window.__tetravox!;
          const state = tv.store.getState();
          const layer = state.layers.find((l) => l.id === id);
          const ds = state.datasets.find((d) => d.id === layer?.datasetId);
          if (ds?.kind !== 'volume' || tv.controller === null)
            throw new Error('no volume controller');
          Object.assign(ds.stats, saved.stats);
          tv.controller.patchLayer(id, { threshold: saved.threshold });
        },
        { id: fourD, saved }
      );
    }
  });

  test('the 3D part has three distinctly named switches with hints, and no two rows share a label', async () => {
    const group = page.getByTestId(`volume-3d-${fourD}`);
    await expect(page.getByTestId(`volume-show-in-3d-${fourD}`)).toHaveText('Slice planes');
    await expect(page.getByTestId(`volume-iso3d-toggle-${fourD}`)).toHaveText('Surface');
    await expect(page.getByTestId(`volume-raycast-toggle-${fourD}`)).toHaveText('Volume render');
    await expect(page.getByTestId(`volume-show-in-3d-${fourD}`)).toHaveAttribute(
      'title',
      /slice planes/
    );
    await expect(page.getByTestId(`volume-iso3d-toggle-${fourD}`)).toHaveAttribute(
      'title',
      /extracted 3D surface/
    );
    await expect(group).toBeVisible();
    // The surface and the render say they answer a click, in the part, without opening anything.
    await expect(group).toContainText(
      'A solid surface at one level. Click it to set the crosshair.'
    );
    await expect(group).toContainText('The volume itself. Click it to set the crosshair.');
    // Every row label in the editor, with every switch on and every disclosure open.
    await page.getByTestId(`volume-iso3d-toggle-${fourD}`).click();
    await page.getByTestId(`volume-raycast-toggle-${fourD}`).click();
    await page.getByTestId(`volume-raycast-composite-${fourD}`).click();
    await openAdvanced(page, '2d', fourD);
    await openAdvanced(page, '3d', fourD);
    const labels = await page
      .getByTestId(`volume-properties-${fourD}`)
      .locator(':is(label, [role="group"]) > span:first-child')
      .allTextContents();
    expect(labels).toContain('Opacity');
    expect(labels).toContain('Density');
    expect(new Set(labels).size, labels.join(' | ')).toBe(labels.length);
    await page.getByTestId(`volume-raycast-toggle-${fourD}`).click();
    expect((await layerState(page, fourD))['raycast']).toBeUndefined();
    // The surface switch's own tests start from a layer that never had one.
    await page.evaluate(
      (id) => window.__tetravox?.controller?.patchLayer(id, { iso3d: undefined }),
      fourD
    );
    await expect(page.getByTestId(`volume-iso3d-${fourD}`)).toHaveAttribute(
      'data-enabled',
      'false'
    );
  });

  test('the 2D part fits a narrow panel and offers every preset in one menu', async () => {
    const panel = page.getByTestId(`volume-2d-${fourD}`);
    await panel.evaluate((element) => {
      element.style.width = '250px';
    });
    const bounds = await panel.evaluate((element) => ({
      width: element.clientWidth,
      content: element.scrollWidth,
    }));
    expect(bounds.content).toBeLessThanOrEqual(bounds.width);
    const menu = page.getByTestId(`volume-histogram-${fourD}-presets`);
    // No air in this volume, so the percentiles lead — and the CT windows are still reachable.
    expect(
      await menu.locator('optgroup').evaluateAll((g) => g.map((x) => x.getAttribute('label')))
    ).toEqual(['Percentiles', 'CT (HU)']);
    expect(await menu.locator('optgroup').first().locator('option').allTextContents()).toEqual([
      '1–99%',
      '50–99.9%',
      '95–99.9%',
    ]);
    await expect(panel.getByRole('button', { name: '1–99%', exact: true })).toHaveCount(0);
    for (const suffix of ['symmetric', 'mode', 'softedge']) {
      await expect(page.getByTestId(`volume-threshold-${suffix}-${fourD}`)).toHaveCount(0);
    }
    await panel.screenshot({ path: test.info().outputPath('volume-controls.png') });
    await panel.evaluate((element) => {
      element.style.width = '';
    });
  });

  test('showIn3D is a toggle, and it starts off (§7.3’s planes are opt-in)', async () => {
    const toggle = page.getByTestId(`volume-show-in-3d-${fourD}`);
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    expect((await layerState(page, fourD))['showIn3D']).toBe(true);
  });

  test('Clear background: seeded by the default rule, toggled and cut in one patch each', async () => {
    await openAdvanced(page, '2d', fourD);
    const stats = await datasetStats(page, fourD);
    const box = page.getByTestId(`volume-clear-background-${fourD}`);
    const value = page.getByTestId(`volume-clear-background-value-${fourD}`);
    // §4.4's default is "a low plateau, p1 === p5"; derive it rather than assume it.
    const seeded = stats.percentiles['1'] === stats.percentiles['5'];
    // ...and the level the field shows with no typed value: the plateau, else the minimum, plus a bin.
    const level = (seeded ? stats.percentiles['5']! : stats.min) + (stats.max - stats.min) / 65536;
    expect((await layerState(page, fourD))['clearBackground']).toEqual(
      seeded ? { enabled: true } : undefined
    );
    if (seeded) await box.uncheck();
    await expect(box).not.toBeChecked();
    await expect(value).toHaveCount(0);

    await box.check();
    expect((await layerState(page, fourD))['clearBackground']).toEqual({ enabled: true });
    await expect(value).toHaveValue(String(level));

    const cut = stats.min + (stats.max - stats.min) / 4;
    await commitNumber(value, String(cut));
    expect((await layerState(page, fourD))['clearBackground']).toEqual({
      enabled: true,
      value: cut,
    });

    // Off keeps the typed cut-off, so turning it back on restores it.
    await box.uncheck();
    expect((await layerState(page, fourD))['clearBackground']).toEqual({
      enabled: false,
      value: cut,
    });
    await expect(value).toHaveCount(0);
    await box.check();
    await expect(value).toHaveValue(String(cut));
  });

  test('a label volume has no Clear background control — its id 0 is already transparent', async () => {
    await expect(page.getByTestId(`volume-clear-background-${labels}`)).toHaveCount(0);
  });

  test('a surface under a MIP render says it is covered, and Show both switches the render to Translucent', async () => {
    const note = page.getByTestId(`volume-iso3d-hidden-${fourD}`);
    await page.getByTestId(`volume-iso3d-toggle-${fourD}`).click();
    await expect(note).toHaveCount(0);
    await page.getByTestId(`volume-raycast-toggle-${fourD}`).click();
    await expect(note).toBeVisible();
    await page.getByTestId(`volume-iso3d-show-both-${fourD}`).click();
    expect((await layerState(page, fourD))['raycast']).toEqual({ mode: 'composite' });
    await expect(note).toHaveCount(0);
    await expect(page.getByTestId(`volume-raycast-${fourD}`)).toHaveAttribute(
      'data-value',
      'composite'
    );
    await page.getByTestId(`volume-raycast-toggle-${fourD}`).click();
    await page.evaluate(
      (id) => window.__tetravox?.controller?.patchLayer(id, { iso3d: undefined }),
      fourD
    );
  });

  test('Volume render: off is an absent field, on is MIP in one patch, and labels are not offered it', async () => {
    const toggle = page.getByTestId(`volume-raycast-toggle-${fourD}`);
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId(`volume-raycast-${fourD}`)).toHaveCount(0);
    expect((await layerState(page, fourD))['raycast']).toBeUndefined();
    await toggle.click();
    expect((await layerState(page, fourD))['raycast']).toEqual({ mode: 'mip' });
    await expect(page.getByTestId(`volume-raycast-look-${fourD}`)).toHaveValue('slice');
    await toggle.click();
    expect((await layerState(page, fourD))['raycast']).toBeUndefined();
    await expect(page.getByTestId(`volume-raycast-toggle-${labels}`)).toHaveCount(0);
  });

  test('Translucent shows the window-derived ramp under 3D ▸ Advanced, and Density writes the whole ramp', async () => {
    await page.getByTestId(`volume-raycast-toggle-${fourD}`).click();
    await expect(page.getByTestId(`volume-raycast-density-${fourD}`)).toHaveCount(0);
    await page.getByTestId(`volume-raycast-composite-${fourD}`).click();
    expect((await layerState(page, fourD))['raycast']).toEqual({ mode: 'composite' });
    const scale = (await layerState(page, fourD))['scale'] as { lo: number; hi: number };
    // §7.3.1's default: a quarter of the way up the window to its top, 0.1 per mm.
    const lo = scale.lo + 0.25 * (scale.hi - scale.lo);
    await openAdvanced(page, '3d', fourD);
    await expect(page.getByTestId(`volume-raycast-lo-${fourD}`)).toHaveValue(String(lo));
    await expect(page.getByTestId(`volume-raycast-hi-${fourD}`)).toHaveValue(String(scale.hi));
    await expect(page.getByTestId(`volume-raycast-range-lo-${fourD}`)).toHaveValue(
      String(scale.lo)
    );
    await page.getByTestId(`volume-raycast-density-${fourD}`).fill('0.3');
    expect((await layerState(page, fourD))['raycast']).toEqual({
      mode: 'composite',
      opacity: { lo, hi: scale.hi, max: 0.3 },
    });
    // Back to MIP keeps the ramp for the next composite; off drops the field.
    await page.getByTestId(`volume-raycast-mip-${fourD}`).click();
    expect(((await layerState(page, fourD))['raycast'] as { mode: string }).mode).toBe('mip');
    await page.getByTestId(`volume-raycast-toggle-${fourD}`).click();
    expect((await layerState(page, fourD))['raycast']).toBeUndefined();
  });

  test('a look sets the render window and ramp in one patch, and leaves the slice window alone', async () => {
    const stats = await datasetStats(page, fourD);
    await page.getByTestId(`volume-raycast-toggle-${fourD}`).click();
    await page.getByTestId(`volume-raycast-composite-${fourD}`).click();
    const before = (await layerState(page, fourD))['scale'];
    const look = page.getByTestId(`volume-raycast-look-${fourD}`);
    await look.selectOption('auto');
    const p = stats.percentiles;
    expect((await layerState(page, fourD))['raycast']).toEqual({
      mode: 'composite',
      scale: { kind: 'linear', lo: p['50'], hi: p['99.9'] },
      opacity: { lo: p['50'], hi: p['99'], max: 0.05 },
    });
    await look.selectOption('bone');
    expect((await layerState(page, fourD))['raycast']).toMatchObject({
      scale: { kind: 'linear', lo: 150, hi: 1500 },
      opacity: { lo: 200, hi: 1000, max: 0.2 },
    });
    expect((await layerState(page, fourD))['scale']).toEqual(before);
    await page.getByTestId(`volume-raycast-density-${fourD}`).fill('0.5');
    await expect(look).toHaveValue('');
    // Slice window: the render follows the layer window again, ramp and all.
    await look.selectOption('slice');
    expect((await layerState(page, fourD))['raycast']).toEqual({ mode: 'composite' });
    await expect(look).toHaveValue('slice');
    await page.getByTestId(`volume-raycast-toggle-${fourD}`).click();
  });

  test('Slab: a mode and a thickness in one patch each, clamped to the tap cap, named in the readout', async () => {
    const mode = page.getByTestId(`volume-slab-mode-${fourD}`);
    const choose = (m: string) => page.getByTestId(`volume-slab-mode-${m}-${fourD}`).click();
    const thickness = page.getByTestId(`volume-slab-thickness-${fourD}`);
    // §7.3's range, derived from the dataset: one smallest voxel up to 63 of them (64 taps).
    const voxel = await page.evaluate((layerId) => {
      const state = window.__tetravox?.store.getState();
      const layer = state?.layers.find((l) => l.id === layerId);
      const ds = state?.datasets.find((d) => d.id === layer?.datasetId);
      if (ds === undefined || ds.kind !== 'volume') throw new Error('no volume dataset');
      return Math.min(...ds.spacing);
    }, fourD);
    expect((await layerState(page, fourD))['slab']).toBeUndefined();
    await expect(mode).toHaveAttribute('data-value', 'off');
    await expect(thickness).toHaveCount(0);

    await choose('max');
    expect((await layerState(page, fourD))['slab']).toEqual({
      mode: 'max',
      thicknessMm: Math.min(63 * voxel, Math.max(voxel, 10)),
    });
    await commitNumber(thickness, String(4 * voxel));
    expect((await layerState(page, fourD))['slab']).toEqual({
      mode: 'max',
      thicknessMm: 4 * voxel,
    });
    await choose('mean');
    expect((await layerState(page, fourD))['slab']).toEqual({
      mode: 'mean',
      thicknessMm: 4 * voxel,
    });
    await commitNumber(thickness, '100000');
    expect((await layerState(page, fourD))['slab']).toEqual({
      mode: 'mean',
      thicknessMm: 63 * voxel,
    });

    // The probe still reads the centre voxel, and the readout says so beside the value.
    await page.evaluate(() => window.__tetravox?.engine?.emit?.('cursor', [0, 0, 0]));
    const note = page.locator(
      `[data-testid="info-cursor"] [data-testid="probe-row-${fourD}"] [data-testid="probe-slab"]`
    );
    await expect(note).toContainText('Mean');
    await expect(note).toContainText('centre voxel');

    await choose('off');
    expect((await layerState(page, fourD))['slab']).toBeUndefined();
    await expect(note).toHaveCount(0);
  });

  test('a label volume offers no slab', async () => {
    await expect(page.getByTestId(`volume-slab-mode-${labels}`)).toHaveCount(0);
  });

  test('the 4D spinner steps the frame and disables itself at the ends (audit P2-05)', async () => {
    await expect(page.getByTestId(`volume-frame-prev-${fourD}`)).toBeDisabled();
    await page.getByTestId(`volume-frame-next-${fourD}`).click();
    expect((await layerState(page, fourD))['volumeIndex']).toBe(1);
    await page.getByTestId(`volume-frame-next-${fourD}`).click();
    expect((await layerState(page, fourD))['volumeIndex']).toBe(2);
    await expect(page.getByTestId(`volume-frame-next-${fourD}`)).toBeDisabled();
    await page.getByTestId(`volume-frame-prev-${fourD}`).click();
    expect((await layerState(page, fourD))['volumeIndex']).toBe(1);
  });

  test('a 3D volume has no spinner at all, rather than a dead one', async () => {
    await expect(page.getByTestId(`volume-frame-${labels}`)).toHaveCount(0);
  });

  test('a label volume’s interpolation is nearest by definition, and says which reason', async () => {
    await openAdvanced(page, '2d', labels);
    await expect(page.getByTestId(`volume-interpolation-${labels}`)).toBeDisabled();
    const flag = page.getByTestId(`volume-forced-nearest-${labels}`);
    await expect(flag).toHaveAttribute('data-reason', 'label');
  });

  test('a filterable float volume is interpolable, and switching it is one patch', async () => {
    // The stand-in reports `floatLinear: true` and a filterable R32F, so §7.1's fallback is silent —
    // audit P2-08's *warning* leg is asserted by `patches.test.ts` against `filterable: false`.
    await openAdvanced(page, '2d', fourD);
    await expect(page.getByTestId(`volume-forced-nearest-${fourD}`)).toHaveCount(0);
    await page.getByTestId(`volume-interpolation-nearest-${fourD}`).click();
    expect((await layerState(page, fourD))['interpolation']).toBe('nearest');
  });

  test('label mode reveals the outline width only when there is an outline to size', async () => {
    await expect(page.getByTestId(`volume-outline-width-${labels}`)).toHaveCount(0);
    await page.getByTestId(`volume-label-mode-both-${labels}`).click();
    expect((await layerState(page, labels))['labelMode']).toBe('both');
    await page.getByTestId(`volume-outline-width-${labels}`).fill('3');
    expect((await layerState(page, labels))['outlineWidthPx']).toBe(3);
  });
});

// ------------------------------------------------------------------------------------------------

test.describe('the §8 histogram widget', () => {
  let id: string;
  let prefix: string;

  test.beforeAll(() => {
    id = fourD;
    prefix = `volume-histogram-${id}`;
  });

  test('the log-y toggle is on by default, because the air peak buries everything else', async () => {
    await expect(page.getByTestId(`${prefix}-logy`)).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId(`${prefix}-logy`).click();
    await expect(page.getByTestId(`${prefix}-logy`)).toHaveAttribute('aria-pressed', 'false');
    await page.getByTestId(`${prefix}-logy`).click();
  });

  test('the three volume presets compute their window from Stats.percentiles', async () => {
    const stats = await datasetStats(page, id);
    const cases: [string, number, number][] = [
      ['p1-p99', stats.percentiles['1'] as number, stats.percentiles['99'] as number],
      ['p50-p99.9', stats.percentiles['50'] as number, stats.percentiles['99.9'] as number],
      ['p95-p99.9', stats.percentiles['95'] as number, stats.percentiles['99.9'] as number],
    ];
    const menu = page.getByTestId(`${prefix}-presets`);
    for (const [preset, lo, hi] of cases) {
      await menu.selectOption(preset);
      const scale = (await layerState(page, id))['scale'] as { lo: number; hi: number };
      expect(scale.lo, preset).toBeCloseTo(lo, 6);
      expect(scale.hi, preset).toBeCloseTo(hi, 6);
      await expect(menu).toHaveValue(preset);
    }
  });

  test('the CT windows lead on a volume with air, stay reachable without it, and Bone sets 600 ± 1400', async () => {
    const ct = await layerIdFor(page, 'ct_hu');
    const ctMenu = page.getByTestId(`volume-histogram-${ct}-presets`);
    const groups = (menu: Locator): Promise<(string | null)[]> =>
      menu.locator('optgroup').evaluateAll((g) => g.map((x) => x.getAttribute('label')));
    expect(await groups(ctMenu)).toEqual(['CT (HU)', 'Percentiles']);
    await ctMenu.selectOption('ct-bone');
    const scale = (await layerState(page, ct))['scale'] as { lo: number; hi: number };
    expect(scale).toMatchObject({ lo: -800, hi: 2000 });
    await expect(page.getByTestId(`volume-wl-${ct}`)).toHaveText('W 2800 L 600');
    await expect(ctMenu).toHaveValue('ct-bone');
    // No air: percentiles first, and Bone is still one pick away.
    const menu = page.getByTestId(`${prefix}-presets`);
    expect(await groups(menu)).toEqual(['Percentiles', 'CT (HU)']);
    await expect(menu.locator('option[value="ct-bone"]')).toHaveCount(1);
    await expect(page.getByTestId(`volume-wl-${id}`)).toContainText('W ');
  });

  test('the strip along x says which colormap it would paint even before it can paint it', async () => {
    await page.getByTestId(`volume-colormap-${id}`).selectOption('turbo');
    await expect(page.getByTestId(`${prefix}-colormap-name`)).toHaveText('turbo');
  });

  for (const location of ['overlapping', 'outside the axis'] as const) {
    test(`all four explicit handles remain independently draggable when ${location}`, async () => {
      await openAdvanced(page, '2d', id);
      await page.getByTestId(`volume-threshold-units-${id}`).selectOption('values');
      const stats = await datasetStats(page, id);
      const span = stats.histogramHi - stats.histogramLo;
      const lo = stats.histogramLo + (location === 'overlapping' ? 0.2 : -0.2) * span;
      const hi = stats.histogramLo + (location === 'overlapping' ? 0.8 : 1.2) * span;
      const cases = [
        ['windowLo', 'scale', 'lo', 0.4],
        ['windowHi', 'scale', 'hi', 0.6],
        ['thresholdLo', 'threshold', 'lo', 0.4],
        ['thresholdHi', 'threshold', 'hi', 0.6],
      ] as const;
      for (const [handle, range, bound, target] of cases) {
        // Matching ranges put contrast and threshold markers at identical x coordinates.
        for (const field of ['scale', 'threshold']) {
          await commitNumber(
            page.getByTestId(`volume-${field}-lo-${id}`),
            String(Math.min(lo, stats.min))
          );
          await commitNumber(page.getByTestId(`volume-${field}-hi-${id}`), String(hi));
          await commitNumber(page.getByTestId(`volume-${field}-lo-${id}`), String(lo));
        }
        for (const marker of ['windowLo', 'windowHi', 'thresholdLo', 'thresholdHi']) {
          const fraction = marker.endsWith('Lo')
            ? location === 'overlapping'
              ? 0.2
              : 0
            : location === 'overlapping'
              ? 0.8
              : 1;
          const line = page.getByTestId(`${prefix}-handle-${marker}`).locator('line');
          expect(Number(await line.getAttribute('x1'))).toBeCloseTo(256 * fraction, 6);
        }
        const before = await layerState(page, id);
        const grab = page.getByTestId(`${prefix}-grab-${handle}`);
        await expect(grab).toBeVisible();
        await grab.scrollIntoViewIfNeeded();
        const grabBox = await grab.boundingBox();
        const plotBox = await page.getByTestId(`${prefix}-plot`).boundingBox();
        if (grabBox === null || plotBox === null) throw new Error('histogram handle has no box');
        const grabX = grabBox.x + grabBox.width / 2;
        const grabY = grabBox.y + grabBox.height / 2;
        // Out-of-range values must still have an on-axis target the user can grab.
        expect(grabX).toBeGreaterThanOrEqual(plotBox.x);
        expect(grabX).toBeLessThanOrEqual(plotBox.x + plotBox.width);
        await page.mouse.move(grabX, grabY);
        await page.mouse.down();
        await page.mouse.move(plotBox.x + target * plotBox.width, grabY, { steps: 4 });
        await page.mouse.up();
        const after = await layerState(page, id);
        const changed = after[range] as { lo: number; hi: number };
        const oppositeBound = bound === 'lo' ? 'hi' : 'lo';
        const oppositeRange = range === 'scale' ? 'threshold' : 'scale';
        expect(Math.abs(changed[bound] - (stats.histogramLo + target * span)), handle).toBeLessThan(
          0.005 * span
        );
        expect(changed[oppositeBound], handle).toBe(oppositeBound === 'lo' ? lo : hi);
        expect(after[oppositeRange], handle).toEqual(before[oppositeRange]);
      }
    });
  }

  test('dragging the window’s low handle lands on the value under the pointer', async () => {
    await openAdvanced(page, '2d', id);
    await commitNumber(
      page.getByTestId(`volume-scale-lo-${id}`),
      String((await datasetStats(page, id)).min)
    );
    await commitNumber(
      page.getByTestId(`volume-scale-hi-${id}`),
      String((await datasetStats(page, id)).max)
    );
    const stats = await datasetStats(page, id);

    // Park the threshold in the top fifth of the axis first. `handleAt` gives a tie to the threshold
    // — the pair that sits *inside* the window is the one on top — so a threshold left near the low
    // end would be the handle this drag grabbed, and the test would be asserting the other feature.
    const span = stats.histogramHi - stats.histogramLo;
    await commitNumber(
      page.getByTestId(`volume-threshold-lo-${id}`),
      String(stats.histogramLo + 0.8 * span)
    );
    await commitNumber(page.getByTestId(`volume-threshold-hi-${id}`), String(stats.histogramHi));
    const plot = page.getByTestId(`${prefix}-plot`);
    // `page.mouse` is in viewport coordinates and the layer panel scrolls, so the widget has to be
    // brought into view before its box means anything. `click()` does this itself; `mouse` cannot.
    await plot.scrollIntoViewIfNeeded();
    const box = await plot.boundingBox();
    if (box === null) throw new Error('the plot has no box');

    // A third of the way across the axis. The axis is `histogramLo … histogramHi` (never the window),
    // which is why this expectation can be computed before the drag rather than read after it.
    const t = 1 / 3;
    const expected = stats.histogramLo + t * (stats.histogramHi - stats.histogramLo);

    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + t * box.width, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();

    const scale = (await layerState(page, id))['scale'] as { lo: number; hi: number };
    // ±0.5 % of the axis: a CSS pixel is worth (hi − lo)/width, and the pointer lands on one.
    const tol = 0.005 * (stats.histogramHi - stats.histogramLo);
    expect(Math.abs(scale.lo - expected)).toBeLessThan(tol);
    expect(scale.hi).toBeCloseTo(stats.max, 6);
  });

  test('dragging a threshold handle moves the threshold and leaves the window alone', async () => {
    await openAdvanced(page, '2d', id);
    const stats = await datasetStats(page, id);
    await commitNumber(page.getByTestId(`volume-threshold-lo-${id}`), String(stats.histogramLo));
    await commitNumber(page.getByTestId(`volume-threshold-hi-${id}`), String(stats.histogramHi));
    const windowBefore = (await layerState(page, id))['scale'];

    const plot = page.getByTestId(`${prefix}-plot`);
    await plot.scrollIntoViewIfNeeded();
    const box = await plot.boundingBox();
    if (box === null) throw new Error('the plot has no box');
    const t = 0.75;
    const expected = stats.histogramLo + t * (stats.histogramHi - stats.histogramLo);

    // Grab the threshold's high handle, which sits at the right edge with the window's.
    await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + t * box.width, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();

    const layer = await layerState(page, id);
    const threshold = layer['threshold'] as { lo: number; hi: number };
    const tol = 0.005 * (stats.histogramHi - stats.histogramLo);
    expect(Math.abs(threshold.hi - expected)).toBeLessThan(tol);
    expect(layer['scale']).toEqual(windowBefore);
  });
});

// ------------------------------------------------------------------------------------------------

test.describe('the R5 Region panel', () => {
  let id: string;
  let ids: number[];

  test.beforeAll(async () => {
    id = labels;
    ids = (await datasetStats(page, id)).labelIds;
  });

  test('a label volume gets a panel; a plain intensity volume does not', async () => {
    await expect(page.getByTestId(`region-panel-${id}`)).toHaveAttribute(
      'data-kind',
      'labelVolume'
    );
    await expect(page.getByTestId(`region-panel-${fourD}`)).toHaveCount(0);
  });

  test('one row per label id in §6.1’s sorted-unique list', async () => {
    await expect(page.getByTestId(`region-list-${id}`)).toHaveAttribute(
      'data-rows',
      String(ids.length)
    );
    for (const labelId of ids) {
      await expect(page.getByTestId(`region-id-${id}-${labelId}`)).toHaveText(String(labelId));
    }
  });

  test('search-as-you-type filters by name and by exact id', async () => {
    const search = page.getByTestId(`region-search-${id}`);
    await search.fill('matter');
    await expect(page.getByTestId(`region-list-${id}`)).toHaveAttribute('data-rows', '2');
    await search.fill('10');
    await expect(page.getByTestId(`region-list-${id}`)).toHaveAttribute('data-rows', '1');
    await expect(page.getByTestId(`region-name-${id}-10`)).toBeVisible();
    await search.fill('');
    await expect(page.getByTestId(`region-list-${id}`)).toHaveAttribute(
      'data-rows',
      String(ids.length)
    );
  });

  test('the eye writes `visibleLabels`, and “all visible” is undefined and not a full list', async () => {
    expect((await layerState(page, id))['visibleLabelsList']).toBeNull();

    await page.getByTestId(`region-eye-${id}-2`).click();
    expect((await layerState(page, id))['visibleLabelsList']).toEqual(ids.filter((x) => x !== 2));
    await expect(page.getByTestId(`region-row-${id}-2`)).toHaveAttribute('data-visible', 'false');

    await page.getByTestId(`region-eye-${id}-2`).click();
    // Back to every id ⇒ §4.4's `undefined`, which is what lets the shader skip the membership test.
    expect((await layerState(page, id))['visibleLabelsList']).toBeNull();
  });

  test('Hide all, Invert and Show all are three patches over the same field', async () => {
    await page.getByTestId(`region-hideAll-${id}`).click();
    expect((await layerState(page, id))['visibleLabelsList']).toEqual([]);

    await page.getByTestId(`region-invert-${id}`).click();
    expect((await layerState(page, id))['visibleLabelsList']).toBeNull();

    await page.getByTestId(`region-eye-${id}-1`).click();
    await page.getByTestId(`region-invert-${id}`).click();
    expect((await layerState(page, id))['visibleLabelsList']).toEqual([1]);

    await page.getByTestId(`region-showAll-${id}`).click();
    expect((await layerState(page, id))['visibleLabelsList']).toBeNull();
  });

  test('Alt-click solos: exactly one id survives, and it is the selected row', async () => {
    await page.getByTestId(`region-name-${id}-3`).click({ modifiers: ['Alt'] });
    expect((await layerState(page, id))['visibleLabelsList']).toEqual([3]);
    await expect(page.getByTestId(`region-row-${id}-3`)).toHaveAttribute('data-selected', 'true');
    await expect(page.getByTestId(`region-row-${id}-1`)).toHaveAttribute('data-selected', 'false');
    await page.getByTestId(`region-showAll-${id}`).click();
  });

  test('a plain click selects one row; ⌘-click adds a second; ⇧-click takes the span', async () => {
    await page.getByTestId(`region-name-${id}-1`).click();
    await expect(page.getByTestId(`region-row-${id}-1`)).toHaveAttribute('data-selected', 'true');

    await page.getByTestId(`region-name-${id}-5`).click({ modifiers: ['ControlOrMeta'] });
    await expect(page.getByTestId(`region-row-${id}-1`)).toHaveAttribute('data-selected', 'true');
    await expect(page.getByTestId(`region-row-${id}-5`)).toHaveAttribute('data-selected', 'true');

    await page.getByTestId(`region-name-${id}-1`).click();
    await page.getByTestId(`region-name-${id}-4`).click({ modifiers: ['Shift'] });
    for (const labelId of [1, 2, 3, 4]) {
      await expect(page.getByTestId(`region-row-${id}-${labelId}`)).toHaveAttribute(
        'data-selected',
        'true'
      );
    }
    await expect(page.getByTestId(`region-row-${id}-5`)).toHaveAttribute('data-selected', 'false');
  });

  test('the per-region opacity slider writes `labelOpacity`, keyed by id', async () => {
    await page.getByTestId(`region-opacity-${id}-2`).fill('0.25');
    expect((await layerState(page, id))['labelOpacity']).toMatchObject({ 2: 0.25 });
  });

  test('the colour picker writes `labelColors`, and clearing it drops the key (R5)', async () => {
    await expect(page.getByTestId(`region-row-${id}-1`)).toHaveAttribute(
      'data-recolorable',
      'true'
    );
    await page.getByTestId(`region-color-${id}-1`).fill('#ff00ff');
    // §4.4's `VolumeLayer.labelColors` — a layer field, so §4.6 round-trips the edit; the dataset's
    // `labelTable` still holds the file's own colour underneath it.
    expect((await layerState(page, id))['labelColors']).toMatchObject({ 1: [1, 0, 1, 1] });
    expect(
      await page.evaluate((layerId) => {
        const state = window.__tetravox?.store.getState();
        const layer = state?.layers.find((l) => l.id === layerId);
        const ds = state?.datasets.find((d) => d.id === layer?.datasetId);
        return ds?.kind === 'volume' ? (ds.labelTable?.byId.get(1)?.color ?? null) : null;
      }, id)
    ).not.toEqual([1, 0, 1, 1]);
    // The swatch shows the override, so the panel and the pane cannot disagree.
    expect(await page.getByTestId(`region-color-${id}-1`).inputValue()).toBe('#ff00ff');
  });

  test('an unnamed id gets a blank swatch, not a colour the pane will not paint', async () => {
    // The stand-in's LUT names 0, 1, 2, 3, 5 and 10; 4 and 6..9 have no `LabelEntry`, and §7.6 says
    // the *engine* paints those from its deterministic palette.
    await expect(page.getByTestId(`region-name-${id}-4`)).toHaveText('Label 4');
    expect(await page.getByTestId(`region-swatch-${id}-4`).getAttribute('style')).toBeNull();
  });

  test('the row count and the double-click centroid come from `Engine.labelCentroids`', async () => {
    // §4.7's producer runs on mount, so the tally is a number and not `—`. The stand-in answers
    // `count = k + 1` for the k-th LUT entry, which is what makes this arithmetic rather than a
    // recording: label 2 is the third entry of the stand-in's table.
    const expected = await page.evaluate(async (layerId) => {
      const rows = (await window.__tetravox?.engine?.labelCentroids(layerId)) ?? [];
      const row = rows.find((r) => r.id === 2);
      return row === undefined ? null : { count: row.count, centroid: row.centroid };
    }, id);
    expect(expected).not.toBeNull();
    await expect(page.getByTestId(`region-tally-${id}-2`)).toHaveText(
      expected!.count.toLocaleString()
    );

    await page.getByTestId(`region-name-${id}-2`).dblclick();
    const cursor = (await page.evaluate(
      () => window.__tetravox?.store.getState().cursor
    )) as number[];
    for (let c = 0; c < 3; c += 1) {
      expect(Math.abs((cursor[c] ?? 0) - (expected!.centroid[c] ?? 0))).toBeLessThan(1e-3);
    }
  });

  test('a click in a pane selects the row under the cursor (R5’s Freeview behaviour)', async () => {
    // The stand-in's `probe` derives a label id from the voxel, so moving the cursor moves the
    // selection — the panel reads `ProbeRow.labelId` and never resolves a voxel itself.
    const selected = await page.evaluate(async (layerId) => {
      const handle = window.__tetravox;
      const store = handle?.store;
      const engine = handle?.engine;
      if (store === undefined || engine === null || engine === undefined)
        throw new Error('no shell');
      // Walk world points until the probe reports a label other than the one already selected.
      const seen: number[] = [];
      for (let k = 0; k < 40; k += 1) {
        engine.setCursor([k * 3, k * 5, k * 7]);
        await new Promise((r) => setTimeout(r, 5));
        const state = store.getState();
        const row = state.cursorProbe?.rows.find((r) => r.layerId === layerId);
        const picked = state.regionSelection[layerId]?.ids ?? [];
        if (row?.labelId !== undefined) seen.push(row.labelId);
        if (picked.length === 1 && picked[0] === row?.labelId) return { ok: true, id: picked[0] };
      }
      return { ok: false, id: null, seen };
    }, id);

    expect(selected.ok, JSON.stringify(selected)).toBe(true);
    await expect(page.getByTestId(`region-row-${id}-${selected.id}`)).toHaveAttribute(
      'data-selected',
      'true'
    );
  });
});

// ------------------------------------------------------------------------------------------------
// §4.4's `VolumeLayer.iso3d` — the **3D surface** switch (directed task 2, 2026-08-28).
//
// Same rule as everything above: press the control a user presses, then read what reached the
// engine's scene. The stand-in engine builds no geometry, which is exactly what makes this a test of
// the *editor* — the pixels are `packages/engine`'s `volume-iso3d.spec.ts`.
// ------------------------------------------------------------------------------------------------

test.describe('the 3D surface switch', () => {
  test('is off until pressed, and opens a scalar volume at its background split', async () => {
    await expect(page.getByTestId(`volume-iso3d-${fourD}`)).toHaveAttribute(
      'data-enabled',
      'false'
    );
    // The controls are hidden while it is off — the switch is the only affordance.
    await expect(page.getByTestId(`volume-iso3d-level-${fourD}`)).toBeHidden();
    expect((await layerState(page, fourD))['iso3d']).toBeUndefined();

    await page.getByTestId(`volume-iso3d-toggle-${fourD}`).click();
    const stats = await datasetStats(page, fourD);
    const iso3d = (await layerState(page, fourD))['iso3d'] as Record<string, unknown>;
    expect(iso3d['enabled']).toBe(true);
    // Derived from the dataset the stand-in produced, never transcribed: §4.4's default for a
    // volume that is not a CT, `p2 + 0.1·(p98 − p2)` (2026-12-12; p95 before).
    const p2 = stats.percentiles['2'] as number;
    const p98 = stats.percentiles['98'] as number;
    expect(iso3d['iso']).toBeCloseTo(p2 + 0.1 * (p98 - p2), 6);
    await expect(page.getByTestId(`volume-iso3d-${fourD}`)).toHaveAttribute('data-enabled', 'true');
  });

  test('the level slider replaces exact input and completed progress is hidden', async () => {
    const stats = await datasetStats(page, fourD);
    const slider = page.getByTestId(`volume-iso3d-level-${fourD}`);
    await expect(slider).toHaveAttribute('min', String(stats.histogramLo));
    await expect(slider).toHaveAttribute('max', String(stats.histogramHi));

    const target = (stats.histogramLo + stats.histogramHi) / 2;
    await expect(page.getByTestId(`volume-iso3d-level-exact-${fourD}`)).toHaveCount(0);
    await slider.fill(String(target));
    await expect(page.getByTestId(`volume-iso3d-progress-${fourD}`)).toHaveCount(0);
    const iso3d = (await layerState(page, fourD))['iso3d'] as Record<string, unknown>;
    expect(iso3d['iso']).toBeCloseTo(target, 6);
    // Everything else survived the patch — a control that rewrote the block would lose the rest.
    expect(iso3d['enabled']).toBe(true);
    expect(iso3d['smooth']).toBe(true);
  });

  test('opacity remains editable while surfaces stay smooth and two-sided', async () => {
    await page.getByTestId(`volume-iso3d-opacity-${fourD}`).fill('0.4');
    await expect(page.getByTestId(`volume-iso3d-smooth-${fourD}`)).toHaveCount(0);
    await expect(page.getByTestId(`volume-iso3d-facemode-${fourD}`)).toHaveCount(0);
    const iso3d = (await layerState(page, fourD))['iso3d'] as Record<string, unknown>;
    expect(iso3d['opacity']).toBeCloseTo(0.4, 6);
    expect(iso3d['smooth']).toBe(true);
    expect(iso3d['faceMode']).toBe('both');
  });

  test('turning it off keeps the settings rather than deleting them', async () => {
    const before = (await layerState(page, fourD))['iso3d'] as Record<string, unknown>;
    await page.getByTestId(`volume-iso3d-toggle-${fourD}`).click();
    const after = (await layerState(page, fourD))['iso3d'] as Record<string, unknown>;
    expect(after).toEqual({ ...before, enabled: false });
    await page.getByTestId(`volume-iso3d-toggle-${fourD}`).click();
    expect((await layerState(page, fourD))['iso3d']).toEqual(before);
  });

  test('a label volume gets no iso slider — it gets one surface per visible region', async () => {
    await page.getByTestId(`volume-iso3d-toggle-${labels}`).click();
    // No single level and no single colour: both would be a lie about what is built.
    await expect(page.getByTestId(`volume-iso3d-level-${labels}`)).toHaveCount(0);
    await expect(page.getByTestId(`volume-iso3d-color-${labels}`)).toHaveCount(0);
    await expect(page.getByTestId(`volume-iso3d-labels-note-${labels}`)).toBeVisible();

    const stats = await datasetStats(page, labels);
    const regions = stats.labelIds.filter((id) => id !== 0).length;
    await expect(page.getByTestId(`volume-iso3d-${labels}`)).toHaveAttribute(
      'data-regions',
      String(regions)
    );
    await expect(page.getByTestId(`volume-iso3d-summary-${labels}`)).toHaveText(
      `${regions} region${regions === 1 ? '' : 's'}`
    );
  });

  test('hiding a region drops its surface, because the volume layer owns them', async () => {
    const stats = await datasetStats(page, labels);
    const first = stats.labelIds.find((id) => id !== 0)!;
    await page.getByTestId(`region-eye-${labels}-${first}`).click();
    const regions = stats.labelIds.filter((id) => id !== 0).length - 1;
    await expect(page.getByTestId(`volume-iso3d-${labels}`)).toHaveAttribute(
      'data-regions',
      String(regions)
    );
  });
});
