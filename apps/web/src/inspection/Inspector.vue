<script setup lang="ts">
import BranchDialog from '../workspace/BranchDialog.vue';
import { translate } from '../locales/messages.ts';
import { computed, shallowRef, watch } from 'vue';
import { saveLocal } from '../portable/transport.ts';
import { chains } from '../../../../packages/core/model.ts';
import {
  nodeType,
  scriptType,
  type NodeProfile,
  type Side,
} from '../../../../packages/core/inspection.ts';
import { number, query } from '../api.ts';
import Icon from '../ui/Icon.vue';
import NodeMark from './NodeMark.vue';
import { nodeTitle } from './identity.ts';
import ResourceStatus from '../ui/ResourceStatus.vue';
import When from './When.vue';
import { canInspectAccount, missingNameMessage } from '../../../../packages/core/account-profile.ts';
import { accountExplorer, accountIdentity, publicDisplayName, publicLabel } from '../../../../packages/core/labels.ts';
import { useAccountSection } from './use-account-section.ts';
import ProfileReading from './ProfileReading.vue';
import AccountHoldings from './AccountHoldings.vue';
import Activity from './Activity.vue';
import NodeActivitySummary from './NodeActivitySummary.vue';
import PanelSections from '../workspace/PanelSections.vue';
import Peers from './Peers.vue';
import Money from './Money.vue';
import Trail from './Trail.vue';
import PrivateNote from './PrivateNote.vue';
import { type ProfileView, type Props } from './profile.ts';
import { useAtlasServices } from '../providers/composables.ts';
import { transactionOrigin } from '../../../../packages/core/flow-time.ts';
import BranchCommand from '../workspace/BranchCommand.vue';
import BranchRefresh from './BranchRefresh.vue';
const { useLoad, call, archive: archiveRead } = useAtlasServices();
const { preview,recordRevision,evidenceRevision,anchorNames,note,noteKey,saveNote,readBase, projectTrail, editable = true, hasBranch = true, run, node, onSelect, onPath, onEvents, onEvidence, onSimulate, onScenarioAddress, onReplayFrom, drafts, view, live } = defineProps<Props>();
const writeBase = computed(() => '/runs/' + run.id);
const base = computed(() => readBase ?? writeBase.value);
const accountBase = computed(() => readBase?.endsWith('/atlas') ? readBase : writeBase.value);
const fullId = shallowRef(false);
const emit = defineEmits<{ view: [state: ProfileView]; membership: [id:string, ids:string[]] }>();
const actions = shallowRef<HTMLDetailsElement | null>(null);
const message = shallowRef('');
const profile = useLoad<NodeProfile>(
  () => (node ? query(base.value + '/profile', { node }) : null),
  () => recordRevision ?? run.revision,
);

