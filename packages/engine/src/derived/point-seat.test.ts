import { describe, expect, it } from 'vitest';
import type { mat4, PointsLayer } from '../scene/types';
import { solidBound, solidHeight } from './electrode';
import {
  SeatTracker,
  carrySeat,
  chooseSeat,
  fallbackSeat,
  outermostIndex,
  ownMeshes,
  patchOf,
  seatedForLabels,
  seatToWorld,
  sliceStandIn,
  standingCentres,
  toMeshFrame,
  worldBox,
  type Seat,
  type SeatMesh,
} from './point-seat';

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

describe('choosing among meshes, per point', () => {
  const positions = Float32Array.from([0, 0, 10, 50, 0, 10, 30, 30, 30]);
  // Two meshes side by side: each is near its own point only.
  const left = seat([0, 0, 9, 50, 0, 2, 0, 0, 0], [0, 0, 1, 0, 0, 1, 0, 0, 1], [1, 8, Infinity]);
  const right = seat([0, 0, 2, 50, 0, 9, 0, 0, 0], [1, 0, 0, 1, 0, 0, 1, 0, 0], [8, 1, Infinity]);

  it('gives each point its nearest mesh, and the fallback out of reach', () => {
    const s = chooseSeat(positions, [left, null, right]);
    close(s.foot.subarray(0, 6), [0, 0, 9, 50, 0, 9]);
    close(s.normal.subarray(0, 6), [0, 0, 1, 1, 0, 0]);
    close(s.foot.subarray(6), [30, 30, 30]);
    expect(s.distance[2]).toBe(Infinity);
  });

  it('puts an earlier group first, for the points it has within reach', () => {
    close(chooseSeat(positions, [left, right], [[1]]).foot.subarray(0, 6), [0, 0, 2, 50, 0, 9]);
    const far = { ...right, distance: Float32Array.from([10.5, 1, Infinity]) };
    close(chooseSeat(positions, [left, far], [[1]]).foot.subarray(0, 6), [0, 0, 9, 50, 0, 9]);
    // nobody in the group, and a group that names no mesh
    close(chooseSeat(positions, [left, right], [[], [-1]]).foot.subarray(0, 3), [0, 0, 9]);
  });

  it('falls back entirely when every mesh failed', () => {
    close(chooseSeat(positions, [null]).foot, [...positions]);
  });
});

describe('the mesh a net was made for', () => {
  const at = (...distance: number[]): Seat => ({
    ...seat([], [], []),
    distance: Float32Array.from(distance),
  });
  it('is one that half of the points already lie on', () => {
    expect(ownMeshes([at(3, 0.4, 9, 4), null, at(0, 0, 0.5, 3)])).toEqual([2]);
    // two nets in one layer, each on its own head
    expect(ownMeshes([at(0, 0, 6, 6), at(6, 6, 0, 0)])).toEqual([0, 1]);
    // a net some millimetres off every surface has none
    expect(ownMeshes([at(0.4, 3, 3, 3), at(Infinity, Infinity, Infinity, Infinity)])).toEqual([]);
    expect(ownMeshes([at()])).toEqual([]);
  });
});

describe('the outermost box', () => {
  const box = (lo: number[], hi: number[]) => ({ lo: lo as never, hi: hi as never });
  it('is the largest one, when it holds the others to a millimetre', () => {
    const skin = box([-80, -80, -80], [80, 80, 80]);
    expect(outermostIndex([box([-70, -70, -70], [70, 70, 70]), skin])).toBe(1);
    // a skull that ends 0.5 mm below the skin at the neck
    expect(outermostIndex([skin, box([-70, -70, -80.5], [70, 70, 70])])).toBe(0);
    // another head, a little smaller and 5 mm forward; and one side by side
    expect(outermostIndex([skin, box([-76, -71, -78], [76, 85, 78])])).toBe(-1);
    expect(outermostIndex([skin, box([150, -80, -80], [310, 80, 80])])).toBe(-1);
    // a failed mesh takes no part
    expect(outermostIndex([null, skin])).toBe(1);
  });

  it('is measured in world, through the transform', () => {
    const t = Float32Array.from([2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1]);
    const b = worldBox(t, { min: [-1, -1, -1], max: [1, 1, 1] });
    close(b.lo, [8, -1, -1]);
    close(b.hi, [12, 1, 1]);
  });
});

