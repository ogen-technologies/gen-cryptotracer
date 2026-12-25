<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import { coverageState, type AccountSection } from '../../../../packages/core/account-profile.ts';
import When from './When.vue';
const { data, error, loading, offline, refresh, solana, assets } = defineProps<{
  data?: AccountSection;
  error: string;
  loading: boolean;
  offline: boolean;
  solana: boolean;
  assets?: boolean;
  refresh: () => void;
}>();
const busy = computed(() => data?.state === 'queued' || data?.state === 'running');
const snapshot = computed(() => data?.snapshot);
const coverage = computed(() => snapshot.value?.coverage ?? []);
const quality = computed(
  () =>
    ({
      covered: 'Sources consultées',
      partial: 'Couverture partielle',
      unavailable: 'Indisponible',
    })[coverageState(coverage.value)],
);
const coolingDown = shallowRef(false);
watch(
  () => data?.attempt?.retryAt,
  (at, _, cleanup) => {
    const delay = (at ?? 0) - Date.now();
    coolingDown.value = delay > 0;
    if (!coolingDown.value) return;
    const timer = setTimeout(() => {
      coolingDown.value = false;
    }, delay);
    cleanup(() => clearTimeout(timer));
  },
  { immediate: true },
);
</script>
<template>
  <div class="profile-reading">
    <div class="reading-toolbar">
      <small v-if="snapshot">
        {{ $t('Relevé du') }}
        <When :at="snapshot.observedAt" />
      </small>
      <small v-else-if="!busy && !loading && (offline || assets)">{{ $t('Aucun relevé enregistré dans ce dossier.') }}</small>
      <button
        v-if="!offline"
        type="button"
        class="profile-link"
        :disabled="busy || loading || coolingDown"
        @click="refresh"
      >
        {{ $t(assets && !snapshot ? 'Obtenir les actifs' : 'Actualiser') }}
      </button>
    </div>
    <p v-if="error" role="alert">{{ $message(error) }}</p>
    <p v-else-if="busy || loading" role="status">
      {{ data?.state === 'queued' ? $t('En attente du collecteur…') : $t('Lecture en cours…') }}
    </p>
    <p v-if="data?.attempt?.issues.length" role="status">
      {{ $t('Dernier essai du') }}
      <When :at="data.attempt.at" />
      · {{ data.attempt.issues.map($message).join(' · ') }}
      <span v-if="coolingDown">
        {{ $t('Reprise possible après') }}
        <When :at="data.attempt.retryAt" />
        .
      </span>
    </p>
    <details v-if="coverage.length" class="reading-sources">
      <summary>{{ $t(quality) }}</summary>
      <div v-for="c in coverage" :key="c.source + c.label">
        <strong>{{ $t(c.label) }}</strong>
        <small>
          {{ c.source === 'Exemple synthétique local' ? $t(c.source) : c.source }}
          <template v-if="c.height != null">
            · {{ solana ? 'Slot' : $t('Bloc') }} {{ c.height }}
          </template>
        </small>
        <small v-if="c.detail || c.state !== 'covered'">
          {{ $message(c.detail) || (c.state === 'partial' ? $t('Données partielles.') : $t('Source indisponible.')) }}
        </small>
      </div>
    </details>
  </div>
</template>
