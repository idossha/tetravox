<script setup lang="ts">
/**
 * Progressive enhancement of the generated Gallery (website/scripts/gallery.mjs). The page is plain
 * figures that link to their full-size files; this adds the large view in a native <dialog> (arrows,
 * Escape, swipe, focus returned to the picture) and clips that play on hover or focus, one at a time.
 * Under prefers-reduced-motion nothing plays by itself: a clip waits for its own controls.
 */
import { withBase } from 'vitepress';
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import './gallery.css';

interface Item {
  figure: HTMLElement;
  link: HTMLAnchorElement;
  title: string;
  text: string;
  dataset: string;
  job: string;
  href: string;
  poster: string;
  sources: { src: string; type: string }[];
  width: number;
  height: number;
}

const dialog = ref<HTMLDialogElement | null>(null);
const stageVideo = ref<HTMLVideoElement | null>(null);
const items = ref<Item[]>([]);
const index = ref(0);
const current = computed<Item | null>(() => items.value[index.value] ?? null);
const reduced = ref(false);
let opener: HTMLElement | null = null;
let playing: HTMLVideoElement | null = null;
const off: (() => void)[] = [];

function on<K extends keyof HTMLElementEventMap>(
  el: HTMLElement,
  type: K,
  fn: (e: HTMLElementEventMap[K]) => void
): void {
  el.addEventListener(type, fn);
  off.push(() => el.removeEventListener(type, fn));
}

function play(video: HTMLVideoElement): void {
  if (reduced.value) return;
  if (playing !== null && playing !== video) playing.pause();
  playing = video;
  video.preload = 'auto';
  void video.play().catch(() => undefined);
}

function stop(video: HTMLVideoElement): void {
  video.pause();
  if (playing === video) playing = null;
}

// gallery.mjs bakes the base it was run with into `href`, `data-src` and `data-job`; a page generated
// for `/` and built for another base still needs it, and a path that has it already is left alone.
function based(path: string): string {
  const base = withBase('/');
  return path.startsWith('/') && !path.startsWith(base) ? withBase(path) : path;
}

function read(figure: HTMLElement): Item | null {
  const link = figure.querySelector<HTMLAnchorElement>('a.tg-open');
  if (link === null) return null;
  const video = figure.querySelector('video');
  const img = figure.querySelector('img');
  const media = video ?? img;
  return {
    figure,
    link,
    title: figure.dataset['title'] ?? '',
    text: figure.dataset['text'] ?? '',
    dataset: figure.dataset['dataset'] ?? '',
    job: figure.dataset['job'] ?? '',
    href: link.getAttribute('href') ?? '',
    poster: video?.getAttribute('poster') ?? '',
    sources: video
      ? [...video.querySelectorAll('source')].map((s) => ({
          src: s.getAttribute('src') ?? '',
          type: s.getAttribute('type') ?? '',
        }))
      : [],
    width: Number(media?.getAttribute('width') ?? 0),
    height: Number(media?.getAttribute('height') ?? 0),
  };
}

async function open(i: number): Promise<void> {
  if (playing !== null) stop(playing);
  index.value = (i + items.value.length) % items.value.length;
  const d = dialog.value;
  if (d === null) return;
  if (!d.open) d.showModal();
  await nextTick();
  const v = stageVideo.value;
  if (v !== null) {
    v.load();
    if (!reduced.value) void v.play().catch(() => undefined);
  }
}

function close(): void {
  dialog.value?.close();
}

function onClosed(): void {
  stageVideo.value?.pause();
  (opener ?? current.value?.link)?.focus();
  opener = null;
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'ArrowRight') {
    e.preventDefault();
    void open(index.value + 1);
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    void open(index.value - 1);
  }
}

// A click on the backdrop (the dialog element itself, outside its panel) closes it.
function onDialogClick(e: MouseEvent): void {
  if (e.target === dialog.value) close();
}

let touchX = 0;
let touchY = 0;
function onTouchStart(e: TouchEvent): void {
  touchX = e.touches[0]?.clientX ?? 0;
  touchY = e.touches[0]?.clientY ?? 0;
}
function onTouchEnd(e: TouchEvent): void {
  const dx = (e.changedTouches[0]?.clientX ?? 0) - touchX;
  const dy = (e.changedTouches[0]?.clientY ?? 0) - touchY;
  if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy))
    void open(index.value + (dx < 0 ? 1 : -1));
}

