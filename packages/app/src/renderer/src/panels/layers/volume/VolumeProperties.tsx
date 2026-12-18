/**
 * The **volume** layer's property editor (§8: "per-kind property editor").
 *
 * One panel in two parts, by where a control acts: **2D** (the slice panes: window, presets,
 * colormap, thickness) and **3D** (three switches: slice planes, surface, volume render). Each part
 * keeps its rarely used numbers behind one Advanced. Label volumes add the region panel.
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
  iso3dNote,
  iso3dRange,
  iso3dStep,
  iso3dSummary,
  patchIso3d,
  toggleIso3d,
  suggestedIso3d,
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

/** A row: its label, then its control. A `div`, so a segmented control inside it is not one big label. */
function Row({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex items-center gap-1.5 text-[10px] text-tvx-dim"
    >
      <span className="w-16 shrink-0">{label}</span>
      {children}
    </div>
  );
}

/**
 * Two to four exclusive choices, all visible: one press, no menu to open. `testId` names the group
 * (carrying `data-value`); each option is `${testId}` with `-${value}` inserted before `-${id}`.
 */
function Segmented<T extends string>({
  testId,
  id,
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  testId: string;
  id: string;
  label: string;
  value: T;
  options: readonly { value: T; label: string; title?: string }[];
  onChange: (next: T) => void;
  disabled?: boolean;
}): React.JSX.Element {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled}
      data-testid={`${testId}-${id}`}
      data-value={value}
      className={
        'flex min-w-0 flex-1 overflow-hidden rounded border border-tvx-line' +
        (disabled ? ' opacity-50' : '')
      }
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            data-testid={`${testId}-${o.value}-${id}`}
            title={o.title}
            disabled={disabled}
            onClick={() => {
              if (!on) onChange(o.value);
            }}
            className={
              'min-w-0 flex-1 truncate border-l border-tvx-line px-1 py-0.5 text-[10px] first:border-l-0 ' +
              (on
                ? 'bg-tvx-accent-surface font-medium text-tvx-text'
                : 'text-tvx-dim enabled:hover:text-tvx-accent-strong')
            }
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** An on/off switch with its one-line hint; its own controls appear under it only while it is on. */
function Switch({
  testId,
  on,
  label,
  hint,
  title,
  onToggle,
  aside,
  children,
}: {
  testId: string;
  on: boolean;
  label: string;
  hint: string;
  title: string;
  onToggle: () => void;
  aside?: React.ReactNode;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <span
          aria-hidden
          className={
            'relative h-3.5 w-6 shrink-0 cursor-pointer rounded-full border transition-colors ' +
            (on ? 'border-tvx-accent bg-tvx-accent' : 'border-tvx-line-strong bg-tvx-bg')
          }
          onClick={onToggle}
        >
          <span
            className={
              'absolute top-[1px] h-2.5 w-2.5 rounded-full transition-transform ' +
              (on ? 'translate-x-[11px] bg-tvx-bg' : 'translate-x-[1px] bg-tvx-line-strong')
            }
          />
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          data-testid={testId}
          title={title}
          onClick={onToggle}
          className="text-[11px] font-medium text-tvx-text hover:text-tvx-accent-strong"
        >
          {label}
        </button>
        {aside}
      </div>
      <p className="pl-8 text-[10px] leading-tight text-tvx-dim">{hint}</p>
      {on && children !== undefined && <div className="flex flex-col gap-1 pl-8">{children}</div>}
    </div>
  );
}

/** One of the editor's two parts: an accent rule, a small icon and a title saying where it acts. */
function Part({
  testId,
  icon,
  title,
  where,
  children,
}: {
  testId: string;
  icon: React.ReactNode;
  title: string;
  where: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section
      data-testid={testId}
      aria-label={`${title}: ${where}`}
      className="flex min-w-0 flex-col gap-1.5 border-l-2 border-tvx-accent pl-2"
    >
      <header className="flex items-center gap-1.5 text-tvx-accent">
        {icon}
        <span className="text-[11px] font-semibold tracking-wider text-tvx-text">{title}</span>
        <span className="text-[10px] text-tvx-dim">{where}</span>
      </header>
      {children}
    </section>
  );
}

