/**
 * **The volume layer's 3D surface** — §4.4's `VolumeLayer.iso3d` (directed task 2, 2026-08-28).
 *
 * The maintainer's ask was "render isosurfaces of NIfTI in the 3D viewer". Almost none of that is new
 * machinery: `marchingCubes` has existed since Phase 1, `layers/iso.ts` already owns that op with
 * latest-wins and a `GpuStore` cache, and §7.2 already draws an `IsoDrawItem`. What was missing was an
 * *owner*. A user who wants the surface of the T1 they are already looking at should not have to add a
 * second layer, point it back at the same dataset, and then keep the two in step by hand — and if they
 * did, nothing would keep the surface on the 4D frame the volume is showing, or on the regions the
 * region panel just hid. (One op **was** added: label volumes needed `marchingCubesLabel`, for the
 * reason below.)
 *
 * So the volume layer owns it. This module is the derivation, and it is **pure**: given the layer and
 * its dataset it returns the `IsosurfaceLayer`s that layer implies, and the engine reconciles one
 * `IsoLayerRuntime` per returned layer. Everything the ownership promises falls out of that:
 *
 * | promise | what makes it true |
 * |---|---|
 * | follows the 4D frame | `source.volumeIndex` is the volume layer's `volumeIndex` |
 * | follows visibility | `visible` is `layer.visible && iso3d.enabled` |
 * | follows region visibility / recolour | the label case reads `visibleLabels` / `selectedLabels` / `labelColors` on every derivation |
 * | removed with the volume | the runtimes are keyed by the volume layer's id and dropped with it |
 * | latest-wins on a slider drag | `IsoLayerRuntime` already is (§5 rule 6) |
 *
 * **Why a region is its own op, not a level.** A label volume's samples are the ids themselves, so
 * the level set `value ≥ k − 0.5` is the **union of every id at or above `k`** — which is region `k`
 * only if the ids nest, and SimNIBS's do not (`final_tissues` is 1 WM, 2 GM, 3 CSF, 5 scalp,
 * 7 compact bone … `[DATA]`, and 4 is absent). Levelling a label volume gives a plausible-looking
 * head that is not the tissue asked for; measured on `final_tissues`, "compact bone" at 6.5 came
 * back as the whole outer head. So a region is isolated **at the sample**: §6.5.2's
 * `marchingCubesLabel` reads the volume through `value == label ? 1 : 0` and marches at 0.5.
 * `IsosurfaceLayer.source.label` is what selects that op, and `iso` is unread when it is set.
 */

import { IsoLayerRuntime } from './iso';
import type { DrawItem, LayerRuntimeContext, PickItem } from './runtime';
import { isSliceView } from '../scene/store';
import type {
  IsosurfaceLayer,
  LabelTable,
  Stats,
  VolumeDataset,
  VolumeIso3d,
  VolumeLayer,
  vec4,
  View,
} from '../scene/types';

const DEFAULT_ISO3D_COLOR: vec4 = [0.85, 0.78, 0.72, 1];

/** A minimum at or below this is air in Hounsfield units — the CT signature §8's presets use too. */
const CT_AIR_HU = -500;
/** CT padding outside the scan circle (−1024, −2048, −3024 HU …) below this is not the object's air. */
const CT_PADDING_HU = -1100;

/**
 * The level the **Surface** switch turns on at: the object's outer boundary against its background
 * (§4.4, 2026-12-12), from `Stats` alone.
 *
 * * **CT** (minimum ≤ −500 HU): Otsu's split of the 256-bin histogram, padding excluded — air
 *   against everything else, so skin. Where the best split is a run of equal ones (an empty valley
 *   between air and tissue), its middle.
 * * **Other volumes**: `p2 + 0.1 · (p98 − p2)`, BET's background/foreground threshold over the robust
 *   range. Otsu is no good on an MRI: its bright, broad tissue class drags the split into the tissue
 *   (6362 on ernie's T1, inside the scalp, where this rule gives 2035 `[MEAS]`).
 * * **Signed data** (`p2` below −10 % of `p98`, a z-map rather than an MRI's ringing): p95, the
 *   previous default, because a robust-range level of a zero-centred map encloses everything.
 *
 * The old default for every volume was p95, which on a T1 is a level inside the white matter's
 * texture — 3.0 M triangles that are not the head on ernie, and past §6.3's cap on a 0.5 mm T1.
 */
