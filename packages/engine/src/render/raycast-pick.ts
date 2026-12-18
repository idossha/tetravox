/**
 * §7.3.1's raycast, picked (§7.2.3, §7.5): the world point a click on a volume render lands on.
 *
 * One ray on the CPU over `VolumeDataset.data`, the array §4.3 keeps on the UI thread for probes:
 * at most `RAYCAST_MAX_STEPS` samples, which is a probe, not geometry. The ray set-up, step count,
 * gate and ramp are `raycast-math.ts`, the same statements the shader transliterates, and the gate's
 * numbers are `bindSliceSampling`'s, so the pick cannot land where the picture shows nothing.
 */

import type { BakedLut } from '../color/colormaps';
import { lutSample } from '../color/colormaps';
import type { mat4, vec3, VolumeDataset, VolumeLayer } from '../scene/types';
import { transformPoint } from '../view/m4';
import { clearBelow } from './passes/slice';
import {
  applyGate,
  raycastOpacity,
  raycastPickStep,
  raycastStepMm,
  raycastSteps,
  rayThroughBox,
} from './raycast-math';
import type { ValueGate } from './raycast-math';
import { frameSamples } from '../datasets/frames';

/** The shader's finite stand-in for an unbounded threshold edge (`passes/slice.ts`). */
const UNBOUNDED = 1e30;

export interface RaycastPickInput {
  layer: VolumeLayer;
  ds: VolumeDataset;
  /** The texture's filter after §7.1's veto: what `bindSliceSampling` chose. */
  linear: boolean;
  /** The LUT baked from the render's own window (`raycastScale`). */
  lut: BakedLut;
}

/**
 * The world point and ray parameter a click at `ndc` lands on, or `null` when that pixel of the
 * render draws nothing. `tEnd` ends the ray earlier (opaque geometry nearer than the box's far side);
 * `minAlpha` is the least pixel alpha, before layer opacity, that picks.
 */
export function raycastPick(
  input: RaycastPickInput,
  invViewProj: mat4,
  ndc: [number, number],
  tEnd: number,
  minAlpha: number
): { world: vec3; t: number } | null {
  const { layer, ds, linear, lut } = input;
  const box = rayThroughBox(invViewProj, ds.inverseAffine, ds.dims, ndc);
  if (box === null) return null;
  const t1 = Math.min(box.t1, tEnd);
  if (t1 <= box.t0) return null;
  const pNear = transformPoint(invViewProj, [ndc[0], ndc[1], -1]);
  const pFar = transformPoint(invViewProj, [ndc[0], ndc[1], 1]);
  const lenMm = (box.lengthMm * (t1 - box.t0)) / (box.t1 - box.t0);
  const n = raycastSteps(lenMm, raycastStepMm(ds.spacing));
  const dt = (t1 - box.t0) / n;
  const vNear = transformPoint(ds.inverseAffine, pNear);
  const vFar = transformPoint(ds.inverseAffine, pFar);
  const at = (t: number, k: number): number =>
    (vNear[k] ?? 0) + ((vFar[k] ?? 0) - (vNear[k] ?? 0)) * t;

  const t = layer.threshold;
  const gate: ValueGate = {
    clearBelow: clearBelow(layer, ds),
    lo: Number.isFinite(t.lo) ? t.lo : -UNBOUNDED,
    hi: Number.isFinite(t.hi) ? t.hi : UNBOUNDED,
    softEdge: Math.max(0, t.softEdge),
    hide: t.mode === 'hide',
    symmetric: t.symmetric,
    clipMax: Number.isFinite(lut.clipMax) ? lut.clipMax : UNBOUNDED,
  };
  const value = voxelSampler(ds, layer.volumeIndex, linear);
  const step = raycastPickStep(
    n,
    (i) => {
      const ti = box.t0 + (i + 0.5) * dt;
      const g = applyGate(value(at(ti, 0), at(ti, 1), at(ti, 2)), gate);
      return g === null ? null : { v: g.v, alpha: (g.alpha * lutSample(lut, g.v)[3]) / 255 };
    },
    layer.raycast?.mode === 'composite' ? { ramp: raycastOpacity(layer), stepMm: lenMm / n } : null,
    minAlpha
  );
  if (step === null) return null;
  const tHit = box.t0 + (step + 0.5) * dt;
  const world: vec3 = [0, 1, 2].map(
    (k) => (pNear[k] ?? 0) + ((pFar[k] ?? 0) - (pNear[k] ?? 0)) * tHit
  ) as vec3;
  return { world, t: tHit };
}

/**
 * The value at a voxel coordinate as the texture returns it: clamped to the edge, nearest or
 * trilinear, in physical units. `NEAREST` picks texel `floor(i + 0.5)`.
 */
function voxelSampler(
  ds: VolumeDataset,
  frame: number,
  linear: boolean
): (x: number, y: number, z: number) => number {
  const [nx, ny, nz] = ds.dims.map((d) => Math.max(1, Math.trunc(d))) as [number, number, number];
  // A framed series' frame that has not arrived reads as 0, like a voxel outside the volume.
  const { data, base } = frameSamples(ds, frame) ?? { data: new Uint8Array(0), base: 0 };
  const { sclSlope, sclInter } = ds;
  const at = (i: number, j: number, k: number): number =>
    Number(data[base + (k * ny + j) * nx + i] ?? 0) * sclSlope + sclInter;
  const clamp = (v: number, n: number): number => Math.min(n - 1, Math.max(0, v));
  return (x, y, z) => {
    const cx = clamp(x, nx);
    const cy = clamp(y, ny);
    const cz = clamp(z, nz);
    if (!linear)
      return at(
        clamp(Math.floor(x + 0.5), nx),
        clamp(Math.floor(y + 0.5), ny),
        clamp(Math.floor(z + 0.5), nz)
      );
    const i0 = Math.floor(cx);
    const j0 = Math.floor(cy);
    const k0 = Math.floor(cz);
    const i1 = Math.min(i0 + 1, nx - 1);
    const j1 = Math.min(j0 + 1, ny - 1);
    const k1 = Math.min(k0 + 1, nz - 1);
    const fx = cx - i0;
    const fy = cy - j0;
    const fz = cz - k0;
    const lx = (j: number, k: number): number => at(i0, j, k) * (1 - fx) + at(i1, j, k) * fx;
    const c0 = lx(j0, k0) * (1 - fy) + lx(j1, k0) * fy;
    const c1 = lx(j0, k1) * (1 - fy) + lx(j1, k1) * fy;
    return c0 * (1 - fz) + c1 * fz;
  };
}
