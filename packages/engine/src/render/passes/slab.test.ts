/**
 * §7.3's thick slab, the arithmetic half: tap count, spacing, the cap and its clamp, and the voxel
 * size along a plane normal. Every expectation is worked by hand from the definition in
 * `docs/ARCHITECTURE.md` §7.3 (outer taps at ±thickness/2, spacing ≤ one voxel along the normal,
 * at most `SLAB_MAX_TAPS`). The pixels are `test/e2e/slice-slab.spec.ts`.
 */

import { describe, expect, it } from 'vitest';
import {
  SLAB_MAX_TAPS,
  slabApplies,
  slabRangeMm,
  slabTaps,
  slabUniforms,
  voxelAlongNormal,
} from './slab';
import { invert4 } from '../../view/m4';
import type { vec3, VolumeDataset, VolumeLayer } from '../../scene/types';

/** A column-major affine scaling the three axes, translated anywhere (translation must not matter). */
function diagAffine(sx: number, sy: number, sz: number): Float32Array {
  return new Float32Array([sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, -40, 17, 3, 1]);
}

function dataset(over: Partial<VolumeDataset> & { affine: Float32Array }): VolumeDataset {
  return {
    dims: [10, 8, 24],
    spacing: [1, 1, 1],
    isLabel: false,
    dtype: 'i16',
    inverseAffine: invert4(over.affine),
    ...over,
  } as unknown as VolumeDataset;
}

const layer = (slab: VolumeLayer['slab'], extra: Partial<VolumeLayer> = {}): VolumeLayer =>
  ({ kind: 'volume', slab, ...extra }) as VolumeLayer;

describe('slabTaps', () => {
  it('is the plain slice below one voxel, and for nonsense input', () => {
    for (const t of [0, 0.5, 0.999, -3, Number.NaN]) {
      expect(slabTaps(t, 1)).toEqual({ taps: 1, stepMm: 0, thicknessMm: 0 });
    }
    expect(slabTaps(5, 0).taps).toBe(1);
  });

  it('puts the outer taps at ±thickness/2, no further apart than a voxel', () => {
    // 6 mm on 1 mm voxels: taps at -3..3, one per voxel centre.
    expect(slabTaps(6, 1)).toEqual({ taps: 7, stepMm: 1, thicknessMm: 6 });
    // 5 mm: -2.5..2.5 in 1 mm steps, 6 taps.
    expect(slabTaps(5, 1)).toEqual({ taps: 6, stepMm: 1, thicknessMm: 5 });
    // 2.5 mm: ceil(2.5) + 1 = 4 taps, 2.5 / 3 apart.
    const t = slabTaps(2.5, 1);
    expect(t.taps).toBe(4);
    expect(t.stepMm).toBeCloseTo(2.5 / 3, 12);
    // Exactly one voxel: two taps, half a voxel either side.
    expect(slabTaps(1, 1)).toEqual({ taps: 2, stepMm: 1, thicknessMm: 1 });
  });

  it('caps the taps and clamps the thickness to (cap - 1) voxels', () => {
    expect(SLAB_MAX_TAPS).toBe(64);
    expect(slabTaps(63, 1)).toEqual({ taps: 64, stepMm: 1, thicknessMm: 63 });
    expect(slabTaps(200, 1)).toEqual({ taps: 64, stepMm: 1, thicknessMm: 63 });
    expect(slabTaps(200, 0.5)).toEqual({ taps: 64, stepMm: 0.5, thicknessMm: 31.5 });
    expect(slabTaps(Number.POSITIVE_INFINITY, 2)).toEqual({
      taps: 64,
      stepMm: 2,
      thicknessMm: 126,
    });
  });
});

describe('voxelAlongNormal', () => {
  const inv = invert4(diagAffine(1, 2, 3));
  it('is the spacing of the axis a canonical plane looks along', () => {
    expect(voxelAlongNormal(inv, [0, 0, 1])).toBeCloseTo(3, 6);
    expect(voxelAlongNormal(inv, [0, 1, 0])).toBeCloseTo(2, 6);
    expect(voxelAlongNormal(inv, [-1, 0, 0])).toBeCloseTo(1, 6);
  });
  it('is the spacing for any direction on an isotropic grid', () => {
    const iso = invert4(diagAffine(2, 2, 2));
    const s = Math.SQRT1_2;
    expect(voxelAlongNormal(iso, [s, s, 0])).toBeCloseTo(2, 6);
  });
  it('on an anisotropic grid, an oblique normal steps 1/|M^-1 n| mm per voxel', () => {
    // n = (0, 0.6, 0.8): M^-1 n = (0, 0.3, 0.8/3); |.| = sqrt(0.09 + 0.0711...) = 0.40139...
    expect(voxelAlongNormal(inv, [0, 0.6, 0.8])).toBeCloseTo(1 / Math.hypot(0.3, 0.8 / 3), 6);
  });
});

describe('slabUniforms', () => {
  it('turns millimetres along the normal into a texture-coordinate step', () => {
    const ds = dataset({ affine: diagAffine(1, 1, 2), spacing: [1, 1, 2] });
    // Axial on 2 mm slices, 6 mm: 4 taps 2 mm apart = one slice = 1/24 of the texture in z.
    const u = slabUniforms(layer({ mode: 'mean', thicknessMm: 6 }), ds, [0, 0, 1]);
    expect(u.mode).toBe(2);
    expect(u.taps).toBe(4);
    expect(u.step[0]).toBeCloseTo(0, 9);
    expect(u.step[1]).toBeCloseTo(0, 9);
    expect(u.step[2]).toBeCloseTo(1 / 24, 7);
    // Coronal on 1 mm rows: 7 taps, one row (1/8) apart.
    const c = slabUniforms(layer({ mode: 'min', thicknessMm: 6 }), ds, [0, 1, 0]);
    expect(c.mode).toBe(1);
    expect(c.taps).toBe(7);
    expect(c.step[1]).toBeCloseTo(1 / 8, 7);
    expect(slabUniforms(layer({ mode: 'max', thicknessMm: 6 }), ds, [0, 0, 1]).mode).toBe(0);
  });
});

describe('slabApplies', () => {
  const ds = dataset({ affine: diagAffine(1, 1, 1) });
  const slab = { mode: 'max', thicknessMm: 5 } as const;
  it('is off when the field is absent', () => {
    expect(slabApplies(layer(undefined), ds)).toBe(false);
    expect(slabApplies(layer(slab), ds)).toBe(true);
  });
  it('never applies to labels, tensor glyphs or RGB', () => {
    expect(slabApplies(layer(slab), { ...ds, isLabel: true })).toBe(false);
    expect(slabApplies(layer(slab), { ...ds, dtype: 'rgb24' })).toBe(false);
    expect(
      slabApplies(layer(slab, { tensor: { order: 'fsl', basis: 'fsl', stride: 1, minFA: 0 } }), ds)
    ).toBe(false);
  });
});

describe('slabRangeMm', () => {
  it('spans one smallest voxel to the cap in smallest voxels', () => {
    const spacing: vec3 = [0.8, 1, 3];
    expect(slabRangeMm(dataset({ affine: diagAffine(0.8, 1, 3), spacing }))).toEqual({
      min: 0.8,
      max: 63 * 0.8,
    });
  });
});
