/**
 * The interface pictures for `docs/screenshots/2026-08-29/` — the states a `--job` cannot reach
 * because they are UI, not engine: the whole window in both themes (staged mid-analysis: T1, central
 * surfaces carrying a thresholded TI field, the atlas loaded), one volume layer's editor, the region
 * panel, the Settings dialog, the keyboard sheet and the Screenshot export dialog, each cropped to
 * itself.
 *
 * A capture spec, not a gate: it asserts only what it needs to know a picture is of the right thing
 * (the measurement exists, the dialog is open) and that every PNG stays under 1.5 MB. Offscreen
 * (AGENTS rule 8 — never set `TETRAVOX_E2E_HEADED`). Skips, never fails, when `TETRAVOX_TESTDATA`
 * is unset (AGENTS rule 2). Run it alone:
 *
 *   export TETRAVOX_TESTDATA=$PWD/data/ernie          # T1 + labeling (the earlier ernie subset)
 *   export TETRAVOX_FIELD_SURFACE=…/sub-ernie/Simulations/L_Insula/TI/mesh/surfaces/L_Insula_TI_central.msh
 *   export TETRAVOX_ERNIE_FULL=…/sub-ernie            # ernie.msh, central surfaces, EEG positions
 *   export TETRAVOX_SHOT_SCALE=2                      # what the published set wants (Retina)
 *   pnpm --filter @tetravox/app exec playwright test e2e/ui-tour-gallery.spec.ts --project=dev
 *
 * `ui-*` land in `docs/screenshots/2026-08-29/ui/`; `feat-measure`, `feat-coordinates` and
 * `feat-compare-montages` are guide figures and land in `features/` beside the engine captures. `TETRAVOX_SHOT_OUT=<dir>` writes into
 * `<dir>/ui` and `<dir>/features` instead, so a capture is judged before it replaces anything.
 * Without `TETRAVOX_FIELD_SURFACE` the window has no field. The window is 1280x800 CSS px so the
 * panels' text survives the site's 760 px column; `TETRAVOX_SHOT_SCALE` only doubles the raster.
 * The home page's window (`ui-window-open-*`, 1600x900) needs `TETRAVOX_ERNIE_FULL` and skips without it;
 * `ui-window-areas` is the 2x2 window with five labels the spec adds over empty parts of it.
 */

/* eslint-disable no-empty-pattern */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { APP_ROOT, launchApp, packagedUnavailable, shotScale } from './fixtures';
import type { LaunchTarget } from './fixtures';

const ROOT = process.env['TETRAVOX_TESTDATA'] ?? '';
const T1 = join(ROOT, 'm2m_ernie', 'T1.nii.gz');
const LABELS = join(ROOT, 'm2m_ernie', 'segmentation', 'labeling.nii.gz');
// Both hemispheres' central surfaces carrying the L_Insula TI field — only the full SimNIBS subject
// has it (`data/ernie` does not), so it is named on its own.
const FIELD_SURFACE = process.env['TETRAVOX_FIELD_SURFACE'] ?? '';
const SET_DIR =
  process.env['TETRAVOX_SHOT_OUT'] ??
  resolve(APP_ROOT, '..', '..', 'docs', 'screenshots', '2026-08-29');
const UI_DIR = join(SET_DIR, 'ui');
const FEATURES_DIR = join(SET_DIR, 'features');
const MEDIA_DIR = process.env['TETRAVOX_SHOT_OUT']
  ? join(SET_DIR, 'media')
  : resolve(APP_ROOT, '..', '..', 'docs', 'media');
const NEUTRAL_HOME = '/tmp/tetravox';
// The cap is per pixel, not per file: at `TETRAVOX_SHOT_SCALE=2` a window shot legitimately carries
// four times the pixels, and a fixed 1.5 MB would fail on the sharper picture the flag exists to take.
const SCALE = shotScale();
// Small enough that the panels' text survives the site's 760 px column; the raster comes from SCALE.
const WINDOW: [number, number] = [1280, 800];
const MAX_BYTES = 1.5 * 1024 * 1024 * SCALE * SCALE;

test.describe.configure({ mode: 'serial' });
test.setTimeout(600_000);

let app: ElectronApplication;
let page: Page;

async function settled(p: Page): Promise<void> {
  await p.evaluate(async () => {
    await window.__tetravox?.engine?.whenSettled();
  });
  // `.tvx-btn` carries a 150 ms colour transition (see theme.spec.ts).
  await p.waitForTimeout(400);
}

async function shot(name: string, target: Page | Locator = page, dir = UI_DIR): Promise<void> {
  const file = join(dir, `${name}.png`);
  mkdirSync(dir, { recursive: true });
  await settled(page);
  await target.screenshot({ path: file });
  expect(statSync(file).size, `${name}.png over 1.5 MB`).toBeLessThanOrEqual(MAX_BYTES);
}

async function openSettings(tab: 'appearance' | 'capture' | 'paths' | 'startup'): Promise<void> {
  if ((await page.locator('[data-testid="settings-panel-appearance"]').count()) === 0) {
    await page.click('[data-testid="settings-button"]');
  }
  await page.click(`[data-testid="settings-tab-${tab}"]`);
  await expect(page.locator(`[data-testid="settings-panel-${tab}"]`)).toBeVisible();
}

async function setTheme(theme: 'light' | 'dark'): Promise<void> {
  await openSettings('appearance');
  await page.click(`[data-testid="theme-${theme}"]`);
  await expect(page.locator('[data-testid="theme-group"]')).toHaveAttribute(
    'data-theme-resolved',
    theme
  );
  await page.click('[data-testid="settings-close"]');
  // Wait for the CSS transitions to land on the theme's real panel colour (theme.spec.ts's
  // EXPECTED table) — the first light capture otherwise catches the toolbar mid-fade.
  const panel = theme === 'light' ? 'rgb(238, 241, 245)' : 'rgb(30, 33, 38)';
  await expect
    .poll(() =>
      page.locator('[data-testid="toolbar"]').evaluate((el) => getComputedStyle(el).backgroundColor)
    )
    .toBe(panel);
  await page.waitForTimeout(300);
}

