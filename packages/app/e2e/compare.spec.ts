/**
 * §8's Compare layout in the hidden window: the toolbar button, the layer strip's thumbnails, a drag
 * onto a pane (Shift adds), the keyboard path (1 / 2, Shift adds), and a pane's orientation picker.
 * State is read off the engine; the pixels each pane draws are `packages/engine`'s
 * `test/e2e/compare.spec.ts`.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { APP_ROOT, launchApp, packagedUnavailable } from './fixtures';
import type { LaunchTarget } from './fixtures';

const RAMP = resolve(APP_ROOT, '../../testdata/vol_i16.nii.gz');
const WHITE = resolve(APP_ROOT, '../../testdata/vol_f32.nii.gz');

/** `layerVisibility` of a Compare pane, keyed by layer name for readability. */
async function paneShows(page: Page, id: string): Promise<Record<string, boolean> | null> {
  return page.evaluate((viewId) => {
    const engine = window.__tetravox!.engine!;
    const pane = engine.views.find((v) => v.id === viewId) as
      { layerVisibility?: Record<string, boolean> } | undefined;
    if (pane?.layerVisibility === undefined) return null;
    const name = (lid: string): string =>
      engine.scene.layers.find((l) => l.id === lid)?.name ?? lid;
    return Object.fromEntries(
      Object.entries(pane.layerVisibility).map(([lid, on]) => [name(lid), on])
    );
  }, id);
}

