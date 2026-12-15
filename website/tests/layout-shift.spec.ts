/**
 * No page moves under a first-time visitor: the cumulative layout shift of a fresh load stays under
 * 0.1 (the "good" bound of Core Web Vitals) at a phone and a laptop width. A local server delivers
 * everything at once, which hides shifts a slow link would show; pages.spec.ts's width-and-height rule
 * is the half of this that does not depend on timing.
 */
import { expect, test } from '@playwright/test';
import { isForwarder, pages } from './site';

for (const { route, html } of pages()) {
  if (isForwarder(html)) continue;
  for (const width of [390, 1280]) {
    test(`/${route} at ${width} px shifts less than 0.1`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.route(/^https:\/\/api\.github\.com\//, (r) => r.fulfill({ json: {} }));
      await page.goto(route);
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(500);
      const cls = await page.evaluate(
        () =>
          new Promise<number>((done) => {
            let sum = 0;
            new PerformanceObserver((list) => {
              for (const e of list.getEntries() as unknown as {
                value: number;
                hadRecentInput: boolean;
              }[]) {
                if (!e.hadRecentInput) sum += e.value;
              }
            }).observe({ type: 'layout-shift', buffered: true });
            setTimeout(() => done(sum), 100);
          })
      );
      expect(cls).toBeLessThan(0.1);
    });
  }
}
