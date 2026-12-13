/**
 * Every edit the §8 volume property editor can make, as a pure `Partial<VolumeLayer>`.
 *
 * §8's rule is "everything the UI can do must be reachable from the `Engine` API alone. No logic in
 * React." That splits a control into two halves, and this file is the half worth testing: given the
 * layer as it is and what the user just did, **what patch goes to `Engine.updateLayer`**. The `.tsx`
 * beside it is then only inputs and a `controller.patchLayer(id, …)` call.
 *
 * Nothing here reads a dataset's samples. `Stats` (§4.2, computed exactly in the worker) is the only
 * source for a seeded value, which is why hitting a preset costs nothing.
 */

import type {
  Capabilities,
  ColormapName,
  Scale,
  Threshold,
  VolumeClearBackground,
  VolumeDataset,
  VolumeLayer,
  VolumeRaycast,
  VolumeSlab,
} from '@tetravox/engine';
import {
  backgroundLevel,
  isColormapName,
  raycastOpacity,
  raycastScale,
  sampleColormap,
  slabRangeMm,
} from '@tetravox/engine';
import type { ValueWindow } from '../../histogram/presets';
import { normalizeWindow } from '../../histogram/presets';

/** §4.1's frozen `ColormapName` union, in declaration order, for the picker. */
export const COLORMAPS: readonly ColormapName[] = [
  'gray',
  'viridis',
  'plasma',
  'inferno',
  'magma',
  'cividis',
  'turbo',
  'jet',
  'hot',
  'cool',
  'bone',
  'coolwarm',
  'bwr',
  'freesurfer-heat',
  'blue-cyan',
];

export const LABEL_MODES: readonly VolumeLayer['labelMode'][] = ['fill', 'outline', 'both'];

// ------------------------------------------------------------------------------------------------
// Scale
// ------------------------------------------------------------------------------------------------

/**
 * The value window a `Scale` displays, whichever kind it is.
 *
 * A `heat` scale's window is `[min, max]` and **not** `[-max, max]`: the negative branch is a
 * reflection of the positive one (§7.6), so the handles the user drags are the two numbers that
 * exist, not the four the bake produces.
 */
export function scaleWindow(scale: Scale): ValueWindow {
  return scale.kind === 'linear'
    ? { lo: scale.lo, hi: scale.hi }
    : { lo: scale.min, hi: scale.max };
}

/** Volume contrast uses a linear window with nonzero width for the colormap bake. */
export function withWindow(window: ValueWindow): Scale {
  const { lo, hi } = normalizeWindow(window);
  return { kind: 'linear', lo, hi };
}

// ------------------------------------------------------------------------------------------------
// Threshold
// ------------------------------------------------------------------------------------------------

/**
 * Patch a `Threshold`, keeping `lo <= hi` and `softEdge` inside §4.2's definition.
 *
 * §4.2 defines `softEdge` as "the **width of the alpha ramp as a fraction of `hi - lo`**; 0 = hard
 * discard" — so it is a 0..1 number, not a count of bins and not a fraction of one bin. The editor
 * clamps it here because the shader divides by it.
 */
export function patchThreshold(threshold: Threshold, patch: Partial<Threshold>): Threshold {
  const next = { ...threshold, ...patch };
  if (patch.lo !== undefined && patch.hi === undefined) next.hi = Math.max(next.hi, next.lo);
  else if (patch.hi !== undefined && patch.lo === undefined) next.lo = Math.min(next.lo, next.hi);
  else if (next.hi < next.lo) next.hi = next.lo;
  next.softEdge = Math.min(1, Math.max(0, next.softEdge));
  return next;
}

/**
 * §4.4's `clearBackground` toggle and cut-off. A layer with the field absent is off; a non-finite
 * cut-off is dropped, which means "the background level" rather than a NaN in a uniform.
 */
export function patchClearBackground(
  layer: VolumeLayer,
  patch: Partial<VolumeClearBackground>
): Pick<VolumeLayer, 'clearBackground'> {
  const next: VolumeClearBackground = { enabled: false, ...layer.clearBackground, ...patch };
  if (next.value === undefined || !Number.isFinite(next.value)) delete next.value;
  return { clearBackground: next };
}

/** The cut-off the shader applies: the layer's own, else the volume's background level. */
export function clearBackgroundValue(layer: VolumeLayer, ds: VolumeDataset): number {
  const v = layer.clearBackground?.value;
  return v !== undefined && Number.isFinite(v) ? v : backgroundLevel(ds.stats);
}

/** §4.4's `slab`: the panel's mode selector adds `'off'`, which is the field absent. */
export type SlabChoice = 'off' | VolumeSlab['mode'];

/** The thickness a slab starts at when it is switched on, clamped to the volume's range. */
export const SLAB_DEFAULT_MM = 10;

/**
 * §4.4's `slab` mode and thickness. `'off'` drops the field (the plain slice); a thickness is
 * clamped to `slabRangeMm` — one smallest voxel up to the tap cap — and a non-finite one is the default.
 */
