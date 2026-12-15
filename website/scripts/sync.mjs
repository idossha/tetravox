#!/usr/bin/env node
/**
 * Pull the repo's Markdown documentation into the VitePress site.
 *
 * docs/*.md (and CONTRIBUTING.md) are the single source of truth for prose - this
 * script never hand-copies their text. It only:
 *   1. strips the old Jekyll frontmatter block,
 *   2. injects VitePress frontmatter (title),
 *   3. rewrites image paths to the copies this script makes under public/,
 *   4. rewrites cross-doc links (Jekyll `{{ site.baseurl }}/X.html` and
 *      bare `docs/X.md`) to the site's own routes,
 *   5. rewrites repo-relative links (`../python`, `../examples/...`) to
 *      GitHub URLs, since the built site does not ship the whole repo tree,
 *   6. escapes bare `<...>` text (Rust/TS generics, placeholders) that is
 *      not one of the few real HTML tags these docs use, so Vue's SFC
 *      compiler does not try to parse it as markup.
 *
 * Output lands in website/src/ - generated, gitignored, rebuilt on every
 * `pnpm dev` / `pnpm build`. Nothing under website/src/ should be hand-edited.
 */
import { readFileSync, mkdirSync, cpSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assetName, readCoreVersion, sdkVersion } from '../../scripts/emit-module-sdk.mjs';
import { encode, mirror, rewriteRasterRefs } from './images.mjs';
import { pruneStale, writeIfChanged } from './write.mjs';

const WEBSITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEBSITE, '..');
const DOCS = join(REPO, 'docs');
const SRC_OUT = join(WEBSITE, 'src');
const PUBLIC = join(WEBSITE, 'public');

const GITHUB_BLOB = 'https://github.com/idossha/tetravox/blob/main/';
const GITHUB_TREE = 'https://github.com/idossha/tetravox/tree/main/';

// path -> is it a directory link (tree) rather than a file (blob)?
const REPO_LINKS = {
  '../python': 'tree',
  '../examples/capture': 'tree',
  '../examples/capture/README.md': 'blob',
  '../examples/capture/showcase.py': 'blob',
  '../examples/capture/screenshot.py': 'blob',
  '../examples/capture/sweep.py': 'blob',
  '../examples/capture/orbit.py': 'blob',
  '../scripts/fetch-data.sh': 'blob',
  '../data/README.md': 'blob',
};

// Links from a document at the repository root (CONTRIBUTING.md) -> where the site has them.
const ROOT_LINKS = {
  'docs/ARCHITECTURE.md': '/developers/architecture',
  'docs/DECISIONS.md': '/developers/decisions',
  'docs/ROADMAP.md': '/developers/roadmap',
  'docs/TESTING.md': '/developers/testing',
  'docs/RELEASING.md': '/developers/releasing',
  'scripts/module-sdk/README.md': '/developers/extensions',
  'SECURITY.md': GITHUB_BLOB + 'SECURITY.md',
  LICENSE: GITHUB_BLOB + 'LICENSE',
};

// Tags this site actually intends as raw HTML (screenshots, side-by-side
// figures). Anything else that looks like `<...>` in these docs is prose -
// Rust/TS generics (`<T>`, `<u8>`), placeholders (`<out>-0000.png`) - never
// meant as a tag, and left alone it makes Vue's SFC compiler choke trying to
// parse it as one (duplicate/invalid attributes, unclosed elements).
const ALLOWED_TAGS = /^\/?(p|div|img|figure|figcaption|kbd|br|video|source)(\s|\/|$)/i;

/**
 * Escape a bare `<...>` span. When `allowRealTags` is true, the handful of
 * tags this site actually uses (`<img>`, `<p align>`, ...) are left alone;
 * every other doc has no real HTML in it at all, so those escape everything.
 */
