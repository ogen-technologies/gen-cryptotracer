<script setup lang="ts">
import { computed } from 'vue';
import { useLabels } from '../providers/composables.ts';
import { translate } from '../locales/messages.ts';
import { type Run } from '../../../../packages/core/model.ts';
import Icon from '../ui/Icon.vue';
import BrandMark from '../ui/BrandMark.vue';
import LanguagePicker from '../ui/LanguagePicker.vue';
import HeaderAction from './HeaderAction.vue';
import HeaderTools from './HeaderTools.vue';
import type { ExplorationDiagnosis } from '../../../../packages/core/supervision.ts';
import type { PointCommands } from '../activities/atlas/use-point-commands.ts';
import { type Dialog, statusLabel, caseTitle, transportAction } from './cases.ts';
const labels = useLabels();
const { hasFolders, folderName, projectName, pointCount, targets, active, show, coverage, diagnosis, commands, expanded, disconnected, remove } =
  defineProps<{
    hasFolders?: boolean;
    folderName?: string;
    projectName?: string;
    pointCount?: number;
    targets?: Run[];
    active?: Run;
    show: (v: Dialog) => void;
    coverage: () => void;
    diagnosis?: ExplorationDiagnosis;
    commands?: PointCommands;
    expanded?: boolean;
    disconnected?: boolean;
    remove: () => void;
  }>();
const emit = defineEmits<{ control: [action: 'pause' | 'resume'] }>();
const connectionAlert = computed(() => disconnected ? translate('Connexion interrompue. Dernières données reçues affichées.') : '');
const transport = computed(() => {
  const action = diagnosis?.action;
  return !active?.example && (action === 'pause' || action === 'resume') ? action : undefined;
});
const actionLabel = computed(() => translate(
  transport.value === 'pause' ? 'Mettre l’exploration en pause' : 'Reprendre l’exploration',
));
const actions = computed(() => {
  if (!targets || targets.length === 1 && active?.id === targets[0].id) {
    return transport.value && active
      ? [{ action: transport.value, label: actionLabel.value, busy: !!commands?.get(active.id)?.pending }]
      : [];
  }
  return (['pause', 'resume'] as const).flatMap(action => {
    const group = targets.filter(p => transportAction(p) === action);
    if (!group.length) return [];
    const idle = group.filter(p => !commands?.get(p.id)?.pending);
    const label = translate(action === 'pause' ? 'Suspendre les collectes en cours' : 'Reprendre les collectes en pause');
    return [{ action, label: label + ' (' + (idle.length || group.length) + ')', busy: !idle.length }];
  });
});
const single = computed(() => targets ? targets.length === 1 ? targets[0] : undefined : active);
const manual = computed(() => single.value?.options.explorationMode === 'manual');
const mode = computed(() => translate(targets?.length === 0 ? 'Choisir les nœuds principaux' : targets && targets.length > 1 ? 'Pilotage groupé' : manual.value ? 'Manuel' : 'Automatique'));
const statusIcon = computed(() => {
  if (active?.status === 'waiting' && !active.example) return 'split';
  if (active?.status === 'complete' && !active.example) return 'check';
  return 'info';
});
const state = computed(() => {
  const point = single.value;
  if (point) {
    const feedback = commands?.get(point.id);
    if (feedback?.pending) return translate(feedback.message);
    if (feedback?.error) return translate('Commande à vérifier');
    return translate(point.id === active?.id && diagnosis ? diagnosis.label : statusLabel(point));
  }
  if (targets?.some(p => commands?.get(p.id)?.error)) return translate('Commande à vérifier');
  if (targets?.length) return targets.filter(p => p.status === 'running').length + ' / ' + targets.length + ' ' + translate('en collecte');
  return '';
});
const caption = computed(() => [translate('Exploration'), mode.value, state.value].filter(Boolean).join(' · '));
const shortState = computed(() => state.value === translate('Exploration en cours') ? translate('En cours') : state.value);
const projectTitle = computed(() => (active?.example && projectName ? translate(projectName) : projectName) ||
  (active ? caseTitle(active) : translate('Ouvrir un projet')));