export function patchSlab(
  layer: VolumeLayer,
  ds: VolumeDataset,
  patch: { mode?: SlabChoice; thicknessMm?: number }
): Pick<VolumeLayer, 'slab'> {
  const mode = patch.mode ?? layer.slab?.mode ?? 'off';
  if (mode === 'off') return { slab: undefined };
  const { min, max } = slabRangeMm(ds);
  const want = patch.thicknessMm ?? layer.slab?.thicknessMm ?? SLAB_DEFAULT_MM;
  const t = Number.isFinite(want) ? want : SLAB_DEFAULT_MM;
  return { slab: { mode, thicknessMm: Math.min(max, Math.max(min, t)) } };
}

// ------------------------------------------------------------------------------------------------
// Volume render (§4.4's raycast)
// ------------------------------------------------------------------------------------------------

export type RaycastLookId = 'auto' | 'bone' | 'skin' | 'metal';

/**
 * A render "look": its own window plus its opacity ramp, in one click. The HU looks are absolute,
 * like the CT window presets; `docs/DECISIONS.md` (2026-12-12) says where each number comes from.
 */
export const RAYCAST_LOOKS: readonly { id: RaycastLookId; label: string; title: string }[] = [
  { id: 'auto', label: 'Auto', title: "From this volume's percentiles: the upper half shows" },
  { id: 'bone', label: 'Bone (CT)', title: 'Opaque from 200 HU, fully at 1000 HU' },
  { id: 'skin', label: 'Skin (CT)', title: 'The soft-tissue surface against air: −300 to −100 HU' },
  { id: 'metal', label: 'Metal (CT)', title: 'Electrodes and implants: 2000 to 2500 HU' },
];

const HU_LOOKS: Record<
  Exclude<RaycastLookId, 'auto'>,
  { window: ValueWindow; opacity: { lo: number; hi: number; max: number } }
> = {
  bone: { window: { lo: 150, hi: 1500 }, opacity: { lo: 200, hi: 1000, max: 0.2 } },
  skin: { window: { lo: -300, hi: 300 }, opacity: { lo: -300, hi: -100, max: 0.5 } },
  metal: { window: { lo: 2000, hi: 3071 }, opacity: { lo: 2000, hi: 2500, max: 1 } },
};

/** The window and ramp a look sets; the mode is left alone. */
export function raycastLook(
  id: RaycastLookId,
  stats: VolumeDataset['stats']
): Required<Pick<VolumeRaycast, 'scale' | 'opacity'>> {
  if (id === 'auto') {
    const p = stats.percentiles;
    return {
      scale: withWindow({ lo: p['50'], hi: p['99.9'] }),
      opacity: { lo: p['50'], hi: p['99'], max: 0.05 },
    };
  }
  const look = HU_LOOKS[id];
  return { scale: withWindow(look.window), opacity: { ...look.opacity } };
}

/** Which look the render already is, or `null` once a number was edited. */
export function activeRaycastLook(
  layer: VolumeLayer,
  stats: VolumeDataset['stats']
): RaycastLookId | null {
  const r = layer.raycast;
  if (r?.scale === undefined || r.opacity === undefined) return null;
  const same = (a: object, b: object): boolean => JSON.stringify(a) === JSON.stringify(b);
  for (const { id } of RAYCAST_LOOKS) {
    const want = raycastLook(id, stats);
    if (same(want.scale, r.scale) && same(want.opacity, r.opacity)) return id;
  }
  return null;
}

/**
 * One edit of §4.4's `raycast`: `null` turns it off (the field absent), a mode or a look keeps the
 * rest (the `'slice'` look drops the render's own window and ramp), and a number writes the whole ramp or window it belongs to, seeded from what is drawn now.
 */
export function patchRaycast(
  layer: VolumeLayer,
  stats: VolumeDataset['stats'],
  edit:
    | null
    | { mode: VolumeRaycast['mode'] }
    | { look: RaycastLookId | 'slice' }
    | { opacity: Partial<{ lo: number; hi: number; max: number }> }
    | { window: Partial<ValueWindow> }
): Pick<VolumeLayer, 'raycast'> {
  if (edit === null) return { raycast: undefined };
  const base: VolumeRaycast = layer.raycast ?? { mode: 'mip' };
  if ('mode' in edit) return { raycast: { ...base, mode: edit.mode } };
  if ('look' in edit) {
    if (edit.look !== 'slice') return { raycast: { ...base, ...raycastLook(edit.look, stats) } };
    // Back to following the slice window: no own window, and the ramp derived from it again.
    const { scale: _scale, opacity: _opacity, ...rest } = base;
    return { raycast: rest };
  }
  if ('opacity' in edit) {
    const o = { ...raycastOpacity(layer), ...edit.opacity };
    return { raycast: { ...base, opacity: { ...o, max: Math.min(1, Math.max(0, o.max)) } } };
  }
  return {
    raycast: {
      ...base,
      scale: withWindow({ ...scaleWindow(raycastScale(layer)), ...edit.window }),
    },
  };
}

