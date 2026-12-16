/**
 * §7.3.1's volume raycast — §11 analytic pixel assertions on `raycast_box.nii.gz` (2026-12-12).
 *
 * The fixture is two 12-voxel-deep columns in a zero box (`scripts/gen-fixtures.py`,
 * `write_raycast_fixtures`). Every expected number below comes from `testdata/manifest.json`'s
 * `raycast` block, which nibabel produced by reading the files back, and from the `gray` colormap,
 * whose texel `i` is `round(255 · (i + 0.5) / 256)` — nothing is taken from the engine.
 *
 * The camera is orthographic with the identity rotation, so every ray runs along −z (from k high to
 * k low) and world `(x, y)` maps to the pane by the camera's own framing: `halfH = tan(fov/2) · d`.
 *
 * * **MIP is the maximum.** The `layered` column meets 100.5, then 127.5, then 50.5: the pixel must
 *   be `LUT(127.5)` — not the first value, not the last. The `constant` column must be `LUT(100.5)`.
 * * **Outside is background**, both outside the box and inside it where the voxels are 0 (cleared by
 *   §4.4's `clearBackground`, which the default layer turns on for this zero-padded volume).
 * * **Every format branch**, by §11's `forceCaps` pairs: the renderer's own row (R16 on ANGLE, R32F
 *   under SwiftShader), `norm16: false` (R32F) and `norm16: false, floatLinear: false` (R8). The
 *   values are exact codes on R8 (0.5 per code over 0…127.5) and sit ≥ 0.14 texel from a LUT texel
 *   edge, so the tolerance is 0 on R32F and R8 and 1 on R16.
 *
 * * **A render's own window** (`raycast.scale`, 2026-12-12) colours the 3D picture instead of the
 *   layer's, and re-windowing the layer afterwards leaves the 3D pixels where they were.
 *
 * Real data is `volume-raycast-realdata.spec.ts`.
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expectGolden, readCanvasPixels, readCanvasRect } from '../helpers/pixels';
import type { Rgba } from '../helpers/pixels';

const REPO = fileURLToPath(new URL('../../../..', import.meta.url));
const fixture = (name: string): string => `/@fs${REPO}testdata/${name}`;

interface Column {
  centreWorld: [number, number];
  footprintMm: [number, number];
  max: number;
  firstAlongMinusK: number;
  lastAlongMinusK: number;
  pathMmByValue: Record<string, number>;
  topFaceWorldZ: number;
}
interface RaycastEntry {
  boxMm: [number, number, number];
  spacing: [number, number, number];
  columns: { constant: Column; layered: Column };
}
const MANIFEST = JSON.parse(readFileSync(`${REPO}testdata/manifest.json`, 'utf8')) as {
  raycast: Record<string, RaycastEntry>;
};
const BOX = MANIFEST.raycast['raycast_box.nii.gz']!;

const PANE = 768;
/** The display window: every column value lands ≥ 0.1 texel from a LUT texel edge. */
const WINDOW = { lo: 0, hi: 140 };

const grayAt = (v: number, w: { lo: number; hi: number } = WINDOW): number => {
  const t = (v - w.lo) / (w.hi - w.lo);
  const i = Math.min(255, Math.max(0, Math.floor(t * 256)));
  return Math.round((255 * (i + 0.5)) / 256);
};

interface Opened {
  layerId: string;
  format: string;
  background: Rgba;
  /** World (x, y) → pane pixel, top-left origin. */
  halfH: number;
  target: [number, number, number];
  errors: string[];
}

