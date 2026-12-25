<script setup lang="ts">
import Icon from '../../ui/Icon.vue';
import { number } from '../../api.ts';
import { caseTitle } from '../../workspace/cases.ts';
import { deletionLabels, type DeletionEntry } from './use-case-deletions.ts';
const { deletions, deletionStatusUnavailable, submitDeletion, dismissDeletion } = defineProps<{
  deletions: DeletionEntry[];
  deletionStatusUnavailable: boolean;
  submitDeletion: (entry: DeletionEntry) => Promise<boolean>;
  dismissDeletion: (id: string) => void;
}>();
</script>
<template>
  <p v-if="deletionStatusUnavailable" class="muted" role="status">
    {{ $t('Suivi de la suppression indisponible. Reconnexion…') }}
  </p>
  <section v-if="deletions.length" class="case-cleanup" :aria-label="$t('Suivi des suppressions')">
    <div v-for="entry in deletions" :key="entry.id" class="cleanup-row">
      <Icon name="trash" :size="16" />
      <div>
        <strong>{{ caseTitle(entry) }}</strong>
        <span role="status">
          {{
            $t(
              deletionLabels[
                entry.phase === 'scenarios' && entry.section ? entry.section : entry.phase
              ],
            )
          }}
        </span>
        <div
          v-if="entry.tablePercent !== undefined && entry.phase !== 'done'"
          class="cleanup-progress"
        >
          <progress
            :aria-label="$t('Pages parcourues dans la table en cours')"
            :value="entry.tablePercent"
            max="100"
          ></progress>
          <small>{{ number(entry.tablePercent) }} % {{ $t('de la table parcourue') }}</small>
        </div>
        <small v-if="entry.removed && entry.phase !== 'done'">
          {{ number(entry.removed) }} {{ $t('lignes supprimées') }}
        </small>
      </div>
      <button
        v-if="entry.phase === 'failed' || entry.phase === 'unconfirmed'"
        class="secondary small-button"
        @click="submitDeletion(entry)"
      >
        {{ $t('Réessayer') }}
      </button>
      <button
        v-if="entry.phase === 'done' || entry.phase === 'unconfirmed'"
        class="icon-btn icon-button"
        :aria-label="$t('Fermer le message')"
        @click="dismissDeletion(entry.id)"
      >
        <Icon name="close" :size="14" />
      </button>
    </div>
  </section>
</template>
