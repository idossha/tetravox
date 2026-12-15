/**
 * Reading what a live scene drew, as numbers.
 *
 * `keepBuffers` makes every WebGL2 context keep its drawing buffer, so the picture can be read back at
 * any time instead of only inside the frame that drew it; it changes when the buffer is cleared, never
 * what is drawn. It also keeps every context it hands out in `window.__contexts`, so a check can count
 * the ones still alive after a scene is gone.
 */
import { expect, type Locator, type Page } from '@playwright/test';

export async function keepBuffers(page: Page) {
  await page.addInitScript(() => {
    const own = HTMLCanvasElement.prototype.getContext;
    const contexts: WebGL2RenderingContext[] = [];
    Object.assign(window, { __contexts: contexts });
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      type: string,
      options?: object
    ) {
      if (type !== 'webgl2') return own.call(this, type, options);
      const gl = own.call(this, type, { ...options, preserveDrawingBuffer: true });
      if (gl && !contexts.includes(gl as WebGL2RenderingContext)) {
        contexts.push(gl as WebGL2RenderingContext);
      }
      return gl;
    } as typeof own;
  });
}

/** WebGL2 contexts handed out so far that are not lost. */
export const liveContexts = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __contexts: WebGL2RenderingContext[] }).__contexts.filter(
        (gl) => !gl.isContextLost()
      ).length
  );

export interface Picture {
  width: number;
  height: number;
  /** RGBA, row 0 at the top. */
  data: Buffer;
}

/** The drawing buffer of the canvas inside `scene`. */
export async function grab(scene: Locator): Promise<Picture> {
  const { width, height, b64 } = await scene.locator('canvas').evaluate((c: HTMLCanvasElement) => {
    const o = new OffscreenCanvas(c.width, c.height);
    const g = o.getContext('2d')!;
    g.drawImage(c, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    let s = '';
    for (let i = 0; i < px.length; i += 0x8000) {
      s += String.fromCharCode(...px.subarray(i, i + 0x8000));
    }
    return { width: c.width, height: c.height, b64: btoa(s) };
  });
  return { width, height, data: Buffer.from(b64, 'base64') };
}

/** Wait until two readings a beat apart agree: the scene has stopped changing. */
export async function settled(page: Page, scene: Locator): Promise<Picture> {
  let last = await grab(scene);
  await expect
    .poll(
      async () => {
        await page.waitForTimeout(300);
        const next = await grab(scene);
        const same = next.data.equals(last.data);
        last = next;
        return same;
      },
      { timeout: 30_000, intervals: [0] }
    )
    .toBe(true);
  return last;
}

export type Rgb = [number, number, number];

/** Pixels in the box `[x0, y0, x1, y1)` that satisfy `test`. */
export function count(
  p: Picture,
  test: (rgb: Rgb) => boolean,
  [x0, y0, x1, y1] = [0, 0, p.width, p.height]
): number {
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * p.width + x) * 4;
      if (test([p.data[i], p.data[i + 1], p.data[i + 2]])) n++;
    }
  }
  return n;
}

export const pixel = (p: Picture, x: number, y: number): Rgb => {
  const i = (y * p.width + x) * 4;
  return [p.data[i], p.data[i + 1], p.data[i + 2]];
};

export const near = (a: Rgb, b: Rgb, tol: number) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

/** `#16181c` → [22, 24, 28]. */
export const hex = (h: string): Rgb =>
  [1, 3, 5].map((i) => parseInt(h.trim().slice(i, i + 2), 16)) as Rgb;

/**
 * Start a scene the way a visitor does. On a GPU it starts by itself once on screen; on a software
 * renderer, a touch screen or a slow link it waits for a press (theme/live/LiveScene.vue `askFirst`).
 */
export async function begin(scene: Locator) {
  const ask = scene.getByRole('button', { name: /3D/ });
  await expect
    .poll(
      async () => (await ask.isVisible()) || (await scene.getAttribute('data-state')) !== 'poster',
      { timeout: 15_000 }
    )
    .toBe(true);
  if (await ask.isVisible()) await ask.click();
}
