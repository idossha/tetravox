#!/usr/bin/env node
/**
 * Generate the Gallery page from docs/screenshots/2026-08-29/manifest.json —
 * the capture manifest is the source of truth; this script never hand-copies
 * its titles or descriptions.
 *
 * The manifest is a JSON array of
 *   { file, group, title, what_it_shows, dataset }
 * where `file` is the path inside the capture directory, including its group
 * subdirectory (`hero/hero-t1-atlas-2x2.png`). sync.mjs has already mirrored the
 * whole directory to website/public/shots/, re-encoding each still to WebP, so
 * this script only references `/shots/<file>.webp` and copies nothing itself.
 *
 * Groups get one `## ` section each, in GROUPS order. A `motion` entry names
 * its `.gif`; the page embeds the `.mp4` sibling as an autoplaying loop.
 */
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { webName } from './images.mjs';

const WEBSITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEBSITE, '..');
const SHOTS_DIR = join(REPO, 'docs', 'screenshots', '2026-08-29');
const MANIFEST = join(SHOTS_DIR, 'manifest.json');
const INTRO = join(WEBSITE, 'gallery-intro.md');
const SRC_OUT = join(WEBSITE, 'src');

// Order is the reading order of the page: the brain first, everything else in one section of its own,
// then the app's own chrome.
const GROUPS = [
  { id: 'hero', heading: 'Hero', blurb: 'One scene per kind of brain data.' },
  {
    id: 'brain',
    heading: 'Brain',
    blurb:
      'A SimNIBS head model and a whole-brain tractogram: T1, surfaces, atlas, electrodes, tissue mesh, fields and streamlines.',
  },
  { id: 'features', heading: 'Features', blurb: 'One or two plates per topic of the Wiki.' },
  { id: 'motion', heading: 'Motion', blurb: 'Orbits, slice sweeps and animated parameters.' },
  {
    id: 'modalities',
    heading: 'Beyond the brain',
    blurb: 'The same viewer on CT and MRI of the chest, abdomen, spine and pelvis.',
  },
  { id: 'ui', heading: 'Interface', blurb: 'The window, its panels and its dialogs.' },
];

const entries = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : [];
if (!Array.isArray(entries)) {
  throw new Error('gallery.mjs: ' + MANIFEST + ' must be a JSON array of capture entries');
}
if (!existsSync(MANIFEST)) {
  console.warn('gallery.mjs: no manifest at ' + MANIFEST + ' - writing an empty gallery');
}

const known = new Set(GROUPS.map((g) => g.id));
for (const e of entries) {
  if (!known.has(e.group)) {
    throw new Error(
      `gallery.mjs: entry "${e.file}" has unknown group "${e.group}" - expected one of ${[...known].join(', ')}`
    );
  }
}

function escapeAttr(text) {
  return String(text ?? '').replace(/"/g, '&quot;');
}

/** `<` and `>` in prose would be parsed as markup by VitePress' Vue compiler. */
function escapeText(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function media(entry) {
  if (entry.group !== 'motion') {
    // sync.mjs serves every still as WebP (images.mjs); the manifest names the master.
    return `<img src="/shots/${webName(entry.file)}" alt="${escapeAttr(entry.title)}" loading="lazy">`;
  }
  const mp4 = entry.file.replace(/\.gif$/, '.mp4');
  return `<video src="/shots/${mp4}" autoplay loop muted playsinline></video>`;
}

function card(entry) {
  const dataset = entry.dataset
    ? `\n    <p class="gallery-card__meta">${escapeText(entry.dataset)}</p>`
    : '';
  return `<div class="gallery-card">
  ${media(entry)}
  <div class="gallery-card__body">
    <p class="gallery-card__title">${escapeText(entry.title)}</p>
    <p class="gallery-card__text">${escapeText(entry.what_it_shows)}</p>${dataset}
  </div>
</div>`;
}

const sections = GROUPS.map((group) => {
  const items = entries.filter((e) => e.group === group.id);
  if (items.length === 0) return '';
  // H3: every group sits under the page's "## The plates" heading, so the outline reads
  // film / plates / group rather than a flat list of siblings.
  return `### ${group.heading}

${group.blurb}

<div class="gallery-grid">

${items.map(card).join('\n')}

</div>
`;
})
  .filter(Boolean)
  .join('\n');

// The Showcase page used to live on its own route; it is now the lead of the
// Gallery — the film first, then every plate. Its prose stays hand-written in
// website/gallery-intro.md and is injected here verbatim. How the plates and the film are made is
// developer material: docs/TESTING.md (the capture jobs) and docs/AUTOMATION.md §5 (the film).
const intro = existsSync(INTRO) ? readFileSync(INTRO, 'utf8').trim() : '';

const page = `---
title: Gallery
---

# Gallery

A film of the viewer in use, then ${entries.length} plates of what it renders. Every picture comes from the
app itself.

${intro}

## The plates

${sections}`;

mkdirSync(SRC_OUT, { recursive: true });
writeFileSync(join(SRC_OUT, 'gallery.md'), page);
// The old per-plate copy under public/gallery/ is no longer produced - the
// gallery now points at the same /shots/ tree sync.mjs writes.
rmSync(join(WEBSITE, 'public', 'gallery'), { recursive: true, force: true });

console.log(`gallery.mjs: wrote ${entries.length} plates to website/src/gallery.md`);
