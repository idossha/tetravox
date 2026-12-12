/**
 * §4.7's framing (2026-12-12): `contentBounds`, `layerFrameBounds` and `framedSliceCamera`. Every
 * expected box is written from the fixture's construction — which voxels were filled and the affine
 * that places them — not read back from the code under test.
 */

import { describe, expect, it } from 'vitest';
import type { Layer, VolumeDataset } from '../scene/types';
import { contentBounds, framedSliceCamera, layerFrameBounds } from './frame';

/** 20 × 10 × 8 voxels of 2 mm, origin (−10, 5, 0): voxel (i,j,k) → (−10 + 2i, 5 + 2j, 2k). */
function volume(fill: (i: number, j: number, k: number) => number, plateau = true): VolumeDataset {
  const dims: [number, number, number] = [20, 10, 8];
  const data = new Float32Array(20 * 10 * 8);
  for (let k = 0; k < 8; k += 1)
    for (let j = 0; j < 10; j += 1)
      for (let i = 0; i < 20; i += 1) data[(k * 10 + j) * 20 + i] = fill(i, j, k);
  return {
    kind: 'volume',
    dims,
    dtype: 'f32',
    data,
    sclSlope: 1,
    sclInter: 0,
    isLabel: false,
    gpu: { format: 'R32F' },
    affine: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, -10, 5, 0, 1],
    bounds: { min: [-10, 5, 0], max: [28, 23, 14] },
    // A plateau is `p1 === p5` (`hasBackgroundFill`); without one the whole box is the content.
    stats: { min: 0, max: 100, percentiles: { '1': 0, '5': plateau ? 0 : 3 } },
  } as unknown as VolumeDataset;
}

describe('contentBounds', () => {
  it('is the box of the voxels above the background plateau, in world mm', () => {
    // Filled: i 5..9, j 2..3, k 1..6.
    const ds = volume((i, j, k) =>
      i >= 5 && i <= 9 && j >= 2 && j <= 3 && k >= 1 && k <= 6 ? 50 : 0
    );
    expect(contentBounds(ds)).toEqual({ min: [0, 9, 2], max: [8, 11, 12] });
  });

  it('is the dataset box for a volume with no plateau or nothing above it', () => {
    expect(contentBounds(volume(() => 50, false)).min).toEqual([-10, 5, 0]);
    expect(contentBounds(volume(() => 0))).toEqual({ min: [-10, 5, 0], max: [28, 23, 14] });
  });
});

describe('layerFrameBounds', () => {
  it('frames a point set on its points, padded by the radius, whatever its dataset box says', () => {
    const layer = {
      kind: 'points',
      radiusMm: 4,
      points: [{ position: [80, 0, 20] }, { position: [-80, 10, 60] }],
    } as unknown as Layer;
    const empty = { kind: 'mesh', bounds: { min: [0, 0, 0], max: [0, 0, 0] } } as never;
    expect(layerFrameBounds(layer, empty)).toEqual({ min: [-84, -4, 16], max: [84, 14, 64] });
  });
});

describe('framedSliceCamera', () => {
  const box = {
    min: [0, 9, 2] as [number, number, number],
    max: [8, 11, 12] as [number, number, number],
  };
  it('fits the in-plane extent of the box and centres it, from the anchor', () => {
    // Axial: right = +x, up = +y. Box 8 × 2 mm in 100 × 50 px at 94 %: max(8/94, 2/47) = 8/94.
    const cam = framedSliceCamera(
      { normal: [0, 0, 1], up: [0, 1, 0] },
      box,
      [1, 1, 1],
      false,
      100,
      50
    );
    expect(cam.mmPerPx).toBeCloseTo(8 / 94, 9);
    expect(cam.center).toEqual([3, 9]);
    // Coronal: right = +x, up = +z. 8 × 10 mm: max(8/94, 10/47) = 10/47.
    const cor = framedSliceCamera(
      { normal: [0, 1, 0], up: [0, 0, 1] },
      box,
      [4, 10, 7],
      false,
      100,
      50
    );
    expect(cor.mmPerPx).toBeCloseTo(10 / 47, 9);
    expect(cor.center).toEqual([0, 0]);
  });
});
