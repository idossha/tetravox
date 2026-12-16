/**
 * §7.2's standing solids and the ball's true depth (2026-12-16) — the analytic gate, then goldens.
 *
 * The head is a UV sphere of radius 80 mm about the origin, poles on ±x, served as an OBJ from this
 * file: (0, 80, 0) and (0, 0, 80) are vertices of its equator ring, so the surface normal there is
 * exactly radial. The 3D camera is orthographic with the identity rotation (looking along −z, screen
 * right = +x, up = +y) and `halfH = tan(fov/2)·distance` = 16 mm over the 768 px canvas, so 24 px/mm:
 *
 * * along the axis, a point at (0, 0, 80) faces the camera and its top centre is lit head-on:
 *   `diff = 1`, so the solid's top is `0.82·c + 0.12` (`shaders/solids.ts`) and a ball's centre is `c`;
 * * from the side, a point at (0, 80, 0) stands up the screen on the sphere's silhouette, so its top
 *   is `solidHeight(shape)·R` above the skin's top row, and the skin falls away under its foot.
 *
 * Every expected value below is arithmetic on those numbers, not a previous render.
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { expectGolden, readCanvasPixels, readCanvasRect } from '../helpers/pixels';
import { solidHeight } from '../../src/derived/electrode';
import type { SolidShape } from '../../src/derived/electrode';

const R_HEAD = 80;
const PANE = 768;
const HALF_H = 16;
const PX_PER_MM = PANE / (2 * HALF_H);
const BG = [16, 24, 32] as const;
const SKIN = [0.85, 0.7, 0.6] as const;
/** Every channel a different number, none clipped by `0.82·c + 0.12`. */
const C = [0.2, 0.6, 1.0] as const;
const R = 4;

function sphereObj(nu = 128, nv = 64): string {
  const v: string[] = [];
  for (let j = 0; j <= nv; j += 1) {
    const th = (Math.PI * j) / nv;
    for (let i = 0; i < nu; i += 1) {
      const ph = (2 * Math.PI * i) / nu;
      const p = [Math.cos(th), Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph)];
      v.push(`v ${p.map((x) => (R_HEAD * x).toFixed(6)).join(' ')}`);
    }
  }
  const f: string[] = [];
  for (let j = 0; j < nv; j += 1) {
    for (let i = 0; i < nu; i += 1) {
      const a = j * nu + i + 1;
      const b = j * nu + ((i + 1) % nu) + 1;
      f.push(`f ${a} ${b} ${a + nu}`, `f ${b} ${b + nu} ${a + nu}`);
    }
  }
  return `${v.join('\n')}\n${f.join('\n')}\n`;
}
const OBJ = sphereObj();

type View = 'axis' | 'side' | 'below';
/** `below`: on the far pole with the head hidden, so the camera looks at the solid's base. */
const FOOT: Record<View, [number, number, number]> = {
  axis: [0, 0, R_HEAD],
  side: [0, R_HEAD, 0],
  below: [0, 0, -R_HEAD],
};

/** Canvas pixel of a world (x, y) for a camera aimed at `target`. */
function px(target: readonly number[], x: number, y: number): [number, number] {
  return [
    Math.round(PANE / 2 + (x - (target[0] ?? 0)) * PX_PER_MM - 0.5),
    Math.round(PANE / 2 - (y - (target[1] ?? 0)) * PX_PER_MM - 0.5),
  ];
}

