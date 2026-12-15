<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { withBase } from 'vitepress';

// Run exactly as printed to write /shots/home/script-orbit.mp4 (Tetravox 0.9.0,
// 2026-12-15); the two write identical frames.
const JOB = `{
  "scene": { "files": ["tracks.tck"], "preset": "plain" },
  "actions": [
    { "type": "set", "patch": { "colorMode": "direction" } },
    { "type": "set", "layout": "3d-only", "camera": "L", "distance": 300 },
    { "type": "orbit", "out": "orbit", "frames": 72, "fps": 12, "format": "mp4",
      "width": 560, "height": 560 }
  ]
}`;
const INSTALL = `pip install "git+https://github.com/idossha/tetravox.git#subdirectory=python"`;
const PY = `from tetravox import Job

(
    Job(files=["tracks.tck"])
    .set(patch={"colorMode": "direction"})
    .set(layout="3d-only", camera="L", distance=300)
    .orbit("orbit", frames=72, fps=12, format="mp4", width=560, height=560)
    .run("figures/")
    .raise_for_status()
)`;

const lang = ref<'cli' | 'py'>('cli');
const video = ref<HTMLVideoElement>();
const still = ref(false);
const src = ref<string>();
const poster = ref<string>();
const observers: IntersectionObserver[] = [];

// The 3.8 MB clip and its poster are fetched only within a screen of the view, and it plays only while on screen;
// with reduced motion it waits for the visitor to press play.
onMounted(() => {
  const el = video.value;
  if (!el) return;
  still.value = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const near = new IntersectionObserver(
    ([e]) => {
      if (!e.isIntersecting) return;
      poster.value = withBase('/shots/home/script-orbit.webp');
      src.value = withBase('/shots/home/script-orbit.mp4');
      near.disconnect();
    },
    { rootMargin: '100% 0px' }
  );
  near.observe(el);
  observers.push(near);
  if (still.value) return;
  const seen = new IntersectionObserver(([e]) => {
    if (e.isIntersecting) el.play().catch(() => undefined);
    else el.pause();
  });
  seen.observe(el);
  observers.push(seen);
});
onBeforeUnmount(() => observers.forEach((o) => o.disconnect()));
</script>

<template>
  <section class="script" aria-labelledby="script-title">
    <div class="words">
      <h2 id="script-title">The figure is a file</h2>
      <p>
        Describe the shot once, in a job file or in Python, and Tetravox renders it without opening
        a window. Run it again next year and you get the same picture.
        <a :href="withBase('/automation')">Scripting the app</a>
      </p>
    </div>

    <div class="split">
      <div class="code">
        <div class="tabs" role="group" aria-label="Language">
          <button type="button" :aria-pressed="lang === 'cli'" @click="lang = 'cli'">
            Command line
          </button>
          <button type="button" :aria-pressed="lang === 'py'" @click="lang = 'py'">Python</button>
        </div>
        <template v-if="lang === 'cli'">
          <pre tabindex="0"><code>{{ JOB }}</code></pre>
          <pre tabindex="0"><code>Tetravox --job orbit.json --out figures/</code></pre>
          <p class="aside">
            On a Mac the command is <code>/Applications/Tetravox.app/Contents/MacOS/Tetravox</code>.
          </p>
        </template>
        <template v-else>
          <pre tabindex="0"><code>{{ PY }}</code></pre>
          <pre tabindex="0"><code>{{ INSTALL }}</code></pre>
          <p class="aside">
            The client finds the app on a Mac and with the Linux .deb. Anywhere else, set
            <code>TETRAVOX_APP</code> to its path.
          </p>
        </template>
      </div>

      <figure>
        <video
          ref="video"
          :src="src"
          :poster="poster"
          width="560"
          height="560"
          muted
          loop
          playsinline
          preload="none"
          :controls="still"
          aria-label="A whole-brain tractogram turning once, coloured by direction."
        />
        <figcaption>What it writes: <code>orbit.mp4</code>, 72 frames.</figcaption>
      </figure>
    </div>
  </section>
</template>

<style scoped>
.words {
  max-width: 40rem;
}
h2 {
  margin: 0;
  font: 500 var(--t-size-title) / 1.12 var(--t-font-display);
  letter-spacing: -0.01em;
  text-wrap: balance;
}
.words p {
  margin: 1.25rem 0 0;
  font-size: var(--t-size-lead);
  line-height: 1.6;
  color: var(--t-text-muted);
}
.words a {
  color: var(--t-accent);
  text-decoration: underline;
  text-decoration-color: var(--t-bg-active);
  text-underline-offset: 3px;
  white-space: nowrap;
}
.split {
  display: grid;
  grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
  gap: clamp(2rem, 4vw, 4rem);
  align-items: start;
  margin-top: 3rem;
}
.tabs {
  display: flex;
  gap: 0.25rem;
  margin-bottom: 0.75rem;
}
.tabs button {
  padding: 0.4rem 0.9rem;
  border-radius: 6px;
  font-size: 0.95rem;
  color: var(--t-text-muted);
}
.tabs button:hover {
  color: var(--t-text);
  background: var(--t-bg-hover);
}
.tabs button[aria-pressed='true'] {
  color: var(--t-text);
  background: var(--t-bg-active);
}
pre {
  margin: 0 0 0.75rem;
  padding: 1rem 1.25rem;
  overflow-x: auto;
  border-radius: 6px;
  background: var(--t-bg-alt);
  font: 0.84rem / 1.65 var(--t-font-mono);
  color: var(--t-text);
}
.aside,
figcaption {
  margin: 0.5rem 0 0;
  font-size: var(--t-size-note);
  color: var(--t-text-muted);
}
.aside code,
figcaption code {
  font: 0.8rem var(--t-font-mono);
  overflow-wrap: anywhere;
}
figure {
  margin: 0;
}
video {
  display: block;
  width: 100%;
  height: auto;
  aspect-ratio: 1;
  border-radius: 4px;
  background: black;
}

@media (max-width: 900px) {
  .split {
    grid-template-columns: minmax(0, 1fr);
    margin-top: 2rem;
  }
  figure {
    order: -1;
    max-width: 28rem;
  }
}
</style>
