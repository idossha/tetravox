/**
 * §9.2: a diffusion series over 2 GiB opens, read one volume at a time, and every volume draws and
 * probes as nibabel reads it.
 *
 * **Skipped, never failed, when `TETRAVOX_DWI_LARGE` is unset.** It names the 3.21 GiB float64 series
 * `scripts/refvalues/dwi_large_refvalues.py` makes from an OpenNeuro run (ds007398, 256×256×62×106);
 * the expected values are that script's nibabel reads, in `dwi_large_refvalues.json`.
 *
 *   python3 -P -E scripts/refvalues/dwi_large_refvalues.py ~/datasets/openneuro-dwi > scripts/refvalues/dwi_large_refvalues.json
 *   export TETRAVOX_DWI_LARGE=~/datasets/openneuro-dwi/large/sub-03_ses-01_desc-preproc-f64_dwi.nii.gz
 *
 * Per volume, out of order and back to volume 0 (whose samples the UI thread keeps): the probe at
 * five voxels, the centre pixel as `LUT(value)` under a fixed window, and the frame's `Stats`.
 */

import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const LARGE = process.env.TETRAVOX_DWI_LARGE ?? '';
const REPO = fileURLToPath(new URL('../../../..', import.meta.url));
const REF = JSON.parse(
  readFileSync(`${REPO}scripts/refvalues/dwi_large_refvalues.json`, 'utf8')
) as {
  shape: number[];
  bytes: number;
  affine: number[][];
  volumes: Record<
    string,
    { min: number; max: number; mean: number; voxels: { ijk: number[]; value: number }[] }
  >;
};

test.skip(LARGE === '', 'TETRAVOX_DWI_LARGE is unset');

const MM_PER_PX = 0.05;
const LO = -200;
const HI = 2000;

/** §7.3's `gray` LUT under `{kind:'linear', lo, hi}`: 256 texels baked at their centres, `NEAREST`. */
function grayFor(v: number, lo: number, hi: number): number {
  const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
  const i = Math.min(255, Math.floor(t * 256));
  return Math.round((255 * (i + 0.5)) / 256);
}

const world = (ijk: number[]): [number, number, number] =>
  [0, 1, 2].map(
    (r) =>
      REF.affine[r]![0]! * ijk[0]! +
      REF.affine[r]![1]! * ijk[1]! +
      REF.affine[r]![2]! * ijk[2]! +
      REF.affine[r]![3]!
  ) as [number, number, number];

