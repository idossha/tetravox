/**
 * §7.5's 3D click → cursor, and the 3D cursor marker that follows it (2026-12-11).
 *
 * The maintainer's two asks: "click on the 3D viewer and it locks the slices into the clicked
 * position", and a crosshair "locked between the slices and the 3D render". Every number here is
 * derived from the fixture and the camera, never from a previous run:
 *
 * * **The fixture** is a 48³ float32 volume on an identity sform whose sample is the distance to its
 *   centre `c = (23.5, 23.5, 23.5)`, with the volume layer's own 3D surface (`iso3d`) at `R = 12` —
 *   a sphere of radius 12 mm about `c`.
 * * **The camera** is the `S` preset (eye on +z, screen-right +x, screen-up +y; `presetRotation`'s
 *   table) and orthographic, so a pane pixel `(u, v)` px from the pane centre is the ray
 *   `x = c.x + u·m`, `y = c.y + v·m` with `m = 2·tan(fov/2)·distance / paneHeight` mm per px, and
 *   the first surface along it is at `z = c.z + sqrt(R² − ρ²)`.
 * * **The marker colour** is `srcAlpha` blending of the theme's crosshair `[1, 0.85, 0.2, 0.9]`
 *   over the pixel the frame drew without it: `round(255·(0.9·c + 0.1·under/255))`.
 *
 * Tolerances: the surface is a marching-cubes lattice, so the hit's depth is within half a voxel
 * (0.5 mm) of the analytic sphere; the in-plane position is an unprojected pixel centre and is
 * exact to float precision.
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

/** 2×2: the 3D pane is the bottom-right quadrant, top-left origin. */
const PANE3D = { x: 384, y: 384, size: 384 };
const C = 23.5;
const R = 12;
const CROSSHAIR = [1, 0.85, 0.2, 0.9] as const;

type Vec3 = [number, number, number];

async function openSphere(page: Page): Promise<{ errors: string[]; mmPerPx: number }> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/test/pages/scene.html');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
  const mmPerPx = await page.evaluate(
    async ({ r, pane }) => {
      const engine = window.__tvxEngine!;
      const n = 48;
      const buf = new ArrayBuffer(352 + n * n * n * 4);
      const dv = new DataView(buf);
      dv.setInt32(0, 348, true);
      dv.setInt16(40, 3, true);
      for (let a = 0; a < 3; a += 1) dv.setInt16(42 + a * 2, n, true);
      dv.setInt16(70, 16, true);
      dv.setInt16(72, 32, true);
      for (let i = 0; i < 8; i += 1) dv.setFloat32(76 + i * 4, 1, true);
      dv.setFloat32(108, 352, true);
      dv.setFloat32(112, 1, true);
      dv.setInt16(254, 1, true);
      dv.setFloat32(280, 1, true);
      dv.setFloat32(300, 1, true);
      dv.setFloat32(320, 1, true);
      for (const [i, ch] of [...'n+1'].entries()) dv.setUint8(344 + i, ch.charCodeAt(0));
      const data = new Float32Array(buf, 352);
      const c = (n - 1) / 2;
      for (let k = 0; k < n; k += 1)
        for (let j = 0; j < n; j += 1)
          for (let i = 0; i < n; i += 1)
            data[i + n * (j + n * k)] = Math.hypot(i - c, j - c, k - c);
      const ds = await engine.addDataset({ kind: 'bytes', name: 'sphere.nii', bytes: buf });
      const layer = engine.addLayer({ datasetId: ds.id, kind: 'volume' });
      engine.updateLayer(layer.id, {
        showIn3D: false,
        iso3d: {
          enabled: true,
          iso: r,
          color: [0.6, 0.3, 0.1, 1],
          opacity: 1,
          smooth: true,
          faceMode: 'both',
        },
      });
      engine.setLayout({ kind: '2x2', cells: ['axial', 'coronal', 'sagittal', 'view3d'] });
      engine.setAnnotations({ crosshair: true, orientationLabels: false, cornerInfo: false });
      engine.resetView('view3d');
      engine.cameraPreset('view3d', 'S');
      const cam = engine.scene.view3d.camera;
      engine.setView('view3d', { camera: { ...cam, orthographic: true } });
      await engine.whenSettled();
      engine.renderNow();
      const after = engine.scene.view3d.camera;
      return (2 * Math.tan((after.fovYDeg * Math.PI) / 180 / 2) * after.distance) / pane;
    },
    { r: R, pane: PANE3D.size }
  );
  return { errors, mmPerPx };
}

