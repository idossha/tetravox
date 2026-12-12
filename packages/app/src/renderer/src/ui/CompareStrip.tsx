/**
 * §8's Compare strip: one card per layer, all one size, top layer first — the engine's thumbnail of
 * the layer as it is. A scalar volume's ready-made looks (`lib/looks.ts`) are revealed in a flyout
 * under its card (hover, or its Looks button), the two sets as two labelled rows, `looksLikeCt`'s
 * first.
 *
 * Drag a card onto a pane to show that layer there instead of what it showed; Shift adds it on top;
 * or focus it and press 1 / 2 (Shift+1 / Shift+2 to add). A look card does the same, in its look.
 * The drop lands on `ViewGrid`'s host, which resolves the pane. The keys are handled here and
 * stopped, so `1`/`2` never reach §7.5's map or the pane-look digits.
 */

import { useEffect, useRef, useState } from 'react';
import type { Layer, SliceView } from '@tetravox/engine';
import { COMPARE_PANES, paneShows } from '../lib/layout';
import { defaultLookSet, looksFor, showsLook, takesLooks, thumbKey } from '../lib/looks';
import type { Look, LookSet } from '../lib/looks';
import { useController, useUi } from './context';

/** The drag payload: a layer id, then `|look` for a look card. */
export const LAYER_DRAG_TYPE = 'application/x-tetravox-layer';

const SET_NAME: Record<LookSet, string> = { ct: 'CT windows', auto: 'Auto windows' };
const OPEN_DELAY_MS = 250;
const CLOSE_DELAY_MS = 200;