export function iso3dSuggestedLevel(s: Stats): number {
  const p2 = s.percentiles['2'];
  const p98 = s.percentiles['98'];
  const p95 = s.percentiles['95'];
  if (s.min <= CT_AIR_HU) {
    const t = otsu(s.histogram, s.histogramLo, s.histogramHi, CT_PADDING_HU);
    if (t !== null) return t;
  }
  if (Number.isFinite(p2) && Number.isFinite(p98) && p98 > p2 && p2 >= -0.1 * p98) {
    return p2 + 0.1 * (p98 - p2);
  }
  return Number.isFinite(p95) ? p95 : (s.min + s.max) / 2;
}

/**
 * Otsu's threshold over the bins whose centre is at or above `floor`, as a value: the edge between
 * the two classes with the largest between-class variance, or the middle of the run of edges that
 * tie for it. `null` when fewer than two bins hold samples.
 */
export function otsu(hist: Uint32Array, lo: number, hi: number, floor: number): number | null {
  const n = hist.length;
  const w = (hi - lo) / n;
  if (!(w > 0)) return null;
  const centre = (i: number): number => lo + (i + 0.5) * w;
  let total = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    if (centre(i) < floor) continue;
    total += hist[i]!;
    sum += hist[i]! * centre(i);
  }
  let best = 0;
  let first = -1;
  let last = -1;
  let w0 = 0;
  let s0 = 0;
  for (let i = 0; i < n - 1; i++) {
    if (centre(i) >= floor) {
      w0 += hist[i]!;
      s0 += hist[i]! * centre(i);
    }
    const w1 = total - w0;
    if (w0 === 0 || w1 === 0) continue;
    const d = s0 / w0 - (sum - s0) / w1;
    const v = w0 * w1 * d * d;
    if (v > best) {
      best = v;
      first = i;
      last = i;
    } else if (v === best) {
      last = i;
    }
  }
  if (first < 0) return null;
  // The edge after bin `i` is `lo + (i + 1) · w`.
  return lo + ((first + last) / 2 + 1) * w;
}

/**
 * The settings the **3D surface** switch turns on with: {@link iso3dSuggestedLevel} for a scalar
 * volume; `iso` is unused for a label volume, where each region is its own surface.
 */
export function defaultIso3d(ds: VolumeDataset): VolumeIso3d {
  const iso = iso3dSuggestedLevel(ds.stats);
  return {
    enabled: true,
    iso,
    color: [...DEFAULT_ISO3D_COLOR] as vec4,
    opacity: 1,
    smooth: true,
    faceMode: 'both',
  };
}

/** The id of one derived surface: the volume layer's id, and the region's when there is one. */
export function iso3dLayerId(volumeLayerId: string, label?: number): string {
  return label === undefined ? `${volumeLayerId}#iso3d` : `${volumeLayerId}#iso3d:${label}`;
}

/** The regions a label volume's 3D surface covers: the visible ones, narrowed to a selection. */
export function iso3dLabels(layer: VolumeLayer, ds: VolumeDataset): number[] {
  const ids = ds.labelIds;
  if (ids === undefined) return [];
  const visible = layer.visibleLabels;
  const visibleSet = visible === undefined ? null : new Set(visible);
  // A selection narrows; an empty selection is "no narrowing", not "nothing", because that is what
  // the region panel's own emphasis means and a cleared selection must not empty the 3D view.
  const selected = layer.selectedLabels;
  const selectedSet = selected !== undefined && selected.length > 0 ? new Set(selected) : null;
  const out: number[] = [];
  for (const id of ids) {
    // Label 0 is background in every LUT the reference data ships; its surface is the bounding box.
    if (id === 0) continue;
    if (visibleSet !== null && !visibleSet.has(id)) continue;
    if (selectedSet !== null && !selectedSet.has(id)) continue;
    out.push(id);
  }
  return out;
}

/** A region's colour: the layer's override first, then the dataset's LUT, then mid grey. */
export function iso3dLabelColor(
  layer: VolumeLayer,
  table: LabelTable | undefined,
  id: number
): vec4 {
  const override = layer.labelColors?.[id];
  if (override !== undefined) return override;
  const entry = table?.byId.get(id);
  if (entry !== undefined) return entry.color;
  return [0.6, 0.6, 0.6, 1];
}

/**
 * The `IsosurfaceLayer`s a volume layer implies — `[]` when it has no `iso3d`, or it is off.
 *
 * The returned layers are **derived, never stored**: they are not in `Scene.layers`, they are not in
 * a `ViewSpec`, and the only thing persisted is the `iso3d` block they were computed from. Deriving
 * them afresh on every reconcile is what keeps them in step with the volume for free.
 */
