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

/**
 * The RAD/NEU badge's box in CSS px, from the engine's overlay geometry (`overlay/badge.ts`): three
 * `CELL_W = 6` glyph cells, `GLYPH_H = 7` tall, right-aligned at `pad = 4` from the pane's top-right
 * corner, all times `round(DPR)` device px, plus the 1 px halo.
 */
async function badgeBox(page: Page, viewId: string) {
  return page.evaluate((v) => {
    const r = document.querySelector(`[data-testid="view-cell-${v}"]`)!.getBoundingClientRect();
    const css = Math.max(1, Math.round(devicePixelRatio)) / devicePixelRatio;
    const right = r.right - 4 * css + css;
    const top = r.top + 4 * css - css;
    return { x: right - (18 + 2) * css, y: top, width: (18 + 2) * css, height: (7 + 2) * css };
  }, viewId);
}

/** Both the pane's Look menu and its RAD/NEU badge are fully visible: their boxes do not meet. */
async function expectBadgeClear(page: Page, viewId: string): Promise<void> {
  const menu = (await page.getByTestId(`compare-pane-look-${viewId}`).boundingBox())!;
  const badge = await badgeBox(page, viewId);
  const apart =
    menu.x + menu.width <= badge.x ||
    badge.x + badge.width <= menu.x ||
    menu.y + menu.height <= badge.y ||
    badge.y + badge.height <= menu.y;
  expect(
    apart,
    `${viewId}: menu ${JSON.stringify(menu)} meets badge ${JSON.stringify(badge)}`
  ).toBe(true);
}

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
    const camera3d = await page.evaluate(() => window.__tetravox!.engine!.scene.view3d.camera);
    await page.getByTestId('layout-compare').click();
    const look = (name: string) => page.getByTestId(`compare-look-${id}-${name}`);

    // One card per layer; its looks open under it, as two labelled rows. `ct_shafts.nii.gz` has no
    // air (every voxel ≥ 0), so the Auto row comes first — and a cropped CT still has the CT row.
    await expect(look('contrast')).toHaveCount(0);
    await page.getByTestId(`compare-looks-${id}`).click();
    const rows = page.locator(`[data-testid^="compare-lookset-${id}-"]`);
    expect(await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))).toEqual([
      `compare-lookset-${id}-auto`,
      `compare-lookset-${id}-ct`,
    ]);
    await expect(look('contrast')).toBeVisible();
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

    const grid = page.getByTestId('view-grid');
    const box = (await grid.boundingBox())!;
    await look('bone').dragTo(grid, { targetPosition: { x: box.width * 0.25, y: box.height / 2 } });
    expect(await paneLook(page, 'compare-a', id)).toEqual({ scale: BONE, colormap: 'gray' });
    // A drop closes the flyout; its button opens it again.
    await expect(look('bone')).toHaveCount(0);
    await page.getByTestId(`compare-looks-${id}`).click();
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
    // Esc closes the looks flyout from inside it, uncovering the pane headers.
    await page.keyboard.press('Escape');
    await expect(look('bone')).toHaveCount(0);
    await page.getByTestId(`compare-look-clear-compare-a-${id}`).click();
    expect(await paneLook(page, 'compare-a', id)).toBeUndefined();
    await expect(page.getByTestId(`compare-look-badge-compare-a-${id}`)).toHaveCount(0);
    await page.getByTestId(`compare-thumb-${id}`).focus();
    await page.keyboard.press('Digit2');
    expect(await paneLook(page, 'compare-b', id)).toBeUndefined();
    await expect(page.getByTestId(`volume-look-note-${id}`)).toHaveCount(0);

    // The pane's Look menu, and the digits on the active pane: Auto's two, then the CT four.
    const menu = page.getByTestId('compare-pane-look-compare-b');
    await expect(menu).toHaveValue('');
    // It sits beside the RAD/NEU badge, not over it — in the test window's narrow panes (~335 px)
    // and in a 1440 × 900 window's.
    for (const v of ['compare-a', 'compare-b']) await expectBadgeClear(page, v);
    const paneWidth = async () =>
      (await page.getByTestId('view-cell-compare-b').boundingBox())!.width;
    const wide = await paneWidth();
    const size = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]!;
      const before = w.getContentSize();
      w.setContentSize(1440, 900);
      return before;
    });
    await expect.poll(paneWidth).toBeGreaterThan(wide);
    for (const v of ['compare-a', 'compare-b']) await expectBadgeClear(page, v);
    await app.evaluate(({ BrowserWindow }, [w, h]) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!);
    }, size);
    await expect.poll(paneWidth).toBe(wide);
    await menu.selectOption('bone');
    expect(await paneLook(page, 'compare-b', id)).toEqual({ scale: BONE, colormap: 'gray' });
    await page.evaluate(() => window.__tetravox!.controller!.setActiveView('compare-a'));
    await page.locator('[data-testid="shell"]').click({ position: { x: 5, y: 400 } });
    await page.keyboard.press('4');
    expect(await paneLook(page, 'compare-a', id)).toEqual({ scale: SOFT, colormap: 'gray' });
    await expect(page.getByTestId('compare-pane-look-compare-a')).toHaveValue('soft-tissue');
    // …and they never reach the 3D camera presets they mean elsewhere.
    expect(await page.evaluate(() => window.__tetravox!.engine!.scene.view3d.camera)).toEqual(
      camera3d
    );
    await page.keyboard.press('0');
    expect(await paneLook(page, 'compare-a', id)).toBeUndefined();
    expect(await paneLook(page, 'compare-b', id)).toEqual({ scale: BONE, colormap: 'gray' });
    // Each digit 1–6 picks that entry of the active pane's Look menu, in the menu's own order.
    const lookMenu = page.getByTestId('compare-pane-look-compare-a');
    const entries = await lookMenu
      .locator('option')
      .evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
    expect(entries).toHaveLength(7);
    for (let n = 1; n <= 6; n += 1) {
      await page.keyboard.press(String(n));
      await expect(lookMenu).toHaveValue(entries[n]!);
    }
    await page.keyboard.press('0');
    await expect(lookMenu).toHaveValue('');
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

