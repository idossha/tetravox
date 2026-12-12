/**
 * The volume editor's patch builders.
 *
 * §8: "everything the UI can do must be reachable from the `Engine` API alone. No logic in React."
 * That makes the interesting question not "did the control render" but "**what patch did it emit**",
 * and this file is where every §4.2 clause the editor touches is pinned to a number: `softEdge` as a
 * *fraction of `hi - lo`* rather than a bin count, linear contrast windows, and §7.1's
 * forced-nearest fallback flagged rather than silently applied (audit P2-08).
 */

import { describe, expect, it } from 'vitest';
import { backgroundLevel, raycastOpacity, raycastScale } from '@tetravox/engine';
import type {
  Capabilities,
  Scale,
  Stats,
  Threshold,
  VolumeDataset,
  VolumeLayer,
} from '@tetravox/engine';
import {
  COLORMAPS,
  clampOutlineWidth,
  clearBackgroundValue,
  patchClearBackground,
  colormapStops,
  effectiveInterpolation,
  forcedNearest,
  patchRaycast,
  patchSlab,
  patchThreshold,
  RAYCAST_LOOKS,
  activeRaycastLook,
  raycastLook,
  SLAB_DEFAULT_MM,
  scaleWindow,
  thresholdWindow,
  volumeIndexPatch,
  withWindow,
} from './patches';

const STATS: Stats = {
  // T1.nii.gz's real range: float32, and its max is exactly 65535 (AGENTS.md).
  min: -41.807507,
  max: 65535,
  mean: 312.5,
  percentiles: {
    '0.1': -30,
    '1': -20,
    '2': -10,
    '5': 0,
    '50': 400,
    '95': 3000,
    '98': 4000,
    '99': 5000,
    '99.9': 60000,
  },
  histogram: new Uint32Array(256),
  histogramLo: -41.807507,
  histogramHi: 65535,
};

function volumeDataset(over: Partial<VolumeDataset> = {}): VolumeDataset {
  return {
    kind: 'volume',
    id: 'ds1',
    name: 'T1.nii.gz',
    dims: [256, 256, 208],
    nvols: 1,
    dtype: 'f32',
    isLabel: false,
    stats: STATS,
    gpu: { format: 'R16', scale: 1, offset: 0, filterable: true, chunked: false },
    ...over,
  } as unknown as VolumeDataset;
}

function volumeLayer(over: Partial<VolumeLayer> = {}): VolumeLayer {
  return {
    id: 'ly1',
    datasetId: 'ds1',
    kind: 'volume',
    name: 'T1.nii.gz',
    volumeIndex: 0,
    colormap: 'gray',
    scale: { kind: 'linear', lo: 0, hi: 100 },
    threshold: { lo: 0, hi: 100, symmetric: false, mode: 'hide', softEdge: 0 },
    interpolation: 'linear',
    labelMode: 'fill',
    outlineWidthPx: 1,
    showIn3D: false,
    precision: 'auto',
    ...over,
  } as unknown as VolumeLayer;
}

function caps(over: Partial<Capabilities> = {}): Capabilities {
  return { renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Max)', ...over } as Capabilities;
}

describe('the colormap list', () => {
  it('is §4.1’s frozen union in declaration order, so a new colormap cannot be silently dropped', () => {
    expect(COLORMAPS).toHaveLength(15);
    expect(COLORMAPS[0]).toBe('gray');
    expect(COLORMAPS.at(-1)).toBe('blue-cyan');
  });
});

describe('the scale window', () => {
  it('is [lo, hi] for linear and [min, max] — not [−max, max] — for heat', () => {
    expect(scaleWindow({ kind: 'linear', lo: -3, hi: 7 })).toEqual({ lo: -3, hi: 7 });
    const heat: Scale = {
      kind: 'heat',
      min: 2,
      mid: 5,
      max: 9,
      truncate: false,
      inverse: false,
      negative: 'mirror',
    };
    expect(scaleWindow(heat)).toEqual({ lo: 2, hi: 9 });
  });

  it('moves a linear scale’s endpoints', () => {
    expect(withWindow({ lo: 5, hi: 50 })).toEqual({
      kind: 'linear',
      lo: 5,
      hi: 50,
    });
  });

  it('never produces a zero-width window, because the CPU bake divides by it', () => {
    const next = withWindow({ lo: 4, hi: 4 });
    expect(next.kind === 'linear' && next.hi > next.lo).toBe(true);
  });
});

