/**
 * §7.5's mark tools — arrow, pen, lasso (2026-12-12): the analytic gate.
 *
 * The strokes are real drags through Chromium's input pipeline on the synthetic `vol_asym.nii`
 * (8³ at 1 mm), one axial pane filling the 768² canvas. Every expected number comes from the pane's
 * geometry, not from the engine: an orthographic 2D pane maps a pixel step to `mmPerPx` world mm on
 * an orthonormal basis (§3), axial screen-right is world +x and screen-up world +y (neurological, the
 * default), so a 300×240 px rectangle encloses `300·240·mmPerPx²` mm² — the number the lasso label
 * must print. Colours are `DEFAULT_OVERLAY_THEME`'s, as bytes. Labels are decoded out of the
 * framebuffer with the §11 glyph matcher at the anchor `markLabelAnchor` gives for vertices this
 * spec computes itself. One golden pictures a pane with one mark of each kind.
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { expectGolden, expectPixel, readCanvasRect } from '../helpers/pixels';
import { readChromeText } from '../helpers/chrome';
import { DEFAULT_OVERLAY_THEME } from '../../src/overlay/theme';
import { markLabelAnchor } from '../../src/overlay/marks';
import { polygonAreaMm2 } from '../../src/derived/marks';
import type { PlacedMark } from '../../src/overlay/marks';
import { overlayMetrics } from '../../src/overlay/builder';
import { MEASURE_SLAB_MM } from '../../src/overlay/measure';
import { CELL_W } from '../../src/render/font';
import { decodePng } from '../helpers/png';

const REPO = fileURLToPath(new URL('../../../..', import.meta.url));
const fixture = (name: string): string => `/@fs${REPO}testdata/${name}`;

// Several full-canvas readbacks per test: on SwiftShader under a loaded CPU (load average ~11)
// the pen test took 38 s against the 30 s default; on an idle machine it is well under that.
test.describe.configure({ timeout: 90_000 });

const CANVAS = 768;
const PANE = { x: 0, y: 0, width: CANVAS, height: CANVAS };
const METRICS = overlayMetrics(CANVAS, CANVAS, 1);

type Rgba = [number, number, number, number];
const rgba = (c: readonly number[]): Rgba => [
  Math.round(c[0]! * 255),
  Math.round(c[1]! * 255),
  Math.round(c[2]! * 255),
  255,
];
const ARROW = rgba(DEFAULT_OVERLAY_THEME.arrow);
const PEN = rgba(DEFAULT_OVERLAY_THEME.pen);
const LASSO = rgba(DEFAULT_OVERLAY_THEME.lasso);
const SELECT = rgba(DEFAULT_OVERLAY_THEME.select);
const MEASURE = rgba(DEFAULT_OVERLAY_THEME.measure);

type Vec3 = [number, number, number];
interface MarkOut {
  id: string;
  kind: string;
  points: Vec3[];
  normal: Vec3;
  text?: string;
}

async function setup(page: Page): Promise<{ mmPerPx: number }> {
  await page.goto('/test/pages/scene.html?aa=off');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
  return await page.evaluate(async (url) => {
    const engine = window.__tvxEngine!;
    const ds = await engine.addDataset({ kind: 'path', path: url });
    engine.addLayer({ datasetId: ds.id, kind: 'volume' });
    engine.setLayout({ kind: '1x1', cells: ['axial'] });
    engine.setAnnotations({ crosshair: false });
    await engine.whenSettled();
    const view = engine.views.find((v) => v.id === 'axial')!;
    return { mmPerPx: (view as { camera: { mmPerPx: number } }).camera.mmPerPx };
  }, fixture('vol_asym.nii'));
}

const arm = (page: Page, kind: 'arrow' | 'pen' | 'lasso' | null): Promise<void> =>
  page.evaluate(async (k) => {
    window.__tvxEngine!.setMarkTool(k);
    await window.__tvxEngine!.whenSettled();
  }, kind);

const marksOf = (page: Page): Promise<MarkOut[]> =>
  page.evaluate(() =>
    window.__tvxEngine!.scene.marks.map((m) => ({
      id: m.id,
      kind: m.kind,
      points: m.points.map((p) => [p[0], p[1], p[2]] as Vec3),
      normal: [...m.normal] as Vec3,
      ...(m.text !== undefined ? { text: m.text } : {}),
    }))
  );

/** A press, straight moves through `path` in ~10 px steps, a release, then a settled frame. */
async function drag(page: Page, path: [number, number][]): Promise<void> {
  const [first, ...rest] = path;
  await page.mouse.move(first![0], first![1]);
  await page.mouse.down();
  let at = first!;
  for (const p of rest) {
    const steps = Math.max(1, Math.round(Math.hypot(p[0] - at[0], p[1] - at[1]) / 10));
    await page.mouse.move(p[0], p[1], { steps });
    at = p;
  }
  // `mouse.up` resolves once the event is dispatched, not handled: wait for it to bubble to the
  // window, past the canvas's own listener, or the next call can land on a stroke still drawing.
  await page.evaluate(() => {
    (window as unknown as { __up: Promise<void> }).__up = new Promise((res) =>
      window.addEventListener('pointerup', () => res(), { once: true })
    );
  });
  await page.mouse.up();
  await page.evaluate(async () => {
    await (window as unknown as { __up: Promise<void> }).__up;
    await window.__tvxEngine!.whenSettled();
  });
}

