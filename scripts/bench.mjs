/**
 * The synthetic benchmark suite: one command, one JSON summary, one regression check.
 *
 *   pnpm bench            # run, write <cargo target>/tetravox-bench.json, print the table
 *   pnpm bench --check    # … and exit 1 when a metric regressed past tolerance vs the baseline
 *   pnpm bench --update   # … and record this machine's entry in docs/benchmarks/synthetic-baseline.json
 *
 * Native rows are criterion medians of the `synth_*` groups (`cargo bench -p tvx-mesh-io -p tvx-geom
 * -p tvx-nifti -- synth_`); wasm rows are `scripts/bench-wasm-load.mjs` on two generated meshes,
 * median of three fresh processes. Inputs are generated in memory or in the OS temp dir (deleted
 * after), so no dataset is needed. Requires `pnpm wasm` first. `docs/BENCHMARKS.md` "Synthetic
 * suite" says what each row measures; `docs/TESTING.md` says when to run it.
 *
 * Baselines are keyed by machine: an absolute time means nothing on different hardware, which is
 * also why no CI job runs this.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const BASELINE = join(REPO_ROOT, 'docs/benchmarks/synthetic-baseline.json');

/**
 * A time regresses when it is more than 25 % slower **and** more than 0.5 ms slower. Medians of
 * back-to-back runs on the reference laptop moved by up to 11 % (2026-12-15) (thermal state, background
 * load); 25 % stays clear of that while catching the ≥ 1.5× steps a real regression makes. The
 * floor keeps sub-millisecond rows from failing on scheduler jitter. Bytes and ratios are
 * deterministic for one build, so 5 % only absorbs allocator-placement shifts between builds.
 */
export const TOLERANCE = { ms: { rel: 0.25, abs: 0.5 }, bytes: { rel: 0.05, abs: 0 } };

export const unitOf = (name) =>
  name.endsWith('_bytes') || name.endsWith('_ratio') ? 'bytes' : 'ms';

/**
 * Compares two `{ metric: number }` maps. A metric in the baseline but not in the run is a
 * failure — a renamed or dropped bench must not pass by vanishing. New metrics are reported only.
 */
export function compare(baseline, current, tol = TOLERANCE) {
  const regressions = [];
  const missing = [];
  const improved = [];
  const added = Object.keys(current).filter((k) => !(k in baseline));
  for (const [name, base] of Object.entries(baseline)) {
    if (!(name in current)) {
      missing.push(name);
      continue;
    }
    const cur = current[name];
    const t = tol[unitOf(name)];
    const delta = cur - base;
    const row = { name, base, cur, change: base === 0 ? 0 : delta / base };
    if (delta > base * t.rel && delta > t.abs) regressions.push(row);
    else if (-delta > base * t.rel && -delta > t.abs) improved.push(row);
  }
  const compared = Object.keys(baseline).length - missing.length;
  return {
    regressions,
    missing,
    improved,
    added,
    compared,
    ok: regressions.length === 0 && missing.length === 0 && compared > 0,
  };
}

export const machineKey = () =>
  `${cpus()[0]?.model ?? 'unknown cpu'} (${process.platform}-${process.arch})`;

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: REPO_ROOT, encoding: 'utf8', ...opts });
  if (r.status !== 0)
    throw new Error(`${cmd} ${args.join(' ')} exited ${r.status}\n${r.stderr ?? ''}`);
  return r.stdout;
}

function criterionMedians(targetDir) {
  const root = join(targetDir, 'criterion');
  const out = {};
  for (const group of readdirSync(root).filter((d) => d.startsWith('synth_'))) {
    for (const bench of readdirSync(join(root, group))) {
      const dir = join(root, group, bench, 'new');
      if (!existsSync(join(dir, 'estimates.json'))) continue;
      const id = JSON.parse(readFileSync(join(dir, 'benchmark.json'), 'utf8')).full_id;
      const est = JSON.parse(readFileSync(join(dir, 'estimates.json'), 'utf8'));
      out[`native/${id}_ms`] = est.median.point_estimate / 1e6;
    }
  }
  return out;
}

/** The two meshes the streaming decision is about: ernie.msh's shape, and a TDCS result's. */
const WASM_MESHES = [
  ['5m', '5000000', 'plain'],
  ['5m_fields', '5000000', 'fields'],
];
/** IO depends on the page cache, not on the code: recorded, never compared. */
const INFO_ONLY = ['disk_read_warm_ms', 'file_bytes'];

