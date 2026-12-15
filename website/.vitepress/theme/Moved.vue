<script setup lang="ts">
import { onMounted } from 'vue';
import { withBase } from 'vitepress';

/** Left at the address of a page that was merged into another, so old links still arrive. */
const props = defineProps<{ to: string; title: string }>();

// `replace`, so that Back does not land here and forward the reader again.
onMounted(() => location.replace(withBase(props.to)));
</script>

<template>
  <p>
    This page is now part of <a :href="withBase(to)">{{ title }}</a
    >.
  </p>
</template>
