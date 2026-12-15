/**
 * Reads and writes for the generated tree. A page is touched only when its content changes, because every write is
 * a reload on a running dev server, and nothing is deleted until the pages that replace it exist.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** Git on Windows checks text out with CRLF, and `.` in a regular expression stops at the `\r`. */
export const readText = (path) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

const written = new Set();

export function writeIfChanged(path, text) {
  written.add(resolve(path));
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Remove every file under `dir` this process did not write, except `keep` (paths relative to `dir`). */
export function pruneStale(dir, keep = []) {
  const walk = (at) => {
    for (const name of readdirSync(at)) {
      const full = join(at, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (!written.has(resolve(full)) && !keep.includes(relative(dir, full))) rmSync(full);
    }
  };
  walk(dir);
}