async function scene(
  page: Page,
  shape: string,
  view: View,
  position: number[] = FOOT[view]
): Promise<number[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/head.obj', (route) =>
    route.fulfill({ body: OBJ, contentType: 'text/plain' })
  );
  await page.goto('/test/pages/scene.html?aa=off');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
  const target = view === 'side' ? [0, R_HEAD + 2, 0] : FOOT[view];
  await page.evaluate(
    async ({ shape, foot, target, bg, skin, c, r, halfH, hide }) => {
      const e = window.__tvxEngine!;
      const ds = await e.addDataset({
        kind: 'path',
        path: new URL('/head.obj', location.href).href,
      });
      const mesh = e.addLayer({ kind: 'mesh', datasetId: ds.id });
      e.updateLayer(mesh.id, {
        colorMode: 'solid',
        solidColor: [...skin, 1],
        faceMode: 'both',
        ...(hide ? { visible: false } : {}),
      });
      e.addLayer({
        kind: 'points',
        datasetId: ds.id,
        points: [{ position: foot as [number, number, number], name: 'P' }],
        labelSource: 'names',
        shape: shape as 'disc',
        radiusMm: r,
        color: [...c, 1],
      });
      e.setLayout({ kind: '3d-only', cells: ['view3d'] });
      e.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
      e.setTheme({ background: [bg[0] / 255, bg[1] / 255, bg[2] / 255, 1] });
      const distance = 1000;
      e.setView('view3d', {
        camera: {
          target: target as [number, number, number],
          distance,
          rotation: [0, 0, 0, 1],
          fovYDeg: (2 * Math.atan(halfH / distance) * 180) / Math.PI,
          orthographic: true,
          near: 100,
          far: 2000,
        },
      });
      await e.whenSettled();
    },
    {
      shape,
      foot: position,
      target,
      bg: BG,
      skin: SKIN,
      c: C,
      r: R,
      halfH: HALF_H,
      hide: view === 'below',
    }
  );
  expect(errors).toEqual([]);
  return target;
}

const isBg = (p: ArrayLike<number>): boolean =>
  Math.abs((p[0] ?? 0) - BG[0]) <= 2 &&
  Math.abs((p[1] ?? 0) - BG[1]) <= 2 &&
  Math.abs((p[2] ?? 0) - BG[2]) <= 2;

const SOLIDS: SolidShape[] = ['disc', 'eeg-electrode', 'stim-electrode'];

