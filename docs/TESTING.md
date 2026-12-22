---
layout: page
title: Testing
permalink: /TESTING.html
nav_order: 6
---

# Testing Tetravox

The contract is `docs/ARCHITECTURE.md` §11 (rendering verification) and §12 (CI). This is the operator's
manual for both.

Rule 0, from §11: **an agent cannot judge a PNG; it can judge a number.** Every rendering feature ships an
*analytic* pixel assertion — expected RGBA computed from first principles on a synthetic fixture — **plus** a
golden PNG for regression. Never "verify" a rendering change by looking at a picture and declaring it fine.

## 1. Running it

| Command | What it does |
|---|---|
| `pnpm install` | workspace install; both lockfiles are frozen (§12.3) |
| `pnpm wasm` | builds `crates/tvx-wasm` → `packages/wasm/pkg`. **Prerequisite of build / test / typecheck** |
| `cargo test --workspace` | Rust unit + real-data tests (235 today) |
| `cargo clippy --workspace --all-targets -- -D warnings` · `cargo fmt --all --check` | Rust lint |
| `pnpm test` | `cargo test --workspace` + `pnpm wasm` + `vitest run` (1,128 vitest tests over 78 files) |
| `pnpm exec vitest run --project engine` | one vitest project (`protocol`, `wasm`, `engine`) |
| `pnpm typecheck` · `pnpm lint` | `tsc --noEmit` per package · `eslint .` + `prettier --check .` |
| `pnpm e2e` | every package's Playwright suite |
| `pnpm --filter @tetravox/engine run e2e` | the engine suite — **two projects**: `chromium-swiftshader` (everything, goldens included) and `chromium-angle` (`@angle` only, on the real GPU) |
| `pnpm --filter @tetravox/app run e2e` | the Playwright-Electron suite — **two projects**: `dev` and `packaged` |
| `scripts/e2e-quiet-check.sh` | runs `pnpm e2e` and proves it took neither the screen nor the focus (§2.2) |
| `node --test scripts/sync-module-docs.test.mjs` · `node scripts/sync-module-docs.mjs --check` | the module-docs generator's own fixtures, then the check that `docs/AUTOMATION.md` §2.7 still matches the manifests (the `docs-guard` job) |
| `python -m unittest discover -s python/tests` | the Python client's document tests — standard library only, no install (the `python` job) |
| `pnpm bundle` | the engine as one ES module in `packages/engine/dist/`, for the maintainer's website (`docs/ARCHITECTURE.md` §1). Needs `pnpm wasm`. `packages/engine/test/e2e/bundle.spec.ts` builds its own copy and loads it |
| `pnpm bench` · `pnpm bench --check` · `pnpm bench --update` | the synthetic benchmark suite (`docs/BENCHMARKS.md` "Synthetic suite"); `--check` fails on a regression against this machine's baseline, `--update` records it. Needs `pnpm wasm`; ~10 min; **not in CI** |
| `node --test scripts/bench.test.mjs` | the regression check's own rules, driven red with planted slowdowns |

Prettier does **not** format `docs/` — keep it that way; a reflowed contract makes every diff unreadable.

Before the first `pnpm e2e` on a cold machine:

```sh
pnpm exec electron --version            # electron ≥ 42 downloads its ~100 MB binary on first LAUNCH (§12.2)
pnpm exec playwright install chromium   # the version-pinned Chromium
```

Real-data tests are gated on an environment variable and **skip, never fail, when it is unset**. CI leaves
both unset on purpose and asserts so. Locally:

```sh
export TETRAVOX_TESTDATA=/path/to/derivatives/SimNIBS/sub-ernie
export TETRAVOX_SEEG_TESTDATA=/path/to/derivatives/seegprep/sub-P076   # §13's contact editor
export TETRAVOX_ROI_OVERLAY=/path/to/<analysis>/roi_overlay.msh           # a TI-Toolbox ROI overlay (optional)
```

`TETRAVOX_ROI_OVERLAY` points `surface-contours-scalar-real.spec.ts` at any TI-Toolbox analysis's
`roi_overlay.msh` (its `.msh.opt` and `scene.tetravox.json` must sit beside it); without it the spec looks
under `TETRAVOX_TESTDATA/Simulations/L_Insula/Analyses/Mesh/cortical_lh.insula_DK40/` and skips when that is
absent. The test server's allow-list is rebuilt from the environment at start, so restart a reused Vite
(`reuseExistingServer`) after changing it.

`TETRAVOX_SEEG_TESTDATA` is a **subject directory inside a `seegprep` derivative tree** —
`<dir>/ct/sub-<id>_acq-bone_space-T1w_ct.nii.gz` and `<dir>/ieeg/sub-<id>_space-T1w_electrodes.tsv`. There is
no such subject on the development machine, so `modules/seeg-realdata.test.ts` asserts **properties, not
numbers**: a real table's contact count, columns and coordinates belong to the site that produced it, and a
test pinning those could only ever be run by whoever generated them. Its synthetic half —
`modules/seeg-fixtures.test.ts` — is where the numbers live, and they come from numpy
(`scripts/gen-fixtures.py`, the `seeg` block).

### Tractograms

`crates/tvx-tract/tests/fixtures.rs` holds the parsers to nibabel and to zipfile + numpy reading
`testdata/tract_*` back. `packages/engine/test/e2e/tracts.spec.ts` is §7.4.1's analytic pixels, and
`packages/app/e2e/tracts.spec.ts` the app's open paths and scene. `crates/tvx-tract/tests/scan.rs` holds §6.3.1's scan to a full load byte for byte and to numpy's totals (`scripts/refvalues/tract_refvalues.py`), and `packages/wasm/e2e/scan.spec.ts` runs it through the real worker and prints its wall time and heap on the real file. Set `TETRAVOX_TRACT_TESTDATA=<Dataset 000>` for the crate's real-data test, a
separate variable because this data is not under `TETRAVOX_TESTDATA`. Two more checks need the real data and are run by
hand, read-only:

```sh
python3 scripts/reference/tract_reference.py --data <Dataset 000> --out <scratch>   # sampler vs scipy, TRK, TRX dpv
TETRAVOX_TRACT_DATA=<Dataset 000> TETRAVOX_TRACT_SCREENS=<dir> \
  pnpm --filter @tetravox/app exec playwright test --project=dev tracts-screens           # captures, timings-*.json
```

### Benchmarks

`pnpm bench` needs no dataset: the inputs — a 1 M and a 5 M-tet head mesh (Gmsh 2.2 and 4.1 binary, with and
without SimNIBS-style fields), a T1-shaped float32 volume and a 512×512×416 uint16 label volume — are generated
in memory by `crates/tvx-mesh-io/benches/synth/` (a mesh for the wasm half goes to the OS temp dir and is
deleted). It writes `<cargo target>/tetravox-bench.json`. Run `pnpm bench --check` before merging anything that
touches a parser, `tvx-geom` or the load path, on an idle, plugged-in machine; a red row names the metric and
its change. A deliberate speed-up or slow-down is recorded with `pnpm bench --update`, which rewrites only this
machine's entry in `docs/benchmarks/synthetic-baseline.json` — commit it with the change that moved it. A
machine with no entry exits 2 and asks for `--update`. The tolerance and why it is what it is are in
`scripts/bench.mjs` (`TOLERANCE`). CI does not run it: a hosted runner's absolute times are not comparable to
any baseline.

### Where each kind of test lives

```
crates/*/src/**, crates/*/tests/**    #[test] — synthetic + TETRAVOX_TESTDATA-gated real data
packages/*/src/**/*.test.ts           vitest, unit
packages/engine/test/unit/*.test.ts   vitest, unit (engine logic with no GL)
packages/engine/test/e2e/*.spec.ts    Playwright — analytic pixels and goldens
packages/engine/test/pages/*          the pages those specs drive (HTML + a small TS bundle each)
packages/engine/test/helpers/*        expectPixel / expectGolden
packages/engine/test/golden/<class>/  the goldens, one directory per renderer class
packages/app/e2e/*.spec.ts            Playwright-Electron
scripts/reference/                    the Python reference renderer and its 117 self-tests
```

