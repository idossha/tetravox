import { describe, expect, it } from 'vitest';
import type { mat4 } from '../scene/types';
import { chooseSeat, fallbackSeat, seatToWorld, toMeshFrame, type Seat } from './point-seat';

const close = (a: ArrayLike<number>, b: number[], tol = 1e-5): void => {
  expect(a.length).toBe(b.length);
  b.forEach((v, i) => expect(Math.abs((a[i] as number) - v)).toBeLessThan(tol));
};

function seat(foot: number[], normal: number[], distance: number[]): Seat {
  return {
    foot: Float32Array.from(foot),
    normal: Float32Array.from(normal),
    distance: Float32Array.from(distance),
  };
}

describe('the fallback seat', () => {
  it('keeps each point and faces it away from the middle of the points', () => {
    const s = fallbackSeat(Float32Array.from([2, 0, 0, -2, 0, 0]));
    close(s.foot, [2, 0, 0, -2, 0, 0]);
    close(s.normal, [1, 0, 0, -1, 0, 0]);
    expect([...s.distance]).toEqual([Infinity, Infinity]);
  });

  it('faces +Z for a lone point', () => {
    close(fallbackSeat(Float32Array.from([5, 6, 7])).normal, [0, 0, 1]);
  });
});

describe('choosing among meshes', () => {
  const positions = Float32Array.from([0, 0, 10, 0, 0, -10, 30, 0, 0]);
  const near = seat([0, 0, 9, 0, 0, -9, 0, 0, 0], [0, 0, 1, 0, 0, -1, 0, 1, 0], [1, 1, Infinity]);
  const far = seat([0, 0, 5, 0, 0, -5, 25, 0, 0], [1, 0, 0, 1, 0, 0, 1, 0, 0], [5, 5, 5]);

  it('takes the smallest median distance, and the fallback for a point out of reach', () => {
    const s = chooseSeat(positions, [far, null, near]);
    close(s.foot.subarray(0, 6), [0, 0, 9, 0, 0, -9]);
    close(s.foot.subarray(6), [30, 0, 0]);
    // the third point faces away from the centroid (10, 0, 0)
    close(s.normal.subarray(6), [1, 0, 0]);
    expect(s.distance[2]).toBe(Infinity);
  });

  it('falls back entirely when every mesh failed', () => {
    close(chooseSeat(positions, [null]).foot, [...positions]);
  });

  it('does not change the candidate it read', () => {
    chooseSeat(positions, [near]);
    close(near.foot.subarray(6), [0, 0, 0]);
  });
});

describe('a seat through a transform', () => {
  // column-major: scale x by 2, then translate by (10, 0, 0)
  const t: mat4 = Float32Array.from([2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1]);

  it('maps points into the mesh frame and the seat back out', () => {
    close(toMeshFrame(t, Float32Array.from([14, 1, 3])), [2, 1, 3]);
    // a plane x + y = 0 in the mesh frame has normal (1, 1, 0)/√2; under x·2 it is (1, 2, 0)/√5
    const local = seat([1, -1, 0], [Math.SQRT1_2, Math.SQRT1_2, 0], [0.5]);
    const w = seatToWorld(t, local, Float32Array.from([12, -1, 1]));
    close(w.foot, [12, -1, 0]);
    close(w.normal, [1 / Math.sqrt(5), 2 / Math.sqrt(5), 0]);
    // re-measured in world mm
    close(w.distance, [1]);
  });

  it('keeps out of reach out of reach', () => {
    const w = seatToWorld(t, seat([0, 0, 0], [0, 0, 0], [Infinity]), Float32Array.from([0, 0, 0]));
    expect(w.distance[0]).toBe(Infinity);
  });
});