for (const shape of SOLIDS) {
  // Through a see-through head a far electrode shows only its base (§7.2): the base is lit head-on,
  // so its centre is `0.82·c + 0.12` and the electrodes' rim is the housing, `0.17…0.19 + 0.12`.
  test(`@angle ${shape}: seen from below, the base carries the point's colour`, async ({
    page,
  }) => {
    const t = await scene(page, shape, 'below');
    const [centre, rim] = await readCanvasPixels(page, [px(t, 0, 0), px(t, 0.93 * R, 0)]);
    const colour = C.map((c) => Math.round((0.82 * c + 0.12) * 255));
    const housing = [0.17, 0.172, 0.19].map((h) => Math.round((h + 0.12) * 255));
    const want = shape === 'disc' ? colour : housing;
    for (let k = 0; k < 3; k += 1) {
      expect(Math.abs(centre![k]! - colour[k]!), `centre channel ${k}`).toBeLessThanOrEqual(2);
      expect(Math.abs(rim![k]! - want[k]!), `rim channel ${k}`).toBeLessThanOrEqual(2);
    }
  });

  // §7.2: a solid is pass 1, so a translucent head in front of it blends over it. Seen from the near
  // pole, the far-side electrode's base lies inside the far sheet, so only the near sheet is in front:
  // expected = a · (the head alone, opaque) + (1 − a) · (the electrode with the head hidden).
  test(`@angle ${shape}: behind a translucent head it is covered by it`, async ({ page }) => {
    const t = await scene(page, shape, 'below');
    const at = px(t, 0, 0);
    const head = async (opacity: number | null): Promise<number[]> => {
      await page.evaluate(async (o) => {
        const e = window.__tvxEngine!;
        const mesh = e.scene.layers.find((l) => l.kind === 'mesh')!;
        e.updateLayer(mesh.id, o === null ? { visible: false } : { visible: true, opacity: o });
        await e.whenSettled();
        e.renderNow();
      }, opacity);
      const [p] = await readCanvasPixels(page, [at]);
      return [...p!];
    };
    const electrode = await head(null);
    const hf = await head(1);
    for (const a of [0.3, 0.9]) {
      const got = await head(a);
      for (let k = 0; k < 3; k += 1) {
        const want = a * hf[k]! + (1 - a) * electrode[k]!;
        expect(Math.abs(got[k]! - want), `opacity ${a}, channel ${k}`).toBeLessThanOrEqual(2);
      }
    }
  });

  test(`@angle ${shape}: in front of a translucent head the head does not change it`, async ({
    page,
  }) => {
    const t = await scene(page, shape, 'axis');
    const at = px(t, 0, 0);
    const [opaque] = await readCanvasPixels(page, [at]);
    await page.evaluate(async () => {
      const e = window.__tvxEngine!;
      const mesh = e.scene.layers.find((l) => l.kind === 'mesh')!;
      e.updateLayer(mesh.id, { opacity: 0.3 });
      await e.whenSettled();
      e.renderNow();
    });
    const [glass] = await readCanvasPixels(page, [at]);
    for (let k = 0; k < 3; k += 1)
      expect(Math.abs(glass![k]! - opaque![k]!)).toBeLessThanOrEqual(1);
  });

  test(`@angle ${shape}: lit head-on along its axis, the top is 0.82·c + 0.12`, async ({
    page,
  }) => {
    const t = await scene(page, shape, 'axis');
    const [x, y] = px(t, 0, 0);
    const [p] = await readCanvasPixels(page, [[x, y]]);
    const want = C.map((c) => Math.round(Math.min(1, 0.82 * c + 0.12) * 255));
    for (let k = 0; k < 3; k += 1)
      expect(Math.abs(p![k]! - want[k]!), `channel ${k}`).toBeLessThanOrEqual(2);
  });

  test(`@angle ${shape}: from the side it stands solidHeight·R above the skin, its foot on it`, async ({
    page,
  }) => {
    const t = await scene(page, shape, 'side');
    const h = solidHeight(shape) * R;
    // The topmost non-background row of the centre column is the solid's top.
    const [cx, skinRow] = px(t, 0, R_HEAD);
    const col = await readCanvasRect(page, cx, 0, 1, skinRow + 1);
    let top = -1;
    for (let row = 0; row <= skinRow; row += 1) {
      if (!isBg(col.subarray(row * 4, row * 4 + 3))) {
        top = row;
        break;
      }
    }
    expect(top, 'something above the skin').toBeGreaterThanOrEqual(0);
    expect(Math.abs((skinRow - top) / PX_PER_MM - h), 'height in mm').toBeLessThanOrEqual(
      1.5 / PX_PER_MM
    );

    // No background between the foot and the skin: on every column under the foot, the rows from the
    // skin's own silhouette to 0.06 R above it are covered, though the skin falls away under a flat foot.
    for (let x = -0.95 * R; x <= 0.95 * R; x += 0.25) {
      const ys = Math.sqrt(R_HEAD * R_HEAD - x * x);
      const [c, r0] = px(t, x, ys);
      const [, r1] = px(t, x, ys + 0.06 * R);
      const strip = await readCanvasRect(page, c, r1, 1, r0 - r1 + 1);
      for (let row = 0; row < strip.length / 4; row += 1) {
        expect(
          isBg(strip.subarray(row * 4, row * 4 + 3)),
          `gap at x=${x.toFixed(2)} row ${r1 + row}`
        ).toBe(false);
      }
    }

    // The housing's silhouette catches light: its edge is not black on a black page (§7.2).
    if (shape !== 'disc') {
      const [ex, ey] = px(t, R - 0.04, R_HEAD + 0.05 * R);
      const [p] = await readCanvasPixels(page, [[ex, ey]]);
      expect(Math.max(p![0]!, p![1]!, p![2]!)).toBeGreaterThanOrEqual(25);
    }
    if (test.info().project.name === 'chromium-swiftshader')
      await expectGolden(page, `points-solid-${shape}`);
  });
}

