<script setup lang="ts">
import { type CSSProperties } from 'vue';
import { paths } from './icon-paths.ts';
const {
  name,
  size = 18,
  style,
} = defineProps<{
  name: string;
  size?: number;
  style?: CSSProperties;
}>();
</script>

<template>
  <svg
    aria-hidden="true"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.65"
    stroke-linecap="round"
    stroke-linejoin="round"
    :style="style"
  >
    <path :d="paths[name] || paths.network" />
  </svg>
</template>
