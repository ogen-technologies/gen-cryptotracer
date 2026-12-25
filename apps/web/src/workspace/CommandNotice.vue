<script setup lang="ts">
import type { PointFeedback } from '../activities/atlas/use-point-commands.ts';
import Icon from '../ui/Icon.vue';

defineProps<{ feedback?: PointFeedback }>();
defineEmits<{ dismiss: [] }>();
</script>
<template>
  <div
    v-if="feedback"
    class="command-notice"
    :class="{ failed: feedback.error }"
    :role="feedback.error ? 'alert' : 'status'"
    aria-atomic="true"
  >
    <i v-if="feedback.pending" aria-hidden="true" />
    <Icon v-else :name="feedback.error ? 'info' : 'check'" :size="14" />
    <span>{{ $message(feedback.message) }}</span>
    <slot v-if="feedback.error" />
    <button
      v-if="feedback.error"
      type="button"
      class="icon-btn"
      :aria-label="$t('Fermer le message')"
      @click="$emit('dismiss')"
    >
      <Icon name="close" :size="14" />
    </button>
  </div>
</template>
<style lang="scss">
.command-notice {
  display: flex;
  flex: 1 0 100%;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 5px 0;
  color: var(--gen-color-success);
  font-size: 13px;
  line-height: 1.4;
  span {
    flex: 1;
    overflow-wrap: anywhere;
  }
  &.failed {
    color: var(--warn, #e0a047);
  }
  &:has(i) {
    color: var(--accent);
  }
  i {
    width: 12px;
    height: 12px;
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: 50%;
    animation: command-notice-spin 0.85s linear infinite;
  }
  @keyframes command-notice-spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    i {
      animation: none;
    }
  }
}
</style>