test('@angle sphere: its centre seen along the axis is c, and from the side half of it stands above the skin', async ({
  page,
}) => {
  let t = await scene(page, 'sphere', 'axis');
  const [x, y] = px(t, 0, 0);
  // Headlight on the hemisphere: diff = 1 at the centre, 0.6 at 0.8 R (z = sqrt(1 − 0.64)).
  const [centre, ring] = await readCanvasPixels(page, [[x, y], px(t, 0.8 * R, 0)]);
  for (let k = 0; k < 3; k += 1) {
    expect(Math.abs(centre![k]! - Math.round((C[k] ?? 0) * 255))).toBeLessThanOrEqual(2);
    expect(
      Math.abs(ring![k]! - Math.round((C[k] ?? 0) * (0.25 + 0.75 * 0.6) * 255))
    ).toBeLessThanOrEqual(3);
  }

  t = await scene(page, 'sphere', 'side');
  const [cx, skinRow] = px(t, 0, R_HEAD);
  const col = await readCanvasRect(page, cx, 0, 1, skinRow + 1);
  let top = -1;
  for (let row = 0; row <= skinRow; row += 1) {
    if (!isBg(col.subarray(row * 4, row * 4 + 3))) {
      top = row;
      break;
    }
  }
  expect(Math.abs((skinRow - top) / PX_PER_MM - R)).toBeLessThanOrEqual(1.5 / PX_PER_MM);
  if (test.info().project.name === 'chromium-swiftshader')
    await expectGolden(page, 'points-solid-sphere');

  // True depth: a ball 2 mm sunk into the head, seen along its axis. Its front (z = 82 at the
  // centre) is above the skin (z = 80) out to r = 3.47 mm, where 78 + sqrt(16 − r²) = 80 − r²/160;
  // a billboard at its centre plane (z = 78) would be under the skin everywhere.
  t = await scene(page, 'sphere', 'axis', [0, 0, R_HEAD - 2]);
  const [sunk, skin] = await readCanvasPixels(page, [px(t, 0, 0), px(t, 3.8, 0)]);
  for (let k = 0; k < 3; k += 1)
    expect(Math.abs(sunk![k]! - Math.round((C[k] ?? 0) * 255)), 'ball').toBeLessThanOrEqual(2);
  expect(Math.abs(skin![2]! - Math.round((C[2] ?? 0) * 255)), 'skin').toBeGreaterThan(20);
});

/**
 * What turning on the selection ring or the names redraws: the changed pixels' centroid, their count,
 * and the mean row of the leftmost ones (a ring's left extreme is level with its centre). Top-down.
 * Compared inside the page: two full frames as numbers cost seconds each on a CI runner.
 */
async function changedBy(
  page: Page,
  what: 'ring' | 'name'
): Promise<{ x: number; y: number; n: number; leftY: number }> {
  return page.evaluate(async (w) => {
    const e = window.__tvxEngine!;
    const layerId = e.scene.layers.find((l) => l.kind === 'points')!.id;
    const canvas = document.querySelector<HTMLCanvasElement>('#gl')!;
    const gl = canvas.getContext('webgl2')!;
    const { width, height } = canvas;
    const frame = async (ring: boolean, name: boolean): Promise<Uint8Array> => {
      e.setPointHighlight(ring ? { selection: { layerId, index: 0 } } : null);
      e.updateLayer(layerId, { showLabels: name } as never);
      await e.whenSettled();
      e.renderNow();
      const px = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    const a = await frame(false, false);
    const b = await frame(w === 'ring', w === 'name');
    await frame(false, false);
    let n = 0;
    let sx = 0;
    let sy = 0;
    let minX = width;
    let left: number[] = [];
    for (let i = 0; i < a.length; i += 4) {
      const d =
        Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!);
      if (d < 30) continue;
      const x = (i / 4) % width;
      const y = height - 1 - Math.floor(i / 4 / width);
      n += 1;
      sx += x;
      sy += y;
      if (x < minX) {
        minX = x;
        left = [];
      }
      if (x === minX) left.push(y);
    }
    return { x: sx / n, y: sy / n, n, leftY: left.reduce((u, v) => u + v, 0) / left.length };
  }, what);
}

