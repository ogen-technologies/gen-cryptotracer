<script setup lang="ts" generic="K extends string">
const { items, active, panelId } = defineProps<{
  items: ReadonlyArray<readonly [K, string]>; active: K; label: string; panelId?: string;
}>();
const emit = defineEmits<{ select: [key: K] }>();
function navigate(event: KeyboardEvent, index: number) {
  const n = items.length;
  const next = { ArrowRight: (index + 1) % n, ArrowLeft: (index + n - 1) % n, Home: 0, End: n - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  (event.currentTarget as HTMLElement).parentElement?.querySelectorAll('button')[next]?.focus({ preventScroll: true });
  emit('select', items[next][0]);
}
</script>
<template>
  <nav class="panel-sections" :role="panelId ? 'tablist' : undefined" :aria-label="$t(label)">
    <button v-for="([key, name], i) in items" :key="key" type="button"
      :id="panelId && panelId + '-' + key" :role="panelId ? 'tab' : undefined" :aria-controls="panelId"
      :aria-selected="panelId ? active === key : undefined" :tabindex="panelId && active !== key ? -1 : 0"
      :aria-current="!panelId && active === key ? 'page' : undefined"
      @keydown="navigate($event, i)" @click="emit('select', key)">
      <slot :value="key" :label="$t(name)">{{ $t(name) }}</slot>
    </button>
  </nav>
</template>
