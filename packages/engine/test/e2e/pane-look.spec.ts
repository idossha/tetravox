/**
 * §4.5's per-pane look (2026-12-12): `SliceView.layerDisplay` gives one layer its own window,
 * colormap or slab in one pane, and nothing else changes — not the other pane, not the layer, not the
 * values a probe reads.
 *
 * Expected colours come from first principles (§11 rule 1): `vol_i16.nii.gz` on a `gray` ramp, so a
 * pixel is the gray of the LUT texel the value `Engine.probe` reads on the CPU falls in, for whichever
 * window the pane draws with. Both Compare panes are coronal with one camera, so the
 * same pane-local pixel is the same voxel in each. A colormap or slab look is checked against the
 * picture the layer draws with that colormap or slab itself (which `slice-scale.spec.ts` and
 * `slice-slab.spec.ts` pin analytically). The golden is regression only.
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { expectGolden, readCanvasPixels } from '../helpers/pixels';
import type { Rgba } from '../helpers/pixels';
import { decodePng, pixelAt } from '../helpers/png';

const REPO = fileURLToPath(new URL('../../../..', import.meta.url));
const fixture = (name: string): string => `/@fs${REPO}testdata/${name}`;

const RAMP = 'vol_i16.nii.gz';
/** `vol_i16.nii.gz`'s physical range (`testdata/manifest.json`). */
const DATA_LO = -11700;
const DATA_HI = 11700;
const CANVAS = 768;
const PANE_W = CANVAS / 2;
const MM_PER_PX = 0.035;

type Vec3 = [number, number, number];
type Window = { lo: number; hi: number };

const FULL: Window = { lo: DATA_LO, hi: DATA_HI };
/** The upper half of the range: every negative voxel black. */
const UPPER: Window = { lo: 0, hi: DATA_HI };
/** The lower half: every positive voxel white. */
const LOWER: Window = { lo: DATA_LO, hi: 0 };

/**
 * `gray` under a linear window: the shader fetches the `NEAREST` texel of a 256-wide LUT, baked for
 * `lo + ((i + 0.5) / 256) · (hi − lo)` (slice-scale.spec.ts's `texelValue`).
 */
function grayByte(v: number, w: Window): number {
  const t = Math.min(1, Math.max(0, (v - w.lo) / (w.hi - w.lo)));
  const i = Math.min(255, Math.floor(t * 256));
  return Math.round(255 * ((i + 0.5) / 256));
}

const linear = (w: Window): { kind: 'linear'; lo: number; hi: number } => ({
  kind: 'linear',
  ...w,
});

/** Coronal (§3: right = +x, up = +z), pane-local top-left pixel → world, cursor at the centre. */
function worldOf(cursor: Vec3, x: number, y: number): Vec3 {
  const sx = (x + 0.5 - PANE_W / 2) * MM_PER_PX;
  const sy = (CANVAS - 1 - y + 0.5 - CANVAS / 2) * MM_PER_PX;
  return [cursor[0] + sx, cursor[1], cursor[2] + sy];
}

const GRID: [number, number][] = [];
for (let y = 17; y < CANVAS; y += 23) for (let x = 11; x < PANE_W; x += 23) GRID.push([x, y]);

interface Loaded {
  ramp: string;
  cursor: Vec3;
  background: Rgba;
  tol: number;
}

/** The ramp alone, Compare with both panes coronal on one camera, no chrome unless asked. */
async function openLook(page: Page, chrome = false): Promise<Loaded> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/test/pages/scene.html');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
  const info = await page.evaluate(
    async ([url, lo, hi, mm, chromeOn]) => {
      const engine = window.__tvxEngine!;
      const ds = await engine.addDataset({ kind: 'path', path: url as string });
      const ramp = engine.addLayer({ datasetId: ds.id, kind: 'volume' });
      engine.updateLayer(ramp.id, {
        colormap: 'gray',
        scale: { kind: 'linear', lo: lo as number, hi: hi as number },
        interpolation: 'nearest',
      } as never);
      engine.setLayout({ kind: 'compare', cells: ['compare-a', 'compare-b'] });
      const camera = { center: [0, 0] as [number, number], mmPerPx: mm as number };
      for (const id of ['compare-a', 'compare-b']) {
        engine.setSliceMode(id, 'coronal');
        engine.setView(id, { camera });
      }
      if (!chromeOn)
        engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
      await engine.whenSettled();
      return {
        ramp: ramp.id,
        cursor: engine.scene.cursor as Vec3,
        background: engine.scene.background.map((c) => Math.round(c * 255)),
        format: 'gpu' in ds ? ds.gpu.format : '',
        errors: window.__tvxErrors ?? [],
      };
    },
    [fixture(RAMP), DATA_LO, DATA_HI, MM_PER_PX, chrome] as const
  );
  expect(errors).toEqual([]);
  expect(info.errors).toEqual([]);
  const bg = info.background;
  return {
    ramp: info.ramp,
    cursor: info.cursor,
    background: [bg[0] ?? 0, bg[1] ?? 0, bg[2] ?? 0, 255],
    // 0 on R32F; 3 on R16, whose normalised code can land either side of a LUT texel (slice-scale.spec.ts).
    tol: info.format === 'R32F' ? 0 : 3,
  };
}

