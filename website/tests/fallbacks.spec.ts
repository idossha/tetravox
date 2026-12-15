/**
 * What a visitor gets when the page cannot do everything: no WebGL2, reduced motion, no JavaScript.
 *
 * The no-JavaScript half reads the built HTML from disk, which is exactly what such a visitor receives,
 * and also checks every root-relative address in it: each must sit under the base and name a file the
 * build holds. That is the published-only failure (`/shots/x.webp` instead of `/tetravox/shots/x.webp`)
 * caught before a browser is involved.
 */
import { expect, test, type Page } from '@playwright/test';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { begin, grab, keepBuffers } from './canvas';
import { BASE, DIST, pages, watch } from './site';

const ALL = pages();

const asked = (page: Page) =>
  page.evaluate(() => (window as unknown as { __asked: number }).__asked);

test('without WebGL2 the pictures and the words stay, and nothing throws', async ({ page }) => {
  const problems = await watch(page);
  await page.addInitScript(() => {
    const own = HTMLCanvasElement.prototype.getContext;
    let n = 0;
    Object.defineProperty(window, '__asked', { get: () => n });
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      type: string,
      options?: object
    ) {
      if (/webgl/.test(type)) {
        n++;
        return null;
      }
      return own.call(this, type, options);
    } as typeof own;
  });
  await page.goto('');
  await expect(page.locator('h1')).toBeVisible();
  let before = 0;
  for (const scene of await page.locator('[data-scene]').all()) {
    await scene.scrollIntoViewIfNeeded();
    // It asked for WebGL2, was refused, and went back to its picture.
    await expect.poll(() => asked(page)).toBeGreaterThan(before);
    before = await asked(page);
    await expect(scene).toHaveAttribute('data-state', 'poster');
    const poster = scene.locator('img');
    await expect(poster).toBeVisible();
    await expect(poster).toHaveCSS('opacity', '1');
    expect(await poster.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
    expect(await poster.getAttribute('alt')).toBeTruthy();
  }
  // The linked views say why they stay still, and their switch still changes the picture.
  const section = page.locator('.crosshair');
  await expect(section.locator('[aria-live]')).toContainText('cannot draw WebGL 2');
  for (const [name, file] of [
    ['Field', 'live-linked-field'],
    ['Tracts', 'live-linked-tracts'],
  ]) {
    await section.getByRole('button', { name, exact: true }).click();
    const poster = section.locator('[data-scene] img');
    await expect(poster).toHaveAttribute('src', new RegExp(`/${file}\\.webp$`));
    await expect
      .poll(() => poster.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0))
      .toBe(true);
  }
  expect(problems).toEqual([]);
});

/**
 * Counts `play()` calls. Playwright's Chromium cannot decode H.264, so whether the clip *would* play
 * is read from the page asking it to, not from the video's clock.
 */
async function countPlays(page: Page) {
  await page.addInitScript(() => {
    const own = HTMLMediaElement.prototype.play;
    let n = 0;
    Object.defineProperty(window, '__plays', { get: () => n });
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      n++;
      return own.call(this);
    };
  });
  return () => page.evaluate(() => (window as unknown as { __plays: number }).__plays);
}

test('with reduced motion nothing moves by itself and the clip waits', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const problems = await watch(page);
  await keepBuffers(page);
  const plays = await countPlays(page);
  await page.goto('');
  const scene = page.locator('[data-scene][data-state]').first();
  await begin(scene);
  await expect(scene).toHaveAttribute('data-state', 'live', { timeout: 45_000 });
  // No entrance: the first picture that shows is the one that stays.
  await expect(scene.locator('img')).toHaveCSS('opacity', '0', { timeout: 45_000 });
  const first = await grab(scene);
  await page.waitForTimeout(2000);
  expect((await grab(scene)).data.equals(first.data)).toBe(true);

  const clip = page.locator('video').first();
  await clip.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  expect(await plays()).toBe(0);
  await expect(clip).toHaveAttribute('controls', /.*/);
  expect(problems).toEqual([]);
});

// The other side of the test above, so it is known to be able to fail.
test('without reduced motion the clip is asked to play once it is on screen', async ({ page }) => {
  const problems = await watch(page);
  const plays = await countPlays(page);
  await page.goto('');
  expect(await plays()).toBe(0);
  await page.locator('video').first().scrollIntoViewIfNeeded();
  await expect.poll(plays).toBeGreaterThan(0);
  expect(problems).toEqual([]);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the home page has its words, its links and its downloads', async ({ page }) => {
    await page.goto('');
    await expect(page.locator('h1')).toBeVisible();
    expect((await page.locator('main').innerText()).length).toBeGreaterThan(1000);
    const downloads = page.locator('a[href*="/releases/"]');
    // The hero button, the one in "Get Tetravox", and one per file (theme/home/GetIt.vue).
    expect(await downloads.count()).toBeGreaterThanOrEqual(8);
    for (const path of ['get-started', 'gallery', 'developers/']) {
      await expect(page.locator(`a[href="${BASE}${path}"]`).first()).toBeAttached();
    }
    // The live scenes are their pictures.
    for (const poster of await page.locator('[data-scene] img').all()) {
      await poster.scrollIntoViewIfNeeded();
      await expect
        .poll(() => poster.evaluate((i: HTMLImageElement) => i.naturalWidth))
        .toBeGreaterThan(0);
    }
  });

  test('a guide page has its words and its sidebar', async ({ page }) => {
    await page.goto('guide/panes');
    await expect(page.locator('h1')).toBeVisible();
    expect((await page.locator('main').innerText()).length).toBeGreaterThan(1000);
    expect(
      await page.getByRole('navigation', { name: 'Sidebar Navigation' }).getByRole('link').count()
    ).toBeGreaterThan(10);
  });
});

test('every address in the HTML is under the base and names a file in the build', () => {
  const bad: string[] = [];
  let checked = 0;
  for (const { route, html } of ALL) {
    for (const [, attr, value] of html.matchAll(
      // What the browser fetches with no script; `data-*` paths are the gallery's, rebased by its script.
      /\s(src|href|poster)="(\/[^"/][^"]*)"/g
    )) {
      checked++;
      const path = decodeURI(value.replace(/&amp;/g, '&').split(/[?#]/)[0]);
      if (!path.startsWith(BASE)) {
        bad.push(`/${route}: ${attr}="${value}" is outside ${BASE}`);
        continue;
      }
      const rel = path.slice(BASE.length);
      // As the host resolves it (tests/serve.mjs): the file, then `.html`, then `index.html`.
      const found = [rel, `${rel}.html`, join(rel, 'index.html')].some((p) =>
        statSync(join(DIST, p), { throwIfNoEntry: false })?.isFile()
      );
      if (!found) bad.push(`/${route}: ${attr}="${value}" names no file`);
    }
  }
  expect(checked).toBeGreaterThan(1000);
  expect(bad).toEqual([]);
});
