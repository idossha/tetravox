/**
 * `frameSamples` is the one way any UI-thread reader finds a frame's samples (§4.3, §9.2): at an offset
 * into `data` for an ordinary series, in a small cache for one read a volume at a time.
 */

import { describe, expect, it } from 'vitest';

import type { VolumeDataset } from '../scene/types';
import { frameSamples, setFrameSamples } from './frames';

function series(framed: boolean, nvols = 8): VolumeDataset {
  const per = 2 * 3 * 4;
  const data = new Float32Array(framed ? per : per * nvols).map((_, i) => i);
  return { dims: [2, 3, 4], nvols, data, ...(framed ? { framed: true } : {}) } as VolumeDataset;
}

describe('frameSamples', () => {
  it('an ordinary series: frame k starts k volumes into data, clamped to the last', () => {
    const ds = series(false);
    expect(frameSamples(ds, 3)).toEqual({ data: ds.data, base: 72 });
    expect(frameSamples(ds, 99)!.base).toBe(7 * 24);
    expect(frameSamples(ds, -1)!.base).toBe(0);
  });

  it('a framed series: volume 0 is data; another frame is null until it arrives', () => {
    const ds = series(true);
    expect(frameSamples(ds, 0)).toEqual({ data: ds.data, base: 0 });
    expect(frameSamples(ds, 5)).toBeNull();
    const five = new Float32Array(24).fill(5);
    expect(setFrameSamples(ds, 5, five)).toEqual([]);
    expect(frameSamples(ds, 5)).toEqual({ data: five, base: 0 });
  });

  it('keeps the four frames used last, and says which it dropped', () => {
    const ds = series(true);
    const f = (k: number): Float32Array => new Float32Array(24).fill(k);
    for (const k of [1, 2, 3, 4]) expect(setFrameSamples(ds, k, f(k))).toEqual([]);
    // Frame 1 again is the newest, so 2 is the oldest when 5 arrives.
    setFrameSamples(ds, 1, f(1));
    expect(setFrameSamples(ds, 5, f(5))).toEqual([2]);
    expect(frameSamples(ds, 2)).toBeNull();
    for (const k of [1, 3, 4, 5]) expect(frameSamples(ds, k)!.data[0]).toBe(k);
    expect(frameSamples(ds, 0)!.data, 'volume 0 is never dropped').toBe(ds.data);
  });

  it('keeps nothing for an ordinary series, whose data already holds every frame', () => {
    const ds = series(false);
    expect(setFrameSamples(ds, 3, new Float32Array(24))).toEqual([]);
    expect(frameSamples(ds, 3)!.data).toBe(ds.data);
  });
});