test('Compare: drag and keys send layers to panes, Shift adds, the header picks the orientation', async () => {
  const target = test.info().project.name as LaunchTarget;
  const unavailable = target === 'packaged' ? packagedUnavailable() : null;
  test.skip(unavailable !== null, unavailable ?? '');
  const app = await launchApp(target, { search: 'engine=real', args: [RAMP, WHITE] });
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForFunction(
      () => (window.__tetravox?.store.getState().layers.length ?? 0) === 2
    );
    const ids = await page.evaluate(() =>
      Object.fromEntries(
        window.__tetravox!.store.getState().layers.map((l) => [l.name, l.id] as const)
      )
    );
    const ramp = page.getByTestId(`compare-thumb-${ids['vol_i16.nii.gz']}`);
    const white = page.getByTestId(`compare-thumb-${ids['vol_f32.nii.gz']}`);

    await expect(page.getByTestId('compare-strip')).toHaveCount(0);
    await page.getByTestId('layout-compare').click();
    await expect(page.getByTestId('view-grid')).toHaveAttribute('data-layout', 'compare');
    await expect(page.getByTestId('compare-strip')).toBeVisible();
    // Both thumbnails are drawn by the engine and decode to 96 × 64 CSS px.
    for (const thumb of [ramp, white]) {
      await expect(thumb.locator('img')).toHaveJSProperty('complete', true);
      expect(
        await thumb.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)
      ).toBeGreaterThan(0);
    }
    // A display change redraws that layer's thumbnail, and only that one.
    const src = async (thumb: typeof ramp): Promise<string | null> =>
      thumb.locator('img').getAttribute('src');
    const [rampSrc, whiteSrc] = [await src(ramp), await src(white)];
    await page.evaluate((id) => {
      window.__tetravox!.engine!.updateLayer(id, { colormap: 'hot' } as never);
    }, ids['vol_i16.nii.gz']!);
    await expect.poll(() => src(ramp)).not.toBe(rampSrc);
    expect(await src(white)).toBe(whiteSrc);
    // Before any drop every layer shows in both panes, and every thumbnail says so.
    await expect(ramp).toHaveAttribute('data-shown', '1 2');

    const grid = page.getByTestId('view-grid');
    const box = (await grid.boundingBox())!;
    const left = { x: box.width * 0.25, y: box.height / 2 };

    // Drag: the white volume alone on the left pane.
    await white.dragTo(grid, { targetPosition: left });
    expect(await paneShows(page, 'compare-a')).toEqual({
      'vol_i16.nii.gz': false,
      'vol_f32.nii.gz': true,
    });
    await expect(page.getByTestId('compare-layers-compare-a')).toHaveText('vol_f32.nii.gz');
    await expect(ramp).toHaveAttribute('data-shown', '2');
    await expect(white).toHaveAttribute('data-shown', '1 2');

    // Shift+drag: the ramp added on the left, on top of what it shows.
    await page.keyboard.down('Shift');
    await ramp.dragTo(grid, { targetPosition: left });
    await page.keyboard.up('Shift');
    expect(await paneShows(page, 'compare-a')).toEqual({
      'vol_i16.nii.gz': true,
      'vol_f32.nii.gz': true,
    });

    // Keys: 2 sends the ramp alone to the right pane, Shift+2 adds the white one; neither is §7.5's
    // camera preset, so the 3D camera does not move.
    const camera = await page.evaluate(() => window.__tetravox!.engine!.scene.view3d.camera);
    await ramp.focus();
    await page.keyboard.press('Digit2');
    expect(await paneShows(page, 'compare-b')).toEqual({
      'vol_i16.nii.gz': true,
      'vol_f32.nii.gz': false,
    });
    await white.focus();
    await page.keyboard.press('Shift+Digit2');
    expect(await paneShows(page, 'compare-b')).toEqual({
      'vol_i16.nii.gz': true,
      'vol_f32.nii.gz': true,
    });
    await page.keyboard.press('Digit1');
    expect(await paneShows(page, 'compare-a')).toEqual({
      'vol_i16.nii.gz': false,
      'vol_f32.nii.gz': true,
    });
    expect(await page.evaluate(() => window.__tetravox!.engine!.scene.view3d.camera)).toEqual(
      camera
    );

    // The header: each pane on its own orientation.
    await page.getByTestId('compare-mode-compare-a').selectOption('axial');
    expect(
      await page.evaluate(() =>
        window.__tetravox!.engine!.views.flatMap((v) =>
          v.id.startsWith('compare-') && 'mode' in v ? [`${v.id}:${v.mode}`] : []
        )
      )
    ).toEqual(['compare-a:axial', 'compare-b:coronal']);
    await expect(page.getByTestId('compare-mode-compare-a')).toHaveValue('axial');

    // Back to 2×2: the canonical panes, no strip.
    await page.getByTestId('layout-2x2').click();
    await expect(page.getByTestId('compare-strip')).toHaveCount(0);
    expect(await page.evaluate(() => window.__tetravox!.engine!.scene.layout.cells)).toEqual([
      'axial',
      'coronal',
      'sagittal',
      'view3d',
    ]);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

const CT = resolve(APP_ROOT, '../../testdata/ct_shafts.nii.gz');
/**
 * Hounsfield windows as width / level, `[authored]` in `docs/DECISIONS.md` (2026-12-12, CT window
 * presets): Bone W 2800 L 600, Soft tissue W 400 L 40.
 */
const BONE = { kind: 'linear', lo: 600 - 1400, hi: 600 + 1400 };
const SOFT = { kind: 'linear', lo: 40 - 200, hi: 40 + 200 };

/** A Compare pane's look of `layerId` (§4.5), or `undefined`. */
async function paneLook(page: Page, viewId: string, layerId: string): Promise<unknown> {
  return page.evaluate(
    ([v, id]) =>
      (
        window.__tetravox!.engine!.views.find((x) => x.id === v) as {
          layerDisplay?: Record<string, unknown>;
        }
      ).layerDisplay?.[id as string],
    [viewId, layerId] as const
  );
}

test('Compare looks: one CT as Bone on the left and Soft tissue on the right, by drag and by key', async () => {
  const target = test.info().project.name as LaunchTarget;
  const unavailable = target === 'packaged' ? packagedUnavailable() : null;
  test.skip(unavailable !== null, unavailable ?? '');
  const app = await launchApp(target, { search: 'engine=real', args: [CT] });
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForFunction(
      () => (window.__tetravox?.store.getState().layers.length ?? 0) === 1
    );
    const id = await page.evaluate(() => window.__tetravox!.store.getState().layers[0]!.id);
    const scale = await page.evaluate(
      (lid) =>
        (window.__tetravox!.engine!.scene.layers.find((l) => l.id === lid) as { scale: unknown })
          .scale,
      id
    );
    await page.getByTestId('layout-compare').click();
    const look = (name: string) => page.getByTestId(`compare-look-${id}-${name}`);

    // `ct_shafts.nii.gz` has no air (every voxel ≥ 0), so the percentile looks come first and the
    // CT ones are one click away — a cropped CT still reaches them.
    await expect(look('contrast')).toBeVisible();
    await expect(look('bone')).toHaveCount(0);
    await page.getByTestId(`compare-looks-${id}`).click();
    for (const name of ['brain', 'soft-tissue', 'bone', 'bone-mip']) {
      await expect(look(name)).toBeVisible();
      // Each card is the engine's thumbnail in that look.
      await expect
        .poll(() =>
          look(name)
            .locator('img')
            .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)
            .catch(() => false)
        )
        .toBe(true);
    }
    await expect(look('contrast')).toHaveCount(0);

    const grid = page.getByTestId('view-grid');
    const box = (await grid.boundingBox())!;
    await look('bone').dragTo(grid, { targetPosition: { x: box.width * 0.25, y: box.height / 2 } });
    expect(await paneLook(page, 'compare-a', id)).toEqual({ scale: BONE, colormap: 'gray' });
    await look('soft-tissue').focus();
    await page.keyboard.press('Digit2');
    expect(await paneLook(page, 'compare-b', id)).toEqual({ scale: SOFT, colormap: 'gray' });
    // The layer keeps its own window; each pane says what it shows, in words.
    expect(
      await page.evaluate(
        (lid) =>
          (window.__tetravox!.engine!.scene.layers.find((l) => l.id === lid) as { scale: unknown })
            .scale,
        id
      )
    ).toEqual(scale);
    await expect(page.getByTestId(`compare-look-badge-compare-a-${id}`)).toHaveText('· Bone');
    await expect(page.getByTestId(`compare-look-badge-compare-b-${id}`)).toHaveText(
      '· Soft tissue'
    );
    await expect(look('bone')).toHaveAttribute('data-shown', '1');
    await expect(look('soft-tissue')).toHaveAttribute('data-shown', '2');
    await expect(page.getByTestId(`compare-thumb-${id}`)).toHaveAttribute('data-shown', '');
    await expect(page.getByTestId(`volume-look-note-${id}`)).toContainText('Both Compare panes');

    // Bone MIP: the bone window with a maximum over a few millimetres.
    await look('bone-mip').focus();
    await page.keyboard.press('Shift+Digit1');
    expect(await paneLook(page, 'compare-a', id)).toEqual({
      scale: BONE,
      colormap: 'gray',
      slab: { mode: 'max', thicknessMm: 6 },
    });
    await expect(page.getByTestId(`compare-look-badge-compare-a-${id}`)).toHaveText('· Bone MIP');

    // Back to the layer's own look: the badge's ×, and the plain card.
    await page.getByTestId(`compare-look-clear-compare-a-${id}`).click();
    expect(await paneLook(page, 'compare-a', id)).toBeUndefined();
    await expect(page.getByTestId(`compare-look-badge-compare-a-${id}`)).toHaveCount(0);
    await page.getByTestId(`compare-thumb-${id}`).focus();
    await page.keyboard.press('Digit2');
    expect(await paneLook(page, 'compare-b', id)).toBeUndefined();
    await expect(page.getByTestId(`volume-look-note-${id}`)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

/**
 * The same layout from a `--job` (`docs/AUTOMATION.md`): `layout: "compare"`, then each pane's
 * `mode` and `show`, read back from the scene the job saved. A plain `spawn`, never shown —
 * `module-job.spec.ts`'s launch, kept to what this needs.
 */
test('Compare from a job: each pane takes its orientation and layers, and the scene keeps them', async () => {
  test.skip(test.info().project.name !== 'dev', 'a --job run launches the dev build either way');
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'tetravox-compare-job-'));
  try {
    const outDir = join(dir, 'out');
    mkdirSync(outDir);
    const job = {
      scene: { files: [RAMP, WHITE], preset: 'plain' },
      window: { width: 800, height: 500 },
      actions: [
        { type: 'set', layout: 'compare' },
        { type: 'set', view: 'compare-a', mode: 'sagittal', show: ['vol_i16.nii.gz'] },
        { type: 'set', view: 'compare-b', mode: 'axial', show: ['vol_f32.nii.gz', 0] },
        { type: 'set', view: 'compare-b', show: ['vol_f32.nii.gz', { layer: 0, look: 'bone' }] },
        { type: 'screenshot', out: 'right.png', view: 'compare-b', width: 200 },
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
    expect(existsSync(join(outDir, 'right.png'))).toBe(true);

    const scene = JSON.parse(readFileSync(join(outDir, 'scene.tetravox.json'), 'utf8')) as {
      layout: { kind: string };
      layers: { id: string; name: string }[];
      compare?: {
        active: boolean;
        panes: {
          id: string;
          mode: string;
          layerVisibility?: Record<string, boolean>;
          layerDisplay?: Record<string, unknown>;
        }[];
      };
    };
    const name = (id: string): string => scene.layers.find((l) => l.id === id)?.name ?? id;
    // §4.6: what a build predating Compare reads is a 2×2; the panes ride beside it.
    expect(scene.layout.kind).toBe('2x2');
    expect(scene.compare?.active).toBe(true);
    expect(
      scene.compare?.panes.map((p) => ({
        id: p.id,
        mode: p.mode,
        shows: Object.entries(p.layerVisibility ?? {})
          .filter(([, on]) => on)
          .map(([id]) => name(id))
          .sort(),
      }))
    ).toEqual([
      { id: 'compare-a', mode: 'sagittal', shows: ['vol_i16.nii.gz'] },
      { id: 'compare-b', mode: 'axial', shows: ['vol_f32.nii.gz', 'vol_i16.nii.gz'] },
    ]);
    // `{ layer, look }`: that pane shows layer 0 in the Bone look, saved with the scene (§4.6).
    const looks = scene.compare?.panes.find((p) => p.id === 'compare-b')?.layerDisplay ?? {};
    expect(Object.entries(looks).map(([lid, d]) => [name(lid), d])).toEqual([
      ['vol_i16.nii.gz', { scale: BONE, colormap: 'gray' }],
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
