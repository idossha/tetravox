<script setup lang="ts">
import { computed, ref } from 'vue';
import { withBase } from 'vitepress';
import { PARTS, type Part, type PartId } from './parts';

const active = ref<PartId>('worker');
const part = computed<Part>(() => PARTS.find((p) => p.id === active.value)!);

// The drawing is 1040 x 360 units; the buttons sit on it in percentages so they scale with it.
const W = 1040;
const H = 360;
const at = (p: Part) =>
  p.box && {
    left: `${(p.box[0] / W) * 100}%`,
    top: `${(p.box[1] / H) * 100}%`,
    width: `${(p.box[2] / W) * 100}%`,
    height: `${(p.box[3] / H) * 100}%`,
  };
// In the narrow list the detail sits below every part, so a tap brings it into view.
function choose(id: PartId) {
  active.value = id;
  if (matchMedia('(max-width: 760px)').matches) {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    document
      .getElementById('map-detail')
      ?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  }
}
const lit = (id: PartId) => (active.value === id ? 'lit' : undefined);
const href = (to: string) => (to.startsWith('http') ? to : withBase(to));

const ways = [
  {
    id: 'fix',
    title: 'Fix something',
    touch: 'The file the bug lives in, and a test that fails without your fix.',
    proof:
      '<code>pnpm test</code>, plus <code>pnpm e2e</code> when the fix changes what is drawn or how the window behaves.',
    size: 'Small. Most fixes stay inside one package.',
    read: [
      ['Build from source', '/developers/building'],
      ['Contributing', '/developers/contributing'],
      ['Roadmap', '/developers/roadmap'],
    ],
  },
  {
    id: 'format',
    title: 'Add a file format',
    touch:
      'A reader and its sniffing in <code>crates/tvx-nifti</code> or <code>crates/tvx-mesh-io</code>, its WebAssembly binding, the worker protocol, the Open dialog’s filters, and a fixture written by <code>scripts/gen-fixtures.py</code>.',
    proof:
      'Rust tests against <code>testdata/manifest.json</code>, whose numbers another library read back, and a real-data test that skips when the data is absent.',
    size: 'Large. Adding VTK, OFF and MEDIT touched 35 files across Rust, TypeScript and the contract.',
    read: [
      ['Rust crates (§6)', '/developers/architecture-6'],
      ['Testing', '/developers/testing'],
    ],
  },
  {
    id: 'extension',
    title: 'Write an extension',
    touch:
      'Your own repository, built against <code>@tetravox/module-sdk</code>. Nothing in this one. Users install it from File ▸ Extensions…',
    proof: 'Your own tests, and a check that your bundle is one file with no imports.',
    size: 'Medium. The smallest one that works is about 30 lines of code; a full example is about 270.',
    read: [
      ['Write an extension', '/developers/extensions'],
      ['Extensions (§13)', '/developers/architecture-13'],
    ],
  },
  {
    id: 'drive',
    title: 'Drive it from a script, or ship it inside your application',
    touch:
      'Nothing in the app. A job file run with <code>--job</code>, the Python client, a scene request, or managed mode, which lets your application install and update its own copy.',
    proof:
      'The exit status and <code>job-result.json</code>; managed mode answers with a receipt file.',
    size: 'Small for a script. Managed mode is a versioned protocol you implement on your side.',
    read: [
      ['Job file & Python client', '/developers/job-file'],
      ['Automation internals', '/developers/automation-internals'],
      ['Managed mode', '/developers/managed-mode'],
    ],
  },
  {
    id: 'render',
    title: 'Improve rendering',
    touch:
      '<code>packages/engine/src/render</code> and <code>gl/</code>, a test page in <code>packages/engine/test/pages</code> and its spec in <code>test/e2e</code>.',
    proof:
      'Pixel values you computed by hand on a synthetic scene, read back from the drawing buffer. Then a golden image, rendered on Linux under SwiftShader in CI.',
    size: 'Medium to large, and the most careful review. Read the GPU pitfalls first.',
    read: [
      ['Engine (§7)', '/developers/architecture-7'],
      ['Rendering verification (§11)', '/developers/architecture-11'],
      ['Testing', '/developers/testing'],
    ],
  },
];
</script>

