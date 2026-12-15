/**
 * The live scenes on the home page, judged by the numbers in their drawing buffers, never by a golden:
 * the picture differs between SwiftShader and a GPU, the rules below do not.
 *
 * Pages reach a scene only through `<LiveScene>` and its documented surface (theme/live/contract.ts):
 * `data-scene`, `data-state` (`poster` → `loading` → `live`), the poster `<img>`, and the controls by
 * their roles. Nothing here waits on a frame rate; every reading waits for the picture to stop changing.
 */
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sampleColormap } from '../../packages/engine/src/color/colormaps';
import { SCENES } from '../.vitepress/theme/live/scenes';
import {
  begin,
  count,
  grab,
  hex,
  keepBuffers,
  liveContexts,
  near,
  settled,
  type Picture,
  type Rgb,
} from './canvas';
import { DIST, watch } from './site';

/** Software rendering downloads, parses and draws a scene in seconds; give it room, not forever. */
const LIVE = { timeout: 45_000 };

const hero = (page: Page) => page.locator('[data-scene][data-state]').first();
/** The linked views, whichever layer they draw: a switch changes their `data-scene`. */
const linked = (page: Page) => page.locator('.crosshair [data-scene]');
const readout = (page: Page) => page.locator('.crosshair [aria-live]');
const layer = (page: Page, id: 'linked' | 'linked-field' | 'linked-tracts') =>
  page
    .getByRole('group', { name: 'What to draw over the scan' })
    .getByRole('button', { name: SCENES[id].name, exact: true });

async function open(page: Page) {
  const problems = await watch(page);
  await keepBuffers(page);
  await page.goto('');
  return problems;
}

async function live(page: Page, scene: ReturnType<typeof hero>) {
  await begin(scene);
  // The poster lifts once the scene asked for has drawn; a failure puts it back for good.
  await expect
    .poll(
      () =>
        scene.evaluate(
          (el: HTMLElement) =>
            `${el.dataset.state} ${getComputedStyle(el.querySelector('img')!).opacity}`
        ),
      LIVE
    )
    .toBe('live 0');
  return settled(page, scene);
}

const bgOf = async (page: Page): Promise<Rgb> =>
  hex(await hero(page).evaluate((el) => getComputedStyle(el).getPropertyValue('--t-bg')));

/** Drawn: any channel more than 8 levels from the page colour. */
const drawn = (bg: Rgb) => (c: Rgb) => !near(c, bg, 8);
/** Field colours (inferno above the threshold) are saturated; the cortex is neutral grey. */
const fieldColour = (bg: Rgb) => (c: Rgb) => drawn(bg)(c) && Math.max(...c) - Math.min(...c) > 40;

test('this leg renders the way it says it does', async ({ page }, info) => {
  await page.goto('');
  const renderer = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'none';
  });
  info.annotations.push({ type: 'renderer', description: renderer });
  const software = /SwiftShader|llvmpipe|software/i.test(renderer);
  if (info.project.name === 'software') expect(software, renderer).toBe(true);
  else if (!process.env.TETRAVOX_ALLOW_SOFTWARE_ANGLE) expect(software, renderer).toBe(false);
});

test('the hero shows a brain, framed, on the page colour', async ({ page }) => {
  const problems = await open(page);
  const pic = await live(page, hero(page));
  const bg = await bgOf(page);
  const { width: w, height: h } = pic;
  // The scene sits on the page itself: its corners are the page colour.
  for (const [x, y] of [
    [0, 0],
    [w - 1, 0],
    [0, h - 1],
    [w - 1, h - 1],
  ]) {
    const i = (y * w + x) * 4;
    expect(near([pic.data[i], pic.data[i + 1], pic.data[i + 2]], bg, 2)).toBe(true);
  }
  const share = count(pic, drawn(bg)) / (w * h);
  test.info().annotations.push({ type: 'drawn share', description: share.toFixed(3) });
  // A brain filling 70 to 92 % of the pane's shorter side covers roughly a fifth to a half of it.
  expect(share).toBeGreaterThan(0.15);
  expect(share).toBeLessThan(0.6);
  // Nothing touches an edge: the outer 2 px are background all round.
  const edges = [
    [0, 0, w, 2],
    [0, h - 2, w, h],
    [0, 0, 2, h],
    [w - 2, 0, w, h],
  ] as const;
  for (const box of edges) expect(count(pic, drawn(bg), [...box])).toBe(0);
  expect(count(pic, fieldColour(bg))).toBeGreaterThan(0);
  expect(problems).toEqual([]);
});

