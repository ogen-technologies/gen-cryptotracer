<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import type { Run } from '../../../../packages/core/model.ts';
import { useAtlasServices } from '../providers/composables.ts';
import { query } from '../api.ts';
import Icon from '../ui/Icon.vue';
import When from './When.vue';

const props = defineProps<{ run: Run; node: string }>();
const emit = defineEmits<{ changed: [] }>();
const { call, useLoad } = useAtlasServices();
const open = shallowRef(false),
  neighbors = shallowRef(true),
  minutes = shallowRef(0);
const busy = shallowRef(false),
  revision = shallowRef(0),
  queued = shallowRef<number>(),
  saved = shallowRef(false),
  error = shallowRef('');
const path = computed(() => '/runs/' + props.run.id + '/branches/refresh');
const transaction = computed(() => props.node.includes(':tx:'));
const streamLabels: Record<string, string> = {
  history: 'Historique des adresses',
  transactions: 'Transactions',
  'transactions/trc20': 'Jetons TRC-20 et TRC-721',
  'internal-transactions': 'Opérations internes',
  'token-transfers': 'Transferts de jetons',
  transfers: 'Transferts',
  from: 'Transferts sortants',
  to: 'Transferts entrants',
  owner: 'Autorisations accordées',
  spender: 'Autorisations reçues',
};
type State = {
  requested: number;
  started: number;
  minutes: number;
  neighbors: number;
  due: number;
  busy: number;
  error?: string;
  coverage: { stream: string; height: number | null; incomplete: boolean; awaiting: boolean }[];
};
const state = useLoad<State>(
  () => (open.value ? query(path.value, { node: props.node }) : null),
  () => revision.value,
);
let initialized = false;
watch(
  () => state.data,
  (value) => {
    if (!value || initialized) return;
    initialized = true;
    minutes.value = value.minutes;
    if (value.minutes) neighbors.value = !!value.neighbors;
  },
);
watch(open, (value, _, clean) => {
  if (!value) return;
  const timer = setInterval(() => {
    if (!document.hidden) revision.value++;
  }, 5000);
  clean(() => clearInterval(timer));
});
async function submit(action: 'incremental' | 'full' | 'schedule') {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  saved.value = false;
  queued.value = undefined;
  try {
    const result = await call<{ queued?: number }>(path.value, 'POST', {
      node: props.node,
      neighbors: neighbors.value,
      ...(action === 'schedule' ? { minutes: minutes.value } : { mode: action }),
    });
    queued.value = result.queued;
    saved.value = action === 'schedule';
    emit('changed');
    revision.value++;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <details
    class="branch-refresh"
    @toggle="open = ($event.currentTarget as HTMLDetailsElement).open"
  >
    <summary>
      <Icon name="refresh" :size="15" />
      {{ $t('Réexplorer cette branche') }}
    </summary>
    <div v-if="open" class="branch-refresh-body">
      <small>
        {{
          $t(
            transaction
              ? 'Revérifie le reçu au dernier bloc confirmé.'
              : 'Recherche les nouveaux mouvements et reprend les lacunes connues. La surveillance utilise cette même lecture.',
          )
        }}
      </small>
      <label>
        <input type="checkbox" v-model="neighbors" />
        {{ $t('Inclure les voisins déjà découverts') }}
      </label>
      <div class="refresh-actions">
        <button
          type="button"
          class="secondary small-button"
          :disabled="busy || !state.data"
          @click="submit('incremental')"
        >
          {{ transaction ? $t('Revérifier le reçu') : $t('Actualiser les nouveautés') }}
        </button>
        <button
          v-if="!transaction || neighbors"
          type="button"
          class="cv-link"
          :disabled="busy || !state.data"
          @click="submit('full')"
        >
          {{ transaction ? $t('Relire l’historique des voisins') : $t('Relire tout l’historique') }}
        </button>
      </div>
      <details v-if="state.data?.coverage.length" class="covered-streams">
        <summary>{{ $t('Dernier bloc couvert par index') }}</summary>
        <dl>
          <div v-for="c in state.data.coverage" :key="c.stream">
            <dt>{{ $t(streamLabels[c.stream] ?? c.stream) }}</dt>
            <dd>
              {{ c.height === null ? '—' : '#' + c.height }}
              <span v-if="c.incomplete"> · {{ $t('Couverture incomplète') }}</span>
              <span v-else-if="c.awaiting"> · {{ $t('Vérification en attente') }}</span>
            </dd>
          </div>
        </dl>
      </details>
      <label class="refresh-schedule">
        {{ $t('Surveillance périodique') }}
        <select v-model.number="minutes">
          <option :value="0">{{ $t('Désactivée') }}</option>
          <option :value="15">15 min</option>
          <option :value="60">1 h</option>
          <option :value="360">6 h</option>
          <option :value="1440">24 h</option>
        </select>
      </label>
      <button
        type="button"
        class="secondary small-button"
        :disabled="busy || !state.data"
        @click="submit('schedule')"
      >
        {{ $t('Enregistrer la surveillance') }}
      </button>
      <small v-if="state.data?.started">
        {{ $t('Dernier lancement') }} ·
        <When :at="state.data.started" />
      </small>
      <small v-if="state.data?.minutes && (run.status === 'paused' || run.status === 'limited')">
        {{ $t('Surveillance en attente de reprise du point.') }}
      </small>
      <small v-else-if="state.data?.minutes">
        {{ $t('Prochaine vérification') }} ·
        <When :at="state.data.due" />
      </small>
      <small v-if="saved" role="status">{{ $t('Surveillance enregistrée.') }}</small>
      <small v-else-if="queued !== undefined" role="status">
        {{
          queued ? queued + ' · ' + $t('nœuds à réexplorer') : $t('Réexploration déjà demandée.')
        }}
      </small>
      <small
        v-else-if="state.data && (state.data.requested > state.data.started || state.data.busy)"
        role="status"
      >
        {{ $t('Collecte en attente ou en cours.') }}
      </small>
      <small v-if="error || state.error || state.data?.error" role="alert">
        {{ $message(error || state.error || state.data?.error || '') }}
      </small>
    </div>
  </details>
</template>
<style lang="scss">
.branch-refresh {
  width: 100%;
  padding-block: 0.4rem;
  border-top: 1px solid var(--line);
  summary {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    cursor: pointer;
  }
  .branch-refresh-body {
    display: grid;
    gap: 0.5rem;
    padding-top: 0.6rem;
  }
  .branch-refresh-body small {
    color: var(--muted);
  }
  .branch-refresh-body label {
    display: flex;
    align-items: center;
    gap: 0.4rem;
  }
  .branch-refresh-body button {
    justify-self: start;
  }
  .refresh-actions,
  .covered-streams dl > div {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 0.4rem 0.8rem;
  }
  .covered-streams dl {
    margin: 0.3rem 0;
    font-size: 0.75rem;
  }
  .covered-streams dd {
    margin: 0;
  }
  .refresh-schedule {
    padding-top: 0.5rem;
    border-top: 1px solid var(--line);
    justify-content: space-between;
  }
}
</style>
