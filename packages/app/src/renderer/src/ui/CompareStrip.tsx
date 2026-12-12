/**
 * §8's Compare strip: per layer, one engine-drawn thumbnail of the layer as it is and, for a scalar
 * volume, a few smaller cards of ready-made looks (`lib/looks.ts`), each drawn in its look.
 *
 * Drag a card onto a pane to show that layer alone there, in that look; Shift adds it on top; or
 * focus it and press 1 / 2 (Shift+1 / Shift+2 to add). The plain card shows the layer's own look.
 * The drop lands on `ViewGrid`'s host, which resolves the pane. The keys are handled here and
 * stopped, so `1`/`2` never reach §7.5's map.
 */

import { useState } from 'react';
import type { Layer, SliceView } from '@tetravox/engine';
import { COMPARE_PANES, paneShows } from '../lib/layout';
import { defaultLookSet, looksFor, takesLooks, thumbKey } from '../lib/looks';
import type { Look, LookSet } from '../lib/looks';
import { useController, useUi } from './context';

/** The drag payload: a layer id, then `|look` for a look card. */
export const LAYER_DRAG_TYPE = 'application/x-tetravox-layer';

const SET_NAME: Record<LookSet, string> = { ct: 'CT', auto: 'Auto' };

export function CompareStrip(): React.JSX.Element {
  const layers = useUi((s) => s.layers);
  const datasets = useUi((s) => s.datasets);
  const panes = useUi((s) => s.comparePanes);
  const thumbnails = useUi((s) => s.thumbnails);
  const [sets, setSets] = useState<Record<string, LookSet>>({});

  return (
    <div
      data-testid="compare-strip"
      role="list"
      aria-label="Layers and looks: drag onto a pane, or focus and press 1 or 2"
      className="flex shrink-0 gap-2 overflow-x-auto border-b border-tvx-line bg-tvx-panel p-1"
    >
      {layers.length === 0 && <p className="px-2 py-1 text-xs text-tvx-dim">No layers open.</p>}
      {[...layers].reverse().map((layer) => {
        const ds = datasets.find((d) => d.id === layer.datasetId);
        const offers = takesLooks(layer, ds);
        const set = sets[layer.id] ?? (offers ? defaultLookSet(ds) : 'auto');
        const other: LookSet = set === 'ct' ? 'auto' : 'ct';
        return (
          <div
            key={layer.id}
            data-testid={`compare-group-${layer.id}`}
            className="flex shrink-0 items-end gap-0.5 rounded border border-tvx-line/60 p-0.5"
          >
            <Card layer={layer} panes={panes} url={thumbnails[thumbKey(layer.id)]} />
            {looksFor(layer, ds, set).map((look) => (
              <Card
                key={look.id}
                layer={layer}
                look={look}
                panes={panes}
                url={thumbnails[thumbKey(layer.id, look.id)]}
              />
            ))}
            {offers && (
              <button
                type="button"
                data-testid={`compare-looks-${layer.id}`}
                title={`Show the ${SET_NAME[other]} looks of ${layer.name}`}
                className="self-center rounded px-1 text-[9px] text-tvx-dim hover:text-tvx-text"
                onClick={() => setSets((s) => ({ ...s, [layer.id]: other }))}
              >
                {SET_NAME[other]} ›
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** One draggable card: the layer as it is, or the layer in one look. */
function Card({
  layer,
  look,
  panes,
  url,
}: {
  layer: Layer;
  look?: Look;
  panes: SliceView[];
  url: string | undefined;
}): React.JSX.Element {
  const controller = useController();
  const shownIn = COMPARE_PANES.flatMap((id, i) => {
    const pane = panes.find((p) => p.id === id);
    if (pane === undefined || !paneShows(pane, layer.id)) return [];
    const own = pane.layerDisplay?.[layer.id];
    const same =
      look === undefined ? own === undefined : JSON.stringify(own) === JSON.stringify(look.display);
    return same ? [String(i + 1)] : [];
  });
  const small = look !== undefined;
  return (
    <div
      role="listitem"
      tabIndex={0}
      draggable
      data-testid={
        look === undefined ? `compare-thumb-${layer.id}` : `compare-look-${layer.id}-${look.id}`
      }
      data-shown={shownIn.join(' ')}
      title={
        look === undefined
          ? `${layer.name} — 1 / 2 shows it alone in the left / right pane; Shift adds it`
          : `${layer.name} as ${look.label} (${look.title}) — 1 / 2 shows it so in the left / right pane; Shift adds it`
      }
      onDragStart={(event) => {
        event.dataTransfer.setData(
          LAYER_DRAG_TYPE,
          look === undefined ? layer.id : `${layer.id}|${look.id}`
        );
        event.dataTransfer.effectAllowed = 'copy';
      }}
      onKeyDown={(event) => {
        const index = event.code === 'Digit1' ? 0 : event.code === 'Digit2' ? 1 : -1;
        if (index < 0 || event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        event.stopPropagation();
        controller.sendLayerToPane(layer.id, index, event.shiftKey, look?.id);
      }}
      className={
        'relative flex shrink-0 cursor-grab flex-col items-center rounded border p-0.5 ' +
        'outline-none focus-visible:ring-2 focus-visible:ring-tvx-accent ' +
        (small ? 'w-[68px] ' : 'w-[100px] ') +
        (shownIn.length > 0 ? 'border-tvx-accent bg-tvx-accent-surface' : 'border-transparent')
      }
    >
      {url === undefined ? (
        <div className={small ? 'h-[43px] w-16 bg-tvx-bg' : 'h-16 w-24 bg-tvx-bg'} />
      ) : (
        <img
          src={url}
          alt=""
          width={small ? 64 : 96}
          height={small ? 43 : 64}
          draggable={false}
          className={small ? 'h-[43px] w-16' : 'h-16 w-24'}
        />
      )}
      <span
        className={
          'w-full truncate text-center ' +
          (small ? 'text-[9px] text-tvx-dim' : 'text-[10px] text-tvx-text')
        }
      >
        {look?.label ?? layer.name}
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
}
