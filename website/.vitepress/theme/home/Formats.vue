<script setup lang="ts">
import { withBase } from 'vitepress';

// From docs/USER_GUIDE.md, "Opening data & formats".
const kinds = [
  [
    'Scans',
    'NIfTI, 3D or 4D, including diffusion series and tensors, FreeSurfer MGH and MGZ, NRRD and MetaImage.',
  ],
  ['Atlases', 'Any label volume, named from the lookup table beside it.'],
  ['Surfaces', 'GIfTI and FreeSurfer surfaces, with curvature and .annot parcellations.'],
  ['Head meshes', 'Gmsh .msh from SimNIBS, VTK, MEDIT, STL, PLY, OBJ and OFF.'],
  ['Tractograms', 'TRX, TCK and TRK.'],
  ['Electrodes', 'SimNIBS electrode nets, as .geo or .pos.'],
];

const alt =
  'The Tetravox window: the five open files listed on the left, the head in 3D beside three MRI slices, and the read-out on the right.';
</script>

<template>
  <section class="formats" aria-labelledby="formats-title">
    <h2 id="formats-title">What it opens</h2>

    <figure>
      <img
        v-for="theme in ['dark', 'light']"
        :key="theme"
        :class="`formats-window-${theme}`"
        :src="withBase(`/shots/ui/ui-window-open-${theme}.webp`)"
        :srcset="
          ['.webp 1600w', '-wide.webp 2560w']
            .map((size) => withBase(`/shots/ui/ui-window-open-${theme}${size}`))
            .join(', ')
        "
        sizes="(max-width: 1376px) 100vw, 1280px"
        width="1600"
        height="900"
        loading="lazy"
        :alt="alt"
      />
      <figcaption>
        A T1, a see-through scalp, both cortical surfaces and the 10-20 electrodes, open together at
        one crosshair.
      </figcaption>
    </figure>

    <dl>
      <div v-for="[kind, what] in kinds" :key="kind">
        <dt>{{ kind }}</dt>
        <dd>{{ what }}</dd>
      </div>
    </dl>
    <p>
      DICOM is not read. Convert a series to NIfTI with <code>dcm2niix</code> first.
      <a :href="withBase('/your-data')">Start from what you have</a>
    </p>
  </section>
</template>

<style scoped>
h2 {
  margin: 0;
  font: 500 var(--t-size-title) / 1.12 var(--t-font-display);
  letter-spacing: -0.01em;
  text-wrap: balance;
}

/* The whole page width, so the window reads as the app and not as a thumbnail of it. */
figure {
  margin: 2rem 0 0;
}
img {
  display: block;
  width: 100%;
  height: auto;
  border: 1px solid var(--t-border);
  border-radius: 6px;
}
:global(.dark .formats-window-light),
:global(html:not(.dark) .formats-window-dark) {
  display: none;
}
figcaption {
  margin-top: 0.75rem;
  font-size: var(--t-size-note);
  color: var(--t-text-muted);
}

dl {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 2rem clamp(1.5rem, 4vw, 4rem);
  margin: 2.5rem 0 0;
}
dt {
  font-weight: 600;
  color: var(--t-text);
}
dd {
  margin: 0.25rem 0 0;
  max-width: 24em;
  line-height: 1.55;
  color: var(--t-text-muted);
}
p {
  margin: 2rem 0 0;
  line-height: 1.6;
  color: var(--t-text-muted);
}
code {
  font: 0.9em var(--t-font-mono);
  color: var(--t-text);
}
a {
  color: var(--t-accent);
  text-decoration: underline;
  text-decoration-color: var(--t-bg-active);
  text-underline-offset: 3px;
  white-space: nowrap;
}

@media (max-width: 900px) {
  figure {
    margin-inline: calc(-1 * var(--t-gutter));
  }
  img {
    border-width: 1px 0;
    border-radius: 0;
  }
  figcaption {
    padding: 0 var(--t-gutter);
  }
  dl {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1.5rem;
  }
}
@media (max-width: 560px) {
  dl {
    grid-template-columns: minmax(0, 1fr);
    gap: 1.1rem;
  }
}
</style>
