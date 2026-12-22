/**
 * The `iso` layer runtime — §4.4's `IsosurfaceLayer`, the engine half of marching cubes / tets.
 *
 * The `tvx-geom` half landed in Phase 1 with an analytic-sphere test, and §6.5.2 already exposes it
 * as two ops. This runtime's whole job is therefore **owning the op and its cache**:
 *
 * * a volume source issues `marchingCubes` on `(volumeIndex, iso, smooth)`;
 * * a mesh source issues `marchingTets` on `(field, component, iso)`;
 * * both come back as a `SurfacePayload` — the same shape `surface` / `boundary` return — so the
 *   result uploads through `GpuStore.uploadSurface` and draws through the §7.4 mesh program with no
 *   new geometry path at all.
 *
 * **Latest-wins on `iso:<layerId>`** (§5 rule 6): dragging an isovalue slider replaces its own
 * pending request rather than queueing one surface per pixel of travel. The request is `track`ed, so
 * `whenSettled()` — and therefore every golden — waits for it (§7.2).
 *
 * `source.datasetId` is the dataset the surface is computed *from*; `layer.datasetId` is the one the
 * layer hangs off. They are the same by construction (`scene/defaults.ts` seeds them together), and
 * this runtime uses the layer's, because that is the handle the registry gave it.
 */

import { pickableIn, visibleIn } from './runtime';
import type { DrawItem, IsoDrawItem, LayerRuntime, LayerRuntimeContext, PickItem } from './runtime';
import type { ProbeRow } from '../api';
import type { ComponentSel, SurfacePayload } from '@tetravox/protocol';
import type { ComputeClient } from '@tetravox/wasm';
import type {
  Dataset,
  DatasetId,
  IsosurfaceLayer,
  LayerId,
  MeshDataset,
  vec3,
  View,
  VolumeDataset,
} from '../scene/types';

/**
 * The `GpuStore` key of one isosurface: its owner and its inputs, so a changed isovalue is a
 * different surface.
 *
 * `revision` is `VolumeDataset.valuesRevision`: new values under the same level are a new surface too.
 *
 * The layer id is in it so each runtime owns its entries: a superseded level is freed when the next
 * one lands, and the engine frees a removed layer's surfaces by prefix (`isoKeyPrefix`).
 */
export function isoKey(layer: IsosurfaceLayer, revision = 0): string {
  const f = layer.source.field;
  const field = f === undefined ? '' : `${f.source}:${f.name}:${String(f.component)}`;
  // `label` is part of the key, and `iso` is not read when it is present: two regions of one label
  // volume differ only by it, and sharing a cache entry would paint the second in the first's shape.
  const label = layer.source.label === undefined ? '' : `L${layer.source.label}`;
  return `${isoKeyPrefix(layer.datasetId, layer.id)}|${layer.source.volumeIndex ?? 0}|${field}|${label}|${layer.iso}|${layer.smooth ? 1 : 0}|v${revision}`;
}

/**
 * The coarsest block average §6.3's `marching_cubes_fit` may use for a volume's own surface. At 8×
 * a 512×512×282 CT is 64×64×35 cells, whose most triangles (12 a cell) are a tenth of the cap, so no
 * level of an ordinary volume is refused.
 */
export const ISO3D_MAX_REDUCTION = 8;

/** Every key {@link isoKey} gives layer `id` starts with this; a volume's `iso3d` ids add `#…`. */
export function isoKeyPrefix(datasetId: DatasetId, id: LayerId): string {
  return `${datasetId}|iso|${id}`;
}

export class IsoLayerRuntime implements LayerRuntime {
  readonly kind = 'iso' as const;
  readonly id: LayerId;
  readonly datasetId: DatasetId;

  #layer: IsosurfaceLayer;
  readonly #ds: Dataset;
  readonly #ctx: LayerRuntimeContext;
  /** The newest key requested and not yet landed, so a re-render does not re-issue the same op. */
  #inFlight: string | null = null;
  /** That request's id, so a disposed runtime can drop it from the worker's queue. */
  #pending: { client: ComputeClient; id: number } | null = null;
  /**
   * The key of the surface this runtime draws. It stays on screen until a newer one lands, so a
   * slider drag shows the last finished level rather than an empty pane while marching cubes runs.
   */
  #shown: string | null = null;
  /**
   * The key whose build the worker refused, so a re-render does not ask again: a refusal is an
   * answer, and asking every frame kept the progress row at "building 0%" forever.
   */
  #failed: string | null = null;
  /** Why `#failed` was refused, in the worker's words. */
  #failedWhy = '';
  /** The block-average factor of the surface on screen; 1 is full resolution. */
  #shownReduction = 1;
  /**
   * A volume's own surface (§4.4's `iso3d`): a level past §6.3's cap is built coarser rather than
   * refused, and a refusal is shown by the owner's editor instead of a toast.
   */
  readonly #owned: boolean;
  #disposed = false;

  constructor(layer: IsosurfaceLayer, ds: Dataset, ctx: LayerRuntimeContext, owned = false) {
    this.#layer = layer;
    this.#ds = ds;
    this.#ctx = ctx;
    this.#owned = owned;
    this.id = layer.id;
    this.datasetId = layer.datasetId;
  }

  get layer(): IsosurfaceLayer {
    return this.#layer;
  }

  #key(): string {
    return isoKey(this.#layer, this.#ds.kind === 'volume' ? this.#ds.valuesRevision : 0);
  }

  /**
   * True while the surface on screen is not the one asked for and its op is in flight.
   *
   * §8 gives a mesh layer's async switches a progress state (`Engine.meshLayerLoading`); a volume's
   * **3D surface** (§4.4's `iso3d`) needs the same, because marching cubes over 256×256×208 is not
   * instant and a switch that does nothing visible for a second reads as broken.
   */
  get loading(): boolean {
    return this.#inFlight !== null && this.#shown !== this.#key();
  }

