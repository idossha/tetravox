/**
 * The test server behaves like the published host; if it served everything, every base-path check
 * would pass on a site that 404s once published.
 */
import { expect, test } from '@playwright/test';
import { relative } from 'node:path';
import { BASE, DIST, walk } from './site';

test('the server serves the base only, and resolves pages, ranges and types as the host does', async ({
  request,
}) => {
  const origin = new URL(test.info().project.use.baseURL!).origin;
  const get = (path: string, headers = {}) =>
    request.get(origin + path, { headers, maxRedirects: 0 });
  expect((await get('/favicon.svg')).status()).toBe(404);
  expect((await get(`${BASE}favicon.svg`)).status()).toBe(200);
  const page = await get(`${BASE}guide/panes`);
  expect(page.status()).toBe(200);
  expect(page.headers()['content-type']).toContain('text/html');
  expect((await get(`${BASE}no-such-page`)).status()).toBe(404);
  const part = await get(`${BASE}demo/cortex.gii`, { range: 'bytes=0-99' });
  expect(part.status()).toBe(206);
  expect((await part.body()).length).toBe(100);
  const [wasm] = walk(DIST, (p) => p.endsWith('.wasm'));
  expect((await get(BASE + relative(DIST, wasm))).headers()['content-type']).toBe(
    'application/wasm'
  );
});
