/**
 * §7.3.1's ray set-up, on the CPU (2026-12-12). Every expectation is box geometry worked by hand:
 * an axis-aligned box seen along −z, the eye inside the box, a box rotated 45° about z (whose
 * footprint is a diamond, so it is hit where the unrotated box is missed and vice versa), and a
 * box behind the eye. The shader (`shaders/raycast.ts`) transliterates this function; the pixel
 * tests in `test/e2e/volume-raycast.spec.ts` are what pin the GLSL. The composite ramp and its
 * opacity correction are checked against the closed form `1 − exp(−σL)` at three step sizes.
 */

import { describe, expect, it } from 'vitest';
import { mat4 as glMat4 } from 'gl-matrix';
import {
  defaultRaycastOpacity,
  raycastOpacity,
  raycastScale,
  rampOpacity,
  rayThroughBox,
  raycastStepMm,
  stepAlpha,
} from './raycast-math';
import type { mat4, vec3, VolumeLayer } from '../scene/types';

/** Eye at (0, 0, eyeZ) looking down −z, up +y. */
function camera(eyeZ: number, near: number, far: number, ortho: boolean): mat4 {
  const view = glMat4.lookAt(glMat4.create(), [0, 0, eyeZ], [0, 0, 0], [0, 1, 0]);
  const proj = ortho
    ? glMat4.ortho(glMat4.create(), -20, 20, -20, 20, near, far)
    : glMat4.perspective(glMat4.create(), Math.PI / 3, 1, near, far);
  const vp = glMat4.multiply(glMat4.create(), proj, view);
  return glMat4.invert(glMat4.create(), vp) as mat4;
}

/** A cube of `n` 1 mm voxels centred on the origin, optionally rotated about z. */
function cube(n: number, rotDeg = 0): { inv: mat4; dims: vec3 } {
  const c = -(n - 1) / 2;
  const aff = glMat4.create();
  glMat4.rotateZ(aff, aff, (rotDeg * Math.PI) / 180);
  glMat4.translate(aff, aff, [c, c, c]);
  return { inv: glMat4.invert(glMat4.create(), aff) as mat4, dims: [n, n, n] };
}

/** Pane NDC of world (x, y) under the orthographic camera above (±20 mm across). */
const ndcOf = (x: number, y: number): [number, number] => [x / 20, y / 20];

describe('rayThroughBox', () => {
  it('orthographic, along −z: enters at the top face, leaves at the bottom, length = depth', () => {
    const { inv, dims } = cube(10);
    const r = rayThroughBox(camera(50, 1, 101, true), inv, dims, ndcOf(0, 0))!;
    // Near plane at z = 49, far at z = −51: the box spans z ∈ [−5, 5].
    expect(r.t0).toBeCloseTo((49 - 5) / 100, 6);
    expect(r.t1).toBeCloseTo((49 + 5) / 100, 6);
    expect(r.lengthMm).toBeCloseTo(10, 4);
    expect(rayThroughBox(camera(50, 1, 101, true), inv, dims, ndcOf(5.5, 0))).toBeNull();
  });

  it('the eye inside the box: the ray starts at the near plane', () => {
    const { inv, dims } = cube(40);
    const r = rayThroughBox(camera(5, 1, 101, false), inv, dims, [0, 0])!;
    expect(r.t0).toBe(0);
    // From the near plane (z = 4) to the bottom face (z = −20).
    expect(r.lengthMm).toBeCloseTo(24, 3);
  });

  it('a non-axis-aligned affine: the box is clipped in texture space, not as an AABB', () => {
    const { inv, dims } = cube(10, 45);
    const cam = camera(50, 1, 101, true);
    // The rotated footprint is the diamond |x| + |y| ≤ 5√2 ≈ 7.07.
    expect(rayThroughBox(cam, inv, dims, ndcOf(6.5, 0))!.lengthMm).toBeCloseTo(10, 4);
    expect(rayThroughBox(cam, inv, dims, ndcOf(4.5, 4.5))).toBeNull();
    // ...and the unrotated box answers the other way round.
    const flat = cube(10);
    expect(rayThroughBox(cam, flat.inv, flat.dims, ndcOf(6.5, 0))).toBeNull();
    expect(rayThroughBox(cam, flat.inv, flat.dims, ndcOf(4.5, 4.5))).not.toBeNull();
  });

  it('a box behind the eye is missed', () => {
    const { inv, dims } = cube(10);
    expect(rayThroughBox(camera(-50, 1, 101, true), inv, dims, [0, 0])).not.toBeNull();
    const behind = glMat4.lookAt(glMat4.create(), [0, 0, -50], [0, 0, -100], [0, 1, 0]);
    const proj = glMat4.ortho(glMat4.create(), -20, 20, -20, 20, 1, 101);
    const vp = glMat4.invert(glMat4.create(), glMat4.multiply(glMat4.create(), proj, behind));
    expect(rayThroughBox(vp as mat4, inv, dims, [0, 0])).toBeNull();
  });
});

