/**
 * §7.3.1's raycast pick on the CPU (2026-12-12). Expectations are closed forms on synthetic volumes,
 * never a previous run: a cone `v = 100 − |p − B|` whose maximum along any ray is at B's depth, and a
 * ball `v = 100 − |p − c|` under a step ramp, whose opaque boundary along a ray is
 * `z = c.z + sqrt(R² − ρ²)`. The camera is orthographic along −z, ±20 mm across; one voxel is 1 mm.
 * The pixel side (the shader, depth against meshes, the gesture) is `test/e2e/volume-raycast-pick.spec.ts`.
 */

import { describe, expect, it } from 'vitest';
import { mat4 as glMat4 } from 'gl-matrix';
import { bakeScale } from '../color/colormaps';
import { applyGate, raycastPickStep } from './raycast-math';
import { raycastPick } from './raycast-pick';
import type { mat4, VolumeDataset, VolumeLayer } from '../scene/types';

const N = 32;
const C = (N - 1) / 2;

function volume(f: (i: number, j: number, k: number) => number): VolumeDataset {
  const data = new Float32Array(N * N * N);
  for (let k = 0; k < N; k += 1)
    for (let j = 0; j < N; j += 1)
      for (let i = 0; i < N; i += 1) data[i + N * (j + N * k)] = f(i, j, k);
  const id = glMat4.create() as unknown as mat4;
  return {
    dims: [N, N, N],
    nvols: 1,
    affine: id,
    inverseAffine: id,
    spacing: [1, 1, 1],
    data,
    sclSlope: 1,
    sclInter: 0,
    isLabel: false,
  } as unknown as VolumeDataset;
}

function layer(raycast: VolumeLayer['raycast']): VolumeLayer {
  return {
    volumeIndex: 0,
    threshold: { lo: -Infinity, hi: Infinity, mode: 'clamp', softEdge: 0, symmetric: false },
    raycast,
  } as unknown as VolumeLayer;
}

/** Eye on +z above the volume's centre, looking down −z; ±20 mm across. */
const INV = glMat4.invert(
  glMat4.create(),
  glMat4.multiply(
    glMat4.create(),
    glMat4.ortho(glMat4.create(), -20, 20, -20, 20, 1, 201),
    glMat4.lookAt(glMat4.create(), [C, C, C + 100], [C, C, C], [0, 1, 0])
  )
) as unknown as mat4;
const ndcOf = (x: number, y: number): [number, number] => [(x - C) / 20, (y - C) / 20];
const LUT = bakeScale({ kind: 'linear', lo: 0, hi: 100 }, 'gray');

describe('applyGate', () => {
  const g = {
    clearBelow: 10,
    lo: 20,
    hi: 80,
    softEdge: 0,
    hide: true,
    symmetric: false,
    clipMax: 1e30,
  };
  it('discards where the slice shader discards, clamps where it clamps', () => {
    expect(applyGate(10, g)).toBeNull();
    expect(applyGate(15, g)).toBeNull();
    expect(applyGate(50, g)).toEqual({ v: 50, alpha: 1 });
    expect(applyGate(90, g)).toBeNull();
    expect(applyGate(90, { ...g, hide: false })).toEqual({ v: 80, alpha: 1 });
    expect(applyGate(50, { ...g, clipMax: 40 })).toBeNull();
  });
});

describe('raycastPickStep', () => {
  const of = (vs: (number | null)[]) => (i: number) =>
    vs[i] === null || vs[i] === undefined ? null : { v: vs[i]!, alpha: 1 };
  it('MIP: the first step holding the maximum; nothing drawn, nothing picked', () => {
    expect(raycastPickStep(5, of([1, 5, null, 5, 2]), null, 0)).toBe(1);
    expect(raycastPickStep(3, of([null, null, null]), null, 0)).toBeNull();
  });
  it('composite: the first step where opacity reaches half the ray total', () => {
    // A step ramp at 1 with 0.2 per mm over 1 mm steps: each passing step has α = 0.2.
    const comp = { ramp: { lo: 1, hi: 1, max: 0.2 }, stepMm: 1 };
    const n = 10;
    const total = 1 - 0.8 ** n;
    const want = [...Array(n).keys()].find((i) => 1 - 0.8 ** (i + 1) >= total / 2);
    expect(raycastPickStep(n, of(Array(n).fill(5)), comp, 0)).toBe(want);
    // Below the minimum pixel alpha, nothing picks.
    expect(raycastPickStep(n, of(Array(n).fill(5)), comp, total + 0.01)).toBeNull();
  });
});

describe('raycastPick', () => {
  it('MIP lands at the depth of the brightest point under the pixel', () => {
    const B = [12, 18, 9];
    const ds = volume((i, j, k) => 100 - Math.hypot(i - B[0]!, j - B[1]!, k - B[2]!));
    for (const linear of [true, false]) {
      // Off-centre of the cone by (2, −3) mm: the maximum along the ray is still at z = B.z.
      const hit = raycastPick(
        { layer: layer({ mode: 'mip' }), ds, linear, lut: LUT },
        INV,
        ndcOf(B[0]! + 2, B[1]! - 3),
        1,
        0
      )!;
      expect(hit.world[0]).toBeCloseTo(B[0]! + 2, 4);
      expect(hit.world[1]).toBeCloseTo(B[1]! - 3, 4);
      // Within half a step (0.25 mm) of the sample nearest B.z.
      expect(Math.abs(hit.world[2] - B[2]!)).toBeLessThanOrEqual(0.5);
    }
  });

  it('composite with an opaque step lands on the ball boundary; a geometry hit ends the ray', () => {
    const R = 10;
    const ds = volume((i, j, k) => 100 - Math.hypot(i - C, j - C, k - C));
    const l = layer({ mode: 'composite', opacity: { lo: 100 - R, hi: 100 - R, max: 1 } });
    const [x, y] = [C + 3, C - 4];
    const hit = raycastPick({ layer: l, ds, linear: true, lut: LUT }, INV, ndcOf(x, y), 1, 0)!;
    const want = C + Math.sqrt(R * R - 25);
    // The first sample inside the boundary: within one step (0.5 mm) below it.
    expect(hit.world[2]).toBeLessThanOrEqual(want + 1e-6);
    expect(want - hit.world[2]).toBeLessThanOrEqual(0.5);
    // A ray stopped just above the boundary picks nothing.
    expect(
      raycastPick({ layer: l, ds, linear: true, lut: LUT }, INV, ndcOf(x, y), hit.t - 0.01, 0)
    ).toBeNull();
    // Outside the ball the ray accumulates nothing.
    expect(
      raycastPick({ layer: l, ds, linear: true, lut: LUT }, INV, ndcOf(C + 12, C), 1, 0)
    ).toBeNull();
  });
});
