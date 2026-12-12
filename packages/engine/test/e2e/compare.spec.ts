/**
 * §4.5's `'compare'` layout (2026-12-12): two independent slice panes side by side, each showing only
 * the layers its `layerVisibility` leaves on, in its own orientation; a pick answers only with what
 * that pane shows; and `layerThumbnail` draws one layer alone.
 *
 * Expected colours come from first principles (§11 rule 1): two volumes over one geometry,
 * `vol_i16.nii.gz` at the bottom on a `gray` ramp over its physical range (so a pixel is
 * `round(255 · t)` of the value `Engine.probe` reads on the CPU) and `vol_f32.nii.gz` on top, windowed
 * below its minimum so every voxel is white. A pane that also drew the other layer would show white
 * where the ramp is expected, or the ramp where white is. Pixel → world uses §3's preset bases,
 * written out here, so a pane on the wrong orientation reads a different voxel. The golden is
 * regression only.
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expectGolden, readCanvasPixels } from '../helpers/pixels';
import type { Rgba } from '../helpers/pixels';
import { countPixels, decodePng, pixelAt } from '../helpers/png';

const REPO = fileURLToPath(new URL('../../../..', import.meta.url));
const fixture = (name: string): string => `/@fs${REPO}testdata/${name}`;
const manifest = JSON.parse(readFileSync(`${REPO}testdata/manifest.json`, 'utf8')) as {
  volumes: Record<string, { dims: [number, number, number]; affine: number[][] }>;
};

const RAMP = 'vol_i16.nii.gz';
const WHITE = 'vol_f32.nii.gz';
/** `vol_i16.nii.gz`'s physical range (`testdata/manifest.json`). */
const DATA_LO = -11700;
const DATA_HI = 11700;
const CANVAS = 768;
const PANE_W = CANVAS / 2;
const MM_PER_PX = 0.035;

type Vec3 = [number, number, number];
type Preset = 'sagittal' | 'coronal' | 'axial';

/** §3's screen basis per preset, neurological — spelled out, not imported. */
const BASIS: Record<Preset, { right: Vec3; up: Vec3 }> = {
  axial: { up: [0, 1, 0], right: [1, 0, 0] },
  coronal: { up: [0, 0, 1], right: [1, 0, 0] },
  sagittal: { up: [0, 0, 1], right: [0, -1, 0] },
};

const grayByte = (v: number): number =>
  Math.round(255 * Math.min(1, Math.max(0, (v - DATA_LO) / (DATA_HI - DATA_LO))));

/** The AABB centre of the voxel-centre grid, from the manifest affine (§3: centres at integers). */
function gridCentre(name: string): Vec3 {
  const { dims, affine } = manifest.volumes[name]!;
  const c: Vec3 = [(dims[0] - 1) / 2, (dims[1] - 1) / 2, (dims[2] - 1) / 2];
  return [0, 1, 2].map(
    (r) => affine[r]![0]! * c[0] + affine[r]![1]! * c[1] + affine[r]![2]! * c[2] + affine[r]![3]!
  ) as Vec3;
}

/** Pane-local top-left pixel → world, cursor at the pane centre (`camera.center` = 0). */
function worldOf(preset: Preset, cursor: Vec3, x: number, y: number): Vec3 {
  const { right, up } = BASIS[preset];
  const sx = (x + 0.5 - PANE_W / 2) * MM_PER_PX;
  const sy = (CANVAS - 1 - y + 0.5 - CANVAS / 2) * MM_PER_PX;
  return [0, 1, 2].map((i) => cursor[i]! + right[i]! * sx + up[i]! * sy) as Vec3;
}

interface Loaded {
  ramp: string;
  white: string;
  cursor: Vec3;
  background: Rgba;
  tol: number;
}

