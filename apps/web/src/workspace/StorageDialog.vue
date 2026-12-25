<script setup lang="ts">
import { computed, shallowRef, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import type { Run } from '../../../../packages/core/model.ts';
import { atlasId } from '../../../../packages/core/projects.ts';
import StorageQuota from './StorageQuota.vue';
import { storageLabel, storageAdvice, storageStatus, type StorageReport, type CalculationImpact } from '../../../../packages/core/storage.ts';
import { regionalLocale } from '../locales/messages.ts';
import { formatBytes as size } from '../locales/bytes.ts';
import { useAtlasServices } from '../providers/composables.ts';
import BranchDialog from './BranchDialog.vue';
import Modal from '../ui/Modal.vue';
import { caseTitle } from './cases.ts';
const props = defineProps<{ run: Run; close: () => void }>();
const emit = defineEmits<{ purged: []; changed: [] }>();
const purgeNode=shallowRef(''), previewPurge=shallowRef(false);
const { call, useLoad } = useAtlasServices(),
  refresh = shallowRef(0),
  error = shallowRef(''),
  notice = shallowRef(''),
  busy = shallowRef(false);
const base = computed(() => '/runs/' + props.run.id + '/storage'),
  data = useLoad<StorageReport>(
    () => base.value,
    () => refresh.value,
  );
const status = computed(() => data.data && storageStatus(data.data));
const members = computed(() => [...(data.data?.members ?? [])].sort((a,b) => b.storageLevel - a.storageLevel));
const needReview = computed(() => members.value.filter(m => m.storageIssue === 'review').length);
const memberCount = shallowRef(10);
const primary = computed(() => props.run.role === 'primary');
const atlas = computed(() => props.run.role === 'atlas');
function setQuota(limitMiB: number, owner = props.run.id, scope?: 'project') {
  return action(async () => {
    await call('/runs/' + owner + '/storage/limit', 'POST', scope ? { scope, limitMiB } : { limitMiB });
    notice.value = 'Quota enregistré. Les collectes en pause le restent.';
  });
}
function verify(owner = props.run.id) {
  return action(async () => {
    await call('/runs/' + owner + '/storage/resume', 'POST', {});
    notice.value = atlas.value && owner === props.run.id
      ? 'Vérification terminée. Seuls les stockages disposant d’espace ont été débloqués.'
      : 'Stockage débloqué. Reprenez la collecte ou le calcul souhaité.';
  });
}
const pending = shallowRef<{
  type: 'calculation' | 'export' | 'branch';
  id: string;
  title: string;
  impact?: CalculationImpact;
}>();
const maxRows = shallowRef(12);
const review = shallowRef<HTMLElement>();
watch(pending, async (value) => {
  if (value) {
    await nextTick();
    review.value?.focus();
  }
});
let timer: ReturnType<typeof setInterval>;
onMounted(() => {
  timer = setInterval(() => {
    if (!document.hidden) refresh.value++;
  }, 5000);
});
onBeforeUnmount(() => clearInterval(timer));
async function action(work: () => Promise<unknown>) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    await work();
    emit('changed');
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    refresh.value++;
    busy.value = false;
  }
}
function breakdown(report: StorageReport) {
  const groups = new Map<string, number>();
  for (const { kind, bytes } of report.categories) {
    const label =
      kind.startsWith('sim_') || kind === 'simulations'
        ? 'Scénarios et versions'
        : kind.startsWith('branch_')
          ? 'Branches exclues'
          : kind === 'jobs' ||
              kind === 'gaps' ||
              kind.startsWith('exploration_') ||
              kind === 'pending_gap_checks'
            ? 'File d’exploration'
            : kind.startsWith('profile_')
              ? 'Fiches et actifs'
              : kind === 'receipts'
                ? 'Reçus'
                : kind === 'case_exports'
                  ? 'Fichiers préparés'
                  : 'Graphe et annotations';
    groups.set(label, (groups.get(label) ?? 0) + bytes);
  }
  return [...groups].map(([label, bytes]) => ({ label, bytes })).sort((a, b) => b.bytes - a.bytes);
}
function inspect(id: string) {
  return action(async () => {
    const impact = await call<CalculationImpact>(base.value + '/calculations/' + id);
    pending.value = {
      type: 'calculation',
      id,
      title: impact.calculations.find((x) => x.id === id)!.title,
      impact,
    };
  });
}
function confirm() {
  const item = pending.value;
  if (!item) return;
  return action(async () => {
    if (item.type === 'calculation')
      await call(base.value + '/calculations/' + item.id, 'POST', { digest: item.impact!.digest });
    else if (item.type === 'export')
      await call('/runs/' + props.run.id + '/exports/' + item.id, 'DELETE');
    else await call(base.value + '/branches/' + item.id, 'POST', { mode: 'purge' });
    pending.value = undefined;
    notice.value = item.type === 'calculation' ? 'Purge mise en file.' : 'Données supprimées.';
  });
}
</script>
<template>
  <Modal :title="$t(run.role==='atlas'?'Stockage du projet':'Stockage')" :close="close">
    <strong>{{ caseTitle(run) }}</strong>
    <p v-if="error || data.error" class="error" role="alert">{{ $message(error || data.error) }}</p>
    <p v-if="notice" role="status">{{ $t(notice) }}</p>
    <div v-if="data.data" class="storage-panel">
      <section
        v-if="pending"
        ref="review"
        tabindex="-1"
        class="storage-review"
        role="region"
        :aria-label="$t('Aperçu de la purge')"
      >
        <h3>{{ $t('Aperçu de la purge') }}</h3>
        <strong>{{ pending.title }}</strong>
        <template v-if="pending.impact"
          ><p>
            {{ $t('Estimation') }} {{ size(pending.impact.bytes) }} ·
            {{ pending.impact.calculations.length }} {{ $t('calculs concernés') }} ·
            {{ pending.impact.shared }} {{ $t('versions partagées conservées') }}
          </p>
          <ul>
            <li v-for="s in pending.impact.calculations" :key="s.id">{{ s.title }}</li>
          </ul>
          <p>
            {{ $t('Les transactions restent consultables sur la carte.') }}
            {{
              $t(
                'Les résultats ajoutés à ces calculs avant la confirmation seront également supprimés.',
              )
            }}
          </p></template
        >
        <p v-else>
          {{
            $t(
              pending.type === 'export'
                ? 'Le fichier préparé sera supprimé du serveur.'
                : 'Les données conservées pour réintégrer cette branche seront supprimées.',
            )
          }}
        </p>
        <button class="secondary" @click="pending = undefined">{{ $t('Annuler') }}</button>
        <button class="danger-action" :disabled="busy" @click="confirm">
          {{ $t('Confirmer la purge') }}
        </button>
      </section>
      <section v-if="status?.storageIssue || needReview" class="storage-review">
        <template v-if="status?.storageIssue">
          <h3>{{ $t(storageLabel(status.storageIssue, status.storageScope)) }}</h3>
          <p role="alert">{{ $t(storageAdvice(status.storageIssue, status.storageScope)) }}</p>
        </template>
        <p v-if="needReview" role="status">{{ $t('Stockages à vérifier dans ce projet') }} · {{ needReview }}</p>
        <button v-if="!status?.storageIssue || ['review','probe'].includes(status.storageIssue)"
          class="secondary" :disabled="busy" @click="verify()">
          {{ $t('Vérifier et débloquer') }}
        </button>
      </section>
      <p v-else-if="status?.storageLevel === 80" role="status">
        {{ $t('Plus de 80 % du quota de stockage est utilisé.') }}
      </p>
      <section>
        <StorageQuota v-if="atlas && data.data.projectLimit" title="Espace du projet"
          :used="data.data.projectUsed ?? 0" :limit="data.data.projectLimit"
          label="Quota du projet en Mio" :busy="busy" @apply="setQuota($event, run.id, 'project')" />
        <StorageQuota
          :title="atlas ? 'Carte commune' : primary ? 'Données du nœud principal' : 'Données du dossier'"
          :used="data.data.used" :limit="data.data.limit" :busy="busy"
          :label="atlas ? 'Quota de la carte commune en Mio' : primary ? 'Quota du nœud principal en Mio' : 'Quota du dossier en Mio'"
          @apply="setQuota($event)" />
        <StorageQuota v-if="data.data.atlasLimit && run.project" title="Carte commune"
          :used="data.data.atlasUsed ?? 0" :limit="data.data.atlasLimit"
          label="Quota de la carte commune en Mio" :busy="busy" @apply="setQuota($event, atlasId(run.project!))" />
        <StorageQuota v-if="!atlas && data.data.projectLimit" title="Espace du projet"
          :used="data.data.projectUsed ?? 0" :limit="data.data.projectLimit"
          label="Quota du projet en Mio" :busy="busy" @apply="setQuota($event, run.id, 'project')" />
        <p v-if="run.project">{{ $t('Le projet inclut la carte commune, les données partagées, les nœuds principaux et les dossiers. Ces quotas ne s’additionnent pas.') }}</p>
        <template v-if="!atlas && (!primary || data.data.scenarioUsed)">
          <StorageQuota title="Scénarios et versions" :used="data.data.scenarioUsed" :limit="data.data.scenarioLimit" />
          <p>{{ $t('Les reconstitutions peuvent utiliser la moitié du quota du dossier. La collecte peut utiliser tout l’espace disponible.') }}</p>
        </template>
      </section>
      <section v-if="members.length">
        <h3>{{ $t('Nœuds principaux et dossiers') }} · {{ members.length }}</h3>
        <details v-for="member in members.slice(0, memberCount)" :key="member.id" class="storage-member">
          <summary>
            <strong>{{ member.name }}</strong>
            <small>{{ $t(member.role === 'folder' ? 'Dossier d’enquête' : member.retired ? 'Statut principal retiré' : 'Nœud principal') }}</small>
            <span>{{ size(member.used) }} / {{ size(member.limit) }}</span>
            <b v-if="member.storageIssue">{{ $t(storageLabel(member.storageIssue, member.storageScope)) }}</b>
          </summary>
          <StorageQuota :title="member.role === 'folder' ? 'Données du dossier' : 'Données du nœud principal'"
            :used="member.used" :limit="member.limit" :busy="busy"
            :label="member.role === 'folder' ? 'Quota du dossier en Mio' : 'Quota du nœud principal en Mio'"
            @apply="setQuota($event, member.id)" />
          <StorageQuota v-if="member.role === 'folder' || member.scenarioUsed" title="Scénarios et versions"
            :used="member.scenarioUsed" :limit="Math.floor(member.limit / 2)" />
          <button v-if="member.storageIssue === 'review'" class="secondary" :disabled="busy" @click="verify(member.id)">
            {{ $t('Vérifier et débloquer') }}
          </button>
        </details>
        <button v-if="members.length > memberCount" class="secondary" @click="memberCount += 10">
          {{ $t('Afficher davantage') }}
        </button>
      </section>
      <section>
        <h3>{{ $t('Instance et disque') }}</h3>
        <dl class="storage-metrics">
          <dt>{{ $t('Données et fichiers de l’instance') }}</dt>
          <dd>{{ size(data.data.instanceUsed) }} / {{ size(data.data.instanceLimit) }}</dd>
          <dt>{{ $t('Taille physique de la base') }}</dt>
          <dd>{{ size(data.data.physical) }}</dd>
          <dt>{{ $t('Libre sur le volume de la base') }}</dt>
          <dd>{{ size(data.data.free) }}</dd>
          <template v-if="data.data.free != null && data.data.diskPending">
            <dt>{{ $t('Écritures et réservations en cours') }}</dt>
            <dd>{{ size(data.data.diskPending) }}</dd>
          </template>
          <dt>{{ $t('Libre sur le volume des exports') }}</dt>
          <dd>{{ size(data.data.exportFree) }}</dd>
          <dt>{{ $t('Réserve physique par volume') }}</dt>
          <dd>{{ size(data.data.reserve) }}</dd>
        </dl>
        <p>
          {{
            $t(
              'Une purge rend les pages réutilisables en base. Le compactage peut ensuite restituer cet espace au disque.',
            )
          }}
        </p>
      </section>
      <form v-if="run.role==='atlas'" class="storage-controls" @submit.prevent="previewPurge=true">
        <label>{{ $t('Identifiant du nœud à purger') }}<input v-model.trim="purgeNode" required placeholder="tron:account:…" /></label>
        <button class="secondary small-button" :disabled="!purgeNode">{{ $t('Aperçu de la purge') }}</button>
      </form>
      <section v-if="data.data.categories.length">
        <details>
          <summary>{{ $t('Répartition du stockage') }}</summary>
          <dl class="storage-metrics">
            <template v-for="group in breakdown(data.data)" :key="group.label"
              ><dt>{{ $t(group.label) }}</dt>
              <dd>{{ size(group.bytes) }}</dd></template
            >
          </dl>
        </details>
      </section>
      <section v-if="data.data.simulations.length">
        <h3>{{ $t('Calculs par taille') }}</h3>
        <div v-for="s in data.data.simulations.slice(0, maxRows)" :key="s.id" class="storage-row">
          <span
            >{{ s.title }}<small>{{ size(s.bytes) }}</small></span
          ><button
            class="secondary"
            :disabled="busy || data.data.purges.some((p) => p.sim === s.id)"
            @click="inspect(s.id)"
          >
            {{
              $t(
                data.data.purges.some((p) => p.sim === s.id)
                  ? 'Suppression en cours.'
                  : 'Examiner la purge',
              )
            }}
          </button>
        </div>
        <button
          v-if="data.data.simulations.length > maxRows"
          class="text-button"
          @click="maxRows += 20"
        >
          {{ $t('Afficher davantage') }}
        </button>
      </section>
      <section v-if="data.data.exports.length">
        <h3>{{ $t('Fichiers préparés') }}</h3>
        <div v-for="e in data.data.exports" :key="e.id" class="storage-row">
          <span
            >{{ e.name || e.kind }}<small>{{ size(e.bytes) }}</small></span
          ><button
            v-if="e.state !== 'preparing'"
            class="secondary"
            @click="pending = { type: 'export', id: e.id, title: e.name || e.id }"
          >
            {{ $t('Examiner la purge') }}
          </button>
        </div>
      </section>
      <section v-if="data.data.branches.length">
        <h3>{{ $t('Branches exclues') }}</h3>
        <div v-for="b in data.data.branches" :key="b.id" class="storage-row">
          <span
            >{{ b.count }} {{ $t(b.count === 1 ? 'nœud concerné' : 'nœuds concernés')
            }}<small>{{ new Date(b.created).toLocaleString(regionalLocale()) }}</small></span
          ><button
            class="secondary"
            :disabled="busy || !!b.cleaning"
            @click="action(() => call(base + '/branches/' + b.id, 'POST', { mode: 'restore' }))"
          >
            {{
              $t(
                b.cleaning
                  ? 'Suppression en cours.'
                  : b.kind === 'purge'
                    ? 'Autoriser la redécouverte'
                    : 'Réintégrer',
              )
            }}</button
          ><button
            v-if="b.kind === 'exclude'"
            class="secondary"
            @click="
              pending = {
                type: 'branch',
                id: b.id,
                title: b.count + ' ' + $t(b.count === 1 ? 'nœud concerné' : 'nœuds concernés'),
              }
            "
          >
            {{ $t('Examiner la purge') }}
          </button>
        </div>
      </section>
    </div>
  </Modal>
  <BranchDialog v-if="previewPurge" :base="'/projects/'+run.project+'/atlas'" :selection="[purgeNode]" :close="()=>previewPurge=false" :done="()=>{purgeNode='';refresh++;emit('purged')}" />
