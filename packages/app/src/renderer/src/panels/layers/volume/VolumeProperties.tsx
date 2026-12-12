/**
 * The **volume** layer's property editor (§8: "per-kind property editor").
 *
 * Three groups, by where a control acts: **Window** (how values become colour), **Slices** (the 2D
 * panes only) and **3D** (slice planes, surface, volume render). Label volumes use region controls.
 *
 * **No scene state lives here.** Every control computes a `Partial<VolumeLayer>` with a pure function
 * from `./patches.ts` and hands it to `controller.patchLayer`, which is one `Engine.updateLayer`
 * call (§8: "everything the UI can do must be reachable from the `Engine` API alone").
 *
 * Layer *opacity* is deliberately not repeated here: §8 puts it on the layer row, and `LayerPanel.tsx`
 * already ships that slider. Two sliders for one number is how they drift apart.
 */

import type { Dataset, Layer, VolumeDataset, VolumeLayer } from '@tetravox/engine';
import type { LayerPropertiesProps } from '../properties';
import { useController, useUi } from '../../../ui/context';
import { COMPARE_PANES } from '../../../lib/layout';
import { ScalarDisplayControls, ThresholdControls } from '../../histogram/ScalarDisplayControls';
import { TensorControls } from './TensorControls';
import { RegionPanel } from '../../regions/RegionPanel';
import {
  iso3dLabels,
  raycastOpacity,
  raycastScale,
  raycastSupported,
  SLAB_MAX_TAPS,
  slabRangeMm,
} from '@tetravox/engine';
import { hexToVec4, vec4ToHex } from '../mesh/state';
import {
  effectiveIso3d,
  iso3dRange,
  iso3dStep,
  iso3dSummary,
  patchIso3d,
  toggleIso3d,
} from './iso3d';
import { NumberField, Section } from '../mesh/controls';
import {
  LABEL_MODES,
  RAYCAST_LOOKS,
  activeRaycastLook,
  clampOutlineWidth,
  clearBackgroundValue,
  patchClearBackground,
  effectiveInterpolation,
  forcedNearest,
  patchRaycast,
  patchSlab,
  patchThreshold,
  scaleWindow,
  volumeIndexPatch,
  withWindow,
} from './patches';
import type { RaycastLookId, SlabChoice } from './patches';

/** The one-line summary shown under every volume row. */
export function volumeSummary(dataset: Dataset, layer: Layer): string {
  if (dataset.kind !== 'volume') return layer.kind;
  const dims = dataset.dims.join('×');
  if (layer.kind === 'volume' && layer.tensor !== undefined)
    return `${dims} · tensor ellipsoids (${layer.tensor.order})`;
  const four =
    dataset.nvols > 1
      ? ` · vol ${(layer as Partial<VolumeLayer>).volumeIndex ?? 0}/${dataset.nvols - 1}`
      : '';
  return `${dims} ${dataset.dtype}${dataset.isLabel ? ' · labels' : ''}${four}`;
}

function Row({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <label className="flex items-center gap-1.5 text-[10px] text-tvx-dim">
      <span className="w-16 shrink-0">{label}</span>
      {children}
    </label>
  );
}

