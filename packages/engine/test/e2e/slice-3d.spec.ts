/**
 * §7.3's `showIn3D` planes, and §11's **Overlay compositing in 3D** property on a synthetic scene.
 *
 * Phase 1 drew volumes in 2D panes only; §7.2 pass 1 also draws, in a **3D** pane, "the plane of
 * each `SliceView` whose owning volume layer has `showIn3D`". Two things have to be true there and
 * are asserted here over **every pixel of the pane**, never on a sample grid:
 *
 * 1. **The planes appear, and only when asked.** Toggling `showIn3D` is the whole difference between
 *    an empty 3D pane and a populated one.
 * 2. **Two layers on one plane composite exactly as they do in 2D.** §7.3's rule is shared plane
 *    geometry plus `invariant gl_Position` ⇒ bit-identical depth ⇒ `LEQUAL` passes for every layer of
 *    that plane. §11 states the consequence as an *independence* property: at opacity 1 the composite
 *    must not move by one byte when the layer underneath it is hidden or re-windowed, while each of
 *    those visibly changes the base on its own. One z-fought pixel anywhere breaks it, and no
 *    tolerance can hide it.
 *
 * The real-data half of the same named test — `Thalamus_TI_subject_TI_max.nii.gz` over `T1.nii.gz`,
 * with the golden — is `slice-realdata.spec.ts`. This file is its synthetic twin and runs in CI,
 * where `TETRAVOX_TESTDATA` is deliberately unset.
 *
 * There is deliberately **no full-plane depth prepass** (§7.3): the planes are one draw per (layer,
 * plane) and nothing else, so a 3D pane's depth buffer is written only where a volume layer actually
 * paints and a mesh behind the plane stays visible through the gap.
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../../..', import.meta.url));
const fixture = (name: string): string => `/@fs${REPO}testdata/${name}`;

/** Not a label volume (§6.1: min is −11700), so it takes the colormap-and-blend path §11 names. */
const VOL = 'vol_i16.nii.gz';
const PANE = 768;

async function open3d(page: Page): Promise<void> {
  await page.goto('/test/pages/scene.html');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
}

test('showIn3D: the planes appear in the 3D pane only when the layer asks for them', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await open3d(page);

  const r = await page.evaluate(
    async ([url, pane]) => {
      const engine = window.__tvxEngine!;
      const P = pane as number;
      const gl = document.querySelector('canvas')!.getContext('webgl2')!;
      const grab = (): Uint8Array => {
        engine.renderNow();
        const px = new Uint8Array(P * P * 4);
        gl.readPixels(0, 0, P, P, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return px;
      };
      const ds = await engine.addDataset({ kind: 'path', path: url as string });
      const layer = engine.addLayer({ datasetId: ds.id, kind: 'volume' });
      engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
      engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
      engine.resetView('view3d');
      await engine.whenSettled();
      const off = grab();
      engine.updateLayer(layer.id, { showIn3D: true });
      await engine.whenSettled();
      const on = grab();

      // The `showIn3D: false` frame **is** the chrome frame — §8's RAD/NEU badge is not optional,
      // so it is in both. Its pixels name themselves and are excluded from every count below.
      const bg = engine.scene.background.map((c) => Math.round(c * 255));
      const isChrome = new Uint8Array(P * P);
      let paintedOff = 0;
      let paintedOn = 0;
      let changed = 0;
      for (let i = 0; i < P * P; i += 1) {
        const a = [off[i * 4] ?? 0, off[i * 4 + 1] ?? 0, off[i * 4 + 2] ?? 0];
        const b = [on[i * 4] ?? 0, on[i * 4 + 1] ?? 0, on[i * 4 + 2] ?? 0];
        if (!(a[0] === bg[0] && a[1] === bg[1] && a[2] === bg[2])) {
          isChrome[i] = 1;
          paintedOff += 1;
          continue;
        }
        if (!(b[0] === bg[0] && b[1] === bg[1] && b[2] === bg[2])) paintedOn += 1;
        if (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2]) changed += 1;
      }
      // Every pixel the planes paint is a grey from the `gray` LUT (r == g == b), because the
      // fixture is a scalar volume under the default colormap. A stray colour would mean the label
      // branch or an uninitialised palette reached a 3D draw.
      let nonGrey = 0;
      for (let i = 0; i < P * P; i += 1) {
        if (isChrome[i] === 1) continue;
        const r0 = on[i * 4] ?? 0;
        const g0 = on[i * 4 + 1] ?? 0;
        const b0 = on[i * 4 + 2] ?? 0;
        if (r0 === bg[0] && g0 === bg[1] && b0 === bg[2]) continue;
        if (r0 !== g0 || g0 !== b0) nonGrey += 1;
      }
      return { paintedOff, paintedOn, changed, nonGrey, errors: window.__tvxErrors ?? [] };
    },
    [fixture(VOL), PANE] as const
  );

  expect(pageErrors).toEqual([]);
  expect(r.errors).toEqual([]);
  // Chrome is off and the badge is the only thing left, so "nothing drawn" is a small number.
  expect(r.paintedOff, '§8’s badge is the only thing an empty 3D pane draws').toBeLessThan(
    PANE * PANE * 0.01
  );
  expect(r.paintedOn, 'the three planes must cover a real part of the pane').toBeGreaterThan(
    PANE * PANE * 0.02
  );
  expect(r.changed).toBeGreaterThan(0);
  expect(r.nonGrey, 'a scalar layer painted a non-grey pixel in 3D').toBe(0);
});