onMounted(() => {
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  reduced.value = motion.matches;
  const onMotion = (e: MediaQueryListEvent): void => {
    reduced.value = e.matches;
    if (e.matches && playing !== null) stop(playing);
  };
  motion.addEventListener('change', onMotion);
  off.push(() => motion.removeEventListener('change', onMotion));

  document.querySelectorAll<HTMLAnchorElement>('.tg a.tg-open').forEach((a) => {
    a.setAttribute('href', based(a.getAttribute('href') ?? ''));
  });
  document.querySelectorAll<HTMLElement>('.tg [data-src], .tg [data-job]').forEach((el) => {
    if (el.dataset['src']) el.dataset['src'] = based(el.dataset['src']);
    if (el.dataset['job']) el.dataset['job'] = based(el.dataset['job']);
  });

  // Pictures past the first screen carry `data-src` (gallery.mjs), the film `data-poster`: fetch each
  // as it comes near.
  const near = new IntersectionObserver(
    (seen) => {
      for (const s of seen) {
        if (!s.isIntersecting) continue;
        const el = s.target as HTMLImageElement | HTMLVideoElement;
        if (el instanceof HTMLImageElement && el.dataset['src']) el.src = el.dataset['src'];
        if (el instanceof HTMLVideoElement && el.dataset['preload'])
          el.preload = el.dataset['preload'];
        // The film's poster waits too: a `poster` attribute is fetched however far down it sits.
        if (el instanceof HTMLVideoElement && el.dataset['poster'])
          el.poster = based(el.dataset['poster']);
        near.unobserve(el);
      }
    },
    { rootMargin: '400px 0px' }
  );
  document
    .querySelectorAll<HTMLElement>(
      '.tg img[data-src], .tg video[data-preload], .tg video[data-poster]'
    )
    .forEach((el) => near.observe(el));
  off.push(() => near.disconnect());

  const figures = [...document.querySelectorAll<HTMLElement>('.tg .tg-item')];
  items.value = figures.map(read).filter((x): x is Item => x !== null);
  items.value.forEach((item, i) => {
    on(item.link, 'click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      opener = item.link;
      void open(i);
    });
    const video = item.figure.querySelector('video');
    if (video !== null) {
      on(item.figure, 'pointerenter', () => play(video));
      on(item.figure, 'pointerleave', () => stop(video));
      on(item.figure, 'focusin', () => play(video));
      on(item.figure, 'focusout', () => stop(video));
    }
  });
});

onBeforeUnmount(() => {
  for (const f of off.splice(0)) f();
});
</script>

<template>
  <dialog
    ref="dialog"
    class="tg-dialog"
    aria-labelledby="tg-dialog-title"
    @close="onClosed"
    @keydown="onKey"
    @click="onDialogClick"
  >
    <div v-if="current" class="tg-dialog__panel">
      <div class="tg-dialog__stage" @touchstart.passive="onTouchStart" @touchend="onTouchEnd">
        <video
          v-if="current.sources.length > 0"
          ref="stageVideo"
          :key="current.href"
          :poster="current.poster || undefined"
          :width="current.width || undefined"
          :height="current.height || undefined"
          :controls="reduced"
          :aria-label="current.title"
          muted
          loop
          playsinline
          preload="none"
        >
          <source v-for="s in current.sources" :key="s.src" :src="s.src" :type="s.type" />
        </video>
        <img
          v-else
          :key="current.href"
          :src="current.href"
          :alt="current.title"
          :width="current.width || undefined"
          :height="current.height || undefined"
        />
      </div>
      <div class="tg-dialog__info">
        <h2 id="tg-dialog-title">{{ current.title }}</h2>
        <p>{{ current.text }}</p>
        <dl>
          <template v-if="current.dataset">
            <dt>Data</dt>
            <dd>{{ current.dataset }}</dd>
          </template>
          <template v-if="current.job">
            <dt>Made by</dt>
            <dd>
              <a :href="current.job">{{ current.job.split('/').pop() }}</a>
            </dd>
          </template>
        </dl>
        <div class="tg-dialog__nav">
          <button type="button" @click="open(index - 1)">Previous</button>
          <span aria-live="polite">{{ index + 1 }} of {{ items.length }}</span>
          <button type="button" @click="open(index + 1)">Next</button>
          <button type="button" class="tg-dialog__close" @click="close">Close</button>
        </div>
      </div>
    </div>
  </dialog>
</template>