test('raising the threshold by keyboard only ever hides field', async ({ page }) => {
  const problems = await open(page);
  let pic = await live(page, hero(page));
  const bg = await bgOf(page);
  const slider = page.getByRole('slider');
  const coverage = page.getByText(/cm²/);
  const cm2 = async () => Number(/([\d.]+)\s*cm²/.exec(await coverage.innerText())![1]);

  const field = [count(pic, fieldColour(bg))];
  const area = [await cm2()];
  await slider.focus();
  for (const keys of [12, 12, 12, 12, 'End'] as const) {
    if (keys === 'End') await page.keyboard.press('End');
    else for (let i = 0; i < keys; i++) await page.keyboard.press('ArrowRight');
    pic = await settled(page, hero(page));
    field.push(count(pic, fieldColour(bg)));
    area.push(await cm2());
  }
  test.info().annotations.push({ type: 'field px, cm²', description: `${field} | ${area}` });
  for (let i = 1; i < field.length; i++) {
    // Anti-aliased edges may wobble by a few pixels; new field may not appear.
    expect(field[i]).toBeLessThanOrEqual(field[i - 1] * 1.01 + 20);
    expect(area[i]).toBeLessThan(area[i - 1]);
  }
  expect(field[0]).toBeGreaterThan(1000);
  expect(field.at(-1)!).toBeLessThan(field[0] * 0.03);
  expect(await slider.inputValue()).toBe(String(SCENES.field.threshold!.max));
  expect(problems).toEqual([]);
});

test('the colour bar is the engine’s colour map from lo to hi', async ({ page }) => {
  await page.goto('');
  const ramp = page.locator('[style*="linear-gradient"]').first();
  const css = await ramp.evaluate((el) => getComputedStyle(el).backgroundImage);
  const stops = [...css.matchAll(/rgb\((\d+), (\d+), (\d+)\) ([\d.]+)%/g)].map((m) => ({
    rgb: [Number(m[1]), Number(m[2]), Number(m[3])] as Rgb,
    at: Number(m[4]) / 100,
  }));
  expect(stops.length).toBeGreaterThan(2);
  expect(stops[0].at).toBe(0);
  expect(stops.at(-1)!.at).toBe(1);
  // The layer's scale is linear from the bar's lo to its hi, so a stop at fraction t is the colour map at t.
  for (const s of stops) {
    expect(near(s.rgb, sampleColormap('inferno', s.at), 1), `stop at ${s.at}`).toBe(true);
  }
  const ticks = await ramp.locator('xpath=..').innerText();
  expect(ticks).toContain(SCENES.field.bar!.lo.toFixed(3));
  expect(ticks).toContain(SCENES.field.bar!.hi.toFixed(3));
});