test('overlay compositing in 3D: independence over every pixel at opacity 1 (§11)', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await open3d(page);

  const r = await page.evaluate(
    async ([url, pane]) => {
      const engine = window.__tvxEngine!;
      const P = pane as number;
      const gl = document.querySelector('canvas')!.getContext('webgl2')!;
      const grab = (): Uint8Array => {
        engine.renderNow();
        const px = new Uint8Array(P * P * 4);
        gl.readPixels(0, 0, P, P, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return px;
      };
      const diff = (a: Uint8Array, b: Uint8Array): number => {
        let d = 0;
        for (let i = 0; i < a.length; i += 4) {
          if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) d += 1;
        }
        return d;
      };

      // The same file twice: two datasets, two layers, one footprint. Whether the top layer's
      // pixels depend on the bottom one is exactly what §11's exact-100 % clause asks.
      const base = await engine.addDataset({ kind: 'path', path: url as string });
      const baseLayer = engine.addLayer({ datasetId: base.id, kind: 'volume' });
      engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
      engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
      engine.updateLayer(baseLayer.id, { showIn3D: true });
      engine.resetView('view3d');
      await engine.whenSettled();
      const baseOnly = grab();

      const scale0 = (
        engine.scene.layers[0] as { scale: { kind: 'linear'; lo: number; hi: number } }
      ).scale;
      const scale1 = {
        kind: 'linear' as const,
        lo: scale0.lo,
        hi: scale0.lo + (scale0.hi - scale0.lo) * 3,
      };
      engine.updateLayer(baseLayer.id, { scale: scale1 });
      await engine.whenSettled();
      const baseRewindowed = grab();
      engine.updateLayer(baseLayer.id, { scale: scale0 });
      await engine.whenSettled();

      const over = await engine.addDataset({ kind: 'path', path: url as string });
      const overLayer = engine.addLayer({ datasetId: over.id, kind: 'volume' });
      engine.updateLayer(overLayer.id, { showIn3D: true, opacity: 1, colormap: 'viridis' });
      await engine.whenSettled();
      const composited = grab();

      engine.updateLayer(baseLayer.id, { scale: scale1 });
      await engine.whenSettled();
      const compositedRewindowed = grab();
      engine.updateLayer(baseLayer.id, { scale: scale0, visible: false });
      await engine.whenSettled();
      const compositedNoBase = grab();

      const bg = engine.scene.background.map((c) => Math.round(c * 255));
      let footprint = 0;
      for (let i = 0; i < composited.length; i += 4) {
        if (composited[i] !== bg[0] || composited[i + 1] !== bg[1] || composited[i + 2] !== bg[2]) {
          footprint += 1;
        }
      }

      return {
        pixels: P * P,
        footprint,
        controlRewindow: diff(baseOnly, baseRewindowed),
        controlOverlayCovers: diff(baseOnly, composited),
        leakRewindow: diff(composited, compositedRewindowed),
        leakHidden: diff(composited, compositedNoBase),
        errors: window.__tvxErrors ?? [],
      };
    },
    [fixture(VOL), PANE] as const
  );

  expect(pageErrors).toEqual([]);
  expect(r.errors).toEqual([]);
  // The controls: both perturbations of the base really do change what is on screen…
  expect(r.controlRewindow, 're-windowing the base must visibly change it').toBeGreaterThan(
    r.pixels * 0.005
  );
  expect(r.controlOverlayCovers, 'the overlay must change a real part of the view').toBeGreaterThan(
    r.pixels * 0.005
  );
  expect(r.footprint, 'the planes must cover a real part of the pane').toBeGreaterThan(
    r.pixels * 0.02
  );
  // …and yet the composite does not move by a single pixel. That is the exact-100 % footprint,
  // under `depthFunc(LEQUAL)` with `depthMask(true)` on shared plane geometry.
  expect(r.leakRewindow, 'a base re-window must not reach through an opaque overlay in 3D').toBe(0);
  expect(r.leakHidden, 'nor must hiding the base entirely').toBe(0);
});

