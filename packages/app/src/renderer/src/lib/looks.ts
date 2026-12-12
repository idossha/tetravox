/**
 * §8's Compare looks: the ready-made ways a volume can be shown in one pane (§4.5's
 * `SliceView.layerDisplay`), each a card in the strip. The numbers come from the window presets
 * (`panels/histogram/presets.ts`) — CT windows in HU, the rest from the volume's percentiles — so a
 * card and the Presets menu can never disagree.
 */

import type {
  Dataset,
  Layer,
  SliceView,
  VolumeDataset,
  VolumeDisplayOverride,
} from '@tetravox/engine';
import { slabRangeMm } from '@tetravox/engine';
import type { CtPresetId, PresetId } from '../panels/histogram/presets';
import { applyPreset, looksLikeCt } from '../panels/histogram/presets';
import { withWindow } from '../panels/layers/volume/patches';
import { paneShows } from './layout';

export type LookId = 'brain' | 'soft-tissue' | 'bone' | 'bone-mip' | 'contrast' | 'hot';

export interface Look {
  id: LookId;
  /** The card's caption and the pane badge: one or two words, no numbers. */
  label: string;
  /** What the card's tooltip says the look is for. */
  title: string;
  display: VolumeDisplayOverride;
}

/** Thick enough that an electrode shaft crossing the plane obliquely reads as a line. */
export const BONE_MIP_MM = 6;

const CT: readonly { id: LookId; label: string; title: string; preset: CtPresetId; mip?: true }[] =
  [
    { id: 'brain', label: 'Brain', title: 'CT brain window', preset: 'ct-brain' },
    {
      id: 'soft-tissue',
      label: 'Soft tissue',
      title: 'CT soft-tissue window',
      preset: 'ct-soft-tissue',
    },
    { id: 'bone', label: 'Bone', title: 'CT bone window', preset: 'ct-bone' },
    {
      id: 'bone-mip',
      label: 'Bone MIP',
      title: `CT bone window, brightest voxel over ${BONE_MIP_MM} mm: electrodes read as lines`,
      preset: 'ct-bone',
      mip: true,
    },
  ];

const AUTO: readonly { id: LookId; label: string; title: string; preset: PresetId; hot?: true }[] =
  [
    {
      id: 'contrast',
      label: 'Contrast',
      title: 'The upper half of intensities spread over the whole gray scale',
      preset: 'p50-p99.9',
    },
    {
      id: 'hot',
      label: 'Hot spots',
      title: 'The brightest 5% in colour, the rest dark',
      preset: 'p95-p99.9',
      hot: true,
    },
  ];

export type LookSet = 'ct' | 'auto';

/** A volume whose display a look can change: not labels, tensors or RGB, which ignore it (§4.5). */
export function takesLooks(layer: Layer, ds: Dataset | undefined): ds is VolumeDataset {
  return (
    layer.kind === 'volume' &&
    ds?.kind === 'volume' &&
    !ds.isLabel &&
    layer.tensor === undefined &&
    ds.dtype !== 'rgb24' &&
    ds.dtype !== 'rgba32'
  );
}

/** Which set a volume is offered first; `looksLikeCt` only orders, a cropped CT still reaches CT. */
export function defaultLookSet(ds: VolumeDataset): LookSet {
  return looksLikeCt(ds.stats) ? 'ct' : 'auto';
}

/** The looks of one set for a volume, dropping any that would draw what the layer already draws. */
export function looksFor(layer: Layer, ds: Dataset | undefined, set: LookSet): Look[] {
  return catalogue(layer, ds, set).filter((look) => !drawsAsLayer(look.display, layer));
}