describe('carrying a seat while a new one is asked', () => {
  const old = {
    positions: Float32Array.from([0, 0, 10, 0, 10, 0, 10, 0, 0]),
    ids: ['a', 'b', 'c'],
    seat: seat([0, 0, 9, 0, 9, 0, 9, 0, 0], [0, 0, 1, 0, 1, 0, 1, 0, 0], [1, 1, 1]),
  };

  it('keeps an unmoved point whatever happened to the others, and moves a moved one', () => {
    // reordered, `b` moved by 1 mm, `c` removed, `d` added
    const pos = Float32Array.from([0, 11, 0, 0, 0, 10, 5, 5, 5]);
    const s = carrySeat(old, pos, ['b', 'a', 'd']);
    close(s.foot.subarray(0, 3), [0, 11, 0]); // moved: its new place
    close(s.normal.subarray(0, 3), [0, 1, 0]); // with its old normal
    close(s.foot.subarray(3, 6), [0, 0, 9]); // unmoved: its seat
    close(s.normal.subarray(3, 6), [0, 0, 1]);
    close(s.foot.subarray(6), [5, 5, 5]); // new: the fallback
    expect(s.distance[2]).toBe(Infinity);
  });

  it('hands out equal places and equal ids once each, in order', () => {
    const two = {
      positions: Float32Array.from([1, 1, 1, 1, 1, 1, 2, 2, 2]),
      ids: ['a', 'a', 'a'],
      seat: seat([1, 1, 0, 1, 1, 0, 2, 2, 0], [1, 0, 0, 0, 1, 0, 0, 0, 1], [1, 1, 2]),
    };
    const s = carrySeat(two, Float32Array.from([1, 1, 1, 7, 7, 7, 8, 8, 8, 9, 9, 9]), [
      'a',
      'a',
      'a',
      'a',
    ]);
    close(s.foot, [1, 1, 0, 7, 7, 7, 8, 8, 8, 9, 9, 9]);
    close(s.normal.subarray(0, 9), [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    close(s.normal.subarray(9), [
      ...fallbackSeat(Float32Array.from([1, 1, 1, 7, 7, 7, 8, 8, 8, 9, 9, 9])).normal.subarray(9),
    ]);
  });
});

describe('the patch of a point', () => {
  it('is its own radius, or the layer’s, and at least 5 mm', () => {
    const points = [{ radiusMm: 12 }, { radiusMm: 2 }, {}].map((p) => ({
      position: [0, 0, 0],
      ...p,
    }));
    expect([...patchOf({ points, radiusMm: 8 } as unknown as PointsLayer)]).toEqual([12, 5, 8]);
  });
});

describe('the seat tracker', () => {
  type Ask = { mesh: string; points: Float32Array; patch: Float32Array; outermost: boolean };
  const identity = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  /** A mesh whose surface is z = 0 in its own frame: the foot drops each point onto it. */
  function plane(
    id: string,
    asks: Ask[],
    transform = identity,
    gate?: Promise<void>,
    half = 100
  ): SeatMesh {
    return {
      id,
      transform,
      bounds: { min: [-half, -half, -1], max: [half, half, 1] },
      ask: async (points, patch, _centre, outermost) => {
        asks.push({ mesh: id, points, patch, outermost });
        await gate;
        const n = points.length / 3;
        const out = seat([], [], []);
        out.foot = points.map((v, k) => (k % 3 === 2 ? 0 : v));
        out.normal = Float32Array.from({ length: n * 3 }, (_, k) => (k % 3 === 2 ? 1 : 0));
        out.distance = Float32Array.from({ length: n }, (_, i) => Math.abs(points[i * 3 + 2]!));
        return out;
      },
    };
  }
  const layer = (over: Partial<PointsLayer> = {}): PointsLayer =>
    ({
      id: 'l',
      kind: 'points',
      shape: 'eeg-electrode',
      radiusMm: 4,
      color: [1, 1, 1, 1],
      points: [
        { position: [1, 2, 3], id: 'a' },
        { position: [4, 5, 6], id: 'b' },
      ],
      ...over,
    }) as PointsLayer;
  function tracker() {
    const tracked: Promise<unknown>[] = [];
    let changed = 0;
    const t = new SeatTracker(
      (p) => {
        tracked.push(p);
        return p;
      },
      () => (changed += 1)
    );
    return { t, tracked, changed: () => changed, settle: () => Promise.all(tracked) };
  }

  it('asks once, is tracked, and answers in world', async () => {
    const asks: Ask[] = [];
    const k = tracker();
    const l = layer();
    k.t.seat('l', l, [plane('m', asks)]);
    expect(k.tracked.length).toBe(1);
    await k.settle();
    expect(k.changed()).toBe(1);
    close(k.t.seat('l', l, [plane('m', asks)]).foot, [1, 2, 0, 4, 5, 0]);
    expect(asks.length).toBe(1);
    expect(asks[0]!.outermost).toBe(true);
  });

  it('sends nothing for a colour, name, value, id or label change', async () => {
    const asks: Ask[] = [];
    const k = tracker();
    k.t.seat('l', layer(), [plane('m', asks)]);
    await k.settle();
    const edited = layer({
      color: [1, 0, 0, 1],
      points: [
        { position: [1, 2, 3], id: 'x', name: 'Fz', value: 3, color: [0, 1, 0, 1] },
        { position: [4, 5, 6], id: 'b' },
      ],
      labels: [{ position: [0, 0, 0], text: 'Fz' }],
    });
    k.t.seat('l', edited, [plane('m', asks)]);
    expect(asks.length).toBe(1);
  });

  it('asks again when a mesh opens, closes or moves, keeping the seat meanwhile', async () => {
    const asks: Ask[] = [];
    const k = tracker();
    const l = layer();
    k.t.seat('l', l, [plane('m', asks)]);
    await k.settle();
    const kept = k.t.seat('l', l, [plane('m', asks)]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const opened = k.t.seat('l', l, [plane('m', asks), plane('n', asks, identity, gate)]);
    close(opened.foot, [...kept.foot]);
    expect(asks.length).toBe(3);
    release();
    await k.settle();
    k.t.seat('l', l, [plane('n', asks)]);
    expect(asks.length).toBe(4);
    const moved = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 5, 1]);
    k.t.seat('l', l, [plane('n', asks, moved)]);
    expect(asks.length).toBe(5);
  });

  it('asks each mesh in its own frame and brings the answer back', async () => {
    const asks: Ask[] = [];
    const k = tracker();
    // the mesh's z = 0 is world z = 5
    const up = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 5, 1]);
    k.t.seat('l', layer(), [plane('m', asks, up)]);
    close(asks[0]!.points, [1, 2, -2, 4, 5, 1]);
    await k.settle();
    close(k.t.seat('l', layer(), [plane('m', asks, up)]).foot, [1, 2, 5, 4, 5, 5]);
  });

  it('asks again for a moved point, a wider patch and a shape with the other rule', () => {
    const asks: Ask[] = [];
    const { t } = tracker();
    const m = [plane('m', asks)];
    const points = [{ position: [1, 2, 4] }, { position: [4, 5, 6] }] as PointsLayer['points'];
    t.seat('l', layer(), m);
    t.seat('l', layer({ points }), m);
    expect(asks.map((a) => a.points[2])).toEqual([3, 4]);
    // 4.5 mm is still the 5 mm patch
    for (const radiusMm of [4.5, 8]) t.seat('l', layer({ points, radiusMm }), m);
    expect(asks.map((a) => a.patch[0])).toEqual([5, 5, 8]);
    for (const shape of ['stim-electrode', 'disc'] as const)
      t.seat('l', layer({ points, radiusMm: 8, shape }), m);
    expect(asks.map((a) => a.outermost)).toEqual([true, true, true, false]);
  });

  it('asks once for a coordinate that is not a number', () => {
    const asks: Ask[] = [];
    const { t } = tracker();
    const l = layer({ points: [{ position: [1, NaN, 3] }, { position: [4, 5, 6] }] });
    for (let frame = 0; frame < 3; frame += 1) t.seat('l', l, [plane('m', asks)]);
    expect(asks.length).toBe(1);
  });

  it('drops the answer to an older question', async () => {
    const k = tracker();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    k.t.seat('l', layer(), [plane('m', [], identity, gate)]);
    const moved = layer({ points: [{ position: [7, 8, 9] }] });
    k.t.seat('l', moved, [plane('m', [])]);
    await k.tracked[1];
    release();
    await k.settle();
    close(k.t.current('l')!.foot, [7, 8, 0]);
    expect(k.changed()).toBe(1);
  });

  it('takes the fallback when the last mesh closes, and forgets a dropped layer', async () => {
    const k = tracker();
    k.t.seat('l', layer(), [plane('m', [])]);
    await k.settle();
    close(k.t.seat('l', layer(), []).foot, [1, 2, 3, 4, 5, 6]);
    k.t.drop('l');
    expect(k.t.current('l')).toBeUndefined();
  });

  it('puts a net on its own head, else on the outermost mesh, else on the nearest', async () => {
    const up = (z: number) => Float32Array.from([...identity.slice(0, 14), z, 1]);
    const at = (z: number, shape: PointsLayer['shape'] = 'eeg-electrode'): PointsLayer =>
      layer({ shape, points: [{ position: [1, 2, z] }, { position: [4, 5, z] }] });
    // A small surface at z = 0, and a larger one above it.
    const heights = async (l: PointsLayer, above: number, half: number): Promise<number> => {
      const k = tracker();
      k.t.seat('l', l, [
        plane('low', [], identity, undefined, 50),
        plane('high', [], up(above), undefined, half),
      ]);
      await k.settle();
      return k.t.current('l')!.foot[2]!;
    };
    expect(await heights(at(0.3), 0.9, 100)).toBeCloseTo(0); // lies on the inner one
    expect(await heights(at(-3), 0.9, 100)).toBeCloseTo(0.9); // lies on none: the outermost
    expect(await heights(at(-3, 'disc'), 0.9, 100)).toBeCloseTo(0); // a disc: the nearest
    expect(await heights(at(-3), 5, 100)).toBeCloseTo(0); // boxes that stick out: the nearest
  });

  it('asks a disc for the nearest surface', () => {
    const asks: Ask[] = [];
    tracker().t.seat('l', layer({ shape: 'disc' }), [plane('m', asks)]);
    expect(asks[0]!.outermost).toBe(false);
  });
});

