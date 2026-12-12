/**
 * §8 centre region: "view grid (coloured border on the active view pane)".
 *
 * One canvas, sized to the host, handed to the engine — §1: "One context / one depth buffer for
 * volumes *and* meshes". The canvas element is created by `Shell` and **adopted** here, because the
 * engine holds the element it was given at boot and React must not swap it under the engine.
 *
 * The pane overlays are **`pointer-events: none`**: §7.5's interaction (left-drag sets the cursor,
 * right-drag is window/level, wheel steps the slice, double-click picks) belongs to the engine and
 * lives on the canvas, and a div on top would swallow all of it. Active-pane focus is therefore
 * derived from the host rectangle by `cellIndexAt`, which is pure and tested.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { cellIndexAt, layoutCellStyle, layoutGrid, paneShows } from '../lib/layout';
import { isEditableTarget } from '../keyboard/keymap';
import { CompareStrip, LAYER_DRAG_TYPE } from './CompareStrip';
import { lookName, orderedLooks, paneBase, showsLook } from '../lib/looks';
import type { Look, LookId } from '../lib/looks';
import { useController, useShell, useUi } from './context';
import { ArrowLabelField } from './ArrowLabelField';

export interface ViewGridProps {
  canvas: HTMLCanvasElement;
  dpr: number;
}

export function ViewGrid({ canvas, dpr }: ViewGridProps): React.JSX.Element {
  const { controller, store } = useShell();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const layoutKind = useUi((s) => s.layoutKind);
  const cells = useUi((s) => s.cells);
  const activeViewId = useUi((s) => s.activeViewId);
  const comparePanes = useUi((s) => s.comparePanes);
  const paneCursors = useUi((s) => s.paneCursors);
  const layers = useUi((s) => s.layers);
  const datasets = useUi((s) => s.datasets);
  const compare = layoutKind === 'compare';
  // §8: the pane a strip card is being dragged over, and whether the drop would replace or add.
  const [dropAt, setDropAt] = useState<{ index: number; add: boolean } | null>(null);

  // Adopt the canvas, then keep its drawing buffer the size of the host in device pixels. The engine
  // reads the size it is given; nothing here draws.
  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    host.insertBefore(canvas, host.firstChild);
    const resize = (): void => {
      // A sidebar toggle (or any other mid-transition flex reflow) can observe a transient 0×0
      // host — `Math.max(1, …)` keeps the drawing buffer from ever collapsing to zero, which would
      // otherwise make WebGL reject the allocation.
      const width = Math.max(1, Math.round(host.clientWidth * dpr));
      const height = Math.max(1, Math.round(host.clientHeight * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        // Setting `canvas.width`/`.height` reallocates the drawing buffer per the WebGL spec — the
        // previous frame's pixels are gone, cleared to transparent black — but that is not itself a
        // scene mutation, so nothing else sets the engine's dirty bit for it. Without this call the
        // panes stay black after any resize that is not also a scene change (§8: the sidebar
        // chevrons/`Ctrl+[`/`Ctrl+]`, and a narrow-window collapse) until an unrelated command
        // happens to repaint. The engine's own frame pump re-derives each pane's viewport rect from
        // the new canvas size and each view's resolution-independent `camera.center`/`mmPerPx`
        // (§7.2), so the world centre and zoom the user had are preserved — this only asks for a
        // repaint, it does not touch camera state.
        controller.requestRender();
      }
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    return () => {
      observer.disconnect();
      canvas.remove();
    };
  }, [canvas, controller, dpr]);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const host = hostRef.current;
      if (host === null) return;
      // **Take the keyboard back.** §7.5's whole key map is suppressed while focus is in a text
      // field (`resolveKey` bails on `editable`, and so does the `?` handler in `Shell.tsx`), which
      // is right — a coordinate being typed must not step the slice. What was wrong is that
      // clicking the panes never *left* the field: the engine's pointer layer calls
      // `preventDefault()` on `pointerdown` (§7.5 needs it for capture and to stop the browser's
      // own drag), and that suppresses the default focus change with it. So after any use of the
      // header search or the coordinate box, every shortcut was silently typed into that box
      // instead — measured: `ArrowRight` did not move the cursor, `?` did not open the sheet, and
      // the search value became "scl?".
      //
      // Blurring here rather than in the engine because DOM focus is the shell's (§8): the engine
      // owns the canvas, not the document. `tabIndex={-1}` on the host makes it a legal focus
      // target, so focus lands somewhere meaningful instead of on `<body>`.
      const active = document.activeElement;
      // …except a press in the arrow label field, which sits in this host (2026-12-12).
      if (isEditableTarget(active) && active !== event.target) {
        (active as HTMLElement).blur();
        host.focus({ preventScroll: true });
      }
      if (cells.length === 0) return;
      const rect = host.getBoundingClientRect();
      const index = cellIndexAt(
        layoutKind,
        cells.length,
        rect,
        event.clientX - rect.left,
        event.clientY - rect.top
      );
      const id = cells[index];
      if (id !== undefined && id !== activeViewId) controller.setActiveView(id);
      // 2026-12-12: a plain left press with no tool armed selects the annotation under it (or
      // clears the selection); the engine still moves the cursor as before.
      const { markTool, measureMode, marks, measurements } = store.getState();
      const plain = !(event.shiftKey || event.altKey || event.ctrlKey || event.metaKey);
      const onControl = (event.target as Element).closest('button, select, input, label') !== null;
      if (event.button === 0 && plain && !onControl && markTool === null && !measureMode) {
        if (marks.length + measurements.length > 0)
          controller.selectAnnotationAt(event.clientX - rect.left, event.clientY - rect.top);
      }
    },
    [activeViewId, cells, controller, layoutKind, store]
  );

  // §8: a Compare strip thumbnail dropped on a pane. The overlays are `pointer-events: none`, so
  // the host takes the drop and resolves the pane the way it resolves focus.
  const onDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const [layerId = '', look] = event.dataTransfer.getData(LAYER_DRAG_TYPE).split('|');
      const host = hostRef.current;
      if (!compare || layerId === '' || host === null) return;
      event.preventDefault();
      const rect = host.getBoundingClientRect();
      const index = cellIndexAt(
        layoutKind,
        cells.length,
        rect,
        event.clientX - rect.left,
        event.clientY - rect.top
      );
      setDropAt(null);
      controller.sendLayerToPane(layerId, index, event.shiftKey, look as LookId | undefined);
    },
    [cells.length, compare, controller, layoutKind]
  );

  const grid = layoutGrid(layoutKind, cells.length);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {compare && <CompareStrip />}
      <div
        data-testid="view-grid"
        data-layout={layoutKind}
        ref={hostRef}
        tabIndex={-1}
        className="relative min-h-0 min-w-0 flex-1 bg-tvx-bg outline-none"
        onPointerDownCapture={onPointerDown}
        onDragOver={(event) => {
          if (compare && event.dataTransfer.types.includes(LAYER_DRAG_TYPE)) {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
            const rect = event.currentTarget.getBoundingClientRect();
            const index = cellIndexAt(
              layoutKind,
              cells.length,
              rect,
              event.clientX - rect.left,
              event.clientY - rect.top
            );
            if (dropAt?.index !== index || dropAt.add !== event.shiftKey)
              setDropAt({ index, add: event.shiftKey });
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropAt(null);
        }}
        onDrop={onDrop}
      >
        <div
          className="pointer-events-none absolute inset-0 grid gap-px"
          style={{ gridTemplateColumns: grid.columns, gridTemplateRows: grid.rows }}
        >
          {cells.map((id, index) => (
            <div
              key={id}
              data-testid={`view-cell-${id}`}
              data-active={id === activeViewId}
              style={layoutCellStyle(layoutKind, index)}
              className={
                'relative ' +
                (id === activeViewId
                  ? compare
                    ? 'border-2 border-tvx-accent'
                    : 'border border-tvx-accent'
                  : 'border border-tvx-line/60')
              }
            >
              {compare && dropAt?.index === index && (
                <div
                  data-testid={`compare-drop-${id}`}
                  data-drop={dropAt.add ? 'add' : 'replace'}
                  className="absolute inset-0 grid place-items-center bg-tvx-accent/10 ring-2 ring-inset ring-tvx-accent"
                >
                  <span className="rounded bg-tvx-panel px-2 py-1 text-xs text-tvx-text shadow">
                    {dropAt.add ? `Add to pane ${index + 1}` : `Replace pane ${index + 1}`}
                    <span className="text-tvx-dim">
                      {dropAt.add ? '' : ' · hold Shift to add on top'}
                    </span>
                  </span>
                </div>
              )}
              {/* No title here: the engine's corner info already names the view (bottom-left), and
                a second copy top-left was the one piece of chrome that said nothing new. */}
              {compare ? (
                <ComparePaneHeader
                  index={index}
                  active={id === activeViewId}
                  pane={comparePanes.find((p) => p.id === id)}
                  unlinked={paneCursors[id] !== undefined}
                  shown={layers.flatMap((l) => {
                    const pane = comparePanes.find((p) => p.id === id);
                    if (pane === undefined || !l.visible || !paneShows(pane, l.id)) return [];
                    const own = pane.layerDisplay?.[l.id];
                    const ds = datasets.find((d) => d.id === l.datasetId);
                    return [
                      {
                        id: l.id,
                        name: l.name,
                        look: lookName(l, ds, own),
                        opacity: l.kind === 'volume' ? (own?.opacity ?? l.opacity) : undefined,
                      },
                    ];
                  })}
                  base={(() => {
                    const pane = comparePanes.find((p) => p.id === id);
                    const layer = pane && paneBase(pane, layers, datasets);
                    if (pane === undefined || layer === undefined) return undefined;
                    const ds = datasets.find((d) => d.id === layer.datasetId);
                    const looks = orderedLooks(layer, ds);
                    const own = pane.layerDisplay?.[layer.id];
                    return {
                      layerId: layer.id,
                      looks,
                      current:
                        looks.find((look) => showsLook(own, look))?.id ??
                        (lookName(layer, ds, own) === undefined ? '' : 'custom'),
                    };
                  })()}
                />
              ) : (
                id !== VIEW3D_ID && (
                  <div className="pointer-events-auto absolute left-1 top-1">
                    <PaneLinkToggle viewId={id} unlinked={paneCursors[id] !== undefined} />
                  </div>
                )
              )}
            </div>
          ))}
        </div>
        <ArrowLabelField />
        {cells.length === 0 && (
          <p
            data-testid="view-grid-empty"
            className="absolute inset-0 grid place-items-center text-xs text-tvx-dim"
          >
            No views.
          </p>
        )}
      </div>
    </div>
  );
}

