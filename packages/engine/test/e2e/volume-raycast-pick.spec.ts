/**
 * §7.3.1 / §7.5: a click on a volume render puts the cursor on the point the picture shows
 * (2026-12-12). Every expected number comes from the fixture's formula and the camera, never from a
 * previous run.
 *
 * * **Fixtures** are 48³ float32 volumes on an identity sform, built in the page:
 *   `cone` is `100 − |p − B|`, so the maximum along any ray is at B's depth; `ball` is
 *   `100 − |p − c|` about the centre, so a ramp that turns on at `100 − R` makes a ball of radius R
 *   of constant density; `sphere` is `|p − Q|`, whose `iso3d` at `r` is an opaque sphere surface.
 * * **The camera** is the `S` preset, orthographic, the only pane 768 px: a click `(u, v)` px from the
 *   pane centre is the ray `x = t.x + (u + 0.5)·m`, `y = t.y + (v + 0.5)·m` with
 *   `m = 2·tan(fov/2)·distance / 768` mm per px, running along −z.
 * * **MIP** lands on the step nearest B.z: within half a step plus half a voxel of interpolation (0.5 mm).
 * * **Translucent** lands where the ray's accumulated opacity reaches half its total. A ball of
 *   density `σ`-per-mm opacity `d` and chord `L` accumulates `A = 1 − (1 − d)^L`, so the pick is at
 *   depth `s = ln(1 − A/2) / ln(1 − d)` below the ball's top. Tolerance 1 mm: one 0.5 mm step plus the
 *   trilinear blur of the boundary.
 * * **Occlusion**: an opaque `iso3d` sphere between the camera and the blob wins the click, as it ends
 *   the ray in the picture; it is at `Q.z + sqrt(r² − ρ²)` within marching cubes' half voxel.
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const PANE = 768;
const B: [number, number, number] = [20, 28, 16];
type Vec3 = [number, number, number];

interface Setup {
  /** `{ layer: { raycast?, iso3d?, threshold? } }` per volume, added bottom to top. */
  volumes: { kind: 'cone' | 'ball' | 'sphere'; centre: Vec3; patch: object }[];
}

async function open(page: Page, setup: Setup): Promise<{ m: number; target: Vec3; ids: string[] }> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/test/pages/scene.html');
  await page.waitForFunction(() => window.__tvxEngine !== undefined);
  const out = await page.evaluate(
    async ({ volumes, pane }) => {
      const engine = window.__tvxEngine!;
      const n = 48;
      const ids: string[] = [];
      for (const [idx, v] of volumes.entries()) {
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
        const [cx, cy, cz] = v.centre;
        for (let k = 0; k < n; k += 1)
          for (let j = 0; j < n; j += 1)
            for (let i = 0; i < n; i += 1) {
              const d = Math.hypot(i - cx, j - cy, k - cz);
              data[i + n * (j + n * k)] = v.kind === 'sphere' ? d : 100 - d;
            }
        const ds = await engine.addDataset({ kind: 'bytes', name: `v${idx}.nii`, bytes: buf });
        const layer = engine.addLayer({ datasetId: ds.id, kind: 'volume' });
        engine.updateLayer(layer.id, {
          showIn3D: false,
          clearBackground: { enabled: false },
          scale: { kind: 'linear', lo: 0, hi: 100 },
          ...v.patch,
        } as never);
        ids.push(layer.id);
      }
      engine.setLayout({ kind: '3d-only', cells: ['view3d'] });
      engine.setAnnotations({ crosshair: false, orientationLabels: false, cornerInfo: false });
      engine.resetView('view3d');
      engine.cameraPreset('view3d', 'S');
      const cam = engine.scene.view3d.camera;
      engine.setView('view3d', { camera: { ...cam, orthographic: true } });
      await engine.whenSettled();
      engine.renderNow();
      const after = engine.scene.view3d.camera;
      return {
        m: (2 * Math.tan((after.fovYDeg * Math.PI) / 180 / 2) * after.distance) / pane,
        target: [...after.target] as [number, number, number],
        ids,
      };
    },
    { volumes: setup.volumes, pane: PANE }
  );
  expect(errors).toEqual([]);
  return out;
}

/** Click `world (x, y)`'s pixel; return the pixel's ray (x, y) and what the click did. */
async function clickAt(
  page: Page,
  o: { m: number; target: Vec3 },
  x: number,
  y: number
): Promise<{ ray: [number, number]; cursor: Vec3; moved: boolean; kind: string | null }> {
  const u = Math.round((x - o.target[0]) / o.m);
  const v = Math.round((y - o.target[1]) / o.m);
  const before = await page.evaluate(() => [...window.__tvxEngine!.scene.cursor]);
  await page.mouse.click(PANE / 2 + u, PANE / 2 - v);
  const res = await page.evaluate(
    async ([px, py]) => {
      const engine = window.__tvxEngine!;
      await engine.whenSettled();
      engine.renderNow();
      return {
        cursor: [...engine.scene.cursor] as [number, number, number],
        kind: engine.pick('view3d', px, py)?.elementKind ?? null,
        errors: window.__tvxErrors ?? [],
      };
    },
    [PANE / 2 + u, PANE / 2 - v] as const
  );
  expect(res.errors).toEqual([]);
  return {
    ray: [o.target[0] + (u + 0.5) * o.m, o.target[1] + (v + 0.5) * o.m],
    cursor: res.cursor,
    moved: res.cursor.some((c, i) => c !== before[i]),
    kind: res.kind,
  };
}

