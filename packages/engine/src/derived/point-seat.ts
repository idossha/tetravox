/**
 * Where a standing solid stands (§7.2): the foot and outward normal of each point on the open
 * meshes, from the worker's `seatPoints` op (§6.5.2), and what follows the drawn solid in a 3D pane.
 * {@link SeatTracker} runs the requests; `derived/store.ts` hands it the meshes.
 */

import type { mat4, PointShape, PointsLayer, vec3 } from '../scene/types';
import { invert4, transformPoint } from '../view/m4';
import { isSolidShape, solidBound, solidHeight } from './electrode';

/** How far a point may be from a surface and still stand on it. */
export const SEAT_REACH_MM = 10;
/** A point this near a surface lies on it: what tells a net's own head from another one. */
export const SEAT_ON_MM = 0.5;
/** How far a mesh may stick out of the outermost one: the tissues of a head end at one neck plane. */
export const MESH_SLACK_MM = 1;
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

/**
 * Per point: the nearest seat within reach from the earliest group of `first` (candidate indices)
 * that has one, else from all of them, else the fallback. `null` candidates are meshes that failed.
 */
export function chooseSeat(
  positions: Float32Array,
  candidates: readonly (Seat | null)[],
  first: readonly (readonly number[])[] = [],
  reach = SEAT_REACH_MM
): Seat {
  const out = fallbackSeat(positions);
  const groups = [...first.map((g) => g.map((c) => candidates[c] ?? null)), candidates];
  for (let i = 0; i < out.distance.length; i += 1) {
    let pick: Seat | null = null;
    for (const group of groups) {
      let best = reach;
      for (const c of group) {
        const d = c?.distance[i] as number;
        if (c !== null && d <= best && (pick === null || d < best)) {
          pick = c;
          best = d;
        }
      }
      if (pick !== null) break;
    }
    if (pick === null) continue;
    out.foot.set(pick.foot.subarray(i * 3, i * 3 + 3), i * 3);
    out.normal.set(pick.normal.subarray(i * 3, i * 3 + 3), i * 3);
    out.distance[i] = pick.distance[i] as number;
  }
  return out;
}

export interface Box {
  lo: vec3;
  hi: vec3;
}

/** A mesh's box in world: its own-frame `bounds` through `transform`, all eight corners. */
export function worldBox(transform: mat4, bounds: { min: vec3; max: vec3 }): Box {
  const lo: vec3 = [Infinity, Infinity, Infinity];
  const hi: vec3 = [-Infinity, -Infinity, -Infinity];
  for (let c = 0; c < 8; c += 1) {
    const p = transformPoint(transform, [
      c & 1 ? bounds.max[0] : bounds.min[0],
      c & 2 ? bounds.max[1] : bounds.min[1],
      c & 4 ? bounds.max[2] : bounds.min[2],
    ]);
    for (let k = 0; k < 3; k += 1) {
      lo[k] = Math.min(lo[k] as number, p[k] as number);
      hi[k] = Math.max(hi[k] as number, p[k] as number);
    }
  }
  return { lo, hi };
}

/**
 * The candidates at least half of the points already lie on. A net stays on its own head when a
 * larger one is open too; a net some millimetres under the skin lies on nothing.
 */
export function ownMeshes(candidates: readonly (Seat | null)[]): number[] {
  return candidates.flatMap((c, i) => {
    const on = c?.distance.filter((d) => d <= SEAT_ON_MM).length ?? 0;
    return c !== null && on > 0 && 2 * on >= c.distance.length ? [i] : [];
  });
}

/**
 * The box with the largest diagonal, when it grown by `slack` holds every other; −1 when there is
 * none. `null` boxes take no part. Skin and brain in two files have one, two heads have none.
 */
export function outermostIndex(boxes: readonly (Box | null)[], slack = MESH_SLACK_MM): number {
  const diag = (b: Box): number =>
    Math.hypot(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]);
  let big = -1;
  boxes.forEach((b, i) => {
    if (b !== null && (big < 0 || diag(b) > diag(boxes[big] as Box))) big = i;
  });
  if (big < 0) return -1;
  const g = boxes[big] as Box;
  const inside = boxes.every(
    (b) =>
      b === null ||
      [0, 1, 2].every(
        (k) =>
          (b.lo[k] as number) >= (g.lo[k] as number) - slack &&
          (b.hi[k] as number) <= (g.hi[k] as number) + slack
      )
  );
  return inside ? big : -1;
}