/** Both volumes, Compare with pane A sagittal showing the ramp and pane B coronal showing white. */
async function openCompare(page: Page, chrome = false): Promise<Loaded> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/test/pages/scene.html');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
  const info = await page.evaluate(
    async ([rampUrl, whiteUrl, lo, hi, mm, chromeOn]) => {
      const engine = window.__tvxEngine!;
      const a = await engine.addDataset({ kind: 'path', path: rampUrl as string });
      const b = await engine.addDataset({ kind: 'path', path: whiteUrl as string });
      const ramp = engine.addLayer({ datasetId: a.id, kind: 'volume' });
      const white = engine.addLayer({ datasetId: b.id, kind: 'volume' });
      engine.updateLayer(ramp.id, {
        colormap: 'gray',
        scale: { kind: 'linear', lo: lo as number, hi: hi as number },
        interpolation: 'nearest',
      } as never);
      engine.updateLayer(white.id, {
        colormap: 'gray',
        scale: { kind: 'linear', lo: -1000, hi: -999 },
        interpolation: 'nearest',
      } as never);
      engine.setLayout({ kind: 'compare', cells: ['compare-a', 'compare-b'] });
      engine.setSliceMode('compare-a', 'sagittal');
      engine.setSliceMode('compare-b', 'coronal');
      const camera = { center: [0, 0] as [number, number], mmPerPx: mm as number };
      engine.setView('compare-a', { camera, layerVisibility: { [white.id]: false } });
      engine.setView('compare-b', { camera, layerVisibility: { [ramp.id]: false } });
      if (!chromeOn)
        engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
      await engine.whenSettled();
      return {
        ramp: ramp.id,
        white: white.id,
        cursor: engine.scene.cursor as Vec3,
        background: engine.scene.background.map((c) => Math.round(c * 255)),
        format: 'gpu' in a ? a.gpu.format : '',
        slices: engine.scene.slices.map((s) => `${s.id}:${s.mode}`),
        errors: window.__tvxErrors ?? [],
      };
    },
    [fixture(RAMP), fixture(WHITE), DATA_LO, DATA_HI, MM_PER_PX, chrome] as const
  );
  expect(errors).toEqual([]);
  expect(info.errors).toEqual([]);
  // The canonical panes are untouched by Compare.
  expect(info.slices).toEqual(['axial:axial', 'coronal:coronal', 'sagittal:sagittal']);
  const bg = info.background;
  return {
    ...info,
    background: [bg[0] ?? 0, bg[1] ?? 0, bg[2] ?? 0, 255],
    // 0 on R32F; 3 on R16, whose normalised code can land either side of a LUT texel (slice-scale.spec.ts).
    tol: info.format === 'R32F' ? 0 : 3,
  };
}

/** Probe each world point for one layer's value; `null` outside its volume. */
async function valuesOf(page: Page, layerId: string, worlds: Vec3[]): Promise<(number | null)[]> {
  return page.evaluate(
    ([id, ws]) => {
      const engine = window.__tvxEngine!;
      return (ws as Vec3[]).map((w) => {
        const row = engine.probe(w).rows.find((r) => r.layerId === id);
        return typeof row?.value === 'number' ? row.value : null;
      });
    },
    [layerId, worlds] as const
  );
}

function expectRgb(px: Rgba, want: Rgba, tol: number, label: string): void {
  for (let c = 0; c < 3; c += 1) {
    expect(
      Math.abs((px[c] ?? 0) - (want[c] ?? 0)),
      `${label}: got ${px.join(',')}`
    ).toBeLessThanOrEqual(tol);
  }
}

const GRID: [number, number][] = [];
for (let y = 17; y < CANVAS; y += 23) for (let x = 11; x < PANE_W; x += 23) GRID.push([x, y]);

