/**
 * What a first visit downloads, counted by the server: every byte it sent, the engine's worker and the
 * scene data included, which page-level network events never see. Nothing far below the fold may be
 * fetched (a 3.8 MB clip once was), and the total stays within a budget.
 *
 * Budgets are what was measured plus headroom; raise one only with a new measurement written beside it.
 */
import { expect, test, type Page } from '@playwright/test';
import { begin } from './canvas';
import { BASE, DIST, watch } from './site';
import { serve } from './serve.mjs';

type Sent = { path: string; status: number; bytes: number };

async function firstView(page: Page, route: string, ready: (page: Page) => Promise<void>) {
  const { server, log, port } = (await serve(DIST, { base: BASE })) as {
    server: { close(): void };
    log: Sent[];
    port: number;
  };
  try {
    const problems = await watch(page, { cache: true });
    await page.goto(`http://127.0.0.1:${port}${BASE}${route}`);
    await ready(page);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1500); // idle-time work: the release lookup, prefetches
    // Media beyond Chromium's lazy-loading distance (2500 px below the fold, measured to an edge the
    // check cannot see, so 3000 here): fetching what is nearer is the browser's choice, fetching
    // this is the page's. Every address a medium may use.
    const far = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('img, video, source')]
        .filter(
          (el) => (el.closest('video') ?? el).getBoundingClientRect().top > innerHeight + 3000
        )
        .flatMap((el) => [
          ...['src', 'data-src', 'poster'].map((a) => el.getAttribute(a)),
          ...(el.getAttribute('srcset') ?? '').split(',').map((c) => c.trim().split(/\s/)[0]),
        ])
        .filter((u): u is string => !!u && !u.startsWith('data:'))
        .map((u) => new URL(u, location.href).pathname)
    );
    const fetched = log.map((r) => r.path);
    const total = log.reduce((n, r) => n + r.bytes, 0);
    const top = [...log].sort((a, b) => b.bytes - a.bytes).slice(0, 8);
    test.info().annotations.push({
      type: 'first view',
      description: `${(total / 1e6).toFixed(2)} MB in ${log.length} responses; largest ${top
        .map((r) => `${r.path} ${(r.bytes / 1e3).toFixed(0)} kB`)
        .join(', ')}`,
    });
    expect(far.length, 'media far below the fold to check').toBeGreaterThan(0);
    expect(fetched.filter((p) => far.includes(p))).toEqual([]);
    expect(problems).toEqual([]);
    return { total, fetched };
  } finally {
    server.close();
  }
}

const ENGINE = /\.wasm$|\/demo\/|dataset-worker|\/runtime\./;

test('the home page fetches nothing far below the fold, and stays within its budget', async ({
  page,
}) => {
  let asks = false;
  const { total, fetched } = await firstView(page, '', async (p) => {
    // A GPU starts the hero scene on its own; a software renderer offers a button instead.
    const hero = p.locator('[data-scene][data-state]').first();
    const ask = hero.getByRole('button', { name: /3D/ });
    await expect
      .poll(
        async () =>
          (asks = await ask.isVisible()) || (await hero.getAttribute('data-state')) === 'live',
        {
          timeout: 45_000,
        }
      )
      .toBe(true);
  });
  expect(fetched.filter((p) => p.endsWith('.mp4'))).toEqual([]);
  // Software rendering waits for the press, so its first view must not have fetched the engine.
  if (asks) expect(fetched.filter((p) => ENGINE.test(p))).toEqual([]);
  else expect(fetched.filter((p) => p.endsWith('.wasm'))).toHaveLength(1);
  // Measured 2026-12-15 on a clean build: 3.55 MB with the scene running (GPU), two thirds of it the
  // engine's WebAssembly and the cortex it draws; 0.75 MB without it (SwiftShader waits for a press).
  expect(total).toBeLessThan(asks ? 1.0e6 : 4.0e6);
});

test('the linked views download a layer when its button is pressed, once', async ({ page }) => {
  const { server, log, port } = (await serve(DIST, { base: BASE })) as {
    server: { close(): void };
    log: Sent[];
    port: number;
  };
  try {
    const problems = await watch(page, { cache: true });
    await page.goto(`http://127.0.0.1:${port}${BASE}`);
    const scene = page.locator('.crosshair [data-scene]');
    const readout = page.locator('.crosshair [aria-live]');
    const layer = (name: string) =>
      page
        .getByRole('group', { name: 'What to draw over the scan' })
        .getByRole('button', { name, exact: true });
    const sent = () =>
      ['field.nii.gz', 'fibres.trx'].map(
        (f) => log.filter((r) => r.path.endsWith(`/demo/${f}`)).length
      );
    await scene.scrollIntoViewIfNeeded();
    await begin(scene);
    await expect(readout).toContainText('Region', { timeout: 45_000 });
    expect(sent()).toEqual([0, 0]);
    await layer('Field').click();
    await expect(readout).toContainText('V/m', { timeout: 45_000 });
    expect(sent()).toEqual([1, 0]);
    await layer('Tracts').click();
    await expect(readout).toContainText(' of ', { timeout: 45_000 });
    expect(sent()).toEqual([1, 1]);
    await layer('Field').click();
    await expect(readout).toContainText('V/m', { timeout: 45_000 });
    expect(sent()).toEqual([1, 1]);
    expect(problems).toEqual([]);
  } finally {
    server.close();
  }
});

test('a guide page does not download the engine, and stays within its budget', async ({ page }) => {
  const { total, fetched } = await firstView(page, 'guide/meshes', async () => undefined);
  expect(fetched.filter((p) => ENGINE.test(p))).toEqual([]);
  // Measured 2026-12-15 at 0.86 to 1.40 MB, most of it pictures within the browser's lazy-loading
  // reach, which is why it varies from run to run.
  expect(total).toBeLessThan(1.6e6);
});
