#!/usr/bin/env node
/**
 * Generate the Gallery page from docs/screenshots/2026-08-29/manifest.json. The capture manifest is the
 * source of truth: this script never hand-copies its titles or descriptions, so a new picture needs no
 * page edit.
 *
 * The manifest is a JSON array of
 *   { file, group, title, what_it_shows, dataset, order?, job?, gallery?, size?, series?, series_caption? }
 * `file` is the path inside the capture directory (`brain/brain-t1-2x2.png`). The optional fields are
 * additive, and absent reproduces the old page: `order` sorts within a section (absent sorts after, in
 * manifest order), `job` names `jobs/<job>.json` (served at /shots/jobs/), `gallery: false` leaves an
 * entry off the page, `size: "wide"` makes the entry its section's lead across the whole row, and entries
 * sharing a `series` open their section as one row of frames under one caption.
 *
 * sync.mjs has already mirrored the capture directory to website/public/shots/, re-encoding each still to
 * WebP, so this script only references served names. A motion entry names its `.gif` or `.mp4`; the page plays the
 * `.webm`/`.mp4` siblings that exist, with `<stem>.png` (served as WebP) as the poster when there is one.
 *
 * The page is plain HTML that works without script: every picture is a link to its full-size file.
 * `<GalleryViewer />` (website/.vitepress/theme/gallery/) adds the dialog and the hover-to-play clips.
 */
import { Buffer } from 'node:buffer';
import { closeSync, existsSync, openSync, readFileSync, readSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIMITS, webName } from './images.mjs';
import { readText, writeIfChanged } from './write.mjs';

const WEBSITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEBSITE, '..');
const SHOTS_DIR = join(REPO, 'docs', 'screenshots', '2026-08-29');
const MANIFEST = join(SHOTS_DIR, 'manifest.json');
const INTRO = join(WEBSITE, 'gallery-intro.md');
// Vite puts the site base in front of `src` and `poster`, never in front of `href` or a `data-` path, so
// those get it here, read the way .vitepress/config.ts reads it. GalleryViewer repeats it at run time
// for a build made from a tree generated without it.
const BASE = (process.env.TETRAVOX_DOCS_BASE ?? '/').replace(/\/$/, '');
const SRC_OUT = join(WEBSITE, 'src');

// Reading order: the brain first, the other body regions last (the maintainer's rule). A section takes
// the manifest groups it lists, so one section can gather two groups.
const SECTIONS = [
  {
    id: 'brain',
    groups: ['hero', 'brain'],
    heading: 'The brain',
    blurb:
      'A SimNIBS head model and a whole-brain tractogram: the T1, cortical surfaces, an atlas, electrodes, the tissue mesh, simulated fields and streamlines.',
  },
  {
    id: 'tools',
    groups: ['features'],
    heading: 'Tools',
    blurb: 'Measuring, comparing, annotating and rendering, each shown on real data.',
  },
  {
    id: 'motion',
    groups: ['motion'],
    heading: 'In motion',
    blurb:
      'What a still cannot show: a threshold rising, a sweep through the slices, a turn around a tractogram.',
  },
  {
    id: 'window',
    groups: ['ui'],
    heading: 'The window',
    blurb: 'The app itself, and the panels and dialogs the guide refers to.',
    intro: true,
  },
  {
    id: 'beyond-the-brain',
    groups: ['modalities'],
    heading: 'Beyond the brain',
    blurb: 'The same viewer on CT and MRI of the chest, abdomen, spine and pelvis.',
  },
];

const entries = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : [];
if (!Array.isArray(entries)) {
  throw new Error('gallery.mjs: ' + MANIFEST + ' must be a JSON array of capture entries');
}
if (!existsSync(MANIFEST)) {
  console.warn('gallery.mjs: no manifest at ' + MANIFEST + ' - writing an empty gallery');
}

const known = new Set(SECTIONS.flatMap((s) => s.groups));
for (const e of entries) {
  if (!known.has(e.group)) {
    throw new Error(
      `gallery.mjs: entry "${e.file}" has unknown group "${e.group}" - expected one of ${[...known].join(', ')}`
    );
  }
}

