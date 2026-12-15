/**
 * The home page on a phone (390 x 844, touch, coarse pointer). A scene waits for a press there and says
 * what the press costs; one finger scrolls the page unless the visitor chose to turn the model; a tap
 * still answers. The download figure on the button is checked against the bytes the server sent, so it
 * cannot drift as the engine grows (ENGINE_BYTES in theme/live/scenes.ts).
 */
import { expect, test, type Page } from '@playwright/test';
import { keepBuffers, settled } from './canvas';
import { BASE, DIST, watch } from './site';
import { serve } from './serve.mjs';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const hero = (page: Page) => page.locator('[data-scene][data-state]').first();
const answer = (page: Page) => page.locator('.hero .answer');
const LIVE = { timeout: 45_000 };

async function open(page: Page) {
  const problems = await watch(page, { cache: true });
  await keepBuffers(page);
  const { server, log, port } = (await serve(DIST, { base: BASE })) as {
    server: { close(): void };
    log: { bytes: number }[];
    port: number;
  };
  await page.goto(`http://127.0.0.1:${port}${BASE}`);
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
  return { problems, log, close: () => server.close() };
}

/** A finger's own events. Chromium's `Input.synthesizeScrollGesture` scrolls nothing on Linux, not even a blank page. */
async function swipeUp(page: Page, x: number, y: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 10; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: y - 16 * i }],
    });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test('the scene waits for a press that costs what it says, and a tap then names a region', async ({
  page,
}) => {
  const { problems, log, close } = await open(page);
  try {
    const scene = hero(page);
    const start = scene.getByRole('button', { name: /Turn it in 3D/ });
    await expect(start).toBeVisible();
    // A still picture neither turns nor answers, so the hint waits.
    await expect(page.locator('.hero .hint')).toHaveCSS('opacity', '0');
    const said = Number(/\(([\d.]+) MB\)/.exec(await start.innerText())![1]) * 1e6;
    await page.waitForLoadState('networkidle');
    const before = log.length;
    await start.tap();
    await expect(scene).toHaveAttribute('data-state', 'live', LIVE);
    await settled(page, scene);
    await page.waitForLoadState('networkidle');
    const sent = log.slice(before).reduce((n, r) => n + r.bytes, 0);
    test.info().annotations.push({ type: 'press', description: `said ${said}, sent ${sent}` });
    expect(Math.abs(sent - said)).toBeLessThanOrEqual(said * 0.1);

    // A tap in the atlas answers at once, with no "Turn the model" first.
    await page
      .getByRole('group', { name: 'What to show' })
      .getByRole('button', { name: 'Atlas' })
      .tap();
    await expect(scene).toHaveAttribute('data-scene', 'atlas');
    await settled(page, scene);
    const box = (await scene.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height * 0.45);
    await expect(answer(page)).toHaveText(/^(Left|Right) [a-z][a-z ]+$/);

    // The read-out and the "Turn the model" button do not sit on each other.
    const a = (await answer(page).boundingBox())!;
    const b = (await scene
      .getByRole('button', { name: /Turn the model|scroll the page/ })
      .boundingBox())!;
    const apart =
      a.x + a.width <= b.x ||
      b.x + b.width <= a.x ||
      a.y + a.height <= b.y ||
      b.y + b.height <= a.y;
    expect(apart, `answer ${JSON.stringify(a)}, button ${JSON.stringify(b)}`).toBe(true);

    // A finger that starts on the scene scrolls the page and leaves the answer alone.
    const said2 = await answer(page).innerText();
    const y0 = await page.evaluate(() => scrollY);
    await swipeUp(page, box.x + box.width * 0.7, box.y + box.height * 0.6);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(y0 + 50);
    await expect(answer(page)).toHaveText(said2);
    expect(problems).toEqual([]);
  } finally {
    close();
  }
});

test('the linked views start in the layer chosen over the still picture, at the cost they say', async ({
  page,
}) => {
  const { problems, log, close } = await open(page);
  try {
    const section = page.locator('.crosshair');
    const scene = section.locator('[data-scene]');
    const height = () => section.evaluate((el: HTMLElement) => el.getBoundingClientRect().height);
    await scene.scrollIntoViewIfNeeded();
    const tall = await height();
    for (const [name, file] of [
      ['Field', 'live-linked-field'],
      ['Tracts', 'live-linked-tracts'],
    ]) {
      await section.getByRole('button', { name, exact: true }).tap();
      await expect(scene.locator('img')).toHaveAttribute('src', new RegExp(`/${file}\\.webp$`));
      expect(await height(), name).toBe(tall);
    }
    const start = scene.getByRole('button', { name: /Turn it in 3D/ });
    const said = Number(/\(([\d.]+) MB\)/.exec(await start.innerText())![1]) * 1e6;
    await page.waitForLoadState('networkidle');
    const before = log.length;
    await start.tap();
    await expect(section.locator('[aria-live]')).toContainText(' of ', LIVE);
    await settled(page, scene);
    await page.waitForLoadState('networkidle');
    const sent = log.slice(before).reduce((n, r) => n + r.bytes, 0);
    test.info().annotations.push({ type: 'press', description: `said ${said}, sent ${sent}` });
    expect(Math.abs(sent - said)).toBeLessThanOrEqual(said * 0.1);
    expect(await height(), 'with its read-out').toBe(tall);
    expect(problems).toEqual([]);
  } finally {
    close();
  }
});

test('moving the slider over the still picture starts the scene at that value', async ({
  page,
}) => {
  const { problems, close } = await open(page);
  try {
    const scene = hero(page);
    const slider = page.getByRole('slider');
    await slider.scrollIntoViewIfNeeded();
    const s = (await slider.boundingBox())!;
    await page.touchscreen.tap(s.x + s.width * 0.75, s.y + s.height / 2);
    await expect(scene).toHaveAttribute('data-state', 'live', LIVE);
    const value = await slider.inputValue();
    expect(Number(value)).toBeGreaterThan(Number(await slider.getAttribute('min')));
    const ended = await settled(page, scene);
    // Set the same value again while live: the picture must already be that one.
    await slider.focus();
    await page.keyboard.press('ArrowRight');
    await settled(page, scene);
    await page.keyboard.press('ArrowLeft');
    expect(await slider.inputValue()).toBe(value);
    const again = await settled(page, scene);
    expect(again.data.equals(ended.data)).toBe(true);
    expect(problems).toEqual([]);
  } finally {
    close();
  }
});