test('@angle compare: each pane shows only its own layer, in its own orientation', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const s = await openCompare(page);
  // The cursor the engine centred is the bounds centre this file computes from the manifest.
  const centre = gridCentre(RAMP);
  for (let i = 0; i < 3; i += 1) expect(s.cursor[i]!).toBeCloseTo(centre[i]!, 3);

  const panes = [
    { x0: 0, preset: 'sagittal' as const, layer: s.ramp },
    { x0: PANE_W, preset: 'coronal' as const, layer: s.white },
  ];
  for (const pane of panes) {
    const worlds = GRID.map(([x, y]) => worldOf(pane.preset, s.cursor, x, y));
    const values = await valuesOf(page, pane.layer, worlds);
    const px = await readCanvasPixels(
      page,
      GRID.map(([x, y]) => [pane.x0 + x, y] as const)
    );
    let inside = 0;
    let outside = 0;
    GRID.forEach(([x, y], i) => {
      const v = values[i];
      const label = `${pane.preset} (${x},${y}) v=${String(v)}`;
      if (v === null || v === undefined) {
        outside += 1;
        expectRgb(px[i]!, s.background, 0, `${label} is outside the volume`);
        return;
      }
      inside += 1;
      const g = pane.layer === s.ramp ? grayByte(v) : 255;
      expectRgb(px[i]!, [g, g, g, 255], s.tol, label);
    });
    expect(inside, `${pane.preset}: pixels inside the volume`).toBeGreaterThan(40);
    expect(outside, `${pane.preset}: pixels outside the volume`).toBeGreaterThan(40);
  }
});

test('@angle compare: a pick answers with the layer the pane shows, not the one on top', async ({
  page,
}) => {
  const s = await openCompare(page);
  const hits = await page.evaluate(() => {
    const engine = window.__tvxEngine!;
    // The pane centre is the cursor, inside both volumes; `pick` takes pane-local CSS px.
    return [
      engine.pick('compare-a', 192, 384)?.layerId ?? null,
      engine.pick('compare-b', 192, 384)?.layerId ?? null,
    ];
  });
  expect(hits).toEqual([s.ramp, s.white]);
});

test('@angle compare: a thumbnail is its layer alone, and costs the panes nothing', async ({
  page,
}) => {
  const s = await openCompare(page);
  const before = await readCanvasPixels(page, [
    [192, 384],
    [576, 384],
  ]);
  const shots = await page.evaluate(
    async ([ramp, white]) => {
      const engine = window.__tvxEngine!;
      const bytes = async (id: string): Promise<number[]> => {
        const blob = await engine.layerThumbnail(id as string, { width: 96, height: 64 });
        return Array.from(new Uint8Array(await blob!.arrayBuffer()));
      };
      // The ramp's centre pixel sits on the volume's middle voxel boundary along y (4 voxels), so
      // it is one of the two voxels either side of it, both read on the CPU.
      const c = engine.scene.cursor;
      const near = [-0.2, 0.2].map((d) => engine.probe([c[0], c[1] + d, c[2]]).rows);
      return {
        ramp: await bytes(ramp as string),
        white: await bytes(white as string),
        candidates: near.map((rows) => rows.find((r) => r.layerId === ramp)?.value as number),
        unknown: await engine.layerThumbnail('no-such-layer'),
      };
    },
    [s.ramp, s.white] as const
  );
  const white = decodePng(Uint8Array.from(shots.white));
  const ramp = decodePng(Uint8Array.from(shots.ramp));
  expect([white.width, white.height]).toEqual([96, 64]);
  // The white volume is on top: in the ramp's thumbnail it must be hidden, or the centre is white.
  expectRgb(pixelAt(white, 48, 32), [255, 255, 255, 255], 0, 'white thumbnail centre');
  const centre = pixelAt(ramp, 48, 32);
  const options = shots.candidates.map(grayByte);
  expect(
    options.some((g) => [0, 1, 2].every((c) => Math.abs(centre[c]! - g) <= s.tol)),
    `ramp thumbnail centre ${centre.join(',')} must be gray(${shots.candidates.join(' or ')})`
  ).toBe(true);
  expect(shots.unknown).toBeNull();
  // Every override was restored: the panes draw what they drew before.
  const after = await readCanvasPixels(page, [
    [192, 384],
    [576, 384],
  ]);
  expect(after).toEqual(before);
});