async function setLook(page: Page, viewId: string, look: unknown): Promise<void> {
  await page.evaluate(
    async ([id, l]) => {
      const engine = window.__tvxEngine!;
      engine.setView(id as string, { layerDisplay: l as never });
      await engine.whenSettled();
    },
    [viewId, look] as const
  );
}

async function paneGrid(page: Page, x0: number): Promise<Rgba[]> {
  return readCanvasPixels(
    page,
    GRID.map(([x, y]) => [x0 + x, y] as const)
  );
}

/** The ramp's value under each grid pixel, `null` outside the volume. */
async function gridValues(page: Page, s: Loaded): Promise<(number | null)[]> {
  const worlds = GRID.map(([x, y]) => worldOf(s.cursor, x, y));
  return page.evaluate(
    ([id, ws]) => {
      const engine = window.__tvxEngine!;
      return (ws as Vec3[]).map((w) => {
        const row = engine.probe(w).rows.find((r) => r.layerId === id);
        return typeof row?.value === 'number' ? row.value : null;
      });
    },
    [s.ramp, worlds] as const
  );
}

function expectWindowed(
  px: Rgba[],
  values: (number | null)[],
  w: Window,
  s: Loaded,
  label: string
): void {
  let inside = 0;
  values.forEach((v, i) => {
    const got = px[i]!;
    const want: Rgba =
      v === null ? s.background : [grayByte(v, w), grayByte(v, w), grayByte(v, w), 255];
    if (v !== null) inside += 1;
    for (let c = 0; c < 3; c += 1) {
      expect(
        Math.abs((got[c] ?? 0) - (want[c] ?? 0)),
        `${label} ${GRID[i]!.join(',')} v=${String(v)}: got ${got.join(',')}, want ${want.join(',')}`
      ).toBeLessThanOrEqual(v === null ? 0 : s.tol);
    }
  });
  expect(inside, `${label}: pixels inside the volume`).toBeGreaterThan(40);
}

test('@angle pane look: one layer, two windows, and the pane without a look is untouched', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const s = await openLook(page);
  const values = await gridValues(page, s);
  const beforeB = await paneGrid(page, PANE_W);
  expectWindowed(await paneGrid(page, 0), values, FULL, s, 'A, no look');

  await setLook(page, 'compare-a', { [s.ramp]: { scale: linear(UPPER) } });
  expectWindowed(await paneGrid(page, 0), values, UPPER, s, 'A, upper window');
  // Byte-identical, not merely within tolerance: pane B drew exactly what it drew before.
  expect(await paneGrid(page, PANE_W)).toEqual(beforeB);

  await setLook(page, 'compare-b', { [s.ramp]: { scale: linear(LOWER) } });
  expectWindowed(await paneGrid(page, PANE_W), values, LOWER, s, 'B, lower window');
  expectWindowed(await paneGrid(page, 0), values, UPPER, s, 'A, still upper');

  const state = await page.evaluate(
    ([id, c]) => {
      const engine = window.__tvxEngine!;
      const layer = engine.scene.layers.find((l) => l.id === id) as { scale: unknown };
      return {
        scale: layer.scale,
        // The pane centre is the cursor, inside the volume; `pick` takes pane-local CSS px.
        picks: [
          engine.pick('compare-a', 192, 384)?.layerId,
          engine.pick('compare-b', 192, 384)?.layerId,
        ],
        probe: engine.probe(c as Vec3).rows.find((r) => r.layerId === id)?.value,
      };
    },
    [s.ramp, s.cursor] as const
  );
  // The layer keeps its own window, both panes still answer a pick with it, and a value is a value.
  expect(state.scale).toEqual(linear(FULL));
  expect(state.picks).toEqual([s.ramp, s.ramp]);
  expect(state.probe).toBe(
    await page.evaluate(
      ([id, c]) => window.__tvxEngine!.probe(c as Vec3).rows.find((r) => r.layerId === id)?.value,
      [s.ramp, s.cursor] as const
    )
  );

  // Clearing the look is the layer's picture again, byte for byte.
  await setLook(page, 'compare-b', undefined);
  expect(await paneGrid(page, PANE_W)).toEqual(beforeB);
});