const pointTrail = useLoad<NodeProfile['path']>(() => {
  if (!anchorNames || (!hasBranch && !projectTrail) || !node || node === run.root.id || view.section !== 'summary') return null;
  return query((projectTrail ? base.value : writeBase.value) + '/trail', { node, point: projectTrail?.point });
}, () => evidenceRevision ?? run.graphRevision);
const p = computed(() => profile.data);
watch(p,value=>{ if(value?.node.pointIds) emit('membership',value.node.id,value.node.pointIds); });
const replayOrigin = computed(() => transactionOrigin(node, p.value?.transaction?.time));
const root = computed(() => node === run.root.id);
const section = computed(() => view.section);
const account = computed(() => !!p.value && canInspectAccount(p.value.node));
watch([p, section], () => {
  if (p.value && section.value === 'assets' && !account.value) updateView({ section: 'summary' });
});
const removeBranch=shallowRef(false);
const offline = computed(() => archiveRead || run.example);
const identity = useAccountSection('identity', () => base.value, () => account.value ? node : undefined, () => offline.value, undefined, undefined, () => accountBase.value);
const info = computed(() => identity.data.value?.snapshot);
const explorer = computed(() => account.value && p.value ? accountExplorer(p.value.node) : undefined);
// A queued profile can finish before the next graph revision arrives.
const attribution = computed(() => {
  const profile = p.value, snapshot = info.value;
  if (!profile || !snapshot) return profile?.publicLabel;
  return accountIdentity(profile.node.id, snapshot.names[0], snapshot.observedAt).attribution;
});
const missingName = computed(() => {
  const data = identity.data.value;
  if (!p.value || attribution.value || !info.value || info.value.names.length ||
      data?.state === 'queued' || data?.state === 'running') return '';
  return missingNameMessage(p.value.node.chain, info.value, !!data?.attempt?.issues.length);
});
const headerNode = computed(() => {
  const saved = p.value?.node ?? (preview?.id === node ? preview : undefined);
  return saved && info.value?.accountType ? { ...saved, type: info.value.accountType } : saved;
});
const describedFacts = new Set(['Type de compte', 'État de l’adresse', 'Fonction du standard', 'Code source', 'Activation']);
const technicalLabels = new Set([
  'Créateur', 'Implémentation', 'Programme propriétaire', 'Fonctions déclarées dans l’ABI',
]);
const contractFacts = computed(() => headerNode.value?.type === 'contract' ? info.value?.facts.filter(
  f => f.label.startsWith('Standard') || f.label === 'Fonction du standard',
) ?? [] : []);
const secondary = computed(() => info.value?.facts.filter(f => technicalLabels.has(f.label)) ?? []);
const primary = computed(() => [
  ...(info.value?.names ?? []),
  ...(info.value?.facts ?? []).filter(f => !technicalLabels.has(f.label) && !contractFacts.value.includes(f)),
]);
const title = computed(() => {
  const current = p.value;
  if (!current) {
    const n=headerNode.value;
    return n ? (run.example && n.label ? translate(n.label) : n.label || publicLabel(n)?.name || nodeTitle(n)) : '';
  }
  if (run.example && current.node.label) return translate(current.node.label);
  return publicDisplayName(attribution.value, info.value?.names[0]?.value) || nodeTitle(headerNode.value ?? current.node, anchorNames ? undefined : run.root.id);
});
const tabs = computed(() => [
  ['summary', 'Résumé'], ...(account.value ? [['assets', 'Actifs']] : []),
  ['activity', 'Activité'], ['peers', p.value?.node.type === 'transaction' ? 'Participants' : 'Voisins'],
] as [ProfileView['section'], string][]);
async function exportProfile() {
  if (!p.value) return;
  if (actions.value) actions.value.open = false;
  try {
    const record = await call(query(base.value + '/profile', { node, part: 'export' }));
    saveLocal('fiche-' + p.value.node.value + '.json', record);
  } catch (e) { message.value = (e as Error).message; }
}

function updateView(patch: Partial<ProfileView>) {
  emit('view', { ...view, ...patch });
}

function showActivity(filter: Side | '' = '') {
  updateView({ section: 'activity', activity: { side: filter, kind: '', offset: 0 } });
}
function setMessage(value: typeof message.value) {
  message.value = value;
}
async function copyIdentifier(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    message.value = 'Identifiant copié.';
  } catch {
    message.value = 'Copie indisponible. Sélectionnez l’identifiant pour le copier.';
  }
}
</script>

