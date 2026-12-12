/**
 * §7.3.1's ray set-up on the CPU — the statement `shaders/raycast.ts` transliterates, pinned by
 * `raycast-math.test.ts`.
 */

import type { mat4, Scale, vec3, VolumeLayer, VolumeRaycastOpacity } from '../scene/types';

/** The wanted step: half the smallest voxel edge, in mm (§7.3.1). */
export function raycastStepMm(spacing: vec3): number {
  return 0.5 * Math.min(Math.abs(spacing[0]), Math.abs(spacing[1]), Math.abs(spacing[2]));
}

function mulPoint(m: mat4, p: vec3): vec3 {
  const w = (m[3] ?? 0) * p[0] + (m[7] ?? 0) * p[1] + (m[11] ?? 0) * p[2] + (m[15] ?? 0);
  const out: vec3 = [0, 0, 0];
  for (let r = 0; r < 3; r += 1)
    out[r] =
      ((m[r] ?? 0) * p[0] + (m[4 + r] ?? 0) * p[1] + (m[8 + r] ?? 0) * p[2] + (m[12 + r] ?? 0)) / w;
  return out;
}

/**
 * One pane pixel's ray through a volume's box. `ndc` is the pixel centre in `[-1, 1]²`; the ray runs
 * from the near plane (`t = 0`) to the far plane (`t = 1`). Returns the `[t0, t1]` the ray spends
 * inside the box — the voxel-centre lattice padded by half a voxel, i.e. texture space `[0,1]³` —
 * and its length in mm, or `null` when it misses. Column-major matrices, as everywhere in §3.
 */
export function rayThroughBox(
  invViewProj: mat4,
  invAffine: mat4,
  dims: vec3,
  ndc: [number, number]
): { t0: number; t1: number; lengthMm: number } | null {
  const pNear = mulPoint(invViewProj, [ndc[0], ndc[1], -1]);
  const pFar = mulPoint(invViewProj, [ndc[0], ndc[1], 1]);
  const tc = (p: vec3): vec3 => {
    const v = mulPoint(invAffine, p);
    return [(v[0] + 0.5) / dims[0], (v[1] + 0.5) / dims[1], (v[2] + 0.5) / dims[2]];
  };
  const a = tc(pNear);
  const b = tc(pFar);
  let t0 = 0;
  let t1 = 1;
  for (let k = 0; k < 3; k += 1) {
    const ak = a[k] ?? 0;
    const raw = (b[k] ?? 0) - ak;
    const d = Math.abs(raw) < 1e-12 ? 1e-12 : raw;
    const lo = (0 - ak) / d;
    const hi = (1 - ak) / d;
    t0 = Math.max(t0, Math.min(lo, hi));
    t1 = Math.min(t1, Math.max(lo, hi));
  }
  if (t1 <= t0) return null;
  const len = Math.hypot(pFar[0] - pNear[0], pFar[1] - pNear[1], pFar[2] - pNear[2]);
  return { t0, t1, lengthMm: len * (t1 - t0) };
}

/** The default ramp: from a quarter of the way up the layer's window to its top, at 0.1 per mm. */
export function defaultRaycastOpacity(scale: Scale): VolumeRaycastOpacity {
  const [lo, hi] = scale.kind === 'linear' ? [scale.lo, scale.hi] : [scale.min, scale.max];
  return { lo: lo + 0.25 * (hi - lo), hi, max: 0.1 };
}

/** The window a raycast colours through: its own `scale`, else the layer's (§4.4). */
export function raycastScale(layer: VolumeLayer): Scale {
  return layer.raycast?.scale ?? layer.scale;
}

/** The ramp a composite draws with: the layer's own, else the default from the render's window. */
export function raycastOpacity(layer: VolumeLayer): VolumeRaycastOpacity {
  return layer.raycast?.opacity ?? defaultRaycastOpacity(raycastScale(layer));
}

/** The ramp at `v`: opacity per millimetre. `hi <= lo` is a step at `lo`. */
export function rampOpacity(v: number, r: VolumeRaycastOpacity): number {
  const max = Math.min(1, Math.max(0, r.max));
  if (r.hi <= r.lo) return v >= r.lo ? max : 0;
  return max * Math.min(1, Math.max(0, (v - r.lo) / (r.hi - r.lo)));
}

/** Opacity correction: the alpha of `stepMm` of material whose 1 mm opacity is `perMm`. */
export function stepAlpha(perMm: number, stepMm: number): number {
  return perMm >= 1 ? 1 : 1 - Math.pow(1 - perMm, stepMm);
}
