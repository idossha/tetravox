#!/usr/bin/env node
/**
 * Generate the Extensions page from packages/app/src/shared/extensions-index.json — the same
 * catalogue File ▸ Extensions… reads, so the website can never list an extension the app does not
 * offer, or the other way round. It is the exact counterpart of `sample-data.mjs`, and the index is
 * the copy the app ships (a release refreshes it from idossha/tetravox-extensions), so this page and
 * the dialog agree offline.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEBSITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEBSITE, '..');
const INDEX = join(REPO, 'packages', 'app', 'src', 'shared', 'extensions-index.json');
const PAGE = join(WEBSITE, 'extensions.md');

const index = JSON.parse(readFileSync(INDEX, 'utf8'));

let out = `---
title: Extensions
---

# Extensions

Optional tools that add a whole workflow to Tetravox, with their own panel, keys and files. Install and
manage them in **File ▸ Extensions…**. Nothing is bundled with the app: each extension is downloaded from
[idossha/tetravox-extensions](https://github.com/idossha/tetravox-extensions), verified before it runs,
and asks for your consent to the permissions it needs.
`;

if (index.modules.length === 0) {
  out += `\nNothing is listed yet.\n`;
} else {
  // An overview only: each entry links to the extension's own page, or else its repository.
  out += `\n## What is available\n\n`;
  for (const m of [...index.modules].sort((a, b) => a.id.localeCompare(b.id))) {
    const slug = m.id.split('.').pop();
    const page = existsSync(join(WEBSITE, 'extensions', `${slug}.md`))
      ? `/extensions/${slug}`
      : m.repo;
    out += `- **[${m.title}](${page})** \u2014 ${m.summary}\n`;
  }
}

writeFileSync(PAGE, out);
console.log(`extensions: ${index.modules.length} extension(s) → ${PAGE}`);
