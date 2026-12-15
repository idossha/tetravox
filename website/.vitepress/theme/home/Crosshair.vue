<script setup lang="ts">
import { computed, ref } from 'vue';
import { withBase } from 'vitepress';
import Choices from '../live/Choices.vue';
import LiveScene from '../live/LiveScene.vue';
import { FIELD_THRESHOLD, SCENES, VOLUME_BAR as bar } from '../live/scenes';
import type { ReadOut, SceneId } from '../live/contract';

const choices: SceneId[] = ['linked', 'linked-field', 'linked-tracts'];
const scene = ref<SceneId>('linked');
const info = computed(() => SCENES[scene.value]);

const readout = ref<ReadOut>();
/** Why the pictures stay still, where they do. */
const failure = ref<string>();
/** The values belong to the layer on screen; while the next one downloads there are none to show. */
const values = computed(() =>
  readout.value?.scene === scene.value ? readout.value.values : undefined
);
const mm = (v: number) => `${v >= 0 ? '' : '−'}${Math.abs(v).toFixed(1)}`;

const cut = (FIELD_THRESHOLD.initial - bar.lo) / (bar.hi - bar.lo);
/** The engine's direction colours: |x|, |y| and |z| as red, green and blue. */
const DIRECTIONS = [
  ['#ff0000', 'left–right'],
  ['#00ff00', 'front–back'],
  ['#0000ff', 'up–down'],
];
</script>

<template>
  <section class="crosshair" aria-labelledby="crosshair-title">
    <div class="intro">
      <h2 id="crosshair-title">Click once, and every view follows</h2>
      <p>
        The three slices and the 3D view share one crosshair. Click a point in any of them and the
        others cut through it. Switch between the atlas, the field and the tracts, and the point
        stays.
      </p>
    </div>

    <div class="scene">
      <LiveScene :scene="scene" @readout="readout = $event" @failed="failure = $event" />
    </div>

    <div class="panel">
      <Choices v-model="scene" :scenes="choices" label="What to draw over the scan" />
      <!-- All three in one cell: the tallest keeps the height, so a switch never moves the page. -->
      <div class="about">
        <div v-for="id in choices" :key="id" :class="{ now: id === scene }">
          <p class="caption">{{ SCENES[id].caption }}</p>
          <div v-if="id === 'linked-field'" class="bar">
            <span class="ramp" :style="{ background: bar.gradient }" aria-hidden="true">
              <span class="below" :style="{ width: `${cut * 100}%` }" />
            </span>
            <span class="ticks">
              <span>hidden below {{ FIELD_THRESHOLD.initial }}</span>
              <span>{{ bar.hi }} {{ bar.unit }}</span>
            </span>
          </div>
          <ul v-else-if="id === 'linked-tracts'" class="directions">
            <li v-for="[colour, name] in DIRECTIONS" :key="name">
              <span :style="{ background: colour }" aria-hidden="true" />{{ name }}
            </li>
          </ul>
        </div>
      </div>
      <div class="readout" aria-live="polite">
        <p v-if="failure" class="idle">{{ failure }}</p>
        <dl v-else-if="readout">
          <div>
            <dt>Position</dt>
            <dd>{{ readout.position.map(mm).join(', ') }} mm</dd>
          </div>
          <div v-for="v in values" :key="v.name">
            <dt>{{ v.name }}</dt>
            <dd>{{ v.value }}</dd>
          </div>
          <div v-if="!values">
            <dt>{{ info.name }}</dt>
            <dd>downloading…</dd>
          </div>
        </dl>
        <p v-else class="idle">The position and what is there appear here.</p>
      </div>
      <a :href="withBase('/guide/panes')">How the panes work</a>
    </div>
  </section>
</template>

<style scoped>
.crosshair {
  display: grid;
  grid-template: 'scene intro' auto 'scene panel' auto / minmax(0, 8fr) minmax(0, 4fr);
  column-gap: clamp(2rem, 4vw, 4rem);
}
.scene {
  grid-area: scene;
  align-self: center;
  aspect-ratio: 16 / 13;
  max-height: calc(100svh - var(--vp-nav-height) - 4rem);
}
/* The two meet in the middle, so together they sit centred beside the scene. */
.intro {
  grid-area: intro;
  align-self: end;
}
.panel {
  grid-area: panel;
  margin-top: 1.5rem;
}
h2 {
  margin: 0;
  font: 500 var(--t-size-title) / 1.12 var(--t-font-display);
  letter-spacing: -0.01em;
  text-wrap: balance;
}
p {
  margin: 1.25rem 0 0;
  font-size: 1.05rem;
  line-height: 1.6;
  color: var(--t-text-muted);
}
a {
  display: inline-block;
  margin-top: 1.5rem;
  color: var(--t-accent);
  text-decoration: underline;
  text-decoration-color: var(--t-bg-active);
  text-underline-offset: 3px;
}
a:hover {
  text-decoration-color: var(--t-accent);
}

/* The buttons' own padding, so their first word lines up with the text. */
.choices {
  margin-left: -1rem;
}
.about {
  display: grid;
  margin-top: 0.75rem;
}
.about > div {
  grid-area: 1 / 1;
  visibility: hidden;
}
.about > .now {
  visibility: visible;
}
.caption {
  margin: 0;
  font-size: var(--t-size-note);
  line-height: 1.5;
}
.bar,
.directions {
  margin: 0.6rem 0 0;
  font-size: 0.8rem;
  color: var(--t-text-muted);
}
.ramp {
  position: relative;
  display: block;
  height: 0.6rem;
  border-radius: 2px;
  outline: 1px solid var(--t-border-strong);
}
.below {
  position: absolute;
  inset: 0 auto 0 0;
  background: var(--t-bg);
  opacity: 0.7;
}
.ticks {
  display: flex;
  justify-content: space-between;
  margin-top: 0.3rem;
  font-variant-numeric: tabular-nums;
}
.directions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 1.1rem;
  padding: 0;
  list-style: none;
}
.directions span {
  display: inline-block;
  width: 0.9rem;
  height: 0.2rem;
  margin-right: 0.4rem;
  vertical-align: middle;
}
/* Room for the three values of the longest layer, for the same reason. */
.readout {
  min-height: 12.25rem;
  margin-top: 1rem;
  padding-top: 1.25rem;
  border-top: 1px solid var(--t-border);
}
.readout dl {
  display: grid;
  gap: 0.75rem;
  margin: 0;
}
.readout dt {
  font-size: var(--t-size-note);
  color: var(--t-text-muted);
}
.readout dd {
  margin: 0.1rem 0 0;
  color: var(--t-text);
  font-variant-numeric: tabular-nums;
}
.idle {
  margin: 0;
  color: var(--t-text);
}

@media (max-width: 900px) {
  .crosshair {
    grid-template: 'intro' auto 'scene' auto 'panel' auto / minmax(0, 1fr);
  }
  .scene {
    margin-top: 1.5rem;
  }
  .panel {
    margin-top: 0.75rem;
  }
  .readout {
    min-height: 10rem;
  }
  .readout dl {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