async function layerIds(): Promise<{ id: string; kind: string; name: string }[]> {
  return page.evaluate(() =>
    (window.__tetravox?.store.getState().layers ?? []).map((l) => ({
      id: l.id,
      kind: l.kind,
      name: l.name,
    }))
  );
}

let launchedAs: LaunchTarget;

async function launch(target: LaunchTarget): Promise<void> {
  launchedAs = target;
  // Folders with no user or machine in them: the Settings and Sample data footers print these.
  app = await launchApp(target, {
    search: 'engine=real',
    env: { TETRAVOX_HOME: NEUTRAL_HOME, TETRAVOX_SAMPLE_DIR: `${NEUTRAL_HOME}/sample-data` },
  });
  page = await app.firstWindow();
  await page.waitForSelector('[data-testid="shell"][data-ready="true"]', { timeout: 60_000 });
}

/** Open files the way the Open dialog does (measure.spec.ts), a label volume with its LUT. */
async function openFiles(files: string[]): Promise<void> {
  await page.evaluate(async (paths: string[]) => {
    const tv = window.__tetravox;
    if (tv?.controller == null) throw new Error('no shell');
    for (const path of paths) {
      const allowed = await window.tetravox.allowPath(path);
      if (allowed === null) throw new Error(`main refused ${path}`);
      let lut: string | null = null;
      if (path.endsWith('labeling.nii.gz')) {
        const cand = allowed.path.replace(/labeling\.nii\.gz$/, 'labeling_LUT.txt');
        lut = (await window.tetravox.allowPath(cand))?.path ?? null;
      }
      tv.controller.open([
        {
          name: allowed.path.split('/').pop() ?? allowed.path,
          path: allowed.path,
          source: {
            kind: 'path',
            path: allowed.path,
            ...(lut === null ? {} : { sidecars: { lut } }),
          },
        },
      ]);
    }
  }, files);
  await page.waitForFunction(
    (n) => {
      const s = window.__tetravox?.store.getState();
      return (
        (s?.layers ?? []).length >= n &&
        (s?.loads ?? []).every((c) => c.state !== 'queued' && c.state !== 'loading')
      );
    },
    files.length,
    { timeout: 420_000 }
  );
}

async function windowSize(w: number, h: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(size[0]!, size[1]!);
    },
    [w, h]
  );
}

/** A three-quarter 3D camera: azimuth from the front (90 = from the left), elevation up. */
async function aim(az: number, el: number, target: number[], distance: number): Promise<void> {
  await page.evaluate(
    ({ az, el, target, distance }) => {
      const engine = window.__tetravox!.engine!;
      const a = (az * Math.PI) / 180;
      const e = (el * Math.PI) / 180;
      const back = [-Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)];
      const norm = (v: number[]): number[] => v.map((x) => x / Math.hypot(...v));
      const right = norm([-back[1]!, back[0]!, 0]);
      const up = [
        back[1]! * right[2]! - back[2]! * right[1]!,
        back[2]! * right[0]! - back[0]! * right[2]!,
        back[0]! * right[1]! - back[1]! * right[0]!,
      ];
      // Rotation matrix columns (right, up, back) to a quaternion; trace is positive for these views.
      const w = Math.sqrt(1 + right[0]! + up[1]! + back[2]!) / 2;
      const rotation: [number, number, number, number] = [
        (up[2]! - back[1]!) / (4 * w),
        (back[0]! - right[2]!) / (4 * w),
        (right[1]! - up[0]!) / (4 * w),
        w,
      ];
      const v3 = engine.views.find((v) => v.id === 'view3d') as { camera: object } | undefined;
      engine.setView('view3d', {
        camera: { ...v3?.camera, rotation, target, distance, fovYDeg: 30 },
      } as never);
    },
    { az, el, target, distance }
  );
}

/** The 3D pane faces the field's hot spot; set last, after the clicks that re-lay the panes out. */
async function aimWindow(): Promise<void> {
  await aim(58, 14, [0, 6, 18], 610);
  await page.evaluate(() => {
    const engine = window.__tetravox!.engine!;
    const field = engine.scene.layers.find((l) => l.name.startsWith('TI_max'));
    if (field !== undefined) engine.setActiveLayer(field.id);
  });
}