async function openBox(
  page: Page,
  opts: {
    query?: string;
    file?: string;
    raycast?: object | null;
    pane?: number;
    /** `interpolation: 'nearest'`: each voxel is a cell, so a path length is exact. */
    nearest?: boolean;
  } = {}
): Promise<Opened> {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(`/test/pages/scene.html${opts.query ?? ''}`);
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
  const info = await page.evaluate(
    async ([url, window_, raycast, pane, nearest]) => {
      const engine = window.__tvxEngine!;
      if (pane !== 768) {
        const canvas = document.querySelector('canvas')!;
        canvas.width = pane as number;
        canvas.height = pane as number;
      }
      const ds = await engine.addDataset({ kind: 'path', path: url as string });
      const layer = engine.addLayer({ datasetId: ds.id, kind: 'volume' });
      engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
      engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
      engine.resetView('view3d');
      const cam = engine.scene.view3d.camera;
      engine.setView('view3d', {
        camera: { ...cam, rotation: [0, 0, 0, 1], orthographic: true },
      });
      engine.updateLayer(layer.id, {
        showIn3D: false,
        scale: {
          kind: 'linear',
          lo: (window_ as { lo: number }).lo,
          hi: (window_ as { hi: number }).hi,
        },
        ...(raycast === null ? {} : { raycast }),
        ...(nearest === true ? { interpolation: 'nearest' } : {}),
      } as never);
      await engine.whenSettled();
      engine.renderNow();
      const after = engine.scene.view3d.camera;
      return {
        layerId: layer.id,
        format: 'gpu' in ds ? ds.gpu.format : '',
        background: engine.scene.background.map((c) => Math.round(c * 255)),
        halfH: Math.tan(((after.fovYDeg * Math.PI) / 180) * 0.5) * after.distance,
        target: after.target as [number, number, number],
        errors: window.__tvxErrors ?? [],
      };
    },
    [
      fixture(opts.file ?? 'raycast_box.nii.gz'),
      WINDOW,
      opts.raycast === undefined ? { mode: 'mip' } : opts.raycast,
      opts.pane ?? PANE,
      opts.nearest ?? false,
    ] as const
  );
  expect(pageErrors).toEqual([]);
  const bg = info.background;
  return { ...info, background: [bg[0] ?? 0, bg[1] ?? 0, bg[2] ?? 0, 255] };
}

function pixelOf(o: Opened, world: [number, number], pane = PANE): [number, number] {
  const s = pane / (2 * o.halfH);
  return [
    Math.floor(pane / 2 + (world[0] - o.target[0]) * s),
    Math.floor(pane / 2 - (world[1] - o.target[1]) * s),
  ];
}

function expectRgb(px: Rgba | undefined, want: Rgba, tol: number, label: string): void {
  for (let c = 0; c < 3; c += 1) {
    expect(
      Math.abs((px?.[c] ?? -1) - (want[c] ?? 0)),
      `${label}: channel ${c} expected ${want[c]} ±${tol}, got ${px?.join(',')}`
    ).toBeLessThanOrEqual(tol);
  }
}

const LEGS = [
  { name: 'as-is', query: '', want: (norm16: boolean) => (norm16 ? 'R16' : 'R32F') },
  { name: 'forceCaps norm16:false', query: '?norm16=0', want: () => 'R32F' },
  {
    name: 'forceCaps norm16:false floatLinear:false',
    query: '?norm16=0&floatLinear=0',
    want: () => 'R8',
  },
] as const;

