<script setup lang="ts">
import Crosshair from './Crosshair.vue';
import Formats from './Formats.vue';
import GetIt from './GetIt.vue';
import Hero from './Hero.vue';
import HomeFooter from './HomeFooter.vue';
import Script from './Script.vue';
import Story from './Story.vue';
</script>

<template>
  <div class="bleed">
    <main class="home">
      <Hero />
      <Crosshair />
      <Story />
      <Script />
      <Formats />
      <GetIt />
      <HomeFooter />
    </main>
  </div>
</template>

<style scoped>
/* Lets a picture run to the window's edge without a sideways scroll where scrollbars take space. */
.bleed {
  overflow-x: clip;
}
.home {
  max-width: calc(var(--t-page) + 2 * var(--t-gutter));
  margin: 0 auto;
  padding: 0 var(--t-gutter);
}
/* On small screens the docs theme adds a "Return to top" bar to a page without a sidebar. */
:global(.home-page .VPLocalNav) {
  display: none;
}
/* The space between sections does the work rules and labels would do elsewhere. */
.home > :deep(section + section),
.home > :deep(footer) {
  margin-top: var(--t-section);
}
</style>
