<script setup lang="ts">
import { withBase } from 'vitepress';
</script>

<template>
  <footer class="foot">
    <p>
      The head, its tissues, mesh and fields are the SimNIBS example subject “ernie” (GPL-3.0). The
      tracts are from OpenNeuro diffusion data, tracked with MRtrix3. Tetravox is GPL-3.0 licensed.
    </p>
    <nav aria-label="More">
      <a :href="withBase('/get-started')">First steps</a>
      <a :href="withBase('/developers/')">For developers</a>
      <a href="https://github.com/idossha/tetravox">GitHub</a>
    </nav>
  </footer>
</template>

<style scoped>
.foot {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 1rem 3rem;
  padding: 2rem 0 3rem;
  border-top: 1px solid var(--t-border);
  font-size: var(--t-size-note);
  color: var(--t-text-muted);
}
p {
  max-width: 44em;
  margin: 0;
  line-height: 1.6;
}
nav {
  display: flex;
  gap: 1.5rem;
}
a {
  color: var(--t-text-muted);
  text-decoration: none;
}
a:hover {
  color: var(--t-text);
}
</style>
