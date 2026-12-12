/**
 * The **3D surface** switch's pure half (§4.4's `iso3d`, directed task 2, 2026-08-28).
 *
 * The engine owns what a patch means (`layers/iso3d.test.ts`); what is left to check here is the two
 * decisions the editor makes on its own — the slider's span, and what the switch turns on with.
 */

import { describe, expect, it } from 'vitest';
import type { Stats, VolumeDataset, VolumeLayer } from '@tetravox/engine';
import {
  effectiveIso3d,
  iso3dRange,
  iso3dStep,
  iso3dNote,
  iso3dSummary,
  patchIso3d,
  suggestedIso3d,
  toggleIso3d,
} from './iso3d';

function stats(over: Partial<Stats> = {}): Stats {
  return {
    min: -41.807507,
    // `T1.nii.gz` really does reach exactly 65535.0 `[DATA]`, and its p95 is three orders of
    // magnitude below that — the reason the slider spans the histogram and not `[min, max]`.
    max: 65535,
    mean: 300,
    percentiles: {
      '0.1': 0,
      '1': 0,
      '2': 0,
      '5': 0,
      '50': 120,
      '95': 1123.5,
      '98': 2000,
      '99': 4000,
      '99.9': 60000,
    },
    histogram: new Uint32Array(256),
    histogramLo: 0,
    histogramHi: 2048,
    ...over,
  };
}

function dataset(over: Partial<VolumeDataset> = {}): VolumeDataset {
  return {
    kind: 'volume',
    id: 'ds1',
    name: 'T1.nii.gz',
    dims: [2, 2, 2],
    nvols: 1,
    affine: new Float32Array(16),
    inverseAffine: new Float32Array(16),
    spacing: [1, 1, 1],
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    dtype: 'f32',
    data: new Float32Array(8),
    sclSlope: 1,
    sclInter: 0,
    isLabel: false,
    stats: stats(),
    gpu: { format: 'R32F', scale: 1, offset: 0, filterable: true, chunked: false },
    headerJson: '{}',
    worker: { id: 1 },
    handle: 1,
    ...over,
  };
}

const LAYER: VolumeLayer = {
  id: 'layer1',
  datasetId: 'ds1',
  name: 'T1.nii.gz',
  visible: true,
  opacity: 1,
  pickable: true,
  showColorbar: false,
  kind: 'volume',
  volumeIndex: 0,
  colormap: 'gray',
  scale: { kind: 'linear', lo: 0, hi: 1 },
  threshold: { lo: 0, hi: 1, symmetric: false, mode: 'clamp', softEdge: 0 },
  interpolation: 'linear',
  labelMode: 'fill',
  outlineWidthPx: 1,
  showIn3D: false,
  precision: 'auto',
};

/** `p2 + 0.1·(p98 − p2)` over these stats: 0 + 0.1·2000 (engine `iso3dSuggestedLevel`). */
const DEFAULT = 200;

describe('iso3dRange — the slider spans the histogram', () => {
  it('is the histogram range, not [min, max]', () => {
    expect(iso3dRange(dataset())).toEqual({ lo: 0, hi: 2048 });
    // The default level has to be *inside* the span, or it is off the end of the slider.
    const range = iso3dRange(dataset());
    expect(DEFAULT).toBeGreaterThan(range.lo);
    expect(DEFAULT).toBeLessThan(range.hi);
  });

  it('falls back to [min, max], then to [0, 1], rather than producing a dead slider', () => {
    const noHistogram = dataset({ stats: stats({ histogramLo: 0, histogramHi: 0 }) });
    expect(iso3dRange(noHistogram)).toEqual({ lo: -41.807507, hi: 65535 });
    const flat = dataset({ stats: stats({ histogramLo: 0, histogramHi: 0, min: 1, max: 1 }) });
    expect(iso3dRange(flat)).toEqual({ lo: 0, hi: 1 });
    expect(iso3dStep({ lo: 0, hi: 1 })).toBeCloseTo(0.005);
  });
});

describe('the switch', () => {
  it('turns on at the suggested level the first time, and keeps the user settings after that', () => {
    const on = toggleIso3d(LAYER, dataset(), true).iso3d!;
    expect(on.enabled).toBe(true);
    expect(on.iso).toBe(DEFAULT);

    const edited: VolumeLayer = { ...LAYER, iso3d: { ...on, iso: 900, smooth: false } };
    // Off is not a delete…
    const off = toggleIso3d(edited, dataset(), false).iso3d!;
    expect(off).toEqual({ ...edited.iso3d, enabled: false, smooth: true, faceMode: 'both' });
    // …so on again is the user's own level, not the default a second time.
    const again = toggleIso3d({ ...edited, iso3d: off }, dataset(), true).iso3d!;
    expect(again.iso).toBe(900);
    expect(again.smooth).toBe(true);
    expect(again.faceMode).toBe('both');
  });

  it('shows the defaults it would turn on with, so flipping it moves no control', () => {
    const shown = effectiveIso3d(LAYER, dataset());
    expect(shown.enabled).toBe(false);
    expect(shown.iso).toBe(DEFAULT);
    expect(toggleIso3d(LAYER, dataset(), true).iso3d!.iso).toBe(shown.iso);
  });

  it('patches one field and carries the rest', () => {
    const patched = patchIso3d(LAYER, dataset(), { opacity: 0.4 }).iso3d!;
    expect(patched.opacity).toBe(0.4);
    expect(patched.iso).toBe(DEFAULT);
  });

  it('summarises the level for a scalar volume and the region count for a label one', () => {
    const spec = toggleIso3d(LAYER, dataset(), true).iso3d!;
    expect(iso3dSummary(dataset(), spec, 0)).toBe('iso 200.0');
    expect(iso3dSummary(dataset({ isLabel: true }), spec, 3)).toBe('3 regions');
    expect(iso3dSummary(dataset({ isLabel: true }), spec, 1)).toBe('1 region');
    expect(iso3dSummary(dataset(), { ...spec, enabled: false }, 0)).toBe('off');
  });
});

describe('the note under the Surface controls (§4.4, 2026-12-12)', () => {
  const on = toggleIso3d(LAYER, dataset(), true).iso3d!;
  const noisy = { ...on, iso: 5 };

  it('says nothing for a full-resolution surface, or while the switch is off', () => {
    expect(iso3dNote(dataset(), on, { pending: 0, total: 1 })).toBe(null);
    expect(
      iso3dNote(dataset(), { ...noisy, enabled: false }, { pending: 0, total: 1, reduction: 2 })
    ).toBe(null);
  });

  it('names a reduced grid quietly and offers the suggested level', () => {
    const note = iso3dNote(dataset(), noisy, { pending: 0, total: 1, reduction: 2 })!;
    expect(note.kind).toBe('reduced');
    expect(note.text).toMatch(/^Simplified 2× — /);
    expect(note.suggest).toBe(true);
    // Already at it: nothing to offer.
    expect(iso3dNote(dataset(), on, { pending: 0, total: 1, reduction: 2 })!.suggest).toBe(false);
  });

  it('turns a refusal into words and a remedy, and the summary stops claiming a level', () => {
    const status = { pending: 0, total: 1, refused: 'too many triangles' };
    const note = iso3dNote(dataset(), noisy, status)!;
    expect(note.kind).toBe('refused');
    expect(note.suggest).toBe(true);
    expect(iso3dSummary(dataset(), noisy, 0, status)).toBe('not built');
    const layer: VolumeLayer = { ...LAYER, iso3d: noisy };
    expect(suggestedIso3d(layer, dataset()).iso3d).toEqual({ ...noisy, iso: DEFAULT });
  });
});
