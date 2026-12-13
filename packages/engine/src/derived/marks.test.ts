/**
 * `derived/marks.ts` (2026-12-12) — a lasso's area and a stroke's decimation, checked against
 * closed forms: a rectangle's `w·h`, a triangle's `½·b·h`, a regular n-gon's `½·n·r²·sin(2π/n)`, and
 * a straight line that decimates to its two ends. The same square drawn in an oblique plane must
 * have the same area, which is what taking the shoelace in the plane's own coordinates buys.
 */

import { describe, expect, it } from 'vitest';
import {
  MAX_STROKE_POINTS,
  decimateStroke,
  formatMarkArea,
  formatMarkAreaHtml,
  polygonAreaMm2,
} from './marks';
import type { vec3 } from '../scene/types';

describe('polygonAreaMm2', () => {
  it('is w·h for an axial rectangle, whichever way round it was drawn', () => {
    const rect: vec3[] = [
      [0, 0, 7],
      [10, 0, 7],
      [10, 4, 7],
      [0, 4, 7],
    ];
    expect(polygonAreaMm2(rect, [0, 0, 1])).toBeCloseTo(40, 10);
    expect(polygonAreaMm2([...rect].reverse(), [0, 0, 1])).toBeCloseTo(40, 10);
    expect(polygonAreaMm2(rect, [0, 0, -1])).toBeCloseTo(40, 10);
  });

  it('is ½·b·h for a coronal triangle', () => {
    const tri: vec3[] = [
      [0, 3, 0],
      [6, 3, 0],
      [2, 3, 5],
    ];
    expect(polygonAreaMm2(tri, [0, 1, 0])).toBeCloseTo(15, 10);
  });

  it('is the same for a square in an oblique plane', () => {
    // A 5×5 square in the plane spanned by u = (1,1,0)/√2 and v = (0,0,1), offset off the origin.
    const s = Math.SQRT1_2;
    const at = (a: number, b: number): vec3 => [3 + a * s, -2 + a * s, 1 + b];
    const square = [at(0, 0), at(5, 0), at(5, 5), at(0, 5)];
    expect(polygonAreaMm2(square, [s, -s, 0])).toBeCloseTo(25, 9);
  });

  it('matches a regular n-gon closed form', () => {
    const n = 360;
    const r = 12;
    const ring: vec3[] = Array.from({ length: n }, (_, i) => [
      r * Math.cos((2 * Math.PI * i) / n),
      0,
      r * Math.sin((2 * Math.PI * i) / n),
    ]);
    expect(polygonAreaMm2(ring, [0, 1, 0])).toBeCloseTo(
      0.5 * n * r * r * Math.sin((2 * Math.PI) / n),
      8
    );
  });

  it('is 0 for fewer than three points or a collinear outline', () => {
    expect(
      polygonAreaMm2(
        [
          [0, 0, 0],
          [5, 0, 0],
        ],
        [0, 0, 1]
      )
    ).toBe(0);
    expect(
      polygonAreaMm2(
        [
          [0, 0, 0],
          [1, 0, 0],
          [2, 0, 0],
        ],
        [0, 0, 1]
      )
    ).toBe(0);
  });

  it('formats one decimal, in the font alphabet for the overlay and mm² for the panel', () => {
    const mark = {
      points: [
        [0, 0, 0],
        [3, 0, 0],
        [0, 4, 0],
      ] as vec3[],
      normal: [0, 0, 1] as vec3,
    };
    expect(formatMarkArea(mark)).toBe('6.0 MM^2');
    expect(formatMarkAreaHtml(mark)).toBe('6.0 mm²');
  });
});

describe('decimateStroke', () => {
  it('keeps only the ends of a straight line', () => {
    const line = Array.from({ length: 1000 }, (_, i) => [i * 0.5, i * 0.25] as [number, number]);
    expect(decimateStroke(line, 1)).toEqual([0, 999]);
  });

  it('keeps every dropped point within the tolerance of the kept outline', () => {
    const r = 200;
    const pts = Array.from(
      { length: 2000 },
      (_, i) => [r * Math.cos(i / 400), r * Math.sin(i / 400)] as [number, number]
    );
    const keep = decimateStroke(pts, 1);
    expect(keep[0]).toBe(0);
    expect(keep.at(-1)).toBe(pts.length - 1);
    expect(keep.length).toBeLessThan(60);
    // Every original point lies within 1 px of the segment between the kept points around it.
    for (let k = 0; k + 1 < keep.length; k += 1) {
      const a = pts[keep[k]!]!;
      const b = pts[keep[k + 1]!]!;
      for (let i = keep[k]! + 1; i < keep[k + 1]!; i += 1) {
        const p = pts[i]!;
        const cross = Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));
        expect(cross / Math.hypot(b[0] - a[0], b[1] - a[1])).toBeLessThanOrEqual(1 + 1e-9);
      }
    }
  });

  it('caps a dense scribble at a few hundred points', () => {
    const zigzag = Array.from(
      { length: 5000 },
      (_, i) => [i, i % 2 === 0 ? 0 : 50] as [number, number]
    );
    const keep = decimateStroke(zigzag, 1);
    expect(keep.length).toBeLessThanOrEqual(MAX_STROKE_POINTS);
    expect(keep[0]).toBe(0);
    expect(keep.at(-1)).toBe(4999);
  });

  it('is plain RDP re-run at each doubled tolerance until the cap holds', () => {
    // The textbook recursion, per tolerance: the oracle for the one-pass version.
    const rdp = (p: [number, number][], tol: number): number[] => {
      const keep = new Set([0, p.length - 1]);
      const go = (a: number, b: number): void => {
        let worst = -1;
        let at = -1;
        for (let i = a + 1; i < b; i += 1) {
          const [ax, ay] = p[a]!;
          const [bx, by] = p[b]!;
          const [px, py] = p[i]!;
          const l2 = (bx - ax) ** 2 + (by - ay) ** 2;
          const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / l2));
          const d = Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay)));
          if (d > worst) [worst, at] = [d, i];
        }
        if (at >= 0 && worst > tol) {
          keep.add(at);
          go(a, at);
          go(at, b);
        }
      };
      go(0, p.length - 1);
      return [...keep].sort((x, y) => x - y);
    };
    let seed = 7;
    const rand = (): number => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31) * 2 - 1;
    const walk: [number, number][] = [[0, 0]];
    for (let i = 1; i < 1500; i += 1) {
      const [x, y] = walk[i - 1]!;
      walk.push([x + 3 + rand(), y + 6 * rand()]);
    }
    for (const max of [400, 120, 40, 10]) {
      let tol = 1;
      while (rdp(walk, tol).length > max) tol *= 2;
      expect(decimateStroke(walk, 1, max), `max ${max}`).toEqual(rdp(walk, tol));
    }
  });

  it('returns short strokes whole', () => {
    expect(decimateStroke([[0, 0]], 1)).toEqual([0]);
    expect(
      decimateStroke(
        [
          [0, 0],
          [5, 5],
        ],
        1
      )
    ).toEqual([0, 1]);
  });
});
