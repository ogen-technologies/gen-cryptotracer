<script setup lang="ts">
import { shallowRef, useId, watch } from 'vue';
import Icon from '../ui/Icon.vue';
import HeaderAction from './HeaderAction.vue';

defineProps<{ items: { icon: string; label: string; action: () => void; disabled?: boolean; destructive?: boolean }[] }>();
const open = shallowRef(false), container = shallowRef<HTMLElement>(), trigger = shallowRef<HTMLButtonElement>();
const id = useId();
function close(restore = false) {
  open.value = false;
  if (restore) trigger.value?.focus();
}
function activate(action: () => void) {
  close(true);
  action();
}
watch(open, (shown, _, cleanup) => {
  if (!shown) return;
  const outside = (event: Event) => { if (!container.value?.contains(event.target as Node)) close(); };
  document.addEventListener('pointerdown', outside);
  document.addEventListener('focusin', outside);
  cleanup(() => {
    document.removeEventListener('pointerdown', outside);
    document.removeEventListener('focusin', outside);
  });
});
</script>
<template>
  <div ref="container" class="header-tools-disclosure" @keydown.esc.stop.prevent="close(true)">
    <button ref="trigger" class="atlas-icon tools-trigger" type="button" :aria-label="$t('Outils du projet')" :title="$t('Outils du projet')"
      :aria-expanded="open" :aria-controls="id" @click="open = !open"><Icon name="more" :size="17" /><span>{{ $t('Outils') }}</span></button>
    <div v-if="open" :id="id" role="group" :aria-label="$t('Outils du projet')" class="header-tools-list">
      <HeaderAction v-for="item in items" :key="item.icon" :icon="item.icon" :label="item.label"
        :class="{ 'delete-case-action': item.destructive }" :disabled="item.disabled" :action="() => activate(item.action)" />
    </div>
  </div>
</template>
