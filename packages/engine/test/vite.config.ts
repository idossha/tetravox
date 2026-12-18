// Vite dev server for the §11 rendering-verification pages.
//
// Root is `packages/engine`, so a page can import engine source with a plain relative path
// (`../../src/gl/context`) and Vite transpiles the TypeScript on the fly. `appType: 'mpa'` disables the
// SPA index.html fallback, so a typo in a page URL is a 404 instead of a silently blank page.
//
// This file deliberately imports **nothing from `vite`** (no `defineConfig`, hence no typed config).
// `vite` is a devDependency of `packages/app` only and the Phase-0 lockfile is frozen (§12.3), so the
// server is launched as `pnpm --filter @tetravox/app exec vite --config <this file>` — see
// `playwright.config.ts` and `docs/DECISIONS.md`. Vite bundles the config and resolves any bare import
// from *this* directory, where `vite` is not resolvable; a plain object avoids the problem entirely.

import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const port = Number(process.env.TETRAVOX_TEST_PORT ?? 5199);
// The scene page loads real NIfTI/mesh bytes over `/@fs/<abs path>`: the committed fixtures live at
// the repository root (outside this package) and `$TETRAVOX_TESTDATA` lives outside the repository
// entirely. Both must be admitted explicitly, because `fs.strict` is on.
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const realData = process.env.TETRAVOX_TESTDATA;
/** `surface-contours-scalar-real.spec.ts`'s sample may live outside `TETRAVOX_TESTDATA`. */
const roiOverlay = process.env.TETRAVOX_ROI_OVERLAY;
/** `volume-iso3d-ct.spec.ts`'s CT: one file, anywhere. */
const ct = process.env.TETRAVOX_CT_TESTDATA;
/** `dwi-large-realdata.spec.ts`'s series over 2 GiB: one file, anywhere. */
const large = process.env.TETRAVOX_DWI_LARGE;
const allow = [repoRoot];
if (realData) allow.push(realData);
if (roiOverlay) allow.push(dirname(roiOverlay));
if (ct) allow.push(dirname(ct));
if (large) allow.push(dirname(large));

export default {
  root: fileURLToPath(new URL('..', import.meta.url)),
  appType: 'mpa',
  logLevel: 'warn',
  clearScreen: false,
  cacheDir: fileURLToPath(new URL('../node_modules/.vite-test', import.meta.url)),
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    fs: { strict: true, allow },
  },
};
