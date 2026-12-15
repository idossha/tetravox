/**
 * `scripts/bench.mjs`'s comparison logic, driven red (`node --test scripts/bench.test.mjs`).
 *
 * A regression check nobody has seen fail is one nobody can trust: each rule — a planted slowdown,
 * a planted heap growth, a vanished metric, an empty baseline — is a fixture that must fail, beside
 * the noise it must forgive. Fixture numbers are invented; only their ratios to `TOLERANCE` matter.
 */

import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BASELINE, TOLERANCE, compare, unitOf } from './bench.mjs';

const base = {
  'native/synth_geom/plane_cut_axial_ms': 10,
  'native/synth_geom/locate_point_x1000_ms': 0.2,
  'wasm/5m/heap_after_load_bytes': 600e6,
};

test('a run equal to the baseline passes', () => {
  const r = compare(base, { ...base });
  ok(r.ok);
  strictEqual(r.compared, 3);
});

test('noise inside the tolerance passes', () => {
  const r = compare(base, {
    ...base,
    'native/synth_geom/plane_cut_axial_ms': 10 * (1 + TOLERANCE.ms.rel * 0.9),
  });
  ok(r.ok);
});

test('a planted slowdown fails and names the metric', () => {
  const r = compare(base, { ...base, 'native/synth_geom/plane_cut_axial_ms': 15 });
  ok(!r.ok);
  deepStrictEqual(
    r.regressions.map((x) => x.name),
    ['native/synth_geom/plane_cut_axial_ms']
  );
});

test('a sub-millisecond row doubling under the absolute floor passes', () => {
  ok(compare(base, { ...base, 'native/synth_geom/locate_point_x1000_ms': 0.4 }).ok);
});

test('a planted heap growth fails at the bytes tolerance, not the time one', () => {
  strictEqual(unitOf('wasm/5m/heap_after_load_bytes'), 'bytes');
  strictEqual(unitOf('wasm/5m/heap_per_file_ratio'), 'bytes');
  const r = compare(base, { ...base, 'wasm/5m/heap_after_load_bytes': 600e6 * 1.1 });
  ok(!r.ok);
  strictEqual(r.regressions[0].name, 'wasm/5m/heap_after_load_bytes');
});

test('a metric that vanished from the run fails', () => {
  const { 'native/synth_geom/plane_cut_axial_ms': _, ...rest } = base;
  const r = compare(base, rest);
  ok(!r.ok);
  deepStrictEqual(r.missing, ['native/synth_geom/plane_cut_axial_ms']);
});

test('a faster run passes and is reported; a new metric is reported, not failed', () => {
  const r = compare(base, {
    ...base,
    'native/synth_geom/plane_cut_axial_ms': 5,
    'native/new_ms': 1,
  });
  ok(r.ok);
  strictEqual(r.improved.length, 1);
  deepStrictEqual(r.added, ['native/new_ms']);
});

test('an empty baseline is a failure, never a vacuous pass', () => {
  ok(!compare({}, { ...base }).ok);
});

test('the committed baseline has at least one machine with metrics to compare', () => {
  const baselines = JSON.parse(readFileSync(BASELINE, 'utf8'));
  const machines = Object.values(baselines);
  ok(machines.length > 0);
  for (const m of machines) ok(Object.keys(m.metrics).length > 0, `${m.machine} has no metrics`);
});
