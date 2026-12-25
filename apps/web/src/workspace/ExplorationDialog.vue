<script setup lang="ts">
import { computed, onScopeDispose, shallowRef, watch } from 'vue';
import { resolveInput } from '../../../../packages/core/input.ts';
import {
  short,
  chains,
  type Chain,
  type GraphNode,
  type Run,
} from '../../../../packages/core/model.ts';
import type { ConnectionStep } from '../../../server/connections.ts';
import { useAtlasServices } from '../providers/composables.ts';
import { query } from '../api.ts';
import { branchStages, type ManagedBranch } from '../../../../packages/core/supervision.ts';
import BranchCommand from './BranchCommand.vue';
import BranchRefresh from '../inspection/BranchRefresh.vue';
import Modal from '../ui/Modal.vue';
import Icon from '../ui/Icon.vue';
import ChainBadge from '../inspection/ChainBadge.vue';

const {
  run,
  close,
  onUpdate,
  onLocate,
  onProof,
  inline = false,
  visible = true,
} = defineProps<{
  run: Run;
  close: () => void;
  inline?: boolean;
  visible?: boolean;
  onUpdate?: (r: Run) => void;
  onLocate: (id: string) => void;
  onProof: (id: string) => void;
}>();
const { call, useLoad, archive } = useAtlasServices();
const base = '/runs/' + run.id,
  input = shallowRef(''),
  candidate = shallowRef(''),
  explore = shallowRef(false);
const depth = shallowRef(1),
  busy = shallowRef(false),
  error = shallowRef(''),
  message = shallowRef(''),
  revision = shallowRef(0);
const first = shallowRef(run.root.id),
  second = shallowRef('');
const requestedPath = shallowRef(''),
  attempts = shallowRef(0);
