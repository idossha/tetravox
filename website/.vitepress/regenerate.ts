import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vitepress';

const WEBSITE = fileURLToPath(new URL('..', import.meta.url));
const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** What website/src and website/public are generated from. */
const SOURCES = [
  `${REPO}docs`,
  `${REPO}CONTRIBUTING.md`,
  `${REPO}scripts/module-sdk/README.md`,
  `${WEBSITE}gallery-intro.md`,
  `${WEBSITE}scripts`,
];
const GENERATORS = ['sync', 'gallery', 'sample-data', 'extensions'];

/**
 * Re-run the generators when a source changes, so an edit to docs/ or a re-rendered picture shows up in
 * the browser without restarting the dev server. They are incremental, so a run costs about a second.
 */
export function regenerate(): Plugin {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;

  const runOne = (name: string) =>
    new Promise<void>((done, fail) => {
      const child = spawn(process.execPath, [`${WEBSITE}scripts/${name}.mjs`], {
        stdio: ['ignore', 'ignore', 'inherit'],
      });
      child.on('close', (code) => (code === 0 ? done() : fail(new Error(`${name}.mjs failed`))));
    });

  const run = async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      for (const name of GENERATORS) await runOne(name);
    } catch (error) {
      // Usually a picture caught half-written; its next write brings us back here.
      console.warn(`regenerate: ${(error as Error).message}`);
    }
    running = false;
    if (again) {
      again = false;
      schedule();
    }
  };

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void run(), 400);
  };

  return {
    name: 'tvx-regenerate',
    apply: 'serve',
    configureServer(server) {
      server.watcher.add(SOURCES);
      server.watcher.on('all', (_event, file) => {
        if (SOURCES.some((source) => file.startsWith(source))) schedule();
      });
    },
  };
}