`*.test.ts` is vitest; `*.spec.ts` is Playwright. Nothing collects both.

### Testing something that persists

`e2e/fixtures.ts` gives every launch a **fresh** `--user-data-dir`, so two runs cannot collide over the
single-instance lock — which also means `settings.json` and every other per-profile artefact is thrown away
between launches. Anything that has to survive a relaunch is tested by launching twice against **one**
directory:

```ts
const profile = mkdtempSync(join(tmpdir(), 'tetravox-e2e-theme-'));
const first = await launchApp(target, { userDataDir: profile });   // set it, wait for main, close
const second = await launchApp(target, { userDataDir: profile });  // assert it came back
```

The two launches must not overlap: the second would find the lock held and quit. `e2e/theme.spec.ts` is the
worked example.

### Extension tests (§13.4)

The extension surface is tested at three levels, and the split is not a matter of taste:

| Level | Where | What it can assert |
|---|---|---|
| Manifests and keys | `renderer/src/modules/modules.test.ts` | Every manifest in `MANIFESTS`, without naming one: ids, semver, `hostApi`, the `docs` heading, §13.5 pool membership, and every pool key probed through the **live `resolveKey`** so an extension key that shadowed a §7.5 binding fails here. It also reads `src/modules/**` and `renderer/src/modules/<id>/**` off disk and fails an import the wall forbids — a lint rule can be disabled inline, a test cannot. |
| The host | `renderer/src/modules/hostImpl.test.ts` | `NoGlEngine` + `createUiStore` + `ShellController.attach()` (the `panels.test.ts` idiom): activation, commands, the status cell, the dirty flag, the scene block's round trip through a saved file, the confirm dialog and the discard guard. **State and calls, never pixels.** |
| The window | `packages/app/e2e/modules.spec.ts` | Everything §13.3 says about *layout*: the slot's height cap, the toolbar's height unchanged after an activation at 1440×900, the status cell left of the dataset cells, the aside in flow at 960 px, the rendered confirm dialog. vitest runs under `environment: 'node'`, so none of this can be asserted anywhere else. |
| An extension end to end | `renderer/src/modules/seeg.test.ts`, `seeg-fixtures.test.ts`, `packages/app/e2e/module-seeg.spec.ts` | The three levels again, for the first *product* extension. The harness drives every command through the controller against `NoGlEngine`; the fixtures replay numpy's own answers for the line fit, the re-fit, the tip rule, the snap and the float formatting; the e2e opens a real `seegprep` tree in a temp directory and reads the table, its `.bak` and its `_editlog.json` back off disk. |
| A **downloadable** extension | `main/module-store.test.ts`, `renderer/src/modules/installed.test.ts`, `packages/app/e2e/extensions.spec.ts`, `packages/app/e2e/csp.spec.ts`, `scripts/check-module-loader.mjs` | §13.8. Main's store (download, hash, consent, serve, revoke) and the renderer's loader are unit-tested; the e2e drives the whole round trip through a real Electron; the CSP spec proves the `script-src` grant from both sides; the loader guard reads the **built chunk**. See below. |

### Downloadable extensions (§13.8)

The seams, all of them environment variables, so nothing here touches a real `~/.tetravox` or the network:

| Variable | What it redirects |
|---|---|
| `TETRAVOX_MODULE_DIR` | where extensions are installed (default `<TETRAVOX_HOME>/modules`) |
| `TETRAVOX_EXT_INDEX` | the catalogue JSON, instead of the shipped `src/shared/extensions-index.json` |
| `TETRAVOX_HOME` | `configHome()`, so `settings.json` — and with it the **consent record** — is a temp file |

`e2e/fixtures/tetravox.fixture/` is a checked-in **emitted extension bundle**: zero imports, the SDK shim
inlined, reading the host's React and the contacts kit off `globalThis.__tetravoxModuleSdk`. It is what an
extension repository's `rollup -c` produces, checked in so the suite is hermetic — no network, no release
asset, no dependency on a repository staying reachable — and
`extensions.spec.ts` runs the same five-line "no imports at all" check on it that
`scripts/module-sdk/README.md` tells an extension repository to run in its own CI.
`e2e/fixtures/tetravox.future/` is a manifest alone, at `hostApi: 2`, for the greyed-card case.

`extensions.spec.ts` stages that bundle as a **release store** — each asset named by its own sha256, the
`scripts/sample-data/publish.sh` layout — and installs it over a `file://` URL, so the download path runs for
real with no server. Then: catalogue → install → consent sheet with the derived permissions → enable →
the switcher row → the extension's own panel → disable → remove, with a `fetch('tetravox://module/…')` before
and after each consent change, because *consent gates execution* is the claim and a 404 is how it is visible.

Two claims live in `csp.spec.ts` instead, because a policy can only be proved from inside the page it governs
and **the dev server carries no CSP**:

```sh
pnpm --filter @tetravox/app run e2e                            # dev: everything above
pnpm package && TETRAVOX_REQUIRE_PACKAGED=1 \
  pnpm --filter @tetravox/app run e2e:packaged                 # the shipped bundle
```

The packaged leg is the gate for the `script-src 'self' 'wasm-unsafe-eval' tetravox://module` **host source**:
it enables a pre-seeded fixture through the preload bridge and then `import()`s its URL, asserting **both**
that no `securitypolicyviolation` fired *and* that `activate` came back a function. "It loaded" and "the policy
let it" are different facts, and only the pair is the claim.

`scripts/check-module-loader.mjs` is the third kind of test, and the only one that can catch its failure: the
loader's variable dynamic import is rewritten by Vite into an **empty** glob helper if the `@vite-ignore`
comment is ever lost, with no build warning and no failing unit test. It reads
`packages/app/out/renderer/assets/*.js`:

```sh
pnpm --filter @tetravox/app run build && node scripts/check-module-loader.mjs
node --test scripts/check-module-loader.test.mjs   # its own fixtures, driven red
```

The fixture extension is the subject throughout, driven with `?modules=hello` — the same seam `?engine=mock`
uses. It is compiled into every build and listed only behind that parameter, because `pnpm e2e` drives the
production bundle: a fixture excluded from it would prove nothing about the bundle users get.

The **docs guard** has its own fixtures and does not run under vitest:

```sh
node --test scripts/check-frozen-docs.test.mjs   # its own rules, driven red
node scripts/check-frozen-docs.mjs --base origin/main
node --test scripts/sync-module-docs.test.mjs    # the generator's own fixtures, same idiom
node scripts/sync-module-docs.mjs --check        # §2.7 still says what the manifests say
node --test scripts/check-module-loader.test.mjs # §13.8's loader guard, driven red
node --test scripts/electron-builder.test.mjs    # no certificate reaches a Windows build (RELEASING §5)
```

CI runs all of these in the `docs-guard` job — the *self-tests* of the loader guard included, because they
need neither an install nor a toolchain; the loader guard's real run needs a build and is a step of `test`,
right after `pnpm e2e`, which is what builds `out/`. `docs-guard` checks out with `fetch-depth: 0` because
rule one is a merge-base diff. Locally, without `--base`, the script says it has nothing to diff and checks only the rule
that needs no diff — a guard that failed when it could not do half its job would be switched off within a
week. The middle two are §13.6's half of the same idea: §2.7 is *generated* from the manifests
(`node scripts/sync-module-docs.mjs` rewrites it), so a table that drifted would promise a user a job the
validator refuses.

The Python client's tests are the `python` job and need nothing installed — the client is standard library
only:

```sh
python -m unittest discover -s python/tests
```