test.beforeAll(async ({}, workerInfo) => {
  test.skip(ROOT === '', 'TETRAVOX_TESTDATA is unset');
  test.skip(!existsSync(T1) || !existsSync(LABELS), 'ernie T1 / labeling missing');
  const target = workerInfo.project.name as LaunchTarget;
  const blocked = target === 'packaged' ? packagedUnavailable() : null;
  test.skip(blocked !== null, blocked ?? '');

  await launch(target);

  await openFiles([T1, LABELS, ...(FIELD_SURFACE !== '' ? [FIELD_SURFACE] : [])]);
  await app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(size[0]!, size[1]!);
  }, WINDOW);
  // Mid-analysis: the T1 windowed to keep the white matter's texture (docs brief: WM p99 is 24,827),
  // the atlas as a quiet outline, and the TI field on the central surfaces at its own 90th
  // percentile over a grey cortex, the crosshair on the hot spot.
  await page.evaluate(() => {
    const tv = window.__tetravox!;
    const engine = tv.engine!;
    const s = tv.store.getState();
    if (s.leftPanelCollapsed) tv.store.setState({ leftPanelCollapsed: false });
    if (s.rightPanelCollapsed) tv.store.setState({ rightPanelCollapsed: false });
    // The narrowest read-out leaves the most width to the tall 3D pane.
    tv.store.setState({ rightPanelWidth: 288 });
    const t1 = s.layers.find((l) => l.name.startsWith('T1'));
    if (t1 !== undefined) {
      engine.updateLayer(t1.id, {
        scale: { kind: 'linear', lo: 1500, hi: 24800 },
        showColorbar: false,
      });
    }
    const labels = s.layers.find((l) => l.name.startsWith('labeling'));
    // Loaded for the region panel and the cursor's label readout; its outlines would bury the slices.
    if (labels !== undefined)
      engine.updateLayer(labels.id, { labelMode: 'outline', visible: false });
    const surf = s.layers.find((l) => l.kind === 'surface');
    if (surf !== undefined) {
      const grey: [number, number, number, number] = [0.8, 0.78, 0.75, 1];
      engine.updateLayer(surf.id, {
        name: 'Cortex',
        colorMode: 'solid',
        solidColor: grey,
        showColorbar: false,
        contoursIn2D: true,
        contourWidthPx: 1.5,
        contourColor: [0.94, 0.92, 0.88, 1],
      });
      const ds = (engine.scene.layers.find((l) => l.id === surf.id) as { datasetId: string })
        .datasetId;
      engine.addLayer({
        datasetId: ds,
        kind: 'surface',
        name: 'TI_max (V/m)',
        colorMode: 'overlay',
        overlay: { name: 'TI_max', component: 'mag' },
        colormap: 'magma',
        scale: { kind: 'linear', lo: 0.04, hi: 0.12 },
        threshold: { lo: 0.064, hi: 1e9, symmetric: false, mode: 'hide', softEdge: 0 },
        showColorbar: true,
        contoursIn2D: false,
      } as never);
      // A surface's 2D presence is a flat outline, so the field (and its colour bar) is 3D-only.
      const field = engine.scene.layers.at(-1)!.id;
      for (const id of ['axial', 'coronal', 'sagittal']) {
        const v = engine.views.find((x) => x.id === id) as { camera: { center: number[] } };
        engine.setView(id, {
          layerVisibility: { [field]: false },
          camera: { center: v.camera.center, mmPerPx: 0.42 },
        } as never);
      }
    }
    engine.setCursor([-30, 43, 26]);
    // The load cards are a transient progress list; a tour shot wants the panel, not the receipts.
    tv.store.setState({ loads: [] });
  });
  await setTheme('dark');
  await page.click('[data-testid="layout-1+3"]');
  // Only the field's controls open, so the panel reads as a list of four layers and one editor.
  for (const l of await layerIds()) {
    const open = (await page.locator(`[data-testid="layer-body-${l.id}"]`).count()) > 0;
    if (open !== l.name.startsWith('TI_max')) {
      await page.click(`[data-testid="layer-disclosure-${l.id}"]`);
    }
  }
  await aimWindow();
});

test.afterAll(async () => {
  await app?.close();
});

test('the whole window, dark', async () => {
  // The offscreen window only repaints on a change, so the camera is set again right before.
  await aimWindow();
  await shot('ui-window-dark');
});

test('the layer panel and the region list', async () => {
  // Taller and wider than the window shot, so one layer's whole editor and full region names fit;
  // the crop keeps the picture to the thing it documents.
  await app.evaluate(({ BrowserWindow }, h) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1280, h);
  }, 1500);
  await page.evaluate(() => window.__tetravox!.store.setState({ leftPanelWidth: 360 }));
  const layers = await layerIds();
  const t1 = layers.find((l) => l.name.startsWith('T1'))!;
  const labels = layers.find((l) => l.name.startsWith('labeling'))!;
  const openOnly = async (id: string): Promise<void> => {
    for (const l of layers) {
      const open = (await page.locator(`[data-testid="layer-body-${l.id}"]`).count()) > 0;
      if (open !== (l.id === id)) await page.click(`[data-testid="layer-disclosure-${l.id}"]`);
    }
    await page.evaluate((x) => window.__tetravox!.engine!.setActiveLayer(x), id);
  };
  await openOnly(t1.id);
  await expect(page.locator(`[data-testid="volume-histogram-${t1.id}-plot"]`)).toBeVisible();
  await page.locator(`[data-testid="layer-row-${t1.id}"]`).scrollIntoViewIfNeeded();
  await shot('ui-layer-panel', page.locator(`[data-testid="layer-row-${t1.id}"]`));

  await openOnly(labels.id);
  const region = page.locator(`[data-testid="region-panel-${labels.id}"]`);
  await expect(region).toBeVisible();
  await region.scrollIntoViewIfNeeded();
  await shot('ui-region-panel', region);

  await openOnly(layers.find((l) => l.name.startsWith('TI_max'))?.id ?? t1.id);
  await page.evaluate(() => window.__tetravox!.store.setState({ leftPanelWidth: 288 }));
  await app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(size[0]!, size[1]!);
  }, WINDOW);
});

test('the coordinate bar, with the template readout', async () => {
  // Selecting a template space is what loads the SimNIBS `toMNI/` warp, so the readout below the
  // bar fills in a second or two later. It stays "unavailable" on a subject without `toMNI/`.
  const options = await page.locator('[data-testid="coord-space"] option').evaluateAll((els) =>
    els.map((el) => ({
      value: (el as HTMLOptionElement).value,
      disabled: (el as HTMLOptionElement).disabled,
    }))
  );
  const mni = options.find((o) => o.value.startsWith('mni') && !o.disabled);
  if (mni !== undefined) {
    await page.selectOption('[data-testid="coord-space"]', mni.value);
    await page.waitForTimeout(4000);
  }
  await shot('feat-coordinates', page.locator('[data-testid="coord-bar"]'), FEATURES_DIR);
});

