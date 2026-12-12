/**
 * §8's Compare strip: one engine-drawn thumbnail per layer, above the two Compare panes.
 *
 * Drag a thumbnail onto a pane to show that layer alone there, with Shift to add it on top; or
 * focus it and press 1 / 2 (Shift+1 / Shift+2 to add). The drop lands on `ViewGrid`'s host, which
 * resolves the pane. The keys are handled here and stopped, so `1`/`2` never reach §7.5's map.
 */

import { COMPARE_PANES, paneShows } from '../lib/layout';
import { useController, useUi } from './context';

/** The drag payload: a layer id. */
export const LAYER_DRAG_TYPE = 'application/x-tetravox-layer';

export function CompareStrip(): React.JSX.Element {
  const controller = useController();
  const layers = useUi((s) => s.layers);
  const panes = useUi((s) => s.comparePanes);
  const thumbnails = useUi((s) => s.thumbnails);

  return (
    <div
      data-testid="compare-strip"
      role="list"
      aria-label="Layers: drag onto a pane, or focus and press 1 or 2"
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-tvx-line bg-tvx-panel p-1"
    >
      {layers.length === 0 && <p className="px-2 py-1 text-xs text-tvx-dim">No layers open.</p>}
      {[...layers].reverse().map((layer) => {
        const shownIn = COMPARE_PANES.flatMap((id, i) => {
          const pane = panes.find((p) => p.id === id);
          return pane !== undefined && paneShows(pane, layer.id) ? [String(i + 1)] : [];
        });
        const url = thumbnails[layer.id];
        return (
          <div
            key={layer.id}
            role="listitem"
            tabIndex={0}
            draggable
            data-testid={`compare-thumb-${layer.id}`}
            data-shown={shownIn.join(' ')}
            title={`${layer.name} — 1 / 2 shows it alone in the left / right pane; Shift adds it`}
            onDragStart={(event) => {
              event.dataTransfer.setData(LAYER_DRAG_TYPE, layer.id);
              event.dataTransfer.effectAllowed = 'copy';
            }}
            onKeyDown={(event) => {
              const index = event.code === 'Digit1' ? 0 : event.code === 'Digit2' ? 1 : -1;
              if (index < 0 || event.ctrlKey || event.metaKey || event.altKey) return;
              event.preventDefault();
              event.stopPropagation();
              controller.sendLayerToPane(layer.id, index, event.shiftKey);
            }}
            className={
              'relative flex w-[100px] shrink-0 cursor-grab flex-col items-center rounded border p-0.5 ' +
              'outline-none focus-visible:ring-2 focus-visible:ring-tvx-accent ' +
              (shownIn.length > 0 ? 'border-tvx-accent bg-tvx-accent-surface' : 'border-tvx-line')
            }
          >
            {url === undefined ? (
              <div className="h-16 w-24 bg-tvx-bg" />
            ) : (
              <img
                src={url}
                alt=""
                width={96}
                height={64}
                draggable={false}
                className="h-16 w-24"
              />
            )}
            <span className="w-full truncate text-center text-[10px] text-tvx-text">
              {layer.name}
            </span>
            {shownIn.length > 0 && (
              <span
                aria-label={`shown in pane ${shownIn.join(' and ')}`}
                className="absolute right-1 top-1 rounded bg-tvx-accent px-1 text-[9px] text-white"
              >
                {shownIn.join(' ')}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