test('@angle pane look: a colormap and a slab look draw what the layer itself draws with them', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const s = await openLook(page);
  const look = { colormap: 'hot', slab: { mode: 'max', thicknessMm: 1.5 } };
  // Reference: the layer itself in that colormap and slab, read from pane B.
  const patch = async (p: unknown): Promise<void> =>
    page.evaluate(
      async ([id, next]) => {
        const engine = window.__tvxEngine!;
        engine.updateLayer(id as string, next as never);
        await engine.whenSettled();
      },
      [s.ramp, p] as const
    );
  await patch(look);
  const want = await paneGrid(page, PANE_W);
  await patch({ colormap: 'gray', slab: undefined });
  const beforeB = await paneGrid(page, PANE_W);
  expect(beforeB).not.toEqual(want);

  await setLook(page, 'compare-a', { [s.ramp]: look });
  expect(await paneGrid(page, 0)).toEqual(want);
  expect(await paneGrid(page, PANE_W)).toEqual(beforeB);
});

test('@angle pane look: a thumbnail drawn in a look, and a right-drag re-windows the look, not the layer', async ({
  page,
}) => {
  const s = await openLook(page);
  const shot = await page.evaluate(
    async ([id, upper]) => {
      const engine = window.__tvxEngine!;
      const blob = await engine.layerThumbnail(id as string, {
        width: 96,
        height: 64,
        display: { scale: { kind: 'linear', ...(upper as Window) } },
      });
      // The centre pixel sits on the volume's middle voxel boundary along y (4 voxels), so it is one
      // of the two voxels either side of it, both read on the CPU (compare.spec.ts).
      const c = engine.scene.cursor;
      const near = [-0.2, 0.2].map((d) => engine.probe([c[0], c[1] + d, c[2]]).rows);
      return {
        bytes: Array.from(new Uint8Array(await blob!.arrayBuffer())),
        candidates: near.map((rows) => rows.find((r) => r.layerId === id)?.value as number),
        views: engine.views.map((v) => ('layerDisplay' in v ? v.id : '')).filter(Boolean),
      };
    },
    [s.ramp, UPPER] as const
  );
  const centre = pixelAt(decodePng(Uint8Array.from(shot.bytes)), 48, 32);
  const options = shot.candidates.map((v) => grayByte(v, UPPER));
  expect(
    options.some((g) => [0, 1, 2].every((c) => Math.abs(centre[c]! - g) <= s.tol)),
    `thumbnail centre ${centre.join(',')} must be gray(${options.join(' or ')})`
  ).toBe(true);
  // The thumbnail's look was a loan: no pane kept it.
  expect(shot.views).toEqual([]);

  await setLook(page, 'compare-a', { [s.ramp]: { scale: linear(UPPER) } });
  const after = await page.evaluate((id) => {
    const engine = window.__tvxEngine! as unknown as {
      windowLevelDrag(v: string, nx: number, ny: number): void;
      scene: { layers: { id: string; scale: unknown }[] };
      views: { id: string; layerDisplay?: Record<string, { scale: unknown }> }[];
    };
    engine.windowLevelDrag('compare-a', 0.1, 0);
    return {
      layer: engine.scene.layers.find((l) => l.id === id)!.scale,
      look: engine.views.find((v) => v.id === 'compare-a')!.layerDisplay?.[id]?.scale,
    };
  }, s.ramp);
  expect(after.layer).toEqual(linear(FULL));
  expect(after.look).not.toEqual(linear(UPPER));
});

test('@angle pane look: a saved scene reopens with each pane’s look on the reloaded layer', async ({
  page,
}) => {
  const s = await openLook(page);
  await setLook(page, 'compare-a', { [s.ramp]: { scale: linear(UPPER), colormap: 'hot' } });
  const after = await page.evaluate(async (url) => {
    const engine = window.__tvxEngine!;
    const spec = JSON.parse(JSON.stringify(engine.serialize())) as ReturnType<
      typeof engine.serialize
    >;
    for (const ds of [...engine.scene.datasets.values()]) engine.removeDataset(ds.id);
    await engine.whenSettled();
    await engine.load(spec, () => url);
    await engine.whenSettled();
    const id = engine.scene.layers[0]!.id;
    const look = (v: string): unknown =>
      (engine.views.find((x) => x.id === v) as { layerDisplay?: unknown }).layerDisplay;
    return { id, a: look('compare-a'), b: look('compare-b') };
  }, fixture(RAMP));
  expect(after.a).toEqual({ [after.id]: { scale: linear(UPPER), colormap: 'hot' } });
  expect(after.b).toBeUndefined();
});

test('pane look: golden — one layer, the upper window on the left, the lower on the right', async ({
  page,
}) => {
  const s = await openLook(page, true);
  await setLook(page, 'compare-a', { [s.ramp]: { scale: linear(UPPER) } });
  await setLook(page, 'compare-b', { [s.ramp]: { scale: linear(LOWER) } });
  await expectGolden(page, 'pane-look-two-windows');
});