test('a length and an angle drawn on a slice', async () => {
  // Two measurements people make: the callosal angle, on the coronal slice through the ventricles,
  // and the width of the brain, on the axial one. No crosshair, so the two lines read alone.
  const stage = (cursor: [number, number, number], mmPerPx: number) =>
    page.evaluate(
      ([at, mm]) => {
        const engine = window.__tetravox!.engine!;
        engine.setCursor(at);
        for (const id of ['axial', 'coronal', 'sagittal']) {
          const v = engine.views.find((x) => x.id === id) as { camera: { center: number[] } };
          engine.setView(id, { camera: { center: v.camera.center, mmPerPx: mm } } as never);
        }
      },
      [cursor, mmPerPx] as const
    );
  await page.click('[data-testid="layout-2x2"]');
  await page.click('[data-testid="crosshair-toggle"]');
  await stage([2, 4, 18], 0.3);
  await settled(page);
  await page.locator('[data-testid="annotate-menu"]').click();
  await page.locator('[data-testid="annotate-menu-measure"]').click();
  const box = (await page.locator('[data-testid="engine-canvas"]').boundingBox())!;
  /** Clicks a pane at in-plane world mm: axial (x, y) top left of the 2x2, coronal (x, z) top right. */
  const clickMm = async (id: 'axial' | 'coronal', u: number, v: number): Promise<void> => {
    const mid = [
      box.x + box.width * (id === 'axial' ? 0.25 : 0.75),
      box.y + box.height / 4,
    ] as const;
    await page.mouse.move(...mid);
    await settled(page);
    const { at, mm } = await page.evaluate((view) => {
      const tv = window.__tetravox!;
      const { camera } = tv.engine!.views.find((x) => x.id === view) as {
        camera: { mmPerPx: number };
      };
      return { at: tv.store.getState().hover!, mm: camera.mmPerPx * window.devicePixelRatio };
    }, id);
    const up = id === 'axial' ? at[1] : at[2];
    await page.mouse.click(mid[0] + (u - at[0]) / mm, mid[1] - (v - up) / mm);
  };
  const measured = () =>
    page.evaluate(() =>
      (window.__tetravox?.store.getState().measurements ?? []).map((m) => ({
        kind: m.kind,
        points: m.points.map((p) => p.map((c) => Math.round(c))),
      }))
    );
  // Along each ventricle's roof to where the two lines meet; the third click makes it an angle.
  await clickMm('coronal', -14, 37);
  await clickMm('coronal', 2, 24.7);
  await clickMm('coronal', 19, 36);
  await expect.poll(async () => (await measured())[0]?.kind).toBe('angle');
  await clickMm('axial', -63, 6);
  await clickMm('axial', 67.5, 6);
  await expect.poll(async () => (await measured()).length).toBe(2);
  expect((await measured()).map((m) => m.points)).toEqual([
    [
      [-14, 4, 37],
      [2, 4, 25],
      [19, 4, 36],
    ],
    [
      [-63, 6, 18],
      [68, 6, 18],
    ],
  ]);
  await shot('feat-measure', page, FEATURES_DIR);
  // Later captures (the screenshot preview, the light window) want none of this.
  await page.click('[data-testid="measure-clear-all"]');
  await page.locator('[data-testid="annotate-menu"]').click();
  await page.locator('[data-testid="annotate-menu-measure"]').click();
  await page.click('[data-testid="crosshair-toggle"]');
  await stage([-30, 43, 26], 0.42);
  await page.click('[data-testid="layout-1+3"]');
});

test('the settings dialog', async () => {
  await openSettings('appearance');
  await shot('ui-settings', page.locator('[data-testid="settings-dialog"] > div'));
  await page.click('[data-testid="settings-close"]');
});

test('the sample data dialog', async () => {
  // Taller, so the second row of cards shows; nothing is downloaded to draw the dialog.
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 1180);
  });
  await page.click('[data-testid="app-menu"]');
  await page.click('[data-testid="app-menu-sample-data"]');
  await expect(page.locator('[data-testid="sample-cache-dir"]')).toContainText(NEUTRAL_HOME);
  await page.waitForTimeout(800);
  await shot(
    'sample-data-dialog',
    page.locator('[data-testid="sample-data-dialog"] > div'),
    MEDIA_DIR
  );
  await page.click('[data-testid="sample-close"]');
  await app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(size[0]!, size[1]!);
  }, WINDOW);
});

test('the tabbed keyboard sheet', async () => {
  await page.click('[data-testid="keyboard-help-button"]');
  await expect(page.locator('[data-testid="keyboard-help"]')).toBeVisible();
  await page.click('[data-testid="keymap-tab-view"]');
  await shot('ui-keymap-tabs', page.locator('[data-testid="keyboard-help"] > div'));
  await page.click('[data-testid="keyboard-help-close"]');
});

test('the screenshot export dialog', async () => {
  await page.click('[data-testid="screenshot-menu"]');
  await expect(page.locator('[data-testid="screenshot-save"]')).toBeVisible();
  // The preview pane is empty until asked; a tour shot should show the rendered figure.
  await page.click('[data-testid="screenshot-preview"]');
  await expect(page.locator('[data-testid="screenshot-preview-image"]')).toBeVisible({
    timeout: 30_000,
  });
  await page.waitForTimeout(1000);
  await shot('ui-screenshot-dialog', page.locator('[data-testid="screenshot-dialog"] > div'));
  await page.click('[data-testid="screenshot-cancel"]');
});

