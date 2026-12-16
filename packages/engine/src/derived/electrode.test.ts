import { describe, expect, it } from 'vitest';
import {
  SOLID_PROFILES,
  SOLID_SLICE_MAX_NODES,
  buildSolid,
  solidBound,
  solidHeight,
} from './electrode';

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

  /** The maintainer's size for an electrode (2026-12-16): 1 cm across, 0.6 cm tall. */
  it('is an EEG electrode 10 mm across and 6 mm tall at a radius of 5 mm', () => {
    expect(2 * 5 * Math.max(...SOLID_PROFILES['eeg-electrode'].map((n) => n[0]))).toBeCloseTo(
      10,
      9
    );
    expect(5 * solidHeight('eeg-electrode')).toBeCloseTo(6, 9);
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

  /** A slice culls and rings by this sphere; anything of the solid outside it would be cut off. */
  it('bounds every node above the skin, and the skin line, about the middle', () => {
    for (const shape of ['disc', 'eeg-electrode', 'stim-electrode'] as const) {
      const mid = solidHeight(shape) / 2;
      const b = solidBound(shape);
      for (const [r, z] of SOLID_PROFILES[shape])
        if (z >= 0) expect(Math.hypot(r, z - mid)).toBeLessThanOrEqual(b + 1e-9);
      // The foot's rim at the skin is the farthest point of each; the disc's lies on no node.
      expect(b).toBeCloseTo(Math.hypot(1, mid), 9);
      expect(SOLID_PROFILES[shape].length).toBeLessThanOrEqual(SOLID_SLICE_MAX_NODES);
    }
  });
});