for (const leg of LEGS) {
  test(`@angle MIP (${leg.name}): the pixel is LUT(max along the ray), background elsewhere`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const o = await openBox(page, { query: leg.query });
    expect(o.errors).toEqual([]);
    const norm16 = await page.evaluate(() => window.__tvxEngine!.caps.norm16);
    expect(o.format, 'the §6.1 ladder row this leg takes').toBe(leg.want(norm16));
    const tol = o.format === 'R16' ? 1 : 0;

    const { constant, layered } = BOX.columns;
    // The premise: the layered column's first and last hits both differ from its maximum.
    expect(layered.max).not.toBe(layered.firstAlongMinusK);
    expect(layered.max).not.toBe(layered.lastAlongMinusK);

    const outside: [number, number] = [0, BOX.boxMm[1] / 2 + 2];
    const between: [number, number] = [(constant.centreWorld[0] + layered.centreWorld[0]) / 2, 0];
    const pts = [constant.centreWorld, layered.centreWorld, outside, between].map((w) =>
      pixelOf(o, w)
    );
    const [c, l, out, gap] = await readCanvasPixels(page, pts);
    const g = (v: number): Rgba => [grayAt(v), grayAt(v), grayAt(v), 255];
    expectRgb(c, g(constant.max), tol, 'constant column');
    expectRgb(l, g(layered.max), tol, 'layered column: the maximum wins');
    expect(l?.[0], 'not the first value along the ray').not.toBe(grayAt(layered.firstAlongMinusK));
    expect(l?.[0], 'not the last value along the ray').not.toBe(grayAt(layered.lastAlongMinusK));
    expectRgb(out, o.background, 0, 'outside the box');
    expectRgb(gap, o.background, 0, 'inside the box, zero voxels');
  });
}

test('@angle MIP: the constant column is as wide as its footprint', async ({ page }) => {
  const o = await openBox(page);
  const { constant } = BOX.columns;
  const [, y] = pixelOf(o, constant.centreWorld);
  const row = await readCanvasRect(page, 0, y, PANE / 2, 1);
  const want = grayAt(constant.max);
  let first = -1;
  let last = -1;
  for (let x = 0; x < PANE / 2; x += 1) {
    if (row[x * 4] === want && row[x * 4 + 1] === want) {
      if (first < 0) first = x;
      last = x;
    }
  }
  const pxPerMm = PANE / (2 * o.halfH);
  // Linear sampling blends the last half voxel on each side, so the exact-colour span is the
  // footprint minus one voxel, give or take a pixel at each end.
  const wantPx = (constant.footprintMm[0] - BOX.spacing[0]) * pxPerMm;
  expect(Math.abs(last - first + 1 - wantPx)).toBeLessThanOrEqual(2);
  const [cx] = pixelOf(o, constant.centreWorld);
  expect(Math.abs((first + last) / 2 - cx)).toBeLessThanOrEqual(1.5);
});