/** The engine's 3D view id; every other cell is a slice pane. */
const VIEW3D_ID = 'view3d';

/**
 * §8's pane link toggle (2026-12-12): linked panes all cut through the shared cursor; an unlinked one
 * keeps its own point (§4.5). `k` does the same for the active pane.
 */
function PaneLinkToggle({
  viewId,
  unlinked,
}: {
  viewId: string;
  unlinked: boolean;
}): React.JSX.Element {
  const controller = useController();
  return (
    <button
      type="button"
      data-testid={`pane-link-${viewId}`}
      data-unlinked={unlinked}
      aria-pressed={!unlinked}
      aria-label={`Link the ${viewId} pane to the shared cursor`}
      title={
        unlinked
          ? 'Unlinked: this pane keeps its own position. Click or press k to link it again.'
          : 'Linked to the shared cursor. Click or press k to give this pane its own position.'
      }
      className={
        'flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] ' +
        (unlinked ? 'bg-tvx-warn text-tvx-bg' : 'bg-tvx-panel/80 text-tvx-dim hover:text-tvx-text')
      }
      onClick={() => controller.togglePaneLink(viewId)}
    >
      <svg
        width="12"
        height="12"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        aria-hidden="true"
      >
        {unlinked ? (
          <path d="M6.5 4.5 7.5 3.5a2.5 2.5 0 0 1 3.5 3.5l-1 1M9.5 11.5l-1 1a2.5 2.5 0 0 1-3.5-3.5l1-1M3 3l1.5 1.5M13 13l-1.5-1.5" />
        ) : (
          <path d="M7 9a2.5 2.5 0 0 0 3.5 0l2-2A2.5 2.5 0 0 0 9 3.5l-1 1M9 7a2.5 2.5 0 0 0-3.5 0l-2 2A2.5 2.5 0 0 0 7 12.5l1-1" />
        )}
      </svg>
      {unlinked && <span>Unlinked</span>}
    </button>
  );
}