### The test page server

`packages/engine/playwright.config.ts` starts Vite over `packages/engine` as the root, so a page can import
engine source with a plain relative path. Pages are at `http://127.0.0.1:<port>/test/pages/<name>.html`.
The port is **5199 plus a hash of the checkout's own path**, not 5199 flat: `reuseExistingServer: !CI` is
what makes a second local run fast, and on a fixed port it also reuses a Vite belonging to a *different
clone* — which once served one clean-clone gate run another tree's pages. Two clones get two ports; one clone
gets the same port every time. `TETRAVOX_TEST_PORT` overrides.

To poke at a page by hand:

```sh
pnpm --filter @tetravox/app exec vite --config "$PWD/packages/engine/test/vite.config.ts"
open http://127.0.0.1:5199/test/pages/triangle.html
```

`--filter @tetravox/app` is not a typo: `vite` is a devDependency of `packages/app` only and the lockfile is
frozen, so the engine harness borrows that binary rather than adding an importer edge.

### The website's checks

The site runs the app's engine in the page, so it can break in ways VitePress's dead-link check never
sees: a style that hides everything with no console error, a picture path without the base that works
in dev and 404s once published, a large clip downloaded on first view. `website/tests/` checks the
**built** site, served under the published base by `website/tests/serve.mjs`, which answers like
GitHub Pages (404 outside the base, `x` → `x.html`, Range requests, the host's MIME types and caching time).

```sh
pnpm wasm
TETRAVOX_DOCS_BASE=/tetravox/ pnpm --filter @tetravox/website build   # the generators too, not vitepress alone
pnpm --filter @tetravox/website check
```

It is not called `e2e` on purpose: `pnpm e2e` runs every package's `e2e`, and the app's contributors
should not need a built site. `TETRAVOX_SITE_DIST` points the checks at another build (a scratch copy you
broke on purpose, say); `TETRAVOX_SITE_PORT` moves the server off 4176.

| File | What it proves |
|---|---|
| `pages.spec.ts` | every built page (enumerated from the build, and none of them test output), dark and light: loads with no uncaught error, console error, hydration warning or failed request; a visible, uncovered `h1` and its text; no sideways scroll at 1440, 768 and 390 px; every picture in or near the view decodes, has alt text and a width and height |
| `layout-shift.spec.ts` | a first visit to every page shifts less than 0.1 at 390 and 1280 px |
| `links.spec.ts` | neither sidebar links the other audience's pages; every sidebar link is a page; every link inside the site, also one written with the published address, lands on a page and a heading that exist; the forwarders, and old anchors into the contract and the scripting page, land on the section that now holds them |
| `live.spec.ts` | the home page's live scenes, by numbers read from the drawing buffer: the hero draws a framed brain on the page colour; raising the threshold by keyboard only hides field and the cm² falls; the colour bar is the engine's `sampleColormap` from `lo` to `hi`; every scene draws by mouse and keyboard and leaving the page frees its WebGL contexts; the first click in the atlas and field scenes names what is under it; a click in a slice moves the crosshair there, and the mouse passing over it changes nothing; the linked views draw atlas, field and tracts at one point, with the region, the V/m and the fibre count that `build.py` read there, and a switch neither covers the slices nor moves the page; after a drag that outruns the worker the fibres drawn are those where it ended; every slice carries its NEU/RAD mark |
| `fallbacks.spec.ts` | without WebGL2 the posters and text stay, the linked views say why, and their switch still changes the picture; with reduced motion nothing moves and the clip is never asked to play; without JavaScript the text, links and downloads are in the HTML; every root-relative `src`, `href` and `poster` in the HTML is under the base and names a built file |
| `phone.spec.ts` | at 390 x 844 with touch: the scene waits for its button, whose MB figure is within 10 % of the bytes the server then sends; a first tap names a region; a finger scroll that starts on the scene moves the page and not the answer; the slider over the still picture starts the scene at its value, and the linked views start in the layer chosen over theirs, at the cost their button says; the answer and the "Turn the model" button do not overlap |
| `downloads.spec.ts` | the download button keeps the Releases page when GitHub's API refuses (403) or cannot be reached |
| `weight.spec.ts` | first view, counted by the server so workers count too: nothing beyond Chromium's lazy-loading reach is fetched, no clip; the home page under 4.0 MB with its scene running (3.55 MB measured) and under 1.0 MB, without the engine, where the scene waits for a press (0.75 MB); a guide page under 1.6 MB without the engine (0.86 to 1.40 MB); all measured 2026-12-15. A layer of the linked views is fetched when its button is pressed, once |
| `private.spec.ts` | no home-folder path, account name or machine name in the built HTML, JS, CSS or JSON |

Two legs, both headless: `software` forces SwiftShader (what CI has) and runs everything; `gpu` runs
`live`, `phone`, `fallbacks` and `weight` on this machine's graphics card and fails if it lands on a software
renderer. Like the engine's `chromium-angle` it is not registered on Linux (`TETRAVOX_ANGLE_LEG=1` turns
it on). On a software renderer a scene waits for its "Turn it in 3D" button, so CI checks that path and
only the `gpu` leg sees a scene start by itself, and the entrance that reduced motion must stop. Nothing
waits on a frame rate: a reading is taken when two in a row agree. Measured on an M2 Max, 2026-12-15: 1 min 50 s for
`software`, 13 s for `gpu`, 1 min 40 s together. CI runs it in `.github/workflows/deploy-docs.yml` between the build and the upload, so a site that
fails it is never published; the Playwright report is uploaded when it fails.

## 2. Headless Chromium, SwiftShader, and the two renderer legs

§11 requires goldens to be captured under headless Chromium/SwiftShader with `@playwright/test` pinned to an
**exact** version, because that version pins the Chromium build and therefore the SwiftShader build. Do not
widen it to a range.

**Which launch flag matters.** Chromium M137 removed the *automatic* SwiftShader WebGL fallback, so on a
GPU-less runner `getContext('webgl2')` can return `null`.

* **`--enable-unsafe-swiftshader` *permits* the fallback.** It does not choose a renderer, so a machine with
  a working GPU still gets ANGLE/Metal. This is what §11 mandates and what `playwright.config.ts` passes.
* `--use-gl=angle --use-angle=swiftshader` *selects* the backend. It works, but it forces software
  **everywhere**, which would erase the ANGLE/Metal half of §11's two-renderer strategy. Rejected for that,
  not because it fails.

The remaining args exist to make the image a function of the scene only: `--force-device-scale-factor=1`,
`--disable-lcd-text`, `--font-render-hinting=none`, `--hide-scrollbars`.

**The two legs, and why there are two:**

| Project | Renderer | Runs | `caps.norm16` |
|---|---|---|---|
| `chromium-swiftshader` | `ANGLE (Google, Vulkan … SwiftShader …)` | everything, goldens included | false ⇒ the R16 test **skips with its reason** |
| `chromium-angle` | the platform GPU, e.g. `ANGLE (Apple, ANGLE Metal Renderer …)` | `@angle` only, no goldens | true ⇒ the R16 test **runs** |

