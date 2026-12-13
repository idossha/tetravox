/**
 * §7.3's thick slab on the real renderer: **a slab pixel is `LUT(project(values along the normal))`**,
 * with the projection computed here from the fixture's own values.
 *
 * `vol_slab.nii.gz` is 10 × 8 × 24, 1 mm isotropic, a ramp of 100 per slice along z (`−1000 …
 * 1300`) plus one bright voxel (4000) at (2, 2, 16). Every expected value comes from
 * `testdata/manifest.json`'s `slab` entry — nibabel reading the fixture back, never the writer — and
 * the `gray` + `linear` LUT model is `slice-clear-background.spec.ts`'s. On a ramp, trilinear
 * sampling is exact between voxel centres, so an axial slab of thickness T at z0 is max =
 * ramp(z0 + T/2), min = ramp(z0 − T/2), mean = ramp(z0), for any T, not only whole voxels.
 *
 * Each analytic test runs on three §6.1 ladder rows: the renderer's own (R16 where it has
 * `EXT_texture_norm16`, R32F under SwiftShader), forced R32F, and forced R8 (row 6, no norm16 and no
 * float filtering), each with the value tolerance its payload can hold.
 *
 * Reproduce: `pnpm --filter @tetravox/engine exec playwright test slice-slab`.
 * Fixture: `python3 scripts/gen-fixtures.py`. The ernie half is `slice-slab-realdata.spec.ts`.
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expectGolden, readCanvasPixels, readCanvasRect } from '../helpers/pixels';
import type { Rgba } from '../helpers/pixels';

type Vec3 = [number, number, number];

const REPO = fileURLToPath(new URL('../../../..', import.meta.url));
const fixture = (name: string): string => `/@fs${REPO}testdata/${name}`;

const VOL = 'vol_slab.nii.gz';
const REC = (
  JSON.parse(readFileSync(`${REPO}testdata/manifest.json`, 'utf8')) as {
    slab: Record<
      string,
      {
        zColumn: number[];
        zWorld: number[];
        bright: { voxel: Vec3; physical: number; world: Vec3 };
      }
    >;
  }
).slab[VOL]!;

const PANE = 768;
const MM_PER_PX = 0.02;
/** Half a pixel of pan, so voxel centres (…, −0.5, 0.5, …) fall on pixel centres and sample unblended. */
const PAN = MM_PER_PX / 2;
/** A window that holds the ramp and the bright voxel, so neither clamps. */
const LO = -1100;
const HI = 4100;
/** Voxel centres along z, world mm; the identity affine puts slice k at `zWorld[k]`. */
const Z0 = REC.zWorld[0]!;
const zOf = (k: number): number => Z0 + k;
const BRIGHT = REC.bright;

/** The ramp at fractional slice `k`, interpolated between the manifest's voxel values. */
function ramp(k: number): number {
  const col = REC.zColumn;
  const lo = Math.max(0, Math.min(col.length - 2, Math.floor(k)));
  const t = k - lo;
  return (col[lo] ?? 0) * (1 - t) + (col[lo + 1] ?? 0) * t;
}

const clamp01 = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t);

/** `gray` under `linear {LO, HI}` on a 256-texel LUT — `slice-scale.spec.ts`'s model. */
function grey(v: number): number {
  const i = Math.min(255, Math.floor(clamp01((v - LO) / (HI - LO)) * 256));
  return Math.round((255 * (i + 0.5)) / 256);
}

/** The pixel must be the LUT's grey of some value within `delta` of `v`. */
function expectValue(px: Rgba | undefined, v: number, delta: number, label: string): void {
  const [r = -1, g = -1, b = -1] = px ?? [];
  const lo = grey(v - delta);
  const hi = grey(v + delta);
  expect(r === g && g === b, `${label}: grey pixel, got ${px?.join(',')}`).toBe(true);
  expect(
    r >= lo && r <= hi,
    `${label}: expected grey ${lo}..${hi} for value ${v} ±${delta}, got ${r}`
  ).toBe(true);
}

