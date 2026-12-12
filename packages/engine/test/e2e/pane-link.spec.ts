/**
 * §4.5's per-pane link (2026-12-12): an unlinked slice pane (`SliceView.cursor` present) cuts through
 * its own point, so moving the shared cursor leaves it exactly as it was while a linked pane follows;
 * a point chosen in the unlinked pane moves only it; linking it again snaps it to the shared slice;
 * and its crosshair is drawn at its own point.
 *
 * Expected colours come from first principles (§11 rule 1): `vol_i16.nii.gz` alone on a `gray` ramp
 * over its physical range, so a pixel is the LUT texel (slice-scale.spec.ts's rule) of the value
 * `Engine.probe` reads on the CPU at the world point under it. Pixel → world uses §3's preset bases written out here: in-plane from the
 * scene-bounds anchor (R3), along the normal from the point the pane should be cutting through — a
 * pane cutting through the wrong point reads a different voxel. No golden: nothing new is drawn in
 * the canvas.
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { readCanvasPixels } from '../helpers/pixels';
import type { Rgba } from '../helpers/pixels';

const REPO = fileURLToPath(new URL('../../../..', import.meta.url));
const RAMP = `/@fs${REPO}testdata/vol_i16.nii.gz`;
/** `vol_i16.nii.gz`'s physical range (`testdata/manifest.json`). */
const DATA_LO = -11700;
const DATA_HI = 11700;
const CANVAS = 768;
const PANE_W = CANVAS / 2;
const MM_PER_PX = 0.035;
/** A shared-cursor move inside the volume that changes both panes' slices if they follow it. */
const SHIFT: Vec3 = [0.9, 0.6, 1.1];

type Vec3 = [number, number, number];
type Preset = 'sagittal' | 'coronal';

/** §3's screen basis per preset, neurological — spelled out, not imported. */
const BASIS: Record<Preset, { right: Vec3; up: Vec3; normal: number }> = {
  coronal: { up: [0, 0, 1], right: [1, 0, 0], normal: 1 },
  sagittal: { up: [0, 0, 1], right: [0, -1, 0], normal: 0 },
};
const PANES = [
  { id: 'compare-a', x0: 0, preset: 'sagittal' as const },
  { id: 'compare-b', x0: PANE_W, preset: 'coronal' as const },
];

/** slice-scale.spec.ts's rule: the `NEAREST` LUT texel `i = floor(256 t)`, baked at `(i + 0.5) / 256`. */
function grayByte(v: number): number {
  const t = Math.min(1, Math.max(0, (v - DATA_LO) / (DATA_HI - DATA_LO)));
  const i = Math.min(255, Math.floor(t * 256));
  return Math.round((255 * (i + 0.5)) / 256);
}

/** Pane-local top-left pixel → world: in-plane from `anchor` (`camera.center` = 0), normal from `at`. */
function worldOf(preset: Preset, anchor: Vec3, at: Vec3, x: number, y: number): Vec3 {
  const { right, up, normal } = BASIS[preset];
  const sx = (x + 0.5 - PANE_W / 2) * MM_PER_PX;
  const sy = (CANVAS - 1 - y + 0.5 - CANVAS / 2) * MM_PER_PX;
  const w = [0, 1, 2].map((i) => anchor[i]! + right[i]! * sx + up[i]! * sy) as Vec3;
  w[normal] = at[normal]!;
  return w;
}

const GRID: [number, number][] = [];
for (let y = 17; y < CANVAS; y += 23) for (let x = 11; x < PANE_W; x += 23) GRID.push([x, y]);

interface Opened {
  anchor: Vec3;
  background: Rgba;
  tol: number;
}