/**
 * §4.5's `View3D.slicePlanes` (2026-12-21). Seen along an axis by an orthographic camera, the plane
 * facing it covers the box's cross-section, `width × height` mm at `P / (2 · distance · tan(fov / 2))`
 * pixels per mm, and the two edge-on planes cover next to nothing. The box is `vol_bgfill`'s own, from
 * `testdata/manifest.json` (nibabel). So a wrong plane drawn, or a chosen one left out, is a wrong area.
 */
test('slicePlanes: the 3D pane draws the chosen planes, picks no other, and a scene keeps the choice', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const name = 'vol_bgfill.nii.gz';
  const manifest = JSON.parse(readFileSync(`${REPO}testdata/manifest.json`, 'utf8')) as {
    volumes: Record<string, { dims: number[]; affine: number[][] }>;
  };
  const { dims, affine } = manifest.volumes[name]!;
  const mm = dims.map((d, k) => d * Math.abs(affine[k]![k]!));
  await open3d(page);
  const r = await page.evaluate(
    async ([url, pane]) => {
      const engine = window.__tvxEngine!;
      const P = pane as number;
      const gl = document.querySelector('canvas')!.getContext('webgl2')!;
      const grab = (): Uint8Array => {
        engine.renderNow();
        const px = new Uint8Array(P * P * 4);
        gl.readPixels(0, 0, P, P, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return px;
      };
      const ds = await engine.addDataset({ kind: 'path', path: url as string });
      const layer = engine.addLayer({
        datasetId: ds.id,
        kind: 'volume',
        clearBackground: { enabled: false },
      });
      engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
      engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
      engine.resetView('view3d');
      const off = grab();
      const area = (): number => {
        const on = grab();
        let n = 0;
        for (let i = 0; i < on.length; i += 4)
          if (on[i] !== off[i] || on[i + 1] !== off[i + 1] || on[i + 2] !== off[i + 2]) n += 1;
        return n;
      };
      const look = (from: 'A' | 'S'): number => {
        engine.cameraPreset('view3d', from);
        const { camera } = engine.scene.view3d;
        engine.setView('view3d', { camera: { ...camera, orthographic: true } });
        return P / (2 * camera.distance * Math.tan((camera.fovYDeg * Math.PI) / 360));
      };
      engine.updateLayer(layer.id, { showIn3D: true });
      const pxPerMm = look('S');
      await engine.whenSettled();
      const out: Record<string, number> = {};
      const hit: Record<string, number | null> = {};
      for (const planes of [undefined, ['axial'], ['coronal', 'sagittal'], [], ['nothing']]) {
        engine.setView('view3d', { slicePlanes: planes });
        const key = planes === undefined ? 'absent' : planes.join('+');
        out[`S ${key}`] = area();
        // Off centre, where no edge-on plane is.
        hit[key] = engine.pick('view3d', P / 2 + pxPerMm, P / 2 + pxPerMm)?.elementId ?? null;
      }
      look('A');
      engine.setView('view3d', { slicePlanes: ['axial'] });
      out['A axial'] = area();
      engine.setView('view3d', { slicePlanes: ['coronal'] });
      out['A coronal'] = area();

      const spec = JSON.parse(JSON.stringify(engine.serialize())) as ReturnType<
        typeof engine.serialize
      >;
      engine.setView('view3d', { slicePlanes: undefined });
      await engine.load(spec, () => url as string);
      return { out, hit, pxPerMm, kept: engine.scene.view3d.slicePlanes };
    },
    [fixture(name), PANE] as const
  );

  const face = (w: number, h: number): number => w * h * r.pxPerMm ** 2;
  // One pixel of rounding around the outline, and one of thickness for an edge-on plane.
  const edge = 4 * Math.max(...mm) * r.pxPerMm;
  const axial = face(mm[0]!, mm[1]!);
  const coronal = face(mm[0]!, mm[2]!);
  expect(edge, 'the faces must be far larger than the tolerance').toBeLessThan(axial / 10);
  expect(Math.abs(r.out['S absent']! - axial)).toBeLessThan(edge);
  expect(Math.abs(r.out['S axial']! - axial)).toBeLessThan(edge);
  expect(r.out['S coronal+sagittal']).toBeLessThan(edge);
  expect(r.out['S ']).toBe(0);
  expect(r.out['S nothing']).toBe(0);
  expect(r.out['A axial']).toBeLessThan(edge);
  expect(Math.abs(r.out['A coronal']! - coronal)).toBeLessThan(edge);
  expect(r.hit['absent']).not.toBeNull();
  expect(r.hit['axial']).not.toBeNull();
  expect(r.hit['coronal+sagittal']).toBeNull();
  expect(r.kept).toEqual(['coronal']);
});

