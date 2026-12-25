<script setup lang="ts">
import type { InspectionEntry } from '../inspection/use-selection.ts';
import Icon from '../ui/Icon.vue';
import SidePanel from './SidePanel.vue';
const { entry } = defineProps<{
  entry: InspectionEntry; title: string; context: string; icon: string;
  back: boolean; next: boolean; compact: boolean; expanded: boolean; fromExploration: boolean;
}>();
const emit = defineEmits<{ move: [step: number]; close: []; resize: []; exploration: [] }>();
</script>
<template>
  <SidePanel class="inspection-panel" label="Inspection" :title="title" :context="context" :icon="icon"
    :page="entry.view.type === 'node' ? entry.profile.section : entry.view.type === 'pair' ? entry.view.tab : entry.view.type" :positions="entry.positions"
    close-label="Fermer l’inspection" @close="emit('close')">
    <template v-if="fromExploration" #context>
      <button type="button" class="pane-return" :aria-label="$t('Retour à l’exploration')"
        :title="$t('Retour à l’exploration')" @click="emit('exploration')">
        <Icon name="left" :size="12" />{{ $t('Exploration') }}
      </button>
    </template>
    <template #controls>
      <slot name="actions" />
      <button v-if="back || next" type="button" class="icon-btn icon-button" :disabled="!back"
        :aria-label="$t('Fiche précédente')" :title="$t('Fiche précédente')" @click="emit('move', -1)">
        <Icon name="right" :size="14" class="arrow-back" />
      </button>
      <button v-if="back || next" type="button" class="icon-btn icon-button" :disabled="!next"
        :aria-label="$t('Fiche suivante')" :title="$t('Fiche suivante')" @click="emit('move', 1)">
        <Icon name="right" :size="14" />
      </button>
      <button v-if="compact || entry.view.type === 'pair'" type="button" class="icon-btn icon-button" :aria-expanded="expanded"
        :title="$t(expanded ? 'Réduire la fiche' : 'Agrandir la fiche')"
        :aria-label="$t(expanded ? 'Réduire la fiche' : 'Agrandir la fiche')" @click="emit('resize')">
        <Icon :name="expanded ? 'collapse' : 'expand'" :size="15" />
      </button>
    </template>
    <slot />
  </SidePanel>
</template>
