import { describe, expect, it } from 'vitest';
import { SOLID_PROFILES, buildSolid, solidHeight } from './electrode';

describe('the standing solids', () => {
  /** A step inside the ring was a wall seen edge-on, which rasterised as speckles on the cap. */
  it('has a flat EEG cap inside its dark ring', () => {
    const nodes = SOLID_PROFILES['eeg-electrode'];
    const ring = nodes.findIndex((n) => n[2] === 3);
    const inner = nodes.slice(ring + 1);
    expect(inner.length).toBeGreaterThan(0);
    expect(new Set(inner.map((n) => n[1])).size).toBe(1);
    expect(inner.at(-1)![0]).toBe(0);
  });

  it('builds closed triangles whose top is solidHeight', () => {
    for (const shape of ['disc', 'eeg-electrode', 'stim-electrode'] as const) {
      const t = buildSolid(shape);
      expect(t.vertexCount % 3).toBe(0);
      let top = -Infinity;
      for (let v = 0; v < t.vertexCount; v += 1) top = Math.max(top, t.data[v * 7 + 2]!);
      expect(top).toBeCloseTo(solidHeight(shape), 6);
    }
  });
});
