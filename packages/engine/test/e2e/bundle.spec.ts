/**
 * §1's browser bundle (2026-12-21): `pnpm bundle`'s folder, served alone from a nested path on an
 * origin that has nothing else, loads into a plain page and reads a file.
 *
 * What would break it: the module asking for its worker, or the worker for its wasm, anywhere but
 * beside itself; a bare import; the worker inlined as text (Vite's library mode). The expected voxel is
 * nibabel's, from `testdata/manifest.json`. Pixels are the other specs' subject: it is the same source.
 */

import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { create as Create } from '../../src/index';

const REPO = fileURLToPath(new URL('../../../..', import.meta.url));
const SITE = 'http://bundle.test/some/base/vendor/tetravox/';
const TYPES: Record<string, string> = {
  '.js': 'text/javascript',
  '.gz': 'application/gzip',
};

interface ManifestVolume {
  spotValues: { physical: number; world: number[] }[];
}

let dir = '';

test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'tvx-bundle-'));
  execFileSync(
    'pnpm',
    ['--filter', '@tetravox/app', 'exec', 'vite', 'build'].concat([
      '--config',
      join(REPO, 'packages/engine/bundle.config.mjs'),
      '--outDir',
      dir,
    ]),
    { cwd: REPO, stdio: 'pipe' }
  );
});

test.afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

for (const type of ['application/wasm', 'text/plain'])
  test(`the bundle loads from any path and reads a volume, its wasm sent as ${type}`, async ({
    page,
  }) => {
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toMatch(/Commit: [0-9a-f]{40}/);
    const asked: string[] = [];
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url === 'http://bundle.test/page.html')
        return route.fulfill({ contentType: 'text/html', body: '<canvas></canvas>' });
      const name = url.startsWith(SITE) ? url.slice(SITE.length) : '';
      const file = name === 'v.nii.gz' ? join(REPO, 'testdata/vol_i16.nii.gz') : join(dir, name);
      asked.push(url);
      if (name === '' || !existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({
        contentType: extname(file) === '.wasm' ? type : (TYPES[extname(file)] ?? 'text/plain'),
        body: readFileSync(file),
      });
    });

    const manifest = JSON.parse(readFileSync(join(REPO, 'testdata/manifest.json'), 'utf8')) as {
      volumes: Record<string, ManifestVolume>;
    };
    const spot = manifest.volumes['vol_i16.nii.gz']!.spotValues.find((v) => v.physical !== 0)!;

    await page.goto('http://bundle.test/page.html');
    const got = await page.evaluate(
      async ([base, at]) => {
        const { create } = (await import(`${base}tetravox.js`)) as {
          create: typeof Create;
        };
        const engine = create(document.querySelector('canvas')!);
        const [ds] = await Promise.all(
          [1, 2, 3].map(() => engine.addDataset({ kind: 'path', path: `${base}v.nii.gz` }))
        );
        if (ds === undefined) throw new Error('nothing opened');
        engine.addLayer({ datasetId: ds.id, kind: 'volume' });
        await engine.whenSettled();
        const { value } = engine.probe(at as [number, number, number]).rows[0]!;
        engine.destroy();
        return { value, isolated: crossOriginIsolated };
      },
      [SITE, spot.world.slice(0, 3)] as const
    );
    expect(got.isolated).toBe(false);
    expect(got.value).toBeCloseTo(spot.physical, 4);
    // The module, its worker, its wasm, the file, and nothing missing.
    expect(asked.every((u) => u.startsWith(SITE))).toBe(true);
    expect(new Set(asked.map((u) => extname(u)))).toEqual(new Set(['.js', '.wasm', '.gz']));
    // §5 rule 1: three workers, one compiled module. A type browsers will not stream: each its own.
    const wasm = asked.filter((u) => u.endsWith('.wasm')).length;
    if (type === 'application/wasm') expect(wasm).toBe(1);
    else expect(wasm).toBeGreaterThan(3);
  });