/** The ramp alone in Compare: pane A sagittal, pane B coronal, both framed on the anchor. */
async function open(page: Page, crosshair = false): Promise<Opened> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/test/pages/scene.html');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
  const info = await page.evaluate(
    async ([url, lo, hi, mm, cross]) => {
      const engine = window.__tvxEngine!;
      const ds = await engine.addDataset({ kind: 'path', path: url as string });
      const layer = engine.addLayer({ datasetId: ds.id, kind: 'volume' });
      engine.updateLayer(layer.id, {
        colormap: 'gray',
        scale: { kind: 'linear', lo: lo as number, hi: hi as number },
        interpolation: 'nearest',
      } as never);
      engine.setLayout({ kind: 'compare', cells: ['compare-a', 'compare-b'] });
      engine.setSliceMode('compare-a', 'sagittal');
      engine.setSliceMode('compare-b', 'coronal');
      const camera = { center: [0, 0] as [number, number], mmPerPx: mm as number };
      engine.setView('compare-a', { camera });
      engine.setView('compare-b', { camera });
      engine.setAnnotations({
        crosshair: cross as boolean,
        orientationLabels: false,
        cornerInfo: false,
      });
      await engine.whenSettled();
      return {
        anchor: [...engine.scene.cursor] as Vec3,
        background: engine.scene.background.map((c) => Math.round(c * 255)),
        format: 'gpu' in ds ? ds.gpu.format : '',
        errors: window.__tvxErrors ?? [],
      };
    },
    [RAMP, DATA_LO, DATA_HI, MM_PER_PX, crosshair] as const
  );
  expect(errors).toEqual([]);
  expect(info.errors).toEqual([]);
  const bg = info.background;
  return {
    anchor: info.anchor,
    background: [bg[0] ?? 0, bg[1] ?? 0, bg[2] ?? 0, 255],
    // 0 on R32F; 3 on R16, whose normalised code can land either side of a LUT texel.
    tol: info.format === 'R32F' ? 0 : 3,
  };
}

async function panePixels(page: Page, x0: number): Promise<Rgba[]> {
  return readCanvasPixels(
    page,
    GRID.map(([x, y]) => [x0 + x, y] as const)
  );
}

/** Every grid pixel of one pane against the ramp cut through `at`; returns how many were inside. */
async function expectPaneAt(
  page: Page,
  s: Opened,
  pane: (typeof PANES)[number],
  at: Vec3
): Promise<number> {
  const worlds = GRID.map(([x, y]) => worldOf(pane.preset, s.anchor, at, x, y));
  const values = await page.evaluate(
    (ws) =>
      (ws as Vec3[]).map((w) => {
        const row = window.__tvxEngine!.probe(w).rows[0];
        return typeof row?.value === 'number' ? row.value : null;
      }),
    worlds
  );
  const px = await panePixels(page, pane.x0);
  let inside = 0;
  GRID.forEach(([x, y], i) => {
    const v = values[i] ?? null;
    if (v !== null) inside += 1;
    const want: Rgba = v === null ? s.background : [grayByte(v), grayByte(v), grayByte(v), 255];
    for (let c = 0; c < 3; c += 1) {
      expect(
        Math.abs((px[i]![c] ?? 0) - (want[c] ?? 0)),
        `${pane.id} (${x},${y}) v=${String(v)}: got ${px[i]!.join(',')}`
      ).toBeLessThanOrEqual(v === null ? 0 : s.tol);
    }
  });
  expect(inside, `${pane.id}: pixels inside the volume`).toBeGreaterThan(40);
  return inside;
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

test('@angle pane link: an unlinked pane ignores the shared cursor; a linked one follows it', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const s = await open(page);
  const beforeA = await panePixels(page, 0);
  const beforeB = await panePixels(page, PANE_W);
  const moved = add(s.anchor, SHIFT);
  const state = await page.evaluate(async (to) => {
    const engine = window.__tvxEngine!;
    const events: unknown[] = [];
    engine.on('paneCursor', (e) => events.push(e));
    engine.setView('compare-a', { cursor: [...engine.scene.cursor] as Vec3 });
    engine.setCursor(to as Vec3);
    await engine.whenSettled();
    return { events, a: engine.views.find((v) => v.id === 'compare-a') };
  }, moved);
  expect(state.events).toEqual([{ viewId: 'compare-a', world: s.anchor }]);
  // Pane A: byte for byte what it was.
  expect(await panePixels(page, 0)).toEqual(beforeA);
  // Pane B: the ramp through the moved cursor, and the move really changed it.
  await expectPaneAt(page, s, PANES[1]!, moved);
  const afterB = await panePixels(page, PANE_W);
  expect(afterB.filter((p, i) => p.join() !== beforeB[i]!.join()).length).toBeGreaterThan(5);
});

