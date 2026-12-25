<script setup lang="ts">
import Icon from '../ui/Icon.vue';
const {
  icon,
  label,
  action,
  disabled = false,
  iconOnly = false,
  caption,
} = defineProps<{
  icon: string;
  label: string;
  action: () => void;
  disabled?: boolean;
  iconOnly?: boolean;
  caption?: string;
}>();
</script>

<template>
  <button
    class="atlas-icon"
    :class="iconOnly ? 'icon-button' : 'header-action'"
    type="button"
    :aria-label="$t(label)"
    :title="$t(label)"
    :disabled="disabled"
    @click="action"
  >
    <Icon :name="icon" :size="17" />
    <span v-if="!iconOnly" class="utility-label">{{ $t(caption ?? label) }}</span>
  </button>
</template>