describe('the threshold', () => {
  const threshold: Threshold = { lo: 10, hi: 90, symmetric: false, mode: 'hide', softEdge: 0 };

  it('reports its window for the histogram’s handles', () => {
    expect(thresholdWindow(threshold)).toEqual({ lo: 10, hi: 90 });
  });

  it('pushes `hi` when `lo` is dragged past it, rather than swapping the pair', () => {
    expect(patchThreshold(threshold, { lo: 120 })).toMatchObject({ lo: 120, hi: 120 });
    expect(patchThreshold(threshold, { hi: 5 })).toMatchObject({ lo: 5, hi: 5 });
  });

  it('clamps `softEdge` to 0..1 — §4.2 makes it a FRACTION of hi − lo, not a bin count', () => {
    expect(patchThreshold(threshold, { softEdge: 0.5 }).softEdge).toBe(0.5);
    expect(patchThreshold(threshold, { softEdge: 12 }).softEdge).toBe(1);
    expect(patchThreshold(threshold, { softEdge: -1 }).softEdge).toBe(0);
  });

  it('carries `symmetric` and `mode` through untouched', () => {
    const next = patchThreshold(threshold, { symmetric: true, mode: 'clamp' });
    expect(next).toMatchObject({ symmetric: true, mode: 'clamp', lo: 10, hi: 90 });
  });
});

describe('§7.1’s forced-nearest fallback (audit P2-08)', () => {
  it('is silent on a filterable format', () => {
    expect(forcedNearest(volumeDataset(), caps())).toBeNull();
    expect(effectiveInterpolation(volumeLayer(), volumeDataset(), caps())).toBe('linear');
  });

  it('flags an unfilterable one, naming the format and the renderer', () => {
    const ds = volumeDataset({
      gpu: { format: 'R32F', scale: 1, offset: 0, filterable: false, chunked: false },
    });
    const forced = forcedNearest(ds, caps({ renderer: 'SwiftShader' }));
    expect(forced?.reason).toBe('floatLinear');
    expect(forced?.detail).toContain('R32F');
    expect(forced?.detail).toContain('SwiftShader');
    // The layer still says `linear`; what is in EFFECT is nearest, and that is what the panel shows.
    expect(effectiveInterpolation(volumeLayer(), ds, caps())).toBe('nearest');
  });

  it('calls a label volume’s nearest a definition, not a degradation', () => {
    const ds = volumeDataset({ isLabel: true });
    expect(forcedNearest(ds, caps())?.reason).toBe('label');
  });

  it('survives a null `caps`, which is what the panel has before the engine has booted', () => {
    const ds = volumeDataset({
      gpu: { format: 'R32F', scale: 1, offset: 0, filterable: false, chunked: false },
    });
    expect(forcedNearest(ds, null)?.reason).toBe('floatLinear');
  });
});

describe('the 4D spinner (audit P2-05)', () => {
  const ds = volumeDataset({ nvols: 3 });

  it('steps within the dataset', () => {
    expect(volumeIndexPatch(volumeLayer(), ds, 1)).toEqual({ volumeIndex: 1 });
    expect(volumeIndexPatch(volumeLayer({ volumeIndex: 2 }), ds, 1)).toEqual({ volumeIndex: 1 });
  });

  it('returns null off either end, so the arrow can disable itself rather than lie', () => {
    expect(volumeIndexPatch(volumeLayer(), ds, -1)).toBeNull();
    expect(volumeIndexPatch(volumeLayer({ volumeIndex: 2 }), ds, 3)).toBeNull();
  });

  it('returns null for the frame already shown, so no needless volumeFrame op is issued', () => {
    expect(volumeIndexPatch(volumeLayer(), ds, 0)).toBeNull();
  });

  it('has nowhere to go in a 3D volume', () => {
    expect(volumeIndexPatch(volumeLayer(), volumeDataset({ nvols: 1 }), 1)).toBeNull();
  });
});

describe('the outline width (§7.0.5, render-target px)', () => {
  it('stays in a range a 4-tap outline can actually draw', () => {
    expect(clampOutlineWidth(2)).toBe(2);
    expect(clampOutlineWidth(0)).toBe(0.5);
    expect(clampOutlineWidth(99)).toBe(8);
    expect(clampOutlineWidth(Number.NaN)).toBe(1);
  });
});

