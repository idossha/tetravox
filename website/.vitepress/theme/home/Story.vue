<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { withBase } from 'vitepress';

interface Step {
  id: string;
  title: string;
  text: string;
  alt: string;
  link?: { href: string; text: string };
}

const steps: Step[] = [
  {
    id: 'scan',
    title: 'The scan',
    text: 'A T1-weighted MRI, here its sagittal slice 20 mm left of the midline. It opens as three slices and a volume you can turn.',
    alt: 'One sagittal slice of a head MRI, 20 mm left of the midline.',
  },
  {
    id: 'tissues',
    title: 'The tissues',
    text: 'The same head, cut at the same slice into scalp, bone, fluid, grey matter and white matter, each in its own colour.',
    alt: 'The same head cut open into scalp, bone, cerebrospinal fluid, grey and white matter.',
  },
  {
    id: 'mesh',
    title: 'The head mesh',
    text: 'The tetrahedral mesh the simulation runs on, every element edge drawn. An earlier mesh of this head, 184 MB and 4.7 million tetrahedra, reached its first frame in about 1.2 seconds on an M2 Max.',
    alt: 'The tetrahedral head mesh of the same head, with every element edge drawn.',
    link: { href: '/developers/benchmarks', text: 'How it was measured' },
  },
  {
    id: 'electrodes',
    title: 'The electrodes',
    text: 'The two electrode pairs of a temporal-interference montage aimed at the left insula, one pair in blue and one in yellow, where they sit on the scalp.',
    alt: 'Two pairs of electrodes on the scalp of the same head, one pair blue and one yellow.',
  },
  {
    id: 'field',
    title: 'The field',
    text: 'The field those electrodes make, on the cortex: TI_max in V/m, shown above its 90th percentile, 0.065 V/m.',
    alt: 'The simulated field on the cortex, above 0.065 V/m, inside a faint outline of the same head with the electrodes in place.',
  },
];

const active = ref(0);
const items = ref<HTMLElement[]>([]);
const section = ref<HTMLElement>();

// Frames are fetched one ahead of the furthest step reached, once the section is within a screen,
// so the page's first view does not pay for them and a cross-fade never waits on the network.
const near = ref(false);
const reached = ref(0);
const src = (i: number) =>
  i === 0 || (near.value && i <= reached.value + 1)
    ? withBase(`/shots/home/story-${i + 1}-${steps[i].id}.webp`)
    : undefined;
watch(active, (i) => (reached.value = Math.max(reached.value, i)));
let nearby: IntersectionObserver | undefined;
let frame = 0;

/** The step whose text is nearest the middle of the window is the one the picture shows. */
function follow() {
  frame = 0;
  const mid = innerHeight / 2;
  let best = Infinity;
  items.value.forEach((el, i) => {
    const r = el.getBoundingClientRect();
    const d = Math.abs((r.top + r.bottom) / 2 - mid);
    if (d < best) [best, active.value] = [d, i];
  });
}
const onScroll = () => {
  if (!frame) frame = requestAnimationFrame(follow);
};

// Reduced motion and phones keep the steps as buttons only: no scroll-driven change.
onMounted(() => {
  nearby = new IntersectionObserver(
    ([e]) => {
      if (!e.isIntersecting) return;
      near.value = true;
      nearby?.disconnect();
    },
    { rootMargin: '100% 0px' }
  );
  nearby.observe(section.value!);
  if (matchMedia('(prefers-reduced-motion: reduce), (max-width: 900px)').matches) return;
  addEventListener('scroll', onScroll, { passive: true });
});
onBeforeUnmount(() => {
  nearby?.disconnect();
  removeEventListener('scroll', onScroll);
  cancelAnimationFrame(frame);
});
</script>

<template>
  <section ref="section" class="story" aria-labelledby="story-title">
    <h2 id="story-title">One head, from the scan to the field</h2>

    <div class="split">
      <div class="picture story-frames">
        <img
          v-for="(s, i) in steps"
          :key="s.id"
          :src="src(i)"
          :alt="i === active ? s.alt : ''"
          :aria-hidden="i !== active"
          :class="{ on: i === active }"
          width="1600"
          height="1500"
          loading="lazy"
          decoding="async"
        />
      </div>

      <ol class="steps">
        <li v-for="(s, i) in steps" :key="s.id" ref="items" :class="{ on: i === active }">
          <button type="button" :aria-pressed="i === active" @click="active = i">
            {{ s.title }}
          </button>
          <p>
            {{ s.text }}
            <a v-if="s.link" :href="withBase(s.link.href)">{{ s.link.text }}</a>
          </p>
        </li>
      </ol>
    </div>
  </section>
