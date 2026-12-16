/**
 * Where a standing solid stands (§7.2): the foot and outward normal of each point on the nearest open
 * mesh, from the worker's `seatPoints` op (§6.5.2). Pure functions; `derived/store.ts` runs the requests.
 */

import type { mat4, PointsLayer, vec3 } from '../scene/types';
import { invert4, transformPoint } from '../view/m4';

/** How far a point may be from a surface and still stand on it. */
export const SEAT_REACH_MM = 10;
/** The smallest patch whose triangles average into a point's normal; a larger point uses its radius. */
export const SEAT_PATCH_MM = 5;

/** 3 floats per point for `foot` and `normal`, 1 for `distance` (`Infinity` = out of reach). */
export interface Seat {
  foot: Float32Array;
  normal: Float32Array;
  distance: Float32Array;
}

export function positionsOf(layer: PointsLayer): Float32Array {
  const pts = layer.points ?? [];
  const out = new Float32Array(pts.length * 3);
  pts.forEach((p, i) => out.set(p.position, i * 3));
  return out;
}

export function centroidOf(positions: Float32Array): vec3 {
  const n = positions.length / 3;
  const c: vec3 = [0, 0, 0];
  for (let i = 0; i < n; i += 1)
    for (let k = 0; k < 3; k += 1) c[k] = (c[k] as number) + (positions[i * 3 + k] as number) / n;
  return c;
}

/** Every point where it is, facing away from the middle of the points (+Z for a lone point). */
export function fallbackSeat(positions: Float32Array): Seat {
  const n = positions.length / 3;
  const c = centroidOf(positions);
  const normal = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 1) {
    const d = [0, 1, 2].map((k) => (positions[i * 3 + k] as number) - (c[k] as number));
    const l = Math.hypot(d[0] as number, d[1] as number, d[2] as number);
    normal.set(l > 1e-6 ? d.map((x) => x / l) : [0, 0, 1], i * 3);
  }
  return {
    foot: positions.slice(),
    normal,
    distance: new Float32Array(n).fill(Infinity),
  };
}

function median(values: Float32Array): number {
  if (values.length === 0) return Infinity;
  const s = Float32Array.from(values).sort();
  return s[(s.length - 1) >> 1] as number;
}

/**
 * The candidate with the smallest median distance, with its out-of-reach points (and any the
 * candidate left non-finite) replaced by the fallback. `null` candidates are meshes that failed.
 */
export function chooseSeat(
  positions: Float32Array,
  candidates: (Seat | null)[],
  reach = SEAT_REACH_MM
): Seat {
  const fallback = fallbackSeat(positions);
  let best: Seat | null = null;
  let bestMedian = Infinity;
  for (const c of candidates) {
    if (c === null) continue;
    const m = median(c.distance);
    if (best === null || m < bestMedian) {
      best = c;
      bestMedian = m;
    }
  }
  if (best === null) return fallback;
  const out: Seat = {
    foot: best.foot.slice(),
    normal: best.normal.slice(),
    distance: best.distance.slice(),
  };
  for (let i = 0; i < out.distance.length; i += 1) {
    const d = out.distance[i] as number;
    if (d <= reach) continue;
    out.foot.set(fallback.foot.subarray(i * 3, i * 3 + 3), i * 3);
    out.normal.set(fallback.normal.subarray(i * 3, i * 3 + 3), i * 3);
    out.distance[i] = Infinity;
  }
  return out;
}

/** World points into a mesh's own frame (`MeshDataset.transform` maps that frame to world). */
export function toMeshFrame(transform: mat4, positions: Float32Array): Float32Array {
  const inv = invert4(transform);
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    out.set(
      transformPoint(inv, [
        positions[i] as number,
        positions[i + 1] as number,
        positions[i + 2] as number,
      ]),
      i
    );
  }
  return out;
}

/** A seat computed in a mesh's frame, back to world: feet by `transform`, normals by its inverse transpose. */
export function seatToWorld(transform: mat4, seat: Seat, positions: Float32Array): Seat {
  const inv = invert4(transform);
  const foot = new Float32Array(seat.foot.length);
  const normal = new Float32Array(seat.normal.length);
  const distance = new Float32Array(seat.distance.length);
  for (let i = 0; i < seat.distance.length; i += 1) {
    const o = i * 3;
    const f = transformPoint(transform, [
      seat.foot[o] as number,
      seat.foot[o + 1] as number,
      seat.foot[o + 2] as number,
    ]);
    foot.set(f, o);
    const nx = seat.normal[o] as number;
    const ny = seat.normal[o + 1] as number;
    const nz = seat.normal[o + 2] as number;
    // inverse transpose: row k of inv · n
    const w = [0, 1, 2].map(
      (k) =>
        (inv[k * 4] as number) * nx +
        (inv[k * 4 + 1] as number) * ny +
        (inv[k * 4 + 2] as number) * nz
    );
    const l = Math.hypot(w[0] as number, w[1] as number, w[2] as number) || 1;
    normal.set(
      w.map((x) => x / l),
      o
    );
    // Re-measured in world mm, so a scaling transform cannot change what `reach` means.
    distance[i] = Number.isFinite(seat.distance[i] as number)
      ? Math.hypot(
          f[0] - (positions[o] as number),
          f[1] - (positions[o + 1] as number),
          f[2] - (positions[o + 2] as number)
        )
      : Infinity;
  }
  return { foot, normal, distance };
}

/** The patch radius per point: the larger of {@link SEAT_PATCH_MM} and the point's own radius. */
export function patchOf(layer: PointsLayer): Float32Array {
  const pts = layer.points ?? [];
  return Float32Array.from(pts, (p) => Math.max(SEAT_PATCH_MM, p.radiusMm ?? layer.radiusMm));
}