test('every scene draws, by mouse and by keyboard, and leaving frees it', async ({ page }) => {
  // Sixteen scene starts: 49 s alone under SwiftShader, past 60 s beside the other checks (2026-12-15).
  test.setTimeout(180_000);
  const problems = await open(page);
  const warnings: string[] = [];
  page.on('console', (m) => {
    // Chromium's words when it drops the oldest context to make room for a new one.
    if (/too many active webgl contexts|context lost/i.test(m.text())) warnings.push(m.text());
  });
  const scene = hero(page);
  const bg = await (async () => (await live(page, scene), bgOf(page)))();
  const choices = page.getByRole('group', { name: 'What to show' });
  const button = (id: keyof typeof SCENES) =>
    choices.getByRole('button', { name: SCENES[id].name, exact: true });
  const pictures = new Map<string, Picture>();

  const check = async (id: keyof typeof SCENES) => {
    await expect(button(id)).toHaveAttribute('aria-pressed', 'true');
    await expect(scene).toHaveAttribute('data-scene', id);
    const pic = await live(page, scene);
    expect(count(pic, drawn(bg)) / (pic.width * pic.height), id).toBeGreaterThan(0.05);
    for (const [other, p] of pictures)
      expect(pic.data.equals(p.data), `${id} = ${other}`).toBe(false);
    pictures.set(id, pic);
  };

  pictures.set('field', await grab(scene));
  await button('atlas').click();
  await check('atlas');
  await page.keyboard.press('Tab');
  await expect(button('tracts')).toBeFocused();
  await page.keyboard.press('Enter');
  await check('tracts');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await check('head');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+Tab');
  await expect(button('field')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(button('field')).toHaveAttribute('aria-pressed', 'true');
  await live(page, scene);

  // Switch fast and often: one context throughout, however many scenes it showed.
  for (let i = 0; i < 12; i++)
    await button((['atlas', 'tracts', 'head', 'field'] as const)[i % 4]).click();
  await live(page, scene);
  expect(await liveContexts(page)).toBe(1);

  // Leave and come back, within the site: every scene's context goes with it. Browsers keep about
  // sixteen, so eight round trips with two scenes each would start losing them if any stayed.
  for (let i = 0; i < 8; i++) {
    await linked(page).scrollIntoViewIfNeeded();
    await begin(linked(page));
    await expect(linked(page)).toHaveAttribute('data-state', 'live', LIVE);
    await expect.poll(() => liveContexts(page)).toBe(2);
    await page.getByRole('navigation').getByRole('link', { name: 'Gallery' }).first().click();
    await page.waitForURL('**/gallery');
    await expect.poll(() => liveContexts(page)).toBe(0);
    await page.goBack();
    await hero(page).scrollIntoViewIfNeeded();
    await begin(hero(page));
    await expect(hero(page)).toHaveAttribute('data-state', 'live', LIVE);
  }
  expect(warnings).toEqual([]);
  expect(problems).toEqual([]);
});

// The very first click must answer: until 2026-12-15 it was swallowed by the scene starting to turn.
for (const [id, answer] of [
  ['atlas', /^(Left|Right) [a-z][a-z ]+$/],
  ['field', /^(Left|Right) [a-z][a-z ]+, 0\.\d+ V\/m$/],
] as const) {
  test(`the first click in the ${id} scene names what is under it`, async ({ page }) => {
    const problems = await open(page);
    const scene = hero(page);
    await live(page, scene);
    if (id !== 'field') {
      await page
        .getByRole('group', { name: 'What to show' })
        .getByRole('button', { name: SCENES[id].name })
        .click();
      await expect(scene).toHaveAttribute('data-scene', id);
      await live(page, scene);
    }
    await scene.click(); // the centre, where the brain is
    await expect(page.locator('.hero .answer')).toHaveText(answer);
    expect(problems).toEqual([]);
  });
}

/**
 * Amber, the engine's default crosshair (`DEFAULT_OVERLAY_THEME.crosshair`, 1 / 0.85 / 0.2 at 0.9
 * alpha): a 1 px line, so anti-aliasing may halve it, and grey anatomy shows through. Red and green
 * well above blue; grey, white and the field's purples are not.
 */
const amber = (c: Rgb) => c[0] > 90 && c[1] > 0.6 * c[0] && c[2] < 0.5 * c[1];
/** The engine's chrome text, near-white (`DEFAULT_OVERLAY_THEME.text`, 0.92 / 0.94 / 0.98). */
const chromeText = (c: Rgb) => Math.min(...c) > 200 && Math.max(...c) - Math.min(...c) < 30;

/** The column and row in a box where most crosshair pixels line up. */
function crosshairIn(p: Picture, [x0, y0, x1, y1]: number[]) {
  let col = -1;
  let colN = 0;
  let row = -1;
  let rowN = 0;
  for (let x = x0; x < x1; x++) {
    const n = count(p, amber, [x, y0, x + 1, y1]);
    if (n > colN) [col, colN] = [x, n];
  }
  for (let y = y0; y < y1; y++) {
    const n = count(p, amber, [x0, y, x1, y + 1]);
    if (n > rowN) [row, rowN] = [y, n];
  }
  return { col, row, colN, rowN };
}

test('a click in a slice moves the crosshair there and changes the read-out', async ({ page }) => {
  const problems = await open(page);
  const scene = linked(page);
  await scene.scrollIntoViewIfNeeded();
  const before = await live(page, scene);
  await expect(readout(page)).toContainText('mm');
  const text = await readout(page).innerText();

  // The 2×2 layout is axial, coronal / sagittal, 3D (runtime.ts); the axial slice is top left.
  const qw = Math.floor(before.width / 2);
  const qh = Math.floor(before.height / 2);
  const axial = [4, 4, qw - 4, qh - 4];
  const was = crosshairIn(before, axial);
  expect(was.colN).toBeGreaterThan(qh * 0.3);
  expect(was.rowN).toBeGreaterThan(qw * 0.3);

  // A point inside the head, well away from where the crosshair starts.
  const at = { x: Math.round(qw * 0.6), y: Math.round(qh * 0.6) };
  expect(Math.abs(at.x - was.col) + Math.abs(at.y - was.row)).toBeGreaterThan(30);
  await scene.click({ position: at });
  await expect(readout(page)).not.toHaveText(text);
  const after = await settled(page, scene);
  const now = crosshairIn(after, axial);
  expect(Math.abs(now.col - at.x), `column ${now.col} for a click at ${at.x}`).toBeLessThanOrEqual(
    2
  );
  expect(Math.abs(now.row - at.y), `row ${now.row} for a click at ${at.y}`).toBeLessThanOrEqual(2);
  expect(problems).toEqual([]);
});

test('the mouse passing over the slices leaves the read-out at the crosshair', async ({ page }) => {
  const problems = await open(page);
  const scene = linked(page);
  await scene.scrollIntoViewIfNeeded();
  await live(page, scene);
  const text = await readout(page).innerText();
  expect(text).toContain('Region');
  const box = (await scene.boundingBox())!;
  // Inside the head, then the black corner that once read "141.5 mm" and no region (2026-12-15).
  for (const [x, y] of [
    [0.25, 0.2],
    [0.2, 0.3],
    [0.75, 0.2],
    [0.25, 0.7],
    [0.02, 0.02],
  ]) {
    await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 3 });
    await page.waitForTimeout(200);
    expect(await readout(page).innerText(), `mouse at ${x}, ${y}`).toBe(text);
  }
  expect(problems).toEqual([]);
});

