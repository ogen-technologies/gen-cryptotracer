<script setup lang="ts">
import { computed } from 'vue';
import type { Run } from '../../../../packages/core/model.ts';
import type { InvestigationFolder } from '../../../../packages/core/projects.ts';
const props = defineProps<{
  folder: InvestigationFolder; nodes: Run[]; active: ReadonlySet<string>;
  retired: ReadonlyMap<string, string>; readonly?: boolean; busy: boolean;
}>();
const emit = defineEmits<{ attach: [node: string]; detach: [node: string] }>();
const members = computed(() => new Set(props.folder.nodes));
const inactive = computed(() => props.folder.nodes.filter(id => !props.active.has(id)));
function choose(node: string, event: Event) {
  const attached = members.value.has(node);
  (event.target as HTMLInputElement).checked = attached;
  if (attached) emit('detach', node); else emit('attach', node);
}
</script>
<template>
  <label v-for="n in nodes" :key="n.id">
    <input type="checkbox" :checked="members.has(n.root.id)" :disabled="readonly || busy" @change="choose(n.root.id, $event)" />
    <span>{{ n.name }}</span>
  </label>
  <div v-for="node in inactive" :key="node" class="retired-reference">
    <span><template v-if="retired.get(node)">{{ retired.get(node) }} · </template>{{ $t('Collecte arrêtée') }}</span>
    <code>{{ node }}</code>
    <button v-if="!readonly" class="secondary small-button" @click="emit('detach', node)">{{ $t('Retirer du dossier') }}</button>
  </div>
</template>
<style lang="scss">
.retired-reference {
  display: grid;
  justify-items: start;
  gap: 4px;
  padding-block: 4px;
  code { min-width: 0; max-width: 100%; color: var(--muted); font-size: 12px; }
}
</style>