test('@angle compare: a point set and a 3D surface have thumbnails with something in them', async ({
  page,
}) => {
  // Both go through the 3D view (`layerThumbnail`), which no other test photographs. Each is drawn in
  // a pure primary, so lit or not its pixels are told from the black background and the white badge
  // by hue. `ct_shafts.nii.gz`'s shafts are above 500 HU (`testdata/manifest.json`).
  await page.goto('/test/pages/scene.html');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
  const shots = await page.evaluate(async (url) => {
    const engine = window.__tvxEngine!;
    const ds = await engine.addDataset({ kind: 'path', path: url });
    engine.addLayer({ datasetId: ds.id, kind: 'volume' });
    engine.setLayout({ kind: 'compare', cells: ['compare-a', 'compare-b'] });
    await engine.whenSettled();
    const c = engine.scene.cursor;
    const points = engine.addLayer({
      datasetId: ds.id,
      kind: 'points',
      points: [{ position: [c[0], c[1], c[2]], name: 'P1' }],
      color: [1, 0, 0, 1],
      radiusMm: 2,
    } as never);
    const iso = engine.addLayer({
      datasetId: ds.id,
      kind: 'iso',
      iso: 500,
      color: [0, 1, 0, 1],
    } as never);
    const bytes = async (id: string): Promise<number[]> => {
      const blob = await engine.layerThumbnail(id, { width: 96, height: 64 });
      return Array.from(new Uint8Array(await blob!.arrayBuffer()));
    };
    return { points: await bytes(points.id), iso: await bytes(iso.id) };
  }, fixture('ct_shafts.nii.gz'));
  const hue = (bytes: number[], c: 0 | 1): number =>
    countPixels(
      decodePng(Uint8Array.from(bytes)),
      (...rgb) => rgb[c]! > 40 && rgb.slice(0, 3).every((v, i) => i === c || v < 20)
    );
  expect(hue(shots.points, 0), 'red point-set pixels in its thumbnail').toBeGreaterThan(20);
  expect(hue(shots.iso, 1), 'green isosurface pixels in its thumbnail').toBeGreaterThan(20);
});

test('compare: golden — two panes, sagittal ramp and coronal white, with chrome', async ({
  page,
}) => {
  await openCompare(page, true);
  await expectGolden(page, 'compare-two-panes');
});

test('@angle compare: a saved scene reopens in Compare, each pane showing the same layers', async ({
  page,
}) => {
  await openCompare(page);
  const after = await page.evaluate(
    async ([rampUrl, whiteUrl]) => {
      const engine = window.__tvxEngine!;
      const spec = JSON.parse(JSON.stringify(engine.serialize())) as ReturnType<
        typeof engine.serialize
      >;
      const paths = Object.fromEntries(
        spec.datasets.map((d) => [d.id, d.name.startsWith('vol_i16') ? rampUrl : whiteUrl])
      );
      for (const ds of [...engine.scene.datasets.values()]) engine.removeDataset(ds.id);
      engine.setLayout({ kind: '2x2', cells: ['axial', 'coronal', 'sagittal', 'view3d'] });
      await engine.whenSettled();
      await engine.load(spec, (ref) => (paths[ref.id] as string | undefined) ?? null);
      await engine.whenSettled();
      const name = (id: string): string =>
        engine.scene.layers.find((l) => l.id === id)?.name ?? `missing ${id}`;
      return {
        savedLayout: spec.layout.kind,
        layout: engine.scene.layout,
        panes: (engine.scene.compare ?? []).map((p) => ({
          mode: p.mode,
          hidden: Object.entries(p.layerVisibility ?? {})
            .filter(([, on]) => !on)
            .map(([id]) => name(id)),
        })),
      };
    },
    [fixture(RAMP), fixture(WHITE)] as const
  );
  expect(after.savedLayout).toBe('2x2');
  expect(after.layout).toEqual({ kind: 'compare', cells: ['compare-a', 'compare-b'] });
  expect(after.panes).toEqual([
    { mode: 'sagittal', hidden: [WHITE] },
    { mode: 'coronal', hidden: [RAMP] },
  ]);
});