test('the whole window, light', async () => {
  await setTheme('light');
  await expect
    .poll(() => page.evaluate(() => document.documentElement.getAttribute('data-theme')))
    .toBe('light');
  // The offscreen window only repaints the DOM when something reflows; an attribute-only theme
  // switch otherwise leaves the capture showing the previous theme's panels.
  await page.click('[data-testid="layout-2x2"]');
  await page.waitForTimeout(400);
  await page.click('[data-testid="layout-1+3"]');
  await page.waitForTimeout(1500);
  // Playwright's CDP screenshot keeps serving the pre-theme raster of the panels in this
  // offscreen window, so the light shot is taken through Electron's own `capturePage`.
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    const image = await win.capturePage();
    return image.toPNG().toString('base64');
  });
  mkdirSync(UI_DIR, { recursive: true });
  writeFileSync(join(UI_DIR, 'ui-window-light.png'), Buffer.from(png, 'base64'));
  expect(statSync(join(UI_DIR, 'ui-window-light.png')).size).toBeLessThanOrEqual(MAX_BYTES);
  await setTheme('dark');
});

// First steps (website/get-started.md, steps 3 to 5), done the way the page says, on the samples
// themselves: copied from the staged store (`scripts/sample-data/stage.py` → `data/sample-store`)
// into the neutral cache, so Open needs no network. Last, because a sample replaces the scene.
const STORE = resolve(APP_ROOT, '..', '..', 'data', 'sample-store');
const CATALOG = JSON.parse(
  readFileSync(resolve(APP_ROOT, 'src', 'shared', 'sample-catalog.json'), 'utf8')
) as { samples: { id: string; files: { name: string; sha256: string }[] }[] };

function stageSample(id: string): boolean {
  const sample = CATALOG.samples.find((s) => s.id === id);
  if (sample === undefined || !sample.files.every((f) => existsSync(join(STORE, f.sha256)))) {
    return false;
  }
  const dir = join(NEUTRAL_HOME, 'sample-data', id);
  mkdirSync(dir, { recursive: true });
  for (const f of sample.files) copyFileSync(join(STORE, f.sha256), join(dir, f.name));
  return true;
}

async function openSample(id: string): Promise<void> {
  // A scene's name joins the toolbar, which wraps at the window shot's 1280 px.
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(1400, 860);
  });
  const before = (await layerIds()).map((l) => l.id);
  await page.click('[data-testid="app-menu"]');
  await page.click('[data-testid="app-menu-sample-data"]');
  await page.click(`[data-testid="sample-open-${id}"]`);
  await expect(page.locator('[data-testid="sample-data-dialog"]')).toBeHidden();
  // The scene replaces what was open: wait for none of the old layers and every load settled.
  await page.waitForFunction(
    (old) => {
      const s = window.__tetravox?.store.getState();
      const layers = s?.layers ?? [];
      return (
        layers.length > 0 &&
        layers.every((l) => !old.includes(l.id)) &&
        (s?.loads ?? []).every((c) => c.state !== 'queued' && c.state !== 'loading')
      );
    },
    before,
    { timeout: 420_000 }
  );
  await settled(page);
  await page.evaluate(() => window.__tetravox!.store.setState({ loads: [] }));
}

async function openEditor(id: string): Promise<void> {
  if ((await page.locator(`[data-testid="layer-body-${id}"]`).count()) === 0) {
    await page.click(`[data-testid="layer-disclosure-${id}"]`);
  }
}

/** Where a colour shows in a pane, in page px: a real click needs a target the reader can see. */
async function findColour(cell: string, test: string): Promise<[number, number]> {
  const box = (await page.locator(`[data-testid="view-cell-${cell}"]`).boundingBox())!;
  const hit = await app.evaluate(
    async ({ BrowserWindow }, { box, test }) => {
      const rect = {
        x: Math.round(box.x),
        y: Math.round(box.y),
        width: Math.round(box.width),
        height: Math.round(box.height),
      };
      const img = await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(rect);
      const { width, height } = img.getSize();
      const px = img.toBitmap(); // BGRA
      const match = new Function('r', 'g', 'b', `return ${test};`) as (
        r: number,
        g: number,
        b: number
      ) => boolean;
      let sx = 0;
      let sy = 0;
      let n = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const o = 4 * (y * width + x);
          if (match(px[o + 2]!, px[o + 1]!, px[o]!)) {
            sx += x;
            sy += y;
            n++;
          }
        }
      }
      return n === 0
        ? null
        : { x: (sx / n) * (rect.width / width), y: (sy / n) * (rect.height / height) };
    },
    { box, test }
  );
  if (hit === null) throw new Error(`no ${test} in ${cell}`);
  return [box.x + hit.x, box.y + hit.y];
}

/** Wait until a pane's pixels stop changing: a mesh's slice cut can land after the store settles. */
async function holdsStill(cell: string): Promise<void> {
  const pane = page.locator(`[data-testid="view-cell-${cell}"]`);
  let last = await pane.screenshot();
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(500);
    const next = await pane.screenshot();
    if (next.equals(last) && i >= 3) return;
    last = next;
  }
  throw new Error(`${cell} never held still`);
}

/** Step 3 of First steps: the T1 row, its editor, Contrast Low 1500 and High 24800. */
async function windowT1(id: string): Promise<void> {
  await page.click(`[data-testid="layer-name-${id}"]`);
  await openEditor(id);
  for (const [edge, value] of [
    ['lo', '1500'],
    ['hi', '24800'],
  ] as const) {
    const field = page.locator(`[data-testid="volume-scale-${edge}-${id}"]`);
    await field.fill(value);
    await field.press('Enter');
  }
  await page.click(`[data-testid="layer-disclosure-${id}"]`);
}