`chromium-angle` runs the **full** Chromium (`channel: 'chromium'`, not Playwright's headless *shell*) with
`--enable-unsafe-swiftshader` deliberately *absent*, so it reaches the platform GPU. It captures no golden:
§11 stores goldens per renderer class, `test/golden/angle-metal/` does not exist, and a golden test running
there would demand a capture rather than a comparison.

**The leg asserts that it is still the GPU leg.** `caps.spec.ts` ends with a test that runs only on
`chromium-angle`, logs and attaches that leg's own capabilities, and **fails if the renderer is software**
(`isSoftware false`, `norm16 true`). A silent fallback to SwiftShader otherwise reports green while covering
nothing: every `@angle` test either self-skips or passes vacuously on software.
`TETRAVOX_ALLOW_SOFTWARE_ANGLE=1` is how to say *this runner really has no GPU* — the assertion becomes a
skip with its reason, and the leg is then honestly empty rather than silently missing. CI sets it on the
Linux runner, which has none; macOS stays strict.

**On Linux the project is not registered at all** (`ANGLE_LEG` in `playwright.config.ts`). A GitHub
`ubuntu-24.04` runner has no GPU, and headed Chromium under Xvfb there intermittently hands the page a
context that is already gone — the first shader compile fails with an **empty** info log, which is what a
lost context looks like and what a real GLSL error never does. Two runs of the same commit failed *different*
subsets. Since the leg exists to reach a platform GPU and a GPU-less runner cannot give it one, on Linux CI
it would only be SwiftShader a second time plus the flake. `TETRAVOX_ANGLE_LEG=1` turns it back on for a
Linux workstation that really has a GPU.

### 2.1 Windowless by default on macOS

**A test run must not hijack the monitor.** `pnpm e2e` launches a browser or an Electron app about twenty
times. Both suites are windowless by default on macOS, and neither gave up a single GPU capability for it:

| Leg | How |
|---|---|
| engine `chromium-swiftshader` | headless — unchanged; the golden authority was never visible |
| engine `chromium-angle` | `headless: !HEADED` in `playwright.config.ts`. Headless `channel: 'chromium'` still reports ANGLE/Metal with `norm16`, the timer query, `maxTextureSize 16384` and 36 extensions — identical to headed, and unchanged by `--use-angle=metal` / `--enable-gpu` / an explicit `--headless=new` |
| app `dev` / `packaged` | `TETRAVOX_E2E_OFFSCREEN=1`, set by `e2e/fixtures.ts` on darwin: the `BrowserWindow` is built and **never shown**, with no dock icon |

`TETRAVOX_E2E_HEADED=1` turns every window back on for debugging — one variable for both suites, and in the
app it outranks `TETRAVOX_E2E_OFFSCREEN`. A **user** launch sets neither and is unaffected: the only line the
app runs differently is the one that would have called `win.show()`. Linux keeps the visible path, since CI
runs under Xvfb where there is no monitor to hijack and the shown-window branch is then the one under test.

Two alternatives were measured and rejected. `--window-position=-10000,-10000` — the window still appeared
on screen (a tiling WM re-tiled it into view). Electron's **OSR** (`webPreferences.offscreen`) — it passes
everything, but it replaces the compositor with a CPU-side `paint`: `gpuMs` median 3.52 ms against 2.02 for a
never-shown window, `cpuMs` doubling, the frame loop pinned to `setFrameRate`, and `Page.captureScreenshot`
disagreeing with `capturePage()` on the same frame. The benchmark exists to record what the shipping renderer
costs, so the mode that runs it must not be the mode that inflates it.

### 2.2 Proving it: `scripts/e2e-quiet-check.sh`

```sh
export TETRAVOX_TESTDATA=/path/to/sub-ernie
scripts/e2e-quiet-check.sh                                  # runs `pnpm e2e`
scripts/e2e-quiet-check.sh pnpm --filter @tetravox/app run e2e
```

It samples two things every 0.5 s: the frontmost application (`osascript` → System Events) and the on-screen
window list (`CGWindowListCopyWindowInfo`, via ~30 lines of CoreGraphics it compiles with `clang`). It fails
if the frontmost app differs at the end, if a test binary was ever frontmost, or if any Electron / Tetravox /
Chromium window appeared at layer 0. The window list, not `win.getBounds()`, is what makes it a proof:
`getBounds()` reports what Electron *asked* for, and macOS clamps it.

**Export `TETRAVOX_TESTDATA` first, and repackage first.** The check proves the run took no screen; it says
nothing about what the run *covered*. Without the testdata root the R16 gate, the timings and the benchmarks
all skip and the script still prints `PASS`. Likewise the `packaged` project needs `pnpm package` to have run
more recently than `packages/app/src` (`TETRAVOX_REQUIRE_PACKAGED=1` turns its self-skip into a failure).

**An unreadable focus is exit 2, never agreement.** `osascript` needs Automation permission for "System
Events"; without it it prints nothing. Read as an empty string that would be a check passing *vacuously* — a
window-only check wearing the badge of a focus check, on exactly the fresh machine or CI runner that runs it.
So an empty reading exits 2 with the permission instructions. **Exit 0 is quiet, exit 1 is a window or the
focus, exit 2 is *this check could not tell you*.** A sample where some *other* app held the focus is a
*note*, not a failure — a chat client stealing focus mid-run is not this repo's doing.

## 3. The golden policy

Verbatim from §11, enforced by `playwright.config.ts` + `test/helpers/pixels.ts`:

* **Captured only** under headless Chromium/SwiftShader, fixed canvas size, `deviceScaleFactor: 1`,
  `aa: 'off'`, `deterministic: true`, with the launch args above.
* **Stored per renderer class** at `test/golden/<swiftshader|angle-metal>/<name>.png`. The class comes from
  the live context (`isSoftware`), never from `process.platform` and never from `headless`: the same machine,
  headless throughout, produces SwiftShader pixels on the bundled Chromium and ANGLE pixels on
  `channel: 'chromium'`.
* **Compared** at `maxDiffPixelRatio: 0.002`, `threshold: 0.15` — never byte equality. SwiftShader's LLVM JIT
  is not bit-identical across arm64 macOS and x86_64 Linux.
* **`ubuntu-24.04` is the golden authority.** macOS runs the same tests at a looser ratio (0.01), applied by
  `goldenMaxDiffPixelRatio()`. A golden that passes on macOS and fails on ubuntu must be **regenerated on
  ubuntu** — the authority wins.
* Every golden includes the §8 2D chrome (orientation letters, corner info, RAD/NEU badge) and the colour
  bars, so a regression that drops them fails CI.

**The golden authority has no `EXT_texture_norm16`**, so every golden pins the R32F branch of §6.1's payload
ladder: a float32 T1 is R32F in every captured PNG and R16 in the shipping renderer. Goldens therefore cannot
cover the primary format path. That coverage comes from analytic `expectPixel` tests run **twice** on the
`chromium-angle` leg — once with `forceCaps` unset (R16) and once with `forceCaps: { norm16: false }` (R32F)
— asserting the same physical value within each format's own tolerance. Same pattern as `forceDiscardClip`.

### Regenerating a golden

```sh
TETRAVOX_UPDATE_GOLDENS=1 pnpm --filter @tetravox/engine run e2e
# or: pnpm --filter @tetravox/engine run e2e:update-goldens
```

Two locks, both deliberate: `updateSnapshots: 'none'` unless that variable is set, so a **missing** golden is
a failure and not a silent capture; and `expectGolden()` refuses to run in any update mode without it, so
`playwright test -u` alone cannot re-bless a rendering change.

**§11 requires the commit body to state what changed visually.** "Regenerate goldens" is not a commit
message; "the GM surface is now lit by a headlight rather than a fixed light, so every mesh golden shifts
~8 % brighter on the upper hemisphere" is.

`*-actual.png` and `*-diff.png` are git-ignored; on a failure the whole `playwright-report/` and
`test-results/` tree is uploaded as a CI artefact.

### Blessing a golden from ubuntu — the loop the command above does *not* complete

The command above captures on **your** machine, and `ubuntu-24.04` is the authority (§11). Its SwiftShader is
a different build on a different architecture, so a picture that is right locally can still be over
`maxDiffPixelRatio` there. Both cases end at the same place — a PNG in the CI artefact — and neither is fixed
by running Playwright with `-u` again:

1. **Add the golden locally.** Write the spec, capture with `TETRAVOX_UPDATE_GOLDENS=1`, **look at the file**
   (it is evidence, not proof — §11 rule 0 still wants the analytic assertion beside it), and commit it with a
   body saying what it shows. Pushing without it is worse than pushing a wrong one: `updateSnapshots: 'none'`
   makes a *missing* golden a failure, so CI reports `A snapshot doesn't exist at …` and captures nothing.
2. **Let CI render it.** If ubuntu agrees within the ratio, that is the end of it. If it does not, the `engine`
   job fails on that one test and uploads `playwright-report/` + `test-results/`.
3. **Download the artefact and take ubuntu's picture.** Inside it,
   `test-results/<spec>-<test>-chromium-swiftshader/<name>-actual.png` is what the authority rendered, beside
   the `-diff.png` that says how it differs. Copy the **`-actual.png`** over
   `packages/engine/test/golden/swiftshader/<name>.png` and commit it — replacing your local capture, in its
   own commit, with a body stating what changed visually and that the picture came from ubuntu CI.
4. **Never make it pass by re-running.** `playwright test -u` on the failing leg would overwrite the
   authority's picture with the local one, which is the failure the two locks in the previous section exist to
   prevent. If the diff is a real regression, fix the code; if it is a legitimate visual change, step 3 is how
   it lands.

The same three steps re-bless an **existing** golden that a deliberate rendering change moved — `186ff51`
re-blessed five of them from ubuntu's renders on 2026-08-29 — and the only difference is that §11 then also
requires the commit body to say what changed and why.

### Where a spec's screenshots go

Two different things, and they never share a directory:

* **Evidence** — the picture a passing app spec takes as a side effect of proving something with
  numbers (§11 rule 0 / AGENTS rule 1). It goes to `SHOTS_DIR` from `packages/app/e2e/fixtures.ts`,
  which is `packages/app/test-results/shots/`: inside Playwright's own `outputDir`, so it is already
  covered by the `test-results/` line in `.gitignore` and by the CI artefact upload above. Playwright
  clears `outputDir` at the start of every run — these are per-run artefacts, nothing more. Every
  such spec (`theme`, `measure`, `cube-scalebar`, `layer-collapse`, `coordinates-realdata`,
  `fsaverage-realdata`, and the `TETRAVOX_SHOTS=1` captures `iso3d-screenshots`,
  `glyph-screenshots`, `surface-contours-screenshot`) writes there. **Do not add a second output
  directory**, and do not point a spec at `docs/`.
* **Documentation** — the committed capture set, `docs/screenshots/2026-08-29/`
  (catalogued by its `manifest.json`). Its engine stills come from `--job` capture
  jobs, and so do its clips (`motion/`); the UI states a job cannot reach come from
  `e2e/ui-tour-gallery.spec.ts`. The showcase clip is in `docs/media/`; see `docs/AUTOMATION.md` §5
  for its generator.

`e2e/catalogue.spec.ts` is the one deliberate exception: it *is* the report it writes, into
`docs/reports/2026-08-28-visualization-scenarios/`, which `scripts/build-plates-report.py` then
assembles into a single HTML page.

### Consolidated requirement gates

These are the historical intent-to-test mappings formerly kept in separate dated notes. `R` identifiers
in older comments resolve through the date and row below. This is a preservation of acceptance criteria,
not a new test result; current behavior is authoritative in ARCHITECTURE.

| Original request | Core contract and verification intent |
|---|---|
| 2026-08-27 R1–R3 | §7.5 pointer/camera behavior; `pointer.spec.ts` checks cursor movement within half a voxel, pointer-anchored zoom within 0.1 mm, unchanged camera during cursor drag and unchanged cursor during pan. A fixed scan pixel away from the crosshair remains byte-identical. |
| 2026-08-27 R4 | §7.3–§7.5 mesh cuts; `derived-r4.spec.ts` checks tissue and field cut pixels against real ernie data, with and without anatomy; original sweep gate is 20 axial steps at at least 30 fps including cut/upload/render. |
| 2026-08-27 R5 | §8 regions; visibility, recolor and solo assertions cover labels and mesh tissues in both 2D/3D, and selection survives scene save/load. |
| 2026-09-04 view controls R1–R4 | §7.5/§8; `view-controls.spec.ts` checks the three combined layouts, retained direct anatomical panes, 3D+1 migration, unchanged slice state, exact world-origin reset with loaded layers retained, and screenshot layout at 960×600 and 1400×900 with at most one CSS pixel rounding overflow. |
| 2026-09-06 surfaces R1–R2 | §4.4/§7.4; scene tests distinguish zero-tet surfaces from meshes; `surface.spec.ts` checks the default contour palette analytically and with `surface-default`; real surface loading is gated by `TETRAVOX_TESTDATA`. Existing mesh rendering remains governed by its own goldens. |
| 2026-09-06 surfaces R3–R5 | §4.4/§4.7/§8; annotation tests assert attached color source and reference entry count; `props-surface.spec.ts` checks the dedicated editor and excluded mesh controls; `registry.test.ts` reads imports to hold the surface/mesh module boundary. |
| 2026-09-11 volume controls and follow-up | §8; `props-volume.spec.ts` checks labelled scalar controls, label-only region controls, unbounded threshold state, preset values, side-by-side 3D controls and exact bound preservation across percentile unit changes. Preset and percentile unit tests pin stored anchors and interpolation independently. |
| 2026-09-19 Generic scalar contours | Open-bound thresholds: `mesh-threshold.test.ts` and `mesh-threshold-open.spec.ts`. Static Gmsh view identity, ambiguous mapping and caller overrides: mesh parser fixtures, `defaults.test.ts`, `gmsh-view-seeding.spec.ts`. Endpoint interpolation, soft thresholds and categorical preservation: `cut.rs::valued_tests`, real pial contours, `store.test.ts`, `surface-contours-scalar.spec.ts`, existing annotation tests and scalar golden. The optional real overlay spec applies a caller-selected threshold; bare import must not invent one. |
| 2026-09-11 mesh controls | §8; `props-mesh.spec.ts` checks field/component resets, conditional controls, shared percentile thresholds and independent dragging of all four histogram bounds, while retaining clipping, isolation and glyph manipulation. `mesh/state.test.ts` checks normalized ranges and hard-hide thresholds; the volume suite protects the shared editor. |
| 2026-09-12 clip and threshold ergonomics | §8; `props-volume.spec.ts` checks min/max defaults, four visible handles, vertical input order, fully erasable drafts, Enter/blur commits, Escape cancellation and percentile/value round trips. `props-mesh.spec.ts` checks automatic inherited caps, a stationary reversed cut at a nonzero offset and header fit; mesh state tests protect uncapped surfaces. |
| 2026-10-30 multi-field meshes | §4.4/§8; `multifield.spec.ts` (real engine, committed `mesh_multifield.msh`) checks each chip's colour-bar title and range against the manifest's SimNIBS-read statistics, the restored colormap/window/threshold after a round trip, and host units in the picker, bar and probe. `mesh/state.test.ts` pins the per-field reducer; `roundtrip.test.ts` the nested thresholds. |
| 2026-11-02 clear background | §4.4/§7.3; `slice-clear.test.ts` pins the default rule (`p1 === p5` plateau, not the minimum) and the `uClearBelow` slack per payload format. `slice-clear-background.spec.ts` (committed `vol_bgfill.nii.gz`, both §6.1 ladder rows) asserts every pixel is background at or below the cut and `LUT(value)` above it, that the voxel one unit above the padding survives, explicit and on-value cut-offs, pick, `showIn3D` planes and the `slice-clear-background` golden. The gated real spec checks ernie's T1. `props-volume.spec.ts`/`patches.test.ts` cover the editor. |
| 2026-09-12 annotation outlines and point names | `surface-contours.spec.ts` independently intersects fixture triangles and checks region RGB in axial/coronal/sagittal panes on both renderer backends, then checks visibility, recoloring, opacity and solid/annotation switching. A Linux SwiftShader reference image covers the annotated outline. Rust synthetic tests protect categorical boundary splits; the real-data pial test checks partitioned length against the NumPy reference. `geo-layer.test.ts` protects filenames and retained internal view metadata. |
| 2026-12-11 3D click and iso drag | §7.2.3/§7.5: `cursor-3d-pick.spec.ts` clicks a radius-12 `iso3d` sphere 30, 20 px off-centre and checks the cursor against the analytic hit (0.01 mm in-plane, 0.5 mm depth), the sample there (12 ± 0.5), the 3D marker's blended colour at the click and after a cursor move, and that a drag or a miss moves nothing; `gestures.test.ts` pins the 4 px click slop. §4.4: `volume-iso3d-stress.spec.ts` drives 200 iso updates through ±∞, NaN and both ends of the range with switch, colour, opacity, visibility and a label volume changing mid-build, and asserts no error of any kind, the last level on screen, the progress cleared and live GL buffers counted by a prototype wrapper; `iso.test.ts` pins the scheduling. `volume-iso3d-realdata.spec.ts`'s `@angle` drag test prints T1 timings (run it on `chromium-angle`: SwiftShader's frame time swamps the build). |
| 2026-12-12 raycast MIP | §7.3.1: `volume-raycast.spec.ts` (committed `raycast_box.nii.gz`, expectations from the manifest's nibabel `raycast` block) asserts `LUT(max)` on the constant and layered columns — not the layered column's first or last value — and background outside and over cleared zeros, on R16, R32F and R8 (`forceCaps`), the column's width, that absent `raycast` and a label volume draw nothing, and the `volume-raycast-mip` golden on a 128 px pane. `raycast-math.test.ts` pins the ray–box set-up (eye inside, oblique affine, behind the eye). Gated: `volume-raycast-realdata.spec.ts` (T1 MIP properties; the `@angle` test prints §9.1 row 24's orbit timing; a CT test on `TETRAVOX_CT_TESTDATA`). `props-volume.spec.ts` covers the selector. |
| 2026-12-12 raycast composite + depth | §7.3.1: `volume-raycast.spec.ts` asserts the composite of the constant column (nearest sampling, ramp top) is `c·α + bg·(1 − α)` with `α = 1 − exp(−σL)` on `raycast_box.nii.gz` and on `raycast_box_fine.nii.gz` (half the voxel, so half the step) on R16, R32F and R8, and that the two agree; an opaque point inside each column at the manifest's `topFaceWorldZ − 4 mm` ends the MIP and the composite there, with and without MSAA, with no GL error; and the `volume-raycast-composite` golden. `raycast-math.test.ts` pins the ramp and the opacity correction against the closed form at three steps. Gated: the T1 composite paints greys; the `@angle` timing adds composite to §9.1 row 24. `props-volume.spec.ts` covers the Opacity row. |
| 2026-12-11 iso on a CT | §6.3/§4.4: `march::tests` drives the triangle cap with a noise volume (one past the cap is `Unsupported`, at the cap builds) and pins the edge weld against the unwelded surface bit for bit; `volume-iso3d-stress.spec.ts` refuses a sphere-in-noise level past 2²⁴ in the real worker and checks the one `TENSOR` error, the cleared progress, the surface still on screen and a later level building; `iso.test.ts` pins asking a refused level once and a dead worker never. Gated on `TETRAVOX_CT_TESTDATA` (one CT NIfTI, never committed): `real_data.rs::marching_cubes_answers_every_level_of_a_ct` (25 levels, each built or refused) and `volume-iso3d-ct.spec.ts` (`chromium-angle`: a 90-step drag over the whole range, the worst level, timings and heap printed). |
| 2026-12-12 slab projection | §4.4/§7.3: `slab.test.ts` pins taps, spacing, the 64-tap clamp and the voxel size along an oblique normal. `slice-slab.spec.ts` (committed `vol_slab.nii.gz`, values from the manifest's nibabel `slab` entry; R16 or R32F as-is, forced R32F, forced R8) asserts max / min / mean at z0 ± T/2 and z0 at 6 and 5 mm, the bright voxel inside a MIP and absent outside, skipped edge taps, an under-a-voxel slab equal to the plain slice byte for byte, an oblique normal, the 2D pick gate, `showIn3D` planes and the `slice-slab-mip` golden; its `@angle bench` prints §9.1 row 25. The gated real spec checks ernie's T1 MIP / MinIP against `Engine.probe`. `props-volume.spec.ts`/`patches.test.ts` cover the editor and the readout. |
| 2026-12-12 volume groups, render window and looks | §4.4/§7.3.1/§8: `volume-raycast.spec.ts` "own window" asserts the MIP columns are `LUT` over `raycast.scale`, not the layer's window, and byte-identical after re-windowing the layer, plus the `volume-raycast-own-window` golden. `patches.test.ts` pins the looks, Density and Range edits; `presets.test.ts` that the CT group is always offered. `props-volume.spec.ts` covers the 2D and 3D parts (since the same day's rework: segmented controls, switch hints, the Advanced disclosures, the MIP-covers-surface note and Show both), unique row labels, the presets menu and looks; `ct-one-layer.spec.ts` (real engine, committed `ct_shafts.nii.gz`) sets a brain window, a Bone render and a 2000 HU surface on one layer and asserts every slice pixel is unchanged when the look changes. |
| 2026-12-12 raycast pick | §7.3.1/§7.5: `raycast-pick.test.ts` pins the CPU march against closed forms (a cone's maximum depth, a ball's opaque boundary, a geometry hit ending the ray, the gate). `volume-raycast-pick.spec.ts` (in-page 48³ volumes, both legs) clicks the 3D pane: MIP at the cone peak's depth within 0.5 mm, Translucent at `ln(1 − A/2)/ln(1 − d)` below a ball's top within 1 mm, an opaque `iso3d` sphere in front wins, and `pickable: false`, hidden and `layerVisibility` answer nothing. `volume-render-click.spec.ts` (app, real engine, `ct_shafts.nii.gz`) clicks contact B01 under MIP, Translucent Metal and beside a 2000 HU surface. |
| 2026-12-12 Surface default and coarser builds | §4.4/§6.3: `march::tests` pins the count against the build, the block mean at its affine, the smallest fitting factor and a reduced sphere against the analytic one; `real_data.rs::the_default_surface_level_of_a_t1_builds_at_full_resolution` (`TETRAVOX_TESTDATA`) builds ernie's T1 at the default level under half the cap and spanning the labelled head; `iso3d.test.ts` pins `iso3dSuggestedLevel` on synthetic stats and a synthetic CT histogram; `volume-iso3d-reduce.spec.ts` draws a 128³ checkerboard-around-a-ball past the cap from a 2× grid and measures the ball's silhouette; app `iso3d-reduce.spec.ts` asserts the inline note and no toast. |

### Documentation capture guidance

The capture jobs and `docs/screenshots/2026-08-29/manifest.json` define the committed gallery. Use
engine captures for data and real window captures for UI. Frame the structure with an explicit camera;
retain orientation annotations, show a crosshair for linked-pane overviews, and hide it for detail or
publication figures. Use color bars only for scalar fields. Include overview/detail pairs where zoom
matters. Inspect orientation and clipping after the analytic checks; a screenshot alone is not proof.
Build the website with dead-link checking after changing gallery references. Historical gallery plates
may show older controls; regenerate affected plates when they are used to document current UI.

The scripts that write the jobs and render them are beside them, in `docs/screenshots/2026-08-29/jobs/`,
and each names the data it needs: `build_brain.py` (`brain/`, `hero/`, `features/`), `build_home.py` (the
home page's scan-to-field series), `build_modalities.py` (the other body regions) and `build_motion.py`
(the clips); `shotlib.py` holds the shared look. After a re-shoot `lint_plates.py` measures framing,
margins, centring and burnt-out white in the brain plates, and `optimize_pngs.sh` shrinks what changed
without altering a pixel.

The home page's live scenes have two scripts of their own in `website/scripts/demo/`: `build.py` makes the
files they load, and `posters.mjs` draws the still pictures that stand in for them. Run the second after
changing a scene's look, camera or data.

### Public gallery dataset provenance

`scripts/fetch-public-samples.sh` downloads and verifies the samples under ignored `data/public/`.
It is the authority for exact download paths and SHA-256 values; do not maintain a second hash table.
The following source and license inventory was consolidated from the gallery's original dataset note;
it records that capture set's provenance, not a fresh license audit.

| Source | Gallery inputs | Recorded license / usage |
|---|---|---|
| [TotalSegmentator](https://github.com/wasserth/TotalSegmentator), `tests/reference_files/` | `example_ct_sm.nii.gz`, `example_seg_fast.nii.gz`: low-resolution thorax/abdomen CT and organs | Apache-2.0 repository |
| [niivue-images](https://github.com/neurolabusc/niivue-images) | `CT_Abdo.nii.gz` (chest/upper abdomen), `CT_Philips.nii.gz` (head CT) | BSD-2-Clause; license fetched alongside |
| [CTSpine1K mirror](https://huggingface.co/datasets/alexanderdann/CTSpine1K) | COVID-19 `A-0377`, COLONOG `0477`, MSD-T10 `liver_0`: chest/abdomen CT and vertebral segmentation | CC-BY-NC-SA; non-commercial documentation use |
| [AMOS22 CT mirror](https://huggingface.co/datasets/MedOtter/amos22-ct-dataset) | `amos_0004`, `amos_0088`: abdominal CT and organ labels | CC-BY-4.0 |
| [AMOS22 MRI mirror](https://huggingface.co/datasets/MedOtter/amos22-mri-dataset) | `amos_0555`, `amos_0584`: abdominal T1-weighted MRI and organ labels | CC-BY-4.0 |
| [TotalSegmentator MRI mirror](https://huggingface.co/datasets/MedOtter/TotalSegmentatorMR), upstream Zenodo 11367005 | `s0375` spine, `s0132` pelvis, `s0187` abdomen/pelvis, `s0175` whole body | CC-BY-NC-SA; non-commercial documentation use |

The CTSpine1K LUT follows VerSe vertebra numbering; AMOS LUTs follow its organ order. For the
TotalSegmentator-MR inputs, `scripts/merge-totalseg-mr.py` merges individual structure masks into
`seg.nii.gz` and a golden-angle-hue LUT; later structures win at overlapping voxels. These are derived
label maps. Small or thick-slice source data can produce blocky outlines and surfaces. `CT_Philips`
is head coverage, despite its neutral filename. No knee sample belongs to this capture set; the
original search did not find a small, registration-free NIfTI input.

## 4. Adding an analytic pixel test

The harness is two functions in `packages/engine/test/helpers/pixels.ts`:

```ts
expectPixel(target, x, y, [r, g, b, a], tol = 1)   // reads back with gl.readPixels, IN THE PAGE
expectGolden(target, name)                          // the regression PNG, §11 policy applied
```

**Coordinates are top-left origin** — canvas pixel `(0, 0)` is the top-left one, the same pixel a golden PNG
and a human call `(0, 0)`. `readPixels` is bottom-left; the flip happens inside the helper exactly once.
`readCanvasPixels(target, points)` reads many pixels in one round trip. There is **no PNG round-trip**:
`expectPixel` asserts the drawing buffer itself, calling the render and `gl.readPixels` in the *same task*,
so a compositor pass can never get between the draw and the read.

The recipe:

1. **Add a page.** `test/pages/<name>.html` with a single `<canvas id="gl">` sized to its backing store and
   no CSS scaling, plus `test/pages/<name>.ts` that draws and assigns `window.__tvxRender`.
2. **Put the scene's numbers in a side-effect-free module** — `test/pages/<name>-scene.ts` — imported by
   *both* the page and the spec. A test that re-types its fixture's constants asserts a transcription.
3. **Derive the expectation, don't remember it.** `triangle-scene.ts` exports `insideTriangle(x, y)`, a
   half-plane test over the same clip-space vertices the page draws. For a volume, compute the expected RGBA
   from the colormap and `Scale` by hand — §11's worked example is a 4×4×4 volume with `v = i` under `gray`
   and `{kind:'linear', lo:0, hi:3}`, giving exactly `rgb(85,85,85)` ± 1.
4. **Choose pixels far from edges** — every asserted pixel in `triangle.spec.ts` sits ≥ 25 px from an edge,
   so no rasteriser fill-rule tie-break can reach it.
5. **Make the colours exact 8-bit values.** `k / 255` round-trips exactly; `0.1` does not, and then the
   tolerance is arguing about the driver's rounding instead of about the rendering.
6. **Add the golden last**, once the analytic assertions pass. A golden captured before the numbers are right
   just freezes the bug.

`test/e2e/triangle.spec.ts` is the worked example of all six.

## 5. The reference renderer

`expectPixel` proves one pixel from first principles. It does not scale to a *pane*: nobody hand-computes
147,456 of them, and a golden only says "the same as last time". `scripts/reference/` is a second **rendering
path** for §7.3's slice compositing, in pure Python, that a test can point at the **same scene** the engine
drew and diff against.

```sh
python3 scripts/reference/render_slice.py <scene.json> -o /tmp/out [--stats]
python3 scripts/reference/make_ct.py [--spacing 0.7] [--out testdata/generated]
python3 -m unittest discover -s scripts/reference/tests        # 117 self-tests, ~9 s
```

Only numpy, nibabel and scipy. No Pillow (the PNG writer is 60 lines of `zlib`), no pytest, and **no import
from `packages/`**.

**What it shares, and what it does not** — worth stating precisely, because "independent implementation"
claims more than it delivers. *Independent*: the §3 affine, §6.1's raw samples and 65536-bin statistics,
§4.5's anchor, pane → world → voxel, trilinear and nearest sampling in NumPy with no texture unit and no R16
ladder, the screen-pixel derivative taken analytically instead of from a 2×2 quad, the compositing loop, and
everything under the shader. *Shared*: the display model, ported rather than re-derived — `value_gate`
follows `shaders/chunks/ladder.ts` branch for branch, and `colormaps.py` **parses `colormaps.ts` and lifts
its tables out verbatim**, so a stop edited in the TypeScript moves the reference on the next run and a
hand-transcribed table cannot drift by an 8-bit level. The consequence: a logic error inside `bakeScale`
would be reproduced here, not caught. What guards those is §4's analytic tests and the self-tests that check
the ported functions against the *prose* of §4.2 and §7.6. A pane diff guards everything else.

It renders **2D slice panes of volume layers only** — no meshes, no 3D pane, no §8 chrome — so a comparison
must be made with `setAnnotations` off, or restricted to the chrome-free region.

**Tolerances**, against the `.npy` float composite and the `.mask.npy` footprint it writes beside the PNG:

* mean `|Δ| ≤ 2/255` over the footprint. Two levels absorbs the R16 ladder's quantisation, the LUT's
  rounding, and SwiftShader's non-bit-identical JIT, and is far below anything visible.
* **≤ 1 % of footprint pixels above 8/255** on any channel. The mean alone would forgive a thin, badly wrong
  edge; this bounds the tail.
* **outlines by dilation-tolerant IoU ≥ 0.9**: `min(|A ∩ D(B)|, |B ∩ D(A)|) / |A ∪ B|` with `D` a one-pixel
  8-neighbour dilation. A plain IoU on a 2 px band punishes a half-pixel disagreement about where a boundary
  sits — an analytic derivative against a 2×2-quad estimate, not a defect — while a band drawn at the wrong
  *width* still fails, because dilation moves a boundary and does not thicken a band by 2×.

Outside the footprint the reference paints `background` exactly; compare it or don't, but don't average it
in — a pane that is 30 % black would dilute every tolerance by a third.

Three things the scene JSON needs that a `Scene` does not: the **window is explicit** (there is no
auto-`defaultWindow`, and §6.1 fixes the percentile estimator as a 65536-bin histogram reporting the bin's
lower edge, which is *not* what `np.percentile` says); **`label` presence selects the label path** and forces
nearest interpolation; and **`threshold.lo/hi: null`** means ±∞. `view.center` is §4.5's `camera.center`
verbatim — but the engine's anchor spans every **loaded dataset** while the reference's spans only the layers
the JSON *names*, so for a partial scene write `view.centerFromCursor` instead. Naming both keys is an error
rather than a silent winner.

`make_ct.py` builds a synthetic CT for `sub-ernie`, which has none: a volume whose affine disagrees with
`T1.nii.gz`'s, signed values carried by `scl_inter`, and thin very-bright metal, none of which the reference
dataset otherwise exercises. It writes **two encodings of the same volume** — `scl_slope 1 / scl_inter −1024`
and plain int16 — so a reader that folds slope/inter, or ignores it, makes the two disagree. That is the test.

## 6. CI (§12)

`.github/workflows/ci.yml`. **`test`** runs the Rust checks, WASM build, typecheck, lint, SDK emission and
Vitest on `ubuntu-24.04` on every event; `macos-latest` is added only for `workflow_dispatch`.
**`e2e`** runs concurrently: three engine shards and an unsharded **app + wasm** job.
Manual dispatch also adds unsharded macOS engine and app/wasm legs to exercise the platform GPU.
Caches: cargo, the pnpm store, `~/.cache/electron`, `~/.cache/ms-playwright`, with
`ELECTRON_CACHE` and `PLAYWRIGHT_BROWSERS_PATH` pinned to those paths on both runners (macOS would otherwise
use `~/Library/Caches` and the keys would not match).

Three steps that exist for a specific past failure:

* **`pnpm exec electron --version` is its own step**, before the e2e — a failed ~100 MB download is then a red
  step with an obvious name. On Linux it is `electron --no-sandbox --version`: the `chrome-sandbox` helper in
  the npm tarball is not root-owned setuid and Chromium aborts rather than run unsandboxed, even for
  `--version`.
* **Xvfb** is started and exported as `DISPLAY`, with the step waiting on `xdpyinfo` first, so a display that
  never came up is a red Xvfb step rather than an unexplained Electron crash three steps later.
* **`timeout-minutes: 20` for e2e.** An engine shard is ~2 min. This suite's characteristic
  failure is not a hang but a slow-motion pile of timeouts — an engine page that never publishes
  `window.__tvxEngine` fails ~120 tests at 30 s each, per project. One such run spent 3 h 14 m of macOS runner
  time at the 10× rate for a defect visible in its first minute.

**`TETRAVOX_TESTDATA` is unset in CI**, and a step asserts it. The §12.2 gate — *a clean clone with an empty
pnpm store reaches `pnpm e2e` green* — is what the cold-cache path exercises on every first run of a new
cache key.

### Diffusion tensors (§6.1, §7.3)

Regenerate the tensor fixtures through `scripts/gen-fixtures.py`, then run
`simnibs_python scripts/refvalues/tensor_refvalues.py`. This reads them back with nibabel and NumPy;
with `TETRAVOX_TESTDATA` set it also regenerates `scripts/refvalues/tensor_refvalues.json` for Ernie.
`cargo test -p tvx-nifti --test tensors -- --nocapture` covers both component orders, a scaled oblique
affine, invalid matrices, allocation limits, scalar preservation, and the gated T1/DTI comparison.
`pnpm --filter @tetravox/engine exec playwright test tensor.spec.ts` checks analytic pixels plus a
golden and runs both real files through the worker and WebGL renderer on both configured backends.
The real-data case skips explicitly when the files are absent. No real data are committed.


### Diffusion series and damaged headers (§3, §5, §6.1, §9.2)

`python3 scripts/gen-dwi-fixtures.py` writes `testdata/dwi/` (32 files, about 0.6 MB) and its
`manifest.json`. Each file either opens, at the affine and voxel values nibabel reads back, or is refused
with the substrings its `error` entry lists. Four suites read the manifest, so adding a case there tests
it everywhere:

* `cargo test -p tvx-nifti --test dwi_fixtures`: the reader on every file. A case with a `tensor` entry
  (`tensor_mrtrix_order.nii.gz`, MRtrix3's order and axes) must give the same glyph texture as
  `testdata/tensor_fsl.nii.gz`, and too few drawn tensors in FSL's order to pass the engine's hint.
* `packages/wasm/src/size-limit.test.ts`: the worker's header preflight, size cap and gzip error wording.
* `packages/engine/test/e2e/dwi-fixtures.spec.ts`: each file as a `File` through Chromium's real
  `DecompressionStream`, the worker and the GPU. The pixel under the cursor is the analytic grey of
  nibabel's value at the marker voxel, in the first and last frame. A dev-server URL would not work here,
  because Vite answers `.gz` with `content-encoding: gzip`.
* `packages/app/e2e/dwi-refusals.spec.ts`: the toast a user reads for each of the four ways a refusal
  reaches the screen, opened by path through `tetravox://`; and on a series that opens, that a percentile
  preset on volume 6 fits volume 6, not the b0 (§7.5).

`packages/engine/test/e2e/tensor.spec.ts` draws the MRtrix file with **Tensor · MRtrix** to the FSL test's
analytic ellipse, then reads it as FSL and expects the one `TENSOR` message naming the right order.

Real files: `TETRAVOX_DWI_TESTDATA=<openneuro-dwi root> cargo test --release -p tvx-nifti --test
dwi_realdata` reads 25 OpenNeuro diffusion files against nibabel's affine and voxel values
(`scripts/refvalues/dwi_refvalues.py`). It skips when the variable is unset. A series over 2 GiB:
`TETRAVOX_DWI_LARGE=<file> pnpm --filter @tetravox/engine exec playwright test dwi-large-realdata` opens the
3.21 GiB float64 series `scripts/refvalues/dwi_large_refvalues.py` makes, one volume at a time (§9.2), and checks
four volumes' probes, pixels and `Stats` against nibabel; it skips when the variable is unset. The comparison with FSL and
MRtrix3 that `docs/USER_GUIDE.md` § Diffusion MRI reports was run once by hand, with those tools, and is not a
suite: rerun it before changing what that section claims.

The generator packs headers field by field; `Nifti1Image.to_filename` would rewrite the forms. A case
where Tetravox deliberately differs from nibabel names its reader in the manifest (`affine_from`,
`data_from`).

### Native scene API regression coverage

`pnpm exec vitest run --project app packages/app/src/main/scene-api.test.ts packages/app/src/renderer/src/store/controller.scene.test.ts`
checks create-only receipts, current serialized edits, original recipe preservation, optional expected-scene checks, explicit overwrite,
and private request boundaries without opening a window. Packaged cold/warm launches and
closed-window recovery use the hidden Electron native-scene E2E regression. It also invokes native
Save after an API open, checking changed disk contents and unchanged dataset bytes; Windows ACL and Linux desktop
foreground behavior still require platform-specific execution before claiming cross-platform proof.


To test an isolated local package without replacing `packages/app/release`, point the packaged fixture
at its absolute executable path (an invalid explicit path fails instead of silently skipping):

```sh
cd packages/app
TETRAVOX_REQUIRE_PACKAGED=1 TETRAVOX_PACKAGED_EXECUTABLE=/tmp/tetravox-scene-api-package/mac-arm64/Tetravox.app/Contents/MacOS/Tetravox pnpm exec playwright test --project=packaged e2e/native-scene.spec.ts
```

The normal package freshness check and hidden-window policy still apply to this override.
