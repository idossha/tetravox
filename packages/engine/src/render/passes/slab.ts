/**
 * §7.3's thick-slab projection, the CPU half: how many taps a slab takes along the plane normal and
 * how far apart, sent to `SLAB_DECODE` (`shaders/chunks/slab.ts`) as uniforms. The shader only
 * walks the taps; every decision is made here, where it can be unit-tested.
 */

import { SLAB_MAX_TAPS } from '../../shaders/chunks/slab';
import type { mat4, vec3, VolumeDataset, VolumeLayer } from '../../scene/types';

export { SLAB_MAX_TAPS };

export interface SlabTaps {
  /** 1 = the plain slice: a single tap on the plane. */
  taps: number;
  /** World mm between neighbouring taps; 0 when `taps` is 1. */
  stepMm: number;
  /** The thickness actually covered, first tap to last: the request, clamped by the cap. */
  thicknessMm: number;
}

/**
 * Taps across `thicknessMm` centred on the plane, the outer two exactly at ±thickness/2, spaced at
 * most `voxelMm` apart so no voxel along the normal is stepped over. Below one voxel it is the plain
 * slice; above `(SLAB_MAX_TAPS − 1)` voxels the thickness is clamped.
 */
export function slabTaps(thicknessMm: number, voxelMm: number): SlabTaps {
  if (!(thicknessMm >= voxelMm) || !(voxelMm > 0)) return { taps: 1, stepMm: 0, thicknessMm: 0 };
  const covered = Math.min(thicknessMm, (SLAB_MAX_TAPS - 1) * voxelMm);
  // The 1e-6 keeps a thickness of exactly k voxels at k + 1 taps despite float noise in voxelMm.
  const taps = Math.min(SLAB_MAX_TAPS, Math.ceil(covered / voxelMm - 1e-6) + 1);
  return { taps, stepMm: covered / (taps - 1), thicknessMm: covered };
}

/** `M⁻¹ · n`: voxel index units moved per world mm along `normal` (a direction, so no translation). */
function voxelsPerMm(inv: mat4, n: vec3): vec3 {
  const m = (i: number): number => inv[i] ?? 0;
  return [
    m(0) * n[0] + m(4) * n[1] + m(8) * n[2],
    m(1) * n[0] + m(5) * n[1] + m(9) * n[2],
    m(2) * n[0] + m(6) * n[1] + m(10) * n[2],
  ];
}

/** World mm per voxel step along `normal` — the spacing of that axis on a canonical plane. */
export function voxelAlongNormal(inverseAffine: mat4, normal: vec3): number {
  const [x, y, z] = voxelsPerMm(inverseAffine, normal);
  return 1 / Math.hypot(x, y, z);
}

/** Whether this layer draws as a slab at all: scalar, not RGB, not tensor glyphs, a slab set. */
export function slabApplies(layer: VolumeLayer, ds: VolumeDataset): boolean {
  return (
    layer.slab !== undefined &&
    !ds.isLabel &&
    layer.tensor === undefined &&
    ds.dtype !== 'rgb24' &&
    ds.dtype !== 'rgba32'
  );
}

export interface SlabUniforms {
  /** 0 = max, 1 = min, 2 = mean (`SLAB_DECODE`). */
  mode: number;
  taps: number;
  /** Texture-coordinate step between taps. */
  step: vec3;
}

/** The uniforms of one (layer, plane) slab draw; `normal` is the plane's unit world normal. */
export function slabUniforms(layer: VolumeLayer, ds: VolumeDataset, normal: vec3): SlabUniforms {
  const slab = layer.slab;
  const mode = slab?.mode === 'min' ? 1 : slab?.mode === 'mean' ? 2 : 0;
  const per = voxelsPerMm(ds.inverseAffine, normal);
  const { taps, stepMm } = slabTaps(slab?.thicknessMm ?? 0, 1 / Math.hypot(...per));
  return {
    mode,
    taps,
    step: [
      (per[0] * stepMm) / ds.dims[0],
      (per[1] * stepMm) / ds.dims[1],
      (per[2] * stepMm) / ds.dims[2],
    ],
  };
}

/** The thickness field's range in the panel: one smallest voxel up to the cap in smallest voxels. */
export function slabRangeMm(ds: VolumeDataset): { min: number; max: number } {
  const v = Math.min(...ds.spacing);
  return { min: v, max: (SLAB_MAX_TAPS - 1) * v };
}