const structure = () => run.structureRevision ?? run.graphRevision ?? run.revision;
const checkedStructure = shallowRef(structure());
let timer: ReturnType<typeof setTimeout> | undefined;
function refreshEvidence() {
  clearTimeout(timer);
  timer = undefined;
  checkedStructure.value = structure();
}
watch([structure, () => run.status, () => visible], ([next, status, shown]) => {
  if (!shown) {
    clearTimeout(timer);
    timer = undefined;
    return;
  }
  if (next === checkedStructure.value) return;
  if (status !== 'running') refreshEvidence();
  else timer ??= setTimeout(refreshEvidence, 2000);
});
onScopeDispose(() => clearTimeout(timer));
const choices = computed(() => resolveInput(input.value.trim()));
watch(choices, (v) => {
  candidate.value = v.length === 1 ? v[0].node.id : '';
});
watch([first, second], () => (requestedPath.value = ''));
const seeds = useLoad<GraphNode[]>(
  () => (visible ? base + '/seeds' : null),
  () => checkedStructure.value + '/' + revision.value,
);
const connection = useLoad<{ found: boolean; truncated: boolean; steps: ConnectionStep[] }>(
  () => (visible && requestedPath.value) || null,
  () => checkedStructure.value + '/' + attempts.value,
);
const path = computed(() => (requestedPath.value ? connection.data : undefined));
async function perform(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    await action();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
const mode = computed(() => run.options.explorationMode ?? 'auto');
const page = shallowRef(0);
const selected = shallowRef('');
const monitored = shallowRef(false);
const branches = useLoad<{ items: ManagedBranch[]; next: number | null; monitored: number }>(
  () => (inline && visible ? query(base + '/branches', { offset: page.value, monitoring: monitored.value ? '1' : undefined }) : null),
  () => [checkedStructure.value, run.status, mode.value, revision.value].join('/'),
);
function add() {
  void perform(async () => {
    const n = await call<GraphNode>(base + '/seeds', 'POST', {
      input: input.value,
      candidate: candidate.value,
      depth: explore.value ? depth.value : 0,
    });
    revision.value++;
    input.value = '';
    second.value = n.id;
    message.value = 'Entrée de collecte enregistrée.';
    onUpdate?.(await call<Run>(base));
  });
}
function connect() {
  message.value = '';
  const next = query(base + '/connections', { a: first.value, b: second.value });
  if (next === requestedPath.value) attempts.value++;
  else requestedPath.value = next;
}
function endpointLabel(id: string) {
  const [chain, , ...value] = id.split(':');
  return (chains[chain as Chain]?.symbol ?? chain) + ' · ' + short(value.join(':'));
}
</script>
<template>
  <component
    :is="inline ? 'div' : Modal"
    v-bind="
      inline ? {} : { title: archive ? $t('Entrées de collecte') : $t('Piloter l’exploration'), close }
    "
  >
    <div class="exploration-form launch-form">
      <section v-if="inline">
        <h3>{{ $t('Branches du dossier') }}</h3>
        <button v-if="monitored || branches.data?.monitored" type="button" class="secondary small-button"
          :aria-pressed="monitored" @click="monitored = !monitored; page = 0">
          <Icon name="refresh" :size="14" /> {{ $t('Sous surveillance') }} · {{ branches.data?.monitored ?? 0 }}
        </button>
        <p v-if="monitored && branches.data?.monitored === 0" class="cv-muted">{{ $t('Aucune branche sous surveillance.') }}</p>
        <div v-for="b in branches.data?.items" :key="b.id" class="cv-row">
          <div>
            <strong :title="b.value"><ChainBadge :chain="b.chain" /> {{ b.label || short(b.value) }}</strong>
            <small v-if="b.color" :style="{ color: b.color }">{{ $t('Repère') }}</small>
            <small
              >{{
                b.id === run.root.id
                  ? run.name
                  : b.seed
                    ? $t('Entrée de collecte')
                    : $t('Branche choisie')
              }}
              ·
              {{
                b.stage
                  ? $t(branchStages[b.stage])
                  : !b.active && b.seed
                    ? $t('Ajouté seulement')
                    : $t('Enregistré')
              }}</small
            >
            <small v-if="b.watchMinutes">{{ $t('Surveillance périodique') }} · {{ b.watchMinutes < 60 ? b.watchMinutes + ' min' : b.watchMinutes / 60 + ' h' }}</small>
            <button v-if="b.stage === 'rediscovery' && b.watchMinutes && !archive" class="cv-link" type="button" :disabled="busy"
              @click="perform(async () => { await call(base + '/branches/refresh','POST',{node:b.id, minutes:0}); revision++; })">
              {{ $t('Arrêter la surveillance') }}
            </button>
            <small v-if="b.grantedDepth"
              >{{ $t('Profondeur déjà choisie') }} · {{ b.grantedDepth }}</small
            >
            <div v-if="b.stage !== 'rediscovery'" class="branch-actions">
              <button type="button" class="cv-link" @click="onLocate(b.id)">
                <Icon name="focus" :size="14" /> {{ $t('Localiser') }}
              </button>
              <button
                v-if="!run.example"
                type="button"
                class="cv-link"
                :aria-expanded="selected === b.id"
                @click="selected = selected === b.id ? '' : b.id"
              >
                <Icon name="route" :size="14" /> {{ $t('Gérer la branche') }}
              </button>
            </div>
            <template v-if="selected === b.id && b.stage !== 'rediscovery'">
              <BranchCommand :run="run" :node="b.id" @changed="revision++" />
              <BranchRefresh v-if="!archive && !run.example" :run="run" :node="b.id" @changed="revision++" />
            </template>
          </div>
        </div>
        <p v-if="branches.error" role="alert">{{ $message(branches.error) }}
          <button type="button" class="cv-link" @click="revision++">{{ $t('Réessayer') }}</button>
        </p>
        <p v-else-if="!branches.data" class="cv-muted" role="status">{{ $t('Chargement…') }}</p>
        <p v-else-if="!monitored && !branches.data.items.length" class="cv-muted">{{ $t('Aucune branche enregistrée.') }}</p>
        <div v-if="page || branches.data?.next" class="pager">
          <button :disabled="!page" @click="page -= 25">{{ $t('Précédentes') }}</button>
          <button :disabled="!branches.data?.next" @click="page += 25">
            {{ $t('Suivantes') }}
          </button>
        </div>
      </section>
      <section v-else>
        <h3>{{ $t('Entrées de collecte') }}</h3>
        <button class="seed-row" v-for="s in seeds.data" :key="s.id" @click="onLocate(s.id)">
          <ChainBadge :chain="s.chain" /> {{ s.label || short(s.value) }}
        </button>
      </section>
      <form v-if="!archive && !run.example" class="launch-form" @submit.prevent="add">
        <label
          >{{ $t('Ajouter une entrée de collecte') }}
          <input
            v-model="input"
            :placeholder="$t('Adresse, clé publique ou transaction')"
            spellcheck="false"
            autocapitalize="none"
            required
          />
        </label>
        <select
          v-if="choices.length > 1"
          v-model="candidate"
          :aria-label="$t('Réseau et type')"
          required
        >
          <option value="" disabled>{{ $t('Réseau et type') }}</option>
          <option v-for="c in choices" :key="c.node.id" :value="c.node.id">
            {{ chains[c.node.chain].name }} · {{ $t(c.format) }}
          </option>
        </select>
        <label class="extend-check"
          ><input type="checkbox" v-model="explore" /> {{ $t('Explorer dès l’ajout') }}</label
        >
        <label v-if="explore && mode === 'manual'" class="depth-field"
          >{{ $t('Profondeur d’extension') }}
          <input v-model.number="depth" type="number" min="1" step="1" required />
        </label>
        <button class="primary primary-button" :disabled="busy || !candidate">
          {{ explore ? $t('Ajouter et explorer') : $t('Ajouter seulement') }}
        </button>
      </form>
      <p v-if="message" role="status">{{ $message(message) }}</p>
      <form v-if="(seeds.data?.length ?? 0) > 1" class="launch-form" @submit.prevent="connect">
        <h3>{{ $t('Chemin documenté') }}</h3>
        <div class="form-grid path-endpoints">
          <label>
            {{ $t('Départ') }}
            <select v-model="first">
              <option v-for="s in seeds.data" :key="s.id" :value="s.id">
                {{ chains[s.chain].symbol }} · {{ short(s.value) }}
              </option>
            </select>
          </label>
          <label>
            {{ $t('Arrivée') }}
            <select v-model="second" required>
              <option disabled value="">{{ $t('Choisir un point') }}</option>
              <option v-for="s in seeds.data" :key="s.id" :value="s.id">
                {{ chains[s.chain].symbol }} · {{ short(s.value) }}
              </option>
            </select>
          </label>
        </div>
        <button class="secondary" :disabled="busy || !second || first === second">
          {{ $t('Chercher une liaison') }}
        </button>
        <p v-if="path && !path.found" role="status">
          {{
            path.truncated
              ? $t('Limite de recherche atteinte.')
              : $t('Aucune liaison documentée dans ce dossier.')
          }}
        </p>
        <ol v-if="path?.found" aria-live="polite">
          <li v-for="s in path.steps" :key="s.from">
            <button
              type="button"
              class="seed-row"
              :title="s.from + ' ↔ ' + s.to"
              @click="onProof(s.event)"
            >
              {{ endpointLabel(s.from) }} ↔ {{ endpointLabel(s.to) }} · {{ $t('Preuve') }}
            </button>
          </li>
        </ol>
      </form>
      <p v-if="error || seeds.error || connection.error" class="error" role="alert">
        {{ $message(error || seeds.error || connection.error) }}
      </p>
    </div>
  </component>
</template>
<style lang="scss">
.exploration-form {
  fieldset {
    border: 0;
    padding: 0;
    margin: 0;
  }
  legend,
  h3 {
    font-weight: 650;
    margin: 0 0 0.6rem;
  }
  .branch-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1rem;
    margin-top: 0.25rem;
  }
  .seed-row {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 2rem;
    margin: 0.15rem;
    overflow-wrap: anywhere;
  }
  .extend-check {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: 0.6rem;
  }
  .extend-check input {
    width: auto;
  }
  @media (max-width: 420px) {
    .path-endpoints {
      grid-template-columns: 1fr;
    }
  }
}
</style>
