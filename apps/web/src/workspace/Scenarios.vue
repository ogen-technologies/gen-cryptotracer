<script setup lang="ts">
import { displayAmount } from '../locales/format.ts';
import { computed, nextTick, onBeforeUnmount, shallowRef, watch } from 'vue';
import { short, type Relation, type Run, type Vertex } from '../../../../packages/core/model.ts';
import {
  creditedAmount,
  principalUnits,
  principalInput,
  simulationStatus,
  automaticReasons,
  defaultResearchBudget,
  type Reading,
  type TraceDirection,
  type Enrichment,
  enrichmentStatus,
  type Scenario,
  type ScenarioOverlay,
  type Simulation,
  type SimulationOverview,
} from '../../../../packages/core/simulation.ts';
import { number, query } from '../api.ts';
import { formatTime } from '../inspection/identity.ts';
import Icon from '../ui/Icon.vue';
import { useScenarioResult } from './use-scenario-result.ts';
import { useScenarioSuggestions } from './use-scenario-suggestions.ts';
import ScenarioCoverage from './ScenarioCoverage.vue';
import ScenarioDestinations from './ScenarioDestinations.vue';
import ScenarioLookup from './ScenarioLookup.vue';
import ScenarioAddress from './ScenarioAddress.vue';
import ScenarioComparison from './ScenarioComparison.vue';
import ScenarioDetail from './ScenarioDetail.vue';
import ScenarioHypotheses from './ScenarioHypotheses.vue';
import ScenarioOrigin from './ScenarioOrigin.vue';
import { useSimulations, useAtlasServices } from '../providers/composables.ts';
import type { ScenarioRequest } from '../providers/simulations/simulations.provider.ts';

const includeLayers = shallowRef(true);
const props = defineProps<{
  durable?:boolean;
  folder?: string;
  scope?: import('../../../../packages/core/projects.ts').ProjectScope;
  base: string;
  run: Run;
  visible: boolean;
  request: {
    transfer?: Relation;
    address?: Vertex;
    direction: TraceDirection;
    reference?: string;
  } | null;
  selectedNode?: string;
  overlay: ScenarioOverlay | null;
  onOverlay: (v: ScenarioOverlay | null) => void;
  onProof: (event: string, simulation: string) => void;
}>();
const emit = defineEmits<{ openTransfers: []; locate: [node: string] }>();
const simulations = useSimulations();
const {
  call,
  useLoad,
  archive: portable,
  views: { readCaseView, rememberCase },
} = useAtlasServices();
const archive = portable || props.run.example;
const path = computed(() => props.base + '/simulations');
const seedBase = computed(() =>
  props.scope && (props.durable || includeLayers.value && props.scope.ids.length > 1) ? '/projects/' + props.scope.project + '/atlas/simulations' : path.value,
);
const id = shallowRef(''),
  reading = shallowRef<Reading>('whole');
const offset = shallowRef(0),
  rangeOffset = shallowRef(0),
  fragmented = shallowRef(false);
const chosen = shallowRef<Relation | null>(null);
const mandate = shallowRef(false);
const granting = shallowRef(false);
const budget = shallowRef({ ...defaultResearchBudget });
const budgetFields = [
  ['hops', 'Niveaux supplémentaires', 64],
  ['receipts', 'Nouveaux reçus', 100000],
  ['seconds', 'Durée en secondes', 86400],
] as const;
const validBudget = computed(() =>
  budgetFields.every(
    ([key, , max]) =>
      Number.isSafeInteger(budget.value[key]) && budget.value[key] > 0 && budget.value[key] <= max,
  ),
);
const preset = shallowRef<Relation | null>(null),
  fraction = shallowRef(''),
  lookupSeed = shallowRef<Relation | null>(null),
  pinned = shallowRef<Scenario | null>(null);
const direction = shallowRef<TraceDirection>('backward');
const entryMode = shallowRef<'transfer' | 'address'>('transfer');
const address = shallowRef<Vertex>();
const reference = shallowRef<string>();
const family = shallowRef('');
const groupOffset = shallowRef(0);
type Cursor = { before: number; cursor: string };
const cursor = shallowRef<Cursor>();
const refresh = shallowRef(0),
  version = shallowRef(0);
const message = shallowRef(''),
  busy = shallowRef(false),
  draft = shallowRef(false);
const views = [
  { title: 'Bilan et branches', key: 'paths', icon: 'split' },
  { title: 'Destinations', key: 'destinations', icon: 'target' },
  { title: 'Preuves et couverture', key: 'evidence', icon: 'shield' },
];
const view = shallowRef(0);
const panel = shallowRef<HTMLElement | null>(null);
let mounted = true;
const preferenceOwner = () => props.folder ?? props.run.id;
let restore = readCaseView(preferenceOwner()).scenario ?? readCaseView(props.run.id).scenario;
const report = (text: string) => { message.value = text; };
const { hints, hintCursor, examined, searching, findHints, resetHints } = useScenarioSuggestions(() => seedBase.value, () => props.visible, report);
const result = useScenarioResult(() => path.value, () => id.value, () => props.visible, value => props.onOverlay(value), report);
const { opening, cancel: cancelProjection } = result;
onBeforeUnmount(() => { mounted = false; });