describe('raycastStepMm', () => {
  it('is half the smallest voxel edge, sign-blind', () => {
    expect(raycastStepMm([1, 0.8, 1.2])).toBeCloseTo(0.4, 12);
    expect(raycastStepMm([-0.5, 1, 1])).toBeCloseTo(0.25, 12);
  });
});

describe('the composite opacity ramp', () => {
  const r = { lo: 50, hi: 100, max: 0.2 };

  it('is 0 at and below lo, max at and above hi, linear between', () => {
    expect(rampOpacity(10, r)).toBe(0);
    expect(rampOpacity(50, r)).toBe(0);
    expect(rampOpacity(75, r)).toBeCloseTo(0.1, 12);
    expect(rampOpacity(100, r)).toBeCloseTo(0.2, 12);
    expect(rampOpacity(1e6, r)).toBeCloseTo(0.2, 12);
    expect(rampOpacity(60, { lo: 50, hi: 50, max: 0.3 })).toBe(0.3);
    expect(rampOpacity(60, { lo: 0, hi: 1, max: 7 })).toBe(1);
  });

  it('the corrected alpha of L mm is 1 − exp(−σL) whatever the step, σ = −ln(1 − max)', () => {
    const sigma = -Math.log(1 - r.max);
    const L = 12;
    for (const step of [0.5, 0.25, 0.1]) {
      let transmit = 1;
      for (let i = 0; i < Math.round(L / step); i += 1) transmit *= 1 - stepAlpha(r.max, step);
      expect(1 - transmit).toBeCloseTo(1 - Math.exp(-sigma * L), 12);
    }
    expect(stepAlpha(1, 0.5)).toBe(1);
  });

  it('defaults follow the window: a quarter of the way up to the top, 0.1 per mm', () => {
    expect(defaultRaycastOpacity({ kind: 'linear', lo: 0, hi: 400 })).toEqual({
      lo: 100,
      hi: 400,
      max: 0.1,
    });
    const heat = { kind: 'heat', min: 2, mid: 4, max: 10 } as const;
    expect(defaultRaycastOpacity(heat as never)).toEqual({ lo: 4, hi: 10, max: 0.1 });
  });

  it('a render with its own window colours and ramps from it; absent, from the layer (§4.4)', () => {
    const layer = { scale: { kind: 'linear', lo: 0, hi: 400 } } as VolumeLayer;
    expect(raycastScale({ ...layer, raycast: { mode: 'mip' } })).toBe(layer.scale);
    expect(raycastOpacity({ ...layer, raycast: { mode: 'composite' } })).toEqual({
      lo: 100,
      hi: 400,
      max: 0.1,
    });
    const own = { kind: 'linear', lo: 200, hi: 1000 } as const;
    const rendered = { ...layer, raycast: { mode: 'composite', scale: own } } as VolumeLayer;
    expect(raycastScale(rendered)).toBe(own);
    expect(raycastOpacity(rendered)).toEqual({ lo: 400, hi: 1000, max: 0.1 });
  });
});
