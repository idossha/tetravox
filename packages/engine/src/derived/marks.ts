/**
 * Mark arithmetic (2026-12-12): what a §4.5 `Mark` means, pure — a lasso's area, its label, and the
 * decimation that keeps a freehand stroke to a few hundred points.
 */

import type { Mark, vec3 } from '../scene/types';

/**
 * The area a closed polygon encloses, in mm², measured in the plane whose unit normal is `normal`.
 *
 * The shoelace formula in the plane's own 2D coordinates: project onto an orthonormal in-plane
 * basis `(u, v)` and sum `x_i y_{i+1} − x_{i+1} y_i`. Self-intersecting outlines get the signed
 * shoelace sum's magnitude, as every shoelace does.
 */
export function polygonAreaMm2(points: readonly vec3[], normal: vec3): number {
  const [u, v] = planeBasis(normal);
  let twice = 0;
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i] as vec3;
    const q = points[(i + 1) % points.length] as vec3;
    const px = dot(p, u);
    const py = dot(p, v);
    const qx = dot(q, u);
    const qy = dot(q, v);
    twice += px * qy - qx * py;
  }
  return Math.abs(twice) / 2;
}

/** The overlay's lasso label, in the bitmap font's alphabet (`MM^2`, as `MM` and `DEG` are). */
export function formatMarkArea(mark: Pick<Mark, 'points' | 'normal'>): string {
  return `${polygonAreaMm2(mark.points, mark.normal).toFixed(1)} MM^2`;
}

/** The same number for §8's panel. */
export function formatMarkAreaHtml(mark: Pick<Mark, 'points' | 'normal'>): string {
  return `${polygonAreaMm2(mark.points, mark.normal).toFixed(1)} mm²`;
}

/** A stroke's moves closer than this (CSS px) to the last kept point are skipped while drawing. */
export const STROKE_STEP_PX = 2;
/** {@link decimateStroke}'s tolerance on release, CSS px: no dropped point was further off. */
export const STROKE_TOLERANCE_PX = 1;
/** An arrow shorter than this (CSS px) was a click, and leaves nothing. */
export const ARROW_MIN_PX = 4;

/** At most this many points survive {@link decimateStroke}. */
export const MAX_STROKE_POINTS = 400;

/**
 * Which points of a screen-space stroke to keep: Ramer–Douglas–Peucker at `tolPx`, so no dropped
 * point was further than `tolPx` from the kept outline, and the tolerance doubled until at most
 * `max` points remain. Returns indices into `pts`, first and last always kept.
 */
export function decimateStroke(
  pts: readonly (readonly [number, number])[],
  tolPx: number,
  max = MAX_STROKE_POINTS
): number[] {
  if (pts.length <= 2) return pts.map((_, i) => i);
  // RDP's split points do not depend on the tolerance, only whether to split, so one pass records
  // each point's deviation capped by its ancestors'; RDP at `tol` keeps exactly the points above it.
  // Re-running RDP per doubling was O(n²) a pass on a zigzag, and this runs on the UI thread.
  const dev = new Float64Array(pts.length);
  dev[0] = Infinity;
  dev[pts.length - 1] = Infinity;
  const stack: [number, number, number][] = [[0, pts.length - 1, Infinity]];
  while (stack.length > 0) {
    const [a, b, cap] = stack.pop() as [number, number, number];
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i += 1) {
      const d = segmentDistance(pts[i]!, pts[a]!, pts[b]!);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at >= 0 && worst > tolPx) {
      const d = Math.min(worst, cap);
      dev[at] = d;
      stack.push([a, at, d], [at, b, d]);
    }
  }
  for (let tol = tolPx; ; tol *= 2) {
    const out: number[] = [];
    dev.forEach((d, i) => {
      if (d > tol) out.push(i);
    });
    if (out.length <= max) return out;
  }
}

function segmentDistance(
  p: readonly [number, number],
  a: readonly [number, number],
  b: readonly [number, number]
): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t =
    len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function dot(a: vec3, b: vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Any orthonormal `(u, v)` spanning the plane of unit normal `n`. */
function planeBasis(normal: vec3): [vec3, vec3] {
  const n = normalize(normal);
  // Cross with the world axis least aligned with n, so the cross is never near zero.
  const ax: vec3 =
    Math.abs(n[0]) <= Math.abs(n[1]) && Math.abs(n[0]) <= Math.abs(n[2])
      ? [1, 0, 0]
      : Math.abs(n[1]) <= Math.abs(n[2])
        ? [0, 1, 0]
        : [0, 0, 1];
  const u = normalize(cross(n, ax));
  return [u, cross(n, u)];
}

function cross(a: vec3, b: vec3): vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(a: vec3): vec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
}
