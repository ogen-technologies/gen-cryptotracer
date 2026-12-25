<script setup lang="ts">
import { formatTime } from './identity.ts';
const { at } = defineProps<{ at: number | null }>();
</script>

<template>
  <template v-if="at === null">—</template>
  <time v-else :datetime="new Date(at).toISOString()">{{ formatTime.format(at) }} UTC</time>
</template>