const LEGS = [
  { name: 'as-is', query: '' },
  { name: 'forceCaps norm16:false', query: '?norm16=0' },
  { name: 'forceCaps norm16:false floatLinear:false', query: '?norm16=0&floatLinear=0' },
] as const;

/** How far a decoded value can sit from the stored one: filter-weight rounding plus the payload's code. */
const DELTA: Record<string, number> = { R32F: 1, R16: 2, R8: 25 };

interface Loaded {
  layerId: string;
  format: string;
  delta: number;
}

async function openVolume(page: Page, query: string, cursor: Vec3): Promise<Loaded> {
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(`/test/pages/scene.html${query}`);
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
  const info = await page.evaluate(
    async ([url, mmPerPx, c, lo, hi, pan]) => {
      const engine = window.__tvxEngine!;
      const ds = await engine.addDataset({ kind: 'path', path: url as string });
      const layer = engine.addLayer({ datasetId: ds.id, kind: 'volume' });
      engine.setLayout({ kind: '1x1', cells: ['axial'] });
      engine.setCursor(c as [number, number, number]);
      engine.setView('axial', { camera: { center: [pan, pan], mmPerPx: mmPerPx as number } });
      engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
      engine.updateLayer(layer.id, {
        interpolation: 'linear',
        colormap: 'gray',
        clearBackground: { enabled: false },
        scale: { kind: 'linear', lo: lo as number, hi: hi as number },
      });
      await engine.whenSettled();
      return {
        layerId: layer.id,
        isLabel: 'isLabel' in ds ? ds.isLabel : null,
        format: 'gpu' in ds ? ds.gpu.format : '',
        errors: window.__tvxErrors ?? [],
      };
    },
    [fixture(VOL), MM_PER_PX, cursor, LO, HI, PAN] as const
  );
  expect(pageErrors).toEqual([]);
  expect(info.errors).toEqual([]);
  expect(info.isLabel, 'a negative minimum keeps the ramp off the label path').toBe(false);
  expect(['R32F', 'R16', 'R8']).toContain(info.format);
  if (query.includes('floatLinear=0')) expect(info.format).toBe('R8');
  else if (query.includes('norm16=0')) expect(info.format).toBe('R32F');
  return { layerId: info.layerId, format: info.format, delta: DELTA[info.format] ?? 25 };
}

async function setLayer(page: Page, layerId: string, patch: object): Promise<void> {
  await page.evaluate(
    async ([id, p]) => {
      const engine = window.__tvxEngine!;
      engine.updateLayer(id as string, p as never);
      await engine.whenSettled();
    },
    [layerId, patch] as const
  );
}

/** The axial pane pixel (top-left origin) whose centre is nearest world `(x, y)`; the pane is centred on (PAN, PAN). */
function pixelOf(x: number, y: number): [number, number] {
  const px = Math.round((x - PAN) / MM_PER_PX + PANE / 2 - 0.5);
  const glY = Math.round((y - PAN) / MM_PER_PX + PANE / 2 - 0.5);
  return [px, PANE - 1 - glY];
}

/** Interior pixels well away from the bright voxel's column, where the image is the ramp alone. */
function rampPixels(): [number, number][] {
  const out: [number, number][] = [];
  for (let x = -4.6; x <= 4.6; x += 0.7) {
    for (let y = -3.6; y <= 3.6; y += 0.7) {
      if (Math.abs(x - BRIGHT.world[0]) < 1.6 && Math.abs(y - BRIGHT.world[1]) < 1.6) continue;
      out.push(pixelOf(x, y));
    }
  }
  return out;
}

const BRIGHT_PX = pixelOf(BRIGHT.world[0], BRIGHT.world[1]);