describe('§8’s colormap strip', () => {
  it('samples the engine’s own table, so the strip cannot disagree with the pane', () => {
    const stops = colormapStops('gray', 5);
    expect(stops).toHaveLength(5);
    // `gray` is the one colormap whose stops are arithmetic: `t → (t, t, t)`, and `k / 255`
    // round-trips exactly, so these are equalities and not tolerances.
    expect(stops[0]).toBe('#000000');
    expect(stops[4]).toBe('#ffffff');
    expect(stops[2]).toBe('#808080');
  });

  it('is monotonic and never repeats an endpoint, at the default resolution', () => {
    const stops = colormapStops('viridis');
    expect(stops).toHaveLength(17);
    expect(stops[0]).not.toBe(stops[stops.length - 1]);
    expect(new Set(stops).size).toBeGreaterThan(10);
  });

  it('asks for at least two stops however few it is told to take', () => {
    expect(colormapStops('gray', 1)).toHaveLength(2);
    expect(colormapStops('gray', 0)).toHaveLength(2);
  });

  it('returns nothing for a user .json colormap id, rather than painting the wrong one', () => {
    // §4.4 allows `colormap: string`; only the engine can resolve one, so the strip stays neutral.
    expect(colormapStops('my-custom-map')).toEqual([]);
  });
});

describe('§4.4 clearBackground', () => {
  it('turning it on from absent writes `{ enabled: true }` and no cut-off', () => {
    expect(patchClearBackground(volumeLayer(), { enabled: true })).toEqual({
      clearBackground: { enabled: true },
    });
  });

  it('keeps the cut-off across off and on, so the toggle never loses what was typed', () => {
    const on = volumeLayer({ clearBackground: { enabled: true, value: 40 } });
    const off = patchClearBackground(on, { enabled: false });
    expect(off).toEqual({ clearBackground: { enabled: false, value: 40 } });
    expect(patchClearBackground({ ...on, ...off }, { enabled: true })).toEqual({
      clearBackground: { enabled: true, value: 40 },
    });
  });

  it('a typed value is written; a non-finite or cleared one falls back to the minimum', () => {
    const on = volumeLayer({ clearBackground: { enabled: true, value: 40 } });
    expect(patchClearBackground(on, { value: 12.5 })).toEqual({
      clearBackground: { enabled: true, value: 12.5 },
    });
    for (const value of [NaN, Infinity, -Infinity, undefined]) {
      const next = patchClearBackground(on, { value });
      expect(next).toEqual({ clearBackground: { enabled: true } });
      expect('value' in next.clearBackground!).toBe(false);
    }
  });

  it('the field shows the cut-off the shader applies: the layer’s own, else the background level', () => {
    const ds = volumeDataset();
    const level = backgroundLevel(STATS);
    expect(clearBackgroundValue(volumeLayer(), ds)).toBe(level);
    expect(clearBackgroundValue(volumeLayer({ clearBackground: { enabled: true } }), ds)).toBe(
      level
    );
    expect(
      clearBackgroundValue(volumeLayer({ clearBackground: { enabled: true, value: 7 } }), ds)
    ).toBe(7);
    expect(
      clearBackgroundValue(volumeLayer({ clearBackground: { enabled: true, value: NaN } }), ds)
    ).toBe(level);
  });
});

describe('§4.4 slab', () => {
  // 0.8 × 1 × 3 mm: the range is one smallest voxel (0.8) up to 63 of them (the 64-tap cap).
  const ds = volumeDataset({ spacing: [0.8, 1, 3] });

  it('switching a mode on from absent starts at the default thickness; Off drops the field', () => {
    expect(patchSlab(volumeLayer(), ds, { mode: 'max' })).toEqual({
      slab: { mode: 'max', thicknessMm: SLAB_DEFAULT_MM },
    });
    const on = volumeLayer({ slab: { mode: 'mean', thicknessMm: 4 } });
    expect(patchSlab(on, ds, { mode: 'off' })).toEqual({ slab: undefined });
    expect(patchSlab(volumeLayer(), ds, { thicknessMm: 5 })).toEqual({ slab: undefined });
  });

  it('a mode change keeps the thickness; a thickness edit keeps the mode', () => {
    const on = volumeLayer({ slab: { mode: 'mean', thicknessMm: 4 } });
    expect(patchSlab(on, ds, { mode: 'min' })).toEqual({ slab: { mode: 'min', thicknessMm: 4 } });
    expect(patchSlab(on, ds, { thicknessMm: 7.5 })).toEqual({
      slab: { mode: 'mean', thicknessMm: 7.5 },
    });
  });

  it('clamps the thickness to one voxel .. the tap cap, and a non-finite one to the default', () => {
    const on = volumeLayer({ slab: { mode: 'max', thicknessMm: 4 } });
    expect(patchSlab(on, ds, { thicknessMm: 0.1 }).slab?.thicknessMm).toBe(0.8);
    expect(patchSlab(on, ds, { thicknessMm: 500 }).slab?.thicknessMm).toBeCloseTo(63 * 0.8, 9);
    expect(patchSlab(on, ds, { thicknessMm: NaN }).slab?.thicknessMm).toBe(SLAB_DEFAULT_MM);
  });
});

