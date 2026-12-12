/**
 * §8's Annotate menu: every click-consuming toolbar tool behind one centre-cluster button, so adding
 * a tool adds a row and never a toolbar control (the cluster wraps at 1440 px otherwise, §13.3).
 *
 * Same accessible dropdown as `AppMenu.tsx`. The trigger is on and names the armed tool while one
 * is (§7.5: at most one is), and reads `Annotate` otherwise.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export interface AnnotateTool {
  id: 'measure' | 'arrow' | 'pen' | 'lasso';
  /** The row's label. */
  label: string;
  /** What the trigger reads while this tool is armed. */
  name: string;
  /** The `keymap.ts` key that toggles it, shown beside the label. */
  keyHint: string;
  title: string;
  armed: boolean;
  onSelect(): void;
}

export function AnnotateMenu({
  tools,
  clearAll,
}: {
  tools: readonly AnnotateTool[];
  /** The bottom row, "Clear all…" — it asks before deleting (2026-12-12). */
  clearAll?: { disabled: boolean; onSelect(): void };
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (e: PointerEvent): void => {
      if (rootRef.current !== null && !rootRef.current.contains(e.target as Node)) close();
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, close]);

  const armed = tools.find((t) => t.armed) ?? null;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        data-testid="annotate-menu"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-pressed={armed !== null}
        className={armed === null ? 'tvx-btn' : 'tvx-btn tvx-btn-on'}
        title="Annotation tools. Esc cancels the one being placed."
        onClick={() => setOpen((v) => !v)}
      >
        {armed === null ? 'Annotate' : armed.name} ▾
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Annotate"
          data-testid="annotate-menu-list"
          className="absolute left-0 top-full z-20 mt-1 flex min-w-[10rem] flex-col gap-0.5 rounded border border-tvx-line bg-tvx-panel p-1 shadow-lg"
        >
          {tools.map((tool) => (
            <button
              key={tool.id}
              type="button"
              role="menuitemcheckbox"
              aria-checked={tool.armed}
              data-testid={`annotate-menu-${tool.id}`}
              className={
                tool.armed ? 'tvx-btn tvx-btn-on justify-between' : 'tvx-btn justify-between'
              }
              title={tool.title}
              onClick={() => {
                close();
                tool.onSelect();
              }}
            >
              <span>{tool.label}</span>
              <kbd className="ml-3 text-tvx-dim">{tool.keyHint}</kbd>
            </button>
          ))}
          {clearAll !== undefined && (
            <button
              type="button"
              role="menuitem"
              data-testid="annotate-menu-clear"
              className="tvx-btn mt-0.5 border-t border-tvx-line"
              disabled={clearAll.disabled}
              title="Delete every mark and measurement. Asks first."
              onClick={() => {
                close();
                clearAll.onSelect();
              }}
            >
              Clear all…
            </button>
          )}
        </div>
      )}
    </div>
  );
}