/** Where the pixel with the highest `score` among those passing `test` is in a pane, in page px. */
async function brightest(cell: string, test: string, score: string): Promise<[number, number]> {
  const box = (await page.locator(`[data-testid="view-cell-${cell}"]`).boundingBox())!;
  const best = await app.evaluate(
    async ({ BrowserWindow }, { box, test, score }) => {
      const rect = {
        x: Math.round(box.x),
        y: Math.round(box.y),
        width: Math.round(box.width),
        height: Math.round(box.height),
      };
      const img = await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(rect);
      const { width, height } = img.getSize();
      const px = img.toBitmap();
      const ok = new Function('r', 'g', 'b', `return ${test};`) as (...v: number[]) => boolean;
      const sc = new Function('r', 'g', 'b', `return ${score};`) as (...v: number[]) => number;
      let top = -Infinity;
      let best: { x: number; y: number } | null = null;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const o = 4 * (y * width + x);
          const [R, G, B] = [px[o + 2]!, px[o + 1]!, px[o]!];
          if (!ok(R, G, B)) continue;
          const v = sc(R, G, B);
          if (v > top) {
            top = v;
            best = { x: (x * rect.width) / width, y: (y * rect.height) / height };
          }
        }
      }
      return best;
    },
    { box, test, score }
  );
  if (best === null) throw new Error(`no ${test} in ${cell}`);
  return [box.x + best.x, box.y + best.y];
}

test('first steps: both thalami found and shown alone', async () => {
  test.skip(!stageSample('ernie-tissues'), 'data/sample-store has no ernie-tissues');
  await openSample('ernie-tissues');
  const layers = await layerIds();
  const t1 = layers.find((l) => l.name.startsWith('T1'))!;
  const labels = layers.find((l) => l.name.startsWith('labeling'))!;
  await windowT1(t1.id);
  // Step 4: search, Alt-click the left thalamus, the right one's eye, then click it in a slice.
  await openEditor(labels.id);
  await page.fill(`[data-testid="region-search-${labels.id}"]`, 'thal');
  const row = (name: string) =>
    page.locator(`[data-testid^="region-row-${labels.id}-"]`, { hasText: name });
  await row('Left-Thalamus')
    .locator('[data-testid^="region-name-"]')
    .click({ modifiers: ['Alt'] });
  await row('Right-Thalamus').locator('[data-testid^="region-eye-"]').click();
  await settled(page);
  const [x, y] = await findColour('sagittal', 'g > r + 30 && g > b + 30');
  await page.mouse.click(x, y);
  await page.locator(`[data-testid="region-panel-${labels.id}"]`).scrollIntoViewIfNeeded();
  await shot('ui-steps-atlas');
});

test('first steps: a field on the grey matter', async () => {
  test.skip(!stageSample('ernie-ti'), 'data/sample-store has no ernie-ti');
  await openSample('ernie-ti');
  const layers = await layerIds();
  const mesh = layers.find((l) => l.kind === 'mesh')!;
  const t1 = layers.find((l) => l.name.startsWith('T1'))!;
  await holdsStill('axial');
  // Step 3's contrast first, as the page has it.
  await windowT1(t1.id);
  await holdsStill('axial');
  // Step 5: the mesh row, its editor, Colormap inferno.
  await page.click(`[data-testid="layer-name-${mesh.id}"]`);
  await openEditor(mesh.id);
  await page.selectOption(`[data-testid="mesh-colormap-${mesh.id}"]`, 'inferno');
  await page.locator(`[data-testid="mesh-colormap-${mesh.id}"]`).scrollIntoViewIfNeeded();
  await holdsStill('axial');
  // The hot spot: the brightest field pixel in the coronal pane (inferno runs to yellow-white).
  const hot = 'Math.max(r, g, b) - Math.min(r, g, b) > 40 && r > 200';
  await page.mouse.click(...(await brightest('coronal', hot, 'r + g')));
  await holdsStill('axial');
  await shot('ui-steps-field');
});

// The home page's window: several kinds of file open at one crosshair — a volume, a head mesh
// reduced to a see-through scalp, both central surfaces and electrode positions. A fresh launch,
// so nothing of the tour's scene comes along. The surfaces and the 10-20 file live only in the
// full SimNIBS subject (`TETRAVOX_ERNIE_FULL`, e.g. `…/derivatives/SimNIBS/sub-ernie`).
const FULL = process.env['TETRAVOX_ERNIE_FULL'] ?? '';
const OPEN_FILES = [
  T1,
  join(FULL, 'm2m_ernie', 'ernie.msh'),
  join(FULL, 'm2m_ernie', 'surfaces', 'lh.central.gii'),
  join(FULL, 'm2m_ernie', 'surfaces', 'rh.central.gii'),
  join(FULL, 'm2m_ernie', 'eeg_positions', 'EEG10-20_Okamoto_2004.geo'),
];

/** The whole window through Electron's own capture: Playwright's keeps a stale raster offscreen. */
async function captureWindow(name: string, dir = UI_DIR): Promise<void> {
  await settled(page);
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const image = await BrowserWindow.getAllWindows()[0]!.webContents.capturePage();
    return image.toPNG().toString('base64');
  });
  const file = join(dir, `${name}.png`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, Buffer.from(png, 'base64'));
  expect(statSync(file).size).toBeLessThanOrEqual(MAX_BYTES * 1.5);
}

async function relaunch(): Promise<void> {
  await app.close();
  await launch(launchedAs);
  await setTheme('dark');
}

