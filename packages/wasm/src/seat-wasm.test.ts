/**
 * §6.3's `seat_points` run inside the real wasm module, because the failure it pins is wasm32's:
 * `usize` is 32 bits there, so a cast that saturates harmlessly in a native test wrapped, and the
 * panic that followed killed the mesh's worker. Needs `pnpm wasm` (`pnpm test` runs it first).
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const WASM = fileURLToPath(new URL('../pkg/tvx_wasm_bg.wasm', import.meta.url));

describe.skipIf(!existsSync(WASM))('seat_points in wasm32', () => {
  it('leaves absurd points unseated, seats the rest, and survives absurd patches', async () => {
    const w = await import('../pkg/tvx_wasm.js');
    w.initSync({ module: readFileSync(WASM) });
    // A 40 mm square in z = 0, two triangles.
    const obj = 'v -20 -20 0\nv 20 -20 0\nv 20 20 0\nv -20 20 0\nf 1 2 3\nf 1 3 4\n';
    const { meta } = w.load_mesh(new TextEncoder().encode(obj), 'obj', null, null, () => {}) as {
      meta: { handle: number };
    };
    const I = Infinity;
    for (const [pts, patch] of [
      [[1, 1, 2, 7e10, -7e10, 7e10], 5],
      [[1, 1, 2, -9e5, -9e5, 9e5], 5],
      [[1, 1, 2, -I, 0, 1], 5],
      [[1, 1, 2, NaN, 0, 0], 5],
      [[I, 0, 1], 5],
      [[-I, 0, 1], 5],
      // 1e39, which a job or the radius field can hold, is infinite as an f32
      [[1, 1, 2, 90, 0, 0], 1e39],
      [[1, 1, 2, 90, 0, 0], NaN],
    ] as [number[], number][]) {
      const n = pts.length / 3;
      const s = w.mesh_seat_points(
        meta.handle,
        Float32Array.from(pts),
        new Float32Array(n).fill(patch),
        0,
        0,
        -50,
        10,
        true
      ) as { distance: Float32Array };
      const want = n === 2 ? [2, Infinity] : [Infinity];
      expect([...s.distance], `${JSON.stringify(pts)}, patch ${patch}`).toEqual(want);
    }
  });
});