function expectOnRay(got: { ray: [number, number]; cursor: Vec3 }): void {
  expect(Math.abs(got.cursor[0] - got.ray[0]), 'x: the clicked pixel').toBeLessThan(0.01);
  expect(Math.abs(got.cursor[1] - got.ray[1]), 'y: the clicked pixel').toBeLessThan(0.01);
}

test('@angle MIP: a click lands at the depth of the brightest point under it', async ({ page }) => {
  const o = await open(page, {
    volumes: [{ kind: 'cone', centre: B, patch: { raycast: { mode: 'mip' } } }],
  });
  const got = await clickAt(page, o, B[0] + 3, B[1] - 2);
  expect(got.moved).toBe(true);
  expect(got.kind).toBe('volume');
  expectOnRay(got);
  expect(Math.abs(got.cursor[2] - B[2]), `z ${got.cursor[2]} vs B.z ${B[2]}`).toBeLessThanOrEqual(
    0.5
  );
});

test('@angle Translucent: a click lands where the ray has gathered half its opacity', async ({
  page,
}) => {
  const C: Vec3 = [23.5, 23.5, 23.5];
  const R = 10;
  const d = 0.1;
  const o = await open(page, {
    volumes: [
      {
        kind: 'ball',
        centre: C,
        patch: { raycast: { mode: 'composite', opacity: { lo: 100 - R, hi: 100 - R, max: d } } },
      },
    ],
  });
  const got = await clickAt(page, o, C[0] + 3, C[1] + 2);
  expect(got.kind).toBe('volume');
  expectOnRay(got);
  const rho2 = (got.ray[0] - C[0]) ** 2 + (got.ray[1] - C[1]) ** 2;
  const half = Math.sqrt(R * R - rho2);
  const A = 1 - (1 - d) ** (2 * half);
  // The premise: the ray does not reach the shader's 0.99 stop, and the pick is well inside the ball.
  expect(A).toBeLessThan(0.99);
  const s = Math.log(1 - A / 2) / Math.log(1 - d);
  expect(s).toBeGreaterThan(3);
  const want = C[2] + half - s;
  expect(Math.abs(got.cursor[2] - want), `z ${got.cursor[2]} vs ${want}`).toBeLessThanOrEqual(1);
});

test('@angle an opaque surface in front of the render wins the click; hidden, the render answers', async ({
  page,
}) => {
  const Q: Vec3 = [B[0], B[1], B[2] + 18];
  const r = 4;
  const o = await open(page, {
    volumes: [
      // The blob: only within 10 mm of B passes the gate, so nothing is drawn in front of it.
      {
        kind: 'cone',
        centre: B,
        patch: {
          raycast: { mode: 'mip' },
          threshold: { lo: 90, hi: Infinity, mode: 'hide', softEdge: 0, symmetric: false },
        },
      },
      {
        kind: 'sphere',
        centre: Q,
        patch: {
          iso3d: {
            enabled: true,
            iso: r,
            color: [0.6, 0.3, 0.1, 1],
            opacity: 1,
            smooth: true,
            faceMode: 'both',
          },
        },
      },
    ],
  });
  const front = await clickAt(page, o, B[0] + 1, B[1] + 1);
  expect(front.kind, 'the surface, not the render behind it').toBe('tri');
  expectOnRay(front);
  const rho2 = (front.ray[0] - Q[0]) ** 2 + (front.ray[1] - Q[1]) ** 2;
  expect(Math.abs(front.cursor[2] - (Q[2] + Math.sqrt(r * r - rho2)))).toBeLessThanOrEqual(0.5);

  // The surface's layer hidden in the 3D pane: the click reaches the blob.
  await page.evaluate((id) => {
    window.__tvxEngine!.setView('view3d', { layerVisibility: { [id]: false } });
  }, o.ids[1]!);
  const behind = await clickAt(page, o, B[0] + 1, B[1] + 1);
  expect(behind.kind).toBe('volume');
  expect(Math.abs(behind.cursor[2] - B[2])).toBeLessThanOrEqual(0.5);
});

test('a render that is not pickable, hidden, or hidden in the pane answers nothing', async ({
  page,
}) => {
  const o = await open(page, {
    volumes: [{ kind: 'cone', centre: B, patch: { raycast: { mode: 'mip' } } }],
  });
  const id = o.ids[0]!;
  for (const label of ['pickable: false', 'visible: false', 'layerVisibility']) {
    await page.evaluate(
      ([lid, which]) => {
        const e = window.__tvxEngine!;
        e.updateLayer(lid, { pickable: true, visible: true });
        e.setView('view3d', { layerVisibility: {} });
        if (which === 'pickable: false') e.updateLayer(lid, { pickable: false });
        else if (which === 'visible: false') e.updateLayer(lid, { visible: false });
        else e.setView('view3d', { layerVisibility: { [lid]: false } });
      },
      [id, label] as const
    );
    const got = await clickAt(page, o, B[0], B[1]);
    expect(got.moved, label).toBe(false);
    expect(got.kind, label).toBeNull();
  }
});