test('the window with several kinds of file open', async () => {
  test.skip(!OPEN_FILES.every((f) => existsSync(f)), 'TETRAVOX_ERNIE_FULL is unset or incomplete');
  await relaunch();
  await openFiles(OPEN_FILES);
  await windowSize(1600, 900);
  await page.evaluate(() => {
    const tv = window.__tetravox!;
    const engine = tv.engine!;
    const layers = tv.store.getState().layers;
    const by = (p: string) => layers.find((l) => l.name.startsWith(p))!.id;
    engine.updateLayer(by('T1'), {
      scale: { kind: 'linear', lo: 1500, hi: 24800 },
      showColorbar: false,
      showIn3D: false,
    } as never);
    // The head mesh as a glass scalp: every tissue hidden but the scalp (tag 5 / 1005), 20 % opaque,
    // and nothing of it in the slices, which keep the T1 and the two outlines.
    const tags = [1, 2, 3, 5, 6, 7, 8, 9, 10];
    const tagStyle: Record<string, object> = {};
    for (const t of [...tags.flatMap((t) => [t, 1000 + t]), 1099]) {
      tagStyle[String(t)] =
        t % 1000 === 5
          ? { visible: true, opacity: 0.18, color: [0.93, 0.8, 0.7, 1] }
          : { visible: false, opacity: 1 };
    }
    engine.updateLayer(by('ernie.msh'), {
      colorMode: 'tag',
      tagStyle,
      fillIn2D: false,
      contoursIn2D: false,
    } as never);
    const gold = [0.98, 0.8, 0.3, 1];
    const blue = [0.45, 0.78, 0.95, 1];
    for (const [name, c] of [
      ['lh.central', gold],
      ['rh.central', blue],
    ] as const) {
      engine.updateLayer(by(name), {
        colorMode: 'solid',
        solidColor: c,
        contoursIn2D: true,
        contourColor: c,
        contourWidthPx: 1.25,
        showColorbar: false,
      } as never);
    }
    // The net opens as EEG electrodes (a person's open); 6 mm so foot and cap read at the home page's 1280 px.
    engine.updateLayer(by('EEG10-20'), {
      labels: [],
      color: [0.36, 0.84, 0.62, 1],
      radiusMm: 6,
    } as never);
    engine.setCursor([-20, 8, 22]);
    tv.store.setState({ loads: [], rightPanelWidth: 288 });
  });
  await page.click('[data-testid="layout-1+3"]');
  // The five files as one list, only the T1's editor open (its window is the one set above).
  for (const l of await layerIds()) {
    const open = (await page.locator(`[data-testid="layer-body-${l.id}"]`).count()) > 0;
    if (open !== l.name.startsWith('T1')) {
      await page.click(`[data-testid="layer-disclosure-${l.id}"]`);
    }
  }
  await page.evaluate(() => {
    const tv = window.__tetravox!;
    const t1 = tv.store.getState().layers.find((l) => l.name.startsWith('T1'))!;
    tv.engine!.setActiveLayer(t1.id);
  });
  await aim(25, 15, [0, 10, 5], 540);
  await captureWindow('ui-window-open-dark');
  await setTheme('light');
  await page.click('[data-testid="layout-2x2"]');
  await page.click('[data-testid="layout-1+3"]');
  await aim(25, 15, [0, 10, 5], 540);
  await page.waitForTimeout(1000);
  await captureWindow('ui-window-open-light');
  await setTheme('dark');
});

// The guide's Compare figure: one slice of the head under two temporal-interference montages, on one
// scale. The fields are the grey-matter volumes TI-Toolbox writes; a scan's colour bar prints its
// spatial unit, so the bars are off and the caption gives the scale.
const COMPARE = [
  { file: T1, name: 'T1' },
  {
    file: join(FULL, 'Simulations/TI_mix_demo/TI/niftis/grey_TI_mix_demo_TI_subject_TI_max.nii.gz'),
    name: 'Insula montage',
  },
  {
    file: join(ROOT, 'Simulations/Thalamus/TI/niftis/grey_Thalamus_TI_subject_TI_max.nii.gz'),
    name: 'Thalamus montage',
  },
];

test('one slice under two montages, in Compare', async () => {
  test.skip(!COMPARE.every((c) => existsSync(c.file)), 'a simulation of the two is missing');
  await relaunch();
  await openFiles(COMPARE.map((c) => c.file));
  await windowSize(WINDOW[0], WINDOW[1]);
  const ids = await page.evaluate((files) => {
    const tv = window.__tetravox!;
    const engine = tv.engine!;
    tv.store.setState({ loads: [], leftPanelCollapsed: true, rightPanelWidth: 288 });
    return files.map((c, i) => {
      const base = c.file.split('/').pop()!;
      const id = engine.scene.layers.find((l) => l.name === base)!.id;
      engine.updateLayer(id, {
        name: c.name,
        showColorbar: false,
        ...(i === 0
          ? { scale: { kind: 'linear', lo: 1500, hi: 24800 } }
          : {
              colormap: 'inferno',
              scale: { kind: 'linear', lo: 0.04, hi: 0.16 },
              threshold: { lo: 0.07, hi: 1e9, symmetric: false, mode: 'hide', softEdge: 0 },
              interpolation: 'linear',
            }),
      } as never);
      return id;
    });
  }, COMPARE);
  await page.click('[data-testid="layout-compare"]');
  // The guide's own steps: a digit puts a layer in that pane, Shift adds one on top.
  for (const [pane, layers] of [
    [1, [ids[0], ids[1]]],
    [2, [ids[0], ids[2]]],
  ] as const) {
    await page.getByTestId(`compare-mode-compare-${'ab'[pane - 1]}`).selectOption('axial');
    for (const [i, id] of layers.entries()) {
      await page.getByTestId(`compare-thumb-${id}`).focus();
      await page.keyboard.press(i === 0 ? `Digit${pane}` : `Shift+Digit${pane}`);
    }
  }
  await page.evaluate(() => {
    const engine = window.__tetravox!.engine!;
    for (const pane of ['compare-a', 'compare-b']) {
      engine.setView(pane, { camera: { center: [-2, -9], mmPerPx: 0.18 } } as never);
    }
    engine.setCursor([-9, 8, 17.5]); // the left thalamus
  });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(2, 2);
  await expect(page.getByTestId('compare-layers-compare-a')).toHaveText('T1+ Insula montage');
  await expect(page.getByTestId('compare-layers-compare-b')).toHaveText('T1+ Thalamus montage');
  // Both montages read at the one crosshair; the caption quotes these two values.
  const panel = page.getByTestId('right-panel');
  await expect(panel).toContainText('0.0457');
  await expect(panel).toContainText('0.1300');
  await captureWindow('feat-compare-montages', FEATURES_DIR);
});