export function VolumeProperties({
  layer,
  dataset,
}: LayerPropertiesProps): React.JSX.Element | null {
  const controller = useController();
  const caps = useUi((s) => s.caps);
  // §4.5: the Compare panes that show this layer in a look of their own, which this editor does not set.
  const lookPanes = useUi((s) =>
    s.layoutKind !== 'compare'
      ? ''
      : COMPARE_PANES.flatMap((id, i) =>
          s.comparePanes.find((p) => p.id === id)?.layerDisplay?.[layer.id] === undefined
            ? []
            : [i === 0 ? 'left' : 'right']
        ).join(' and ')
  );
  if (layer.kind !== 'volume' || dataset.kind !== 'volume') return null;
  const vl: VolumeLayer = layer;
  const ds: VolumeDataset = dataset;

  const patch = (p: Partial<VolumeLayer>): void => controller.patchLayer<VolumeLayer>(vl.id, p);

  const forced = forcedNearest(ds, caps);
  const scalar = !ds.isLabel && vl.tensor === undefined;

  return (
    <div
      data-testid={`volume-properties-${vl.id}`}
      data-scale-kind={vl.scale.kind}
      className="mt-1.5 flex flex-col gap-1 border-t border-tvx-line pt-1.5"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <TensorControls dataset={ds} layer={vl} patch={patch} />

      {/* ---- the 4D spinner: which frame every group below shows ------------------------------- */}
      {ds.nvols > 1 && vl.tensor === undefined && (
        <span
          data-testid={`volume-frame-${vl.id}`}
          data-index={vl.volumeIndex}
          className="ml-auto flex items-center gap-1 font-mono text-[10px] text-tvx-dim"
        >
          <button
            type="button"
            data-testid={`volume-frame-prev-${vl.id}`}
            aria-label="Previous volume"
            disabled={volumeIndexPatch(vl, ds, vl.volumeIndex - 1) === null}
            className="tvx-btn tvx-btn-sm"
            onClick={() => {
              const p = volumeIndexPatch(vl, ds, vl.volumeIndex - 1);
              if (p !== null) patch(p);
            }}
          >
            ◂
          </button>
          vol {vl.volumeIndex}/{ds.nvols - 1}
          <button
            type="button"
            data-testid={`volume-frame-next-${vl.id}`}
            aria-label="Next volume"
            disabled={volumeIndexPatch(vl, ds, vl.volumeIndex + 1) === null}
            className="tvx-btn tvx-btn-sm"
            onClick={() => {
              const p = volumeIndexPatch(vl, ds, vl.volumeIndex + 1);
              if (p !== null) patch(p);
            }}
          >
            ▸
          </button>
        </span>
      )}

      {/* ---- Window: how values become grey or colour ------------------------------------------ */}
      {scalar && (
        <Section testId={`volume-window-${vl.id}`} title="Window" defaultOpen>
          <ScalarDisplayControls
            kind="volume"
            id={vl.id}
            colormap={vl.colormap}
            stats={ds.stats}
            window={scaleWindow(vl.scale)}
            threshold={vl.threshold}
            heading={null}
            showThreshold={false}
            onColormap={(colormap) => patch({ colormap })}
            onWindow={(lo, hi) => patch({ scale: withWindow({ lo, hi }) })}
            onThreshold={(next) => patch({ threshold: hideThreshold(vl, next) })}
          />
          {lookPanes !== '' && (
            <p data-testid={`volume-look-note-${vl.id}`} className="text-[10px] text-tvx-dim">
              {lookPanes.includes(' and ')
                ? 'Both Compare panes show this layer in looks of their own, named in each pane; '
                : `The ${lookPanes} Compare pane shows this layer in a look of its own, named there; `}
              this window is the layer&apos;s own.
            </p>
          )}
        </Section>
      )}

      {/* ---- Slices: the 2D panes only ---------------------------------------------------------- */}
      {vl.tensor === undefined && (
        <Section testId={`volume-slices-${vl.id}`} title="Slices" defaultOpen>
          {scalar && ds.dtype !== 'rgb24' && ds.dtype !== 'rgba32' && (
            <SlabRow layer={vl} dataset={ds} patch={patch} />
          )}
          {ds.isLabel && (
            <>
              <Row label="Labels">
                <select
                  data-testid={`volume-label-mode-${vl.id}`}
                  aria-label="Label mode"
                  value={vl.labelMode}
                  onChange={(e) =>
                    patch({ labelMode: e.currentTarget.value as VolumeLayer['labelMode'] })
                  }
                  className="tvx-input min-w-0 flex-1 px-1 py-0.5 text-[10px]"
                >
                  {LABEL_MODES.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </Row>
              {vl.labelMode !== 'fill' && (
                <Row label="Outline">
                  <input
                    type="range"
                    data-testid={`volume-outline-width-${vl.id}`}
                    aria-label="Outline width in px"
                    min={0.5}
                    max={8}
                    step={0.5}
                    value={vl.outlineWidthPx}
                    onChange={(e) =>
                      patch({ outlineWidthPx: clampOutlineWidth(Number(e.currentTarget.value)) })
                    }
                    className="h-1 flex-1 accent-tvx-accent"
                  />
                  <span className="w-8 shrink-0 text-right font-mono">
                    {vl.outlineWidthPx.toFixed(1)}
                  </span>
                </Row>
              )}
            </>
          )}
          <Section testId={`volume-slices-more-${vl.id}`} title="More">
            {/* §4.4 clearBackground: Freeview's "Clear background" */}
            {scalar && (
              <div className="flex items-center gap-1.5 text-[10px] text-tvx-dim">
                <label
                  className="flex items-center gap-1.5 text-[11px] text-tvx-text"
                  title="Voxels at or below this value draw nothing, so the view background shows through"
                >
                  <input
                    type="checkbox"
                    data-testid={`volume-clear-background-${vl.id}`}
                    checked={vl.clearBackground?.enabled === true}
                    className="accent-tvx-accent"
                    onChange={(e) =>
                      patch(patchClearBackground(vl, { enabled: e.currentTarget.checked }))
                    }
                  />
                  Clear background
                </label>
                {vl.clearBackground?.enabled === true && (
                  <span className="ml-auto flex items-center gap-1">
                    ≤
                    <NumberField
                      testId={`volume-clear-background-value-${vl.id}`}
                      value={clearBackgroundValue(vl, ds)}
                      onCommit={(value) => patch(patchClearBackground(vl, { value }))}
                    />
                  </span>
                )}
              </div>
            )}
            {/* interpolation, and §7.1's forced-nearest flag (audit P2-08) */}
            <Row label="Sampling">
              <select
                data-testid={`volume-interpolation-${vl.id}`}
                aria-label="Interpolation"
                value={effectiveInterpolation(vl, ds, caps)}
                disabled={forced !== null}
                onChange={(e) =>
                  patch({ interpolation: e.currentTarget.value as VolumeLayer['interpolation'] })
                }
                className="tvx-input min-w-0 flex-1 px-1 py-0.5 text-[10px]"
              >
                <option value="linear">Smooth (linear)</option>
                <option value="nearest">Voxels (nearest)</option>
              </select>
            </Row>
            {forced !== null && (
              <p
                data-testid={`volume-forced-nearest-${vl.id}`}
                data-reason={forced.reason}
                className={
                  'font-mono text-[10px] ' +
                  (forced.reason === 'floatLinear' ? 'text-tvx-warn' : 'text-tvx-dim')
                }
                title={forced.detail}
              >
                {forced.reason === 'floatLinear' ? '⚠ forced nearest' : 'nearest (labels)'} —{' '}
                {ds.gpu.format}
              </p>
            )}
            {scalar && (
              <ThresholdControls
                kind="volume"
                id={vl.id}
                stats={ds.stats}
                window={scaleWindow(vl.scale)}
                threshold={vl.threshold}
                onThreshold={(next) => patch({ threshold: hideThreshold(vl, next) })}
              />
            )}
          </Section>
        </Section>
      )}

      {/* ---- 3D: slice planes, the iso surface and the volume render ------------------------------ */}
      {vl.tensor === undefined && <ThreeDSection layer={vl} dataset={ds} />}

      {/* ---- R5's Region panel: where visibleLabels and labelOpacity are edited ------------------ */}
      {ds.isLabel && vl.tensor === undefined && <RegionPanel layerId={vl.id} />}
    </div>
  );
}

/** The editor's threshold edits are signed values, hard edges and hide mode (§8). */
function hideThreshold(layer: VolumeLayer, next: Partial<VolumeLayer['threshold']>) {
  return patchThreshold(layer.threshold, { ...next, mode: 'hide', symmetric: false, softEdge: 0 });
}

/** §4.4's `slab`. The thickness is clamped to the tap cap, and the hint says where that is. */
function SlabRow({
  layer,
  dataset,
  patch,
}: {
  layer: VolumeLayer;
  dataset: VolumeDataset;
  patch: (p: Partial<VolumeLayer>) => void;
}): React.JSX.Element {
  const range = slabRangeMm(dataset);
  return (
    <Row label="Thickness">
      <select
        data-testid={`volume-slab-mode-${layer.id}`}
        aria-label="Slab projection"
        title="Project a thick slab around each 2D slice: maximum, minimum or mean intensity"
        value={layer.slab?.mode ?? 'off'}
        onChange={(e) =>
          patch(patchSlab(layer, dataset, { mode: e.currentTarget.value as SlabChoice }))
        }
        className="tvx-input min-w-0 flex-1 px-1 py-0.5 text-[10px]"
      >
        <option value="off">Off</option>
        <option value="max">MIP</option>
        <option value="min">MinIP</option>
        <option value="mean">Mean</option>
      </select>
      {layer.slab !== undefined && (
        <span
          className="flex shrink-0 items-center gap-1 font-mono"
          title={`Slab thickness, centred on the slice: ${range.min.toFixed(2)} to ${range.max.toFixed(1)} mm (at most ${SLAB_MAX_TAPS} samples along the view's normal)`}
        >
          <NumberField
            testId={`volume-slab-thickness-${layer.id}`}
            value={layer.slab.thicknessMm}
            min={range.min}
            max={range.max}
            step={range.min}
            width="w-12"
            onCommit={(thicknessMm) => patch(patchSlab(layer, dataset, { thicknessMm }))}
          />
          mm
          <span data-testid={`volume-slab-max-${layer.id}`} className="text-tvx-dim">
            ≤{range.max.toFixed(0)}
          </span>
        </span>
      )}
    </Row>
  );
}

/**
 * The **3D** group: three switches, each revealing its own few controls only while it is on —
 * "Slice planes" (`showIn3D`), "Surface" (§4.4's `iso3d`) and "Volume render" (§7.3.1's `raycast`).
 *
 * A label volume's surfaces are one per visible region at `label ± 0.5` in that region's LUT colour,
 * so it gets the switch and no level or colour: the region panel is where those are chosen.
 *
 * The progress line is §8's load card in one line: marching cubes over 256×256×208 takes long enough
 * to see, and a label volume queues one op per region.
 */
function ThreeDSection({
  layer,
  dataset,
}: {
  layer: VolumeLayer;
  dataset: VolumeDataset;
}): React.JSX.Element {
  const controller = useController();
  const status = useUi((s) => s.iso3dPending[layer.id]);
  const spec = effectiveIso3d(layer, dataset);
  const range = iso3dRange(dataset);
  const step = iso3dStep(range);
  const regions = iso3dLabels(layer, dataset).length;
  const patch = (p: Partial<VolumeLayer>): void => controller.patchLayer<VolumeLayer>(layer.id, p);
  const pending = status !== undefined && status.pending > 0;
  const percent =
    status === undefined || status.total === 0
      ? 0
      : Math.round(((status.total - status.pending) / status.total) * 100);
  const toggle = (
    testId: string,
    on: boolean,
    label: string,
    title: string,
    onClick: () => void
  ) => (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={on}
      title={title}
      className={'tvx-btn tvx-btn-sm' + (on ? ' tvx-btn-on' : '')}
      onClick={onClick}
    >
      {label}
    </button>
  );

  return (
    <Section testId={`volume-3d-${layer.id}`} title="3D" defaultOpen>
      {toggle(
        `volume-show-in-3d-${layer.id}`,
        layer.showIn3D,
        'Slice planes',
        'Show the three anatomical slice planes in the 3D view',
        () => patch({ showIn3D: !layer.showIn3D })
      )}

      <div
        data-testid={`volume-iso3d-${layer.id}`}
        data-enabled={spec.enabled}
        data-regions={dataset.isLabel ? regions : undefined}
        className="flex flex-col gap-1"
      >
        <div className="flex items-center gap-1">
          {toggle(
            `volume-iso3d-toggle-${layer.id}`,
            spec.enabled,
            'Surface',
            'Show an extracted 3D surface: an intensity boundary or the selected tissue regions',
            () => patch(toggleIso3d(layer, dataset, !spec.enabled))
          )}
          <span
            data-testid={`volume-iso3d-summary-${layer.id}`}
            className="ml-auto font-mono text-[10px] text-tvx-dim"
          >
            {iso3dSummary(dataset, spec, regions)}
          </span>
        </div>
        {spec.enabled && (
          <div className="flex flex-col gap-1 pl-2">
            {!dataset.isLabel && (
              <>
                <Row label="Level">
                  <input
                    type="range"
                    data-testid={`volume-iso3d-level-${layer.id}`}
                    aria-label="3D surface iso level"
                    title="Level of the surface, over the volume's histogram range; default p95"
                    min={range.lo}
                    max={range.hi}
                    step={step}
                    value={spec.iso}
                    onChange={(e) =>
                      patch(patchIso3d(layer, dataset, { iso: Number(e.currentTarget.value) }))
                    }
                    className="h-1 min-w-0 flex-1 accent-tvx-accent"
                  />
                  <span
                    data-testid={`volume-iso3d-level-value-${layer.id}`}
                    className="w-14 shrink-0 text-right font-mono"
                  >
                    {spec.iso.toPrecision(4)}
                  </span>
                </Row>
                <Row label="Colour">
                  <input
                    type="color"
                    data-testid={`volume-iso3d-color-${layer.id}`}
                    aria-label="3D surface colour"
                    value={vec4ToHex(spec.color)}
                    onChange={(e) =>
                      patch(
                        patchIso3d(layer, dataset, {
                          color: hexToVec4(e.currentTarget.value, spec.color[3]),
                        })
                      )
                    }
                    className="h-5 w-8 shrink-0 rounded border border-tvx-line bg-transparent p-0"
                  />
                </Row>
              </>
            )}
            {dataset.isLabel && (
              <p
                data-testid={`volume-iso3d-labels-note-${layer.id}`}
                className="font-mono text-[10px] text-tvx-dim"
              >
                one surface per visible region, at label ± 0.5, in its LUT colour
              </p>
            )}
            <Row label="Opacity">
              <input
                type="range"
                data-testid={`volume-iso3d-opacity-${layer.id}`}
                aria-label="3D surface opacity"
                title="On top of the layer's opacity slider, which the surfaces follow too"
                min={0}
                max={1}
                step={0.01}
                value={spec.opacity}
                onChange={(e) =>
                  patch(patchIso3d(layer, dataset, { opacity: Number(e.currentTarget.value) }))
                }
                className="h-1 min-w-0 flex-1 accent-tvx-accent"
              />
              <span className="w-8 shrink-0 text-right font-mono">{spec.opacity.toFixed(2)}</span>
            </Row>
            {status !== undefined && pending && (
              <div
                data-testid={`volume-iso3d-progress-${layer.id}`}
                data-pending={pending}
                data-total={status.total}
                className="flex items-center gap-2"
              >
                <span className="w-16 shrink-0 font-mono text-[10px] text-tvx-dim">building</span>
                <div className="h-1 flex-1 overflow-hidden rounded bg-tvx-line">
                  <div className="h-full bg-tvx-accent" style={{ width: `${percent}%` }} />
                </div>
                <span className="w-9 shrink-0 text-right font-mono text-[10px] text-tvx-dim">
                  {percent}%
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* §7.3.1: the volume itself, raycast in the 3D view. Not offered for labels, RGB, tensors. */}
      {raycastSupported(layer, dataset) && (
        <>
          {toggle(
            `volume-raycast-toggle-${layer.id}`,
            layer.raycast !== undefined,
            'Volume render',
            'Draw the volume itself in the 3D view, with a window of its own',
            () =>
              patch(
                patchRaycast(
                  layer,
                  dataset.stats,
                  layer.raycast === undefined ? { mode: 'mip' } : null
                )
              )
          )}
          {layer.raycast !== undefined && (
            <VolumeRenderControls layer={layer} dataset={dataset} patch={patch} />
          )}
        </>
      )}
    </Section>
  );
}

/** Mode, look and density; the raw window and ramp numbers sit under "More". */
function VolumeRenderControls({
  layer,
  dataset,
  patch,
}: {
  layer: VolumeLayer;
  dataset: VolumeDataset;
  patch: (p: Partial<VolumeLayer>) => void;
}): React.JSX.Element {
  const edit = (e: Parameters<typeof patchRaycast>[2]): void =>
    patch(patchRaycast(layer, dataset.stats, e));
  const mode = layer.raycast?.mode ?? 'mip';
  const ramp = raycastOpacity(layer);
  const window = scaleWindow(raycastScale(layer));
  const look = activeRaycastLook(layer, dataset.stats);
  return (
    <div className="flex flex-col gap-1 pl-2">
      <Row label="Mode">
        <select
          data-testid={`volume-raycast-${layer.id}`}
          aria-label="Volume render mode"
          title="MIP: the brightest value along each ray. Translucent: colour accumulates through the density ramp"
          value={mode}
          onChange={(e) => edit({ mode: e.currentTarget.value as 'mip' | 'composite' })}
          className="tvx-input min-w-0 flex-1 px-1 py-0.5 text-[10px]"
        >
          <option value="mip">MIP (brightest)</option>
          <option value="composite">Translucent</option>
        </select>
      </Row>
      <Row label="Look">
        <select
          data-testid={`volume-raycast-look-${layer.id}`}
          aria-label="Volume render look"
          title="Sets the render's own window and density ramp; the slices keep theirs"
          value={layer.raycast?.scale === undefined ? 'slice' : (look ?? '')}
          onChange={(e) => edit({ look: e.currentTarget.value as RaycastLookId | 'slice' })}
          className="tvx-input min-w-0 flex-1 px-1 py-0.5 text-[10px]"
        >
          <option value="slice" title="Colour through the slice window, which re-windowing changes">
            Slice window
          </option>
          <option value="" disabled>
            Custom
          </option>
          {RAYCAST_LOOKS.map((l) => (
            <option key={l.id} value={l.id} title={l.title}>
              {l.label}
            </option>
          ))}
        </select>
      </Row>
      {mode === 'composite' && (
        <Row label="Density">
          <input
            type="range"
            data-testid={`volume-raycast-density-${layer.id}`}
            aria-label="Volume render density"
            title="How opaque one millimetre of the densest material is"
            min={0}
            max={1}
            step={0.01}
            value={ramp.max}
            onChange={(e) => edit({ opacity: { max: Number(e.currentTarget.value) } })}
            className="h-1 min-w-0 flex-1 accent-tvx-accent"
          />
          <span className="w-12 shrink-0 text-right font-mono">{ramp.max.toFixed(2)}/mm</span>
        </Row>
      )}
      <Section testId={`volume-raycast-more-${layer.id}`} title="More">
        <Row label="Range">
          <span
            className="flex min-w-0 flex-1 items-center gap-1"
            title="The render's own colour window, low to high; the slices keep theirs"
          >
            {(['lo', 'hi'] as const).map((key) => (
              <NumberField
                key={key}
                testId={`volume-raycast-range-${key}-${layer.id}`}
                value={window[key]}
                onCommit={(v) => edit({ window: { [key]: v } })}
              />
            ))}
          </span>
        </Row>
        {mode === 'composite' && (
          <Row label="Ramp">
            <span
              className="flex min-w-0 flex-1 items-center gap-1"
              title="Transparent at or below the first value, rising to the density at the second"
            >
              {(['lo', 'hi'] as const).map((key) => (
                <NumberField
                  key={key}
                  testId={`volume-raycast-${key}-${layer.id}`}
                  value={ramp[key]}
                  onCommit={(v) => edit({ opacity: { [key]: v } })}
                />
              ))}
            </span>
          </Row>
        )}
      </Section>
    </div>
  );
}