<template>
  <aside class="inspector node-profile" :aria-label="$t('Fiche du nœud')" :tabindex="-1">
    <PanelSections v-if="p" class="profile-nav" label="Sections de la fiche" :items="tabs" :active="section"
      @select="updateView({ section: $event })" />
    <ResourceStatus :source="profile" loading="Lecture des mouvements du projet…" />
    <div v-if="headerNode" class="profile-identity" :class="{ compact: section !== 'summary' }">
      <div class="profile-id-title">
        <NodeMark :node="headerNode" />
        <div>
          <small>
            {{ chains[headerNode.chain].name }}
            · {{ $t(nodeType(headerNode)) }}
          </small>
          <h3>{{ title }}</h3>
        </div>
      </div>
      <div v-show="section === 'summary'">
        <div class="profile-id">
          <code>
            {{
              headerNode.value.length > 120 && !fullId
                ? headerNode.value.slice(0, 40) + '…' + headerNode.value.slice(-16)
                : headerNode.value
            }}
          </code>
          <button
            :title="$t('Copier l’identifiant')"
            :aria-label="$t('Copier l’identifiant')"
            @click="copyIdentifier(headerNode.value)"
          >
            <Icon name="copy" :size="14" />
          </button>
        </div>
        <button
          v-if="headerNode.value.length > 120"
          class="profile-link"
          :aria-expanded="fullId"
          @click="fullId = !fullId"
        >
          {{ fullId ? $t('Réduire l’identifiant') : $t('Voir l’identifiant complet') }}
        </button>
        <div v-if="p" class="profile-location">
          <span>
            <Icon name="route" :size="13" />
            {{ anchorNames?.length ? anchorNames.join(' · ') : root ? $t('Nœud principal') : $t('Profondeur ') + p.node.depth }}
          </span>
          <button v-if="(hasBranch || projectTrail) && !root" class="profile-link" @click="onPath">{{ $t('Isoler le chemin') }}</button>
          <span v-if="live" class="live-node"><i />{{ $t('En cours d’exploration') }}</span>
        </div>
        <div v-if="attribution" class="identity-attribution">
          <strong>{{ $t(attribution.role) }}</strong>
          <span v-if="attribution.name !== title">{{ attribution.name }}</span>
          <small v-if="archiveRead">{{ attribution.publisher }} · {{ attribution.source }}</small>
          <a v-else :href="attribution.source" target="_blank" rel="noreferrer">{{ attribution.publisher }} <Icon name="external" :size="11" /></a>
          <time v-if="attribution.asOf" :datetime="attribution.asOf" :title="$t('Date de la source')">{{ attribution.asOf }}</time>
        </div>
        <div v-else-if="info?.names[0]" class="identity-attribution">
          <span>{{ $t(info.names[0].label) }}</span><small>{{ info.names[0].source }}</small>
          <When v-if="info.names[0].observedAt" :at="info.names[0].observedAt" />
        </div>
        <slot name="tags" />
      </div>
    </div>
    <template v-if="p && headerNode">
      <div v-if="section === 'summary' && contractFacts.length" class="contract-purpose">
        <p v-for="f in contractFacts" :key="f.label + f.source + f.value"><b>{{ $t(f.label) }}</b> {{ f.label === 'Fonction du standard' ? $t(f.value) : f.value }} <small>{{ f.source }}</small></p>
      </div>
      <template v-if="section === 'summary'">
        <NodeActivitySummary :p="p" @activity="showActivity" @peers="updateView({ section: 'peers' })" />
        <Money :p="p" />
      </template>
      <AccountHoldings v-if="account && (section === 'assets' || section === 'summary')" :preview="section === 'summary'"
        :node="p.node" :base="base" :write-base="accountBase" :offline="offline" :copy="copyIdentifier" :search="view.holdingSearch ?? ''" :offset="view.holdingOffset ?? 0"
        @open="updateView({ section: 'assets' })" :change="(holdingSearch, holdingOffset) => updateView({ holdingSearch, holdingOffset })" />
      <div v-if="section === 'summary'">
        <p v-if="p.node.type === 'script'" class="profile-fact">{{ $t(scriptType(p)) }}</p>
        <section v-if="account && (!offline || info)" class="profile-section account-identity">
          <details class="identity-detail">
          <summary>{{ $t('Identité du compte') }}</summary>
          <dl v-if="info" class="account-facts">
            <div v-for="f in primary" :key="f.label + f.source + f.value">
              <dt>{{ $t(f.label) }}</dt><dd>{{ describedFacts.has(f.label) ? $t(f.value) : f.value }} <small>{{ f.source }}<template v-if="f.observedAt"> · {{ $t('Dernière observation') }} <When :at="f.observedAt" /></template></small></dd>
            </div>
          </dl>
          <details v-if="secondary.length" class="reading-sources">
            <summary>{{ $t('Détails techniques') }}</summary>
            <dl class="account-facts"><div v-for="f in secondary" :key="f.label + f.source + f.value">
              <dt>{{ $t(f.label) }}</dt><dd>{{ describedFacts.has(f.label) ? $t(f.value) : f.value }} <small>{{ f.source }}<template v-if="f.observedAt"> · {{ $t('Dernière observation') }} <When :at="f.observedAt" /></template></small></dd>
            </div></dl>
          </details>
          <a v-if="!offline && explorer && !attribution" class="profile-link" :href="explorer.url" target="_blank" rel="noreferrer">
            {{ $t('Voir l’adresse sur') }} {{ explorer.publisher }} <Icon name="external" :size="11" />
          </a>
          </details>
          <p v-if="missingName" class="profile-empty">{{ $t(missingName) }}</p>
          <ProfileReading :data="identity.data.value" :loading="identity.loading.value" :error="identity.error.value"
            :offline="offline" :solana="p.node.chain === 'sol'" :refresh="identity.refresh" />
        </section>
        <section v-if="p.transaction" class="profile-section">
          <h4>{{ $t('Inclusion dans la chaîne') }}</h4>
          <dl class="profile-data">
            <div>
              <dt>{{ p.node.chain === 'sol' ? 'Slot' : $t('Bloc') }}</dt>
              <dd>{{ number(p.transaction.height) }}</dd>
            </div>
            <div v-if="p.transaction.index !== null">
              <dt>{{ $t('Index dans le bloc') }}</dt>
              <dd>{{ number(p.transaction.index) }}</dd>
            </div>
            <div>
              <dt>{{ $t('Date du bloc') }}</dt>
              <dd>
                <When :at="p.transaction.time" />
              </dd>
            </div>
            <div>
              <dt>Source</dt>
              <dd>{{ p.transaction.source }}</dd>
            </div>
          </dl>
          <details v-if="p.transaction.blockHash" class="profile-subdetail">
            <summary>{{ $t('Empreinte du bloc') }}</summary>
            <code>{{ p.transaction.blockHash }}</code>
          </details>
        </section>
        <div v-if="p.transaction && p.counterparties.length" class="profile-section transaction-peers">
          <div class="section-title"><h4>{{ $t('Participants observés') }}</h4>
            <button type="button" class="profile-link" @click="updateView({ section: 'peers' })">{{ $t('Voir tout') }} ({{ number(p.peerCount) }})</button>
          </div>
          <button v-for="{node: peer} in p.counterparties.slice(0, 3)" :key="peer.id" class="inline-peer" @click="onSelect(peer)">
            <NodeMark :node="peer" /> {{ peer.label || peer.value }} <Icon name="right" :size="13" />
          </button>
        </div>
        <section class="profile-section node-investigate">
          <div class="section-title">
            <h4>{{ $t('Actions d’enquête') }}</h4>
            <details ref="actions" class="record-actions" @keydown.esc.stop="actions && (actions.open = false)">
              <summary><Icon name="more" :size="15" /> {{ $t('Plus d’actions') }}</summary>
              <div><button type="button" @click="exportProfile"><Icon name="download" :size="14" /> {{ $t('Exporter la fiche') }}</button>
                <button v-if="(hasBranch || run.role) && !offline && !root" type="button" @click="() => { if (actions) actions.open = false; removeBranch = true }">
                  <Icon name="trash" :size="14" /> {{ $t('Retirer une branche') }}</button></div>
            </details>
          </div>
          <button v-if="replayOrigin" type="button" class="profile-link" @click="onReplayFrom(replayOrigin)">
            <Icon name="play" :size="14" />{{ $t('Rejouer depuis cette transaction') }}
          </button>
          <button v-if="onScenarioAddress && account" class="profile-link" @click="onScenarioAddress(p.node)"><Icon name="split" :size="14" />{{ $t('Reconstituer un montant depuis cette adresse') }}</button>
          <slot name="branch" />
          <BranchCommand v-if="hasBranch && !offline && run.options.explorationMode === 'manual'" :key="node" :run="run" :node="node" />
          <BranchRefresh v-if="hasBranch && !offline" :key="'refresh/'+node" :run="run" :node="node" />
        </section>
        <details v-if="!run.example" class="profile-disclosure">
          <summary>
            {{ $t('Collecte de ce nœud') }}
            <span>
              {{
                p.collection.issues
                  ? $t('À vérifier')
                  : p.collection.pending
                    ? $t('En attente')
                    : p.collection.completed
                      ? $t('Traitée')
                      : $t('Aucun travail')
              }}
            </span>
          </summary>
          <p>
            {{ number(p.collection.completed) }}
            {{ p.collection.completed === 1 ? $t('tâche terminée') : $t('tâches terminées') }} ·
            {{ number(p.collection.pending) }} {{ $t('en attente ou en cours.') }}
          </p>
          <p v-if="p.collection.issues > 0">
            {{ number(p.collection.issues) }}
            {{ p.collection.issues === 1 ? $t('motif signalé') : $t('motifs signalés') }}.
            {{ $message(p.collection.reason) }}
          </p>
        </details>
        <Trail :path="anchorNames ? pointTrail.data : p.path"
          v-if="!root && (anchorNames ? (pointTrail.data?.nodes.length ?? 0) : p.path.nodes.length)>1"
          :p="p"
          :onSelect="onSelect"
          :onEvidence="onEvidence"
        />
        <slot name="annotations" />
        <PrivateNote v-if="editable"
          :base="writeBase"
          :node="node"
          :key="node + (noteKey ?? '')" :saved="note ?? p?.note" :save-note="saveNote" :draft-key="noteKey"
          :drafts="drafts"
          :notify="setMessage"
        />
      </div>
      <small v-if="message" class="profile-feedback" role="status">{{ $message(message) }}</small>
      <BranchDialog v-if="removeBranch" :base="run.role && readBase ? readBase : writeBase" :selection="[node]" :close="() => removeBranch = false"
        :done="() => onSelect({...run.root, depth: 0, seed: true})" />
      <Activity
        v-if="section === 'activity'"
        :profile="p"
        :base="base"
        :revision="evidenceRevision ?? run.graphRevision"
        :filters="view.activity"
        :onChange="(activity) => updateView({ activity })"
        :onEvidence="onEvidence"
        :onSimulate="onSimulate"
        :onJournal="() => onEvents(view.activity)"
      />
      <Peers
        v-if="section === 'peers'"
        :profile="p"
        :base="base"
        :revision="evidenceRevision ?? run.graphRevision"
        :onSelect="onSelect"
        :offset="view.peerOffset"
        :setOffset="(peerOffset) => updateView({ peerOffset })"
      />
    </template>
  </aside>
</template>