/** A Compare pane's view state, read straight off the engine. */
async function pane(page: Page, viewId: string) {
  return page.evaluate((v) => {
    const p = window.__tetravox!.engine!.views.find((x) => x.id === v) as {
      mode: string;
      camera: { center: number[]; mmPerPx: number };
      layerVisibility?: Record<string, boolean>;
      layerDisplay?: Record<string, { opacity?: number }>;
    };
    return JSON.parse(JSON.stringify(p)) as typeof p;
  }, viewId);
}

/**
 * The drop audit (2026-12-12): every way a scan reaches a Compare pane, against what the pane then
 * draws. A plain drop replaces what the pane held and frames the scan; Shift adds it, view kept;
 * the layer's eye and the layers opened later cannot make a pane draw something other than what
 * its header names; and the 2×2 views are untouched by any of it.
 */
test('Compare drops: replace frames, Shift adds with its own opacity, nothing leaks in', async () => {
  const target = test.info().project.name as LaunchTarget;
  const unavailable = target === 'packaged' ? packagedUnavailable() : null;
  test.skip(unavailable !== null, unavailable ?? '');
  // A points-only electrode net (a Gmsh parsed view, SP primitives only): its dataset has no
  // triangles, which is what once left its thumbnail black.
  const dir = mkdtempSync(join(tmpdir(), 'tetravox-compare-geo-'));
  const geo = join(dir, 'scalp.geo');
  const sp = Array.from({ length: 16 }, (_, i) => {
    const a = (2 * Math.PI * i) / 16;
    return `SP(${(80 * Math.cos(a)).toFixed(2)}, ${(80 * Math.sin(a)).toFixed(2)}, ${40 + (i % 4) * 10}){0};`;
  });
  writeFileSync(geo, `View "net" {\n${sp.join('\n')}\n};\n`);
  const app = await launchApp(target, { search: 'engine=real', args: [RAMP, WHITE, geo] });
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForFunction(
      () => (window.__tetravox?.store.getState().layers.length ?? 0) === 3
    );
    const ids = await page.evaluate(() =>
      Object.fromEntries(
        window.__tetravox!.store.getState().layers.map((l) => [l.name, l.id] as const)
      )
    );
    const RAMP_ID = ids['vol_i16.nii.gz']!;
    const WHITE_ID = ids['vol_f32.nii.gz']!;
    const NET_ID = ids['scalp.geo']!;
    expect(NET_ID).toBeDefined();
    await page.getByTestId('layout-compare').click();

    // The strip: one same-size card per layer, in one row.
    const cards = page.locator('[data-testid^="compare-thumb-"]');
    await expect(cards).toHaveCount(3);
    const boxes = await cards.evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return [Math.round(r.top), Math.round(r.width), Math.round(r.height)];
      })
    );
    expect(new Set(boxes.map((b) => b.join(','))).size).toBe(1);
    expect(boxes[0]!.slice(1)).toEqual([96, 64]);
    // No RAD/NEU badge, no pane chrome on a card: §4.7's thumbnails are the layer alone.

    // The net's card shows its points, counted in the image the card actually shows. Framed on the
    // points (176 mm with the 4 mm radius) over 94 % of 64 px, a 4 mm radius is ≥ 1.37 px: each of
    // the 16 spheres has a lit core of at least half that radius, π · 0.68² ≈ 1.5 px — 24 in all.
    const netImg = page.getByTestId(`compare-thumb-${NET_ID}`).locator('img');
    await expect(netImg).toHaveJSProperty('complete', true);
    const yellow = await netImg.evaluate((img: HTMLImageElement) => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i]! > 120 && d[i + 1]! > 90 && d[i + 2]! < 90 && d[i]! > d[i + 2]! + 60) n += 1;
      }
      return n;
    });
    expect(yellow, 'point-colour pixels in the net’s card').toBeGreaterThanOrEqual(24);

    const card = (id: string) => page.getByTestId(`compare-thumb-${id}`);
    const grid = page.getByTestId('view-grid');
    const gbox = (await grid.boundingBox())!;
    const left = { x: gbox.width * 0.25, y: gbox.height / 2 };

    // The drop target says what a drop would do, and Shift turns Replace into Add.
    const dt = await page.evaluateHandle((id) => {
      const t = new DataTransfer();
      t.setData('application/x-tetravox-layer', id);
      return t;
    }, WHITE_ID);
    const at = { clientX: gbox.x + gbox.width * 0.75, clientY: gbox.y + gbox.height / 2 };
    await grid.dispatchEvent('dragover', { dataTransfer: dt, ...at });
    await expect(page.getByTestId('compare-drop-compare-b')).toHaveAttribute(
      'data-drop',
      'replace'
    );
    await expect(page.getByTestId('compare-drop-compare-b')).toContainText('Replace pane 2');
    await grid.dispatchEvent('dragover', { dataTransfer: dt, shiftKey: true, ...at });
    await expect(page.getByTestId('compare-drop-compare-b')).toHaveAttribute('data-drop', 'add');
    await grid.dispatchEvent('dragleave', { dataTransfer: dt, relatedTarget: null });
    await expect(page.getByTestId('compare-drop-compare-b')).toHaveCount(0);

    // A pane zoomed far in on empty space, with a look on the ramp and an orientation of its own.
    await page.getByTestId('compare-mode-compare-a').selectOption('axial');
    const lost = { center: [900, 900], mmPerPx: 0.02 };
    await page.evaluate(
      ([rampId, camera]) => {
        const engine = window.__tetravox!.engine!;
        engine.setView('compare-a', {
          camera: camera as never,
          layerDisplay: { [rampId as string]: { colormap: 'hot' } },
        });
      },
      [RAMP_ID, lost] as const
    );

    // Plain drop: the white volume alone, the ramp's look gone, framed, the orientation kept.
    await card(WHITE_ID).dragTo(grid, { targetPosition: left });
    let a = await pane(page, 'compare-a');
    expect(a.layerVisibility).toEqual({ [RAMP_ID]: false, [WHITE_ID]: true, [NET_ID]: false });
    expect(a.layerDisplay).toBeUndefined();
    expect(a.mode).toBe('axial');
    // Framed: the white volume's axial extent spans the pane's limiting side, to within the header
    // and the 94 % fill (`docs/ARCHITECTURE.md` §4.7), wherever the pane had been.
    const fit = await page.evaluate((id) => {
      const engine = window.__tetravox!.engine!;
      const ds = engine.scene.datasets.get(
        engine.scene.layers.find((l) => l.id === id)!.datasetId
      )!;
      const [dx, dy] = [0, 1].map((i) => ds.bounds.max[i]! - ds.bounds.min[i]!);
      const cell = document.querySelector('[data-testid="view-cell-compare-a"]')!;
      const r = cell.getBoundingClientRect();
      const px = window.devicePixelRatio;
      return Math.max(dx! / (r.width * px), dy! / (r.height * px));
    }, WHITE_ID);
    expect(a.camera.mmPerPx / fit).toBeGreaterThan(1);
    expect(a.camera.mmPerPx / fit).toBeLessThan(1.15);
    expect(a.camera.center).not.toEqual(lost.center);
    const framed = a.camera;

    // Shift-drop: the ramp on top, view untouched, and one opacity slider for the upper volume.
    await page.keyboard.down('Shift');
    await card(RAMP_ID).dragTo(grid, { targetPosition: left });
    await page.keyboard.up('Shift');
    a = await pane(page, 'compare-a');
    expect(a.layerVisibility).toEqual({ [RAMP_ID]: true, [WHITE_ID]: true, [NET_ID]: false });
    expect(a.camera).toEqual(framed);
    const sliders = page.locator('[data-testid^="compare-opacity-compare-a-"]');
    await expect(sliders).toHaveCount(1);
    const upper = (await sliders.getAttribute('data-testid'))!.replace(
      'compare-opacity-compare-a-',
      ''
    );
    await sliders.fill('0.3');
    a = await pane(page, 'compare-a');
    expect(a.layerDisplay?.[upper]?.opacity).toBeCloseTo(0.3, 5);
    // The layer's own opacity is not the pane's.
    expect(
      await page.evaluate(
        (id) => window.__tetravox!.engine!.scene.layers.find((l) => l.id === id)!.opacity,
        upper
      )
    ).toBe(1);

    // A layer hidden in the layer panel and then dropped is shown: the drop asked to see it.
    await page.evaluate((id) => window.__tetravox!.controller!.toggleVisible(id), WHITE_ID);
    await card(WHITE_ID).focus();
    await page.keyboard.press('Digit2');
    expect(
      await page.evaluate(
        (id) => window.__tetravox!.engine!.scene.layers.find((l) => l.id === id)!.visible,
        WHITE_ID
      )
    ).toBe(true);
    expect((await pane(page, 'compare-b')).layerVisibility?.[WHITE_ID]).toBe(true);

    // A layer that appears later stays out of both panes.
    const extra = await page.evaluate((id) => {
      const engine = window.__tetravox!.engine!;
      const ds = engine.scene.layers.find((l) => l.id === id)!.datasetId;
      return engine.addLayer({ datasetId: ds, kind: 'volume' } as never).id;
    }, RAMP_ID);
    expect((await pane(page, 'compare-a')).layerVisibility?.[extra]).toBe(false);
    expect((await pane(page, 'compare-b')).layerVisibility?.[extra]).toBe(false);

    // A, B, A on one pane: the last one alone, nothing left over from the others.
    for (const id of [RAMP_ID, WHITE_ID, RAMP_ID]) {
      await card(id).focus();
      await page.keyboard.press('Digit1');
    }
    a = await pane(page, 'compare-a');
    expect(Object.entries(a.layerVisibility!).filter(([, on]) => on)).toEqual([[RAMP_ID, true]]);
    expect(a.layerDisplay).toBeUndefined();

    // A point set alone: no Look menu, since it has no looks; its card is marked 2.
    await card(NET_ID).focus();
    await page.keyboard.press('Digit2');
    await expect(page.getByTestId('compare-pane-look-compare-b')).toHaveCount(0);
    await expect(card(NET_ID)).toHaveAttribute('data-shown', '2');
    await expect(page.getByTestId('compare-layers-compare-b')).toHaveText('scalp.geo');

    // Pane identity: the numbers on the headers, the active one filled.
    await expect(page.getByTestId('compare-pane-number-compare-a')).toHaveText('1');
    await page.evaluate(() => window.__tetravox!.controller!.setActiveView('compare-b'));
    await expect(page.getByTestId('compare-pane-number-compare-b')).toHaveAttribute(
      'title',
      'Pane 2 (active)'
    );

    // The 2×2 views carry no pane visibility: every layer still draws there.
    await page.getByTestId('layout-2x2').click();
    expect(
      await page.evaluate(() =>
        window
          .__tetravox!.engine!.views.filter((v) => !v.id.startsWith('compare-'))
          .every((v) => (v as { layerVisibility?: unknown }).layerVisibility === undefined)
      )
    ).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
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

