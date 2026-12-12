/**
 * §8's Compare looks (2026-12-12): which cards a layer is offered, and the §4.5 look each writes.
 * HU windows are `[authored]` in `docs/DECISIONS.md` (CT window presets: Brain W 80 L 40, Soft tissue
 * W 400 L 40, Bone W 2800 L 600); percentile windows are the stats' own numbers.
 */

import { describe, expect, it } from 'vitest';
import type { Layer, Stats, VolumeDataset, VolumeLayer } from '@tetravox/engine';
import { BONE_MIP_MM, allLooks, defaultLookSet, lookName, looksFor, takesLooks } from './looks';

const P = {
  '0.1': 1,
  '1': 2,
  '2': 3,
  '5': 4,
  '50': 100,
  '95': 900,
  '98': 950,
  '99': 990,
  '99.9': 1000,
};
const stats = (min: number): Stats =>
  ({ min, max: 3000, mean: 50, percentiles: P }) as unknown as Stats;

function ds(over: Partial<VolumeDataset> = {}): VolumeDataset {
  return {
    kind: 'volume',
    id: 'ds1',
    dtype: 'i16',
    isLabel: false,
    spacing: [0.5, 0.5, 1],
    stats: stats(-1024),
    ...over,
  } as unknown as VolumeDataset;
}

function vol(over: Partial<VolumeLayer> = {}): VolumeLayer {
  return {
    id: 'ly1',
    datasetId: 'ds1',
    kind: 'volume',
    name: 'ct.nii.gz',
    colormap: 'gray',
    scale: { kind: 'linear', lo: 0, hi: 100 },
    ...over,
  } as unknown as VolumeLayer;
}

const linear = (width: number, level: number) => ({
  kind: 'linear',
  lo: level - width / 2,
  hi: level + width / 2,
});

describe('looksFor — the cards a layer is offered (§8)', () => {
  it('a CT with air leads with Brain, Soft tissue, Bone and Bone MIP, all gray', () => {
    expect(defaultLookSet(ds())).toBe('ct');
    const looks = looksFor(vol(), ds(), 'ct');
    expect(looks.map((l) => [l.label, l.display])).toEqual([
      ['Brain', { scale: linear(80, 40), colormap: 'gray' }],
      ['Soft tissue', { scale: linear(400, 40), colormap: 'gray' }],
      ['Bone', { scale: linear(2800, 600), colormap: 'gray' }],
      [
        'Bone MIP',
        {
          scale: linear(2800, 600),
          colormap: 'gray',
          slab: { mode: 'max', thicknessMm: BONE_MIP_MM },
        },
      ],
    ]);
  });

  it('a volume without air leads with the percentile looks, and still reaches the CT ones', () => {
    const cropped = ds({ stats: stats(0) });
    expect(defaultLookSet(cropped)).toBe('auto');
    expect(looksFor(vol(), cropped, 'auto').map((l) => [l.id, l.display])).toEqual([
      ['contrast', { scale: { kind: 'linear', lo: 100, hi: 1000 } }],
      ['hot', { scale: { kind: 'linear', lo: 900, hi: 1000 }, colormap: 'hot' }],
    ]);
    expect(looksFor(vol(), cropped, 'ct').map((l) => l.id)).toEqual([
      'brain',
      'soft-tissue',
      'bone',
      'bone-mip',
    ]);
  });

  it('drops a look that would draw what the layer already draws', () => {
    const asBrain = vol({ scale: linear(80, 40) as VolumeLayer['scale'] });
    expect(looksFor(asBrain, ds(), 'ct').map((l) => l.id)).toEqual([
      'soft-tissue',
      'bone',
      'bone-mip',
    ]);
  });

  it('clamps the Bone MIP slab to what the volume can take: one voxel up to 63', () => {
    const coarse = ds({ spacing: [8, 8, 8] } as Partial<VolumeDataset>);
    expect(looksFor(vol(), coarse, 'ct').at(-1)?.display.slab?.thicknessMm).toBe(8);
  });

  it('labels, tensors, RGB and every other kind get no looks, only their plain card', () => {
    const none: [Layer, VolumeDataset | undefined][] = [
      [vol(), ds({ isLabel: true })],
      [vol({ tensor: { order: 'fsl', basis: 'fsl', stride: 1, minFA: 0 } }), ds()],
      [vol(), ds({ dtype: 'rgb24' })],
      [{ ...vol(), kind: 'points' } as unknown as Layer, ds()],
      [vol(), undefined],
    ];
    for (const [layer, dataset] of none) {
      expect(takesLooks(layer, dataset)).toBe(false);
      expect(allLooks(layer, dataset)).toEqual([]);
    }
  });
});

describe('lookName — what a pane badge says', () => {
  it('names a look from either set, and an edited one "Own look"', () => {
    const bone = looksFor(vol(), ds(), 'ct').find((l) => l.id === 'bone')!;
    expect(lookName(vol(), ds(), bone.display)).toBe('Bone');
    expect(lookName(vol(), ds(), { scale: { kind: 'linear', lo: 100, hi: 1000 } })).toBe(
      'Contrast'
    );
    expect(lookName(vol(), ds(), { ...bone.display, scale: linear(2700, 600) as never })).toBe(
      'Own look'
    );
  });
});
