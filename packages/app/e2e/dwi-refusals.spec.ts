/**
 * What a user reads when a diffusion file will not open (§8: the app has to say something).
 *
 * Against the **real** engine, opened by path — the `tetravox://` protocol, the route a menu Open or
 * a double-click takes — so the bytes reach the worker exactly as on a user's machine: still gzip,
 * through Chromium's `DecompressionStream`, the worker's size limit and `tvx-nifti`. Each toast must
 * name the file in its title and start its detail at the reason (`lib/toasts.ts loadErrorText`),
 * with the words `testdata/dwi/manifest.json` requires. The engine spec
 * (`packages/engine/test/e2e/dwi-fixtures.spec.ts`) covers every fixture; this one covers the four
 * routes a refusal can take to the screen: the worker's size limit, Rust's header checks, the `.hdr`
 * name routing, and the browser's own gzip error. Last, a series that does open: its editor's
 * percentile presets read the diffusion-weighted volume on screen, not the b0 (§7.5).
 */

/* eslint-disable no-empty-pattern */

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { APP_ROOT, launchApp, packagedUnavailable } from './fixtures';
import type { LaunchTarget } from './fixtures';

const DWI = resolve(APP_ROOT, '..', '..', 'testdata', 'dwi');
const CASES = (
  JSON.parse(readFileSync(join(DWI, 'manifest.json'), 'utf8')) as {
    cases: Record<
      string,
      { error?: { contains: string[] }; worker_error?: { contains: string[] } }
    >;
  }
).cases;
const words = (name: string): string[] =>
  CASES[name]!.worker_error?.contains ?? CASES[name]!.error!.contains;

const ROUTES: [file: string, title: string, needles: string[]][] = [
  ['big_claim_16p4GiB.nii.gz', 'Unsupported file', words('big_claim_16p4GiB.nii.gz')],
  // Over 2 GiB is read one volume at a time (§9.2): this one gets past the size gate, then is short.
  ['big_claim_3p9GiB.nii.gz', 'Could not parse the file', words('big_claim_3p9GiB.nii.gz')],
  ['bad_dim1_zero.nii.gz', 'Could not parse the file', words('bad_dim1_zero.nii.gz')],
  ['bad_pair.hdr', 'Unsupported file', words('bad_pair.hdr')],
  ['bad_trailing_garbage.nii.gz', 'Could not parse the file', words('bad_trailing_garbage.nii.gz')],
];

async function openByPath(page: Page, path: string): Promise<{ title: string; detail: string }> {
  return await page.evaluate(async (p: string) => {
    const tv = window.__tetravox;
    if (tv?.controller == null) throw new Error('no shell');
    const allowed = await window.tetravox.allowPath(p);
    if (allowed === null) throw new Error(`main refused ${p}`);
    // The list keeps the newest four (`MAX_TOASTS`), so a new toast is a new id, not a longer list.
    const seen = Math.max(0, ...tv.store.getState().toasts.map((t) => t.id));
    tv.controller.open([
      {
        name: allowed.path.split('/').pop() ?? allowed.path,
        path: allowed.path,
        source: { kind: 'path', path: allowed.path },
      },
    ]);
    const started = Date.now();
    while (Date.now() - started < 60_000) {
      const t = tv.store.getState().toasts.at(-1);
      if (t !== undefined && t.id > seen) return { title: t.title, detail: t.detail };
      await new Promise((r) => setTimeout(r, 20));
    }
    return { title: 'no toast', detail: '' };
  }, path);
}