describe('what follows a standing solid in 3D', () => {
  const s = seat([0, 0, 80, 10, 0, 0], [0, 0, 1, 1, 0, 0], [2, 2]);
  const l = {
    id: 'l',
    kind: 'points',
    shape: 'stim-electrode',
    radiusMm: 4,
    points: [
      { position: [0, 0, 78], name: 'FT7', normal: [0, 0, 0] }, // points nowhere: the seat's
      { position: [12, 0, 0], name: 'FT8', normal: [0, 2, 0] },
    ],
  } as unknown as PointsLayer;

  it('rings and hits at the middle of the drawn solid, along the drawn axis', () => {
    const h = (solidHeight('stim-electrode') / 2) * 4;
    const c = standingCentres(l, s);
    close(c[0]!, [0, 0, 80 + h]);
    close(c[1]!, [10, h, 0]); // its own normal wins
  });

  it('moves names, and paired labels, by foot − position', () => {
    const named = seatedForLabels({ ...l, labelSource: 'names' }, s);
    close(named.points[0]!.position, [0, 0, 80]);
    const paired = seatedForLabels(
      {
        ...l,
        labels: [
          { position: [0, 0, 83], text: 'FT7' },
          { position: [12, 0, 5], text: 'FT8' },
        ],
      },
      s
    );
    close(paired.labels![0]!.position, [0, 0, 85]);
    close(paired.labels![1]!.position, [10, 0, 5]);
    // unpaired labels stay where the file put them
    const one = { ...l, labels: [{ position: [1, 1, 1] as never, text: 'x' }] };
    expect(seatedForLabels(one, s)).toBe(one);
  });
});

describe('what follows a standing solid in 2D', () => {
  const s = seat([0, 0, 80], [0, 0, 1], [2]);
  const l = {
    id: 'l',
    kind: 'points',
    shape: 'eeg-electrode',
    radiusMm: 4,
    labelSource: 'names',
    points: [{ position: [0, 0, 78], name: 'Cz', radiusMm: 5 }],
  } as unknown as PointsLayer;

  it('is a sphere round the middle of the solid, as large as the solid', () => {
    const b = solidBound('eeg-electrode');
    const v = sliceStandIn(l, s);
    expect(v.shape).toBe('sphere');
    close(v.points[0]!.position, [0, 0, 80 + (solidHeight('eeg-electrode') / 2) * 5]);
    expect(v.points[0]!.radiusMm).toBeCloseTo(5 * b, 6);
    expect(v.radiusMm).toBeCloseTo(4 * b, 6);
  });

  it('leaves a ball alone', () => {
    const ball = { ...l, shape: 'sphere' } as PointsLayer;
    expect(sliceStandIn(ball, s)).toBe(ball);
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