/**
 * Pixels of a card's shown `<img>` of one class, and their mean luminance: `yellow` and `red` are the
 * two point colours, `lit` anything brighter than the scene background (luminance ≈ 12).
 */
async function cardPixels(
  page: Page,
  layerId: string,
  kind: 'yellow' | 'red' | 'lit'
): Promise<{ n: number; meanLum: number }> {
  const img = page.getByTestId(`compare-thumb-${layerId}`).locator('img');
  await expect(img).toHaveJSProperty('complete', true);
  return img.evaluate((el: HTMLImageElement, k) => {
    const c = document.createElement('canvas');
    c.width = el.naturalWidth;
    c.height = el.naturalHeight;
    const g = c.getContext('2d')!;
    g.drawImage(el, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    let lum = 0;
    for (let i = 0; i < d.length; i += 4) {
      const [r, gr, b] = [d[i]!, d[i + 1]!, d[i + 2]!];
      const y = 0.2126 * r + 0.7152 * gr + 0.0722 * b;
      const hit =
        k === 'yellow'
          ? r > 120 && gr > 90 && b < 90
          : k === 'red'
            ? r > 120 && gr < 90 && b < 90
            : y > 20;
      if (!hit) continue;
      n += 1;
      lum += y;
    }
    return { n, meanLum: n === 0 ? 0 : lum / n };
  }, kind);
}

/**
 * §4.7: a card identifies its layer. The review scene — a volume, a head mesh at opacity 0.35 and
 * two eight-point `.geo` sets near the same positions, the second restyled and hidden in the layer
 * panel — once showed the second set's card empty (the shot drew the layer through its own eye) and
 * the mesh as a dim blob (drawn at its opacity on black).
 */
test('Compare cards: every layer is drawn on its card, eye off or not, at full opacity', async () => {
  const target = test.info().project.name as LaunchTarget;
  const unavailable = target === 'packaged' ? packagedUnavailable() : null;
  test.skip(unavailable !== null, unavailable ?? '');
  const dir = mkdtempSync(join(tmpdir(), 'tetravox-compare-cards-'));
  const ring = (name: string, r: number, z: number): string => {
    const sp = Array.from({ length: 8 }, (_, i) => {
      const a = (2 * Math.PI * i) / 8;
      return `SP(${(r * Math.cos(a)).toFixed(2)}, ${(r * Math.sin(a)).toFixed(2)}, ${z + (i % 2) * 3}){0};`;
    });
    const path = join(dir, `${name}.geo`);
    writeFileSync(path, `View "${name}" {\n${sp.join('\n')}\n};\n`);
    return path;
  };
  const mesh = resolve(APP_ROOT, '../../testdata/mesh_v2_binary.msh');
  const app = await launchApp(target, {
    search: 'engine=real',
    args: [RAMP, mesh, ring('planned', 8, 2), ring('placed', 8.5, 2.5)],
  });
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForFunction(
      () => (window.__tetravox?.store.getState().layers.length ?? 0) === 4
    );
    const ids = await page.evaluate(() =>
      Object.fromEntries(
        window.__tetravox!.store.getState().layers.map((l) => [l.name, l.id] as const)
      )
    );
    await page.evaluate(
      ([meshId, placedId]) => {
        const engine = window.__tetravox!.engine!;
        engine.updateLayer(meshId!, { opacity: 0.35 } as never);
        engine.updateLayer(placedId!, {
          color: [1, 0.2, 0.2, 1],
          radiusMm: 1.5,
          visible: false,
        } as never);
      },
      [ids['mesh_v2_binary.msh'], ids['placed.geo']] as const
    );
    await page.getByTestId('layout-compare').click();
    await page.evaluate(() => window.__tetravox!.controller!.thumbnailsSettled());

    // Point-colour pixels in each set's card. framedCamera3D fits the box's projected half-extent,
    // at most the sum of its half-sides — planned 12 + 12 + 5.5 mm (radius 4), placed 10 + 10 + 3
    // mm (radius 1.5) — into 94 % of 64 px, so ≥ 1.02 and ≥ 1.31 px/mm. A sphere's lit core of half
    // its radius is then ≥ π · 2.04² ≈ 13 px and ≥ π · 0.98² ≈ 3 px: 8 spheres give ≥ 24 either way.
    const yellow = await cardPixels(page, ids['planned.geo']!, 'yellow');
    const red = await cardPixels(page, ids['placed.geo']!, 'red');
    expect(yellow.n, 'planned (yellow) pixels').toBeGreaterThanOrEqual(24);
    expect(red.n, 'placed (red, eye off) pixels').toBeGreaterThanOrEqual(24);
    // §4.7: the mesh's card ignores its 0.35 opacity. Composited at 0.35 over the background (sRGB
    // ≈ [10, 13, 18], luminance 12.6) no pixel could exceed 0.35 · 255 + 0.65 · 12.6 ≈ 97, so a
    // mean above that over the mesh's pixels is only reachable at full opacity.
    const meshLit = await cardPixels(page, ids['mesh_v2_binary.msh']!, 'lit');
    expect(meshLit.n, 'mesh pixels in its card').toBeGreaterThan(1000);
    expect(meshLit.meanLum, 'mean luminance of the mesh in its card').toBeGreaterThan(97.4);
    // The eye is the user's and stays off.
    expect(
      await page.evaluate(
        (id) => window.__tetravox!.engine!.scene.layers.find((l) => l.id === id)!.visible,
        ids['placed.geo']!
      )
    ).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * The topmost row, in CSS px from the pane's top, where the engine drew anything in the pane's
 * colour-bar column — `[right − 70, right − 25]` CSS px, the tick labels and the title right of the
 * pane centre and left of the RAD/NEU badge — read off the drawing buffer. The scene leaves that
 * column black but for the bar: chrome off, the volume windowed to black.
 */
async function colorbarTopCss(page: Page, viewId: string): Promise<number | null> {
  return page.evaluate(async (v) => {
    const engine = window.__tetravox!.engine!;
    await engine.whenSettled();
    const canvas = document.querySelector('canvas')!;
    const gl = canvas.getContext('webgl2')!;
    engine.renderNow();
    const box = canvas.getBoundingClientRect();
    const s = canvas.width / box.width;
    const r = document.querySelector(`[data-testid="view-cell-${v}"]`)!.getBoundingClientRect();
    const x = Math.ceil((r.right - 70 - box.left) * s);
    const w = Math.floor(45 * s);
    const top = canvas.height - Math.ceil((r.top - box.top) * s);
    const h = Math.floor(r.height * s);
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(x, top - h, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    // Rows top-down, skipping the 3 px the active pane's outline may take.
    for (let row = Math.ceil(3 * s); row < h; row += 1) {
      const y = h - 1 - row;
      for (let i = 0; i < w; i += 1) {
        const o = (y * w + i) * 4;
        if (0.2126 * px[o]! + 0.7152 * px[o + 1]! + 0.0722 * px[o + 2]! > 60) return row / s;
      }
    }
    return null;
  }, viewId);
}

/**
 * §8: a Compare pane's colour bar starts below the pane header, so the Look menu never covers its
 * title or top value — in the test window's narrow panes, where the header wraps to two rows, and in
 * a wide window's, where it is one.
 */
test('Compare: the pane header and Look menu leave the colour bar clear at any pane width', async () => {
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
    await page.evaluate(() => {
      const engine = window.__tetravox!.engine!;
      engine.setAnnotations({
        colorbars: true,
        crosshair: false,
        orientationLabels: false,
        cornerInfo: false,
        scaleBar: false,
      });
      engine.updateLayer(engine.scene.layers[0]!.id, {
        showColorbar: true,
        scale: { kind: 'linear', lo: 1e6, hi: 1e6 + 1 },
      } as never);
    });
    await page.getByTestId('layout-compare').click();
    const expectClear = async (rows: number): Promise<void> => {
      for (const v of ['compare-a', 'compare-b']) {
        const cell = (await page.getByTestId(`view-cell-${v}`).boundingBox())!;
        const menu = page.getByTestId(`compare-pane-look-${v}`);
        const header = (await menu.locator('xpath=..').boundingBox())!;
        const m = (await menu.boundingBox())!;
        const headerBottom = header.y + header.height - cell.y;
        // The header really is on `rows` rows: the menu sits on the last.
        expect(m.y - cell.y > 20, `${v}: Look menu on row 2`).toBe(rows === 2);
        const bar = await colorbarTopCss(page, v);
        expect(bar, `${v}: the colour bar is drawn`).not.toBeNull();
        expect(bar!, `${v}: colour bar top vs header bottom`).toBeGreaterThanOrEqual(
          Math.max(headerBottom, m.y + m.height - cell.y)
        );
      }
    };
    await expectClear(2);
    const size = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]!;
      const before = w.getContentSize();
      w.setContentSize(1440, 900);
      return before;
    });
    await expect
      .poll(async () => (await page.getByTestId('view-cell-compare-b').boundingBox())!.width)
      .toBeGreaterThan(400);
    await expectClear(1);
    await app.evaluate(({ BrowserWindow }, [w, h]) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!);
    }, size);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