for (const leg of LEGS) {
  test(`@angle ramp (${leg.name}): max, min and mean of an axial slab are the ramp at z0 + T/2, z0 − T/2 and z0`, async ({
    page,
  }) => {
    const k0 = 8;
    const info = await openVolume(page, leg.query, [0, 0, zOf(k0)]);
    const pts = rampPixels();
    expect(pts.length, 'ramp pixels to check').toBeGreaterThan(80);
    // 6 mm puts the outer taps on voxel centres, 5 mm between them: both are exact on a ramp.
    for (const t of [6, 5]) {
      for (const [mode, k] of [
        ['max', k0 + t / 2],
        ['min', k0 - t / 2],
        ['mean', k0],
      ] as const) {
        await setLayer(page, info.layerId, { slab: { mode, thicknessMm: t } });
        const px = await readCanvasPixels(page, pts);
        px.forEach((p, i) =>
          expectValue(p, ramp(k), info.delta, `${mode} ${t} mm at ${pts[i]?.join(',')}`)
        );
      }
    }
    // The premise: the three answers are different greys, so the test can tell them apart.
    expect(new Set([grey(ramp(k0 + 3)), grey(ramp(k0 - 3)), grey(ramp(k0))]).size).toBe(3);
  });

  test(`@angle bright voxel (${leg.name}): a MIP finds it inside the slab and not outside`, async ({
    page,
  }) => {
    const kb = BRIGHT.voxel[2];
    const info = await openVolume(page, leg.query, [0, 0, zOf(kb - 2)]);
    const at = async (): Promise<Rgba | undefined> =>
      (await readCanvasPixels(page, [BRIGHT_PX]))[0];

    // Plain slice two above the bright voxel: the ramp.
    expectValue(await at(), ramp(kb - 2), info.delta, 'plain slice');
    // 6 mm reaches k = kb − 2 + 3: the bright voxel is in, and the MIP is its value.
    await setLayer(page, info.layerId, { slab: { mode: 'max', thicknessMm: 6 } });
    expectValue(await at(), BRIGHT.physical, info.delta, 'MIP, bright voxel inside');
    // MinIP over the same slab is unaffected by it: the ramp at the bottom tap.
    await setLayer(page, info.layerId, { slab: { mode: 'min', thicknessMm: 6 } });
    expectValue(await at(), ramp(kb - 5), info.delta, 'MinIP');
    // Mean: six ramp taps and the bright one.
    let sum = BRIGHT.physical;
    for (let k = kb - 5; k <= kb + 1; k += 1) if (k !== kb) sum += ramp(k);
    await setLayer(page, info.layerId, { slab: { mode: 'mean', thicknessMm: 6 } });
    expectValue(await at(), sum / 7, info.delta, 'mean');

    // Four slices away, 6 mm stops one voxel short: the ramp's own maximum, no trace of the voxel.
    await page.evaluate(
      (z) => {
        const engine = window.__tvxEngine!;
        engine.setCursor([0, 0, z]);
      },
      zOf(kb - 4)
    );
    await setLayer(page, info.layerId, { slab: { mode: 'max', thicknessMm: 6 } });
    expectValue(await at(), ramp(kb - 1), info.delta, 'MIP, bright voxel outside');
  });

  test(`@angle edge (${leg.name}): taps outside the volume are skipped, not read as zero or as the edge`, async ({
    page,
  }) => {
    // Slice 1 with 6 mm: taps at k = −2 … 4, of which −2 and −1 fall outside the texture.
    const info = await openVolume(page, leg.query, [0, 0, zOf(1)]);
    const pts = rampPixels();
    await setLayer(page, info.layerId, { slab: { mode: 'mean', thicknessMm: 6 } });
    // Skipped: the mean of k = 0 … 4. Zero-filled would be (0 + 0 + Σ)/7, edge-clamped (2·ramp(0) + Σ)/7.
    let inside = 0;
    for (let k = 0; k <= 4; k += 1) inside += ramp(k);
    const want = inside / 5;
    expect(grey(want)).not.toBe(grey(inside / 7));
    expect(grey(want)).not.toBe(grey((2 * ramp(0) + inside) / 7));
    const px = await readCanvasPixels(page, pts);
    px.forEach((p, i) => expectValue(p, want, info.delta, `edge mean at ${pts[i]?.join(',')}`));
  });

  test(`@angle thin (${leg.name}): a slab under one voxel thick is the plain slice, pixel for pixel`, async ({
    page,
  }) => {
    // Three whole-pane readbacks cross CDP as JSON arrays of 2.4 M numbers each: seconds apiece, and
    // past the 30 s default on a loaded machine (seen once in a full run). The budget the file's other
    // heavy tests use.
    test.setTimeout(120_000);
    const info = await openVolume(page, leg.query, [0, 0, zOf(15) + 0.3]);
    const plain = await readCanvasRect(page, 0, 0, PANE, PANE);
    await setLayer(page, info.layerId, { slab: { mode: 'max', thicknessMm: 0.9 } });
    const thin = await readCanvasRect(page, 0, 0, PANE, PANE);
    expect(Buffer.from(thin).equals(Buffer.from(plain))).toBe(true);
    // And taking the field away again is today's picture exactly.
    await setLayer(page, info.layerId, { slab: undefined });
    const off = await readCanvasRect(page, 0, 0, PANE, PANE);
    expect(Buffer.from(off).equals(Buffer.from(plain))).toBe(true);
  });

  test(`@angle oblique (${leg.name}): the slab runs along the tilted normal`, async ({ page }) => {
    const cursor: Vec3 = [0, 0, zOf(11)];
    const info = await openVolume(page, leg.query, cursor);
    // n = (0, 0.6, 0.8): a tap s mm along the normal moves 0.8·s mm in z, so a 4 mm MIP is the
    // ramp 1.6 mm above the pixel's own z and a MinIP 1.6 mm below. 1 mm isotropic ⇒ 5 taps.
    const n: Vec3 = [0, 0.6, 0.8];
    await page.evaluate((normal) => {
      window.__tvxEngine!.setView('axial', { mode: 'oblique', normal, up: [0, 0.8, -0.6] });
    }, n);
    const half = 2;
    const candidates: [number, number][] = [];
    for (let y = 20; y < PANE; y += 23) for (let x = 20; x < PANE; x += 23) candidates.push([x, y]);
    const worlds = await page.evaluate(
      (pts) =>
        (pts as [number, number][]).map(
          ([x, y]) => window.__tvxEngine!.pick('axial', x, y)?.world ?? null
        ),
      candidates
    );
    // Keep pixels whose five taps (s = −2 … 2) all sit between voxel centres and none within one
    // voxel of the bright one, where trilinear sampling is the ramp alone.
    const b = BRIGHT.world;
    const inside = (w: Vec3): boolean =>
      [-2, -1, 0, 1, 2].every((s) => {
        const p: Vec3 = [w[0] + s * n[0], w[1] + s * n[1], w[2] + s * n[2]];
        const nearBright = p.every((c, i) => Math.abs(c - (b[i] ?? 0)) < 1);
        return (
          !nearBright &&
          p[0] > -4.5 &&
          p[0] < 4.5 &&
          p[1] > -3.5 &&
          p[1] < 3.5 &&
          p[2] > zOf(0) &&
          p[2] < zOf(23)
        );
      });
    const keep = candidates
      .map((pt, i) => ({ pt, w: worlds[i] as Vec3 | null }))
      .filter((s): s is { pt: [number, number]; w: Vec3 } => s.w !== null && inside(s.w));
    expect(keep.length, 'oblique pixels to check').toBeGreaterThan(40);
    for (const [mode, dz] of [
      ['max', 0.8 * half],
      ['min', -0.8 * half],
    ] as const) {
      await setLayer(page, info.layerId, { slab: { mode, thicknessMm: 2 * half } });
      const px = await readCanvasPixels(
        page,
        keep.map((s) => s.pt)
      );
      // +2 for the pick's reconstructed world position (§7.2.3: ~0.008 mm, 100 per mm).
      keep.forEach((s, i) =>
        expectValue(px[i], ramp(s.w[2] + dz - Z0), info.delta + 2, `${mode} at ${s.pt.join(',')}`)
      );
    }
  });
}

