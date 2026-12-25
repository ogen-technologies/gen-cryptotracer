<script setup lang="ts">
import CommandNotice from './CommandNotice.vue';
import type { PointFeedback } from '../activities/atlas/use-point-commands.ts';
import { caseTitle } from './cases.ts';
import { regionalLocale, translate } from '../locales/messages.ts';
import { computed, shallowRef, useId, watch } from 'vue';
import { chains, type Run } from '../../../../packages/core/model.ts';
import { storageAdvice } from '../../../../packages/core/storage.ts';
import {
  idleActivity,
  type CollectionActivity,
  type Operations as OperationState,
  type OperationsOverview,
  type ExplorationDiagnosis,
} from '../../../../packages/core/supervision.ts';
import { number } from '../api.ts';
import { useAtlasServices } from '../providers/composables.ts';
import ExplorationDialog from './ExplorationDialog.vue';
import { formatBytes } from '../locales/bytes.ts';
import Icon from '../ui/Icon.vue';
import Operations from './Operations.vue';
import CoverageIssues from './CoverageIssues.vue';
import CollectionScope from './CollectionScope.vue';
import SidePanel from './SidePanel.vue';
import PanelSections from './PanelSections.vue';
import './coverage.css';

const props = defineProps<{
  run: Run;
  open: boolean;
  returnsToRecord: boolean;
  activity?: CollectionActivity;
  error?: string;
  onClose: () => void;
  diagnosis: ExplorationDiagnosis;
  overview?: OperationsOverview;
  feedback?: PointFeedback;
  onStorage: () => void;
  onSettings: () => void;
  onScope: () => void;
  onMode: (mode: 'auto' | 'manual') => void;
  onUpdate: (r: Run) => void;
  onProof: (id: string) => void;
  onLocate: (id: string) => void;
  onPause: () => void;
  onResume: () => void;
  onRecheck: () => void;
}>();
defineEmits<{ dismissCommand: [] }>();
const tabs = [['overview', 'Suivi'], ['branches', 'Branches'], ['coverage', 'Couverture']] as const;
const tab = shallowRef<(typeof tabs)[number][0]>('overview');
const panelId = useId();
const positions = new Map<string, number>();
const queueOpen = shallowRef(false);
const actions = {
  pause: 'Mettre en pause',
  resume: 'Reprendre',
  branches: 'Choisir une branche',
  coverage: 'Examiner les lacunes',
  limits: 'Ajuster les limites',
  storage: 'Gérer le stockage',
  recheck: 'Revérifier ce dossier',
};
function primary() {
  const key = props.diagnosis.action;
  if (key)
    ({
      pause: props.onPause,
      resume: props.onResume,
      branches: () => { tab.value = 'branches'; },
      coverage: () => { tab.value = 'coverage'; },
      limits: props.onSettings,
      storage: props.onStorage,
      recheck: props.onRecheck,
    })[key]();
}
const gapPage = shallowRef(0),
  receiptPage = shallowRef(0),
  activePage = shallowRef(0);