test('absent `raycast` draws nothing in the 3D pane; a label volume is refused', async ({
  page,
}) => {
  const o = await openBox(page, { raycast: null });
  const { constant, layered } = BOX.columns;
  const px = await readCanvasPixels(page, [
    pixelOf(o, constant.centreWorld),
    pixelOf(o, layered.centreWorld),
  ]);
  for (const p of px) expectRgb(p, o.background, 0, 'no raycast');

  // `vol_u8.nii` is a label volume (§6.1's is_label); `raycast` on it must change nothing.
  const label = await page.evaluate(
    async ([url, half]) => {
      const engine = window.__tvxEngine!;
      for (const l of engine.scene.layers) engine.removeLayer(l.id);
      const ds = await engine.addDataset({ kind: 'path', path: url });
      const layer = engine.addLayer({ datasetId: ds.id, kind: 'volume' });
      engine.updateLayer(layer.id, { showIn3D: false, raycast: { mode: 'mip' } } as never);
      engine.resetView('view3d');
      await engine.whenSettled();
      const gl = document.querySelector('canvas')!.getContext('webgl2')!;
      engine.renderNow();
      const buf = new Uint8Array(4);
      gl.readPixels(half, half, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      return { isLabel: 'isLabel' in ds && ds.isLabel, px: [...buf] };
    },
    [fixture('vol_ramp4.nii'), PANE / 2] as const
  );
  expect(label.isLabel).toBe(true);
  expectRgb(label.px as unknown as Rgba, o.background, 0, 'label volume');
});

test('MIP golden on a 128 px pane', async ({ page }) => {
  await openBox(page, { pane: 128 });
  await expectGolden(page, 'volume-raycast-mip');
});

// -------------------------------------------------------------------------------------------
// composite, and the ray ending at opaque geometry
// -------------------------------------------------------------------------------------------

/** 5 % per millimetre at and above `hi`, so 12 mm of column is α ≈ 0.46: far from 0, 1 and 0.99. */
const RAMP = { lo: 50, hi: 100, max: 0.05 };
/** `1 − exp(−σL)` with `σ = −ln(1 − max)`: the alpha of `L` mm of material at the ramp's top. */
const alphaOf = (mm: number): number => 1 - Math.exp(Math.log(1 - RAMP.max) * mm);
const over = (src: number, alpha: number, dst: number): number =>
  Math.round(src * alpha + dst * (1 - alpha));

for (const leg of LEGS) {
  test(`@angle composite (${leg.name}): α = 1 − exp(−σL) at two step sizes`, async ({ page }) => {
    test.setTimeout(120_000);
    const got: Rgba[] = [];
    for (const file of ['raycast_box.nii.gz', 'raycast_box_fine.nii.gz']) {
      const entry = MANIFEST.raycast[file]!;
      const o = await openBox(page, {
        query: leg.query,
        file,
        nearest: true,
        raycast: { mode: 'composite', opacity: RAMP },
      });
      expect(o.errors).toEqual([]);
      const col = entry.columns.constant;
      // The column value is above `hi`, so the whole path is at the ramp's top.
      expect(col.max).toBeGreaterThan(RAMP.hi);
      const a = alphaOf(col.pathMmByValue[String(col.max)]!);
      const c = grayAt(col.max);
      const want: Rgba = [
        over(c, a, o.background[0]),
        over(c, a, o.background[1]),
        over(c, a, o.background[2]),
        255,
      ];
      const [px] = await readCanvasPixels(page, [pixelOf(o, col.centreWorld)]);
      // 8-bit storage of the blended result, plus the R16 code's ±1 on the LUT colour.
      expectRgb(px, want, o.format === 'R16' ? 2 : 1, `${file} (${entry.spacing[2]} mm voxels)`);
      got.push(px!);
    }
    // The step halves between the two files; the pixel does not move.
    expectRgb(got[1], got[0]!, 1, 'step-size independence');
  });
}

/**
 * An opaque ball's front sits in each column at the column's top face minus 4 mm — for the
 * layered column, exactly the 100.5 | 127.5 boundary. Seen from +z the ray must end there.
 */
for (const query of ['', '?aa=on']) {
  test(`@angle depth${query === '' ? '' : ' (MSAA)'}: a ray ends at opaque geometry inside the volume`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const o = await openBox(page, { query, nearest: true, raycast: null });
    const { constant, layered } = BOX.columns;
    const frontMm = 4;
    expect(layered.pathMmByValue[String(layered.firstAlongMinusK)]).toBe(frontMm);
    const z = constant.topFaceWorldZ - frontMm;
    expect(layered.topFaceWorldZ - frontMm).toBe(z);
    const pts = [constant.centreWorld, layered.centreWorld].map((w) => pixelOf(o, w));

    const set = async (raycast: object | undefined): Promise<Rgba[]> => {
      const glError = await page.evaluate(
        async ([id, r]) => {
          const engine = window.__tvxEngine!;
          engine.updateLayer(id as string, { raycast: r ?? undefined } as never);
          await engine.whenSettled();
          const gl = document.querySelector('canvas')!.getContext('webgl2')!;
          gl.getError();
          engine.renderNow();
          return gl.getError();
        },
        [o.layerId, raycast ?? null] as const
      );
      // The depth copy is a blit, and a format mismatch fails it silently but for this.
      expect(glError, 'no GL error in a frame with a raycast').toBe(0);
      return (await readCanvasPixels(page, pts)) as Rgba[];
    };
    await page.evaluate(
      async ([centres, zz]) => {
        const engine = window.__tvxEngine!;
        const ds = [...engine.scene.datasets.values()][0]!;
        engine.addLayer({
          datasetId: ds.id,
          kind: 'points',
          // The ball's front, not its centre, is at `z` (§7.2's true depth, 2026-12-16).
          points: (centres as unknown as [number, number][]).map(([x, y]) => ({
            position: [x, y, (zz as number) - 1.5] as [number, number, number],
          })),
          radiusMm: 1.5,
          color: [0.2, 0.6, 0.9, 1],
        } as never);
        await engine.whenSettled();
      },
      [[constant.centreWorld, layered.centreWorld], z] as const
    );
    const [sc, sl] = await set(undefined);
    expect(sc?.[2], 'the point is drawn where the test reads').toBeGreaterThan(100);

    // MIP: the layered column's maximum (127.5) is behind the point, so the ray sees only 100.5.
    const [, mipL] = await set({ mode: 'mip' });
    const g = grayAt(layered.firstAlongMinusK);
    expectRgb(mipL, [g, g, g, 255], 1, 'MIP stops at the point');

    // Composite: 4 mm of column in front of the point, over the point's own pixel.
    const [compC] = await set({ mode: 'composite', opacity: RAMP });
    const a = alphaOf(frontMm);
    const c = grayAt(constant.max);
    const want: Rgba = [over(c, a, sc![0]), over(c, a, sc![1]), over(c, a, sc![2]), 255];
    expectRgb(compC, want, 2, 'composite stops at the point');
    expect(sl).toBeDefined();
  });
}

