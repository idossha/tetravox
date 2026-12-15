#!/usr/bin/env node
/**
 * Generate the Extensions page from packages/app/src/shared/extensions-index.json — the same
 * catalogue File ▸ Extensions… reads, so the website can never list an extension the app does not
 * offer, or the other way round. It is the exact counterpart of `sample-data.mjs`, and the index is
 * the copy the app ships (a release refreshes it from idossha/tetravox-extensions), so this page and
 * the dialog agree offline.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeIfChanged } from './write.mjs';

const WEBSITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEBSITE, '..');
const INDEX = join(REPO, 'packages', 'app', 'src', 'shared', 'extensions-index.json');
const PAGE = join(WEBSITE, 'extensions.md');

const index = JSON.parse(readFileSync(INDEX, 'utf8'));

let out = `---
title: Extensions
---

# Extensions

Extensions add a whole workflow to Tetravox, such as correcting sEEG contacts or exporting a connectivity
network, each with its own panel, keys and files. None comes with the app: you choose which to install.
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
    out += `- **[${m.title}](${page})**: ${m.summary}\n`;
  }
}

out += `
## How to get one

1. In Tetravox, choose **File ▸ Extensions…**.
2. On the extension's card, press **Download & enable**.
3. Read the sheet that lists what the extension will be allowed to do, and accept it.

The catalogue comes from
[idossha/tetravox-extensions](https://github.com/idossha/tetravox-extensions); each extension downloads
from its own repository's releases and is checked against the catalogue before it runs. Updates, turning one off and removing it are in
[Using extensions](/guide/extensions).
`;

writeIfChanged(PAGE, out);
console.log(`extensions: ${index.modules.length} extension(s) → ${PAGE}`);
