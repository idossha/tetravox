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

async function scene(page: Page, shape: string, view: View): Promise<number[]> {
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
        points: [{ position: foot, name: 'P' }],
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
      foot: FOOT[view],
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
});

test('@angle a shape this engine does not know draws as a ball', async ({ page }) => {
  const t = await scene(page, 'from-a-newer-version', 'axis');
  const [p] = await readCanvasPixels(page, [px(t, 0, 0)]);
  for (let k = 0; k < 3; k += 1)
    expect(Math.abs(p![k]! - Math.round((C[k] ?? 0) * 255))).toBeLessThanOrEqual(2);
});