function wasmRows(tmp) {
  const metrics = {};
  const info = {};
  for (const [label, tets, fields] of WASM_MESHES) {
    const file = join(tmp, `synth_${label}.msh`);
    run(
      'cargo',
      [
        'run',
        '--release',
        '-q',
        '-p',
        'tvx-mesh-io',
        '--example',
        'synth_msh',
        '--',
        tets,
        '22',
        fields,
        file,
      ],
      {
        stdio: ['ignore', 'pipe', 'inherit'],
      }
    );
    const runs = [0, 1, 2].map(() =>
      JSON.parse(run(process.execPath, [join(REPO_ROOT, 'scripts/bench-wasm-load.mjs'), file]))
    );
    for (const key of Object.keys(runs[0])) {
      const value = median(runs.map((r) => r[key]));
      (INFO_ONLY.includes(key) ? info : metrics)[`wasm/${label}/${key}`] = value;
    }
    rmSync(file);
  }
  return { metrics, info };
}

export function main(argv = process.argv.slice(2), log = console) {
  const check = argv.includes('--check');
  const update = argv.includes('--update');
  if (!existsSync(join(REPO_ROOT, 'packages/wasm/pkg/tvx_wasm_bg.wasm'))) {
    log.error('bench: packages/wasm/pkg is missing; run `pnpm wasm` first');
    return 2;
  }
  const targetDir = JSON.parse(
    run('cargo', ['metadata', '--format-version', '1', '--no-deps'])
  ).target_directory;
  // Stale groups from an older run would otherwise be read back as this run's numbers.
  for (const d of existsSync(join(targetDir, 'criterion'))
    ? readdirSync(join(targetDir, 'criterion'))
    : []) {
    if (d.startsWith('synth_')) rmSync(join(targetDir, 'criterion', d), { recursive: true });
  }
  run(
    'cargo',
    ['bench', '-p', 'tvx-mesh-io', '-p', 'tvx-geom', '-p', 'tvx-nifti', '--', 'synth_'],
    {
      stdio: ['ignore', 'inherit', 'inherit'],
    }
  );
  const tmp = mkdtempSync(join(tmpdir(), 'tvx-bench-'));
  let wasm;
  try {
    wasm = wasmRows(tmp);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const metrics = { ...criterionMedians(targetDir), ...wasm.metrics };
  const summary = {
    machine: machineKey(),
    date: new Date().toISOString().slice(0, 10),
    commit: run('git', ['rev-parse', '--short', 'HEAD']).trim(),
    rustc: run('rustc', ['--version']).trim(),
    node: process.version,
    metrics,
    info: wasm.info,
  };
  const outPath = join(targetDir, 'tetravox-bench.json');
  writeFileSync(outPath, `${JSON.stringify(summary, null, 1)}\n`);
  for (const [k, v] of Object.entries({ ...metrics, ...wasm.info }))
    log.log(`${k.padEnd(52)} ${v.toFixed(unitOf(k) === 'ms' ? 2 : 3)}`);
  log.log(`bench: wrote ${outPath}`);

  const baselines = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {};
  if (update) {
    baselines[summary.machine] = summary;
    writeFileSync(BASELINE, `${JSON.stringify(baselines, null, 1)}\n`);
    log.log(`bench: recorded ${summary.machine} in ${BASELINE}`);
  }
  if (!check) return 0;
  const base = baselines[summary.machine];
  if (base === undefined) {
    log.error(`bench: no baseline for ${summary.machine}; record one with --update`);
    return 2;
  }
  const r = compare(base.metrics, metrics);
  const pct = (x) => `${x.change >= 0 ? '+' : ''}${(x.change * 100).toFixed(0)} %`;
  for (const x of r.improved)
    log.log(
      `bench: faster ${x.name} ${x.base.toFixed(2)} → ${x.cur.toFixed(2)} (${pct(x)}); --update to keep it`
    );
  for (const n of r.added) log.log(`bench: new metric ${n} (not in the baseline)`);
  for (const n of r.missing) log.error(`bench: ${n} is in the baseline but was not measured`);
  for (const x of r.regressions)
    log.error(`bench: REGRESSED ${x.name} ${x.base.toFixed(2)} → ${x.cur.toFixed(2)} (${pct(x)})`);
  if (r.ok)
    log.log(
      `bench: ${r.compared} metrics within tolerance of the ${base.date} baseline (${base.commit})`
    );
  else if (r.compared === 0) log.error('bench: nothing to compare');
  return r.ok ? 0 : 1;
}

// `node scripts/bench.mjs` runs it; an `import` of this file does not.
if (process.argv[1] !== undefined && basename(process.argv[1]) === 'bench.mjs') {
  process.exitCode = main();
}