/** Saturated: an atlas region, the field or a fibre. The scan is grey. */
const coloured = (c: Rgb) => Math.max(...c) - Math.min(...c) > 60;

test('atlas, field and tracts are drawn at one point, and a switch covers nothing', async ({
  page,
}) => {
  const problems = await open(page);
  const scene = linked(page);
  await scene.scrollIntoViewIfNeeded();
  let pic = await live(page, scene);
  const [w, h] = [Math.floor(pic.width / 2), Math.floor(pic.height / 2)];
  const axial = [4, 4, w - 4, h - 4];
  const cross = crosshairIn(pic, axial);
  const contexts = await liveContexts(page);
  const height = () =>
    page.locator('.crosshair').evaluate((el: HTMLElement) => el.getBoundingClientRect().height);
  const tall = await height();

  // What the demo-data script (website/scripts/demo/build.py) read at the same point with NumPy.
  const stats = JSON.parse(readFileSync(join(DIST, 'demo', 'stats.json'), 'utf8'));
  const { ras, fieldVm, fibres } = stats.linkedCursor as {
    ras: number[];
    fieldVm: number;
    fibres: number;
  };
  const where = `${ras.map((v) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`).join(', ')} mm`;
  const says = {
    linked: 'Left insula',
    'linked-field': `${fieldVm.toFixed(2)} V/m`,
    'linked-tracts': `${fibres} of ${stats.fibres.kept.toLocaleString('en')}`,
  };
  await expect(readout(page)).toContainText(where);
  await expect(readout(page)).toContainText(says.linked);

  // The still picture over the canvas, watched on every frame from here on.
  await scene.locator('img').evaluate((img) => {
    const seen = window as unknown as { __cover: number };
    seen.__cover = 0;
    const look = () => {
      seen.__cover = Math.max(seen.__cover, Number(getComputedStyle(img).opacity));
      requestAnimationFrame(look);
    };
    look();
  });

  const pictures = [pic];
  for (const id of ['linked-field', 'linked-tracts', 'linked'] as const) {
    await layer(page, id).click();
    await expect(layer(page, id)).toHaveAttribute('aria-pressed', 'true');
    await expect(readout(page)).toContainText(says[id], LIVE);
    await expect(readout(page)).toContainText(where);
    await expect(readout(page)).toContainText('Left insula');
    pic = await settled(page, scene);
    const now = crosshairIn(pic, axial);
    expect(Math.abs(now.col - cross.col) + Math.abs(now.row - cross.row), id).toBeLessThanOrEqual(
      2
    );
    const left = count(pic, coloured, [4, 4, w >> 1, h - 4]);
    const right = count(pic, coloured, [w >> 1, 4, w - 4, h - 4]);
    test.info().annotations.push({ type: id, description: `coloured px ${left} | ${right}` });
    expect(left + right, id).toBeGreaterThan(300);
    // The montage is over the left hemisphere, and left is left here (the NEU mark).
    if (id === 'linked-field') expect(left).toBeGreaterThan(right * 3);
    if (id !== 'linked') for (const p of pictures) expect(pic.data.equals(p.data), id).toBe(false);
    pictures.push(pic);
    expect(await height(), id).toBe(tall);
  }
  expect(pic.data.equals(pictures[0].data), 'back where it began').toBe(true);
  const cover = await page.evaluate(() => (window as unknown as { __cover: number }).__cover);
  expect(cover).toBe(0);
  expect(await liveContexts(page)).toBe(contexts);
  expect(problems).toEqual([]);
});

test('after a quick drag the fibres drawn are those where it ended', async ({ page }) => {
  // About 0.4 s a frame under SwiftShader, and every step of the drag draws one.
  test.setTimeout(150_000);
  // While `late` is set every question reaches the workers LATE ms late, so the drag outruns them on
  // any machine; `asked` is when the last one was put.
  const LATE = 600;
  type Post = { late: boolean; asked: number };
  await page.addInitScript((ms) => {
    const post: Post = { late: false, asked: 0 };
    Object.assign(window, { __post: post });
    const own = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (
      this: Worker,
      message: unknown,
      more?: StructuredSerializeOptions
    ) {
      post.asked = performance.now();
      if (post.late) setTimeout(() => own.call(this, message, more), ms);
      else own.call(this, message, more);
    } as typeof own;
  }, LATE);
  const post = (late: boolean) =>
    page.evaluate((v) => {
      (window as unknown as { __post: Post }).__post.late = v;
    }, late);
  const quietFor = () =>
    page.evaluate(() => performance.now() - (window as unknown as { __post: Post }).__post.asked);
  const problems = await open(page);
  const scene = linked(page);
  await scene.scrollIntoViewIfNeeded();
  const first = await live(page, scene);
  await layer(page, 'linked-tracts').click();
  await expect(readout(page)).toContainText(' of ', LIVE);
  await settled(page, scene);
  const [w, h] = [first.width / 2, first.height / 2];
  const box = (await scene.boundingBox())!;
  const a = { x: Math.round(w * 0.35), y: Math.round(h * 0.4) };
  const b = { x: Math.round(w * 0.62), y: Math.round(h * 0.55) };

  await post(true);
  await page.mouse.move(box.x + a.x, box.y + a.y);
  await page.mouse.down();
  await page.mouse.move(box.x + b.x, box.y + b.y, { steps: 10 });
  await page.mouse.up();
  await page.mouse.move(box.x + w * 1.5, box.y - 20);
  await expect.poll(quietFor, LIVE).toBeGreaterThan(3 * LATE);
  await post(false);
  const dragged = await settled(page, scene);
  const text = await readout(page).innerText();

  await scene.click({ position: a });
  await expect(readout(page)).not.toHaveText(text);
  await settled(page, scene);
  await scene.click({ position: b });
  await page.mouse.move(box.x + w * 1.5, box.y - 20);
  await expect.poll(() => readout(page).innerText()).toBe(text);
  const clicked = await settled(page, scene);
  expect(clicked.data.equals(dragged.data)).toBe(true);
  expect(problems).toEqual([]);
});

test('every slice carries its left/right mark', async ({ page }) => {
  const problems = await open(page);
  const scene = linked(page);
  await scene.scrollIntoViewIfNeeded();
  const pic = await live(page, scene);
  const qw = Math.floor(pic.width / 2);
  const qh = Math.floor(pic.height / 2);
  // The badge is drawn top right of each 2D pane (engine overlay/badge.ts).
  const corner = (qx: number, qy: number): [number, number, number, number] => [
    qx + Math.round(qw * 0.75),
    qy,
    qx + qw,
    qy + Math.round(qh * 0.15),
  ];
  const marks = {
    axial: count(pic, chromeText, corner(0, 0)),
    coronal: count(pic, chromeText, corner(qw, 0)),
    sagittal: count(pic, chromeText, corner(0, qh)),
    view3d: count(pic, chromeText, corner(qw, qh)),
  };
  test.info().annotations.push({ type: 'mark px', description: JSON.stringify(marks) });
  for (const id of ['axial', 'coronal', 'sagittal'] as const) {
    expect(marks[id], id).toBeGreaterThan(15);
  }
  expect(problems).toEqual([]);
});