describe('§4.4 raycast: the volume render', () => {
  it('off is the field absent; on is a mode alone, which colours through the layer window', () => {
    expect(patchRaycast(volumeLayer(), STATS, null)).toEqual({ raycast: undefined });
    expect(patchRaycast(volumeLayer(), STATS, { mode: 'mip' })).toEqual({
      raycast: { mode: 'mip' },
    });
  });

  it('a look sets the render window and ramp together and keeps the mode', () => {
    const on = volumeLayer({ raycast: { mode: 'composite' } });
    for (const { id } of RAYCAST_LOOKS) {
      const { raycast } = patchRaycast(on, STATS, { look: id });
      expect(raycast).toEqual({ mode: 'composite', ...raycastLook(id, STATS) });
      expect(activeRaycastLook(volumeLayer({ raycast }), STATS)).toBe(id);
    }
  });

  it('Slice window drops the own window and ramp, so both follow the layer window again', () => {
    const looked = volumeLayer({
      raycast: { mode: 'composite', ...raycastLook('bone', STATS) },
    });
    const { raycast } = patchRaycast(looked, STATS, { look: 'slice' });
    expect(raycast).toEqual({ mode: 'composite' });
    const back = volumeLayer({ raycast });
    expect(raycastScale(back)).toEqual(back.scale);
    // §7.3.1's default ramp of the layer window: a quarter of the way up to its top, 0.1 per mm.
    const w = scaleWindow(back.scale);
    expect(raycastOpacity(back)).toEqual({ lo: w.lo + 0.25 * (w.hi - w.lo), hi: w.hi, max: 0.1 });
    expect(activeRaycastLook(back, STATS)).toBeNull();
  });

  it('Auto reads the percentiles: window p50..p99.9, ramp p50..p99', () => {
    const p = STATS.percentiles;
    expect(raycastLook('auto', STATS)).toEqual({
      scale: { kind: 'linear', lo: p['50'], hi: p['99.9'] },
      opacity: { lo: p['50'], hi: p['99'], max: 0.05 },
    });
  });

  it('the HU looks sit where their tissue is: skin between air and fat, bone above soft tissue, metal above bone', () => {
    // Air −1000, fat ≈ −100, soft tissue 20..80, dense cortical bone tops out below 2000 HU.
    const ramp = (id: 'bone' | 'skin' | 'metal') => raycastLook(id, STATS).opacity;
    expect(ramp('skin').lo).toBeGreaterThan(-1000);
    expect(ramp('skin').hi).toBeLessThanOrEqual(-100);
    expect(ramp('bone').lo).toBeGreaterThan(80);
    expect(ramp('metal').lo).toBeGreaterThanOrEqual(2000);
    // Each look's colour window covers its own ramp, so what becomes opaque is not one flat colour.
    for (const id of ['bone', 'skin', 'metal'] as const) {
      const { scale, opacity } = raycastLook(id, STATS);
      if (scale.kind !== 'linear') throw new Error('linear');
      expect(scale.lo).toBeLessThanOrEqual(opacity.lo);
      expect(scale.hi).toBeGreaterThan(opacity.lo);
    }
  });

  it('a density or range edit writes the whole ramp or window, seeded from what is drawn, and leaves the look', () => {
    const look = patchRaycast(volumeLayer({ raycast: { mode: 'composite' } }), STATS, {
      look: 'bone',
    }).raycast;
    const dense = patchRaycast(volumeLayer({ raycast: look }), STATS, { opacity: { max: 0.6 } });
    expect(dense.raycast?.opacity).toEqual({ lo: 200, hi: 1000, max: 0.6 });
    expect(activeRaycastLook(volumeLayer(dense), STATS)).toBeNull();
    expect(
      patchRaycast(volumeLayer({ raycast: look }), STATS, { opacity: { max: 7 } }).raycast?.opacity
        ?.max
    ).toBe(1);
    // No window of its own yet: the edit starts from the layer's (0..100) and changes one end.
    const fresh = volumeLayer({ raycast: { mode: 'mip' } });
    expect(patchRaycast(fresh, STATS, { window: { hi: 40 } }).raycast).toEqual({
      mode: 'mip',
      scale: { kind: 'linear', lo: 0, hi: 40 },
    });
    // ...and the ramp starts from the default, a quarter of the way up the layer window.
    expect(patchRaycast(fresh, STATS, { opacity: { max: 0.3 } }).raycast?.opacity).toEqual({
      lo: 25,
      hi: 100,
      max: 0.3,
    });
  });
});
