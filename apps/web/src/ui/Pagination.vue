<script setup lang="ts">
import { number } from '../api.ts';
const {
  offset,
  total,
  size,
  onChange,
  compact = false,
} = defineProps<{
  offset: number;
  total: number;
  size: number;
  onChange: (n: number) => void;
  compact?: boolean;
}>();
</script>

<template>
  <div
    v-if="!(compact && total <= size && !offset)"
    :class="compact ? 'record-pager' : 'pager'"
    role="group"
    aria-label="Pagination"
  >
    <span>
      {{ offset < total ? number(offset + 1) + '–' + number(Math.min(offset + size, total)) : '0' }}
      {{ $t('sur') }}
      {{ number(total) }}
    </span>
    <button
      :aria-label="$t('Page précédente')"
      :disabled="!offset"
      @click="onChange(Math.max(0, offset - size))"
    >
      ‹
    </button>
    <button
      :aria-label="$t('Page suivante')"
      :disabled="offset + size >= total"
      @click="onChange(offset + size)"
    >
      ›
    </button>
  </div>
</template>
