/**
 * The shared templates of §7.2's three standing solids — `disc`, `eeg-electrode`, `stim-electrode`.
 *
 * Each is a profile of revolution in units of the point's radius R, axis +Z, foot on the skin at
 * z = 0 and a skirt to z = −0.15 so that no gap shows where a curved scalp falls away under a flat
 * foot. Built once per engine and instanced (§7.4's rule for templates); nothing here is per point.
 * The sizes follow the two electrode models used in the maintainer's source-reconstruction work,
 * redrawn from their dimensions; no mesh is copied (docs/DECISIONS.md, 2026-12-16).
 */

import type { PointShape } from '../scene/types';
import { SOLID_SLICE_NODES } from '../shaders/solids';

export type SolidShape = Exclude<PointShape, 'sphere' | 'dot'>;

export function isSolidShape(shape: PointShape | undefined): shape is SolidShape {
  return shape === 'disc' || shape === 'eeg-electrode' || shape === 'stim-electrode';
}

/** Segments around the axis. */
export const SOLID_SIDES = 32;
/** Floats per template vertex: position.xyz, normal.xyz, tone. */
export const SOLID_VERTEX_FLOATS = 7;
/** How far below the foot the hidden skirt reaches, in R. */
export const SOLID_SKIRT = 0.15;

/**
 * Tones, resolved in `shaders/solids.ts`: 0 the point's colour, 1 the black housing, 2 a darker
 * shade of the point's colour, 3 the dark ring.
 */
type Tone = 0 | 1 | 2 | 3;

/** One profile node: radius, height, the tone of the segment that starts here, smooth joint. */
type Node = [r: number, z: number, tone: Tone, smooth?: 1];

const S = -SOLID_SKIRT;

/** Dome of the stimulation electrode's back: 0.055 R above its rim inside the 0.86 R housing. */
function dome(rim: number, z0: number, rise: number, tone: Tone): Node[] {
  return [0.8, 0.6, 0.4, 0.2, 0].map((f) => [rim * f, z0 + rise * (1 - f * f), tone, 1] as Node);
}

/**
 * Bottom axis → outward → up the side → inward over the top → top axis. Heights in R. The base is
 * in the point's colour too: through a see-through head it is all one sees of a far electrode.
 */
export const SOLID_PROFILES: Record<SolidShape, Node[]> = {
  // A coin, 0.16 R high with a small bevel: top in the point's colour, edge a darker shade of it.
  disc: [
    [0, S, 0],
    [1, S, 2],
    [1, 0.125, 2],
    [0.965, 0.16, 0],
    [0, 0.16, 0],
  ],
  // Black flared foot, a 0.97 R cap with a stepped rim, a dark ring on top. 1.2 R high: 10 mm across
  // and 6 mm tall at the app's R = 5.
  'eeg-electrode': [
    [0, S, 0],
    [0.86, S, 1],
    [1, S, 1],
    [1, 0, 1, 1],
    [0.985, 0.065, 1, 1],
    [0.94, 0.125, 1, 1],
    [0.86, 0.2, 1, 1],
    [0.77, 0.29, 1, 1],
    [0.7, 0.39, 1, 1],
    [0.66, 0.5, 0],
    [0.93, 0.5, 0, 1],
    [0.97, 0.555, 0, 1],
    [0.97, 0.985, 0, 1],
    [0.955, 1.05, 0, 1],
    [0.93, 1.075, 0],
    [0.9, 1.075, 0, 1],
    [0.9, 1.15, 0, 1],
    [0.88, 1.2, 0],
    [0.81, 1.2, 3],
    [0.7, 1.2, 0],
    [0, 1.2, 0],
  ],
  // The stimulation electrode, 12.6 mm across at R = 6.3: a black housing ring 0.35 R high
  // around a slightly domed back in the point's colour.
  'stim-electrode': [
    [0, S, 0],
    [0.86, S, 1],
    [1, S, 1],
    [1, 0.31, 1, 1],
    [0.985, 0.34, 1, 1],
    [0.96, 0.35, 1],
    [0.89, 0.35, 1, 1],
    [0.865, 0.335, 1, 1],
    [0.86, 0.31, 1],
    [0.86, 0.24, 0],
    ...dome(0.86, 0.24, 0.055, 0),
  ],
};

/** The top of each solid above the skin, in R — what a side view's silhouette height is. */
export function solidHeight(shape: SolidShape): number {
  return Math.max(...SOLID_PROFILES[shape].map((n) => n[1]));
}

export interface SolidTemplate {
  /** Interleaved {@link SOLID_VERTEX_FLOATS} per vertex, non-indexed triangles. */
  data: Float32Array;
  vertexCount: number;
}

