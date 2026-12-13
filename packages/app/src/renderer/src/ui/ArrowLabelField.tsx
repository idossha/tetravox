/**
 * The arrow tool's label field (2026-12-12): a small text box at the tail of an arrow the engine has
 * just drawn (`EngineEvents.arrowLabel`). Enter or a click elsewhere keeps the arrow with what was
 * typed; Esc drops the whole arrow. Only characters the pane font can draw are accepted, because
 * any other one would draw as a blank — the field says which it refused.
 */

import { useState } from 'react';
import { filterToFont } from '@tetravox/engine';
import { useController, useUi } from './context';

export function ArrowLabelField(): React.JSX.Element | null {
  const at = useUi((s) => s.arrowLabel);
  // Keyed on the position so each new arrow starts empty.
  return at === null ? null : <Field key={`${at.viewId}:${at.x}:${at.y}`} x={at.x} y={at.y} />;
}

function Field({ x, y }: { x: number; y: number }): React.JSX.Element {
  const controller = useController();
  const [text, setText] = useState('');
  const [refused, setRefused] = useState<string[]>([]);

  return (
    <div className="absolute z-10" style={{ left: x, top: y + 6 }}>
      <input
        data-testid="arrow-label-input"
        aria-label="Arrow label"
        autoFocus
        maxLength={64}
        className="tvx-input w-40 text-[11px]"
        placeholder="Label (Enter keeps, Esc drops)"
        value={text}
        onChange={(e) => {
          const { kept, rejected } = filterToFont(e.target.value);
          setText(kept);
          // The last refusal stays up while typing goes on, so it is still there to be read.
          if (rejected.length > 0) setRefused(rejected);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') controller.commitArrow(text);
          else if (e.key === 'Escape') controller.cancelArrow();
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
        onBlur={() => controller.commitArrow(text)}
      />
      {refused.length > 0 && (
        <p
          data-testid="arrow-label-refused"
          role="status"
          className="mt-0.5 rounded bg-tvx-panel px-1 text-[10px] text-tvx-warn"
        >
          {refused.join(' ')} cannot be drawn in a pane: letters, digits, space and . , : - + / ( )
          ^ _ ? ! &lt; &gt; = % # &apos; only.
        </p>
      )}
    </div>
  );
}