test('@angle pick: the 2D pick gate reads the slab value, as the frame does (§7.2.3)', async ({
  page,
}) => {
  const kb = BRIGHT.voxel[2];
  const info = await openVolume(page, '?norm16=0', [0, 0, zOf(kb - 2)]);
  // Only the bright voxel passes this threshold.
  await setLayer(page, info.layerId, {
    threshold: { lo: 3000, hi: Infinity, symmetric: false, mode: 'hide', softEdge: 0 },
  });
  const pickAt = (): Promise<string | null> =>
    page.evaluate(
      ([x, y]) => window.__tvxEngine!.pick('axial', x as number, y as number)?.layerId ?? null,
      BRIGHT_PX
    );
  expect(await pickAt(), 'plain slice: the centre voxel is below the threshold').toBeNull();
  await setLayer(page, info.layerId, { slab: { mode: 'max', thicknessMm: 6 } });
  expect(await pickAt(), 'the MIP pixel is drawn, so it is pickable').toBe(info.layerId);
});

test('showIn3D: the 3D slice planes show the same slab image', async ({ page }) => {
  test.setTimeout(120_000);
  // The cursor off the bright voxel's column, so no plain plane passes through it.
  const info = await openVolume(page, '?norm16=0', [1.5, 1.5, zOf(BRIGHT.voxel[2] - 2)]);
  const floor = grey(3000);
  const bright = await page.evaluate(
    async ([id, minGrey]) => {
      const engine = window.__tvxEngine!;
      engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
      engine.setAnnotations({ orientationCube: false, colorbars: false });
      engine.updateLayer(id as string, { showIn3D: true });
      engine.resetView('view3d');
      const gl = document.querySelector('canvas')!.getContext('webgl2')!;
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      const count = async (slab: unknown): Promise<number> => {
        engine.updateLayer(id as string, { slab } as never);
        await engine.whenSettled();
        engine.renderNow();
        const px = new Uint8Array(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
        let n = 0;
        for (let i = 0; i < w * h; i += 1) {
          const r = px[i * 4]!;
          if (r >= (minGrey as number) && r === px[i * 4 + 1] && r === px[i * 4 + 2]) n += 1;
        }
        return n;
      };
      return { plain: await count(undefined), mip: await count({ mode: 'max', thicknessMm: 6 }) };
    },
    [info.layerId, floor] as const
  );
  expect(bright.plain, 'no plain plane passes through the bright voxel').toBe(0);
  expect(bright.mip, 'the MIP planes carry it').toBeGreaterThan(20);
});

test('slab-mip golden', async ({ page }) => {
  const info = await openVolume(page, '?norm16=0', [1.5, BRIGHT.world[1] + 2, 0]);
  await page.evaluate(async (id) => {
    const engine = window.__tvxEngine!;
    engine.setLayout({ kind: '1x1', cells: ['coronal'] });
    engine.setView('coronal', { camera: { center: [0, 0], mmPerPx: 0.04 } });
    engine.updateLayer(id, { slab: { mode: 'max', thicknessMm: 6 } });
    engine.setAnnotations({ colorbars: true, orientationLabels: true, cornerInfo: true });
    await engine.whenSettled();
  }, info.layerId);
  await expectGolden(page, 'slice-slab-mip');
});

/**
 * §9.1 row 14 with a slab at the cap on a 256³ volume, every 2D pane. The volume is built in the
 * page (a smooth int16 field, R16 on the ANGLE leg), each frame is synchronised with a 1-pixel
 * `readPixels` so the time includes the GPU, and the number is reported, not asserted (§9).
 */
test('@angle bench: slice scrub with a capped MIP slab on 256³, three panes', async ({ page }) => {
  test.setTimeout(300_000);
  const results: Record<string, unknown>[] = [];
  // The page's 768² canvas, and §9's reference size: 1440p logical at DPR 2.
  for (const [w, h, dpr] of [
    [768, 768, 1],
    [2880, 1620, 2],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`/test/pages/scene.html?dpr=${dpr}`);
    await page.waitForFunction(() => window.__tvxEngine !== undefined);
    results.push(
      await page.evaluate(
        async ([cw, ch, d]) => {
          const engine = window.__tvxEngine!;
          const canvas = document.querySelector('canvas')!;
          canvas.width = cw;
          canvas.height = ch;
          const n = 256;
          const hdr = new ArrayBuffer(352);
          const v = new DataView(hdr);
          v.setInt32(0, 348, true);
          [3, n, n, n, 1, 1, 1, 1].forEach((x, i) => v.setInt16(40 + 2 * i, x, true));
          v.setInt16(70, 4, true); // int16
          v.setInt16(72, 16, true);
          [1, 1, 1, 1].forEach((x, i) => v.setFloat32(76 + 4 * i, x, true));
          v.setFloat32(108, 352, true);
          v.setFloat32(112, 1, true);
          v.setInt16(254, 1, true); // sform
          [
            [1, 0, 0, -127.5],
            [0, 1, 0, -127.5],
            [0, 0, 1, -127.5],
          ].forEach((row, r) => row.forEach((x, c) => v.setFloat32(280 + 16 * r + 4 * c, x, true)));
          new Uint8Array(hdr, 344, 4).set([0x6e, 0x2b, 0x31, 0x00]); // "n+1\0"
          const data = new Int16Array(n * n * n);
          for (let k = 0, o = 0; k < n; k += 1)
            for (let j = 0; j < n; j += 1)
              for (let i = 0; i < n; i += 1, o += 1)
                data[o] = Math.round(1000 * Math.sin(i / 9) * Math.cos(j / 13) + 3 * k - 400);
          const bytes = new Uint8Array(352 + data.byteLength);
          bytes.set(new Uint8Array(hdr), 0);
          bytes.set(new Uint8Array(data.buffer), 352);
          const ds = await engine.addDataset({
            kind: 'bytes',
            name: 'bench256.nii',
            bytes: bytes.buffer,
          });
          const layer = engine.addLayer({ datasetId: ds.id, kind: 'volume' });
          engine.setLayout({ kind: '1x3', cells: ['axial', 'coronal', 'sagittal'] });
          // Zoomed so the 256 mm volume spans each pane's short side: every pane pixel it can cover.
          const mmPerPx = 256 / Math.min(cw / 3, ch);
          for (const v of ['axial', 'coronal', 'sagittal'])
            engine.setView(v, { camera: { center: [0, 0], mmPerPx } });
          await engine.whenSettled();
          const gl = document.querySelector('canvas')!.getContext('webgl2')!;
          const px = new Uint8Array(4);
          const time = (): { median: number; p95: number } => {
            const frames: number[] = [];
            for (let i = 0; i < 30; i += 1) {
              engine.stepCursor('axial', 1);
              const t0 = performance.now();
              engine.renderNow();
              gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
              frames.push(performance.now() - t0);
            }
            frames.sort((a, b) => a - b);
            return { median: frames[15] ?? 0, p95: frames[28] ?? 0 };
          };
          time(); // warm-up: compile both variants
          const plain = time();
          engine.updateLayer(layer.id, { slab: { mode: 'max', thicknessMm: 1000 } } as never);
          await engine.whenSettled();
          time();
          const slab = time();
          return {
            dpr: d,
            canvas: `${gl.drawingBufferWidth}x${gl.drawingBufferHeight}`,
            renderer: engine.caps.renderer,
            format: 'gpu' in ds ? ds.gpu.format : '',
            plain,
            slab,
          };
        },
        [w, h, dpr] as const
      )
    );
  }
  for (const r of results) {
    console.log(`[bench] §9.1 row 14 slab cap (256³, 1x3 panes): ${JSON.stringify(r)}`);
    test.info().annotations.push({ type: 'bench', description: JSON.stringify(r) });
  }
});
