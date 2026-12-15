/**
 * Draws `public/social.jpg`, the picture other sites show beside a link to this one (1200 x 630, the
 * size they all accept), from the hero's still and the site's own heading font. Run by hand after the
 * hero or its headline changes, and commit the result:
 *
 *   node website/scripts/social.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const WEBSITE = join(dirname(fileURLToPath(import.meta.url)), '..');
const STILL = join(WEBSITE, '../docs/screenshots/2026-08-29/home/live-field.png');
const data = (type, file) => `data:${type};base64,${readFileSync(file).toString('base64')}`;

const page = `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: Jost; src: url(${data('font/woff2', join(WEBSITE, '.vitepress/theme/fonts/jost-latin.woff2'))}); font-weight: 100 900; }
body { margin: 0; width: 1200px; height: 630px; overflow: hidden; background: #16181c; color: #dfe3ea; display: grid; grid-template-columns: 500px 700px; align-items: center; }
div { padding-left: 64px; }
b { display: flex; align-items: center; gap: 14px; font: 500 34px/1 Jost; }
b img { width: 44px; }
h1 { margin: 44px 0 0; font: 500 48px/1.12 Jost; white-space: pre-line; letter-spacing: -0.01em; }
p { margin: 28px 0 0; font: 400 23px/1.45 -apple-system, 'Segoe UI', sans-serif; color: #99a1ae; }
.still { width: 700px; }
</style><div><b><img src="${data('image/svg+xml', join(WEBSITE, 'public/logo.svg'))}">Tetravox</b>
<h1>Scans, meshes,\ntracts and fields,\nunder one crosshair</h1>
<p>Free desktop viewer for brain imaging and brain stimulation</p></div>
<img class="still" src="${data('image/png', STILL)}">`;

const browser = await chromium.launch();
const tab = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await tab.setContent(page, { waitUntil: 'load' });
await tab.evaluate('document.fonts.ready');
await tab.screenshot({ path: join(WEBSITE, 'public/social.jpg'), type: 'jpeg', quality: 88 });
await browser.close();