</template>
<style lang="scss">
.storage-panel {
  .storage-member {
    padding-block: .65rem;
    border-bottom: 1px solid var(--edge);
  }
  .storage-member summary { cursor: pointer; overflow-wrap: anywhere; }
  .storage-member summary small { margin-inline: .5rem; color: var(--muted); }
  .storage-member summary span { white-space: nowrap; font-variant-numeric: tabular-nums; }
  .storage-member summary b { display: block; font-size: .83rem; color: var(--warn, #e0a047); }
  .storage-member[open] summary, .storage-member button { margin-bottom: .6rem; }
  .storage-member[open] > button { margin-top: .6rem; }
  section,
  .storage-choice {
    margin-block: 1rem;
    padding-block: 0.65rem;
    border-top: 1px solid var(--edge);
  }
  h3 {
    margin: 0 0 0.4rem;
  }
  progress {
    width: 100%;
    accent-color: var(--blue);
  }
  p,
  .storage-choice small,
  .storage-row small {
    color: var(--muted);
  }
  .storage-title,
  .storage-controls,
  .storage-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 0.55rem;
  }
  .storage-row {
    padding: 0.5rem 0;
    border-bottom: 1px solid var(--edge);
  }
  .storage-row span {
    flex: 1;
    overflow-wrap: anywhere;
  }
  .storage-row small,
  .storage-choice small {
    display: block;
  }
  .storage-controls label {
    display: grid;
    gap: 0.3rem;
  }
  .storage-metrics {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 0.35rem 1rem;
    font-variant-numeric: tabular-nums;
  }
  .storage-metrics dd {
    margin: 0;
    text-align: end;
  }
  .storage-review > p + button { margin-top: .5rem; }
  .storage-review {
    padding: 1rem;
    background: var(--field);
  }
  section.storage-review {
    border-inline-start: 3px solid var(--blue);
  }
  .storage-choice label {
    display: block;
    padding: 0.45rem;
  }
  .storage-ids,
  .storage-review ul {
    max-height: 12rem;
    overflow: auto;
    overflow-wrap: anywhere;
  }
}
</style>
