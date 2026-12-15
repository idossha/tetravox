<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import Choices from '../live/Choices.vue';
import LiveScene from '../live/LiveScene.vue';
import { FIELD_BAR as bar, FIELD_THRESHOLD as control, SCENES } from '../live/scenes';
import type { ReadOut, SceneId } from '../live/contract';
import { detectPlatform, primaryFor, resolveFiles, type Platform } from './release';

const choices: SceneId[] = ['field', 'atlas', 'tracts', 'head'];
const scene = ref<SceneId>('field');
const info = computed(() => SCENES[scene.value]);

const threshold = ref(control.initial);

/** Cortex above the threshold, interpolated between the measured `[threshold, cm²]` pairs. */
const coverage = computed(() => {
  const pairs = control.coverage;
  const t = threshold.value;
  if (t <= pairs[0][0]) return pairs[0][1];
  for (let i = 1; i < pairs.length; i++) {
    const [t1, c1] = pairs[i];
    if (t <= t1) {
      const [t0, c0] = pairs[i - 1];
      return c0 + ((c1 - c0) * (t - t0)) / (t1 - t0);
    }
  }
  return pairs[pairs.length - 1][1];
});

const fmt = (v: number) => v.toFixed(3);
const cm2 = (v: number) => (v < 10 ? v.toFixed(1) : Math.round(v).toString());

/** Where the threshold sits on the colour bar, as a fraction of its width. */
const cut = computed(() => {
  return Math.min(1, Math.max(0, (threshold.value - bar.lo) / (bar.hi - bar.lo)));
});

const touched = ref(false);
/** The hint waits for the scene: a still picture neither turns nor answers. */
const live = ref(false);
const touch = ref(false);
const ASKS: Partial<Record<SceneId, string>> = {
  field: 'the cortex to read the field',
  atlas: 'a region to name it',
  head: 'the cortex to read its field',
};
/** On a touch screen the scene has its own button for turning. */
const hint = computed(() => {
  const ask = ASKS[scene.value];
  if (touch.value) return ask ? `Tap ${ask}` : '';
  return ask ? `Drag to turn, click ${ask}` : 'Drag to turn';
});
const clicked = ref<ReadOut>();
watch(scene, () => (clicked.value = undefined));
/** "Left insula, 0.10 V/m": what was clicked, in the scene's own terms. */
const answer = computed(() => clicked.value?.values.map((v) => v.value).join(', '));

const platform = ref<Platform>();
const NAMES = { mac: 'macOS', win: 'Windows', linux: 'Linux' } as const;
const primary = computed(() => primaryFor(platform.value));
const LONGEST = 'Intel Macs, Windows and Linux';
const others = computed(() => {
  const p = platform.value;
  if (p === 'mac') return LONGEST;
  if (!p) return 'macOS, Windows and Linux';
  return (['mac', 'win', 'linux'] as const)
    .filter((o) => o !== p)
    .map((o) => NAMES[o])
    .join(' and ');
});

onMounted(() => {
  touch.value = matchMedia('(pointer: coarse)').matches;
  platform.value = detectPlatform();
  resolveFiles();
});
</script>

<template>
  <section class="hero">
    <div class="words">
      <h1>Scans, meshes, tracts and fields, under one crosshair</h1>
      <p class="lead">
        Tetravox is a desktop viewer for brain imaging and brain stimulation. Open a T1, a
        FreeSurfer or SimNIBS output, a tractogram or an electrode net, and see the same point in
        each.
      </p>
      <a class="get" :href="primary.href">{{ primary.label }}</a>
      <!-- The longest text keeps the room, so naming the visitor's system never moves the page. -->
      <p class="note" :data-room="`Free and open source. Also for ${LONGEST}.`">
        <span
          >Free and open source. Also for <a href="#get">{{ others }}</a
          >.</span
        >
      </p>
    </div>

    <div class="stage">
      <div class="scene">
        <LiveScene
          :scene="scene"
          :threshold="scene === 'field' ? threshold : undefined"
          @ready="live = true"
          @failed="live = false"
          @touched="touched = true"
          @readout="clicked = $event"
        />
        <p class="under">
          <span class="answer" aria-live="polite">{{ answer }}</span>
          <!-- Turning is learnt at once; that the atlas answers a click is not. -->
          <span
            v-if="!answer"
            class="hint"
            :class="{ gone: !live || (touched && scene !== 'atlas') }"
            aria-hidden="true"
            >{{ hint }}</span
          >
        </p>
      </div>

      <div class="controls">
        <Choices v-model="scene" :scenes="choices" label="What to show" />
        <p class="caption" aria-live="polite">{{ info.caption }}</p>

        <div class="field" :class="{ off: scene !== 'field' }" :aria-hidden="scene !== 'field'">
          <label class="slider">
            <span class="label">{{ control.label }}</span>
            <span class="ramp" :style="{ background: bar.gradient }" aria-hidden="true">
              <span class="below" :style="{ width: `${cut * 100}%` }" />
            </span>
            <input
              v-model.number="threshold"
              type="range"
              :min="control.min"
              :max="control.max"
              :step="control.step"
              :aria-valuetext="`${fmt(threshold)} ${control.unit}`"
              :tabindex="scene === 'field' ? 0 : -1"
            />
            <span class="ticks" aria-hidden="true">
              <span>{{ fmt(bar.lo) }}</span>
              <span>{{ fmt(bar.hi) }} {{ bar.unit }}</span>
            </span>
          </label>
          <p class="coverage" aria-live="polite">
            <strong>{{ cm2(coverage) }} cm²</strong>
            of cortex above {{ fmt(threshold) }} {{ control.unit }}
          </p>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.hero {
  display: grid;
  grid-template-columns: minmax(0, 6fr) minmax(0, 7fr);
  align-items: center;
  gap: clamp(1.5rem, 3vw, 3rem);
  min-height: calc(100svh - var(--vp-nav-height));
  padding: 1.5rem 0 2rem;
}
h1 {
  margin: 0;
  font: 500 clamp(2.4rem, 1rem + 2.9vw, 3.5rem) / 1.06 var(--t-font-display);
  letter-spacing: -0.02em;
  text-wrap: balance;
}
.lead {
  max-width: 30em;
  text-wrap: pretty;
  margin: 1.5rem 0 2rem;
  font-size: var(--t-size-lead);
  line-height: 1.55;
  color: var(--t-text-muted);
}
.get {
  display: inline-block;
  min-width: 14rem;
  padding: 0.8rem 1.5rem;
  border-radius: 6px;
  font-weight: 600;
  text-align: center;
  text-decoration: none;
  color: var(--t-accent-ink);
  background: var(--t-accent);
}
.get:hover {
  background: var(--t-accent-strong);
}
.note {
  display: grid;
  margin: 0.9rem 0 0;
  font-size: var(--t-size-note);
  color: var(--t-text-muted);
}
.note > span,
.note::after {
  grid-area: 1 / 1;
}
.note::after {
  content: attr(data-room);
  visibility: hidden;
}
.note a {
  color: inherit;
  text-decoration: underline;
  text-decoration-color: var(--t-border-strong);
  text-underline-offset: 3px;
}
.note a:hover {
  color: var(--t-text);
}