test('conventionBadge: off draws nothing in its corner, and a screenshot has it anyway', async ({
  page,
}) => {
  await open3d(page);
  const r = await page.evaluate(async (url) => {
    const engine = window.__tvxEngine!;
    await engine.addDataset({ kind: 'path', path: url });
    engine.setLayout({ kind: '1x1', cells: ['axial'] });
    engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
    const bg = engine.scene.background.map((c) => Math.round(c * 255)).slice(0, 3);
    const gl = document.querySelector('canvas')!.getContext('webgl2')!;
    // No layer: whatever is not background is the badge.
    const drawn = (px: Uint8Array | Uint8ClampedArray): number => {
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (bg.some((c, k) => px[i + k] !== c)) n += 1;
      return n;
    };
    const screen = (): number => {
      engine.renderNow();
      const { width: w, height: h } = gl.canvas;
      const px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return drawn(px);
    };
    const on = screen();
    engine.setAnnotations({ conventionBadge: false });
    const off = screen();
    const blob = await engine.screenshot({
      target: 'grid',
      width: 768,
      background: 'scene',
      autoTrim: false,
      include: {
        colorbar: false,
        orientationLabels: false,
        crosshair: false,
        cornerInfo: false,
        scaleBar: false,
        orientationCube: false,
      },
    });
    const bmp = await createImageBitmap(blob);
    const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    return { on, off, shot: drawn(ctx.getImageData(0, 0, bmp.width, bmp.height).data) };
  }, fixture(VOL));
  expect(r.on).toBeGreaterThan(20);
  expect(r.off).toBe(0);
  expect(r.shot).toBeGreaterThan(20);
});
