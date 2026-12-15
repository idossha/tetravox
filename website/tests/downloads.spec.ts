/**
 * The download buttons lead somewhere useful whatever GitHub answers. The page first links the
 * Releases page, then asks GitHub's API for the latest release and swaps in the exact files
 * (theme/home/release.ts); a refusal (403, the API's rate limit) or a failed request must leave the
 * Releases page in place, never an empty or broken link.
 */
import { expect, test, type Page, type Route } from '@playwright/test';
import { watch } from './site';

const LATEST = 'https://github.com/idossha/tetravox/releases/latest';
const API = 'https://api.github.com/repos/**';

async function downloads(page: Page, answer: (route: Route) => Promise<void>) {
  const problems = await watch(page);
  let asked = 0;
  await page.route(API, (route) => {
    asked++;
    return answer(route);
  });
  await page.goto('');
  await expect.poll(() => asked, { timeout: 10_000 }).toBe(1);
  await page.waitForTimeout(500);
  const links = await page
    .getByRole('link', { name: /^Download/ })
    .evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
  expect(links.length).toBeGreaterThan(0);
  return { links, problems };
}

for (const [name, answer] of [
  [
    'refuses the lookup (403)',
    (r: Route) => r.fulfill({ status: 403, json: { message: 'rate limit' } }),
  ],
  ['cannot be reached', (r: Route) => r.abort('internetdisconnected')],
] as const) {
  test(`the download button keeps the Releases page when GitHub ${name}`, async ({ page }) => {
    const { links } = await downloads(page, answer);
    expect(links.every((l) => l === LATEST)).toBe(true);
    // A refused lookup is the API's answer, not the page's fault; the browser still logs it.
  });
}

// The other side, so the two above are known to be able to fail: a good answer does change the link.
test('the download button names the file when GitHub answers', async ({ page }) => {
  const assets = [
    '-mac-arm64.dmg',
    '-mac-x64.dmg',
    '-win-x64.exe',
    '-linux-x86_64.AppImage',
    '-linux-amd64.deb',
    '-linux-x64.tar.gz',
  ].map((end) => ({
    name: `Tetravox-9.9.9${end}`,
    browser_download_url: `https://example.org/Tetravox-9.9.9${end}`,
  }));
  const { links, problems } = await downloads(page, (r) => r.fulfill({ json: { assets } }));
  expect(links.every((l) => l.startsWith('https://example.org/Tetravox-9.9.9-'))).toBe(true);
  expect(problems).toEqual([]);
});