async function countColour(page: Page, colour: Rgba): Promise<number> {
  const px = await readCanvasRect(page, 0, 0, CANVAS, CANVAS);
  let n = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (
      Math.abs(px[i]! - colour[0]) <= 3 &&
      Math.abs(px[i + 1]! - colour[1]) <= 3 &&
      Math.abs(px[i + 2]! - colour[2]) <= 3
    ) {
      n += 1;
    }
  }
  return n;
}

/** Move the slice one voxel along the normal and back, returning how far the plane moved (mm). */
async function stepSlice(page: Page, steps: number): Promise<number> {
  return await page.evaluate(async (s) => {
    const engine = window.__tvxEngine!;
    const before = engine.scene.cursor[2];
    engine.stepCursor('axial', s);
    await engine.whenSettled();
    return Math.abs(engine.scene.cursor[2] - before);
  }, steps);
}

/** Canvas pixel (top-left) → overlay pane pixel (bottom-left), `overlay.ts`'s conversion. */
const toOverlay = (p: [number, number]): [number, number] => [p[0], CANVAS - 1 - p[1]];

async function readLabel(
  page: Page,
  placed: PlacedMark,
  length: number,
  ink: (r: number, g: number, b: number) => boolean
): Promise<string> {
  const at = markLabelAnchor(placed, METRICS)!;
  return await readChromeText(page, {
    canvasHeight: CANVAS,
    pane: PANE,
    ink,
    xLocal: at[0] - (length * CELL_W) / 2,
    yLocal: at[1],
    length,
  });
}