/**
 * §8: a Compare pane's header — its number (filled while it is the active pane), orientation picker,
 * link toggle, the layers it holds (each named with the pane's own look of it, a × back to the
 * layer's look, and for every volume above the first an opacity slider), and the Look menu for its
 * base volume, numbered as the digits pick them.
 */
function ComparePaneHeader({
  index,
  active,
  pane,
  unlinked,
  shown,
  base,
}: {
  index: number;
  active: boolean;
  pane: { id: string; mode: string } | undefined;
  unlinked: boolean;
  shown: { id: string; name: string; look: string | undefined; opacity: number | undefined }[];
  base: { layerId: string; looks: Look[]; current: string } | undefined;
}): React.JSX.Element | null {
  const controller = useController();
  if (pane === undefined) return null;
  const side = index === 0 ? 'Left' : 'Right';
  let volumes = 0;
  return (
    // `right-7` leaves the pane's top-right corner to the engine's RAD/NEU badge (§8): 4 px of pad,
    // three 6 px glyph cells and a 1 px halo at DPR 1 and 2. A narrow pane wraps the Look menu to a
    // second row rather than laying it over the layer names. Two rows at most: the engine starts the
    // colour bars 48 CSS px down for it (`COMPARE_HEADER_CSS_PX`).
    <div className="pointer-events-auto absolute left-1 right-7 top-1 flex flex-wrap items-center gap-1 text-[10px] text-tvx-text">
      <div className="flex min-w-0 items-center gap-1 rounded bg-tvx-panel/85 px-1 py-0.5">
        <span
          data-testid={`compare-pane-number-${pane.id}`}
          title={`Pane ${index + 1}${active ? ' (active)' : ''}`}
          className={
            'grid h-4 w-4 shrink-0 place-items-center rounded-sm text-[10px] font-semibold ' +
            (active ? 'bg-tvx-accent text-tvx-bg' : 'border border-tvx-accent text-tvx-text')
          }
        >
          {index + 1}
        </span>
        <select
          data-testid={`compare-mode-${pane.id}`}
          aria-label={`${side} pane orientation`}
          className="tvx-input py-0 text-[10px]"
          value={pane.mode}
          onChange={(event) =>
            controller.setComparePaneMode(
              pane.id,
              event.target.value as 'sagittal' | 'coronal' | 'axial'
            )
          }
        >
          <option value="sagittal">Sagittal</option>
          <option value="coronal">Coronal</option>
          <option value="axial">Axial</option>
          {pane.mode === 'oblique' && <option value="oblique">Oblique</option>}
        </select>
        <PaneLinkToggle viewId={pane.id} unlinked={unlinked} />
        <span data-testid={`compare-layers-${pane.id}`} className="flex min-w-0 items-center gap-1">
          {shown.length === 0 && <span className="text-tvx-dim">nothing shown</span>}
          {shown.map((layer, i) => {
            const fused = layer.opacity !== undefined && volumes++ > 0;
            return (
              <span key={layer.id} className="flex min-w-0 items-center gap-0.5">
                <span className="truncate">
                  {i > 0 && '+ '}
                  {layer.name}
                </span>
                {layer.look !== undefined && (
                  <span
                    data-testid={`compare-look-badge-${pane.id}-${layer.id}`}
                    className="flex shrink-0 items-center gap-0.5 rounded bg-tvx-accent px-1 text-tvx-bg"
                  >
                    {`· ${layer.look}`}
                    <button
                      type="button"
                      data-testid={`compare-look-clear-${pane.id}-${layer.id}`}
                      aria-label={`Show ${layer.name} in its own look in this pane`}
                      title="Back to the layer's own look in this pane"
                      className="leading-none hover:opacity-70"
                      onClick={() => controller.clearPaneLook(pane.id, layer.id)}
                    >
                      <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
                        <path d="M1 1l6 6M7 1 1 7" stroke="currentColor" strokeWidth="1.4" />
                      </svg>
                    </button>
                  </span>
                )}
                {fused && (
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    data-testid={`compare-opacity-${pane.id}-${layer.id}`}
                    aria-label={`Opacity of ${layer.name} in pane ${index + 1}`}
                    title={`${layer.name} over the layers below it in this pane: ${Math.round(layer.opacity! * 100)} %`}
                    className="w-14 shrink-0"
                    value={layer.opacity}
                    onChange={(event) =>
                      controller.setPaneOpacity(pane.id, layer.id, Number(event.target.value))
                    }
                  />
                )}
              </span>
            );
          })}
        </span>
      </div>
      {base !== undefined && base.looks.length > 0 && (
        <select
          data-testid={`compare-pane-look-${pane.id}`}
          aria-label={`Look of the scan in pane ${index + 1}`}
          title="The scan's look in this pane. Keys 1–6 pick it in the active pane, 0 the layer's own."
          className="tvx-input ml-auto shrink-0 bg-tvx-panel/85 py-0 text-[10px]"
          value={base.current}
          onChange={(event) =>
            controller.setPaneLook(
              pane.id,
              base.layerId,
              event.target.value === '' ? null : (event.target.value as LookId)
            )
          }
        >
          <option value="">0 · Layer’s own look</option>
          {base.current === 'custom' && (
            <option value="custom" disabled>
              Own look (edited)
            </option>
          )}
          {base.looks.map((look, i) => (
            <option key={look.id} value={look.id}>
              {`${i + 1} · ${look.label}`}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
