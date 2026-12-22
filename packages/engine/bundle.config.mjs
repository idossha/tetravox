// The engine as one ES module for a plain web page: `pnpm bundle` writes `packages/engine/dist/`.
//
// For the maintainer's own TI-Toolbox website, which copies the folder and pins it (docs/DECISIONS.md,
// 2026-12-21). It is not a supported embed and nothing publishes it.
//
// `base: './'` is what lets the folder sit under any path: the worker is resolved against the module
// and the wasm against the worker. Not Vite's library mode, which inlines both as data URLs.
// Like `test/vite.config.ts`, this imports nothing from `vite` and runs with `packages/app`'s.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { URL, fileURLToPath } from 'node:url';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: at('.'), encoding: 'utf8' }).trim();

function notes() {
  const { version } = JSON.parse(readFileSync(at('./package.json'), 'utf8'));
  // A bundle nobody can rebuild is not pinned to anything: say so when the tree was not clean.
  const changed =
    git('status', '--porcelain', '--untracked-files=no') === '' ? '' : ' plus local changes';
  const commit = git('rev-parse', 'HEAD');
  return {
    name: 'tvx-bundle-notes',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'README.md',
        source: `# Tetravox engine, browser bundle

- Version: ${version}
- Commit: ${commit}${changed}
- Source: https://github.com/idossha/tetravox
- Build: \`pnpm install && pnpm wasm && pnpm bundle\`, output in \`packages/engine/dist/\`
- Licence: GPL-3.0-only (\`LICENSE\`). Contains gl-matrix, MIT (\`LICENSE-gl-matrix\`).

\`import { create } from './tetravox.js'\`. Keep the folder whole: the module finds its worker and the
worker finds its WebAssembly by relative path. Needs WebGL2. Replace the folder to update it; there is
no compatibility promise between versions.
`,
      });
      for (const [fileName, path] of [
        ['LICENSE', '../../LICENSE'],
        ['LICENSE-gl-matrix', './node_modules/gl-matrix/LICENSE.md'],
      ])
        this.emitFile({ type: 'asset', fileName, source: readFileSync(at(path), 'utf8') });
    },
  };
}

export default {
  root: at('.'),
  base: './',
  publicDir: false,
  logLevel: 'warn',
  plugins: [notes()],
  worker: { format: 'es' },
  build: {
    outDir: at('./dist'),
    emptyOutDir: true,
    modulePreload: false,
    rollupOptions: {
      input: { tetravox: at('./src/index.ts') },
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: '[name].js' },
    },
  },
};