test.describe('@angle mark tools', () => {
  test('a pen stroke is drawn on its slice, decimated, gone one slice off, and in 3D', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await setup(page);
    await arm(page, 'pen');
    const cursorZ = await page.evaluate(() => window.__tvxEngine!.scene.cursor[2]);
    await drag(page, [
      [150, 300],
      [450, 300],
      [450, 500],
    ]);

    const marks = await marksOf(page);
    expect(marks).toHaveLength(1);
    const pen = marks[0]!;
    expect(pen.kind).toBe('pen');
    expect(pen.normal).toEqual([0, 0, 1]);
    // On the plane it was drawn on.
    for (const p of pen.points) expect(Math.abs(p[2] - cursorZ)).toBeLessThan(1e-6);
    // Two straight runs decimate to their three corners (1 px tolerance), not ~50 move samples.
    expect(pen.points.length).toBeLessThanOrEqual(4);
    // The tool stays armed after a stroke, like measure mode.
    expect(await page.evaluate(() => window.__tvxEngine!.markTool())).toBe('pen');

    for (const [x, y] of [
      [300, 300],
      [450, 400],
      [449, 300],
    ] as const) {
      await expectPixel(page, x, y, PEN, 2);
    }

    // One voxel off the plane (> MEASURE_SLAB_MM): not drawn.
    expect(await stepSlice(page, 1)).toBeGreaterThan(MEASURE_SLAB_MM);
    expect(await countColour(page, PEN)).toBe(0);
    await stepSlice(page, -1);
    expect(await countColour(page, PEN)).toBeGreaterThan(300);

    // Always in the 3D pane.
    await page.evaluate(async () => {
      const engine = window.__tvxEngine!;
      engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
      engine.resetView('view3d');
      await engine.whenSettled();
    });
    expect(await countColour(page, PEN)).toBeGreaterThan(50);
    expect(errors).toEqual([]);
  });

  test('a lasso closes on release and labels the area its outline encloses', async ({ page }) => {
    const { mmPerPx } = await setup(page);
    await arm(page, 'lasso');
    const corners: [number, number][] = [
      [200, 200],
      [500, 200],
      [500, 440],
      [200, 440],
      // Released on the left side, short of the press, so the closing segment runs along that side.
      [200, 207],
    ];
    await drag(page, corners);

    const marks = await marksOf(page);
    expect(marks).toHaveLength(1);
    const lasso = marks[0]!;
    expect(lasso.kind).toBe('lasso');

    // From the pane geometry, not the shoelace code: the outline is the 300×240 px rectangle.
    const expectedMm2 = 300 * 240 * mmPerPx * mmPerPx;
    const actualMm2 = polygonAreaMm2(lasso.points, lasso.normal);
    expect(Math.abs(actualMm2 - expectedMm2) / expectedMm2).toBeLessThan(1e-3);

    // Every side, including the closing one from the release back to the press, is drawn.
    for (const [x, y] of [
      [350, 200],
      [500, 320],
      [350, 440],
      [200, 320],
      [200, 203],
    ] as const) {
      await expectPixel(page, x, y, LASSO, 2);
    }

    // The label: the vertices back on screen from the world points, through §3's axial mapping.
    const p0 = lasso.points[0]!;
    const px = lasso.points.map(
      (p) =>
        toOverlay([
          200 + Math.round((p[0] - p0[0]) / mmPerPx),
          200 - Math.round((p[1] - p0[1]) / mmPerPx),
        ]) as [number, number]
    );
    const label = `${expectedMm2.toFixed(1)} MM^2`;
    const lassoInk = (r: number, g: number, b: number): boolean => r > 180 && g < 150 && b < 150;
    expect(
      await readLabel(page, { kind: 'lasso', points: px, label }, label.length, lassoInk)
    ).toBe(label);

    expect(await stepSlice(page, 1)).toBeGreaterThan(MEASURE_SLAB_MM);
    expect(await countColour(page, LASSO)).toBe(0);
  });

  test('an arrow waits for its label, Enter-equivalent commits it, Esc drops it', async ({
    page,
  }) => {
    await setup(page);
    await arm(page, 'arrow');
    const tail: [number, number] = [240, 520];
    const head: [number, number] = [480, 280];
    const events = await page.evaluateHandle(() => {
      const seen: unknown[] = [];
      window.__tvxEngine!.on('arrowLabel', (e) => seen.push(e));
      return seen;
    });
    await drag(page, [tail, head]);

    // Drawn but not yet a mark: it waits, and says where its label field goes (CSS px = canvas px
    // at DPR 1).
    expect(await marksOf(page)).toEqual([]);
    expect(await events.evaluate((s) => s.at(-1))).toEqual({
      viewId: 'axial',
      x: tail[0],
      y: tail[1],
    });
    await expectPixel(page, 360, 400, ARROW, 2);

    const text = "Lesion? 5% #2 <a=b> 'x'!";
    await page.evaluate(async (t) => {
      window.__tvxEngine!.commitArrow(t);
      await window.__tvxEngine!.whenSettled();
    }, text);
    expect(await events.evaluate((s) => s.at(-1))).toBeNull();
    const [arrow] = await marksOf(page);
    expect(arrow!.kind).toBe('arrow');
    expect(arrow!.text).toBe(text);

    // Shaft, and the head just behind its tip.
    await expectPixel(page, 300, 460, ARROW, 2);
    await expectPixel(page, head[0] - 4, head[1] + 4, ARROW, 2);
    const arrowInk = (r: number, g: number, b: number): boolean => r > 180 && b < 100 && g > 70;
    expect(
      await readLabel(
        page,
        { kind: 'arrow', points: [toOverlay(tail), toOverlay(head)], label: text },
        text.length,
        arrowInk
      )
    ).toBe(text);

    // Esc while the next arrow waits drops the whole arrow.
    await drag(page, [
      [200, 200],
      [300, 150],
    ]);
    await page.keyboard.press('Escape');
    expect(await marksOf(page)).toHaveLength(1);
    expect(await events.evaluate((s) => s.at(-1))).toBeNull();

    // A click is not an arrow.
    await drag(page, [
      [600, 600],
      [601, 600],
    ]);
    await page.keyboard.press('Escape');
    expect(await marksOf(page)).toHaveLength(1);

    expect(await stepSlice(page, 1)).toBeGreaterThan(MEASURE_SLAB_MM);
    expect(await countColour(page, ARROW)).toBe(0);
  });

  test('Esc mid-stroke draws nothing; a 3D press is not a stroke; tools are one-armed', async ({
    page,
  }) => {
    await setup(page);
    await page.evaluate(() => window.__tvxEngine!.setMeasureMode(true));
    await arm(page, 'pen');
    expect(await page.evaluate(() => window.__tvxEngine!.measureMode())).toBe(false);

    await page.mouse.move(200, 200);
    await page.mouse.down();
    await page.mouse.move(400, 300, { steps: 10 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await marksOf(page)).toEqual([]);
    expect(await page.evaluate(() => window.__tvxEngine!.markTool()), 'Esc keeps the tool').toBe(
      'pen'
    );

    // Measure mode back on displaces the pen; disarming the pen alone never disarms measure.
    await page.evaluate(() => window.__tvxEngine!.setMeasureMode(true));
    expect(await page.evaluate(() => window.__tvxEngine!.markTool())).toBeNull();
    await page.evaluate(() => window.__tvxEngine!.setMarkTool(null));
    expect(await page.evaluate(() => window.__tvxEngine!.measureMode())).toBe(true);
    await page.evaluate(() => window.__tvxEngine!.setMeasureMode(false));

    // In the 3D pane a drag orbits as if nothing were armed.
    await arm(page, 'lasso');
    await page.evaluate(async () => {
      const engine = window.__tvxEngine!;
      engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
      await engine.whenSettled();
    });
    const before = await page.evaluate(() => [...window.__tvxEngine!.scene.view3d.camera.rotation]);
    await drag(page, [
      [300, 300],
      [500, 400],
      [300, 500],
    ]);
    expect(await marksOf(page)).toEqual([]);
    const after = await page.evaluate(() => [...window.__tvxEngine!.scene.view3d.camera.rotation]);
    expect(after).not.toEqual(before);
  });

  test('marks survive a scene round trip (§4.6)', async ({ page }) => {
    await setup(page);
    await arm(page, 'pen');
    await drag(page, [
      [200, 300],
      [400, 360],
    ]);
    const before = await marksOf(page);
    const after = await page.evaluate(async () => {
      const engine = window.__tvxEngine!;
      const spec = JSON.parse(JSON.stringify(engine.serialize())) as ReturnType<
        typeof engine.serialize
      >;
      await engine.load(spec, (r) => r.absPath ?? r.path);
      await engine.whenSettled();
      return engine.scene.marks.map((m) => ({ kind: m.kind, points: m.points, normal: m.normal }));
    });
    expect(after).toHaveLength(1);
    expect(after[0]!.kind).toBe('pen');
    expect(after[0]!.points).toEqual(before[0]!.points);
    expect(await countColour(page, PEN)).toBeGreaterThan(100);
  });
});