export function CompareStrip(): React.JSX.Element {
  const layers = useUi((s) => s.layers);
  const datasets = useUi((s) => s.datasets);
  const panes = useUi((s) => s.comparePanes);
  const thumbnails = useUi((s) => s.thumbnails);
  // `pinned`: opened by its Looks button, so it stays until Esc, the button or a press elsewhere;
  // a hover-opened flyout closes when the pointer leaves.
  const [open, setOpen] = useState<{ layerId: string; left: number; pinned: boolean } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const later = (fn: () => void, ms: number): void => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(fn, ms);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const pinned = open?.pinned === true;
  useEffect(() => {
    if (!pinned) return undefined;
    const onPointerDown = (e: PointerEvent): void => {
      if (rootRef.current !== null && !rootRef.current.contains(e.target as Node)) setOpen(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [pinned]);
  const reveal = (layerId: string, card: HTMLElement, pin: boolean): void => {
    const root = rootRef.current?.getBoundingClientRect();
    const left = card.getBoundingClientRect().left - (root?.left ?? 0);
    setOpen({ layerId, left: Math.max(0, left), pinned: pin });
  };
  const leave = (): void => {
    if (!pinned) later(() => setOpen((o) => (o?.pinned === true ? o : null)), CLOSE_DELAY_MS);
  };

  const openLayer = layers.find((l) => l.id === open?.layerId);
  const openDs = openLayer && datasets.find((d) => d.id === openLayer.datasetId);
  const first: LookSet | null =
    openLayer && takesLooks(openLayer, openDs) ? defaultLookSet(openDs) : null;

  return (
    <div ref={rootRef} className="relative shrink-0">
      <div
        data-testid="compare-strip"
        role="list"
        aria-label="Layers: drag onto a pane, or focus and press 1 or 2"
        className="flex gap-1.5 overflow-x-auto border-b border-tvx-line bg-tvx-panel px-2 py-1.5"
      >
        {layers.length === 0 && <p className="px-2 py-1 text-xs text-tvx-dim">No layers open.</p>}
        {[...layers].reverse().map((layer) => {
          const ds = datasets.find((d) => d.id === layer.datasetId);
          const offers = takesLooks(layer, ds);
          return (
            <div
              key={layer.id}
              data-testid={`compare-group-${layer.id}`}
              className="shrink-0"
              onMouseEnter={(event) => {
                if (!offers || pinned) return;
                const card = event.currentTarget;
                later(() => reveal(layer.id, card, false), OPEN_DELAY_MS);
              }}
              onMouseLeave={leave}
            >
              <Card
                layer={layer}
                panes={panes}
                url={thumbnails[thumbKey(layer.id)]}
                looks={
                  offers
                    ? {
                        open: open?.layerId === layer.id,
                        toggle: (card) => {
                          window.clearTimeout(timer.current);
                          if (open?.layerId === layer.id && open.pinned) setOpen(null);
                          else reveal(layer.id, card, true);
                        },
                      }
                    : undefined
                }
              />
            </div>
          );
        })}
      </div>
      {openLayer !== undefined && first !== null && (
        <div
          data-testid={`compare-looks-panel-${openLayer.id}`}
          role="group"
          aria-label={`Looks of ${openLayer.name}`}
          className="absolute top-full z-30 mt-px flex flex-col gap-1 rounded-b border border-t-0 border-tvx-line bg-tvx-panel p-1.5 shadow-lg"
          style={{ left: open!.left }}
          onMouseEnter={() => window.clearTimeout(timer.current)}
          onMouseLeave={leave}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            setOpen(null);
            document.getElementById(`compare-looks-button-${openLayer.id}`)?.focus();
          }}
        >
          {([first, first === 'ct' ? 'auto' : 'ct'] as const).map((set) => {
            const looks = looksFor(openLayer, openDs, set);
            if (looks.length === 0) return null;
            return (
              <div key={set} data-testid={`compare-lookset-${openLayer.id}-${set}`}>
                <div className="px-0.5 pb-0.5 text-[10px] text-tvx-dim">{SET_NAME[set]}</div>
                <div role="list" className="flex gap-1.5">
                  {looks.map((look) => (
                    <Card
                      key={look.id}
                      layer={openLayer}
                      look={look}
                      panes={panes}
                      url={thumbnails[thumbKey(openLayer.id, look.id)]}
                      onDragEnd={() => setOpen(null)}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The panes (1-based) that show `layer` in exactly this look, for the card's pane badges. */
function shownIn(layer: Layer, look: Look | undefined, panes: SliceView[]): string[] {
  if (!layer.visible) return [];
  return COMPARE_PANES.flatMap((id, i) => {
    const pane = panes.find((p) => p.id === id);
    if (pane === undefined || !paneShows(pane, layer.id)) return [];
    return showsLook(pane.layerDisplay?.[layer.id], look) ? [String(i + 1)] : [];
  });
}

/** One draggable card: the layer as it is, or the layer in one look. */
function Card({
  layer,
  look,
  panes,
  url,
  looks,
  onDragEnd,
}: {
  layer: Layer;
  look?: Look;
  panes: SliceView[];
  url: string | undefined;
  looks?: { open: boolean; toggle(card: HTMLElement): void };
  onDragEnd?: () => void;
}): React.JSX.Element {
  const controller = useController();
  const shown = shownIn(layer, look, panes);
  const small = look !== undefined;
  const [w, h] = small ? [80, 54] : [96, 64];
  const name = look?.label ?? layer.name;
  return (
    <div className="flex flex-col gap-0.5" style={{ width: w }}>
      <div
        role="listitem"
        tabIndex={0}
        draggable
        data-testid={
          look === undefined ? `compare-thumb-${layer.id}` : `compare-look-${layer.id}-${look.id}`
        }
        data-shown={shown.join(' ')}
        title={
          look === undefined
            ? `${layer.name}: drag onto a pane to show it there; Shift adds it. Or press 1 / 2.`
            : `${layer.name} as ${look.label} (${look.title}): drag onto a pane; Shift adds. Or press 1 / 2.`
        }
        onDragStart={(event) => {
          event.dataTransfer.setData(
            LAYER_DRAG_TYPE,
            look === undefined ? layer.id : `${layer.id}|${look.id}`
          );
          event.dataTransfer.effectAllowed = 'copy';
        }}
        onDragEnd={onDragEnd}
        onKeyDown={(event) => {
          const index = event.code === 'Digit1' ? 0 : event.code === 'Digit2' ? 1 : -1;
          if (index < 0 || event.ctrlKey || event.metaKey || event.altKey) return;
          event.preventDefault();
          event.stopPropagation();
          controller.sendLayerToPane(layer.id, index, event.shiftKey, look?.id);
        }}
        className={
          'relative cursor-grab overflow-hidden rounded border bg-tvx-bg outline-none ' +
          'focus-visible:ring-2 focus-visible:ring-tvx-accent active:cursor-grabbing ' +
          (shown.length > 0 ? 'border-tvx-accent' : 'border-tvx-line hover:border-tvx-line-strong')
        }
        style={{ width: w, height: h }}
      >
        {url !== undefined && (
          <img
            src={url}
            alt=""
            width={w}
            height={h}
            draggable={false}
            className={'block ' + (layer.visible ? '' : 'opacity-40')}
            style={{ width: w, height: h }}
          />
        )}
        {shown.length > 0 && (
          <span
            aria-label={`shown in pane ${shown.join(' and ')}`}
            className="absolute left-0.5 top-0.5 flex gap-0.5"
          >
            {shown.map((n) => (
              <span
                key={n}
                className="grid h-3.5 w-3.5 place-items-center rounded-sm bg-tvx-accent text-[9px] font-semibold leading-none text-tvx-bg"
              >
                {n}
              </span>
            ))}
          </span>
        )}
      </div>
      <div className="flex h-4 items-center gap-0.5 text-[10px] leading-4">
        <span
          className={'min-w-0 flex-1 truncate ' + (small ? 'text-tvx-dim' : 'text-tvx-text')}
          title={name}
        >
          {name}
          {!layer.visible && !small && <span className="text-tvx-dim"> (hidden)</span>}
        </span>
        {looks !== undefined && (
          <button
            type="button"
            id={`compare-looks-button-${layer.id}`}
            data-testid={`compare-looks-${layer.id}`}
            aria-expanded={looks.open}
            aria-controls={`compare-looks-panel-${layer.id}`}
            title={`Ready-made looks of ${layer.name}`}
            className={
              'shrink-0 rounded px-1 text-[10px] leading-4 ' +
              (looks.open
                ? 'bg-tvx-accent-surface text-tvx-text'
                : 'text-tvx-dim hover:text-tvx-text')
            }
            onClick={(event) => {
              looks.toggle(
                event.currentTarget.closest<HTMLElement>('[data-testid^="compare-group-"]')!
              );
              if (event.detail === 0) {
                // Opened from the keyboard: take focus to the first look card once it renders.
                requestAnimationFrame(() =>
                  document
                    .querySelector<HTMLElement>(
                      `[data-testid="compare-looks-panel-${layer.id}"] [role="listitem"]`
                    )
                    ?.focus()
                );
              }
            }}
          >
            Looks {looks.open ? '▴' : '▾'}
          </button>
        )}
      </div>
    </div>
  );
}
