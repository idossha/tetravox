<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { withBase } from 'vitepress';
import {
  detectPlatform,
  files,
  primaryFor,
  resolveFiles,
  type FileKey,
  type Platform,
} from './release';

const platform = ref<Platform>();
onMounted(() => {
  platform.value = detectPlatform();
  resolveFiles();
});

const groups: { name: string; files: [FileKey, string][] }[] = [
  {
    name: 'macOS',
    files: [
      ['macArm', 'Apple silicon (.dmg)'],
      ['macIntel', 'Intel (.dmg)'],
    ],
  },
  { name: 'Windows', files: [['win', 'Installer (.exe)']] },
  {
    name: 'Linux',
    files: [
      ['appImage', 'AppImage'],
      ['deb', 'Debian and Ubuntu (.deb)'],
      ['tar', 'Archive (.tar.gz)'],
    ],
  },
];

const primary = computed(() => primaryFor(platform.value));
</script>

<template>
  <section id="get" class="get" aria-labelledby="get-title">
    <h2 id="get-title">Get Tetravox</h2>
    <div class="download">
      <div>
        <a class="button" :href="primary.href">{{ primary.label }}</a>
        <p>
          Free and open source. The Mac builds are signed and notarised, and the app tells you when
          a new version is out.
        </p>
      </div>
      <dl class="files">
        <div v-for="g in groups" :key="g.name">
          <dt>{{ g.name }}</dt>
          <dd v-for="[key, label] in g.files" :key="key">
            <a :href="files[key]">{{ label }}</a>
          </dd>
        </div>
      </dl>
    </div>

    <div class="doors">
      <div>
        <h3>Use it</h3>
        <p>
          Install it, open the sample head or your own files, and learn the panes, layers and
          crosshair.
        </p>
        <a :href="withBase('/get-started')">First steps</a>
      </div>
      <div>
        <h3>Build on it</h3>
        <p>Script figures, write an extension, or change the app itself and send it back.</p>
        <a :href="withBase('/developers/')">For developers</a>
      </div>
    </div>
  </section>
</template>

<style scoped>
h2 {
  margin: 0;
  font: 500 var(--t-size-title) / 1.12 var(--t-font-display);
  letter-spacing: -0.01em;
  text-wrap: balance;
}
.download {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  gap: clamp(2rem, 5vw, 5rem);
  margin-top: 2rem;
}
.button {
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
.button:hover {
  background: var(--t-accent-strong);
}
.download p {
  max-width: 26em;
  margin: 1rem 0 0;
  line-height: 1.6;
  color: var(--t-text-muted);
}
.files {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1.5rem;
  margin: 0;
}
.files dt {
  margin-bottom: 0.4rem;
  font-weight: 600;
  color: var(--t-text);
}
.files dd {
  margin: 0.3rem 0 0;
}
a:not(.button) {
  color: var(--t-accent);
  text-decoration: underline;
  text-decoration-color: var(--t-bg-active);
  text-underline-offset: 3px;
}
a:not(.button):hover {
  text-decoration-color: var(--t-accent);
}

.doors {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: clamp(2rem, 5vw, 5rem);
  margin-top: clamp(3.5rem, 6vw, 5.5rem);
  padding-top: 2rem;
  border-top: 1px solid var(--t-border);
}
h3 {
  margin: 0;
  font: 500 1.6rem / 1.2 var(--t-font-display);
}
.doors p {
  max-width: 26em;
  margin: 0.6rem 0 0.9rem;
  line-height: 1.6;
  color: var(--t-text-muted);
}
.doors a {
  font-weight: 600;
}

@media (max-width: 900px) {
  .download,
  .doors {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 560px) {
  .files {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