/** The profile revolved into triangles, with profile normals smoothed across `smooth` joints. */
export function buildSolid(shape: SolidShape, sides = SOLID_SIDES): SolidTemplate {
  const nodes = SOLID_PROFILES[shape];
  // Segment normals in the (r, z) plane: tangent (dr, dz) → outward (dz, −dr).
  const segN: [number, number][] = [];
  for (let i = 0; i + 1 < nodes.length; i += 1) {
    const a = nodes[i] as Node;
    const b = nodes[i + 1] as Node;
    const dr = b[0] - a[0];
    const dz = b[1] - a[1];
    const l = Math.hypot(dr, dz) || 1;
    segN.push([dz / l, -dr / l]);
  }
  const jointN = (seg: number, node: number): [number, number] => {
    const own = segN[seg] as [number, number];
    const n = nodes[node] as Node;
    const other = node === seg ? seg - 1 : seg + 1;
    const o = segN[other];
    // A segment's tone is its start node's; a joint is smooth only between two segments of one tone.
    if (n[3] !== 1 || o === undefined || (nodes[seg] as Node)[2] !== (nodes[other] as Node)[2])
      return own;
    const r = own[0] + o[0];
    const z = own[1] + o[1];
    const l = Math.hypot(r, z) || 1;
    return [r / l, z / l];
  };
  const out: number[] = [];
  const vert = (
    r: number,
    z: number,
    nr: number,
    nz: number,
    c: number,
    s: number,
    t: Tone
  ): void => {
    out.push(r * c, r * s, z, nr * c, nr * s, nz, t);
  };
  for (let i = 0; i < segN.length; i += 1) {
    const a = nodes[i] as Node;
    const b = nodes[i + 1] as Node;
    if (a[0] === b[0] && a[1] === b[1]) continue;
    const na = jointN(i, i);
    const nb = jointN(i, i + 1);
    const tone = a[2];
    for (let k = 0; k < sides; k += 1) {
      const t0 = (k / sides) * Math.PI * 2;
      const t1 = ((k + 1) / sides) * Math.PI * 2;
      const c0 = Math.cos(t0);
      const s0 = Math.sin(t0);
      const c1 = Math.cos(t1);
      const s1 = Math.sin(t1);
      vert(a[0], a[1], na[0], na[1], c0, s0, tone);
      vert(b[0], b[1], nb[0], nb[1], c0, s0, tone);
      vert(b[0], b[1], nb[0], nb[1], c1, s1, tone);
      vert(a[0], a[1], na[0], na[1], c0, s0, tone);
      vert(b[0], b[1], nb[0], nb[1], c1, s1, tone);
      vert(a[0], a[1], na[0], na[1], c1, s1, tone);
    }
  }
  const data = new Float32Array(out);
  return { data, vertexCount: data.length / SOLID_VERTEX_FLOATS };
}

/** The most profile nodes the slice program takes. */
export const SOLID_SLICE_MAX_NODES = SOLID_SLICE_NODES;

/**
 * Where a cut through each solid is the housing, in R: below `below` up the axis or outside
 * `outside` from it. The EEG electrode's flared foot under its cap, the stimulation electrode's ring.
 */
export const SOLID_HOUSING: Record<SolidShape, { below: number; outside: number }> = {
  disc: { below: -1, outside: 2 },
  'eeg-electrode': { below: 0.5, outside: 2 },
  'stim-electrode': { below: -1, outside: 0.86 },
};

/**
 * The profile as the slice program reads it, (r, z) per node: a slice draws the solid's
 * cross-section from these, so the 2D cut and the 3D mesh are one shape.
 */
export function solidSliceProfile(shape: SolidShape): { nodes: Float32Array; count: number } {
  const p = SOLID_PROFILES[shape];
  if (p.length > SOLID_SLICE_MAX_NODES) throw new Error(`${shape}: profile has too many nodes`);
  const nodes = new Float32Array(SOLID_SLICE_MAX_NODES * 2);
  p.forEach((n, i) => {
    nodes[i * 2] = n[0];
    nodes[i * 2 + 1] = n[1];
  });
  return { nodes, count: p.length };
}

/**
 * The radius, in R, of the smallest sphere about the solid's middle (half its height up the axis)
 * that holds everything above the skin — what a slice culls by and rings, hits and lifts names at.
 */
export function solidBound(shape: SolidShape): number {
  const mid = solidHeight(shape) / 2;
  const p = SOLID_PROFILES[shape];
  // Farthest at a node or where a segment leaves the skin: distance is convex along a segment.
  const at: [number, number][] = p.filter((n) => n[1] >= 0).map((n) => [n[0], n[1]]);
  for (let i = 0; i + 1 < p.length; i += 1) {
    const [ra, za] = p[i] as Node;
    const [rb, zb] = p[i + 1] as Node;
    if (za < 0 !== zb < 0) at.push([ra + ((0 - za) / (zb - za)) * (rb - ra), 0]);
  }
  return Math.max(...at.map(([r, z]) => Math.hypot(r, z - mid)));
}