  /** The block-average factor of the surface on screen (2026-12-12); 1 is full resolution. */
  get reduction(): number {
    return this.#shown === null ? 1 : this.#shownReduction;
  }

  /** The worker's reason, when the level asked for was refused; `null` otherwise. */
  get refusal(): string | null {
    return this.#failed !== null && this.#failed === this.#key() ? this.#failedWhy : null;
  }

  applyPatch(next: IsosurfaceLayer): void {
    this.#layer = next;
    // A changed `iso` / `source` / `smooth` is a different `isoKey`, so the next frame asks for the
    // new surface and draws the current one until it lands.
  }

  probeRow(_world: vec3): ProbeRow {
    return { layerId: this.#layer.id, layerName: this.#layer.name, kind: 'iso' };
  }

  refreshProbe(): void {}
  ensurePickGeometry(): void {}

  drawItems(view: View): DrawItem[] {
    const item = this.#item(view);
    return item === null ? [] : [item];
  }

  pickItems(view: View): PickItem[] {
    // §7.2.3 (amended 2026-12-11): a surface the user can see is a surface a click can land on.
    if (!pickableIn(this.#layer)) return [];
    const item = this.#item(view);
    return item === null ? [] : [item];
  }

  dispose(): void {
    this.#disposed = true;
    this.#inFlight = null;
    // Queued: dropped. In flight: runs to completion and is discarded (§6.5).
    if (this.#pending !== null) this.#pending.client.cancel(this.#pending.id);
    this.#pending = null;
    // `#shown` stays in the `GpuStore`: a region hidden and shown again finds it by key. The engine
    // frees it with the layer (`isoKeyPrefix`), or the store with the dataset.
  }

  #item(view: View): IsoDrawItem | null {
    if (!visibleIn(this.#layer, view)) return null;
    const key = this.#key();
    if (this.#shown !== key && this.#failed !== key) {
      if (this.#ctx.gpu.surface(key) !== undefined) this.#show(key, this.#shownReduction);
      else this.#request(key);
    }
    const geom = this.#shown === null ? undefined : this.#ctx.gpu.surface(this.#shown);
    return geom === undefined ? null : { kind: 'iso', layer: this.#layer, geom };
  }

  /** Draw `key` from now on, and free every other level this layer holds. */
  #show(key: string, reduction: number): void {
    this.#shown = key;
    this.#shownReduction = reduction;
    this.#ctx.gpu.dropSurfacesWithPrefix(`${isoKeyPrefix(this.datasetId, this.id)}|`, key);
  }

  #request(key: string): void {
    if (this.#inFlight === key) return;
    const client = this.#ctx.client(this.datasetId);
    // A poisoned worker (§5 rule 8) answers every op `cancelled` at once; asking it each frame would
    // spin the render loop.
    if (client === undefined || !client.alive) return;
    const layer = this.#layer;
    const field = layer.source.field;
    const label = layer.source.label;
    const request =
      this.#ds.kind === 'volume'
        ? label !== undefined
          ? // One region of a label volume, isolated at the sample (§6.5.2's `marchingCubesLabel`).
            // `marchingCubes` at `label - 0.5` would return the union of every id at or above it.
            client.start(`iso:${layer.id}`, 'marchingCubesLabel', {
              handle: (this.#ds as VolumeDataset).handle,
              volumeIndex: layer.source.volumeIndex ?? 0,
              label,
              smooth: layer.smooth,
            })
          : client.start(`iso:${layer.id}`, 'marchingCubes', {
              handle: (this.#ds as VolumeDataset).handle,
              volumeIndex: layer.source.volumeIndex ?? 0,
              iso: layer.iso,
              smooth: layer.smooth,
              ...(this.#owned ? { maxReduction: ISO3D_MAX_REDUCTION } : {}),
            })
        : field === undefined
          ? null
          : client.start(`iso:${layer.id}`, 'marchingTets', {
              handle: (this.#ds as MeshDataset).handle,
              source: field.source,
              name: field.name,
              component: field.component as ComponentSel,
              iso: layer.iso,
            });
    if (request === null) return;
    this.#inFlight = key;
    this.#pending = { client, id: request.id };
    void this.#ctx
      .track(request.promise as Promise<SurfacePayload>)
      .then((payload) => {
        if (this.#inFlight === key) this.#inFlight = null;
        // Latest-wins lets the level that was already running finish; it is shown as a step of the
        // drag unless the wanted level is on screen already (the drag came back to it).
        if (!this.#disposed && this.#shown !== this.#key()) {
          this.#ctx.gpu.uploadSurface(key, payload);
          this.#show(key, payload.reduction ?? 1);
        }
        this.#ctx.requestRender();
      })
      .catch((error: unknown) => {
        if (this.#inFlight === key) this.#inFlight = null;
        // A superseded or cancelled build is not an error under latest-wins. Anything else — a
        // level whose surface is too large to build (§6.3) — is reported once, if it is still the
        // level asked for, and the last surface stays on screen.
        const { code, op, message } = error as { code?: string; op?: string; message?: string };
        if (code !== 'cancelled') {
          this.#failed = key;
          // `ComputeError` reads `marchingCubes: unsupported: …`; the user wants the `…`.
          this.#failedWhy = (message ?? String(error))
            .replace(`${op}: `, '')
            .replace(`${code}: `, '');
          if (!this.#disposed && !this.#owned && key === this.#key()) {
            this.#ctx.reportError?.(this.datasetId, `${this.#layer.name}: ${this.#failedWhy}`);
          }
        }
        this.#ctx.requestRender();
      });
  }
}
