/**
 * The live scenes' still pictures: each scene drawn by the page's own runtime, at rest, with the
 * camera and threshold the live scene starts with, written to docs/screenshots/2026-08-29/home/
 * live-<scene>.png (scripts/images.mjs makes the webp the page shows).
 *
 * Against the running dev server (`pnpm --filter @tetravox/website dev`):
 *
 *   node website/scripts/demo/posters.mjs [http://127.0.0.1:5181/] [scene ...]
 *
 * Each picture is 400 CSS px wide at 4.8 device pixels per CSS pixel (1920 px wide), so the engine's
 * left/right mark and slice letters stay readable when the page shrinks the picture to a phone's
 * width. The 3D scenes are 6:5 on a transparent background, so one file serves both themes; the
 * linked scenes are 16:13 on black, as they are live. Headless Chromium on the platform GPU.
 */
/* global document, location, btoa -- draw() runs in the page */
import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('@playwright/test');

const [url = 'http://127.0.0.1:5181/', ...only] = process.argv.slice(2);
const OUT = fileURLToPath(new URL('../../../docs/screenshots/2026-08-29/home/', import.meta.url));
const WIDTH = 400;
const DPR = 4.8;
const SCENES = {
  field: 6 / 5,
  atlas: 6 / 5,
  tracts: 6 / 5,
  head: 6 / 5,
  linked: 16 / 13,
  'linked-field': 16 / 13,
  'linked-tracts': 16 / 13,
};

/** Runs in the page: draw one scene and return it as base64 PNG. */
async function draw({ scene, width, height, dpr }) {
  const { LiveRuntime } = await import('/.vitepress/theme/live/runtime.ts');
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px`;
  document.body.appendChild(canvas);
  let failure;
  const r = new LiveRuntime({
    canvas,
    dpr,
    base: (f) => new URL(f, location.origin).href,
    onReadout: () => {},
    onFailed: (m) => (failure = m),
  });
  r.resize(width / height);
  const linked = scene.startsWith('linked');
  r.setTheme(linked ? [0, 0, 0] : [0.086, 0.094, 0.11], false);
  await r.show(scene);
  await r.engine.whenSettled();
  if (failure) throw new Error(failure);
  const blob = await r.engine.screenshot({
    target: 'grid',
    width: canvas.width,
    height: canvas.height,
    scale: 1,
    background: linked ? 'scene' : 'transparent',
    include: {
      colorbar: false,
      orientationLabels: linked,
      crosshair: linked,
      cornerInfo: false,
      scaleBar: false,
      orientationCube: false,
    },
    autoTrim: false,
  });
  r.destroy();
  canvas.remove();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768)
    s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}

const browser = await chromium.launch({ headless: true, channel: 'chromium' });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(url);
  for (const [scene, aspect] of Object.entries(SCENES)) {
    if (only.length && !only.includes(scene)) continue;
    const png = await page.evaluate(draw, {
      scene,
      width: WIDTH,
      height: WIDTH / aspect,
      dpr: DPR,
    });
    const file = `${OUT}live-${scene}.png`;
    writeFileSync(file, Buffer.from(png, 'base64'));
    console.log(file);
  }
} finally {
  await browser.close();
}