test('a 3.2 GiB series opens frame by frame and every volume matches nibabel', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chromium-swiftshader', 'one leg is enough to read 3.2 GiB');
  test.setTimeout(600_000);
  expect(REF.bytes, 'the reference file must be over 2 GiB').toBeGreaterThan(2 ** 31);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/test/pages/scene.html');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);

  // The last visit to 53 comes after five other frames, so its samples and texture were dropped
  // (four are kept besides volume 0) and must be read again.
  const order = ['53', '105', '1', '0', '53'];
  const through = [2, 3, 4, 5, 6];
  const spots = order.flatMap((k, n) =>
    REF.volumes[k]!.voxels.map((v, i) => ({
      volume: Number(k),
      world: world(v.ijk),
      ...(n === order.length - 1 && i === 0 ? { through } : {}),
    }))
  );
  const got = await page.evaluate(
    async ([url, mmPerPx, spots, lo, hi, order]) => {
      const engine = window.__tvxEngine! as typeof window.__tvxEngine & {
        layerStats(layerId: string): { min: number; max: number; mean: number } | undefined;
      };
      const gl = document.querySelector('canvas')!.getContext('webgl2')!;
      const t0 = performance.now();
      const ds = await engine.addDataset({ kind: 'path', path: `/@fs${url as string}` });
      const openMs = performance.now() - t0;
      const layer = engine.addLayer({ datasetId: ds.id, kind: 'volume' });
      engine.setLayout({ kind: '1x1', cells: ['axial'] });
      engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
      engine.updateLayer(layer.id, {
        interpolation: 'nearest',
        colormap: 'gray',
        scale: { kind: 'linear', lo: lo as number, hi: hi as number },
        clearBackground: { enabled: false },
      });
      const b = engine.scene.datasets.get(ds.id)!.bounds;
      const anchor = [0, 1].map((k) => (b.min[k]! + b.max[k]!) / 2);
      const flip = engine.scene.radiological ? -1 : 1;
      const stepMs: number[] = [];
      const stats: Record<number, { min: number; max: number; mean: number } | null> = {};
      const out: { px: number[]; probe: number | null }[] = [];
      let shown = -1;
      const frameOps = (): number =>
        (window.__tvxOps ?? []).filter((o) => o === 'volumeFrame').length;
      let revisitOps = -1;
      for (const s of spots as {
        volume: number;
        world: [number, number, number];
        through?: number[];
      }[]) {
        if (s.through !== undefined) {
          for (const k of s.through) {
            engine.updateLayer(layer.id, { volumeIndex: k });
            await engine.whenSettled();
          }
          revisitOps = frameOps();
        }
        if (s.volume !== shown) {
          const t = performance.now();
          engine.updateLayer(layer.id, { volumeIndex: s.volume });
          await engine.whenSettled();
          stepMs.push(performance.now() - t);
          stats[s.volume] = engine.layerStats(layer.id) ?? null;
          shown = s.volume;
        }
        engine.setCursor(s.world);
        engine.setView('axial', {
          camera: {
            center: [flip * (s.world[0] - anchor[0]!), s.world[1] - anchor[1]!],
            mmPerPx: mmPerPx as number,
          },
        });
        await engine.whenSettled();
        engine.renderNow();
        const px = new Uint8Array(4);
        const [w, h] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
        gl.readPixels(w / 2, h / 2 - 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        const row = engine.probe(s.world).rows[0];
        out.push({ px: [...px], probe: typeof row?.value === 'number' ? row.value : null });
      }
      const live = engine.scene.datasets.get(ds.id) as { framed?: boolean; nvols?: number };
      return {
        revisitOps: frameOps() - revisitOps,
        order,
        openMs,
        stepMs,
        stats,
        out,
        framed: live.framed ?? false,
        nvols: live.nvols ?? 0,
        errors: window.__tvxErrors ?? [],
      };
    },
    [LARGE, MM_PER_PX, spots, LO, HI, order] as const
  );

  console.log(
    `[dwi-large] open ${(got.openMs / 1000).toFixed(1)} s; first step per volume ` +
      got.stepMs.map((ms) => `${ms.toFixed(0)} ms`).join(', ')
  );
  expect(errors).toEqual([]);
  expect(got.errors).toEqual([]);
  expect(got.framed, 'a series over 2 GiB is read one volume at a time').toBe(true);
  expect(got.nvols).toBe(REF.shape[3]);
  expect(got.revisitOps, 'a dropped frame is read again').toBe(1);
  let n = 0;
  for (const k of order) {
    const ref = REF.volumes[k]!;
    const s = got.stats[Number(k)];
    // `Stats.min`/`max` are f32 (§4.2): equal to nibabel's to f32 precision.
    expect(s?.min, `volume ${k} min`).toBeCloseTo(ref.min, 3);
    expect(s?.max, `volume ${k} max`).toBeCloseTo(ref.max, 2);
    expect(s?.mean, `volume ${k} mean`).toBeCloseTo(ref.mean, 3);
    for (const v of ref.voxels) {
      const { px, probe } = got.out[n]!;
      const at = `volume ${k} voxel ${v.ijk.join(',')}`;
      expect(probe, `${at}: probe`).toBeCloseTo(v.value, 4);
      for (let c = 0; c < 3; c += 1) {
        expect(
          Math.abs(px[c]! - grayFor(v.value, LO, HI)),
          `${at}: pixel ${px.join(',')}`
        ).toBeLessThanOrEqual(3);
      }
      n += 1;
    }
  }
});
