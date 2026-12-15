<script setup lang="ts">
/** The switch under a live scene: one button a scene, named by the scene. */
import type { SceneId } from './contract';
import { SCENES } from './scenes';

defineProps<{ scenes: SceneId[]; label: string }>();
const chosen = defineModel<SceneId>({ required: true });
</script>

<template>
  <div class="choices" role="group" :aria-label="label">
    <button
      v-for="id in scenes"
      :key="id"
      type="button"
      :aria-pressed="chosen === id"
      @click="chosen = id"
    >
      {{ SCENES[id].name }}
    </button>
  </div>
</template>

<style scoped>
.choices {
  display: flex;
  gap: 0.25rem;
}
button {
  padding: 0.45rem 1rem;
  border-radius: 6px;
  font-size: 0.95rem;
  color: var(--t-text-muted);
}
button:hover {
  color: var(--t-text);
  background: var(--t-bg-hover);
}
button[aria-pressed='true'] {
  color: var(--t-text);
  background: var(--t-bg-active);
}
</style>
