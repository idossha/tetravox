/**
 * `testdata/dwi/` through the whole load path — Chromium's `DecompressionStream`, the worker's size
 * limit, `tvx-nifti` and the GPU (§3, §5, §6.1, §9.2).
 *
 * For every file that must open, the pixel under the cursor is `LUT(value)` with the value nibabel
 * read at the marker voxel, and the cursor sits at that voxel's world position *as nibabel computes
 * it* — so a wrong affine, a wrong data offset or a wrong frame all paint the wrong grey. The probe
 * reads the retained typed array, a different path from the texture the fragment sampled. For every
 * file that must be refused, the rejection carries the words its manifest entry requires: in the
 * worker (`worker_error`) where the browser refuses it before Rust sees a byte, in Rust otherwise.
 */

import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../../..', import.meta.url));
/**
 * The file's exact bytes, to open as a `File` — the drop path, and the same bytes the app's
 * `tetravox://` protocol serves. Not a dev-server URL: Vite answers `.gz` with
 * `content-encoding: gzip`, so the network stack would inflate (only the first member of) the file
 * before the worker's own reader ever saw it.
 */
const fixture = (name: string): { name: string; bytes: number[] } => ({
  name,
  bytes: [...readFileSync(`${REPO}testdata/dwi/${name}`)],
});

interface Spot {
  voxel: number[];
  volume: number;
  physical: number;
  world: [number, number, number];
}
interface Case {
  why: string;
  open?: boolean;
  scalar?: boolean;
  nvols?: number;
  spotValues?: Spot[];
  error?: { kind: string; contains: string[] };
  worker_error?: { contains: string[] };
}
const CASES = (
  JSON.parse(readFileSync(`${REPO}testdata/dwi/manifest.json`, 'utf8')) as {
    cases: Record<string, Case>;
  }
).cases;

const MM_PER_PX = 0.02;

/** §7.3's `gray` LUT under `{kind:'linear', lo, hi}`: 256 texels baked at their centres, `NEAREST`. */
function grayFor(v: number, lo: number, hi: number): number {
  const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
  const i = Math.min(255, Math.floor(t * 256));
  return Math.round((255 * (i + 0.5)) / 256);
}

for (const [name, rec] of Object.entries(CASES).filter(([, r]) => r.open)) {
  test(`opens ${name} where nibabel puts it: ${rec.why}`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/test/pages/scene.html');
    await page.waitForFunction(() => window.__tvxEngine !== undefined);

    const spots = rec.spotValues!;
    const values = spots.map((s) => s.physical);
    const lo = Math.min(...values) - 1;
    const hi = Math.max(...values) + 1;

    const got = await page.evaluate(
      async ([src, mmPerPx, spots, lo, hi]) => {
        const engine = window.__tvxEngine!;
        const gl = document.querySelector('canvas')!.getContext('webgl2')!;
        const { name, bytes } = src as { name: string; bytes: number[] };
        const file = new File([new Uint8Array(bytes)], name);
        const ds = await engine.addDataset({ kind: 'file', file });
        const layer = engine.addLayer({ datasetId: ds.id, kind: 'volume' });
        engine.setLayout({ kind: '1x1', cells: ['axial'] });
        engine.setView('axial', { camera: { center: [0, 0], mmPerPx: mmPerPx as number } });
        engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
        engine.updateLayer(layer.id, {
          interpolation: 'nearest',
          colormap: 'gray',
          scale: { kind: 'linear', lo: lo as number, hi: hi as number },
        });
        // `camera.center` is measured from the scene bounds centre (R3), with the axial pane's
        // `right` = +X (−X radiological) and `up` = +Y (§3): pan so the cursor is the centre pixel.
        const b = engine.scene.datasets.get(ds.id)!.bounds;
        const anchor = [0, 1].map((k) => (b.min[k]! + b.max[k]!) / 2);
        const flip = engine.scene.radiological ? -1 : 1;
        const out: { px: number[]; probe: number | null }[] = [];
        for (const s of spots as { volume: number; world: [number, number, number] }[]) {
          engine.updateLayer(layer.id, { volumeIndex: s.volume });
          engine.setCursor(s.world);
          engine.setView('axial', {
            camera: {
              center: [flip * (s.world[0] - anchor[0]!), s.world[1] - anchor[1]!],
              mmPerPx: mmPerPx as number,
            },
          });
          await engine.whenSettled();
          engine.renderNow();
          // The pane's centre pixel is the cursor's own projection (`camera.center` is [0, 0]).
          const px = new Uint8Array(4);
          const [w, h] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
          gl.readPixels(w / 2, h / 2 - 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          const row = engine.probe(s.world).rows[0];
          out.push({ px: [...px], probe: typeof row?.value === 'number' ? row.value : null });
        }
        const live = engine.scene.layers.find((l) => l.id === layer.id) as
          { clearBackground?: { enabled: boolean; value?: number } } | undefined;
        return {
          clear: live?.clearBackground ?? null,
          background: engine.scene.background.map((c) => Math.round(c * 255)),
          nvols: 'nvols' in ds ? ds.nvols : 0,
          isLabel: 'isLabel' in ds ? ds.isLabel : undefined,
          out,
          errors: window.__tvxErrors ?? [],
        };
      },
      [fixture(name), MM_PER_PX, spots, lo, hi] as const
    );

    expect(errors).toEqual([]);
    expect(got.errors).toEqual([]);
    expect(got.nvols).toBe(rec.nvols);
    expect(got.isLabel ?? false, 'a DWI must be drawn as a scalar').toBe(false);
    if (rec.scalar === true) expect(got.clear?.enabled, 'a masked DWI clears its zeros').toBe(true);
    spots.forEach((s, n) => {
      const { px, probe } = got.out[n]!;
      const at = `voxel ${s.voxel.join(',')} volume ${s.volume}`;
      expect(probe, `${at}: probe`).toBeCloseTo(s.physical, 3);
      // A masked DWI's zeros are its low plateau, which "Clear background" (§7.3) leaves to the
      // pane background, as Freeview does; every other value is `LUT(value)`.
      const cleared = got.clear?.enabled === true && s.physical <= (got.clear.value ?? 0);
      const want = (c: number): number =>
        cleared ? got.background[c]! : grayFor(s.physical, lo, hi);
      for (let c = 0; c < 3; c += 1) {
        expect(
          Math.abs((px[c] ?? 0) - want(c)),
          `${at}: channel ${c} expected ${want(c)} for ${s.physical}, got ${px.join(',')}`
        ).toBeLessThanOrEqual(3);
      }
    });
  });
}

const refusals = Object.entries(CASES)
  .filter(([, r]) => r.error !== undefined)
  .map(([name, r]) => [name, r.worker_error?.contains ?? r.error!.contains] as const);
refusals.push(['bad_pair.img', ['holds only the voxels', 'fslchfiletype']]);

test('refuses every bad file with words a user can act on', async ({ page }) => {
  await page.goto('/test/pages/scene.html');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
  for (const [name, needles] of refusals) {
    const message = await page.evaluate(async ({ name, bytes }) => {
      try {
        const file = new File([new Uint8Array(bytes)], name);
        await window.__tvxEngine!.addDataset({ kind: 'file', file });
        return 'opened';
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    }, fixture(name));
    expect(message, `${name} must be refused`).not.toBe('opened');
    for (const needle of needles) expect(message, `${name}`).toContain(needle);
    // Not "unrecognised mesh format": every one of these is routed to the volume reader.
    expect(message, `${name}`).not.toContain('mesh');
  }
});