/** The two electrodes stand on the outermost surface; a disc on the nearest (a disc on a cortex). */
export function wantsOutermost(shape: PointShape | undefined): boolean {
  return shape === 'eeg-electrode' || shape === 'stim-electrode';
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

/** One open mesh as the tracker sees it: identity, frame, own-frame box, and how to ask it. */
export interface SeatMesh {
  id: string;
  transform: mat4;
  bounds: { min: vec3; max: vec3 };
  ask(points: Float32Array, patch: Float32Array, centre: vec3, outermost: boolean): Promise<Seat>;
}

interface Tracked {
  meshKey: string;
  outermost: boolean;
  positions: Float32Array;
  patch: Float32Array;
  ids: (string | undefined)[];
  seat: Seat;
}

function sameArray(a: Float32Array, b: Float32Array): boolean {
  if (a.length !== b.length) return false;
  // `Object.is`, or a NaN would differ from itself and be asked again every frame.
  for (let i = 0; i < a.length; i += 1) if (!Object.is(a[i], b[i])) return false;
  return true;
}

/**
 * The seat to draw while a new answer is on its way. An unmoved point keeps its seat; a moved one
 * (same id, or same index when neither has an id) stands at its new place with its old normal; a
 * new one takes the fallback.
 */
export function carrySeat(
  old: { positions: Float32Array; ids: readonly (string | undefined)[]; seat: Seat },
  positions: Float32Array,
  ids: readonly (string | undefined)[]
): Seat {
  const out = fallbackSeat(positions);
  const n = positions.length / 3;
  const oldN = old.positions.length / 3;
  const used = new Uint8Array(oldN);
  const place = (p: Float32Array, i: number): string => p.subarray(i * 3, i * 3 + 3).join(',');
  // Old points by place and by id, the lowest index last so that `pop` takes it first.
  const at = new Map<string, number[]>();
  const byId = new Map<string, number[]>();
  const add = (m: Map<string, number[]>, k: string, j: number): void => {
    const have = m.get(k);
    if (have === undefined) m.set(k, [j]);
    else have.push(j);
  };
  for (let j = oldN - 1; j >= 0; j -= 1) {
    add(at, place(old.positions, j), j);
    const id = old.ids[j];
    if (id !== undefined) add(byId, id, j);
  }
  const copy = (i: number, j: number, moved: boolean): void => {
    used[j] = 1;
    if (!moved) {
      out.foot.set(old.seat.foot.subarray(j * 3, j * 3 + 3), i * 3);
      out.distance[i] = old.seat.distance[j] as number;
    }
    out.normal.set(old.seat.normal.subarray(j * 3, j * 3 + 3), i * 3);
  };
  const left: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const j = at.get(place(positions, i))?.pop();
    if (j === undefined) left.push(i);
    else copy(i, j, false);
  }
  for (const i of left) {
    const id = ids[i];
    let j: number | undefined;
    if (id !== undefined) {
      const same = byId.get(id);
      do j = same?.pop();
      while (j !== undefined && used[j]);
    } else if (i < oldN && !used[i] && old.ids[i] === undefined) j = i;
    if (j !== undefined) copy(i, j, true);
  }
  return out;
}

/**
 * Each layer's seat, asked again only when what it depends on changed: the meshes and their
 * transforms, the positions, the patch radii and whether the shape wants the outermost surface.
 * Colour, name, value, id and label edits send nothing.
 */
export class SeatTracker {
  readonly #entries = new Map<string, Tracked>();
  readonly #track: <T>(p: Promise<T>) => Promise<T>;
  readonly #changed: () => void;

  constructor(track: <T>(p: Promise<T>) => Promise<T>, changed: () => void) {
    this.#track = track;
    this.#changed = changed;
  }

  /** The seat last handed out for a layer, if any. */
  current(layerId: string): Seat | undefined {
    return this.#entries.get(layerId)?.seat;
  }

  drop(layerId: string): void {
    this.#entries.delete(layerId);
  }

  clear(): void {
    this.#entries.clear();
  }