/** A slice: a square with its crosshair. */
const ICON_2D = (
  <svg aria-hidden width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor">
    <rect x="1.5" y="1.5" width="9" height="9" rx="1" />
    <path d="M6 1.5v9M1.5 6h9" strokeOpacity="0.6" />
  </svg>
);

/** A cube. */
const ICON_3D = (
  <svg aria-hidden width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor">
    <path d="M6 1 10.5 3.5v5L6 11 1.5 8.5v-5Z" />
    <path d="M1.5 3.5 6 6l4.5-2.5M6 6v5" strokeOpacity="0.6" />
  </svg>
);

const SLAB_OPTIONS: readonly { value: SlabChoice; label: string; title: string }[] = [
  { value: 'off', label: 'Off', title: 'A plain slice' },
  {
    value: 'max',
    label: 'MIP',
    title: 'Maximum intensity through the slab: vessels, electrode shafts',
  },
  {
    value: 'min',
    label: 'MinIP',
    title: 'Minimum intensity through the slab: dark veins, airways',
  },
  { value: 'mean', label: 'Mean', title: 'Average through the slab: quieter noise' },
];

export function VolumeProperties({
  layer,
  dataset,
}: LayerPropertiesProps): React.JSX.Element | null {
  const controller = useController();
  const caps = useUi((s) => s.caps);
  // §7.5: the histogram and its presets describe the 4D frame on screen, not always volume 0.
  const frameStats = useUi((s) => s.frameStats[layer.id]);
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
      className="mt-1.5 flex flex-col gap-3 border-t border-tvx-line pt-1.5"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <TensorControls dataset={ds} layer={vl} patch={patch} />

      {/* ---- the 4D spinner: which frame both parts show ------------------------------------- */}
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

      {/* ---- 2D: the slice panes ----------------------------------------------------------------- */}
      {vl.tensor === undefined && (
        <Part testId={`volume-2d-${vl.id}`} icon={ICON_2D} title="2D" where="slice panes">
          {scalar && (
            <ScalarDisplayControls
              kind="volume"
              id={vl.id}
              colormap={vl.colormap}
              stats={frameStats ?? ds.stats}
              window={scaleWindow(vl.scale)}
              threshold={vl.threshold}
              heading={null}
              showThreshold={false}
              onColormap={(colormap) => patch({ colormap })}
              onWindow={(lo, hi) => patch({ scale: withWindow({ lo, hi }) })}
              onThreshold={(next) => patch({ threshold: hideThreshold(vl, next) })}
            />
          )}
          {scalar && lookPanes !== '' && (
            <p data-testid={`volume-look-note-${vl.id}`} className="text-[10px] text-tvx-dim">
              {lookPanes.includes(' and ')
                ? 'Both Compare panes show this layer in looks of their own, named in each pane; '
                : `The ${lookPanes} Compare pane shows this layer in a look of its own, named there; `}
              this window is the layer&apos;s own.
            </p>
          )}
          {scalar && ds.dtype !== 'rgb24' && ds.dtype !== 'rgba32' && (
            <SlabRow layer={vl} dataset={ds} patch={patch} />
          )}
          {ds.isLabel && (
            <>
              <Row label="Labels">
                <Segmented
                  testId="volume-label-mode"
                  id={vl.id}
                  label="Label mode"
                  value={vl.labelMode}
                  options={LABEL_MODES.map((m) => ({
                    value: m,
                    label: m[0]!.toUpperCase() + m.slice(1),
                  }))}
                  onChange={(labelMode) => patch({ labelMode })}
                />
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
          <Section testId={`volume-2d-advanced-${vl.id}`} title="Advanced">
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
              <Segmented
                testId="volume-interpolation"
                id={vl.id}
                label="Interpolation"
                value={effectiveInterpolation(vl, ds, caps)}
                disabled={forced !== null}
                options={[
                  {
                    value: 'linear',
                    label: 'Smooth',
                    title: 'Linear interpolation between voxels',
                  },
                  { value: 'nearest', label: 'Voxels', title: 'Nearest voxel: hard voxel edges' },
                ]}
                onChange={(interpolation) => patch({ interpolation })}
              />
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
                stats={frameStats ?? ds.stats}
                window={scaleWindow(vl.scale)}
                threshold={vl.threshold}
                onThreshold={(next) => patch({ threshold: hideThreshold(vl, next) })}
              />
            )}
          </Section>
        </Part>
      )}

      {/* ---- 3D: slice planes, the surface and the volume render ---------------------------------- */}
      {vl.tensor === undefined && <ThreeDPart layer={vl} dataset={ds} />}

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
    <>
      <Row label="Thickness">
        <Segmented
          testId="volume-slab-mode"
          id={layer.id}
          label="Slab projection"
          value={layer.slab?.mode ?? 'off'}
          options={SLAB_OPTIONS}
          onChange={(mode) => patch(patchSlab(layer, dataset, { mode }))}
        />
      </Row>
      {layer.slab !== undefined && (
        <span
          className="flex items-center justify-end gap-1 font-mono text-[10px] text-tvx-dim"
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
          <span data-testid={`volume-slab-max-${layer.id}`}>≤{range.max.toFixed(0)}</span>
        </span>
      )}
    </>
  );
}

