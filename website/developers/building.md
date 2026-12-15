---
title: Build from source
---

# Build from source

From a clone to a running app and a passing test. To use Tetravox you do not need any of this:
[Install](/install) has the builds. When it runs, [Contributing](/developers/contributing) says how a
change gets in.

## What you need

- **Rust** through `rustup`. `rust-toolchain.toml` pins the version and brings the
  `wasm32-unknown-unknown` target, `rustfmt` and `clippy` with it.
- **wasm-pack** 0.15.0: `cargo install wasm-pack --version 0.15.0 --locked`. `scripts/build-wasm.sh`
  stops with that same line if it is missing.
- **Node 22 or later** and **pnpm**. The pnpm version is `packageManager` in `package.json`;
  `corepack enable` picks it up.
- macOS or Linux. Windows builds come from CI; developing on Windows is untested.

## Get it running

```sh
git clone git@github.com:idossha/tetravox.git
cd tetravox
pnpm install
pnpm exec electron --version   # downloads Electron's ~100 MB binary on a cold machine
pnpm wasm                      # builds crates/tvx-wasm into packages/wasm/pkg
pnpm dev                       # the app, with hot reload
```

`pnpm wasm` comes before everything else that touches TypeScript: the packages import the bindings it
generates, and `tsc` against a missing `packages/wasm/pkg` fails with errors that do not say why. Run
it again after changing anything under `crates/`.

On Linux, add `--no-sandbox` to the `electron --version` line: the sandbox helper in the npm package is
not installed setuid root, and Chromium refuses to start without it.

## Run the tests

```sh
pnpm test                       # cargo test --workspace, then pnpm wasm, then every vitest project
pnpm exec vitest run --project engine        # one package: protocol, wasm, engine or app
pnpm exec vitest run packages/engine/src/color/colormaps.test.ts   # one file
cargo test -p tvx-nifti         # one crate
```

The end-to-end suites drive a hidden browser and a hidden Electron; neither puts a window on your
screen. They need one more download first:

```sh
pnpm exec playwright install chromium   # the Chromium version Playwright pins
pnpm --filter @tetravox/engine run e2e  # pixel assertions and goldens
pnpm --filter @tetravox/app run e2e     # the app itself, in Electron
```

Tests that read real datasets skip, and say so, unless an environment variable points at the data;
everything else runs on the small synthetic files in `testdata/`. [Testing](/developers/testing) is the
full manual: every suite, the variables, and how golden images are made.

## Check before you push

```sh
pnpm lint          # eslint and prettier
pnpm typecheck
pnpm test
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all --check
```

Prettier does not format `docs/`, on purpose: a reflowed contract would make every diff unreadable.

## Build an installer

```sh
pnpm package
```

This builds this platform's artefacts into `packages/app/release/`, unsigned unless a signing
certificate is configured. Linux artefacts can be built on any machine with Docker through
`scripts/package-linux.sh`. [Releasing](/developers/releasing) covers signing, the other platforms and
how a version is published.