test('marks golden: an arrow, a pen stroke and a lasso in one pane', async ({ page }) => {
  await setup(page);
  await page.evaluate(async () => {
    const engine = window.__tvxEngine!;
    const [cx, cy, z] = engine.scene.cursor;
    const at = (x: number, y: number): [number, number, number] => [cx + x, cy + y, z];
    const n: [number, number, number] = [0, 0, 1];
    engine.addMark({
      kind: 'arrow',
      points: [at(-2.5, -2), at(-0.5, 1)],
      normal: n,
      text: 'Look here!',
    });
    engine.addMark({
      kind: 'pen',
      points: [at(0.5, 2.5), at(1.5, 3), at(2.5, 2.2), at(3.2, 3.1)],
      normal: n,
    });
    engine.addMark({
      kind: 'lasso',
      points: [at(0.5, -0.5), at(3, -0.8), at(3.3, -3), at(1, -3.2)],
      normal: n,
    });
    await engine.whenSettled();
  });
  await expectGolden(page, 'scene-marks');
});

test('marks golden: the selected pen stroke drawn in the select colour', async ({ page }) => {
  await setup(page);
  await page.evaluate(async () => {
    const engine = window.__tvxEngine!;
    const [cx, cy, z] = engine.scene.cursor;
    const at = (x: number, y: number): [number, number, number] => [cx + x, cy + y, z];
    const n: [number, number, number] = [0, 0, 1];
    engine.addMark({ kind: 'arrow', points: [at(-2.5, -2), at(-0.5, 1)], normal: n, text: 'A' });
    const pen = engine.addMark({
      kind: 'pen',
      points: [at(0.5, 2.5), at(1.5, 3), at(2.5, 2.2), at(3.2, 3.1)],
      normal: n,
    });
    engine.setAnnotationSelection({ kind: 'mark', id: pen.id });
    await engine.whenSettled();
  });
  await expectGolden(page, 'scene-marks-selected');
});

