/**
 * Nothing in the published site names a person's home folder, their user name or their machine.
 *
 * Docs are written on real machines and generators read real files, so a path like
 * `/Users/<name>/datasets/...` slips into a page or a bundle easily. Placeholders are fine
 * (`/Users/…`, `/home/you`, `C:\Users\<you>`); a name after the folder is not, nor in a path
 * flattened into a file name (`_Users_<name>_T1.json`). The user and host names
 * of whoever runs the check are looked for as well.
 */
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { relative } from 'node:path';
import { DIST, walk } from './site';

const PLACEHOLDERS = /^(you|your-?name|user|username|name|me|runner|<[^>]*>)$/i;

test('no home folder, user name or machine name ships', () => {
  const files = walk(DIST, (p) => /\.(html|js|css|json|txt|svg|xml)$/.test(p));
  expect(files.length).toBeGreaterThan(50);
  // A CI runner's names (`runner`, `fv-az…`) are nobody's and `runner` is an ordinary word.
  const own = process.env.CI
    ? []
    : [userInfo().username, hostname().split('.')[0]].filter((s) => s.length >= 4);
  const found: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(
      /(?<![\w.])(?:\/Users\/|\/home\/|_Users_|[A-Z]:\\\\?Users\\\\?)([A-Za-z0-9.-]+)/g
    )) {
      if (!PLACEHOLDERS.test(m[1])) found.push(`${relative(DIST, file)}: ${m[0]}`);
    }
    for (const word of own) {
      const at = text.toLowerCase().indexOf(word.toLowerCase());
      if (at >= 0) found.push(`${relative(DIST, file)}: …${text.slice(at - 30, at + 30)}…`);
    }
  }
  expect(found).toEqual([]);
});
