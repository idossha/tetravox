/**
 * Every built page, in both themes: it loads with nothing going wrong (see `watch` in site.ts), shows a
 * heading and its text, never scrolls sideways at a phone, tablet or desktop width, and every picture
 * in or near the view decodes, has alt text and reserves its box before it arrives.
 *
 * Pages are enumerated from the build, never listed by hand, so a new page is checked the day it lands.
 * Faults this has caught: a scoped style that compiled to `.dark, html:not(.dark) { display: none }`
 * (a black site, no console error) and gallery pictures requested without the base path (fine in dev,
 * 404 once published).
 */
import { expect, test, type Page } from '@playwright/test';
import { isForwarder, pages, useTheme, watch } from './site';

const ALL = pages();
const WIDTHS = [1440, 768, 390];

test('the build has pages to check, and only pages', () => {
  expect(ALL.length).toBeGreaterThan(20);
  // A failed run leaves Markdown notes in test-results/; a build that picks them up publishes them.
  expect(ALL.filter((p) => /^(test-results|playwright-report)\//.test(p.route))).toEqual([]);
});

/** Pictures within half a screen below the fold that fail to decode, lack alt text or a box. */
async function badPictures(page: Page): Promise<string[]> {
  await page
    .waitForFunction(
      () =>
        [...document.images]
          .filter((i) => i.checkVisibility() && i.getBoundingClientRect().top < innerHeight * 1.5)
          .every((i) => i.complete),
      null,
      { timeout: 15_000 }
    )
    .catch(() => undefined); // the per-picture report below names what never arrived
  return page.evaluate(() =>
    [...document.images].flatMap((img) => {
      const r = img.getBoundingClientRect();
      if (r.width === 0 || r.bottom < 0 || r.top > innerHeight * 1.5) return [];
      if (!img.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];
      const name = img.currentSrc || img.src;
      const out: string[] = [];
      if (!img.complete || img.naturalWidth === 0) out.push(`does not decode: ${name}`);
      if (!img.hasAttribute('alt')) out.push(`no alt: ${name}`);
      // Its box is reserved when the markup gives the size, or when it is laid over a box that is.
      const placed = getComputedStyle(img).position === 'absolute';
      if (!placed && !(img.hasAttribute('width') && img.hasAttribute('height'))) {
        out.push(`no width and height: ${name}`);
      }
      return out;
    })
  );
}

for (const { route, html } of ALL) {
  // Forwarders leave as soon as they load; links.spec.ts checks where they arrive.
  if (isForwarder(html)) continue;
  for (const theme of ['dark', 'light'] as const) {
    test(`/${route} in ${theme}`, async ({ page }) => {
      const problems = await watch(page);
      await useTheme(page, theme);
      await page.goto(route);
      await page.waitForLoadState('networkidle');

      expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(
        theme === 'dark'
      );
      const h1 = page.locator('h1').first();
      await expect(h1).toBeVisible();
      // Visible and not painted over: what is under the heading's middle is the heading.
      expect(
        await h1.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return hit !== null && el.contains(hit);
        })
      ).toBe(true);
      expect(await page.evaluate(() => document.body.innerText.trim().length)).toBeGreaterThan(200);

      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(() => new Promise(requestAnimationFrame));
        const sideways = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        );
        expect.soft(sideways, `scrolls sideways by ${sideways} px at ${width} px`).toBe(0);
        expect.soft(await badPictures(page), `pictures at ${width} px`).toEqual([]);
      }

      await page.waitForLoadState('networkidle');
      expect(problems).toEqual([]);
    });
  }
}