  seat(layerId: string, layer: PointsLayer, meshes: readonly SeatMesh[]): Seat {
    const positions = positionsOf(layer);
    const patch = patchOf(layer);
    const outermost = wantsOutermost(layer.shape);
    const ids = (layer.points ?? []).map((p) => p.id);
    const meshKey = meshes.map((m) => `${m.id}:${Array.from(m.transform).join(',')}`).join('|');
    const have = this.#entries.get(layerId);
    if (
      have !== undefined &&
      have.meshKey === meshKey &&
      have.outermost === outermost &&
      sameArray(have.positions, positions) &&
      sameArray(have.patch, patch)
    ) {
      have.ids = ids;
      return have.seat;
    }
    const entry: Tracked = {
      meshKey,
      outermost,
      positions,
      patch,
      ids,
      seat: have !== undefined ? carrySeat(have, positions, ids) : fallbackSeat(positions),
    };
    this.#entries.set(layerId, entry);
    if (meshes.length === 0 || positions.length === 0) {
      entry.seat = fallbackSeat(positions);
      return entry.seat;
    }
    const asks = meshes.map((m) => {
      // `bounds` is in the mesh's own frame, before `transform`.
      const centre = [0, 1, 2].map((k) => ((m.bounds.min[k] ?? 0) + (m.bounds.max[k] ?? 0)) / 2);
      return m
        .ask(toMeshFrame(m.transform, positions), patch.slice(), centre as vec3, outermost)
        .then((r) => seatToWorld(m.transform, r, positions))
        .catch(() => null);
    });
    void this.#track(Promise.all(asks)).then((seats) => {
      if (this.#entries.get(layerId) !== entry) return;
      const boxes = seats.map((r, i) =>
        r === null ? null : worldBox(meshes[i]!.transform, meshes[i]!.bounds)
      );
      entry.seat = chooseSeat(
        positions,
        seats,
        outermost ? [ownMeshes(seats), [outermostIndex(boxes)]] : []
      );
      this.#changed();
    });
    return entry.seat;
  }
}

/** A point's own normal, when it has one that points somewhere. */
export function ownNormal(p: PointsLayer['points'][number]): vec3 | undefined {
  return p.normal !== undefined && Math.hypot(...p.normal) > 0 ? p.normal : undefined;
}

/** The middle of each drawn solid, where its ring, hover and click are in a 3D pane. */
export function standingCentres(layer: PointsLayer, seat: Seat): vec3[] {
  const h = isSolidShape(layer.shape) ? solidHeight(layer.shape) / 2 : 0;
  return (layer.points ?? []).map((p, i) => {
    const r = (p.radiusMm ?? layer.radiusMm) * h;
    // The axis the solid is drawn along: the point's own normal wins, as in `packPoints`.
    const own = ownNormal(p);
    const l = own === undefined ? 1 : Math.hypot(...own);
    const n = [0, 1, 2].map((k) =>
      own !== undefined ? own[k]! / l : (seat.normal[i * 3 + k] ?? 0)
    );
    return [0, 1, 2].map((k) => (seat.foot[i * 3 + k] ?? p.position[k]!) + n[k]! * r) as vec3;
  });
}

/**
 * The layer with its text moved by each point's (foot − position): names come from the points;
 * `labels` move only when they pair with the points one to one (a `.geo` net's `T3`s).
 */
export function seatedForLabels(layer: PointsLayer, seat: Seat): PointsLayer {
  const pts = layer.points ?? [];
  const shift = (i: number, at: vec3): vec3 =>
    [0, 1, 2].map((k) => {
      const f = seat.foot[i * 3 + k];
      return f === undefined ? at[k]! : at[k]! + f - pts[i]!.position[k]!;
    }) as vec3;
  if (layer.labelSource === 'names')
    return { ...layer, points: pts.map((p, i) => ({ ...p, position: shift(i, p.position) })) };
  const labels = layer.labels;
  if (labels === undefined || labels.length !== pts.length) return layer;
  return { ...layer, labels: labels.map((l, i) => ({ ...l, position: shift(i, l.position) })) };
}

/**
 * The layer as a 2D pane rings, hits and names it: each solid as its bounding sphere about the
 * middle of what is drawn (`solidBound`), names and paired labels moved with it. Not a solid: as is.
 */
export function sliceStandIn(layer: PointsLayer, seat: Seat): PointsLayer {
  if (!isSolidShape(layer.shape)) return layer;
  const b = solidBound(layer.shape);
  const centres = standingCentres(layer, seat);
  const moved = seatedForLabels(layer, { ...seat, foot: Float32Array.from(centres.flat()) });
  return {
    ...moved,
    shape: 'sphere',
    radiusMm: layer.radiusMm * b,
    points: (layer.points ?? []).map((p, i) => ({
      ...p,
      position: centres[i]!,
      radiusMm: (p.radiusMm ?? layer.radiusMm) * b,
    })),
  };
}