// §7.2: in 3D the ring, the name, hover and click follow the drawn solid, not the file's position.
// The point is 9 mm off the skin, so it stands on (0, 80, 0): the file's position and the solid's
// middle are 8.3 mm (200 px) apart, far beyond the 14 px hit radius. In a slice nothing moves.
test('@angle a standing electrode is rung, named and hit where it is drawn', async ({ page }) => {
  const t = await scene(page, 'stim-electrode', 'side', [0, R_HEAD + 9, 0]);
  const mid = px(t, 0, R_HEAD + (solidHeight('stim-electrode') / 2) * R);
  const file = px(t, 0, R_HEAD + 9);
  const foot = px(t, 0, R_HEAD);
  const hit = (p: [number, number]) =>
    page.evaluate(
      ([x, y]) => window.__tvxEngine!.pointAtScreen('view3d', x!, y!)?.index ?? null,
      p
    );
  expect(await hit(mid), 'click on the solid').toBe(0);
  expect(await hit(file), 'click on the file position').toBeNull();

  // Idle waits for the new seat: moved 4 mm, the point still stands on the skin the moment
  // `whenSettled` resolves (the carried seat would stand it at its new place, 4 mm up).
  const hitAfterMove = await page.evaluate(async ([x, y]) => {
    const e = window.__tvxEngine!;
    const l = e.scene.layers.find((v) => v.kind === 'points')!;
    e.updateLayer(l.id, { points: [{ position: [0, 85, 0], name: 'P' }] } as never);
    await e.whenSettled();
    return e.pointAtScreen('view3d', x!, y!)?.index ?? null;
  }, mid);
  expect(hitAfterMove, 'seated when idle').toBe(0);

  const ring = await changedBy(page, 'ring');
  expect(Math.abs(ring.x - mid[0]), 'ring centre x').toBeLessThan(3);
  expect(Math.abs(ring.leftY - mid[1]), 'ring centre y').toBeLessThan(3);
  const name = await changedBy(page, 'name');
  expect(name.n, 'the name is drawn').toBeGreaterThan(20);
  // The name sits a few pixels above its anchor, the foot; the file's position is 216 px higher.
  expect(Math.abs(name.x - foot[0]), 'name x').toBeLessThan(40);
  expect(foot[1] - name.y, 'name above the foot').toBeGreaterThan(0);
  expect(foot[1] - name.y, 'name near the foot').toBeLessThan(60);

  // The axial slice through the axis, at 20 px/mm and centred on the file's position (0, 85, 0): the
  // ring, the name and a click follow the drawn cut there too, not the file's position 5 mm up.
  await page.evaluate(async () => {
    const e = window.__tvxEngine!;
    e.setLayout({ kind: '1x1', cells: ['axial'] });
    e.setCursor([0, 85, 0]);
    e.setView('axial', { camera: { center: [0, 85], mmPerPx: 0.05 } });
    await e.whenSettled();
  });
  const flatPx = (y: number): [number, number] => [
    PANE / 2,
    Math.round(PANE / 2 - (y - 85) / 0.05),
  ];
  const midY = R_HEAD + (solidHeight('stim-electrode') / 2) * R;
  const hit2D = (p: [number, number]) =>
    page.evaluate(([x, y]) => window.__tvxEngine!.pointAtScreen('axial', x!, y!)?.index ?? null, p);
  expect(await hit2D(flatPx(midY)), 'slice click on the cut').toBe(0);
  expect(await hit2D(flatPx(85)), 'slice click on the file position').toBeNull();
  const flatRing = await changedBy(page, 'ring');
  expect(Math.abs(flatRing.leftY - flatPx(midY)[1]), 'slice ring centre y').toBeLessThan(3);
  const flat = await changedBy(page, 'name');
  expect(flat.n, 'the name is drawn in the slice').toBeGreaterThan(20);
  expect(Math.abs(flat.x - PANE / 2), 'slice name x').toBeLessThan(40);
  const lifted = flatPx(midY)[1] - flat.y;
  expect(lifted, 'slice name over the cut').toBeGreaterThan(0);
  expect(lifted, 'slice name close to it').toBeLessThan(150);
});

/**
 * §7.2: a slice draws the solid's exact cut, at the seat and axis the 3D pane uses. The point stands
 * on (0, 80, 0) with its axis +y. The axial slice z = 0 holds the axis, so it cuts the whole profile
 * (screen right +x, up +y); the coronal slice y = 80 + h·R crosses the axis, a disc of the profile's
 * radius at h. 20 px/mm. The cut is flat: the point's colour where the nearest profile segment is a
 * coloured one, the housing grey where it is the housing (`shaders/solids.ts`), nothing outside.
 */