</template>

<style scoped>
h2 {
  margin: 0;
  max-width: 40rem;
  font: 500 var(--t-size-title) / 1.12 var(--t-font-display);
  letter-spacing: -0.01em;
  text-wrap: balance;
}
.split {
  display: grid;
  grid-template-columns: minmax(0, 7fr) minmax(0, 4fr);
  gap: clamp(2rem, 5vw, 5rem);
  margin-top: 2.5rem;
}
.picture {
  position: sticky;
  top: calc(var(--vp-nav-height) + 2rem);
  align-self: start;
  display: grid;
  aspect-ratio: 16 / 15;
  max-height: calc(100svh - var(--vp-nav-height) - 4rem);
}
.picture img {
  grid-area: 1 / 1;
  width: 100%;
  height: 100%;
  object-fit: contain;
  opacity: 0;
  transition: opacity 0.5s ease;
}
.picture img.on {
  opacity: 1;
}
/* The frames are rendered on the dark page colour; on the light page they share one dark panel. */
:global(html:not(.dark) .story-frames) {
  background: #16181c;
  border-radius: 6px;
}

.steps {
  margin: 0;
  padding: 0;
  list-style: none;
  counter-reset: step;
}
/* Spaced so that each step's text can stand at the middle of the window while the picture is
   pinned: the first one starts half a window down, the last leaves half a window under it. */
.steps li {
  counter-increment: step;
  margin-bottom: 24svh;
}
.steps li:first-child {
  margin-top: calc(50svh - var(--vp-nav-height) - 5rem);
}
.steps li:last-child {
  margin-bottom: calc(50svh - 5rem);
}
.steps button {
  display: flex;
  gap: 0.75rem;
  align-items: baseline;
  padding: 0;
  font: 500 1.45rem / 1.2 var(--t-font-display);
  text-align: left;
  color: var(--t-text-muted);
}
.steps button::before {
  content: counter(step);
  font: 400 0.95rem var(--t-font-ui);
  font-variant-numeric: tabular-nums;
  color: var(--t-text-muted);
}
.steps button:hover,
.steps li.on button {
  color: var(--t-text);
}
.steps li.on button::before {
  color: var(--t-accent);
}
.steps p {
  margin: 0.6rem 0 0;
  max-width: 28em;
  font-size: 1.05rem;
  line-height: 1.6;
  color: var(--t-text-muted);
}
.steps a {
  color: var(--t-accent);
  text-decoration: underline;
  text-decoration-color: var(--t-bg-active);
  text-underline-offset: 3px;
}

/* A phone: one picture above five rows that open, because a sticky picture would cover half the
   screen while the text scrolled under it. */
@media (max-width: 900px) {
  .split {
    grid-template-columns: minmax(0, 1fr);
    gap: 1.5rem;
  }
  .picture {
    position: static;
    max-height: none;
  }
  .steps li,
  .steps li:first-child,
  .steps li:last-child {
    margin: 0;
    border-top: 1px solid var(--t-border);
  }
  .steps li:last-child {
    border-bottom: 1px solid var(--t-border);
  }
  .steps button {
    width: 100%;
    padding: 0.85rem 0;
    font-size: 1.25rem;
    color: var(--t-text);
  }
  .steps button::after {
    content: '+';
    margin-left: auto;
    font: 400 1.4rem / 1 var(--t-font-ui);
    color: var(--t-accent);
  }
  .steps li.on button::after {
    content: '−';
  }
  .steps p {
    display: none;
  }
  .steps li.on p {
    display: block;
    margin: 0 0 1.1rem;
  }
}

/* No sticky picture, no cross-fade: five buttons beside one picture. */
@media (prefers-reduced-motion: reduce) {
  .picture {
    position: static;
  }
  .picture img {
    transition: none;
  }
  .steps li,
  .steps li:first-child,
  .steps li:last-child {
    margin: 0 0 1.5rem;
  }
}
</style>
