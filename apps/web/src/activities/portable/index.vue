<script setup lang="ts">
import { caseTitle } from '../../workspace/cases.ts';
import './style.scss';
import { ref, computed } from 'vue';
import InvestigationFolders from '../../workspace/InvestigationFolders.vue';
import ProjectLayers from '../../workspace/ProjectLayers.vue';
import { ProjectScope } from '../../../../../packages/core/projects.ts';
import { chains, type Chain } from '../../../../../packages/core/model.ts';
import Locator from '../../workspace/Locator.vue';
import CaseWorkspace from '../../workspace/CaseWorkspace.vue';
import Modal from '../../ui/Modal.vue';
import Icon from '../../ui/Icon.vue';
import LanguagePicker from '../../ui/LanguagePicker.vue';
import ExplorationDialog from '../../workspace/ExplorationDialog.vue';
import BrandMark from '../../ui/BrandMark.vue';
import Coverage from '../../portable/Coverage.vue';
import { useLabels, useArchiveReader } from './composables.ts';

const labels = useLabels();
const { file, meta, manifest, verified, error, chooseFile } = useArchiveReader();
const details = ref(false),
  seeds = ref(false);
const workspace = ref<InstanceType<typeof CaseWorkspace>>();
const layerPicker=ref(false), folderPicker=ref(false), folder=ref(''), inspected=ref('');
const destination=computed(()=>folder.value || manifest.value?.folders?.[0]?.id || '');
const points=computed(()=>manifest.value?.points ?? (manifest.value?[manifest.value.run]:[]));
const active=computed(()=>points.value.find(p=>p.id===inspected.value) ?? points.value[0] ?? manifest.value?.run);
const scope=computed(()=>manifest.value?.project && active.value ?
  new ProjectScope(manifest.value.project.id,manifest.value.version===3 ? manifest.value.run.id : active.value.id,manifest.value.version===3 ? [] : points.value.map(p=>p.id),true) : undefined);
</script>

<template>
  <main v-if="!manifest" class="archive-open">
    <section>
      <LanguagePicker />
      <BrandMark :size="56" />
      <h1>{{ meta ? caseTitle(meta.manifest.run) : $t('Dossier transmis') }}</h1>
      <p>
        {{
          $message(error) ||
          (file
            ? $t('Ouverture du dossier…')
            : $t('Choisissez le fichier enquete.sqlite extrait à côté de cette page.'))
        }}
      </p>
      <label v-if="meta && (!file || error)" class="secondary small-button">
        {{ $t('Choisir la base du dossier') }}
        <input type="file" accept=".sqlite" @change="chooseFile" />
      </label>
    </section>
  </main>
  <template v-else>
    <CaseWorkspace v-if="active" :key="manifest.snapshot" ref="workspace" :run="active" :atlas="manifest.version===3 ? manifest.run : undefined" :folders="manifest.folders" :retired-nodes="manifest.retiredNodes" :destination="destination" :scope="scope" :other-points="points.filter(p=>p.id!==active?.id)">
      <template #header="{ base, revision, locate, tags, search }">
        <header class="atlas-header" data-reader>
          <div class="atlas-brand">
            <BrandMark :size="34" />
            <span aria-hidden="true">Crypto<strong>Tracer</strong></span>
          </div>
          <div class="case-bar">
            <LanguagePicker />
            <button v-if="manifest.version===3" class="case-switcher" @click="folderPicker=true">{{ $t('Dossiers d’enquête') }}</button>
            <button v-if="manifest.project" class="case-switcher" @click="layerPicker=true"><Icon name="layers"/>{{ $t('Nœuds principaux') }}</button>
            <button class="case-switcher" :title="caseTitle(manifest.run)" @click="details = true">
              <Icon name="folder" />
              <span>
                <small>{{ manifest.run.example ? $t('Démo · Lecture seule') : labels.readOnly }}</small>
                <strong>{{ manifest.project?.id === 'atlas-example' ? $t(manifest.project.name) : manifest.project?.name ?? caseTitle(manifest.run) }}</strong>
              </span>
            </button>
          </div>
          <Locator :base="base" :example="manifest.run.example" :revision="revision" :tags="tags" :onLocate="locate" :onSearch="search" />
          <button class="secondary archive-verification small-button" @click="details = true">
            <Icon name="file" :size="15" />
            {{ verified ? $t('Intégrité vérifiée') : $t('Vérification en cours…') }}
          </button>
        </header>
      </template>
    </CaseWorkspace>
    <InvestigationFolders v-if="folderPicker && manifest.project" readonly :project="manifest.project.id" :folders="manifest.folders ?? []" :nodes="points" :retired="manifest.retiredNodes" :destination="destination" @choose="folder=$event" @close="folderPicker=false"/>
    <Modal v-if="layerPicker && active" :title="$t('Nœuds principaux')" :close="()=>layerPicker=false">
      <ProjectLayers readonly :points="points" :active="active.id" @locate="p=>{inspected=p.id;layerPicker=false;workspace?.locateNode(p.root.id)}"/>
    </Modal>
    <Modal v-if="details" :title="$t('Manifeste du dossier')" :close="() => (details = false)">
      <p>
        {{ new Date(manifest.created).toLocaleString($region()) }} {{ $t('· Révision') }}
        {{ manifest.run.revision }}
      </p>
      <dl class="detail-list">
        <div v-for="[k, a] in Object.entries(manifest.run.anchors)" :key="k">
          <dt>{{ chains[k as Chain].name }} {{ $t('· bloc') }} {{ a.height }}</dt>
          <dd>
            <code>{{ a.hash }}</code>
          </dd>
        </div>
        <div>
          <dt>Sources</dt>
          <dd>
            {{
              manifest.sources.map((s) => s.chain + ' · ' + s.source).join(', ') ||
              $t('Aucune preuve collectée')
            }}
          </dd>
        </div>
        <div>
          <dt>{{ $t('Couverture à la capture') }}</dt>
          <dd>
            {{ manifest.unique?.events ?? manifest.run.events }} {{ $t('relations ·') }} {{ manifest.unique?.receipts ?? manifest.counts.receipts ?? 0 }} {{ $t('reçus ·') }}
            {{ manifest.missingReceipts }} {{ $t('reçus manquants ·') }} {{ manifest.counts.gaps ?? 0 }} {{ $t('lacunes') }}
          </dd>
        </div>
        <div>
          <dt>{{ $t('Simulations conservées') }}</dt>
          <dd>{{ manifest.counts.simulations ?? 0 }}</dd>
        </div>
        <div>
          <dt>{{ $t('Notes privées et repères') }}</dt>
          <dd>{{ manifest.notes ? $t('Inclus') : $t('Exclus') }}</dd>
        </div>
        <div>
          <dt>{{ $t('SHA-256 de la base') }}</dt>
          <dd>
            <code>{{ meta?.sha256 }}</code>
          </dd>
        </div>
      </dl>
      <button v-if="manifest.counts.exploration_seeds > 1" class="secondary" @click="details=false; seeds=true">{{ $t('Entrées de collecte') }}</button>
      <Coverage :m="manifest" />
      <details>
        <summary>{{ $t('Réglages et limites de collecte') }}</summary>
        <pre>{{ JSON.stringify(manifest.run.options, null, 2) }}</pre>
      </details>
    </Modal>
    <ExplorationDialog v-if="seeds && active" :key="active.id" :run="active" :close="() => seeds=false"
      :onLocate="node => { seeds=false; workspace?.locateNode(node) }"
      :onProof="id => { seeds=false; workspace?.openProof(id) }" />
  </template>
</template>