async function state(
  page: Page
): Promise<{ cursor: Vec3; value: number | null; errors: string[] }> {
  return await page.evaluate(async () => {
    const engine = window.__tvxEngine!;
    await engine.whenSettled();
    engine.renderNow();
    const value = engine.probe(engine.scene.cursor).rows[0]?.value;
    return {
      cursor: [...engine.scene.cursor] as Vec3,
      value: typeof value === 'number' ? value : null,
      errors: window.__tvxErrors ?? [],
    };
  });
}

/** RGBA at canvas pixels (top-left origin), read in the same task as a render. */
async function pixels(page: Page, pts: [number, number][]): Promise<number[][]> {
  return await page.evaluate((list) => {
    window.__tvxRender?.();
    const gl = (document.querySelector('#gl') as HTMLCanvasElement).getContext('webgl2')!;
    const px = new Uint8Array(4);
    return list.map(([x, y]) => {
      gl.readPixels(x, 768 - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return [...px];
    });
  }, pts);
}

/** The marker over `under`, as `srcAlpha` blending computes it. */
function blended(under: number[]): number[] {
  const a = CROSSHAIR[3];
  return [0, 1, 2].map((i) => Math.round(255 * (a * CROSSHAIR[i]! + (1 - a) * (under[i]! / 255))));
}

test('@angle a click on the 3D surface puts the cursor on that surface point, and the slices cut there', async ({
  page,
}) => {
  const { errors, mmPerPx } = await openSphere(page);
  const before = await state(page);
  // 30 px right of and 20 px above the 3D pane's centre.
  const click = { x: PANE3D.x + PANE3D.size / 2 + 30, y: PANE3D.y + PANE3D.size / 2 - 20 };
  await page.mouse.click(click.x, click.y);
  const after = await state(page);

  expect(errors).toEqual([]);
  expect(after.errors).toEqual([]);
  expect(after.cursor).not.toEqual(before.cursor);
  // The pick unprojects the pixel centre: (x + 0.5) against a centre on the pixel boundary.
  const u = 30.5 * mmPerPx;
  const v = 20.5 * mmPerPx;
  const depth = Math.sqrt(R * R - u * u - v * v);
  const want: Vec3 = [C + u, C + v, C + depth];
  expect(Math.abs(after.cursor[0] - want[0]), 'x: the pixel the click addressed').toBeLessThan(
    0.01
  );
  expect(Math.abs(after.cursor[1] - want[1]), 'y: the pixel the click addressed').toBeLessThan(
    0.01
  );
  expect(Math.abs(after.cursor[2] - want[2]), 'z: the near side of the sphere').toBeLessThanOrEqual(
    0.5
  );
  // The three slice panes re-cut through the cursor, and the volume there is the surface's level:
  // the sample under every crosshair is the distance to the centre, R.
  expect(after.value).not.toBeNull();
  expect(Math.abs(after.value! - R)).toBeLessThanOrEqual(0.5);
});

test('@angle the 3D marker sits on the clicked point and follows the slice cursor', async ({
  page,
}) => {
  const { errors } = await openSphere(page);
  const click = { x: PANE3D.x + PANE3D.size / 2 + 30, y: PANE3D.y + PANE3D.size / 2 - 20 };
  await page.mouse.click(click.x, click.y);
  await state(page);

  // The marker is the 2D crosshair's two rules through the projected point (2026-12-12): the
  // horizontal one 8 px right of the click, over the surface, and again 10 px from the pane's
  // left edge, over the background. A rule is 1 px thick and the projected point sits on a pixel
  // boundary, so the row is one of the three nearest.
  const column = [-1, 0, 1].map((d) => [click.x + 8, click.y + d] as [number, number]);
  const edge = [-1, 0, 1].map((d) => [PANE3D.x + 10, click.y + d] as [number, number]);
  const down = [-1, 0, 1].map(
    (d) => [click.x + d, PANE3D.y + PANE3D.size - 10] as [number, number]
  );
  const ruleWith = await pixels(page, [...edge, ...down]);
  const withMarker = await pixels(page, column);
  await page.evaluate(() => window.__tvxEngine!.setAnnotations({ crosshair: false }));
  const without = await pixels(page, column);
  const ruleWithout = await pixels(page, [...edge, ...down]);
  await page.evaluate(() => window.__tvxEngine!.setAnnotations({ crosshair: true }));
  const matches = (got: number[][], under: number[][]) =>
    got.filter((px, i) => blended(under[i]!).every((c, k) => Math.abs((px[k] ?? 0) - c) <= 2))
      .length;
  expect(
    matches(withMarker, without),
    `marker at ${click.x + 8},${click.y}±1`
  ).toBeGreaterThanOrEqual(1);
  expect(matches(ruleWith.slice(0, 3), ruleWithout.slice(0, 3)), 'the rule spans the pane').toBe(1);
  expect(matches(ruleWith.slice(3), ruleWithout.slice(3)), 'so does the vertical one').toBe(1);

  // A cursor set from a 2D pane (here: the API those panes call) moves the 3D marker with it. The
  // sphere's centre is the camera target, so it projects to the pane centre.
  await page.evaluate((c) => window.__tvxEngine!.setCursor([c, c, c]), C);
  const centre = { x: PANE3D.x + PANE3D.size / 2, y: PANE3D.y + PANE3D.size / 2 };
  const moved = [-1, 0, 1].map((d) => [centre.x + 8, centre.y + d] as [number, number]);
  const markerAt = await pixels(page, moved);
  await page.evaluate(() => window.__tvxEngine!.setAnnotations({ crosshair: false }));
  const plain = await pixels(page, moved);
  const followed = markerAt.filter((px, i) =>
    blended(plain[i]!).every((c, k) => Math.abs((px[k] ?? 0) - c) <= 2)
  );
  expect(followed.length, 'the marker moved to the new cursor').toBeGreaterThanOrEqual(1);
  // …and left the old place.
  const old = await pixels(page, column);
  expect(old).toEqual(without);
  expect(errors).toEqual([]);
});

test('a drag that orbits, or a click on nothing, leaves the cursor where it was', async ({
  page,
}) => {
  const { errors } = await openSphere(page);
  const before = await state(page);
  const centre = { x: PANE3D.x + PANE3D.size / 2, y: PANE3D.y + PANE3D.size / 2 };
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.down();
  await page.mouse.move(centre.x + 40, centre.y + 10, { steps: 5 });
  await page.mouse.up();
  const dragged = await state(page);
  expect(dragged.cursor, 'an orbit is not a click').toEqual(before.cursor);
  // A corner of the 3D pane: background, nothing to pick.
  await page.mouse.click(PANE3D.x + 10, PANE3D.y + 10);
  const missed = await state(page);
  expect(missed.cursor, 'a click on nothing places nothing').toEqual(before.cursor);
  expect(errors).toEqual([]);
  expect(missed.errors).toEqual([]);
});

/** The crosshair's row and column in one slice pane, found by colour along a column and a row. */
async function crosshairIn(
  page: Page,
  o: { x: number; y: number }
): Promise<{ ys: number[]; xs: number[] }> {
  const yellow = (p: number[]) => (p[0] ?? 0) > 170 && (p[1] ?? 0) > 130 && (p[2] ?? 0) < 110;
  const col = await pixels(
    page,
    Array.from({ length: 384 }, (_, y) => [o.x + 20, o.y + y] as [number, number])
  );
  const row = await pixels(
    page,
    Array.from({ length: 384 }, (_, x) => [o.x + x, o.y + 20] as [number, number])
  );
  return {
    ys: col.flatMap((p, y) => (yellow(p) ? [y] : [])),
    xs: row.flatMap((p, x) => (yellow(p) ? [x] : [])),
  };
}

const PANES = { axial: { x: 0, y: 0 }, coronal: { x: 384, y: 0 }, sagittal: { x: 0, y: 384 } };
const CLICK = { x: PANE3D.x + PANE3D.size / 2 + 30, y: PANE3D.y + PANE3D.size / 2 - 20 };
const mean = (a: number[]) => a.reduce((t, v) => t + v, 0) / a.length;
const cameras = async (page: Page) =>
  await page.evaluate(() =>
    window.__tvxEngine!.scene.slices.map((s) => ({ id: s.id, ...s.camera }))
  );

/**
 * A 3D click pans a slice pane only when the new cursor would be out of its frame (2026-12-12,
 * correcting the same day's "always centre"). Here the point is in frame in every pane at the default
 * fit, so no camera moves. The axial pane's crosshair is then where the unchanged camera puts the
 * cursor: right = +x, up = +y about the bounds centre `C` (the camera's `center` is a pan from it),
 * which is off the pane centre, not on it.
 */
test('@angle a 3D click on a point already in frame pans no slice pane', async ({ page }) => {
  const { errors } = await openSphere(page);
  const before = await cameras(page);
  await page.mouse.click(CLICK.x, CLICK.y);
  const { cursor } = await state(page);
  expect(await cameras(page), 'no slice camera moved').toEqual(before);

  const axial = before.find((c) => c.id === 'axial')!;
  const wantX = 191.5 + (cursor[0] - C - axial.center[0]) / axial.mmPerPx;
  const wantY = 191.5 - (cursor[1] - C - axial.center[1]) / axial.mmPerPx;
  const { ys, xs } = await crosshairIn(page, PANES.axial);
  expect(Math.abs(mean(xs) - wantX), `axial column ${xs}, want ${wantX}`).toBeLessThanOrEqual(1);
  expect(Math.abs(mean(ys) - wantY), `axial row ${ys}, want ${wantY}`).toBeLessThanOrEqual(1);
  expect(Math.abs(wantX - 191.5), 'the point is not at the pane centre').toBeGreaterThan(5);
  expect(errors).toEqual([]);
});

/**
 * …and a pane the point is out of is centred on it, zoom unchanged, while the others stay. The axial
 * pane is panned and zoomed so the clicked point is off-pane; coronal and sagittal are zoomed to the
 * same 0.35 mm/px with no pan, where it stays in frame. A click in a 2D pane afterwards still moves
 * the crosshair and not the image (R3).
 */
test('@angle a 3D click centres only the slice panes the point is out of, zoom unchanged', async ({
  page,
}) => {
  const { errors } = await openSphere(page);
  await page.evaluate(() => {
    const engine = window.__tvxEngine!;
    for (const s of engine.scene.slices)
      engine.setView(s.id, {
        camera: { center: s.id === 'axial' ? [80, -70] : [0, 0], mmPerPx: 0.35 },
      });
  });
  const before = await cameras(page);
  await page.mouse.click(CLICK.x, CLICK.y);
  await state(page);
  const after = await cameras(page);

  // The pane centre is the boundary between pixels 191 and 192 (top-left, 384 px).
  const { ys, xs } = await crosshairIn(page, PANES.axial);
  expect(ys.length, 'axial: horizontal rule found').toBeGreaterThan(0);
  expect(xs.length, 'axial: vertical rule found').toBeGreaterThan(0);
  expect(Math.abs(mean(ys) - 191.5), `axial: crosshair row ${ys}`).toBeLessThanOrEqual(1);
  expect(Math.abs(mean(xs) - 191.5), `axial: crosshair column ${xs}`).toBeLessThanOrEqual(1);
  for (const c of after) expect(c.mmPerPx, `${c.id}: zoom unchanged`).toBe(0.35);
  for (const id of ['coronal', 'sagittal'])
    expect(
      after.find((c) => c.id === id),
      `${id}: in frame, not moved`
    ).toEqual(before.find((c) => c.id === id));

  // R3 still holds inside a slice pane: the cursor moves, the pan does not.
  await page.mouse.click(PANES.axial.x + 100, PANES.axial.y + 120);
  expect(await cameras(page)).toEqual(after);
  expect(errors).toEqual([]);
});