<template>
  <div class="dev">
    <header>
      <h1>Build on Tetravox</h1>
      <p class="lead">
        Rust compiled to WebAssembly reads files and does the geometry, a WebGL2 engine written for
        the app draws, and Electron holds the window. The parts talk through a few interfaces that
        are frozen by a written contract.
      </p>
      <p class="ways-line">
        You could
        <a href="#fix">fix something</a>, <a href="#format">add a file format</a>,
        <a href="#extension">write an extension</a>, <a href="#drive">drive it from a script</a> or
        <a href="#render">improve rendering</a>. A fix, a format or rendering work starts with
        <a :href="withBase('/developers/building')">building it from source</a>; an extension or a
        script needs only the released app.
      </p>
    </header>

    <section class="map" aria-labelledby="map-title">
      <h2 id="map-title">How a file becomes a picture</h2>
      <p class="hint">Point at a part, or tap it, to see what it does and the rule it keeps.</p>

      <div class="canvas">
        <svg viewBox="0 0 1040 360" aria-hidden="true" focusable="false">
          <defs>
            <marker
              id="tip"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M0 0L8 4L0 8z" />
            </marker>
          </defs>
          <rect class="thread" x="684" y="8" width="192" height="218" rx="10" />
          <text class="note" x="688" y="246">the UI thread</text>
          <text class="end" x="0" y="185">Your file</text>
          <path class="edge" d="M72 180H98" marker-end="url(#tip)" />
          <path :class="['edge', lit('scheme')]" d="M260 180H398" marker-end="url(#tip)" />
          <path
            :class="['edge', lit('protocol')]"
            d="M582 180H698"
            marker-start="url(#tip)"
            marker-end="url(#tip)"
          />
          <path
            :class="['edge', lit('bindings')]"
            d="M490 212V274"
            marker-start="url(#tip)"
            marker-end="url(#tip)"
          />
          <path :class="['edge', lit('api')]" d="M780 86V148" marker-end="url(#tip)" />
          <path :class="['edge', lit('host')]" d="M920 54H862" marker-end="url(#tip)" />
          <path
            :class="['edge', lit('ipc')]"
            d="M180 148V54H698"
            marker-start="url(#tip)"
            marker-end="url(#tip)"
          />
          <path class="edge" d="M862 180H912" marker-end="url(#tip)" />
          <text class="end" x="920" y="185">A picture</text>
        </svg>

        <button
          v-for="p in PARTS"
          :key="p.id"
          type="button"
          :class="['part', p.kind, { on: active === p.id, mono: /[./]/.test(p.name) }]"
          :style="at(p)"
          :aria-pressed="active === p.id"
          aria-controls="map-detail"
          @click="choose(p.id)"
          @focus="active = p.id"
          @pointerenter="active = p.id"
        >
          <span class="name">{{ p.name }}</span>
          <span class="sub">{{ p.sub }}</span>
        </button>
      </div>

      <div id="map-detail" class="detail" aria-live="polite">
        <h3>
          {{ part.name }} <span>{{ part.sub }}</span>
        </h3>
        <p v-html="part.does" />
        <p class="rule"><strong>The rule.</strong> <span v-html="part.rule" /></p>
        <p class="refs">
          Code:
          <template v-for="(c, i) in part.code" :key="c">
            <template v-if="i">, </template
            ><a :href="href(c[1])"
              ><code>{{ c[0] }}</code></a
            >
          </template>
          <br />
          Read:
          <template v-for="(r, i) in part.read" :key="r[1]">
            <template v-if="i">, </template><a :href="href(r[1])">{{ r[0] }}</a>
          </template>
        </p>
      </div>

      <details class="all">
        <summary>Every part as a list</summary>
        <dl>
          <template v-for="p in PARTS" :key="p.id">
            <dt>
              {{ p.name }} <span>{{ p.sub }}</span>
            </dt>
            <dd>
              <span v-html="p.does" /> <span v-html="p.rule" />
              <a :href="href(p.read[0][1])">{{ p.read[0][0] }}</a>
            </dd>
          </template>
        </dl>
      </details>
    </section>

    <section aria-labelledby="ways-title">
      <h2 id="ways-title">Ways in</h2>
      <p class="intro">
        Pick by what you want to change. Each says what you would touch, what proves it works and
        roughly how big it is.
      </p>
      <div v-for="w in ways" :id="w.id" :key="w.id" class="way">
        <h3>{{ w.title }}</h3>
        <dl>
          <dt>You touch</dt>
          <dd v-html="w.touch" />
          <dt>It is proven by</dt>
          <dd v-html="w.proof" />
          <dt>Size</dt>
          <dd>{{ w.size }}</dd>
          <dt>Read</dt>
          <dd>
            <template v-for="(r, i) in w.read" :key="r[1]">
              <template v-if="i">, </template><a :href="href(r[1])">{{ r[0] }}</a>
            </template>
          </dd>
        </dl>
      </div>
    </section>

    <section aria-labelledby="unusual-title" class="unusual">
      <h2 id="unusual-title">What is different about working here</h2>
      <h3>Pictures are checked by numbers</h3>
      <p>
        Every rendering feature has a test that reads pixels back from the drawing buffer and
        compares them with values worked out by hand. A 4 × 4 × 4 volume whose value is its x index,
        shown in grey from 0 to 3, must give exactly rgb(85, 85, 85) at the cursor, give or take
        one. A golden image comes second and only catches regressions.
        <a :href="withBase('/developers/architecture-11')">Rendering verification</a>
      </p>
      <h3>Expected values come from someone else</h3>
      <p>
        The synthetic test files are written by <code>scripts/gen-fixtures.py</code>, but the
        numbers they are checked against were read back by nibabel, Gmsh, meshio or SimNIBS, and
        each entry in <code>testdata/manifest.json</code> names its reader. A parser that agrees
        with the code that wrote its input proves nothing.
        <a :href="withBase('/developers/testing')">Testing</a>
      </p>
      <h3>Interfaces are frozen by contract</h3>
      <p>
        Five TypeScript files are the seams between the parts: the worker protocol, the scene types,
        the engine facade, the WebAssembly client and the extension host. A pull request that
        changes one without editing <code>docs/ARCHITECTURE.md</code> and
        <code>docs/DECISIONS.md</code> in the same commit fails CI. Additions are welcome, as long
        as leaving the new field out behaves exactly as before.
        <a :href="withBase('/developers/architecture-12#s12-3')">Interface freeze (§12.3)</a>
      </p>
    </section>
  </div>