function catalogue(layer: Layer, ds: Dataset | undefined, set: LookSet): Look[] {
  if (!takesLooks(layer, ds)) return [];
  return set === 'ct'
    ? CT.map(({ id, label, title, preset, mip }) => {
        const { min, max } = slabRangeMm(ds);
        const display: VolumeDisplayOverride = {
          scale: withWindow(applyPreset(preset, ds.stats)),
          colormap: 'gray',
        };
        if (mip)
          display.slab = { mode: 'max', thicknessMm: Math.min(max, Math.max(min, BONE_MIP_MM)) };
        return { id, label, title, display };
      })
    : AUTO.map(({ id, label, title, preset, hot }) => ({
        id,
        label,
        title,
        display: {
          scale: withWindow(applyPreset(preset, ds.stats)),
          ...(hot && { colormap: 'hot' }),
        },
      }));
}

/** Whether a look changes nothing about how the layer draws. */
function drawsAsLayer(display: VolumeDisplayOverride, layer: Layer): boolean {
  if (layer.kind !== 'volume') return true;
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  return (
    (display.scale === undefined || same(display.scale, layer.scale)) &&
    (display.colormap === undefined || display.colormap === layer.colormap) &&
    (display.slab === undefined || same(display.slab, layer.slab))
  );
}

/** A pane's look without its opacity, which is the pane's fusion setting and not part of a look. */
function lookPart(display: VolumeDisplayOverride | undefined): VolumeDisplayOverride | undefined {
  if (display === undefined) return undefined;
  const { opacity, ...rest } = display;
  void opacity;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

/**
 * The name of a pane's look of a layer, from either set; `Own look` once its numbers were edited;
 * `undefined` when the pane overrides nothing but its opacity.
 */
export function lookName(
  layer: Layer,
  ds: Dataset | undefined,
  display: VolumeDisplayOverride | undefined
): string | undefined {
  const part = lookPart(display);
  if (part === undefined) return undefined;
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const all = [...catalogue(layer, ds, 'ct'), ...catalogue(layer, ds, 'auto')];
  return all.find((look) => same(look.display, part))?.label ?? 'Own look';
}

/** Whether a pane shows a layer in exactly this look (`undefined`: the layer's own look). */
export function showsLook(own: VolumeDisplayOverride | undefined, look: Look | undefined): boolean {
  const part = lookPart(own);
  return look === undefined
    ? part === undefined
    : JSON.stringify(part) === JSON.stringify(look.display);
}

/**
 * A volume's looks in the order the pane's Look menu lists them and digits `1`… pick them: the set
 * `looksLikeCt` puts first, then the other (§8).
 */
export function orderedLooks(layer: Layer, ds: Dataset | undefined): Look[] {
  if (!takesLooks(layer, ds)) return [];
  const first = defaultLookSet(ds);
  return [...looksFor(layer, ds, first), ...looksFor(layer, ds, first === 'ct' ? 'auto' : 'ct')];
}

/** The pane look that results from picking `look` (`undefined`: own look), keeping the pane's opacity. */
export function pickLook(
  own: VolumeDisplayOverride | undefined,
  look: Look | undefined
): VolumeDisplayOverride | undefined {
  const opacity = own?.opacity;
  if (look === undefined) return opacity === undefined ? undefined : { opacity };
  return { ...look.display, ...(opacity !== undefined && { opacity }) };
}

/** Every look of a layer, both sets: what the strip draws thumbnails for. */
export function allLooks(layer: Layer, ds: Dataset | undefined): Look[] {
  return [...looksFor(layer, ds, 'ct'), ...looksFor(layer, ds, 'auto')];
}

/** The store key of a card's thumbnail: the layer id for the plain card, `id|look` for a look. */
export function thumbKey(layerId: string, look?: LookId): string {
  return look === undefined ? layerId : `${layerId}|${look}`;
}

/** The volume a Compare pane's Look menu and digits act on: the lowest shown layer that takes looks. */
export function paneBase(
  pane: Pick<SliceView, 'layerVisibility'>,
  layers: readonly Layer[],
  datasets: readonly Dataset[]
): Layer | undefined {
  return layers.find(
    (l) =>
      l.visible &&
      paneShows(pane, l.id) &&
      takesLooks(
        l,
        datasets.find((d) => d.id === l.datasetId)
      )
  );
}
