/**
 * The site's checks run against the BUILT site, served under the published base path by
 * `tests/serve.mjs`, because the faults that matter here never show in `vitepress dev`: a path that
 * forgets the base, a style rule that compiles differently, a download nobody asked for.
 *
 * Build first, at the base the checks serve (docs/TESTING.md "The website's checks"):
 *   TETRAVOX_DOCS_BASE=/tetravox/ pnpm --filter @tetravox/website build
 *   pnpm --filter @tetravox/website check
 *
 * `@playwright/test` is the root's exact pin (docs/TESTING.md §2). Two legs, both headless (AGENTS.md
 * rule 8): `software` forces SwiftShader, which is what CI has, and runs everything; `gpu` runs the
 * live scenes and the first-view weight on this machine's graphics card. Like the engine's
 * `chromium-angle` it is not registered on Linux, where CI has no GPU to give it;
 * `TETRAVOX_ANGLE_LEG=1` turns it on for a Linux workstation.
 */
import { defineConfig, type PlaywrightTestProject } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASE, DIST } from './tests/site';

// A dist built at another base passes nothing but 404s; say so once instead of in every test.
const index = join(DIST, 'index.html');
if (!existsSync(index)) {
  throw new Error(`No built site at ${DIST}. Run: TETRAVOX_DOCS_BASE=${BASE} pnpm build`);
}
if (!readFileSync(index, 'utf8').includes(`"${BASE}assets/`)) {
  throw new Error(`${DIST} was not built at ${BASE}. Run: TETRAVOX_DOCS_BASE=${BASE} pnpm build`);
}

const PORT = Number(process.env.TETRAVOX_SITE_PORT || 4176);

/** Deterministic pixels: DPR 1 so a canvas pixel is a CSS pixel, no subpixel text. */
const ARGS = ['--force-device-scale-factor=1', '--disable-lcd-text', '--font-render-hinting=none'];

const gpu: PlaywrightTestProject = {
  name: 'gpu',
  // What depends on the renderer: the scenes, their fallbacks, and what a first view downloads.
  testMatch: /(live|weight|fallbacks|phone)\.spec\.ts/,
  // The full Chromium reaches the platform GPU headless (docs/TESTING.md §2.1).
  use: { browserName: 'chromium', channel: 'chromium', launchOptions: { args: ARGS } },
};

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  // A live scene under SwiftShader takes seconds to download, parse and draw; a page check takes one.
  timeout: 60_000,
  reporter: process.env.CI
    ? [['github'], ['list'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}${BASE}`,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    headless: true,
    trace: process.env.CI ? 'retain-on-failure' : 'off',
  },
  projects: [
    {
      name: 'software',
      use: {
        browserName: 'chromium',
        // Chosen, not permitted: this leg is what a GPU-less runner sees, on every machine.
        launchOptions: { args: [...ARGS, '--use-gl=angle', '--use-angle=swiftshader'] },
      },
    },
    ...(process.platform !== 'linux' || process.env.TETRAVOX_ANGLE_LEG ? [gpu] : []),
  ],
  webServer: {
    command: `node tests/serve.mjs "${DIST}" ${PORT} ${BASE}`,
    url: `http://127.0.0.1:${PORT}${BASE}`,
    reuseExistingServer: false,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