// "The panes" guide page: the window in 2x2 with five plain labels naming its areas. The labels are
// page elements the spec adds; each goes in the emptiest part of its area, and the capture checks
// that the app drew nothing under any of them before they were added.
const AREAS = ['Toolbar', 'Layers', 'Panes', 'Info panel', 'Status bar'] as const;

test('the window, its areas labelled', async () => {
  await relaunch();
  await openFiles([T1, LABELS]);
  await windowSize(WINDOW[0], WINDOW[1]);
  await page.evaluate(() => {
    const tv = window.__tetravox!;
    const s = tv.store.getState();
    const t1 = s.layers.find((l) => l.name.startsWith('T1'))!;
    const labels = s.layers.find((l) => l.name.startsWith('labeling'))!;
    tv.engine!.updateLayer(t1.id, {
      scale: { kind: 'linear', lo: 1500, hi: 24800 },
      showColorbar: false,
    } as never);
    // The deep regions only, in 3D as well: the whole atlas outlined buries the slices.
    tv.engine!.updateLayer(labels.id, {
      labelMode: 'outline',
      iso3d: { enabled: true, opacity: 1, smooth: true },
      visibleLabels: [10, 11, 12, 13, 16, 17, 18, 26, 49, 50, 51, 52, 53, 54, 58],
    } as never);
    tv.engine!.setCursor([-8, 8, 18]);
    tv.store.setState({ loads: [] });
  });
  await page.click('[data-testid="layout-2x2"]');
  for (const l of await layerIds()) {
    if ((await page.locator(`[data-testid="layer-body-${l.id}"]`).count()) > 0) {
      await page.click(`[data-testid="layer-disclosure-${l.id}"]`);
    }
  }
  await aim(35, 20, [2, 16, -8], 360);
  await settled(page);
  // Where each label goes: the widest gap between toolbar buttons, below the last thing in each
  // side panel, the top-left of the 3D pane (the one corner no pane writes in), and the status
  // bar's free right end. Boxes are CSS px.
  const boxes = await page.evaluate(
    (names) => {
      const W = 76;
      const H = 20;
      const rect = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      const leaves = (sel: string) =>
        Array.from(document.querySelector(sel)!.querySelectorAll('*'))
          .filter((e) => e.children.length === 0)
          .map((e) => e.getBoundingClientRect())
          .filter((r) => r.width > 0 && r.height > 0);
      const tb = rect('[data-testid="toolbar"]');
      const xs = leaves('[data-testid="toolbar"]').sort((a, b) => a.left - b.left);
      let gap = { at: tb.left, size: 0 };
      for (let i = 1; i < xs.length; i++) {
        const size = xs[i]!.left - Math.max(...xs.slice(0, i).map((r) => r.right));
        if (size > gap.size) gap = { at: Math.max(...xs.slice(0, i).map((r) => r.right)), size };
      }
      const below = (sel: string, content = sel) => {
        const r = rect(sel);
        const bottom = Math.max(...leaves(content).map((l) => l.bottom));
        return { x: r.left + (r.width - W) / 2, y: (bottom + r.bottom - H) / 2 };
      };
      const v3 = rect('[data-testid="view-cell-view3d"]');
      const sb = rect('[data-testid="status-bar"]');
      const sbRight = Math.max(...leaves('[data-testid="status-bar"]').map((l) => l.right));
      const at: Record<string, { x: number; y: number }> = {
        Toolbar: { x: gap.at + (gap.size - W) / 2, y: tb.top + (tb.height - H) / 2 },
        Layers: below('[data-testid="left-panel-region"]', '[data-testid="layer-list"]'),
        Panes: { x: v3.left + 14, y: v3.top + 14 },
        'Info panel': below('[data-testid="right-panel"]'),
        'Status bar': { x: (sbRight + sb.right - W) / 2, y: sb.top + (sb.height - H) / 2 },
      };
      return names.map((n) => ({ name: n, x: at[n]!.x, y: at[n]!.y, w: W, h: H }));
    },
    AREAS as unknown as string[]
  );
  // Nothing under any label: the window's own pixels in each box span at most 12 grey levels.
  const spans = await app.evaluate(async ({ BrowserWindow }, boxes) => {
    const wc = BrowserWindow.getAllWindows()[0]!.webContents;
    const out: number[] = [];
    for (const b of boxes) {
      const img = await wc.capturePage({
        x: Math.round(b.x),
        y: Math.round(b.y),
        width: b.w,
        height: b.h,
      });
      const px = img.toBitmap();
      let lo = 255;
      let hi = 0;
      for (let i = 0; i < px.length; i += 4) {
        const v = (px[i]! + px[i + 1]! + px[i + 2]!) / 3;
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
      out.push(Math.round(hi - lo));
    }
    return out;
  }, boxes);
  console.log(JSON.stringify(boxes.map((b, i) => ({ ...b, span: spans[i] }))));
  expect(Math.max(...spans), 'a label would cover something the app drew').toBeLessThanOrEqual(12);
  await page.evaluate((boxes) => {
    for (const b of boxes) {
      const el = document.createElement('div');
      el.textContent = b.name;
      el.setAttribute('data-shot-label', '');
      Object.assign(el.style, {
        position: 'fixed',
        left: `${b.x}px`,
        top: `${b.y}px`,
        width: `${b.w}px`,
        height: `${b.h}px`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        boxSizing: 'border-box',
        font: `600 11px ${getComputedStyle(document.body).fontFamily}`,
        color: 'rgb(240, 186, 96)',
        border: '1px solid rgb(240, 186, 96)',
        borderRadius: '4px',
        background: 'rgba(16, 18, 22, 0.85)',
        zIndex: '9999',
        pointerEvents: 'none',
      });
      document.body.appendChild(el);
    }
  }, boxes);
  await captureWindow('ui-window-areas');
});
