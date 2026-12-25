<script setup lang="ts">
import { type Vertex } from '../../../../packages/core/model.ts';
const { node } = defineProps<{ node: Vertex }>();
</script>

<template>
  <svg
    viewBox="0 0 24 24"
    :class="'node-mark ' + node.type"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    aria-hidden="true"
  >
    <circle v-if="node.type === 'address'" cx="12" cy="12" r="7" />
    <template v-else>
      <path v-if="node.type === 'contract'" d="m12 3 9 9-9 9-9-9z" />
      <template v-else>
        <rect v-if="node.type === 'transaction'" x="4.5" y="4.5" width="15" height="15" rx="1" />
        <path v-else d="m12 4 9 16H3z" />
      </template>
    </template>
  </svg>
</template>