test('composite golden on a 128 px pane', async ({ page }) => {
  await openBox(page, {
    pane: 128,
    raycast: { mode: 'composite', opacity: { lo: 40, hi: 130, max: 0.15 } },
  });
  await expectGolden(page, 'volume-raycast-composite');
});

// -------------------------------------------------------------------------------------------
// the render's own window (§4.4's `raycast.scale`)
// -------------------------------------------------------------------------------------------

/** Both column values land ≥ 0.48 texel from a LUT texel edge, and far from their `WINDOW` codes. */
const OWN = { lo: 89, hi: 143 };

test('@angle own window: the 3D pixel is LUT over raycast.scale, and the layer window no longer moves it', async ({
  page,
}) => {
  const o = await openBox(page, {
    raycast: { mode: 'mip', scale: { kind: 'linear', ...OWN } },
  });
  expect(o.errors).toEqual([]);
  const tol = o.format === 'R16' ? 1 : 0;
  const { constant, layered } = BOX.columns;
  const pts = [constant.centreWorld, layered.centreWorld].map((w) => pixelOf(o, w));
  const g = (v: number): Rgba => [grayAt(v, OWN), grayAt(v, OWN), grayAt(v, OWN), 255];
  // The premise: the two windows disagree about both columns.
  expect(grayAt(constant.max, OWN)).not.toBe(grayAt(constant.max));
  expect(grayAt(layered.max, OWN)).not.toBe(grayAt(layered.max));

  const [c, l] = await readCanvasPixels(page, pts);
  expectRgb(c, g(constant.max), tol, 'constant column, own window');
  expectRgb(l, g(layered.max), tol, 'layered column, own window');

  await page.evaluate(async (id) => {
    const engine = window.__tvxEngine!;
    engine.updateLayer(id, { scale: { kind: 'linear', lo: -500, hi: 3000 } } as never);
    await engine.whenSettled();
    engine.renderNow();
  }, o.layerId);
  const [c2, l2] = await readCanvasPixels(page, pts);
  expectRgb(c2, c!, 0, 'constant column after re-windowing the layer');
  expectRgb(l2, l!, 0, 'layered column after re-windowing the layer');
});

test('own-window composite golden on a 128 px pane', async ({ page }) => {
  await openBox(page, {
    pane: 128,
    raycast: {
      mode: 'composite',
      opacity: { lo: 40, hi: 130, max: 0.15 },
      scale: { kind: 'linear', ...OWN },
    },
  });
  await expectGolden(page, 'volume-raycast-own-window');
});