export function derivedIsoLayers(layer: VolumeLayer, ds: VolumeDataset): IsosurfaceLayer[] {
  if (layer.tensor !== undefined) return [];
  const spec = layer.iso3d;
  if (spec === undefined || !spec.enabled) return [];
  const common = {
    kind: 'iso' as const,
    datasetId: layer.datasetId,
    visible: layer.visible,
    // The layer's opacity slider governs its surfaces as it governs its slices; `iso3d.opacity` is
    // a multiplier on top (1 by default, so a scene saved before this looks the same). A surface
    // that ignored the slider read as a bug to every user who dragged it (2026-08-30).
    opacity: layer.opacity * spec.opacity,
    // §7.2.3 (2026-12-11): a click on the surface moves the cursor there, so it follows the volume
    // layer's own `pickable`, and the hit reports that layer.
    pickable: layer.pickable,
    showColorbar: false,
    smooth: spec.smooth,
    faceMode: spec.faceMode,
  };
  if (!ds.isLabel) {
    return [
      {
        ...common,
        id: iso3dLayerId(layer.id),
        name: `${layer.name} · surface`,
        source: { datasetId: layer.datasetId, volumeIndex: layer.volumeIndex },
        iso: spec.iso,
        color: spec.color,
      },
    ];
  }
  return iso3dLabels(layer, ds).map((id) => ({
    ...common,
    // The region panel's per-label slider (`labelOpacity`) dims this region's surface exactly as it
    // dims its fill on the slices; without it the slider visibly did nothing in 3D (2026-08-30).
    opacity: common.opacity * (layer.labelOpacity?.[id] ?? 1),
    id: iso3dLayerId(layer.id, id),
    name: `${ds.labelTable?.byId.get(id)?.name ?? `label ${id}`} · surface`,
    // `source.label` is what makes this the region's **own** boundary rather than a level set of the
    // ids; `iso` is unread on this path and carries the level only for a reader's benefit.
    source: { datasetId: layer.datasetId, volumeIndex: layer.volumeIndex, label: id },
    iso: 0.5,
    color: iso3dLabelColor(layer, ds.labelTable, id),
  }));
}

/**
 * The runtime of one derived surface: `IsoLayerRuntime`, restricted to the **3D** panes.
 *
 * Task 2 is "isosurfaces in the 3D pane". A slice pane already draws the volume itself, and drawing
 * the surface's cross-section over it would be a second, differently-thresholded copy of the same
 * data; §7.4's `contoursIn2D` is the control that exists for that and it belongs to mesh layers.
 * Everything else — the op, latest-wins, the cache key, the draw item — is inherited unchanged.
 */
export class Iso3dLayerRuntime extends IsoLayerRuntime {
  readonly #notify: () => void;
  /**
   * The `loading` value the owner has already been told about.
   *
   * Remembered rather than sampled either side of the `super` call, because the **completion** edge
   * happens in the op's `then` — the base clears its in-flight key there and asks for a render — so
   * by the time the next `drawItems` runs, both samples read `false` and the edge is invisible. The
   * progress bar then sticks at "building" forever with the surface already on screen.
   */
  #notified = false;

  constructor(
    layer: IsosurfaceLayer,
    ds: VolumeDataset,
    ctx: LayerRuntimeContext,
    notify: () => void
  ) {
    super(layer, ds, ctx, true);
    this.#notify = notify;
  }

  /**
   * The 3D restriction, and the one place a `loading` edge can be observed.
   *
   * The base runtime issues its op from `drawItems` and clears the flag from the op's `then`, and
   * that `then` asks for a render — so every change of "is this surface building?" is observable
   * **here**, on the frame after it happens, by comparing against what the owner was last told
   * ({@link Iso3dLayerRuntime.#notified}). That is what lets the engine emit a `layers` event and §8
   * draw a load card, without the base runtime — which nothing else needs this for — growing a
   * callback.
   */
  override drawItems(view: View): DrawItem[] {
    if (isSliceView(view)) return [];
    const items = super.drawItems(view);
    if (this.loading !== this.#notified) {
      this.#notified = this.loading;
      this.#notify();
    }
    return items;
  }

  override pickItems(view: View): PickItem[] {
    return isSliceView(view) ? [] : super.pickItems(view);
  }
}

/** One derived surface's runtime, ready for the engine's reconcile. */
export function createIso3dRuntime(
  layer: IsosurfaceLayer,
  ds: VolumeDataset,
  ctx: LayerRuntimeContext,
  notify: () => void
): Iso3dLayerRuntime {
  return new Iso3dLayerRuntime(layer, ds, ctx, notify);
}