test('@angle pane link: a point chosen in an unlinked pane moves only that pane', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const s = await open(page);
  const beforeB = await panePixels(page, PANE_W);
  const r = await page.evaluate(async () => {
    const engine = window.__tvxEngine!;
    engine.setView('compare-a', { cursor: [...engine.scene.cursor] as Vec3 });
    const shared = [...engine.scene.cursor];
    // R1's click, pane-local device px (DPR 1), then one PgUp in the same pane.
    engine.setCursorFromScreen('compare-a', 100, 300);
    const clicked = [
      ...(engine.views.find((v) => v.id === 'compare-a') as { cursor: Vec3 }).cursor,
    ];
    engine.stepCursor('compare-a', 1);
    await engine.whenSettled();
    const own = (engine.views.find((v) => v.id === 'compare-a') as { cursor: Vec3 }).cursor;
    return { shared, sharedAfter: [...engine.scene.cursor], clicked, own: [...own] };
  });
  expect(r.sharedAfter).toEqual(r.shared);
  // The click landed at the world point under the pointer on A's own plane.
  const want = worldOf('sagittal', s.anchor, s.anchor, 100, 300);
  for (let i = 0; i < 3; i += 1) expect(r.clicked[i]!).toBeCloseTo(want[i]!, 5);
  // PgUp moved A along its normal (x for sagittal; §7.5's snap may land either side) and nowhere else.
  expect(Math.abs(r.own[0]! - r.clicked[0]!)).toBeGreaterThan(0.1);
  expect(r.own[1]!).toBeCloseTo(r.clicked[1]!, 5);
  expect(r.own[2]!).toBeCloseTo(r.clicked[2]!, 5);
  await expectPaneAt(page, s, PANES[0]!, r.own as Vec3);
  expect(await panePixels(page, PANE_W)).toEqual(beforeB);
});

test('@angle pane link: linking again snaps the pane back to the shared slice', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const s = await open(page);
  const moved = add(s.anchor, SHIFT);
  await page.evaluate(async (to) => {
    const engine = window.__tvxEngine!;
    engine.setView('compare-a', { cursor: [...engine.scene.cursor] as Vec3 });
    engine.setCursor(to as Vec3);
    engine.setView('compare-a', { cursor: undefined });
    await engine.whenSettled();
  }, moved);
  const a = await page.evaluate(() => window.__tvxEngine!.views.find((v) => v.id === 'compare-a'));
  expect(a !== undefined && 'cursor' in a).toBe(false);
  await expectPaneAt(page, s, PANES[0]!, moved);
  await expectPaneAt(page, s, PANES[1]!, moved);
});

/** Columns of row `y` (pane-local) where the crosshair frame differs from the bare one. */
function changedColumns(on: Rgba[], off: Rgba[]): number[] {
  return on.flatMap((p, x) => (p.join() === off[x]!.join() ? [] : [x]));
}

test('@angle pane link: the crosshair is drawn at the pane’s own point', async ({ page }) => {
  test.setTimeout(60_000);
  const s = await open(page);
  // A's own point 1.4 mm along its screen-right (−y), the shared cursor 0.7 mm along B's (+x).
  const own: Vec3 = add(s.anchor, [0, -1.4, 0]);
  const shared: Vec3 = add(s.anchor, [0.7, 0, 0]);
  await page.evaluate(
    async ([a, c]) => {
      const engine = window.__tvxEngine!;
      engine.setView('compare-a', { cursor: a as Vec3 });
      engine.setCursor(c as Vec3);
      await engine.whenSettled();
    },
    [own, shared] as const
  );
  // A row near the top, away from the horizontal rule; every pixel of it in both panes.
  const row = 20;
  const xs = Array.from({ length: CANVAS }, (_, x) => [x, row] as const);
  const off = await readCanvasPixels(page, xs);
  await page.evaluate(async () => {
    const engine = window.__tvxEngine!;
    engine.setAnnotations({ crosshair: true });
    await engine.whenSettled();
  });
  const on = await readCanvasPixels(page, xs);
  const cols = changedColumns(on, off);
  // §4.5: the vertical rule sits where the point projects, `W/2 + dot(p − anchor, right)/mmPerPx`.
  const expectA = PANE_W / 2 + 1.4 / MM_PER_PX - 0.5;
  const expectB = PANE_W + PANE_W / 2 + 0.7 / MM_PER_PX - 0.5;
  const inA = cols.filter((x) => x < PANE_W);
  const inB = cols.filter((x) => x >= PANE_W);
  expect(inA.length, `pane A changed columns ${inA.join(',')}`).toBeGreaterThan(0);
  expect(inB.length, `pane B changed columns ${inB.join(',')}`).toBeGreaterThan(0);
  for (const x of inA) expect(Math.abs(x - expectA)).toBeLessThanOrEqual(1);
  for (const x of inB) expect(Math.abs(x - expectB)).toBeLessThanOrEqual(1);
});