function escapeStrayAngles(text, allowRealTags) {
  // Protect inline code spans first: markdown-it already escapes their
  // contents safely, and `<`/`>` inside one must not be touched here.
  const codeSpans = [];
  const mark = (i) => ' CS' + i + ' ';
  const protectedText = text.replace(/`[^`\n]*`/g, (m) => {
    codeSpans.push(m);
    return mark(codeSpans.length - 1);
  });

  const escaped = protectedText.replace(/<([^<>\n]*)>/g, (whole, inner) => {
    return allowRealTags && ALLOWED_TAGS.test(inner) ? whole : '&lt;' + inner + '&gt;';
  });

  return escaped.replace(/ CS(\d+) /g, (_, i) => codeSpans[Number(i)]);
}

/** Apply escapeStrayAngles line by line, skipping fenced code blocks whole. */
function sanitizeAngles(body, allowRealTags) {
  const lines = body.split('\n');
  let inFence = false;
  return lines
    .map((line) => {
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        return line;
      }
      return inFence ? line : escapeStrayAngles(line, allowRealTags);
    })
    .join('\n');
}

function stripFrontmatter(source) {
  if (!source.startsWith('---\n')) return source;
  const end = source.indexOf('\n---', 4);
  if (end === -1) return source;
  const rest = source.slice(end + 4);
  return rest.replace(/^\n+/, '');
}

function rewriteLinks(body) {
  let out = body;
  // A path quoted from someone's machine carries their account name; the site shows `you` instead.
  out = out
    .replace(/(?<![\w/.-])\/(Users|home)\/(?!you\/|Shared\/)[\w.-]+\//g, '/$1/you/')
    .replace(/_Users_(?!you_)[\w.-]+?_/g, '_Users_you_');
  // Screenshots referenced relative to docs/ -> the copies this script makes.
  // The docs keep pointing at the committed PNGs (that is what GitHub renders);
  // the site serves the WebP re-encode of the same picture (images.mjs).
  out = out.replaceAll('screenshots/2026-08-29/', '/shots/');
  out = rewriteRasterRefs(out, '/shots/');
  // Jekyll cross-doc links. Must run before the generic `{{ }}` escape below,
  // since it matches these exact `{{ site.baseurl }}` strings.
  out = out.replaceAll('{{ site.baseurl }}/AUTOMATION.html', '/automation');
  out = out.replaceAll('{{ site.baseurl }}/ARCHITECTURE.html', '/developers/architecture');
  out = out.replaceAll('{{ site.baseurl }}/TESTING.html', '/developers/testing');
  // AUTOMATION.md's internals half is its own page (splitAutomation() below).
  out = out.replaceAll(
    '`docs/AUTOMATION.md` §5',
    '[Automation internals](/developers/automation-internals) §5'
  );
  out = out.replaceAll('docs/AUTOMATION.md', '/automation');
  out = out.replaceAll('docs/TESTING.md', '/developers/testing');
  out = out.replaceAll('](ARCHITECTURE.md)', '](/developers/architecture)');
  out = out.replaceAll('](TESTING.md)', '](/developers/testing)');
  out = out.replaceAll(
    '](AUTOMATION.md#native-scene-api)',
    '](/developers/automation-internals#native-scene-api)'
  );
  out = out.replaceAll('](MANAGED-MODE.md)', '](/developers/managed-mode)');
  // CONTRIBUTING.md links by repository path, which GitHub renders: here each becomes its page, and a
  // file the site has no page for becomes its GitHub URL.
  out = out.replace(/\]\(website\/developers\/([a-z-]+)\.md/g, '](/developers/$1');
  for (const [path, to] of Object.entries(ROOT_LINKS))
    out = out.replaceAll(`](${path})`, `](${to})`);
  // USER_GUIDE.md cross-links to its own other sections, once split into
  // one page per topic under /guide/ (see splitGuide() below).
  out = out.replace(/\{\{ site\.baseurl \}\}\/guide\/([a-z0-9-]+)\.html/g, '/guide/$1');
  // Repo-relative links the site does not ship as pages.
  for (const [repoPath, kind] of Object.entries(REPO_LINKS)) {
    const url = (kind === 'tree' ? GITHUB_TREE : GITHUB_BLOB) + repoPath.replace(/^\.\.\//, '');
    out = out.split('](' + repoPath + ')').join('](' + url + ')');
  }
  // Leftover Jekyll `{% raw %}...{% endraw %}` guards around literal GitHub
  // Actions `${{ ... }}` expressions (e.g. a workflow matrix). VitePress
  // compiles every page as a Vue template, where bare `{{ }}` is mustache
  // interpolation - Vue tries to evaluate the GitHub Actions expression as
  // JS and chokes. Drop the now-meaningless Jekyll tags and entity-escape
  // the braces so they render as literal text instead of being evaluated.
  out = out.replaceAll('{% raw %}', '').replaceAll('{% endraw %}', '');
  // Function replacers, not literal replacement strings: a literal '$&' in a
  // string replacement is itself a special "insert the match" token in
  // JS's replace/replaceAll, which would silently reintroduce the `{{`.
  // Fenced code is compiled with v-pre, so it keeps its braces; escaping there printed the entities.
  out = mapProse(out, (line) =>
    line.replaceAll('${{', () => '$&#123;&#123;').replaceAll('}}', () => '&#125;&#125;')
  );
  return out;
}

/**
 * `sections`: 'bare' links every §N in the text to the architecture page that holds it (the contract and the
 * decision log, which cite nothing else bare); 'explicit' links only a §N that follows `ARCHITECTURE.md`,
 * because other documents use § for their own sections too. `meta` is extra frontmatter (prev/next), and
 * `tail` is raw Vue appended after escaping.
 */
let pageCount = 0;
function writePage({
  outPath,
  title,
  raw,
  allowRealTags = false,
  search = true,
  sections = 'explicit',
  meta = '',
  tail = '',
}) {
  const body = sanitizeAngles(rewriteLinks(linkSections(raw, sections === 'bare')), allowRealTags);
  const frontmatter =
    '---\ntitle: ' + title + (search ? '' : '\nsearch: false') + meta + '\n---\n\n';
  writeIfChanged(outPath, frontmatter + body + tail);
  pageCount++;
}

function writeDoc({ srcPath, outPath, title, allowRealTags = false, search = true }) {
  const raw = stripFrontmatter(readFileSync(srcPath, 'utf8'));
  writePage({ outPath, title, raw, allowRealTags, search });
}

// -------------------------------------------------------------------- assets
// The whole capture set, subdirectories and all (hero/, brain/, modalities/, features/,
// motion/, ui/), so a doc's `screenshots/2026-08-29/hero/x.png` becomes
// `/shots/hero/x.png` on the site - see rewriteLinks() above.
const SHOTS_SRC = join(DOCS, 'screenshots', '2026-08-29');
mkdirSync(join(PUBLIC, 'shots'), { recursive: true });
if (existsSync(SHOTS_SRC)) {
  // Markdown is filtered out: VitePress' srcDir is the website root, so a
  // .md file landing under public/ is picked up as a page and its
  // repo-relative links fail the dead-link check. The scripts that build the set stay in the repository.
  const { encoded, bytes } = await mirror(SHOTS_SRC, join(PUBLIC, 'shots'), {
    filter: (src) => !/\.(md|py|sh)$|__pycache__|\.DS_Store$/.test(src),
  });
  console.log(
    `sync.mjs: ${encoded} screenshots re-encoded to WebP (${Math.round(bytes / 1024 / 1024)} MB served)`
  );
} else {
  console.warn('sync.mjs: ' + SHOTS_SRC + ' does not exist yet - no screenshots copied');
}

mkdirSync(join(PUBLIC, 'media'), { recursive: true });
for (const asset of [
  'showcase.mp4',
  // The two figures that moved out of `website/public/` on 2026-08-31: a page referencing one of
  // them is a red `check-images` (and a broken image on the site) until it is copied here.
  'sample-data-dialog.png',
  'seeg-extension-p077.png',
  'tract-tools-network.png',
]) {
  const from = join(DOCS, 'media', asset);
  if (existsSync(from)) cpSync(from, join(PUBLIC, 'media', asset));
}

// The stills that belong to no capture set — the Sample Data dialog and the extensions' panels —
// live beside the film in docs/media/ and are served from the site root as WebP (images.mjs).
for (const asset of [
  'sample-data-dialog.png',
  'seeg-extension-p077.png',
  'tract-tools-network.png',
]) {
  const from = join(DOCS, 'media', asset);
  if (existsSync(from)) await encode(from, join(PUBLIC, asset.replace(/\.png$/, '.webp')));
}

// ------------------------------------------------- architecture and decisions
// ARCHITECTURE.md (about 63,000 words) and DECISIONS.md (about 96,000) read whole on GitHub, but as one
// page each they were megabytes of HTML that a browser struggled to scroll and nobody could navigate.
// The contract becomes one page per `## ` chapter, named by its section number because the contract
// forbids renumbering: §7 is /developers/architecture-7, §6.5 /developers/architecture-6-5. Every
// numbered heading gets the id `s7-1`, and every §7.1 in the text links to it (linkSections).
// The failure this prevents: a chapter added to the contract with no line in ARCH_CHAPTERS stops the
// build here, rather than appearing on no index; a § that names no heading stays plain text.
const ARCH_CHAPTERS = {
  1: 'Electron, a WebGL2 engine of its own and single-threaded Rust in WebAssembly; what was rejected, and the non-goals.',
  2: 'Where each crate and package lives in the two workspaces.',
  3: 'World space is scanner RAS millimetres; voxel, FreeSurfer and MNI coordinates and how they map onto it.',
  4: 'The scene types every part speaks: datasets, layers, views, the saved scene file and the engine facade.',
  5: 'Main, renderer and one worker per dataset: what crosses each boundary, cancellation, and what main may read or write.',
  6: 'The public Rust signatures: readers, geometry and tractograms.',
  6.5: 'The request and reply envelope between the engine and a dataset worker, and every operation.',
  7: 'How the engine draws: antialiasing, GPU capabilities, passes, picking, the slice, raycast, mesh and tract shaders, interaction and colour maps.',
  8: 'The interface: everything it does goes through the engine API, plus its regions, panels, dialogs and files.',
  9: 'The speed and memory bars that measured figures are read against.',
  10: 'Language, lint and commit conventions for TypeScript and Rust.',
  11: 'Why every rendering feature ships hand-computed pixel values and a golden image, and how goldens are made.',
  12: 'The CI jobs, environment pitfalls, the interface and dependency freeze, and in-app updates.',
  13: 'What an extension is, how it persists, its interface, keys, tests and automation, and how it is downloaded.',
};

const archPage = (chapter) => '/developers/architecture-' + chapter.replace('.', '-');
const sectionId = (num) => 's' + num.replaceAll('.', '-');

/** Map every line through `fn(line, fenced)`, where `fenced` says it is inside (or opens/closes) a code fence. */
function mapLines(body, fn) {
  let fence = false;
  return body
    .split('\n')
    .map((line) => {
      const marker = /^\s*```/.test(line);
      if (marker) fence = !fence;
      return fn(line, fence || marker);
    })
    .join('\n');
}

/** Map only the lines outside fenced code. */
const mapProse = (body, fn) => mapLines(body, (line, fenced) => (fenced ? line : fn(line)));

function readArchitecture() {
  const raw = stripFrontmatter(readFileSync(join(DOCS, 'ARCHITECTURE.md'), 'utf8'));
  const preamble = [];
  const chapters = [];
  const sections = new Map(); // '7.1' -> '7', the chapter whose page holds it
  mapLines(raw, (line, fenced) => {
    const heading = !fenced && /^(#{2,4}) (\d+(?:\.\d+)*)\.?\s+(.*)$/.exec(line);
    if (!fenced && line.startsWith('## ')) {
      if (!heading)
        throw new Error(`sync.mjs: ARCHITECTURE.md has an unnumbered chapter "${line}"`);
      if (!ARCH_CHAPTERS[heading[2]]) {
        throw new Error(`sync.mjs: ARCHITECTURE.md §${heading[2]} has no line in ARCH_CHAPTERS`);
      }
      chapters.push({ num: heading[2], title: heading[3], lines: [] });
    }
    if (heading) sections.set(heading[2], chapters.at(-1).num);
    (chapters.length ? chapters.at(-1).lines : preamble).push(line);
    return line;
  });
  return { preamble: preamble.join('\n'), chapters, sections };
}

const ARCH = readArchitecture();

/** The page (and anchor) of section `num`, or of the nearest numbered heading above it. */
function sectionHref(num) {
  for (let n = num; n; n = n.includes('.') ? n.slice(0, n.lastIndexOf('.')) : '') {
    const chapter = ARCH.sections.get(n);
    if (chapter) return archPage(chapter) + (n === chapter ? '' : '#' + sectionId(n));
  }
  return null;
}

/** Turn §N references into links (see writePage). Code spans and fences are left alone. */
function linkSections(body, bare) {
  return mapProse(body, (line) => {
    if (!line.includes('§')) return line;
    const spans = [];
    const text = line.replace(/`[^`\n]*`/g, (m) => `\uE000${spans.push(m) - 1}\uE000`);
    const restore = (s) => s.replace(/\uE000(\d+)\uE000/g, (_, i) => spans[i]);
    const linked = text.replace(/§(\d+(?:\.\d+)*)/g, (ref, num, at) => {
      const before = restore(text.slice(0, at));
      const doc = /([\w-]+)\.md`?(?:['’]s)?\s*$/.exec(before)?.[1];
      if (doc ? doc !== 'ARCHITECTURE' : !bare) return ref;
      if (/\[[^\]]*$/.test(before)) return ref; // already inside a link's text
      const href = sectionHref(num);
      return href ? `[${ref}](${href})` : ref;
    });
    return restore(linked);
  });
}

// The § rules on fixed text, so an edit that breaks one stops the build instead of every link.
for (const [text, bare, want] of [
  [
    '§7.1 and §6.5.2',
    true,
    '[§7.1](/developers/architecture-7#s7-1) and [§6.5.2](/developers/architecture-6-5#s6-5-2)',
  ],
  ['§7.0.99', true, '[§7.0.99](/developers/architecture-7#s7-0)'],
  ['`docs/TESTING.md` §2 and `§5`', true, '`docs/TESTING.md` §2 and `§5`'],
  ['TESTING §2.1', false, 'TESTING §2.1'],
  [
    '`docs/ARCHITECTURE.md` §13',
    false,
    '`docs/ARCHITECTURE.md` [§13](/developers/architecture-13)',
  ],
]) {
  const got = linkSections(text, bare);
  if (got !== want) throw new Error(`sync.mjs: linkSections(${JSON.stringify(text)}) gave ${got}`);
}
for (const num of Object.keys(ARCH_CHAPTERS)) {
  if (!ARCH.chapters.some((c) => c.num === num)) {
    throw new Error(`sync.mjs: ARCH_CHAPTERS has §${num}, which ARCHITECTURE.md no longer has`);
  }
}

const prevNext = (prev, next) =>
  (prev ? `\nprev:\n  text: '${prev.text}'\n  link: ${prev.link}` : '\nprev: false') +
  (next ? `\nnext:\n  text: '${next.text}'\n  link: ${next.link}` : '\nnext: false');

function writeArchitecture() {
  const pages = ARCH.chapters.map((c) => ({
    ...c,
    text: `§${c.num} ${c.title.replace(/'/g, "''")}`,
    link: archPage(c.num),
  }));
  const index = { text: 'Architecture', link: '/developers/architecture' };
  const rows = pages
    .map(
      (p) => `| [§${p.num} ${p.title.replace(/\|/g, '\\|')}](${p.link}) | ${ARCH_CHAPTERS[p.num]} |`
    )
    .join('\n');
  // Links into the single-page contract (`/developers/architecture#_7-1-gl-kit-…`, VitePress's own
  // heading ids) still arrive: the number at the front of the old id is the section.
  const moved = Object.fromEntries(
    [...ARCH.sections.keys()].map((n) => [n.replaceAll('.', '-'), sectionHref(n)])
  );
  writePage({
    outPath: join(SRC_OUT, 'developers', 'architecture.md'),
    title: 'Architecture',
    raw:
      ARCH.preamble.replace(/\n---\s*$/, '\n') +
      '\n## Chapters\n\n| Chapter | What it settles |\n|---|---|\n' +
      rows +
      '\n',
    sections: 'bare',
    meta: prevNext(null, pages[0]),
    tail:
      "\n<script setup>\nimport { onMounted } from 'vue';\nimport { withBase } from 'vitepress';\n" +
      `const MOVED = ${JSON.stringify(moved)};\n` +
      'onMounted(() => {\n  const to = MOVED[/^#_(\\d+(?:-\\d+)*)-/.exec(location.hash)?.[1]];\n' +
      '  if (to) location.replace(withBase(to));\n});\n</script>\n',
  });
  pages.forEach((page, i) => {
    const raw = page.lines
      .join('\n')
      .replace(/\n---\s*$/, '\n')
      .replace(/^## /, '# ');
    writePage({
      outPath: join(SRC_OUT, 'developers', `architecture-${page.num.replace('.', '-')}.md`),
      title: `§${page.num} ${page.title.replace(/[`*]/g, '').replace(/:/g, ' -')}`,
      // One level up, so the chapter is the page's h1 and its sections its h2s, each with its § id.
      raw: mapProse(raw, (line) => {
        const h = /^(#{3,4}) (\d+(?:\.\d+)*)(\.?\s.*)$/.exec(line);
        if (h) return `${h[1].slice(1)} ${h[2]}${h[3]} {#${sectionId(h[2])}}`;
        return /^#{3,6} /.test(line) ? line.slice(1) : line;
      }),
      sections: 'bare',
      meta: prevNext(i === 0 ? index : pages[i - 1], pages[i + 1]),
    });
  });
  writeIfChanged(
    join(SRC_OUT, 'developers', 'architecture-chapters.json'),
    JSON.stringify(
      // The sidebar keeps a chapter's name and drops its qualifier: "§7 Engine", not "… — rendering contract".
      pages.map((p) => ({
        text: `§${p.num} ${p.title.replace(/\s*(—.*|\(.*\))$/, '').replace(/\s*\(.*\)$/, '')}`,
        link: p.link,
      })),
      null,
      1
    )
  );
}

// The decision log is one entry per `## ` heading, all of 2026 so far, so a year would be one page:
// it is split by month, with an index listing every entry. It stays out of search (config.ts): a log of
// why would bury every answer about how.
const MONTHS =
  'January February March April May June July August September October November December';

function writeDecisions() {
  const raw = stripFrontmatter(readFileSync(join(DOCS, 'DECISIONS.md'), 'utf8'));
  const firstEntry = raw.search(/^- \d{4}-\d{2}-\d{2}/m);
  const intro = raw
    .slice(0, firstEntry)
    .replace(/^# .*\n/, '')
    .trim();
  const months = new Map(); // '2026-08' -> { lines, entries }
  let month = null;
  const perDay = new Map();
  mapLines(raw.slice(firstEntry), (line, fenced) => {
    if (!fenced && line.startsWith('## ')) {
      const date = /(\d{4})-(\d{2})-(\d{2})/.exec(line);
      if (!date) throw new Error(`sync.mjs: DECISIONS.md entry "${line}" has no date`);
      month = `${date[1]}-${date[2]}`;
      const n = (perDay.get(date[0]) ?? 0) + 1;
      perDay.set(date[0], n);
      const id = `d${date[0]}-${n}`;
      if (!months.has(month)) months.set(month, { lines: [], entries: [] });
      months.get(month).entries.push({ title: line.slice(3).trim(), id });
      line = `${line} {#${id}}`;
    }
    // The undated-heading bullets at the top belong with the first month's entries.
    month ??= /^- (\d{4}-\d{2})/.exec(line)?.[1] ?? null;
    if (month && !months.has(month)) months.set(month, { lines: [], entries: [] });
    months.get(month).lines.push(line);
    return line;
  });
  const pages = [...months].map(([key, m]) => {
    const [y, mo] = key.split('-');
    return {
      key,
      ...m,
      text: `${MONTHS.split(' ')[mo - 1]} ${y}`,
      link: `/developers/decisions-${key}`,
    };
  });
  const index = { text: 'Decisions', link: '/developers/decisions' };
  const list = pages
    .map(
      (p) =>
        `## ${p.text}\n\n` +
        p.entries
          .map((e) => `- [${e.title.replace(/[[\]]/g, '\\$&')}](${p.link}#${e.id})`)
          .join('\n')
    )
    .join('\n\n');
  writePage({
    outPath: join(SRC_OUT, 'developers', 'decisions.md'),
    title: 'Decisions',
    raw: `# Decision log\n\n${intro}\n\nOne page per month. Every entry since the first:\n\n${list}\n`,
    search: false,
    meta: prevNext(null, pages[0]),
  });
  pages.forEach((p, i) => {
    writePage({
      outPath: join(SRC_OUT, 'developers', `decisions-${p.key}.md`),
      title: `Decisions, ${p.text}`,
      raw: `# Decisions, ${p.text}\n\n` + p.lines.join('\n'),
      sections: 'bare',
      search: false,
      meta: prevNext(i === 0 ? index : pages[i - 1], pages[i + 1]),
    });
  });
}

// ---------------------------------------------------------------------- docs
const DOC_PAGES = [
  // No real HTML in these (verified: only Rust/TS generics and placeholder
  // text look like tags), so every `<...>` is escaped. USER_GUIDE.md and
  // AUTOMATION.md keep their figure tags and are written by the splits below.
  // ARCHITECTURE.md and DECISIONS.md are split into pages below.
  { src: 'TESTING.md', out: 'developers/testing.md', title: 'Testing' },
  { src: 'BENCHMARKS.md', out: 'developers/benchmarks.md', title: 'Benchmarks' },
  { src: 'ROADMAP.md', out: 'developers/roadmap.md', title: 'Roadmap' },
  { src: 'RELEASING.md', out: 'developers/releasing.md', title: 'Releasing' },
  { src: 'MANAGED-MODE.md', out: 'developers/managed-mode.md', title: 'Managed mode' },
];

for (const page of DOC_PAGES) {
  writeDoc({ srcPath: join(DOCS, page.src), outPath: join(SRC_OUT, page.out), title: page.title });
}
writeArchitecture();
writeDecisions();

// -------------------------------------------------------- automation (split)
// docs/AUTOMATION.md reads whole on GitHub. The site shows §1, a figure from a script, in the Guide;
// the rest is reference and goes under Developers: the job file and the Python client (§2-3), then how
// it is built, its tests, the showcase and the host-facing scene APIs (§4 on). A reader who came to
// make one figure is not handed eleven tables.
const AUTOMATION_PAGES = [
  {
    out: 'automation.md',
    title: 'Automation & Python',
    lead: '',
    meta: prevNext(
      { text: 'Screenshots & video', link: '/guide/screenshots-video' },
      { text: 'Extensions', link: '/extensions' }
    ),
  },
  {
    from: '## 2. The job file',
    out: 'developers/job-file.md',
    title: 'Job file & Python client',
    lead: '# Job file & Python client\n\nThe reference behind [Automation & Python](/automation): every key of a job file and every method of the Python client.\n',
  },
  {
    from: '## 4. How it is put together',
    out: 'developers/automation-internals.md',
    title: 'Automation internals',
    lead: '# Automation internals\n\nHow [Automation & Python](/automation) is built and tested, and the scene interfaces a host application uses.\n',
  },
];

// The id of a heading on GitHub and in VitePress.
const githubId = (h) =>
  h
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s/g, '-');
const siteId = (h) =>
  h
    .toLowerCase()
    .replace(/[^\w]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^(\d)/, '_$1');

function splitAutomation() {
  const raw = stripFrontmatter(readFileSync(join(DOCS, 'AUTOMATION.md'), 'utf8'));
  const starts = AUTOMATION_PAGES.map(({ from }) => (from ? raw.indexOf(`\n${from}\n`) : 0));
  starts.forEach((at, i) => {
    if (at === -1) {
      throw new Error(`sync.mjs: AUTOMATION.md has no "${AUTOMATION_PAGES[i].from}" to split at`);
    }
  });
  const pages = AUTOMATION_PAGES.map((page, i) => ({
    ...page,
    link: '/' + page.out.replace(/\.md$/, ''),
    body: raw.slice(starts[i], starts[i + 1]),
  }));

  const headings = new Map(); // id on GitHub -> { link, id } on the site
  for (const { body, link } of pages) {
    mapProse(body, (line) => {
      const text = /^#{2,6} (.*)$/.exec(line)?.[1];
      if (text) headings.set(githubId(text), { link, id: siteId(text) });
      return line;
    });
  }
  // A link to another part of the document, which GitHub follows in the page.
  const relink = (body, here) =>
    mapProse(body, (line) =>
      line.replace(/\]\(#([^)]+)\)/g, (_, anchor) => {
        const to = headings.get(anchor);
        if (!to)
          throw new Error(`sync.mjs: AUTOMATION.md links to #${anchor}, which no heading has`);
        return `](${to.link === here ? '' : to.link}#${to.id})`;
      })
    );
  // All of it was one page: an old link to a heading that moved still arrives.
  const moved = Object.fromEntries(
    [...headings.values()].filter((h) => h.link !== pages[0].link).map((h) => [h.id, h.link])
  );
  for (const { out, title, lead, body, link, meta } of pages) {
    writePage({
      outPath: join(SRC_OUT, ...out.split('/')),
      title,
      // §1 is the whole of its page, so there its number says nothing; its address stays.
      raw:
        lead +
        relink(body, link)
          .replace(/\n---\s*$/, '\n')
          .replace(/^## 1\. (.*)$/m, (h, text) => `## ${text} {#${siteId(h.slice(3))}}`),
      meta,
      allowRealTags: true,
      tail:
        link === pages[0].link
          ? "\n<script setup>\nimport { onMounted } from 'vue';\nimport { withBase } from 'vitepress';\n" +
            `const MOVED = ${JSON.stringify(moved)};\n` +
            'onMounted(() => {\n  const to = MOVED[decodeURIComponent(location.hash.slice(1))];\n' +
            '  if (to) location.replace(withBase(to) + location.hash);\n});\n</script>\n'
          : '',
    });
  }
}

splitAutomation();

// ------------------------------------------------------------- guide (split)
// docs/USER_GUIDE.md is the single source of truth for guide content, but the
// site gives each ## section its own sidebar page (16 short, scannable pages
// beat one long one). Split on top-level `## ` headings; the intro prose
// before the first heading becomes the "Opening data & formats" page's lead
// paragraph is NOT dropped here - it stays with the doc's own H1, which this
// script does not carry into any split page (each split page gets its own
// title from GUIDE_PAGES instead, matching the site's existing convention).
const GUIDE_PAGES = [
  { heading: 'Opening data & formats', slug: 'opening-data' },
  { heading: 'The panes', slug: 'panes' },
  { heading: 'Compare', slug: 'compare' },
  { heading: 'Volume layers', slug: 'volume-layers' },
  { heading: 'Atlases & regions', slug: 'atlases-regions' },
  { heading: 'Meshes', slug: 'meshes' },
  { heading: 'Tractograms', slug: 'tractograms' },
  { heading: 'Surfaces & annotations', slug: 'surfaces-annotations' },
  { heading: 'Points & electrodes', slug: 'points-electrodes' },
  { heading: 'Measurements & annotations', slug: 'measurements' },
  { heading: 'Beyond the brain', slug: 'beyond-the-brain' },
  { heading: 'Extensions', slug: 'extensions' },
  { heading: 'sEEG contacts', slug: 'seeg-contacts' },
  { heading: 'Coordinates', slug: 'coordinates' },
  { heading: 'Themes & settings', slug: 'themes-settings' },
  { heading: 'Scenes', slug: 'scenes' },
  { heading: 'Screenshots & video', slug: 'screenshots-video' },
  { heading: 'Keyboard shortcuts', slug: 'keyboard-shortcuts' },
  { heading: 'Troubleshooting', slug: 'troubleshooting' },
];

function splitGuide() {
  const raw = readFileSync(join(DOCS, 'USER_GUIDE.md'), 'utf8');
  const body = stripFrontmatter(raw);
  // The doc opens with an `# H1` and an intro (kept only on the first split
  // page, "Opening data & formats", so a reader who lands there still gets
  // the one-paragraph "what is this" instead of jumping straight into
  // format details).
  const firstHeadingIdx = body.indexOf('\n## Opening data & formats');
  const intro = body
    .slice(0, firstHeadingIdx)
    .replace(/^# .*\n/, '')
    .trim();

  const sections = body.split(/\n(?=## )/g).filter((s) => s.startsWith('## '));
  const bySlug = new Map();
  for (const section of sections) {
    const heading = section.slice(3, section.indexOf('\n')).trim();
    const page = GUIDE_PAGES.find((p) => p.heading === heading);
    if (!page) {
      throw new Error(
        `sync.mjs: USER_GUIDE.md has an unmapped section "${heading}" - add it to GUIDE_PAGES`
      );
    }
    // Drop the `## Heading` line itself - the page's own title (frontmatter)
    // already says it, and VitePress' outline shows H2s within the page.
    const content = section.slice(section.indexOf('\n') + 1).trim();
    bySlug.set(page.slug, content);
  }
  for (const page of GUIDE_PAGES) {
    if (!bySlug.has(page.slug)) {
      throw new Error(`sync.mjs: USER_GUIDE.md is missing its "${page.heading}" section`);
    }
  }

  for (const page of GUIDE_PAGES) {
    const raw =
      page.slug === 'opening-data' ? intro + '\n\n' + bySlug.get(page.slug) : bySlug.get(page.slug);
    const body = sanitizeAngles(rewriteLinks(raw), true);
    const frontmatter = '---\ntitle: ' + page.heading + '\n---\n\n';
    const outPath = join(SRC_OUT, 'guide', page.slug + '.md');
    writeIfChanged(outPath, frontmatter + '# ' + page.heading + '\n\n' + body);
  }
}

splitGuide();

// CONTRIBUTING.md is written for people. AGENTS.md (rules for coding agents, with the maintainer's own
// paths in them) used to be published here; it stays in the repository and is linked from this page.
writeDoc({
  srcPath: join(REPO, 'CONTRIBUTING.md'),
  outPath: join(SRC_OUT, 'developers', 'contributing.md'),
  title: 'Contributing',
});

// The extension SDK's README is the tutorial for writing one. emit-module-sdk.mjs fills the same
// placeholders when it packages the SDK, so the page names the release the site was built from.
const hostApi = /MODULE_HOST_VERSION = (\d+)/.exec(
  readFileSync(join(REPO, 'packages/app/src/modules/manifest-types.ts'), 'utf8')
)?.[1];
if (hostApi === undefined) throw new Error('sync.mjs: no MODULE_HOST_VERSION in manifest-types.ts');
const coreVersion = readCoreVersion(REPO);
writePage({
  outPath: join(SRC_OUT, 'developers', 'extensions.md'),
  title: 'Write an extension',
  raw: readFileSync(join(REPO, 'scripts/module-sdk/README.md'), 'utf8')
    .replace(/^# .*$/m, '# Write an extension')
    // The package's own opening describes the tarball; on the site, say which release it matches.
    .replace(
      /^Host API .*\n\nThis package is[\s\S]*?\n\n/m,
      'This page follows the extension SDK of Tetravox {{CORE_VERSION}}, host API {{HOST_API}}. The same text is the README inside the SDK package.\n\n'
    )
    .replaceAll('{{HOST_API}}', hostApi)
    .replaceAll('{{CORE_VERSION}}', coreVersion)
    .replaceAll('{{ASSET}}', assetName(Number(hostApi), coreVersion))
    .replaceAll('{{SDK_VERSION}}', sdkVersion(Number(hostApi), coreVersion)),
});

// Pages are written only when they change and stale ones are removed at the end, so a running dev server
// never sees the generated tree disappear. gallery.mjs owns gallery.md.
pruneStale(SRC_OUT, ['gallery.md']);

console.log('sync.mjs: wrote ' + pageCount + ' pages to website/src/, copied shots + media');