const targetTitle = computed(() => targets?.length === 1 ? caseTitle(targets[0]) :
  targets ? targets.length + ' / ' + (pointCount ?? 0) + ' ' + translate('ciblés') : undefined);
const utilities = computed(() => [
  { icon: 'globe', label: labels.sources, action: () => show('sources') },
  ...(hasFolders ? [{ icon: 'database', label: translate('Stockage du projet'), action: () => show('storage') }] : []),
  { icon: 'sliders', label: labels.settings, action: () => show('settings'), disabled: !active || active.example || active.role === 'atlas' },
  ...(active && active.role !== 'atlas' && (!active.project || pointCount === 1) ? [{
    icon: 'trash', label: translate(active.role === 'primary' ? 'Retirer le statut principal' : active.project ? 'Supprimer le point actif' : 'Supprimer le dossier ouvert'),
    disabled: active.example, destructive: true, action: remove,
  }] : []),
]);
</script>

<template>
  <header class="atlas-header" data-live>
    <div class="atlas-brand">
      <BrandMark :size="34" />
      <span aria-hidden="true">Crypto<strong>Tracer</strong></span>
    </div>
    <div class="case-bar">
      <div class="project-control" :data-disconnected="disconnected || undefined">
        <span class="visually-hidden" role="status">{{ connectionAlert }}</span>
        <button type="button" class="case-switcher project-switcher" :title="connectionAlert || projectTitle"
          :aria-description="connectionAlert || undefined" :aria-label="active && !active.project ? labels.cases : $t('Ouvrir un projet')" @click="show(active && !active.project ? 'cases' : 'projects')">
          <span><small>{{ $t(disconnected ? 'Direct coupé' : 'Projet') }}</small><strong>{{ projectTitle }}</strong></span><Icon name="down" :size="13"/>
        </button>
        <button type="button" class="icon-btn icon-button create-project" :title="$t('Créer un projet')" :aria-label="$t('Créer un projet')" @click="show('projectNew')"><Icon name="plus" :size="15" /></button>
      </div>
      <button v-if="hasFolders" type="button" class="case-switcher folder-switcher" :aria-label="$t('Dossiers d’enquête')" :title="folderName || $t('Dossiers d’enquête')" @click="show('folders')">
        <Icon name="folder" :size="16"/><span>{{ $t('Dossiers d’enquête') }}</span>
      </button>
      <button v-if="projectName" type="button" class="case-switcher layer-switcher" :aria-label="$t('Nœuds principaux')" :title="targetTitle || $t('Nœuds principaux')" @click="show('layers')">
        <Icon name="layers" :size="16"/><span><small>{{ $t('Nœuds principaux') }}</small><strong>{{ targetTitle ?? pointCount }}</strong></span><b class="compact-count">{{ pointCount ?? 0 }}</b>
      </button>
      <div v-if="active && active.role!=='atlas'" class="exploration-capsule">
        <button
          v-for="item in actions" :key="item.action"
          type="button"
          class="exploration-transport"
          :data-action="item.action"
          :aria-label="item.label"
          :title="item.label"
          :disabled="item.busy"
          :aria-busy="item.busy"
          @click="emit('control', item.action)"
        >
          <Icon :name="item.action === 'pause' ? 'pause' : 'play'" :size="14" />
        </button>
        <button type="button" class="exploration-trigger" :aria-label="caption" :title="caption"
          :aria-expanded="expanded" @click="coverage">
          <Icon v-if="!actions.length" :name="statusIcon" :size="15" />
          <span class="coverage-trigger">
            <b>{{ $t('Exploration') }}<span class="mode-full"> · {{ mode }}</span></b>
            <small v-if="state">{{ shortState }}</small>
          </span>
        </button>
      </div>
    </div>
    <slot />
    <nav class="case-tools" :aria-label="labels.caseActions">
      <HeaderTools :items="utilities" />
      <HeaderAction
        icon="download"
        :label="labels.export"
        :action="() => show('export')"
        :disabled="!active"
      />
      <LanguagePicker />
    </nav>
  </header>
</template>
