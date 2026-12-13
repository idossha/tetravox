/**
 * The crosshair (§4.5 `Annotations.crosshair`, §7.5 key `c`).
 *
 * Two full-width / full-height quads, **never `LINES`**: `gl.lineWidth()` is a no-op —
 * `ALIASED_LINE_WIDTH_RANGE` is `[1,1]` `[M2Max]` — so every `*WidthPx` knob on line-drawn geometry
 * is screen-space quad expansion (§7.0.6).
 */

import type { OverlayBuilder, OverlayMetrics } from './builder';
import type { vec4 } from '../scene/types';

/** Pane pixel position of the crosshair centre, origin bottom-left. */
export interface CrosshairSpec {
  x: number;
  y: number;
}

export function drawCrosshair(
  b: OverlayBuilder,
  m: OverlayMetrics,
  c: CrosshairSpec,
  color: vec4
): void {
  const t = Math.max(1, m.scale);
  b.rect(0, c.y - t / 2, m.widthPx, t, color);
  b.rect(c.x - t / 2, 0, t, m.heightPx, color);
}

/**
 * The **3D** crosshair: the 2D pane's rules, through the cursor's projection.
 *
 * Until 2026-12-12 this was a 28 px cross, on the argument that full-width rules float in space and
 * cross the orientation letters. The maintainer chose the 2D look instead, so the cursor reads the
 * same in every pane (`docs/DECISIONS.md`). The caller drops a cursor that is behind the eye or
 * outside the pane; this function is pure layout.
 */
export function drawCrosshair3D(
  b: OverlayBuilder,
  m: OverlayMetrics,
  c: CrosshairSpec,
  color: vec4
): void {
  drawCrosshair(b, m, c, color);
}