</template>

<style scoped>
.dev {
  max-width: 1080px;
  padding: 2rem var(--t-gutter) 5rem;
  margin: 0 auto;
}
h1 {
  font: 500 var(--t-size-title) / 1.1 var(--t-font-display);
  letter-spacing: -0.01em;
}
h2 {
  margin: 4rem 0 0.5rem;
  font: 500 1.7rem / 1.2 var(--t-font-display);
}
h3 {
  font-weight: 600;
}
p,
dd {
  max-width: 68ch;
  line-height: 1.65;
}
a {
  color: var(--t-accent);
  text-decoration: underline;
  text-decoration-color: var(--t-bg-active);
  text-underline-offset: 3px;
}
a:hover {
  text-decoration-color: var(--t-accent);
}
code {
  font-family: var(--t-font-mono);
  font-size: 0.84em;
}
.lead {
  margin: 1rem 0 0.75rem;
  font-size: var(--t-size-lead);
  color: var(--t-text-muted);
}
.ways-line,
.hint,
.intro {
  color: var(--t-text-muted);
}
.map h2 {
  margin-top: 1.75rem;
}
.hint {
  margin: 0 0 1rem;
  font-size: var(--t-size-note);
}

/* ------------------------------------------------------------------ the map */
.canvas {
  container: map / inline-size;
  position: relative;
  aspect-ratio: 1040 / 360;
}
svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
}
.edge {
  fill: none;
  stroke: var(--t-border-strong);
  stroke-width: 1.5;
}
.edge.lit {
  stroke: var(--t-accent);
  stroke-width: 2.5;
}
marker path {
  fill: var(--t-border-strong);
}
.thread {
  fill: none;
  stroke: var(--t-border-strong);
  stroke-dasharray: 5 5;
}
.note,
.end {
  fill: var(--t-text-muted);
  font: 15px var(--t-font-ui);
}
.part {
  position: absolute;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 0 0.6cqw;
  text-align: center;
  font-size: 1.5cqw;
  line-height: 1.25;
  color: var(--t-text);
  cursor: pointer;
  transition:
    border-color 0.12s,
    background-color 0.12s;
}
.part.block {
  background: var(--t-bg-alt);
  border: 1px solid var(--t-border-strong);
  border-radius: 6px;
}
.part.seam {
  background: var(--t-bg);
  border: 1px solid transparent;
  border-radius: 4px;
}
.part .name {
  font-weight: 600;
}
.part.seam {
  font-size: 1.3cqw;
}
.part.seam .name {
  font-weight: 500;
}
.part.mono .name {
  font-family: var(--t-font-mono);
  font-size: 0.9em;
  font-weight: 400;
}
.part .sub {
  color: var(--t-text-muted);
  font-size: 0.85em;
}
.part:hover,
.part.on {
  border-color: var(--t-accent);
}
.part.on {
  background: var(--t-bg-active);
}
.part:focus-visible {
  outline: 2px solid var(--t-accent);
  outline-offset: 2px;
}

