/**
 * The mesh load path **in wasm**, on V8, for one file — the half of `scripts/bench.mjs` that decides
 * whether streaming `.msh` parsing is worth building (`docs/BENCHMARKS.md` "Synthetic suite").
 *
 *   node scripts/bench-wasm-load.mjs <mesh.msh>     # prints one JSON object
 *
 * One load per process: linear memory never shrinks, so a second load in the same instance would
 * report the first one's heap. `load_mesh`'s own progress callbacks split it into
 * pre-parse (bytes copied into linear memory, its growth, the fingerprint), parse (`read_msh`) and
 * prep (everything after the parse: orient, Morton, blocks, the handle). Requires `pnpm wasm` first.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import init, * as tvx from '../packages/wasm/pkg/tvx_wasm.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const file = process.argv[2];
if (file === undefined) {
  console.error('usage: node scripts/bench-wasm-load.mjs <mesh.msh>');
  process.exit(2);
}
const wasm = await init({
  module_or_path: readFileSync(`${REPO}packages/wasm/pkg/tvx_wasm_bg.wasm`),
});

let t = performance.now();
const bytes = new Uint8Array(readFileSync(file));
const diskReadMs = performance.now() - t;

let parseStart = null;
let parseEnd = null;
const loadStart = performance.now();
const out = tvx.load_mesh(bytes, 'auto', undefined, undefined, (phase, done, total) => {
  if (phase !== 'parse') return;
  const now = performance.now();
  parseStart ??= now;
  if (done === total) parseEnd = now;
});
const loadEnd = performance.now();
const heapAfterLoad = tvx.wasm_heap_bytes();
const { handle, bounds } = out.meta;

t = performance.now();
tvx.mesh_surface(handle, undefined, 'indexed', () => {});
const surfaceMs = performance.now() - t;

const c = [0, 1, 2].map((k) => (bounds.min[k] + bounds.max[k]) / 2);
const k = 1 / Math.sqrt(3);
const planes = {
  axial: new Float32Array([0, 0, 1, -c[2]]),
  oblique: new Float32Array([k, k, k, -(c[0] + c[1] + c[2]) * k]),
};
const cutMs = {};
for (const [name, plane] of Object.entries(planes)) {
  const times = [];
  for (let i = 0; i < 9; i += 1) {
    const s = performance.now();
    tvx.mesh_cut(handle, plane, undefined, undefined);
    times.push(performance.now() - s);
  }
  cutMs[name] = median(times);
}
const heapPeak = tvx.wasm_heap_bytes();

// The copy alone, into memory the load already grew: what a streaming reader would overlap. Median
// of 5 — one 10 ms memcpy is at the scheduler's mercy.
const ptr = wasm.__wbindgen_malloc(bytes.length, 1);
const copies = [];
for (let i = 0; i < 5; i += 1) {
  t = performance.now();
  new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
  copies.push(performance.now() - t);
}
const copyInMs = median(copies);
wasm.__wbindgen_free(ptr, bytes.length, 1);

console.log(
  JSON.stringify({
    file_bytes: bytes.length,
    disk_read_warm_ms: diskReadMs,
    copy_in_ms: copyInMs,
    load_mesh_ms: loadEnd - loadStart,
    pre_parse_ms: parseStart - loadStart,
    parse_ms: parseEnd - parseStart,
    prep_ms: loadEnd - parseEnd,
    mesh_surface_ms: surfaceMs,
    mesh_cut_axial_ms: cutMs.axial,
    mesh_cut_oblique_ms: cutMs.oblique,
    heap_after_load_bytes: heapAfterLoad,
    heap_peak_bytes: heapPeak,
    heap_per_file_ratio: heapAfterLoad / bytes.length,
  })
);
