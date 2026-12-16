/**
 * The points editor's shape control: five small side views, each standing on a piece of skin, as one
 * radio group. Pictures rather than a dropdown because "EEG electrode" and "Disc" are things a person
 * recognises faster than reads. Monochrome in `currentColor`, so both themes and the pressed state
 * come from the panel's own tokens; the solid black parts of the real electrodes are full ink, the
 * parts drawn in the point's colour are a light fill.
 */

import { useRef } from 'react';
import type { PointShape } from '@tetravox/engine';
import { POINT_SHAPES } from './state';

const SKIN = 'M1 19.5 Q15 16 29 19.5';
const TINT = 0.35;

const PICTURES: Record<PointShape, React.JSX.Element> = {
  sphere: (
    <circle cx="15" cy="12" r="5.5" fill="currentColor" fillOpacity={TINT} stroke="currentColor" />
  ),
  dot: <circle cx="15" cy="16.3" r="1.8" fill="currentColor" />,
  disc: (
    <rect
      x="8"
      y="15"
      width="14"
      height="2.2"
      rx="1"
      fill="currentColor"
      fillOpacity={TINT}
      stroke="currentColor"
    />
  ),
  // A flared dark foot, a cap nearly as wide in the point's colour, a dark ring at its top edge.
  'eeg-electrode': (
    <>
      <path d="M7 17.6 L9 14.6 H21 L23 17.6 Z" fill="currentColor" />
      <rect
        x="8.2"
        y="10.2"
        width="13.6"
        height="4.6"
        rx="1.4"
        fill="currentColor"
        fillOpacity={TINT}
        stroke="currentColor"
      />
      <rect x="8.8" y="9.3" width="12.4" height="1.4" rx="0.7" fill="currentColor" />
    </>
  ),
  // A low, wide dark housing ring, the slight dome of its back just showing above it.
  'stim-electrode': (
    <>
      <path
        d="M6.5 13.6 Q15 12.4 23.5 13.6 Z"
        fill="currentColor"
        fillOpacity={TINT}
        stroke="currentColor"
      />
      <rect x="4.5" y="13.6" width="21" height="3.8" rx="1" fill="currentColor" />
    </>
  ),
};

export function ShapePicker({
  testId,
  value,
  onChange,
}: {
  testId: string;
  value: string;
  onChange: (next: PointShape) => void;
}): React.JSX.Element {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const current = POINT_SHAPES.findIndex((s) => s.id === value);

  // Radio-group keys: arrows move the choice and the focus together, wrapping, as a native group does.
  const onKeyDown = (e: React.KeyboardEvent): void => {
    const n = POINT_SHAPES.length;
    const at = Math.max(0, current);
    const next =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? (at + 1) % n
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? (at - 1 + n) % n
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? n - 1
              : null;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    onChange(POINT_SHAPES[next]!.id);
    buttons.current[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label="Point shape"
      data-testid={testId}
      data-value={value}
      className="flex gap-1"
      onKeyDown={onKeyDown}
    >
      {POINT_SHAPES.map((s, i) => {
        const on = i === current;
        return (
          <button
            key={s.id}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={s.name}
            title={s.name}
            tabIndex={on || (current < 0 && i === 0) ? 0 : -1}
            data-testid={`${testId}-${s.id}`}
            className={`tvx-btn flex min-w-0 flex-1 justify-center px-0 py-0.5 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-tvx-accent ${
              on ? 'tvx-btn-on' : 'text-tvx-dim'
            }`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              if (!on) onChange(s.id);
            }}
          >
            <svg width="30" height="22" viewBox="0 0 30 22" aria-hidden="true" className="shrink-0">
              {PICTURES[s.id]}
              <path
                d={SKIN}
                fill="none"
                stroke="currentColor"
                strokeOpacity={0.55}
                strokeLinecap="round"
              />
            </svg>
          </button>
        );
      })}
    </div>
  );
}