/** The threshold window the histogram draws handles for. */
export function thresholdWindow(threshold: Threshold): ValueWindow {
  return { lo: threshold.lo, hi: threshold.hi };
}

// ------------------------------------------------------------------------------------------------
// Interpolation — §7.1's named fallback, and audit P2-08
// ------------------------------------------------------------------------------------------------

export type ForcedNearest =
  /** §4.4: "Forced to `'nearest'` when `dataset.isLabel`" — a definition, not a degradation. */
  | { reason: 'label'; detail: string }
  /**
   * §7.1: "`OES_texture_float_linear` absent ⇒ force `interpolation:'nearest'` on R32F layers **and
   * flag it in the layer panel**". Phase 1 forced it and never flagged it (audit P2-08).
   */
  | { reason: 'floatLinear'; detail: string }
  | null;

/**
 * Why this layer cannot be interpolated, or `null` when it can.
 *
 * The signal is `VolumeDataset.gpu.filterable` (§4.3: "LINEAR is legal on this format on this GPU"),
 * not a re-derivation from the format name: the §6.1 ladder decides the format and `caps` decides
 * whether it filters, and the loader has already combined them into that one boolean.
 */
export function forcedNearest(ds: VolumeDataset, caps: Capabilities | null): ForcedNearest {
  if (ds.isLabel) {
    return {
      reason: 'label',
      detail:
        'Label volumes sample nearest by definition (§4.4) — an interpolated id is not an id.',
    };
  }
  if (ds.gpu.filterable) return null;
  const renderer = caps?.renderer ?? 'this renderer';
  return {
    reason: 'floatLinear',
    detail:
      `${ds.gpu.format} is not filterable on ${renderer} ` +
      '(OES_texture_float_linear absent, §7.1), so this layer is forced to nearest.',
  };
}

/** The interpolation actually in effect, which is not always the one on the layer. */
export function effectiveInterpolation(
  layer: VolumeLayer,
  ds: VolumeDataset,
  caps: Capabilities | null
): VolumeLayer['interpolation'] {
  return forcedNearest(ds, caps) === null ? layer.interpolation : 'nearest';
}

// ------------------------------------------------------------------------------------------------
// 4D
// ------------------------------------------------------------------------------------------------

/**
 * A 4D frame step, clamped to the dataset — or `null` when there is nowhere to go.
 *
 * Returning `null` rather than a no-op patch is what lets the spinner disable its own arrows: §8's
 * controls say what they can do, and audit P2-05 is what happens when they do not.
 */
export function volumeIndexPatch(
  layer: VolumeLayer,
  ds: VolumeDataset,
  next: number
): Partial<VolumeLayer> | null {
  const clamped = Math.round(next);
  if (clamped < 0 || clamped >= ds.nvols || clamped === layer.volumeIndex) return null;
  return { volumeIndex: clamped };
}

// ------------------------------------------------------------------------------------------------
// Label display
// ------------------------------------------------------------------------------------------------

/** §7.0.5's outline width is in **render-target px**, so it is clamped to a sane pixel range. */
export function clampOutlineWidth(px: number): number {
  if (!Number.isFinite(px)) return 1;
  return Math.min(8, Math.max(0.5, px));
}

// ------------------------------------------------------------------------------------------------
// §8's "current colormap painted along the x axis"
// ------------------------------------------------------------------------------------------------

/**
 * `#rrggbb` from `sampleColormap`'s triple.
 *
 * **That triple is 0..255, not §4.1's 0..1** — the colour tables are stored the way §7.6's `.json`
 * colormaps and every LUT file write them, and only `MeshTag.color` / `LabelEntry.color` are
 * normalised on the way in. A second `× 255` here saturates every channel and paints the strip
 * white, which is how this was caught.
 */
function hex(rgb: readonly [number, number, number]): string {
  const c = (v: number): string =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0');
  return `#${c(rgb[0])}${c(rgb[1])}${c(rgb[2])}`;
}

/**
 * Evenly-spaced CSS stops of a colormap, low → high, for the histogram's strip.
 *
 * Sampled through the **engine's** `sampleColormap` (§7.6), re-exported from `@tetravox/engine`
 * exactly so this is possible: a copy of the tables in the app would be a second source of truth
 * against the pane, which is the failure mode a viewer must never have.
 *
 * Returns `[]` for a user `.json` colormap id — §4.4 allows a `string` there, the engine resolves it
 * and the app has no table for it — and the strip then falls back to its neutral rail rather than
 * painting a colormap that is not the one on screen.
 */
export function colormapStops(name: ColormapName | string, count = 17): readonly string[] {
  if (!isColormapName(String(name))) return [];
  const n = Math.max(2, Math.round(count));
  return Array.from({ length: n }, (_, i) =>
    hex(sampleColormap(name as ColormapName, i / (n - 1)))
  );
}
