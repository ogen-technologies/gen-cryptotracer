<script setup lang="ts">
import { shallowRef } from 'vue';
import Icon from '../ui/Icon.vue';
import { usePanelScroll } from './use-panel-scroll.ts';
import './side-panel.css';
const props = defineProps<{
  label: string; title: string; context?: string; icon: string; closeLabel: string;
  page?: string; positions: Map<string, number>; panelId?: string; labelledby?: string;
}>();
const emit = defineEmits<{ close: [] }>();
const body = shallowRef<HTMLElement | null>(null), content = shallowRef<HTMLElement | null>(null);
usePanelScroll(body, content, () => props.page, () => props.positions);
</script>
<template>
  <section class="side-panel" :aria-label="$t(label)">
    <header class="pane-head investigation-heading">
      <span class="pane-icon"><Icon :name="icon" :size="17" /></span>
      <div class="pane-subject">
        <h2 tabindex="-1">{{ $t(title) }}</h2>
        <slot name="context"><small v-if="context" :title="context">{{ context }}</small></slot>
      </div>
      <div class="pane-controls">
        <slot name="controls" />
        <button
          type="button"
          class="icon-btn icon-button"
          :aria-label="$t(closeLabel)"
          :title="$t(closeLabel)"
          @click="emit('close')"
        >
          <Icon name="close" :size="15" />
        </button>
      </div>
    </header>
    <slot name="navigation" />
    <div ref="body" class="pane-body" :id="panelId" :role="panelId ? 'tabpanel' : undefined"
      :aria-labelledby="labelledby" tabindex="0">
      <div ref="content"><slot /></div>
    </div>
  </section>
</template>
