/**
 * §8's **Marks** list (2026-12-12), the Measurements panel's sibling: one row per `Scene.marks`
 * entry — its kind, its label or area, and a delete. Renders nothing while no mark tool is armed and
 * nothing has been drawn. The area is the engine's `formatMarkAreaHtml`, the overlay's arithmetic.
 */

import { formatMarkAreaHtml } from '@tetravox/engine';
import type { Mark } from '@tetravox/engine';
import { useController, useUi } from '../../ui/context';

const KIND: Record<Mark['kind'], string> = { arrow: 'Arrow', pen: 'Pen', lasso: 'Lasso' };

function detail(mark: Mark): string {
  if (mark.kind === 'arrow') return mark.text ?? '';
  if (mark.kind === 'lasso') return formatMarkAreaHtml(mark);
  return `${mark.points.length} points`;
}

export function MarksPanel(): React.JSX.Element | null {
  const controller = useController();
  const marks = useUi((s) => s.marks);
  const markTool = useUi((s) => s.markTool);
  const selected = useUi((s) => s.annotationSelection);

  if (marks.length === 0 && markTool === null) return null;

  return (
    <section data-testid="marks-panel" className="border-t border-tvx-line px-2 py-1.5">
      <header className="flex items-center justify-between pb-1">
        <h2 className="text-[11px] font-semibold uppercase tracking-wide text-tvx-dim">Marks</h2>
        <span data-testid="marks-count" className="text-[10px] text-tvx-dim">
          {marks.length}
        </span>
      </header>
      {marks.length === 0 ? (
        <p data-testid="marks-empty" className="text-[10px] text-tvx-dim">
          Drag in a 2D pane to draw. Esc cancels.
        </p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {marks.map((m) => {
            const on = selected?.kind === 'mark' && selected.id === m.id;
            return (
              <li
                key={m.id}
                data-testid={`mark-row-${m.id}`}
                data-mark-kind={m.kind}
                data-selected={on ? 'true' : undefined}
                className={
                  'flex items-center gap-1.5 rounded text-[11px] ' +
                  (on ? 'bg-tvx-accent-surface' : '')
                }
              >
                <button
                  type="button"
                  data-testid={`mark-select-${m.id}`}
                  aria-pressed={on}
                  title="Select it (Delete removes it)"
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  onClick={() =>
                    controller.selectAnnotation(on ? null : { kind: 'mark', id: m.id })
                  }
                >
                  <span className="w-10 shrink-0 text-tvx-dim">{KIND[m.kind]}</span>
                  <span
                    data-testid={`mark-detail-${m.id}`}
                    className="flex-1 truncate tabular-nums"
                  >
                    {detail(m)}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid={`mark-delete-${m.id}`}
                  className="tvx-btn"
                  aria-label={`Delete ${KIND[m.kind].toLowerCase()}`}
                  onClick={() => controller.removeMark(m.id)}
                >
                  ✕
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
