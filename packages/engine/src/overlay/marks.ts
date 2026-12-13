/**
 * The marks item of §7.2's pass 3 (2026-12-12): an arrow with its label, a pen stroke, a lasso with
 * its area. Like `measure.ts` it lays out already-projected pane pixels (origin bottom-left) as
 * screen-space quads, because `gl.lineWidth()` is a no-op (§7.0.6).
 */

import type { OverlayBuilder, OverlayMetrics } from './builder';
import { GLYPH_H } from '../render/font';
import type { Mark, vec4 } from '../scene/types';

/** Stroke width, in unscaled overlay pixels — a measurement's. */
export const MARK_WIDTH_PX = 2;
/** An arrowhead's length along the shaft, in unscaled overlay pixels; its base is half that. */
export const ARROW_HEAD_PX = 12;
/** Gap between an arrow's tail and its label, in unscaled overlay pixels. */
export const ARROW_LABEL_GAP_PX = 4;

/** A mark projected into one pane. */
export interface PlacedMark {
  kind: Mark['kind'];
  points: [number, number][];
  /** An arrow's text or a lasso's area; `''` draws none. */
  label: string;
}

function segment(
  b: OverlayBuilder,
  a: [number, number],
  c: [number, number],
  half: number,
  color: vec4
): void {
  const dx = c[0] - a[0];
  const dy = c[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-6)) return;
  const nx = (-dy / len) * half;
  const ny = (dx / len) * half;
  b.quad(
    [a[0] + nx, a[1] + ny],
    [c[0] + nx, c[1] + ny],
    [c[0] - nx, c[1] - ny],
    [a[0] - nx, a[1] - ny],
    color
  );
}

export function drawMark(
  b: OverlayBuilder,
  m: OverlayMetrics,
  placed: PlacedMark,
  color: vec4
): void {
  const half = (MARK_WIDTH_PX * m.scale) / 2;
  const pts = placed.points;
  const n = pts.length;
  const closed = placed.kind === 'lasso' && n >= 3;
  for (let i = 0; i + 1 < n; i += 1) segment(b, pts[i]!, pts[i + 1]!, half, color);
  if (closed) segment(b, pts[n - 1]!, pts[0]!, half, color);
  if (placed.kind === 'arrow') {
    drawArrowHead(b, m, pts, color);
  } else {
    // Square joints, so a bend in a stroke has no notch.
    for (const p of pts) b.rect(p[0] - half, p[1] - half, half * 2, half * 2, color);
  }
  if (placed.label === '') return;
  const at = markLabelAnchor(placed, m);
  if (at === null) return;
  // An arrow's label is the user's text, case kept; a lasso's is the folded `MM^2` chrome.
  b.labelWithHalo(placed.label, at[0], at[1], m.scale, color, 'center', placed.kind === 'arrow');
}

function drawArrowHead(
  b: OverlayBuilder,
  m: OverlayMetrics,
  pts: [number, number][],
  color: vec4
): void {
  const tail = pts[0];
  const head = pts[1];
  if (tail === undefined || head === undefined) return;
  const dx = head[0] - tail[0];
  const dy = head[1] - tail[1];
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-6)) return;
  const ux = dx / len;
  const uy = dy / len;
  const l = ARROW_HEAD_PX * m.scale;
  const bx = head[0] - ux * l;
  const by = head[1] - uy * l;
  const w = l / 2;
  b.quad(
    head,
    [bx - uy * w, by + ux * w],
    [bx + uy * w, by - ux * w],
    [bx + uy * w, by - ux * w],
    color
  );
}

/**
 * Where a mark's label goes — the lower-left anchor `labelWithHalo` takes with `'center'` — or
 * `null` for a mark that carries none. An arrow's sits off its tail on the side away from the head,
 * so the shaft never runs through it; a lasso's is centred on its vertices' mean.
 */
export function markLabelAnchor(placed: PlacedMark, m: OverlayMetrics): [number, number] | null {
  const pts = placed.points;
  const glyphH = GLYPH_H * m.scale;
  if (placed.kind === 'arrow') {
    const tail = pts[0];
    const head = pts[1];
    if (tail === undefined || head === undefined) return null;
    const gap = ARROW_LABEL_GAP_PX * m.scale;
    const y = head[1] >= tail[1] ? tail[1] - gap - glyphH : tail[1] + gap;
    // Whole pixels, so every glyph row lands on a pixel row.
    return [Math.round(tail[0]), Math.round(y)];
  }
  if (placed.kind === 'lasso' && pts.length >= 3) {
    let x = 0;
    let y = 0;
    for (const p of pts) {
      x += p[0];
      y += p[1];
    }
    return [Math.round(x / pts.length), Math.round(y / pts.length - glyphH / 2)];
  }
  return null;
}