/** Escapes text for HTML. The page body sits under `v-pre`, so `{{` needs no Vue escape. */
function esc(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function head(path, n) {
  const buf = Buffer.alloc(n);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, buf, 0, n, 0);
  } finally {
    closeSync(fd);
  }
  return buf;
}

/** Pixel size from a JPEG's start-of-frame segment, or null when there is none. */
function jpegSize(b) {
  for (let i = 2; i + 9 < b.length && b[i] === 0xff; i += 2 + b.readUInt16BE(i + 2)) {
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
    }
  }
  return null;
}

/** Pixel size of a PNG (IHDR), GIF (logical screen) or JPEG, or null for anything else. */
function imageSize(path) {
  if (!existsSync(path)) return null;
  const b = head(path, 24);
  if (b.toString('ascii', 1, 4) === 'PNG') return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.toString('ascii', 0, 3) === 'GIF') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
  if (b.readUInt16BE(0) === 0xffd8) return jpegSize(readFileSync(path));
  return null;
}

/** The size sync.mjs serves: the master scaled down to fit LIMITS, never up. */
function servedSize(size) {
  if (size === null) return null;
  const k = Math.min(1, LIMITS.width / size.w, LIMITS.height / size.h);
  return { w: Math.round(size.w * k), h: Math.round(size.h * k) };
}

/**
 * Width and height for the layout before the file arrives, and a cap that keeps a tall picture inside the
 * screen and a small one at its own size, without distorting either.
 */
function dims(size) {
  return size === null
    ? ''
    : ` width="${size.w}" height="${size.h}" style="aspect-ratio:${size.w}/${size.h}"`;
}

function cap(size) {
  if (size === null) return '';
  const { w, h } = size;
  return ` style="--tg-ar:${w}/${h};--tg-w:${w}px;max-width:min(100%,${w}px,calc(80vh*${w}/${h}))"`;
}

const isClip = (e) => /\.(gif|mp4)$/.test(e.file);

// The first pictures are on the first screen and load at once. The rest carry `data-src`, which
// GalleryViewer swaps in as they come near: native lazy loading fetches a whole screen or two ahead, which
// alone took the first screen past its budget. Without script each picture is still its link, and the
// `<noscript>` a reader would want is rendered as live DOM by Vue on the client, which fetches it anyway.
let eager = 2;
// A 1x1 transparent GIF holds the place, so a checker never reads a waiting picture as a broken one.
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function still(src, alt, size) {
  const a = `alt="${esc(alt)}"${dims(size)} decoding="async"`;
  if (eager-- > 0) return `<img src="${src}" ${a} fetchpriority="high">`;
  return `<img src="${BLANK}" data-src="${BASE}${src}" ${a}>`;
}

function media(e) {
  if (!isClip(e)) {
    const src = `/shots/${webName(e.file)}`;
    const size = servedSize(imageSize(join(SHOTS_DIR, e.file)));
    return { href: src, size, html: still(src, e.title, size) };
  }
  const stem = e.file.replace(/\.(gif|mp4)$/, '');
  const sources = [
    ['webm', 'video/webm'],
    ['mp4', 'video/mp4'],
  ].filter(([ext]) => existsSync(join(SHOTS_DIR, `${stem}.${ext}`)));
  const poster = existsSync(join(SHOTS_DIR, `${stem}.png`)) ? `/shots/${stem}.webp` : null;
  const size =
    servedSize(imageSize(join(SHOTS_DIR, `${stem}.png`))) ?? imageSize(join(SHOTS_DIR, e.file));
  if (sources.length === 0) {
    // No video sibling: the GIF is the clip. It still opens large like any picture.
    return { href: `/shots/${e.file}`, size, html: still(`/shots/${e.file}`, e.title, size) };
  }
  const src = sources
    .map(([ext, type]) => `<source src="/shots/${stem}.${ext}" type="${type}">`)
    .join('');
  // Without a poster the first frame is the only picture there is: GalleryViewer fetches the header for
  // it when the clip comes near.
  const look = poster ? ` poster="${poster}"` : ' data-preload="metadata"';
  return {
    href: `/shots/${stem}.${sources.at(-1)[0]}`,
    size,
    clip: true,
    html: `<video muted loop playsinline preload="none"${look}${dims(size)} aria-label="${esc(e.title)}">${src}</video>`,
  };
}