async function slice(
  page: Page,
  shape: SolidShape,
  pane: 'axial' | 'coronal',
  at: number[],
  mmPerPx = 0.05
) {
  await scene(page, shape, 'side');
  await page.evaluate(
    async ({ pane, at, mmPerPx }) => {
      const e = window.__tvxEngine!;
      e.setLayout({ kind: '1x1', cells: [pane] });
      e.setCursor(at as [number, number, number]);
      e.setView(pane, {
        camera: { center: pane === 'axial' ? [at[0]!, at[1]!] : [at[0]!, at[2]!], mmPerPx },
      });
      await e.whenSettled();
      e.renderNow();
    },
    { pane, at, mmPerPx }
  );
}
/** Canvas pixel of in-plane (u, v) mm about the pane's centre. */
const sp = (u: number, v: number): [number, number] => [
  Math.round(PANE / 2 + u / 0.05 - 0.5),
  Math.round(PANE / 2 - v / 0.05 - 0.5),
];
const COLOUR = C.map((c) => Math.round(c * 255));
const HOUSING = [0.17, 0.172, 0.19].map((h) => Math.round(h * 255));
const near = (p: ArrayLike<number>, want: readonly number[], what: string): void => {
  for (let k = 0; k < 3; k += 1)
    expect(Math.abs(p[k]! - want[k]!), `${what} channel ${k}`).toBeLessThanOrEqual(2);
};

test('@angle eeg-electrode: an axial slice through its axis cuts the housing foot and the coloured cap', async ({
  page,
}) => {
  const y0 = R_HEAD;
  await slice(page, 'eeg-electrode', 'axial', [0, y0, 0]);
  // (r, h) in R: foot (0, 0.2) housing; cap (0, 0.6) colour; (0.9, 0.3) is outside the waist;
  // (0, 1.35) above the top. A ball at the file position would be colour at all four.
  const [foot, cap, waist, above] = await readCanvasPixels(page, [
    sp(0, 0.2 * R),
    sp(0, 0.6 * R),
    sp(0.9 * R, 0.3 * R),
    sp(0, 1.35 * R),
  ]);
  near(foot!, HOUSING, 'foot');
  near(cap!, COLOUR, 'cap');
  expect(isBg(waist!), 'outside the waist').toBe(true);
  expect(isBg(above!), 'above the top').toBe(true);
  if (test.info().project.name === 'chromium-swiftshader')
    await expectGolden(page, 'points-solid-eeg-electrode-axial');
});

// At 1.5 mm/px a one-pixel edge is thicker than half of the cap (0.7 R = 2.8 mm), which drew the cap
// dark and the foot in the point's colour. Held to 0.08 R = 0.32 mm, the pixel at each one's middle,
// whose centre is at most 0.75 mm off it, is its own tone: the cap is 1.4 mm from its middle to its edge.
test('@angle eeg-electrode: zoomed out, the cap is still the colour and not its edge', async ({
  page,
}) => {
  await slice(page, 'eeg-electrode', 'axial', [0, R_HEAD + 0.85 * R, 0], 1.5);
  const [cap] = await readCanvasPixels(page, [[PANE / 2, PANE / 2]]);
  near(cap!, COLOUR, 'cap');
});

test('@angle stim-electrode: an axial slice shows the dome inside the housing ring, nothing above', async ({
  page,
}) => {
  await slice(page, 'stim-electrode', 'axial', [0, R_HEAD, 0]);
  const [dome, ring, above] = await readCanvasPixels(page, [
    sp(0, 0.15 * R),
    sp(0.93 * R, 0.2 * R),
    sp(0, 0.5 * R),
  ]);
  near(dome!, COLOUR, 'dome');
  near(ring!, HOUSING, 'housing ring');
  expect(isBg(above!), 'above the dome').toBe(true);
});

test('@angle eeg-electrode: a coronal slice across the cap is a disc of the cap radius', async ({
  page,
}) => {
  // y = 80 + 0.6 R crosses the cap, whose radius there is 0.97 R; the edge is one pixel of dark.
  await slice(page, 'eeg-electrode', 'coronal', [0, R_HEAD + 0.6 * R, 0]);
  const [inside, edge, outside] = await readCanvasPixels(page, [
    sp(0.5 * R, 0),
    sp(0.9 * R, 0),
    sp(1.0 * R, 0),
  ]);
  near(inside!, COLOUR, 'inside');
  near(edge!, COLOUR, 'inside near the edge');
  expect(isBg(outside!), 'outside the cap').toBe(true);
});

test('@angle a shape this engine does not know draws as a ball', async ({ page }) => {
  const t = await scene(page, 'from-a-newer-version', 'axis');
  const [p] = await readCanvasPixels(page, [px(t, 0, 0)]);
  for (let k = 0; k < 3; k += 1)
    expect(Math.abs(p![k]! - Math.round((C[k] ?? 0) * 255))).toBeLessThanOrEqual(2);
});
