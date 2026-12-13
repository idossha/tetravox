#!/usr/bin/env node
/**
 * Generate the Sample data page from packages/app/src/shared/sample-catalog.json — the same
 * catalogue File ▸ Sample Data… reads, so the website can never list a dataset the app does not
 * offer, or the other way round. Thumbnails come from the app's own card images
 * (packages/app/src/renderer/src/assets/samples/), re-encoded to WebP into
 * public/samples/ — see images.mjs; the app keeps the JPEGs it bundles.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encode } from './images.mjs';

const WEBSITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEBSITE, '..');
const CATALOG = join(REPO, 'packages', 'app', 'src', 'shared', 'sample-catalog.json');
const THUMBS = join(REPO, 'packages', 'app', 'src', 'renderer', 'src', 'assets', 'samples');
const PUBLIC_OUT = join(WEBSITE, 'public', 'samples');
const PAGE = join(WEBSITE, 'sample-data.md');

const catalog = JSON.parse(readFileSync(CATALOG, 'utf8'));

function mb(n) {
  return n < 1024 * 1024
    ? `${Math.max(1, Math.round(n / 1024))} kB`
    : `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

// Cleared, not merged into: a thumbnail that leaves the catalogue (or an older encode of one)
// would otherwise sit in public/ for ever and ship with every build.
rmSync(PUBLIC_OUT, { recursive: true, force: true });
mkdirSync(PUBLIC_OUT, { recursive: true });

const groups = [];
for (const s of catalog.samples) if (!groups.includes(s.group)) groups.push(s.group);

let out = `---
title: Sample data
---

# Sample data

<figure class="shot">
<img src="/sample-data-dialog.webp" alt="The Sample Data dialog in Tetravox">
<figcaption>The <strong>Sample Data</strong> dialog: one click downloads a dataset and opens it as a ready-made scene.</figcaption>
</figure>

Public datasets to try Tetravox on: the same list as **File ▸ Sample Data…** in the app, which downloads a
sample once and opens it with its layout, colour maps and camera already set. The links below are the same
files, for scripts or a machine without the app. Each sample keeps the licence of its source.

`;

for (const group of groups) {
  out += `## ${group}\n\n<div class="shot-pair">\n`;
  for (const s of catalog.samples.filter((x) => x.group === group)) {
    await encode(join(THUMBS, `${s.thumbnail}.jpg`), join(PUBLIC_OUT, `${s.thumbnail}.webp`));
    const total = s.files.reduce((n, f) => n + f.bytes, 0);
    const files = s.files
      .map((f) => `<a href="${f.url}"><code>${f.name}</code></a> (${mb(f.bytes)})`)
      .join(', ');
    out += `  <figure id="${s.id}">
    <img src="/samples/${s.thumbnail}.webp" alt="${s.title}" loading="lazy">
    <figcaption><strong>${s.title}</strong> — ${s.description}<br>
    ${mb(total)} · <a href="${s.sourceUrl}">${s.source}</a> · ${s.licence}<br>
    Files: ${files}</figcaption>
  </figure>
`;
  }
  out += `</div>\n\n`;
}

out += `## Where the app puts them

Downloads are cached in \`~/Library/Application Support/Tetravox/sample-data/\` (macOS),
\`~/.config/Tetravox/sample-data/\` (Linux) or \`%APPDATA%\\Tetravox\\sample-data\\\` (Windows). **Show cache**
in the dialog opens the folder; **Remove** deletes a sample.
`;

writeFileSync(PAGE, out);
console.log(`sample-data: ${catalog.samples.length} samples → ${PAGE}`);