.stage {
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  height: min(calc(100svh - var(--vp-nav-height) - 3.5rem), 760px);
  min-height: 460px;
}
.scene {
  position: relative;
  min-height: 0;
}
.under {
  position: absolute;
  inset: auto 0 0.25rem;
  margin: 0;
  text-align: center;
  pointer-events: none;
}
.answer {
  font: 500 1.35rem / 1.2 var(--t-font-display);
}
.hint {
  font-size: var(--t-size-note);
  color: var(--t-text-muted);
  transition: opacity 0.4s;
}
.hint.gone {
  opacity: 0;
}

/* Fixed height, so switching scenes never moves the page under the pointer. */
.controls {
  display: grid;
  justify-items: center;
  align-content: start;
  gap: 0.75rem;
  height: 11.5rem;
  padding-top: 0.6rem;
}
.field {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.5rem 1.75rem;
  margin-top: 0.5rem;
}
.field.off {
  visibility: hidden;
}

/* The range input lies on the colour bar: its thumb is the threshold, and what is below it dims. */
.slider {
  position: relative;
  display: block;
  width: 15rem;
  padding: 1.3rem 0 1.2rem;
}
.label {
  position: absolute;
  top: 0;
  left: 0;
  font-size: 0.8rem;
  color: var(--t-text-muted);
}
.ramp {
  position: absolute;
  top: calc(1.3rem + 0.55rem);
  left: 0;
  right: 0;
  height: 0.6rem;
  border-radius: 2px;
  /* The bar's dark end would vanish into the page without it. */
  outline: 1px solid var(--t-border-strong);
  outline-offset: 0;
}
.below {
  position: absolute;
  inset: 0 auto 0 0;
  background: var(--t-bg);
  opacity: 0.7;
}
.slider input {
  position: relative;
  display: block;
  width: 100%;
  height: 1.7rem;
  margin: 0;
  background: transparent;
  appearance: none;
  cursor: ew-resize;
}
.slider input::-webkit-slider-runnable-track {
  height: 1.7rem;
  background: transparent;
}
.slider input::-moz-range-track {
  background: transparent;
}
/* A handle 24 px wide by 27 px tall, the size of a fingertip, with a grip line down its middle. */
.slider input::-webkit-slider-thumb {
  width: 1.5rem;
  height: 1.7rem;
  border: 2px solid var(--t-bg);
  border-radius: 5px;
  background: linear-gradient(var(--t-bg), var(--t-bg)) center / 2px 50% no-repeat var(--t-text);
  appearance: none;
  cursor: grab;
}
.slider input::-moz-range-thumb {
  width: 1.5rem;
  height: 1.7rem;
  border: 2px solid var(--t-bg);
  border-radius: 5px;
  background: linear-gradient(var(--t-bg), var(--t-bg)) center / 2px 50% no-repeat var(--t-text);
  cursor: grab;
}
.slider input:focus-visible {
  outline: none;
}
.slider input:focus-visible::-webkit-slider-thumb {
  box-shadow: 0 0 0 3px var(--t-accent);
}
.slider input:focus-visible::-moz-range-thumb {
  box-shadow: 0 0 0 3px var(--t-accent);
}
.ticks {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  justify-content: space-between;
  font-size: 0.8rem;
  color: var(--t-text-muted);
  font-variant-numeric: tabular-nums;
}
.coverage {
  margin: 0;
  font-size: var(--t-size-note);
  color: var(--t-text-muted);
  font-variant-numeric: tabular-nums;
}
.coverage strong {
  display: block;
  min-width: 5ch;
  font: 500 2rem / 1.1 var(--t-font-display);
  color: var(--t-text);
}

.caption {
  margin: 0;
  max-width: 36em;
  text-align: center;
  font-size: var(--t-size-note);
  color: var(--t-text-muted);
}

@media (max-width: 900px) {
  .hero {
    grid-template-columns: minmax(0, 1fr);
    align-items: start;
    min-height: 0;
    padding-top: 2rem;
  }
  .lead {
    margin: 1rem 0 1.5rem;
  }
  .stage {
    height: auto;
    min-height: 0;
    grid-template-rows: auto auto;
  }
  .scene {
    aspect-ratio: 1 / 0.85;
  }
  .controls {
    height: auto;
  }
  .field.off {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .hint {
    transition: none;
  }
}
</style>