test.describe('@angle annotation selection and hiding (2026-12-12)', () => {
  test('a click finds the mark or measurement drawn there; selected draws in the select colour', async ({
    page,
  }) => {
    await setup(page);
    await arm(page, 'pen');
    await drag(page, [
      [150, 300],
      [450, 300],
    ]);
    await arm(page, null);
    // A measurement along y = 500, placed in world mm through the pane's own pixel → world map.
    const ids = await page.evaluate(async () => {
      const engine = window.__tvxEngine!;
      const view = engine.views.find((v) => v.id === 'axial') as unknown as {
        camera: { mmPerPx: number; center: [number, number] };
      };
      const c = engine.scene.cursor;
      const mm = view.camera.mmPerPx;
      // The cursor projects at the pane centre plus the pan (`overlay.ts`'s crosshair rule).
      const cx = 384 - view.camera.center[0] / mm;
      const cy = 384 - view.camera.center[1] / mm;
      const at = (x: number, y: number): [number, number, number] => [
        c[0] + (x + 0.5 - cx - 0.5) * mm,
        c[1] - (y - cy) * mm,
        c[2],
      ];
      const m = engine.addMeasurement({
        kind: 'distance',
        points: [at(150, 500), at(450, 500)],
      } as never);
      await engine.whenSettled();
      return { mark: engine.scene.marks[0]!.id, measurement: m.id };
    });
    const hit = (x: number, y: number): Promise<unknown> =>
      page.evaluate(([px, py]) => window.__tvxEngine!.annotationAt(px!, py!), [x, y]);
    // On the stroke, within 6 px of it, and on the measurement; nothing between them.
    expect(await hit(300, 300)).toEqual({ kind: 'mark', id: ids.mark });
    expect(await hit(300, 305)).toEqual({ kind: 'mark', id: ids.mark });
    expect(await hit(300, 500)).toEqual({ kind: 'measurement', id: ids.measurement });
    expect(await hit(300, 400)).toBeNull();

    await page.evaluate(async (id) => {
      window.__tvxEngine!.setAnnotationSelection({ kind: 'mark', id });
      await window.__tvxEngine!.whenSettled();
    }, ids.mark);
    await expectPixel(page, 300, 300, SELECT, 2);
    expect(await countColour(page, PEN)).toBe(0);
    // The measurement keeps its own colour.
    expect(await countColour(page, MEASURE)).toBeGreaterThan(100);
  });

  test('`annotations.marks: false` hides every mark and measurement, on screen and in a screenshot', async ({
    page,
  }) => {
    await setup(page);
    await arm(page, 'pen');
    await drag(page, [
      [150, 300],
      [450, 300],
    ]);
    await arm(page, null);
    expect(await countColour(page, PEN)).toBeGreaterThan(300);
    const out = await page.evaluate(async () => {
      const engine = window.__tvxEngine!;
      engine.setAnnotations({ marks: false });
      await engine.whenSettled();
      const blob = await engine.screenshot({
        target: 'grid',
        include: {
          colorbar: false,
          orientationLabels: false,
          cornerInfo: false,
          crosshair: false,
          scaleBar: false,
          orientationCube: false,
        },
      } as never);
      return {
        bytes: Array.from(new Uint8Array(await blob.arrayBuffer())),
        hit: engine.annotationAt(300, 300),
        kept: engine.scene.marks.length,
      };
    });
    expect(await countColour(page, PEN)).toBe(0);
    expect(out.hit).toBeNull();
    expect(out.kept).toBe(1);
    const png = decodePng(Uint8Array.from(out.bytes));
    let pen = 0;
    for (let i = 0; i < png.pixels.length; i += 4)
      if ([0, 1, 2].every((c) => Math.abs(png.pixels[i + c]! - PEN[c]!) <= 3)) pen += 1;
    expect(pen, 'pen pixels in the screenshot').toBe(0);
    await page.evaluate(async () => {
      window.__tvxEngine!.setAnnotations({ marks: true });
      await window.__tvxEngine!.whenSettled();
    });
    expect(await countColour(page, PEN)).toBeGreaterThan(300);
  });
});