/* Too narrow to read the drawing: the same buttons become a list in the order the data travels. */
@container map (max-width: 720px) {
  svg {
    display: none;
  }
  .part {
    position: static;
    width: 100% !important;
    height: auto !important;
    margin: 0 0 0.4rem;
    padding: 0.55rem 0.8rem;
    align-items: flex-start;
    text-align: left;
    font-size: 0.95rem;
  }
  .part.seam {
    font-size: 0.9rem;
    width: calc(100% - 1.5rem) !important;
    margin-left: 1.5rem;
    border-left: 2px solid var(--t-border-strong);
    border-radius: 0;
  }
}
@supports not (container-type: inline-size) {
  svg {
    display: none;
  }
}

.detail {
  margin-top: 1.25rem;
  padding: 1.1rem 0 0;
  border-top: 1px solid var(--t-border);
  min-height: 13rem;
}
.detail h3 {
  margin: 0 0 0.4rem;
  font-size: 1.15rem;
}
.detail h3 span,
.all dt span {
  font-weight: 400;
  color: var(--t-text-muted);
}
.detail p {
  margin: 0 0 0.6rem;
}
.refs {
  font-size: var(--t-size-note);
  color: var(--t-text-muted);
}
.all {
  margin-top: 1rem;
  font-size: var(--t-size-note);
}
.all summary {
  cursor: pointer;
  color: var(--t-accent);
}
.all dt {
  margin-top: 0.9rem;
  font-weight: 600;
}
.all dd {
  margin: 0.2rem 0 0;
  color: var(--t-text-muted);
}

/* ----------------------------------------------------------------- ways in */
.way {
  padding: 1.25rem 0;
  border-top: 1px solid var(--t-border);
  scroll-margin-top: calc(var(--vp-nav-height) + 1rem);
}
.way h3 {
  margin: 0 0 0.6rem;
  font-size: 1.1rem;
}
.way dl {
  display: grid;
  grid-template-columns: 9rem minmax(0, 1fr);
  gap: 0.35rem 1rem;
  margin: 0;
}
.way dt {
  color: var(--t-text-muted);
  font-size: var(--t-size-note);
  line-height: 1.65;
  padding-top: 0.1rem;
}
.way dd {
  margin: 0;
}
@media (max-width: 560px) {
  .way dl {
    grid-template-columns: 1fr;
    gap: 0.1rem;
  }
  .way dd {
    margin-bottom: 0.5rem;
  }
}

.unusual h3 {
  margin: 2rem 0 0.4rem;
  font-size: 1.1rem;
}

@media (prefers-reduced-motion: reduce) {
  .part {
    transition: none;
  }
}
</style>