function figure(e, { caption = true } = {}) {
  const m = media(e);
  const tall = m.size !== null && m.size.h > 1.6 * m.size.w ? ' tg-tall' : '';
  const wide = e.size === 'wide' ? ' tg-wide' : tall;
  const data = [
    ['title', e.title],
    ['text', e.what_it_shows],
    ['dataset', e.dataset],
    ['job', e.job ? `${BASE}/shots/jobs/${e.job}.json` : ''],
  ]
    .filter(([, v]) => v)
    .map(([k, v]) => ` data-${k}="${esc(v)}"`)
    .join('');
  return `<figure class="tg-item${m.clip ? ' tg-clip' : ''}${wide}"${data}>
<a class="tg-open" href="${BASE}${m.href}"${cap(m.size)}>${m.html}${m.clip ? '<span class="tg-badge">Clip</span>' : ''}</a>
${caption ? `<figcaption><span class="tg-title">${esc(e.title)}</span> ${esc(e.what_it_shows)}</figcaption>\n` : ''}</figure>`;
}

function ordered(items) {
  return items
    .map((e, i) => ({ e, i }))
    .sort(
      (a, b) =>
        (a.e.order ?? Number.POSITIVE_INFINITY) - (b.e.order ?? Number.POSITIVE_INFINITY) ||
        a.i - b.i
    )
    .map(({ e }) => e);
}

const intro = existsSync(INTRO) ? readText(INTRO).trim() : '';
// A missing master is check-images.mjs's failure to report; here it would only break the dev page.
const missing = entries.filter((e) => !existsSync(join(SHOTS_DIR, e.file)));
for (const e of missing) console.warn(`gallery.mjs: ${e.file} is in the manifest but not on disk`);
const shown = entries.filter((e) => e.gallery !== false && !missing.includes(e));

/**
 * Entries sharing a `series` are one row of frames under one caption: the first entry's `series_caption`,
 * or its `what_it_shows`. Each frame still opens on its own in the large view.
 */
function series(frames) {
  const first = frames[0];
  return `<div class="tg-series" style="--tg-frames:${frames.length}">
<div class="tg-series__row">
${frames.map((e) => figure(e, { caption: false })).join('\n')}
</div>
<p class="tg-series__caption"><span class="tg-title">${esc(first.title)}</span> ${esc(first.series_caption ?? first.what_it_shows)}</p>
</div>`;
}

// A section reads like a portfolio page: its series, then one lead picture across the width (the entry
// marked `size: "wide"`), then the rest in columns.
const sections = SECTIONS.map((s) => {
  const items = ordered(shown.filter((e) => s.groups.includes(e.group)));
  if (items.length === 0) return '';
  const names = [...new Set(items.filter((e) => e.series).map((e) => e.series))];
  const rows = names.map((n) => series(items.filter((e) => e.series === n)));
  const rest = items.filter((e) => !e.series);
  const lead = rest.filter((e) => e.size === 'wide');
  const others = rest.filter((e) => e.size !== 'wide');
  return `<section class="tg-section" id="${s.id}" aria-labelledby="${s.id}-title">
<h2 id="${s.id}-title">${esc(s.heading)}</h2>
<p class="tg-blurb">${esc(s.blurb)}</p>
${s.intro && intro ? `${intro}\n` : ''}${rows.join('\n')}
<div class="tg-grid">
${[...lead, ...others].map((e) => figure(e)).join('\n')}
</div>
</section>`;
})
  .filter(Boolean)
  .join('\n');

const page = `---
layout: page
title: Gallery
sidebar: false
---

<div class="tg" v-pre>
<header class="tg-head">
<h1>Gallery</h1>
<p>Every picture here was made by the app, most of them by a job file you can run yourself. Select one to
see it large, with the data it shows and the job that made it.</p>
</header>
${sections}
</div>

<GalleryViewer />
`;

writeIfChanged(join(SRC_OUT, 'gallery.md'), page);
// The old per-plate copy under public/gallery/ is no longer produced - the gallery points at /shots/.
rmSync(join(WEBSITE, 'public', 'gallery'), { recursive: true, force: true });

console.log(
  `gallery.mjs: wrote ${shown.length} of ${entries.length} plates to website/src/gallery.md`
);