const history = useLoad<Simulation[]>(
  () => (props.visible ? path.value : null),
  () => version.value,
);
const showForm = computed(
  () => !archive && (draft.value || (!id.value && history.data?.length === 0)),
);
const seedRevision = shallowRef(0);
let seedTimer: ReturnType<typeof setTimeout> | undefined;
watch(
  () => props.run.graphRevision,
  () => {
    if (props.visible && showForm.value && !seedTimer)
      seedTimer = setTimeout(() => {
        seedTimer = undefined;
        if (props.visible && showForm.value && !document.hidden) seedRevision.value++;
      }, 2500);
  },
);
onBeforeUnmount(() => clearTimeout(seedTimer));
const seeds = useLoad<{ items: Relation[]; next: Cursor | null }>(
  () =>
    props.visible && showForm.value && entryMode.value === 'transfer'
      ? query(seedBase.value + '/seeds', { ...cursor.value, side: 'all' })
      : null,
  () => seedRevision.value,
);
const data = useLoad<SimulationOverview>(
  () =>
    props.visible && id.value && !showForm.value
      ? query(path.value + '/' + id.value, {
          view: views[view.value].key,
          reading: reading.value,
          offset: view.value === 0 ? offset.value : undefined,
          rangeOffset: view.value === 1 ? rangeOffset.value : undefined,
          fragmented: view.value === 0 && fragmented.value ? 1 : undefined,
          family: view.value === 0 ? family.value : undefined,
        })
      : null,
  () => refresh.value,
);
const latest = shallowRef<Simulation>();
watch(
  () => data.data?.simulation,
  (v) => {
    if (v) latest.value = v;
  },
);
const s = computed(
  () =>
    data.data?.simulation ??
    (latest.value?.id === id.value ? latest.value : history.data?.find((v) => v.id === id.value)),
);
const backward = computed(() => s.value?.direction === 'backward');
const progressRevision = shallowRef(0);
const tickets = useLoad<Enrichment[]>(
  () =>
    props.visible && !showForm.value && (backward.value || s.value?.research) && id.value
      ? path.value + '/' + id.value + '/enrichments'
      : null,
  () => progressRevision.value,
);
watch(
  () => tickets.data?.map((t) => t.derived ?? '').join('/'),
  (value, old) => {
    if (value && value !== old) version.value++;
  },
);
async function runCommand(command: () => Promise<unknown>, done: () => void) {
  if (busy.value) return;
  const owner = path.value, sim = id.value;
  const current = () => mounted && path.value === owner && id.value === sim;
  busy.value = true;
  message.value = '';
  try { await command(); if (current()) done(); }
  catch (cause) { if (current()) message.value = (cause as Error).message; }
  finally { if (mounted) busy.value = false; }
}
function enrich(event: string) {
  const key = current.value?.id;
  if (key) return runCommand(() => simulations.enrich(path.value, id.value, key, event), () => { progressRevision.value++; });
}
function setCollection(t: Enrichment) {
  const action = ['paused', 'failed'].includes(t.state) ? 'resume' : 'pause';
  return runCommand(() => simulations.collection(path.value, id.value, action, t.event), () => { progressRevision.value++; });
}
const seedProof = useLoad<Relation>(() =>
  props.visible && !showForm.value && s.value
    ? query(path.value + '/' + s.value.id + '/proof', { event: s.value.seed })
    : null,
);
const options = computed(() => {
  const items = seeds.data?.items ?? [];
  return chosen.value && !items.some((e) => e.id === chosen.value!.id)
    ? [chosen.value, ...items]
    : items;
});
const selected = computed(
  () => chosen.value ?? (entryMode.value === 'transfer' ? options.value[0] : undefined),
);
const net = computed(() => selected.value && creditedAmount(selected.value));
const principal = computed(() =>
  fraction.value.trim()
    ? principalUnits(fraction.value, selected.value?.asset?.decimals ?? null)
    : net.value,
);
const validAmount = computed(
  () =>
    !!principal.value &&
    BigInt(principal.value) > 0n &&
    !!net.value &&
    BigInt(principal.value) <= BigInt(net.value),
);
watch(
  () => selected.value?.id,
  () => (fraction.value = ''),
  { flush: 'sync' },
);
function chooseLookup(e: Relation) {
  lookupSeed.value = e;
  chosen.value = e;
}
const current = computed(() =>
  props.overlay?.simulation === id.value ? props.overlay.scenario : null,
);
watch([id, reading, view, () => current.value?.id, () => pinned.value?.id], () => {
  if (props.visible && id.value && !showForm.value)
    rememberCase(preferenceOwner(), {
      scenario: {
        sim: id.value,
        reading: reading.value,
        view: view.value,
        result: current.value?.id,
        pinned: pinned.value?.id,
      },
    });
});
const notice = computed(
  () =>
    message.value ||
    data.error ||
    s.value?.error ||
    seedProof.error ||
    tickets.error ||
    seeds.error ||
    history.error,
);

