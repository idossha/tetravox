/**
 * The two audiences stay apart, and old addresses still arrive.
 *
 * The guide's sidebar is for somebody using the app and the developers' sidebar for somebody changing
 * it (website/.vitepress/config.ts); a link across is a reader sent down the wrong path. Every sidebar
 * link must also be a built page, because VitePress checks links in Markdown but not in the config.
 * The forwarders (theme/Moved.vue) and the single-page contract's old heading ids
 * (scripts/sync.mjs, `MOVED`) must land on the section that now holds the text.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BASE, isForwarder, pages, watch } from './site';

const ROUTES = new Set(pages().map((p) => p.route));

async function sidebarLinks(page: Page, route: string): Promise<string[]> {
  await page.goto(route);
  const nav = page.getByRole('navigation', { name: 'Sidebar Navigation' });
  await expect(nav.getByRole('link').first()).toBeAttached();
  return nav
    .getByRole('link')
    .evaluateAll((as) => as.map((a) => new URL((a as HTMLAnchorElement).href).pathname));
}

const route = (path: string) =>
  decodeURI(path)
    .slice(BASE.length)
    .replace(/\.html$/, '');

test('the guide sidebar holds no developer page, and every link is a page', async ({ page }) => {
  const links = await sidebarLinks(page, 'guide/panes');
  expect(links.length).toBeGreaterThan(10);
  expect(links.filter((l) => l.includes('/developers/'))).toEqual([]);
  expect(links.filter((l) => !ROUTES.has(route(l)))).toEqual([]);
});

test('the developer sidebar holds no guide page, and every link is a page', async ({ page }) => {
  const links = await sidebarLinks(page, 'developers/');
  expect(links.length).toBeGreaterThan(10);
  expect(links.filter((l) => l.includes('/guide/'))).toEqual([]);
  expect(links.filter((l) => !ROUTES.has(route(l)))).toEqual([]);
});

// The build fails on a link to a missing page, but not on a missing heading, nor on an absolute link
// to the published site (the guide has those, so that they also work on GitHub).
test('every link inside the site lands on a page and a heading that exist', () => {
  const SITE = 'https://idossha.github.io/tetravox/';
  const ids = new Map(
    pages().map((p) => [
      p.route,
      new Set([...p.html.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => id)),
    ])
  );
  const lost = new Set<string>();
  let checked = 0;
  for (const p of pages()) {
    for (const [, raw] of p.html.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)) {
      const href = raw.replace(/&amp;/g, '&').replace(SITE, BASE);
      if (/^[a-z]+:/i.test(href)) continue;
      const url = new URL(href, `http://site${BASE}${p.route}`);
      if (/\.(?!html$)\w+$/.test(url.pathname)) continue; // a picture or a clip: fallbacks.spec.ts
      checked++;
      const to = ids.get(route(url.pathname));
      const id = decodeURIComponent(url.hash.slice(1));
      if (!to || (id && !to.has(id))) lost.add(`/${p.route} links to ${href}`);
    }
  }
  expect(checked).toBeGreaterThan(1000);
  expect([...lost]).toEqual([]);
});

// Where each merged page went, by hand: these are promises made to old links, not derived facts.
const FORWARDED: Record<string, string> = {
  'guide/isosurfaces': 'guide/volume-layers#isosurfaces',
  'guide/vector-fields': 'guide/meshes#vector-fields',
};

test('every forwarder is one this check knows', () => {
  const found = pages()
    .filter((p) => isForwarder(p.html))
    .map((p) => p.route);
  expect(found.sort()).toEqual(Object.keys(FORWARDED).sort());
});

for (const [from, to] of Object.entries(FORWARDED)) {
  test(`/${from} arrives at /${to}`, async ({ page }) => {
    const problems = await watch(page);
    await page.goto(from);
    await page.waitForURL(`**${BASE}${to}`);
    await expect(page.locator(`#${to.split('#')[1]}`)).toBeVisible();
    expect(problems).toEqual([]);
  });
}

// The job file and the client were part of /automation, and what came after them still earlier.
for (const [id, to] of [
  ['_2-2-presets', 'developers/job-file'],
  ['finding-the-app', 'developers/job-file'],
  ['native-scene-api', 'developers/automation-internals'],
]) {
  test(`/automation#${id} arrives at /${to}`, async ({ page }) => {
    const problems = await watch(page);
    await page.goto(`automation#${id}`);
    await page.waitForURL(`**${BASE}${to}#${id}`);
    await expect(page.locator(`#${id}`)).toBeVisible();
    expect(problems).toEqual([]);
  });
}

// Heading ids of the contract when it was one page, as VitePress slugged them. The section numbers
// are read from docs/ARCHITECTURE.md, so a renumbered section fails here rather than on a reader.
const contract = readFileSync(
  fileURLToPath(new URL('../../docs/ARCHITECTURE.md', import.meta.url)),
  'utf8'
);
for (const [old, num, to] of [
  ['_7-1-gl-kit-and-capabilities-packages-engine-src-gl', '7.1', 'developers/architecture-7#s7-1'],
  ['_6-5-worker-protocol', '6.5', 'developers/architecture-6-5'],
]) {
  test(`/developers/architecture#${old} arrives at /${to}`, async ({ page }) => {
    expect(contract).toMatch(new RegExp(`^#{2,4} ${num.replace('.', '\\.')} `, 'm'));
    const problems = await watch(page);
    await page.goto(`developers/architecture#${old}`);
    await page.waitForURL(`**${BASE}${to}`);
    if (to.includes('#')) await expect(page.locator(`#${to.split('#')[1]}`)).toBeAttached();
    else await expect(page.locator('h1')).toContainText(num);
    expect(problems).toEqual([]);
  });
}