const clock = shallowRef(0);
watch(
  () => props.open && (tab.value === 'coverage' || (tab.value === 'overview' && queueOpen.value)),
  (poll, _, cleanup) => {
    if (!poll) return;
    const timer = setInterval(() => {
      if (!document.hidden) clock.value++;
    }, 5000);
    cleanup(() => clearInterval(timer));
  },
  { immediate: true },
);
const base = computed(() => '/runs/' + props.run.id);
const { useLoad } = useAtlasServices();
const operations = useLoad<OperationState>(
  () =>
    props.open && tab.value === 'overview' && queueOpen.value ? base.value + '/operations?view=queue' : null,
  () => [clock.value, props.run.status, props.run.options.explorationMode].join('/'),
);
const ops = computed(() => props.overview);
const live = computed(() => (props.run.status === 'running' ? props.activity : idleActivity));
const queued = computed(() => {
  if (!live.value) return undefined;
  const leased = live.value.nodes.reduce(
    (n, node) => n + node.tasks.reduce((n, t) => n + t.count, 0),
    live.value.verifying,
  );
  return Math.max(0, props.run.pending - leased);
});
const detail = computed(() => {
  const r = props.run,
    d = props.diagnosis;
  if (r.example) return 'Dossier de démonstration disponible à la consultation.';
  if (d.action === 'storage') return storageAdvice(ops.value?.storageIssue ?? r.storageIssue, ops.value?.storageScope ?? r.storageScope);
  if (d.retryAt)
    return (
      translate('La collecte attend un fournisseur. Prochaine tentative à ') + time(d.retryAt) + '.'
    );
  if (d.label === 'En attente du collecteur') return 'La file attend un collecteur disponible.';
  if (
    r.reason &&
    !(
      r.status === 'paused' &&
      ops.value?.storageLevel !== 100 &&
      r.reason.startsWith('Limite de stockage')
    )
  )
    return r.reason;
  if (r.status === 'running' && live.value?.nodes.length)
    return (
      translate('Collecte en cours sur ') +
      [...new Set(live.value.nodes.map((n) => chains[n.chain].name))].join(', ') +
      '.'
    );
  if (r.status === 'running')
    return live.value?.verifying
      ? 'Le collecteur vérifie les blocs de référence avant de clore le dossier.'
      : 'Le collecteur prépare les prochains travaux.';
  return {
    waiting: 'Choisissez un nœud à étendre ou ajoutez un identifiant.',
    paused: 'Les travaux en file reprendront à votre demande.',
    complete: props.overview?.branchRefresh ? 'La collecte a terminé les travaux prévus pour ce point.' : 'La collecte a parcouru les branches accessibles aux blocs de référence.',
    partial: 'Des sources ou des pièces manquent pour couvrir toutes les branches.',
    limited: 'Une limite du dossier a interrompu la collecte.',
  }[r.status];
});
const time = (stamp: number) => new Date(stamp).toLocaleTimeString(regionalLocale());
const metrics = computed(() => [
  { title: 'Nœuds découverts', value: props.run.nodes },
  { title: 'Relations enregistrées', value: props.run.events },
  { title: 'Nœuds actifs', value: live.value?.nodes.length },
  { title: 'Travaux en file', value: queued.value },
]);
const limits = computed(() => {
  const o = props.run.options;
  return [
    ['Profondeur maximale', o.maxDepth],
    ['Nœuds maximum', o.maxNodes],
    ['Relations maximum', o.maxEvents],
    ['Durée maximale', o.maxSeconds == null ? null : number(o.maxSeconds) + ' s'],
  ] as const;
});
</script>
<template>
  <SidePanel class="exploration-panel" label="Exploration" title="Exploration" icon="route"
    :context="caseTitle(run)" :close-label="returnsToRecord ? 'Retour à l’inspection' : 'Retour à la carte'" :positions="positions" :page="open ? tab : undefined"
    :panel-id="panelId" :labelledby="panelId + '-' + tab" @close="onClose">
    <template #navigation>
      <PanelSections class="cv-tabs" label="Suivi de l’enquête" :items="tabs" :active="tab"
        :panel-id="panelId" @select="tab = $event" />
    </template>
    <div class="cv-content">
      <p v-if="error || operations.error" role="alert">
        {{ $message(error) || $message(operations.error) }}
        <button v-if="operations.error" class="cv-link" @click="clock++">
          {{ $t('Réessayer') }}
        </button>
      </p>
      <CommandNotice :feedback="feedback" @dismiss="$emit('dismissCommand')">
        <button v-if="feedback?.mode" type="button" class="cv-link" @click="onMode(feedback.mode)">{{ $t('Réessayer') }}</button>
      </CommandNotice>
      <template v-if="tab === 'overview'">
        <div class="cv-state">
          <span :class="'status ' + run.status"
            ><i />{{ run.options.explorationMode === 'manual' ? $t('Manuel') : $t('Automatique') }} ·
            {{ $t(diagnosis.label) }}</span
          >
        </div>
        <div class="cv-status">
          <div>
            <p>{{ $message(detail) }}</p>
            <button
              v-if="diagnosis.action"
              class="secondary small-button"
              :disabled="feedback?.pending && ['pause', 'resume', 'recheck'].includes(diagnosis.action)"
              @click="primary"
            >
              {{ $t(actions[diagnosis.action]) }}
            </button>
          </div>
        </div>
        <fieldset v-if="!run.example" class="cv-mode" :disabled="feedback?.pending" :aria-busy="feedback?.pending">
          <legend>{{ $t('Mode d’exploration') }}</legend>
          <div class="cv-switch">
            <button
              v-for="mode in ['auto', 'manual'] as const"
              :key="mode"
              :aria-busy="feedback?.pending && feedback.mode === mode"
              :aria-pressed="(run.options.explorationMode ?? 'auto') === mode"
              @click="onMode(mode)"
            >
              {{ mode === 'auto' ? $t('Automatique') : $t('Manuel') }}
            </button>
          </div>
          <p class="cv-muted">
            {{
              run.options.explorationMode === 'manual'
                ? $t(
                    'Vous choisissez chaque branche et sa profondeur. Les lectures en cours se terminent.',
                  )
                : $t(
                    'Le collecteur suit les branches découvertes. Les transferts importants sont prioritaires au sein de chaque actif.',
                  )
            }}
          </p>
        </fieldset>
        <dl class="cv-metrics">
          <div v-for="(m, i) in metrics" :key="m.title" :class="{ 'cv-active-metric': i === 2 }" :data-busy="i === 2 && !!m.value">
            <dt>{{ $t(m.title) }}</dt>
            <dd>{{ m.value === undefined ? '—' : number(m.value) }}</dd>
          </div>
        </dl>
        <div class="cv-last">
          <span v-if="ops?.ready !== undefined && run.status === 'running'" class="cv-ready">
            {{ $t('Travaux disponibles') }} <strong>{{ number(ops.ready) }}</strong>
          </span>
          <Icon name="time" :size="14" />{{
            ops?.hasActivity === false
              ? $t('Dossier créé le')
              : $t('Dernière activité du dossier')
          }}
          <time v-if="ops?.lastActivity" :datetime="new Date(ops.lastActivity).toISOString()">{{
            new Date(ops.lastActivity).toLocaleString($region())
          }}</time
          ><span v-else>—</span>
        </div>
        <div class="cv-columns">
          <section class="cv-section">
            <h3>{{ $t('Limites du parcours') }}</h3>
            <dl class="cv-facts">
              <div v-for="[label, value] in limits" :key="label">
                <dt>{{ $t(label) }}</dt>
                <dd>
                  {{
                    value == null
                      ? $t('Sans limite')
                      : typeof value === 'number'
                        ? number(value)
                        : value
                  }}
                </dd>
              </div>
              <div v-if="run.options.stops.length">
                <dt>{{ $t('Adresses d’arrêt') }}</dt>
                <dd>{{ number(run.options.stops.length) }}</dd>
              </div>
            </dl>
            <button v-if="!run.example" class="cv-link" @click="onSettings">
              {{ $t('Modifier les limites du dossier') }}
            </button>
          </section>
          <section v-if="ops?.storage" class="cv-section">
            <h3>{{ $t('Stockage') }}</h3>
            <dl class="cv-facts">
              <div>
                <dt>{{ $t(run.role === 'primary' ? 'Données du nœud principal' : 'Données du dossier') }}</dt>
                <dd>
                  {{ formatBytes(ops.storage.used) }} / {{ formatBytes(ops.storage.limit) }}
                </dd>
              </div>
              <div v-if="ops.storage.atlasLimit">
                <dt>{{ $t('Carte commune') }}</dt>
                <dd>{{ formatBytes(ops.storage.atlasUsed ?? null) }} / {{ formatBytes(ops.storage.atlasLimit) }}</dd>
              </div>
              <div v-if="ops.storage.projectLimit">
                <dt>{{ $t('Espace du projet') }}</dt>
                <dd>{{ formatBytes(ops.storage.projectUsed ?? null) }} / {{ formatBytes(ops.storage.projectLimit) }}</dd>
              </div>
              <div v-if="run.role !== 'primary' || ops.storage.scenarioUsed">
                <dt>{{ $t('Scénarios et versions') }}</dt>
                <dd>
                  {{ formatBytes(ops.storage.scenarioUsed) }} /
                  {{ formatBytes(ops.storage.scenarioLimit) }}
                </dd>
              </div>
            </dl>
            <button v-if="!run.example && diagnosis.action !== 'storage'" class="cv-link" @click="onStorage">
              {{ $t('Gérer le stockage') }}
            </button>
          </section>
          <details
            class="cv-processes"
            :open="queueOpen"
            @toggle="queueOpen = ($event.currentTarget as HTMLDetailsElement).open"
          >
            <summary>{{ $t('File et processus') }}</summary>
            <Operations
              v-if="queueOpen && open"
              :activity="live"
              :state="operations.data"
              :offset="activePage"
              :onPage="(n) => (activePage = n)"
              :onLocate="onLocate"
            />
          </details>
        </div>
      </template>
      <ExplorationDialog
        v-show="tab === 'branches'"
        inline
        :visible="open && tab === 'branches'"
        :run="run"
        :close="onClose"
        :onUpdate="onUpdate"
        :onLocate="onLocate"
        :onProof="onProof"
      />
      <template v-if="tab === 'coverage' && open">
        <CoverageIssues
          :run="run"
          :base="base"
          :clock="clock"
          :gapPage="gapPage"
          :receiptPage="receiptPage"
          :onLocate="onLocate"
          :onResume="onSettings"
          @gaps="gapPage = $event"
          @receipts="receiptPage = $event"
        />
        <CollectionScope :run="run" :branch-refresh="!!overview?.branchRefresh" @edit="onScope" />
      </template>
    </div>
  </SidePanel>
</template>