/**
 * The **3D** part: three switches, each with a one-line hint and its few controls shown only while
 * on — "Slice planes" (`showIn3D`), "Surface" (§4.4's `iso3d`) and "Volume render" (§7.3.1's
 * `raycast`). Both the surface and the render answer a click in the 3D view (§7.2.3, §7.3.1).
 *
 * A label volume's surfaces are one per visible region at `label ± 0.5` in that region's LUT colour,
 * so it gets the switch and no level or colour: the region panel is where those are chosen.
 *
 * The progress line is §8's load card in one line: marching cubes over 256×256×208 takes long enough
 * to see, and a label volume queues one op per region.
 */
function ThreeDPart({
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
  const renders = raycastSupported(layer, dataset);
  const raycast = layer.raycast;
  // §7.3.1's MIP is drawn over everything in front of opaque geometry, at full alpha, so a surface
  // inside the volume is hidden by it (DECISIONS 2026-12-12).
  const hiddenByMip = spec.enabled && raycast !== undefined && raycast.mode === 'mip';
  const note = iso3dNote(dataset, spec, status);

  return (
    <Part testId={`volume-3d-${layer.id}`} icon={ICON_3D} title="3D" where="3D view">
      <Switch
        testId={`volume-show-in-3d-${layer.id}`}
        on={layer.showIn3D}
        label="Slice planes"
        hint="The three slice planes through the crosshair."
        title="Show the three anatomical slice planes in the 3D view"
        onToggle={() => patch({ showIn3D: !layer.showIn3D })}
      />

      <div
        data-testid={`volume-iso3d-${layer.id}`}
        data-enabled={spec.enabled}
        data-regions={dataset.isLabel ? regions : undefined}
      >
        <Switch
          testId={`volume-iso3d-toggle-${layer.id}`}
          on={spec.enabled}
          label="Surface"
          hint={
            dataset.isLabel
              ? 'One solid surface per region. Click it to set the crosshair.'
              : 'A solid surface at one level. Click it to set the crosshair.'
          }
          title="Show an extracted 3D surface: an intensity boundary or the selected tissue regions"
          onToggle={() => patch(toggleIso3d(layer, dataset, !spec.enabled))}
          aside={
            <span
              data-testid={`volume-iso3d-summary-${layer.id}`}
              className="ml-auto font-mono text-[10px] text-tvx-dim"
            >
              {iso3dSummary(dataset, spec, regions, status)}
            </span>
          }
        >
          {!dataset.isLabel && (
            <>
              <Row label="Level">
                <input
                  type="range"
                  data-testid={`volume-iso3d-level-${layer.id}`}
                  aria-label="3D surface iso level"
                  title="Level of the surface, over the volume's histogram range; default: the object's outer boundary"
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
              at label ± 0.5, in each region&apos;s LUT colour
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
          {hiddenByMip && (
            <p
              data-testid={`volume-iso3d-hidden-${layer.id}`}
              className="flex items-center gap-1.5 text-[10px] text-tvx-warn"
            >
              The MIP render covers this surface.
              <button
                type="button"
                data-testid={`volume-iso3d-show-both-${layer.id}`}
                title="Switch the volume render to Translucent, which shows the surface inside it"
                className="tvx-btn tvx-btn-sm ml-auto"
                onClick={() => patch(patchRaycast(layer, dataset.stats, { mode: 'composite' }))}
              >
                Show both
              </button>
            </p>
          )}
          {note !== null && (
            <p
              data-testid={`volume-iso3d-note-${layer.id}`}
              data-kind={note.kind}
              className={`flex items-center gap-1.5 text-[10px] ${note.kind === 'refused' ? 'text-tvx-warn' : 'text-tvx-dim'}`}
            >
              {note.text}
              {note.suggest && (
                <button
                  type="button"
                  data-testid={`volume-iso3d-suggested-${layer.id}`}
                  title="Move the level to the object's outer boundary against its background"
                  className="tvx-btn tvx-btn-sm ml-auto shrink-0"
                  onClick={() => patch(suggestedIso3d(layer, dataset))}
                >
                  Use suggested level
                </button>
              )}
            </p>
          )}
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
        </Switch>
      </div>

      {/* §7.3.1: the volume itself, raycast in the 3D view. Not offered for labels, RGB, tensors. */}
      {renders && (
        <Switch
          testId={`volume-raycast-toggle-${layer.id}`}
          on={raycast !== undefined}
          label="Volume render"
          hint="The volume itself. Click it to set the crosshair."
          title="Draw the volume itself in the 3D view, with a window of its own"
          onToggle={() =>
            patch(
              patchRaycast(layer, dataset.stats, raycast === undefined ? { mode: 'mip' } : null)
            )
          }
        >
          <VolumeRenderControls layer={layer} dataset={dataset} patch={patch} />
        </Switch>
      )}
      {renders && raycast !== undefined && (
        <Section testId={`volume-3d-advanced-${layer.id}`} title="Advanced">
          <VolumeRenderNumbers layer={layer} dataset={dataset} patch={patch} />
        </Section>
      )}
    </Part>
  );
}

/** Mode, look and density: what a render is changed by day to day. */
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
  const look = activeRaycastLook(layer, dataset.stats);
  return (
    <>
      <Row label="Mode">
        <Segmented
          testId="volume-raycast"
          id={layer.id}
          label="Volume render mode"
          value={mode}
          options={[
            { value: 'mip', label: 'MIP', title: 'The brightest value along each ray' },
            {
              value: 'composite',
              label: 'Translucent',
              title: 'Colour builds up through the density ramp; surfaces inside show through',
            },
          ]}
          onChange={(m) => edit({ mode: m })}
        />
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
    </>
  );
}

/** The render's raw window and ramp numbers, for the 3D part's Advanced. */
function VolumeRenderNumbers({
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
  const ramp = raycastOpacity(layer);
  const window = scaleWindow(raycastScale(layer));
  return (
    <>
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
      {layer.raycast?.mode === 'composite' && (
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
    </>
  );
}