function begin(transfer?: Relation | null, mode: TraceDirection = 'backward', from?: Vertex) {
  cancelProjection();
  resetHints();
  mandate.value = false;
  budget.value = { ...defaultResearchBudget };
  pinned.value = null;
  fraction.value = '';
  lookupSeed.value = null;
  reference.value = undefined;
  address.value = from;
  entryMode.value = from ? 'address' : 'transfer';
  direction.value = mode;
  preset.value = transfer ?? null;
  chosen.value = preset.value;
  cursor.value = undefined;
  draft.value = true;
  message.value = '';
  props.onOverlay(null);
}
function chooseEntry(next: 'transfer' | 'address') {
  if (next === entryMode.value) return;
  entryMode.value = next;
  chosen.value = next === 'transfer' ? (lookupSeed.value ?? preset.value) : null;
  cursor.value = undefined;
}
function reverseSearch() {
  const transfer = seedProof.data,
    previous = s.value;
  if (!transfer || !previous) return;
  begin(transfer, backward.value ? 'forward' : 'backward');
  reference.value = previous.id;
  const amount = previous.research?.principal;
  if (amount && amount !== creditedAmount(transfer))
    fraction.value = principalInput(amount, transfer.asset?.decimals ?? null);
}
watch(
  () => props.request,
  (request) => {
    if (request) {
      begin(request.transfer, request.direction, request.address);
      reference.value = request.reference;
    }
  },
  { immediate: true },
);
watch(
  [() => history.data, id, draft],
  () => {
    if (!id.value && history.data?.length && !draft.value) {
      const saved = restore;
      restore = undefined;
      const match = saved && history.data.find((item) => item.id === saved.sim);
      select(match?.id ?? history.data[0].id, match ? saved?.reading : undefined);
      if (match && saved) {
        view.value = saved.view;
        void nextTick().then(async () => {
          if (id.value !== match.id) return;
          if (saved.result) await project(saved.result, false);
          if (saved.pinned && id.value === match.id) {
            try {
              const a = await call<Scenario>(
                path.value + '/' + match.id + '/results/' + saved.pinned,
              );
              if (mounted && id.value === match.id && reading.value === a.reading) pinned.value = a;
            } catch {
              /* The archived selection can outlive a restored dataset. */
            }
          }
        });
      }
    }
  },
  { immediate: true },
);
watch(
  [path, () => props.visible, id, () => s.value?.status, () => !!s.value?.research, showForm],
  (_, __, cleanup) => {
    if (
      archive ||
      !props.visible ||
      !id.value ||
      showForm.value ||
      (!s.value?.research &&
        !backward.value &&
        ['complete', 'failed', 'paused'].includes(s.value?.status ?? ''))
    )
      return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const close = simulations.subscribe(path.value, id.value, () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        refresh.value++;
        progressRevision.value++;
      }, 180);
    });
    cleanup(() => {
      close();
      clearTimeout(timer);
    });
  },
  { immediate: true },
);
function collectionAction(action: string) {
  return runCommand(() => simulations.research(path.value, id.value, action), () => { refresh.value++; progressRevision.value++; });
}
async function witness(node: string, bound: string) {
  const owner = path.value, sim = id.value,
    mode = reading.value;
  const current = () => mounted && path.value === owner && id.value === sim && mode === reading.value;
  try {
    const result = await call<{ result: string }>(
      query(path.value + '/' + sim + '/witness', { node, bound, reading: mode }),
    );
    if (!current()) return;
    view.value = 0;
    await nextTick();
    if (current()) await project(result.result);
  } catch (e) {
    if (current()) message.value = (e as Error).message;
  }
}
function select(key: string, preferred?: Reading) {
  cancelProjection();
  pinned.value = null;
  id.value = key;
  granting.value = false;
  reading.value = history.data?.find((s) => s.id === key)?.reading ?? preferred ?? 'whole';
  offset.value = 0;
  family.value = '';
  groupOffset.value = 0;
  rangeOffset.value = 0;
  fragmented.value = false;
  view.value = 0;
  draft.value = false;
  message.value = '';
  props.onOverlay(null);
}
function changeReading(next: Reading) {
  if (next === reading.value) return;
  cancelProjection();
  pinned.value = null;
  reading.value = next;
  offset.value = 0;
  family.value = '';
  groupOffset.value = 0;
  rangeOffset.value = 0;
  props.onOverlay(null);
}
function filterSplits() {
  cancelProjection();
  fragmented.value = !fragmented.value;
  family.value = '';
  offset.value = 0;
  groupOffset.value = 0;
  if (
    fragmented.value &&
    !(backward.value ? current.value?.structure?.merges : current.value?.structure?.splits)
  )
    props.onOverlay(null);
}
function changeFamily(key = '') {
  if (key) groupOffset.value = offset.value;
  offset.value = key ? 0 : groupOffset.value;
  family.value = key;
}
watch([view, () => props.visible], cancelProjection);
async function project(key: string, focus = true) {
  if (!await result.open(key) || !focus) return;
  await nextTick();
  if (panel.value && panel.value.clientWidth < 790) panel.value.querySelector<HTMLElement>('.sim-detail h3')?.focus();
}
async function act(body?: ScenarioRequest, action?: 'pause' | 'resume') {
  if (busy.value) return;
  const owner = path.value, sim = id.value;
  const current = () => mounted && path.value === owner && id.value === sim;
  busy.value = true;
  message.value = '';
  try {
    const result = action
      ? await simulations.control(owner, sim, action)
      : await simulations.start(owner, {
          ...body,
          ...(!props.durable && props.scope && props.scope.ids.length > 1 && includeLayers.value && !body?.parent
            ? { points: props.scope.ids }
            : {}),
        });
    if (!current()) return;
    if (!action) {
      const mode = result.reading ?? (body?.target ? reading.value : 'whole');
      select(result.id);
      reading.value = mode;
    }
    refresh.value++;
    version.value++;
  } catch (e) {
    if (current()) message.value = (e as Error).message;
  } finally {
    if (mounted) busy.value = false;
  }
}
async function openParent() {
  const owner = path.value, sim = id.value;
  const c = s.value?.research?.continuation;
  if (!c) return;
  try {
    const r = await call<Scenario>(path.value + '/' + c.parent + '/results/' + c.result);
    if (!mounted || owner !== path.value || sim !== id.value) return;
    select(c.parent, r.reading);
    await nextTick();
    if (mounted && owner === path.value && id.value === c.parent) await project(r.id);
  } catch (e) {
    if (mounted && owner === path.value && sim === id.value) message.value = (e as Error).message;
  }
}
function tabKey(e: KeyboardEvent, i: number) {
  const n = views.length;
  const next = { ArrowRight: (i + 1) % n, ArrowLeft: (i + n - 1) % n, Home: 0, End: n - 1 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  view.value = next;
  (e.currentTarget as HTMLElement).parentElement?.querySelectorAll('button')[next]?.focus();
}
</script>
<template>
  <div v-if="visible" ref="panel" class="scenarios">
    <div v-if="history.data?.length || s || (scope && showForm)" class="scenario-tools">
      <label v-if="history.data?.length" class="sim-history">
        <span>{{ $t('Calcul conservé') }}</span>
        <select
          :value="showForm ? '' : id"
          @change="select(($event.target as HTMLSelectElement).value)"
        >
          <option value="" disabled>{{ $t('Choisir une version') }}</option>
          <option v-for="h in history.data" :key="h.id" :value="h.id">
            {{
              h.coverage.automatic ? $t(automaticReasons[h.coverage.automatic.reason]) + ' · ' : ''
            }}{{
              h.direction === 'backward' ? $t('Origine d’une réception') : $t('Suivi d’envoi')
            }}
            · {{ h.title }} · {{ formatTime.format(h.created) }} UTC · v{{ h.revision
            }}{{ h.target ? $t(' · ciblé') : '' }}
          </option>
        </select>
      </label>
      <button v-if="!archive && !showForm" class="secondary small-button" @click="begin()">
        <Icon name="plus" :size="14" />{{ $t('Choisir un transfert') }}
      </button>
      <label v-if="!durable && scope && scope.ids.length > 1 && showForm" class="scenario-layer-choice"><input v-model="includeLayers" type="checkbox" /> {{ $t('Inclure tous les points du projet dans ce scénario') }}</label>
      <div v-if="s && !showForm" class="sim-job">
        <span class="sim-status" :data-state="s.status" role="status"
          ><i />{{ $t(simulationStatus[s.status]) }}</span
        >
        <small>{{ number(s.explored) }} {{ $t('états explorés') }}</small>
        <button
          v-if="!archive && s.status !== 'complete'"
          class="secondary small-button"
          :disabled="busy"
          @click="
            act(undefined, s.status === 'paused' || s.status === 'failed' ? 'resume' : 'pause')
          "
        >
          {{
            s.status === 'paused' || s.status === 'failed'
              ? $t('Reprendre le calcul')
              : $t('Suspendre le calcul')
          }}
        </button>
      </div>
    </div>
    <p v-if="notice" class="sim-notice" role="alert">{{ $message(notice) }}</p>
    <div v-if="showForm" class="sim-start">
      <section>
        <h3>{{ $t('Transfert de départ') }}</h3>
        <div class="sim-toggle sim-direction" role="group" :aria-label="$t('Sens de la recherche')">
          <button
            :aria-pressed="direction === 'backward'"
            @click="
              direction = 'backward';
              cursor = undefined;
            "
          >
            {{ $t('Rechercher l’origine d’une réception') }}
          </button>
          <button
            :aria-pressed="direction === 'forward'"
            @click="
              direction = 'forward';
              cursor = undefined;
            "
          >
            {{ $t('Suivre un envoi') }}
          </button>
        </div>
        <p>
          {{
            direction === 'backward'
              ? $t(
                  'Remontez les crédits reçus par l’émetteur avant le transfert, puis les apports à chacun de ses contributeurs.',
                )
              : $t(
                  'Choisissez le crédit à suivre dans les sorties successives de ses destinataires.',
                )
          }}
        </p>
        <div class="sim-actions sim-entry-modes" role="group" :aria-label="$t('Point de départ')">
          <button
            class="secondary small-button"
            :aria-pressed="entryMode === 'transfer'"
            @click="chooseEntry('transfer')"
          >
            {{ $t('Par transfert') }}
          </button>
          <button
            class="secondary small-button"
            :aria-pressed="entryMode === 'address'"
            @click="chooseEntry('address')"
          >
            {{ $t('Par adresse et montant') }}
          </button>
        </div>
        <ScenarioAddress
          v-if="entryMode === 'address'"
          :key="(address ?? run.root).id"
          :path="path"
          :initial="address ?? run.root"
          :selected="selected?.id"
          @reset="chosen = null"
          @choose="
            (e, amount) => {
              chosen = e;
              lookupSeed = null;
              fraction = amount;
            }
          "
        />
        <template v-else>
          <ScenarioLookup :path="path" :chain="run.root.chain" @choose="chooseLookup" />
          <label v-if="selected"
            >{{ $t('Transfert de référence') }}
            <select
              :value="selected.id"
              @change="
                chosen =
                  options.find((e) => e.id === ($event.target as HTMLSelectElement).value) ?? null
              "
            >
              <option v-for="e in options" :key="e.id" :value="e.id">
                {{ displayAmount(creditedAmount(e), e.asset) }}
                · {{ e.from.label || short(e.from.value) }} →
                {{ e.to.label || short(e.to.value) }} · {{ formatTime.format(e.proof.time) }} UTC ·
                {{ short(e.proof.tx) }} /
                {{ e.proof.position }}
              </option>
            </select>
          </label>
          <p v-else-if="!seeds.error" role="status">
            {{
              seeds.data
                ? $t('Aucun transfert fongible pour cet identifiant dans la sélection.')
                : $t('Chargement des transferts…')
            }}
          </p>
          <div class="sim-actions">
            <button
              v-if="!selected && seeds.data && !seeds.error"
              class="secondary small-button"
              @click="emit('openTransfers')"
            >
              {{ $t('Voir les transferts du journal') }}
            </button>
            <button
              v-if="cursor"
              class="secondary small-button"
              @click="
                cursor = undefined;
                chosen = null;
              "
            >
              {{ $t('Première page') }}
            </button>
            <button
              v-if="seeds.data?.next"
              class="secondary small-button"
              @click="
                cursor = seeds.data.next;
                chosen = null;
              "
            >
              {{ $t('Suivants') }}
            </button>
          </div>
        </template>
        <div class="sim-hints">
          <button
            v-if="hintCursor !== null"
            class="secondary small-button"
            :disabled="searching"
            @click="findHints"
          >
            <Icon name="search" :size="14" />{{
              examined ? $t('Examiner les nœuds suivants') : $t('Chercher des pistes')
            }}
          </button>
          <button
            v-else
            class="secondary small-button"
            @click="
              resetHints();
              findHints();
            "
          >
            {{ $t('Actualiser les pistes') }}
          </button>
          <small v-if="searching" role="status">{{ $t('Lecture des preuves locales…') }}</small>
          <small v-else-if="examined" role="status"
            >{{ number(examined) }} {{ $t('nœuds examinés') }} · {{ number(hints.length) }}
            {{ $t('pistes') }}</small
          >
          <div v-for="h in hints" :key="h.node + h.reason + h.seed.id" class="cv-row">
            <div>
              <strong>{{ $t(automaticReasons[h.reason]) }}</strong
              ><small
                >{{ short(h.node.split(':').at(-1)!) }} ·
                {{ displayAmount(h.seed.amount, h.seed.asset) }}</small
              >
              <details>
                <summary>{{ number(h.proofs.length) }} {{ $t('preuves') }}</summary>
                <button
                  v-for="proof in h.proofs"
                  :key="proof"
                  class="cv-link"
                  @click="onProof(proof, '')"
                >
                  {{ short(proof) }}
                </button>
              </details>
            </div>
            <button
              class="secondary small-button"
              :aria-pressed="chosen?.id === h.seed.id && direction === h.direction"
              @click="
                chooseEntry('transfer');
                direction = h.direction;
                cursor = undefined;
                lookupSeed = null;
                chosen = h.seed;
              "
            >
              {{ $t('Choisir cette piste') }}
            </button>
          </div>
        </div>
      </section>
      <section v-if="selected" class="sim-start-action">
        <ScenarioOrigin :transfer="selected" :backward="direction === 'backward'" />
        <p class="sim-question">
          {{
            $t(
              direction === 'backward'
                ? 'Rechercher ce qui a financé'
                : 'Suivre les fonds reçus par',
            )
          }}
          <strong :title="(direction === 'backward' ? selected.from : selected.to).value">{{
            (direction === 'backward' ? selected.from : selected.to).label ||
            short((direction === 'backward' ? selected.from : selected.to).value)
          }}</strong>
        </p>
        <p v-if="selected.proof.chain === 'btc'">
          {{ $t('Le principal correspond à la sortie Bitcoin sélectionnée.') }}
        </p>
        <label
          >{{ $t('Montant à suivre')
          }}<input
            v-model="fraction"
            inputmode="decimal"
            :placeholder="$t('Tout le crédit net')"
            :aria-invalid="!!fraction && !validAmount"
        /></label>
        <small v-if="selected.credited && selected.amount !== selected.credited"
          >{{ $t('Montant observé') }} · {{ displayAmount(selected.amount, selected.asset) }}</small
        >
        <p v-if="fraction && !validAmount" role="alert">
          {{
            $t(
              'Saisissez un montant positif au plus égal au crédit net, dans la précision de l’actif.',
            )
          }}
        </p>
        <p>
          {{
            $t('Le calcul conserve sa version des preuves. La collecte du dossier peut continuer.')
          }}
        </p>
        <fieldset v-if="!run.example" class="scenario-mandate">
          <legend>{{ $t('Recherche de preuves') }}</legend>
          <label
            ><input type="checkbox" v-model="mandate" />
            {{ $t('Autoriser une collecte complémentaire') }}</label
          >
          <small v-if="!mandate">{{ $t('Calcul sur les preuves locales.') }}</small>
          <small v-else>{{
            $t(
              'Ces limites concernent la collecte supplémentaire. Tous les niveaux déjà documentés restent accessibles au calcul.',
            )
          }}</small>
          <div v-if="mandate" class="form-grid">
            <label v-for="[key, label, max] in budgetFields" :key="key"
              >{{ $t(label) }}
              <input
                type="number"
                min="1"
                :max="max"
                step="1"
                :value="budget[key]"
                @input="
                  budget = { ...budget, [key]: ($event.target as HTMLInputElement).valueAsNumber }
                "
            /></label>
          </div>
        </fieldset>
        <button
          class="primary primary-button"
          :disabled="busy || !validAmount || (mandate && !validBudget)"
          @click="
            act({
              seed: selected!.id,
              principal,
              budget: mandate ? budget : undefined,
              direction,
              reference:
                entryMode === 'transfer' && selected!.id === preset?.id && !lookupSeed
                  ? reference
                  : undefined,
              transaction:
                lookupSeed?.id === selected!.id
                  ? { chain: selected!.proof.chain, tx: selected!.proof.tx }
                  : undefined,
            })
          "
        >
          <Icon name="split" :size="15" />{{ $t('Lancer la reconstitution') }}
        </button>
      </section>
    </div>
    <template v-else-if="s">
      <div class="sim-heading">
        <p v-if="s.coverage.automatic" class="muted">
          {{ $t('Analyse automatique') }} · {{ $t(automaticReasons[s.coverage.automatic.reason]) }}
        </p>
        <ScenarioOrigin
          :transfer="seedProof.data"
          :title="s.title"
          :principal="s.research?.principal"
          :backward="backward"
        />
        <button v-if="!archive && seedProof.data" class="sim-proof-link" @click="reverseSearch">
          <Icon name="route" :size="14" />{{
            $t(backward ? 'Suivre les fonds reçus par' : 'Rechercher ce qui a financé')
          }}
          {{
            (backward ? seedProof.data.to : seedProof.data.from).label ||
            short((backward ? seedProof.data.to : seedProof.data.from).value)
          }}
        </button>
        <div v-if="view !== 2" class="sim-mode">
          <div class="sim-toggle" role="group" :aria-label="$t('Lecture de la répartition')">
            <button
              v-for="mode in s.reading ? [s.reading] : (['whole', 'partial'] as const)"
              :key="mode"
              :aria-pressed="reading === mode"
              @click="changeReading(mode)"
            >
              {{
                mode === 'whole'
                  ? $t(backward ? 'Crédits entiers' : 'Transferts entiers')
                  : $t('Attribution partielle')
              }}
            </button>
          </div>
          <small>{{
            reading === 'whole'
              ? $t('Chaque mouvement retenu est attribué en entier.')
              : s.model === 4 && view === 0
                ? $t('Ces hypothèses utilisent une fraction d’au moins un crédit en amont.')
                : $t('Une partie d’un mouvement peut provenir d’autres fonds.')
          }}</small>
        </div>
      </div>
      <p v-if="s.research?.continuation" class="sim-conversion-origin">
        {{
          $t(
            s.research.continuation.min === s.research.continuation.max
              ? 'Suite d’une conversion documentée.'
              : 'Cette branche examine la borne haute d’une conversion avec mélange de fonds.',
          )
        }}
        <button class="sim-proof-link" @click="openParent">{{ $t('Hypothèse d’origine') }}</button>
      </p>
      <section v-if="s.research && data.data?.progress && !run.example" class="sim-research">
        <h4>{{ $t('Recherche de preuves') }}</h4>
        <p v-if="data.data.progress.reason !== 'local'">
          {{ number(data.data.progress.receipts) }} /
          {{ number(s.research.budget.receipts * data.data.progress.grants) }}
          {{ $t('nouveaux reçus') }} ·
          {{ number(Math.ceil(data.data.progress.elapsedMs / 1000)) }} /
          {{ number(s.research.budget.seconds * data.data.progress.grants) }} s ·
          {{ number(s.research.budget.hops * data.data.progress.grants) }}
          {{ $t('niveaux supplémentaires') }}
        </p>
        <div class="sim-actions">
          <span>{{
            $t(
              data.data.progress.reason === 'local'
                ? 'Calcul sur les preuves locales.'
                : data.data.progress.reason === 'budget'
                  ? 'Budget atteint'
                  : data.data.progress.paused
                    ? 'Collecte suspendue'
                    : data.data.progress.reason === 'collecting'
                      ? 'Collecte en cours'
                      : data.data.progress.waiting
                        ? 'Branches en attente'
                        : 'Aucune branche en attente',
            )
          }}</span>
          <button
            v-if="!archive && data.data.progress.reason === 'local'"
            class="sim-proof-link"
            :aria-expanded="granting"
            @click="granting = !granting"
          >
            {{ $t('Configurer une collecte complémentaire') }}
          </button>
          <button
            v-if="
              !archive && data.data.progress.latest === id && data.data.progress.reason !== 'local'
            "
            class="sim-proof-link"
            :disabled="busy"
            @click="
              collectionAction(
                data.data.progress.reason === 'budget'
                  ? 'extend'
                  : data.data.progress.paused
                    ? 'resume'
                    : 'pause',
              )
            "
          >
            {{
              $t(
                data.data.progress.reason === 'budget'
                  ? 'Accorder un nouveau budget'
                  : data.data.progress.paused
                    ? 'Reprendre la recherche'
                    : 'Suspendre la recherche',
              )
            }}
          </button>
          <button
            v-if="data.data.progress.latest !== id"
            class="sim-proof-link"
            @click="select(data.data!.progress!.latest, reading)"
          >
            {{ $t('Dernière version enrichie') }}
          </button>
        </div>
        <form
          v-if="granting"
          class="scenario-mandate"
          @submit.prevent="act({ parent: id, fromSeed: true, budget, target: s.target })"
        >
          <div class="form-grid">
            <label v-for="[key, label, max] in budgetFields" :key="key"
              >{{ $t(label) }}
              <input
                type="number"
                min="1"
                :max="max"
                step="1"
                required
                :value="budget[key]"
                @input="
                  budget = { ...budget, [key]: ($event.target as HTMLInputElement).valueAsNumber }
                "
            /></label>
          </div>
          <button class="secondary small-button" :disabled="busy || !validBudget">
            {{ $t('Lancer avec ce budget') }}
          </button>
        </form>
      </section>
      <section v-if="tickets.data?.length" class="sim-enrichment">
        <h4>{{ $t('Collecte ciblée') }}</h4>
        <div v-for="t in tickets.data" :key="t.event" class="sim-branch">
          <strong
            >{{ $t(enrichmentStatus[t.state]) }} · {{ t.node.label || short(t.node.value) }}</strong
          >
          <small
            >{{ number(t.scanned) }} {{ $t('reçus examinés ·') }} {{ number(t.added) }}
            {{ $t('nouvelles relations') }}</small
          >
          <small v-if="t.message">{{ $message(t.message) }}</small>
          <small v-if="t.retryAt"
            >{{ $t('Prochain essai le') }} {{ formatTime.format(t.retryAt) }} UTC</small
          >
          <button
            v-if="t.derived"
            class="secondary small-button"
            @click="select(t.derived, reading)"
          >
            {{ $t('Ouvrir le calcul enrichi') }}
          </button>
          <button
            v-else-if="!archive && t.state !== 'complete'"
            class="secondary small-button"
            :disabled="busy"
            @click="setCollection(t)"
          >
            {{
              ['paused', 'failed'].includes(t.state)
                ? $t('Reprendre la collecte ciblée')
                : $t('Suspendre la collecte ciblée')
            }}
          </button>
        </div>
      </section>
      <p v-if="archive && s.status !== 'complete'" class="sim-notice">
        {{ $t('Résultats partiels à la date de capture.') }}
      </p>
      <p v-if="s.model < 2" class="sim-legacy">
        {{ $t('Calcul historique arrêté à la première répartition complète.') }}
        <button
          v-if="!archive"
          class="secondary small-button"
          :disabled="busy"
          @click="act({ parent: id, fromSeed: true, target: s.target })"
        >
          {{ $t('Recalculer récursivement') }}
        </button>
      </p>
      <p v-if="s.target" class="sim-notice">
        {{ $t('Montant ciblé ·') }} {{ displayAmount(s.target.amount, seedProof.data?.asset) }} ·
        {{ s.target.node }}
      </p>
      <div class="sim-nav" role="tablist" :aria-label="$t('Analyse du transfert')">
        <button
          v-for="(v, i) in views"
          :key="v.title"
          :id="'scenario-tab-' + i"
          role="tab"
          :aria-selected="view === i"
          :tabindex="view === i ? 0 : -1"
          aria-controls="scenario-view"
          @keydown="tabKey($event, i)"
          @click="view = i"
        >
          <Icon :name="v.icon" :size="15" />{{
            backward && i === 1 ? $t('Sources possibles') : $t(v.title)
          }}
        </button>
      </div>
      <div
        id="scenario-view"
        role="tabpanel"
        :aria-labelledby="'scenario-tab-' + view"
        class="sim-view"
      >
        <ScenarioCoverage
          v-if="view === 2"
          :simulation="s"
          :onProof="(event) => onProof(event, s!.id)"
        />
        <template v-else-if="view === 0">
          <div class="sim-layout" :data-selected="!!current">
            <ScenarioHypotheses
              :simulation="s"
              :page="data.data"
              :family="family"
              :offset="offset"
              :fragmented="fragmented"
              :active="current?.id"
              :opening="opening"
              :archive="archive"
              :reading="reading"
              @choose="project"
              @filter="filterSplits"
              @group="changeFamily"
              @paginate="offset = $event"
            />
            <section v-if="current" class="sim-inspect-result" :aria-label="$t('Bilan du scénario affiché')">
              <ScenarioComparison
                v-if="pinned" :key="pinned.id + '/' + current.id"
                :a="pinned"
                :b="current"
                @clear="pinned = null"
                @proof="(event) => onProof(event, id)"
              />
              <button v-else class="sim-proof-link" @click="pinned = current">
                {{ $t('Épingler comme hypothèse A') }}
              </button>
              <ScenarioDetail :key="id + '/' + current.id"
                :current="current"
                :id="id"
                :path="path"
                :onProof="onProof"
                :enrichments="tickets.data"
                :busy="busy"
                :example="run.example"
                :selected-node="selectedNode"
                :budget-reason="data.data?.progress?.reason"
                @locate="emit('locate', $event)"
                :canCollect="
                  s.research ? Object.values(s.research.budget).every((n) => n > 0) : backward
                "
                @enrich="enrich"
                @conversion="
                  (event) => act({ parent: id, conversion: { result: current!.id, event } })
                "
              />
            </section>
            <aside v-else class="sim-select-help">
              <Icon name="route" :size="25" />
              <h4>{{ $t('Parcours sur la carte') }}</h4>
              <p>
                {{
                  $t(
                    'Sélectionnez une hypothèse pour isoler ses branches sur la carte et consulter les montants attribués à chaque transfert.',
                  )
                }}
              </p>
            </aside>
          </div>
        </template>
        <ScenarioDestinations
          v-else-if="data.data"
          :key="id"
          :page="data.data"
          :root-chain="run.root.chain"
          :seed="seedProof.data"
          :archive="archive"
          :offset="rangeOffset"
          :busy="busy"
          @witness="witness"
          @paginate="rangeOffset = $event"
          @target="(node, amount) => act({ parent: id, target: { node, amount } })"
        />
        <p v-else role="status">
          {{ backward ? $t('Chargement des sources…') : $t('Chargement des destinations…') }}
        </p>
      </div>
    </template>
    <p v-else-if="!notice" role="status">
      {{
        archive && history.data?.length === 0
          ? $t('Aucun calcul enregistré dans ce dossier.')
          : $t('Chargement des calculs…')
      }}
    </p>
  </div>
</template>
