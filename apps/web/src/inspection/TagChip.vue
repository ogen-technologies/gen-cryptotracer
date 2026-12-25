<script setup lang="ts">
import type { NodeTag } from '../../../../packages/core/node-tags.ts';
import Icon from '../ui/Icon.vue';
defineProps<{ tag: NodeTag }>();
</script>
<template>
  <span class="node-tag-chip" :style="{ color: tag.foreground, backgroundColor: tag.background }">
    <Icon name="tag" :size="12" /><span>{{ tag.title }}</span>
  </span>
</template>
<style lang="scss">
.node-tag-chip {
  display: inline-flex;
  align-items: center;
  gap: .32rem;
  width: fit-content;
  max-width: 100%;
  min-width: 0;
  padding: .18rem .46rem;
  border-radius: 4px;
  font-size: .75rem;
  font-weight: 600;
  line-height: 1.35;
  vertical-align: middle;
  svg { flex: none; }
  > span { overflow-wrap: anywhere; }
}
</style>
