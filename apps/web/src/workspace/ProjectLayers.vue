<script setup lang="ts">
import type { Run } from '../../../../packages/core/model.ts';
import { storageLabel } from '../../../../packages/core/storage.ts';
import CommandNotice from './CommandNotice.vue';
import type { PointCommands } from '../activities/atlas/use-point-commands.ts';
import { diagnoseExploration, type ExplorationDiagnosis } from '../../../../packages/core/supervision.ts';
import { statusLabel, transportAction } from './cases.ts';
import Icon from '../ui/Icon.vue';
const { points, active, targets = [], readonly, commands, diagnosis } = defineProps<{
  points: Run[];
  active: string;
  targets?: string[];
  readonly?: boolean;
  commands?: PointCommands;
  diagnosis?: ExplorationDiagnosis;
}>();
const emit = defineEmits<{
  locate: [point: Run];
  inspect: [point: Run];
  toggle: [id: string];
  add: [];
  rename: [point: Run];
  storage: [point: Run];
  remove: [point: Run];
  control: [point: Run];
  dismissCommand: [id: string];
}>();

function collectionLabel(point: Run) {
  // The storage button already explains any quota or disk restriction.
  if (point.storageIssue) return statusLabel(point);
  return point.id === active && diagnosis && diagnosis.action !== 'storage'
    ? diagnosis.label
    : diagnoseExploration(point).label;
}
</script>
<template>
  <section class="project-layers">
    <p class="muted" v-if="!readonly && points.length">{{ $t('Cochez les nœuds principaux dont vous souhaitez piloter la collecte.') }}</p>
    <div
      v-for="point in points"
      :key="point.id"
      class="project-layer"
      :class="{ active: point.id === active }"
    >
      <label>
        <input
          v-if="!readonly" type="checkbox" :aria-label="$t('Cibler pour la collecte')+' · '+point.name"
          :checked="targets.includes(point.id)" @change="emit('toggle', point.id)"
        />
        <span>
          <strong>{{ point.example ? $t(point.name) : point.name }}</strong>
          <small v-if="!readonly && !point.example">
            {{ $t(point.options.explorationMode === 'manual' ? 'Manuel' : 'Automatique') }} ·
            {{ $t(collectionLabel(point)) }}
          </small>
          <small><template v-if="readonly || point.example">{{ $t(statusLabel(point)) }} · </template>{{ point.nodes }} {{ $t(point.nodes === 1 ? 'nœud' : 'nœuds') }}</small>
        </span>
      </label>
      <button
        v-if="!readonly && !point.example"
        class="icon-btn"
        :aria-label="$t('Renommer') + ' ' + point.name"
        @click="emit('rename', point)"
      >
        <Icon name="pencil" :size="14" />
      </button>
      <button
        v-if="!readonly && transportAction(point)"
        class="icon-btn"
        :aria-label="
          $t(
            point.status === 'running'
              ? 'Mettre l’exploration en pause'
              : 'Reprendre l’exploration',
          ) +
          ' ' +
          point.name
        "
        :disabled="commands?.get(point.id)?.pending"
        :aria-busy="commands?.get(point.id)?.pending"
        @click="emit('control', point)"
      >
        <Icon :name="point.status === 'running' ? 'pause' : 'play'" :size="14" />
      </button>
      <button
        v-if="!readonly"
        class="icon-btn"
        :class="{ 'has-storage-issue': point.storageIssue }"
        :aria-label="$t('Stockage') + ' · ' + point.name"
        @click="emit('storage', point)"
      >
        <Icon name="database" :size="14" />
      </button>
      <button
        v-if="!readonly && !point.example"
        class="icon-btn"
        :aria-label="$t(point.role==='primary' ? 'Retirer le statut principal' : 'Supprimer') + ' ' + point.name"
        @click="emit('remove', point)"
      >
        <Icon name="trash" :size="14" />
      </button>
      <button class="icon-btn" :aria-label="$t('Localiser')+' · '+point.name" @click="emit('locate',point)"><Icon name="focus" :size="15"/></button>
      <button v-if="!readonly" class="icon-btn" :aria-label="$t('Détails de collecte')+' · '+point.name" @click="emit('inspect',point)"><Icon name="sliders" :size="15"/></button>
      <CommandNotice :feedback="commands?.get(point.id)" @dismiss="emit('dismissCommand', point.id)" />
      <button v-if="!readonly && point.storageLevel" class="layer-storage" @click="emit('storage', point)">
        {{ $t(point.storageIssue ? storageLabel(point.storageIssue, point.storageScope) : 'Plus de 80 % du quota de stockage est utilisé.') }}
        <span>{{ $t('Gérer le stockage') }}</span>
      </button>
    </div>
    <button
      v-if="!readonly && !points.some((p) => p.example)"
      type="button"
      class="secondary small-button"
      @click="emit('add')"
    >
      <Icon name="plus" :size="15" />
      {{ $t('Ajouter un nœud principal') }}
    </button>
  </section>
</template>