test.describe('a diffusion file that will not open says why', () => {
  let app: ElectronApplication;
  let page: Page;

  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({}, workerInfo) => {
    test.setTimeout(180_000);
    const target = workerInfo.project.name as LaunchTarget;
    const blocked = target === 'packaged' ? packagedUnavailable() : null;
    test.skip(blocked !== null, blocked ?? '');
    app = await launchApp(target, { search: 'engine=real' });
    page = await app.firstWindow();
    await page.waitForSelector('[data-testid="shell"][data-ready="true"]', { timeout: 60_000 });
  });

  test.afterAll(async () => {
    await app?.close();
  });

  for (const [file, title, needles] of ROUTES) {
    test(`${file}: "${title}", and the reason first`, async () => {
      const toast = await openByPath(page, join(DWI, file));
      expect(toast.title).toBe(`${title}: ${file}`);
      for (const needle of needles) expect(toast.detail).toContain(needle);
      // The title names the code; the detail does not repeat the op and code before the reason.
      expect(toast.detail).not.toMatch(/^load\w+: /);
      expect(toast.detail).not.toMatch(/^(parse|unsupported|io): /);
      expect(toast.detail).not.toContain('mesh');
    });
  }

  test('an error message is opaque over the panes: 15 % danger in the panel colour (§8)', async () => {
    await openByPath(page, join(DWI, 'bad_dim1_zero.nii.gz'));
    const got = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      const ctx = document.createElement('canvas').getContext('2d')!;
      const rgba = (color: string): number[] => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data];
      };
      const toast = document.querySelector('[data-testid^="toast-"][data-tone="error"]')!;
      return {
        toast: rgba(getComputedStyle(toast).backgroundColor),
        danger: rgba(style.getPropertyValue('--color-tvx-danger')),
        panel: rgba(style.getPropertyValue('--color-tvx-panel')),
      };
    });
    expect(got.toast[3]).toBe(255);
    for (const k of [0, 1, 2]) {
      const want = 0.15 * got.danger[k]! + 0.85 * got.panel[k]!;
      expect(Math.abs(got.toast[k]! - want)).toBeLessThanOrEqual(1);
    }
  });

  test('the multi-member gzip the browser stops short on still opens', async () => {
    const toast = await page.evaluate(
      async (p: string) => {
        const tv = window.__tetravox!;
        const allowed = await window.tetravox.allowPath(p);
        const before = tv.store.getState().layers.length;
        tv.controller!.open([
          {
            name: 'gz_two_members.nii.gz',
            path: allowed!.path,
            source: { kind: 'path', path: allowed!.path },
          },
        ]);
        const started = Date.now();
        while (Date.now() - started < 60_000) {
          const s = tv.store.getState();
          if (s.layers.length > before) return 'opened';
          const failed = s.loads.find(
            (c) => c.state === 'failed' && c.name === 'gz_two_members.nii.gz'
          );
          if (failed) return failed.message ?? 'failed';
          await new Promise((r) => setTimeout(r, 20));
        }
        return 'timeout';
      },
      join(DWI, 'gz_two_members.nii.gz')
    );
    expect(toast).toBe('opened');
  });

  test("a weighted volume's percentile preset reads that volume, not the b0 (§7.5)", async () => {
    const id = await page.evaluate(
      async (p: string) => {
        const tv = window.__tetravox!;
        const allowed = await window.tetravox.allowPath(p);
        const before = tv.store.getState().layers.length;
        tv.controller!.open([
          {
            name: 'dwi_int16_las_7vol.nii.gz',
            path: allowed!.path,
            source: { kind: 'path', path: allowed!.path },
          },
        ]);
        const started = Date.now();
        while (Date.now() - started < 60_000) {
          const layers = tv.store.getState().layers;
          if (layers.length > before) return layers[layers.length - 1]!.id;
          await new Promise((r) => setTimeout(r, 20));
        }
        throw new Error('the series did not open');
      },
      join(DWI, 'dwi_int16_las_7vol.nii.gz')
    );
    await page.evaluate(
      (layerId) => window.__tetravox!.controller!.patchLayer(layerId, { volumeIndex: 6 }),
      id
    );
    // The frame's Stats come with its texture; the store has them after that texture's first draw.
    await expect
      .poll(() =>
        page.evaluate(
          (layerId) => window.__tetravox!.store.getState().frameStats[layerId] !== undefined,
          id
        )
      )
      .toBe(true);
    const { b0, dw } = await page.evaluate((layerId) => {
      const s = window.__tetravox!.store.getState();
      const layer = s.layers.find((l) => l.id === layerId)!;
      const ds = s.datasets.find((d) => d.id === layer.datasetId)!;
      if (ds.kind !== 'volume') throw new Error('not a volume');
      const pick = (p: Record<string, number>): [number, number] => [p['1']!, p['99']!];
      return {
        b0: pick(ds.stats.percentiles as unknown as Record<string, number>),
        dw: pick(s.frameStats[layerId]!.percentiles as unknown as Record<string, number>),
      };
    }, id);
    // The generator attenuates every weighted volume to well under the b0 (manifest spot values).
    expect(dw[1]).toBeLessThan(b0[1] * 0.8);

    const menu = page.getByTestId(`volume-histogram-${id}-presets`);
    await menu.scrollIntoViewIfNeeded();
    await menu.selectOption('p1-p99');
    const scale = await page.evaluate((layerId) => {
      const l = window.__tetravox!.store.getState().layers.find((x) => x.id === layerId)!;
      return l.kind === 'volume' && l.scale.kind === 'linear' ? l.scale : null;
    }, id);
    expect(scale?.lo).toBeCloseTo(dw[0], 6);
    expect(scale?.hi).toBeCloseTo(dw[1], 6);
  });

  test('`.` steps the series after a menu or a slider was used, but not from a text field (§7.5)', async () => {
    const id = await page.evaluate(() => {
      const tv = window.__tetravox!;
      const l = tv.store.getState().layers.find((x) => x.name === 'dwi_int16_las_7vol.nii.gz')!;
      tv.controller!.setActiveLayer(l.id);
      tv.controller!.patchLayer(l.id, { volumeIndex: 0 });
      return l.id;
    });
    const index = (): Promise<number> =>
      page.evaluate((layerId) => {
        const l = window.__tetravox!.store.getState().layers.find((x) => x.id === layerId)!;
        return l.kind === 'volume' ? l.volumeIndex : -1;
      }, id);
    await expect.poll(index).toBe(0);

    await page.getByTestId(`volume-histogram-${id}-presets`).focus();
    await page.keyboard.press('.');
    await expect.poll(index).toBe(1);

    await page.getByTestId(`layer-opacity-${id}`).focus();
    await page.keyboard.press('.');
    await expect.poll(index).toBe(2);
    await page.keyboard.press(',');
    await expect.poll(index).toBe(1);

    await page.getByTestId('coord-input').focus();
    await page.keyboard.press('.');
    expect(await index()).toBe(1);
  });
});
