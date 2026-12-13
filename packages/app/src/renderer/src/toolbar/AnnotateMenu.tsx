/**
 * §8's Annotate menu: every click-consuming toolbar tool behind one centre-cluster button, so adding
 * a tool adds a row and never a toolbar control (the cluster wraps at 1440 px otherwise, §13.3).
 *
 * Same accessible dropdown as `AppMenu.tsx`. The trigger is on and shows the armed tool's icon and
 * name while one is (§7.5: at most one is), and reads `Annotate` otherwise; a struck-through eye
 * on it says every annotation is hidden (`h`, 2026-12-12). Icons are 12 px, inside the text line,
 * so the toolbar keeps its height.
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

/** 12 px line icons in `currentColor`, one per tool. */
const ICON: Record<AnnotateTool['id'], React.JSX.Element> = {
  measure: <path d="M2 10 10 2M2 10l2-.5M2 10l.5-2M10 2l-2 .5M10 2l-.5 2" />,
  arrow: <path d="M2 10 10 2M10 2H5.5M10 2v4.5" />,
  pen: <path d="M2 10c2-1 2-5 4-5s2 3 4 2" />,
  lasso: <ellipse cx="6" cy="5.5" rx="4" ry="3.2" />,
};

function Icon({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-testid={testId}
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

export function AnnotateMenu({
  tools,
  clearAll,
  hidden,
}: {
  tools: readonly AnnotateTool[];
  /** The bottom row, "Clear all…" — it asks before deleting (2026-12-12). */
  clearAll?: { disabled: boolean; onSelect(): void };
  /** `h`'s row: every annotation hidden (2026-12-12). */
  hidden?: { on: boolean; onToggle(): void };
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
        data-armed={armed?.id ?? ''}
        data-hidden={hidden?.on === true ? 'true' : undefined}
        className={
          'inline-flex items-center gap-1 ' +
          (armed === null ? 'tvx-btn' : 'tvx-btn tvx-btn-drawing')
        }
        title={
          'Annotation tools. E turns drawing on or off with the last tool; Esc cancels the one ' +
          'being placed.' +
          (hidden?.on === true ? ' Annotations are hidden (H shows them).' : '')
        }
        onClick={() => setOpen((v) => !v)}
      >
        {armed !== null && <Icon>{ICON[armed.id]}</Icon>}
        <span>{armed === null ? 'Annotate' : armed.name}</span>
        {hidden?.on === true && (
          <Icon testId="annotate-hidden">
            <path d="M1 6s2-3.5 5-3.5S11 6 11 6s-2 3.5-5 3.5S1 6 1 6Z" />
            <circle cx="6" cy="6" r="1.4" />
            <path d="M2 10.5 10 1.5" />
          </Icon>
        )}{' '}
        <span aria-hidden="true">▾</span>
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
              <span className="inline-flex items-center gap-1.5">
                <Icon>{ICON[tool.id]}</Icon>
                {tool.label}
              </span>
              <kbd className="ml-3 text-tvx-dim">{tool.keyHint}</kbd>
            </button>
          ))}
          {hidden !== undefined && (
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={hidden.on}
              data-testid="annotate-menu-hide"
              className={
                hidden.on ? 'tvx-btn tvx-btn-on justify-between' : 'tvx-btn justify-between'
              }
              title="Hide every mark and measurement in every pane and in screenshots. Nothing is deleted."
              onClick={() => {
                close();
                hidden.onToggle();
              }}
            >
              <span>Hide all</span>
              <kbd className="ml-3 text-tvx-dim">H</kbd>
            </button>
          )}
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
