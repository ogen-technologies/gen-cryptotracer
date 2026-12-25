<script setup lang="ts">
import { computed, shallowRef, useId } from 'vue';
import { saveLocal } from '../portable/transport.ts';
import { eligibleSeed, type TraceDirection } from '../../../../packages/core/simulation.ts';
import { evidenceOrigin, type ReplayOrigin } from '../../../../packages/core/flow-time.ts';
import { chains, short, type Relation, type Run, type Vertex } from '../../../../packages/core/model.ts';
import { nodeType } from '../../../../packages/core/inspection.ts';
import NodeMark from './NodeMark.vue';
import When from './When.vue';
import { evidenceDisplay, evidenceFields } from './evidence-fields.ts';
import Icon from '../ui/Icon.vue';
import Receipt from './Receipt.vue';
import RecordIndex from './RecordIndex.vue';
import { useAtlasServices } from '../providers/composables.ts';
const { archive: archiveRead } = useAtlasServices();
const { run, readBase, relation: e, error, sources, onRetry, timeline, onNode, onCompare, archive, onSimulate, onReplayFrom } = defineProps<{
  run: Run;
  readBase?: string;
  relation?: Relation;
  error?: string;
  sources: string[];
  onRetry: () => void;
  onReplayFrom: (origin: ReplayOrigin) => void;
  timeline: (e: Relation) => void;
  onNode: (n: Vertex) => void;
  onCompare: (a: string, b: string) => void;
  archive?: string;
  onSimulate?: (e: Relation, direction?: TraceDirection, reference?: string) => void;
}>();

const prefix = useId();
const sections = [['summary', 'Échange'], ['details', 'Détails'], ['receipts', 'Reçus'], ['actions', 'Actions']] as const;
const rawOpen = shallowRef(false);
const display = computed(() => e && evidenceDisplay(e));
const fields = computed(() => e ? evidenceFields(e) : []);
const departure = computed(() => e && evidenceOrigin(e));
const arrival = computed(() => e && evidenceOrigin(e, 'arrival'));
</script>

<template>
  <section class="evidence-content" :aria-label="$t('Preuve de la relation')">
    <p v-if="error" role="alert">{{ $message(error) }} <button class="cv-link" @click="onRetry">{{ $t('Réessayer') }}</button></p>
    <p v-if="!error && !e" role="status">{{ $t('Chargement…') }}</p>
    <template v-if="e && display">
      <RecordIndex label="Sections de la preuve" :prefix="prefix" :sections="sections" />
      <div :id="prefix + '-summary'" tabindex="-1" class="evidence-top">
        <span class="tag">{{ $t(display.title) }}</span>
        <strong>{{ display.value }}</strong>
      </div>
      <div class="proof-origin"><span>{{ chains[e.proof.chain].name }}</span>
        <When :at="e.proof.time" /><span>{{ e.proof.source }}</span>
        <strong v-if="archive">{{ $t('Preuve archivée avec la simulation') }}</strong>
      </div>
      <div class="evidence-route">
        <button
          v-for="(n, i) in [e.from, e.to] as const"
          :key="i"
          @click="onNode(n)"
          :disabled="!!archive"
          :aria-label="
            $t('Ouvrir la fiche ') + (i ? $t('de destination') : $t('d’origine')) + ' · ' + n.value
          "
        >
          <NodeMark :node="n" />
          <span>
            <small>
              {{
                (display.vote
                  ? [$t('Votant'), $t('Candidat représentant')]
                  : e.kind === 'approval'
                    ? [$t('Titulaire'), $t('Délégataire')]
                    : e.kind === 'call'
                      ? [$t('Origine de l’appel'), $t('Cible de l’appel')]
                      : [$t('Origine'), 'Destination'])[i]
              }}
              · {{ $t(nodeType(n)) }} · {{ chains[n.chain].symbol }}
            </small>
            <b v-if="n.label">{{ n.label }}</b>
            <code>{{ n.value }}</code>
          </span>
          <Icon v-if="!archive" name="right" :size="14" />
        </button>
      </div>
      <div v-if="display.vote" class="proof-vote">
        <small>{{ $t('Montant transféré') }}</small>
        <strong>{{ $t('Aucun transfert de TRX ou de jeton associé à ce vote.') }}</strong>
      </div>
      <h3 :id="prefix + '-details'" tabindex="-1" class="record-heading">{{ $t('Détails de la transaction') }}</h3>
      <p v-if="sources.length" class="layer-memberships">{{ $t('Nœuds principaux à l’origine de la découverte') }} · {{ sources.join(' · ') }}</p>
      <dl class="detail-list">
        <div v-for="[label, value] in fields" :key="label">
          <dt>{{ $t(label) }}</dt>
          <dd>{{ value }}</dd>
        </div>
      </dl>
      <div v-if="e.counterpart" class="notice">
        {{ $t('Réception sur') }} {{ chains[e.counterpart.chain].name }}
        <p class="mono wrap">{{ e.counterpart.tx }}</p>
        <a
          v-if="!archiveRead && !run.example"
          :href="chains[e.counterpart.chain].explorer + encodeURIComponent(e.counterpart.tx)"
          target="_blank"
          rel="noreferrer"
        >
          {{ $t('Ouvrir la transaction de réception') }}
        </a>
      </div>
      <h3 :id="prefix + '-receipts'" tabindex="-1" class="record-heading">{{ $t('Reçus') }}</h3>
      <Receipt v-for="(receipt, i) in (e.counterpart ? [e.proof, e.counterpart] : [e.proof])" :key="i"
        :editable="!e.pointIds || e.pointIds.includes(run.id)" :read-base="readBase" :revision="run.revision"
        :event="e.id" :example="run.example" :id="run.id" :e="receipt" :sim="archive" />
      <details @toggle="(event) => rawOpen = (event.currentTarget as HTMLDetailsElement).open">
        <summary>{{ $t('Données de la preuve') }}</summary>
        <pre v-if="rawOpen">{{ JSON.stringify({ origine: e.proof, réception: e.counterpart }, null, 2) }}</pre>
      </details>
      <h3 :id="prefix + '-actions'" tabindex="-1" class="record-heading">{{ $t('Actions d’enquête') }}</h3>
      <div class="evidence-comparison">
        <button v-if="!archive && departure" type="button" class="secondary small-button" @click="onReplayFrom(departure)">
          <Icon name="play" :size="14" />{{ $t(e.kind === 'bridge' ? 'Rejouer depuis le départ du pont' : 'Rejouer depuis cette transaction') }}
        </button>
        <small v-else-if="!archive && !arrival">{{ $t('Horodatage inconnu pour cette transaction.') }}</small>
        <button v-if="!archive && arrival" type="button" class="secondary small-button" @click="onReplayFrom(arrival)">
          <Icon name="play" :size="14" />{{ $t('Rejouer depuis la réception') }} · {{ chains[arrival.chain].name }}
        </button>
        <button
          v-if="onSimulate && eligibleSeed(e)"
          class="primary primary-button"
          @click="onSimulate(e, 'backward', archive)"
        >
          <Icon name="split" :size="15" />
          {{ $t('Rechercher ce qui a financé') }} {{ e.from.label || short(e.from.value) }}
        </button>
        <button
          v-if="onSimulate && eligibleSeed(e)"
          class="secondary small-button"
          @click="onSimulate(e, 'forward', archive)"
        >
          <Icon name="route" :size="15" />{{ $t('Suivre les fonds reçus par') }} {{ e.to.label || short(e.to.value) }}
        </button>
        <button
          v-if="!archive"
          type="button"
          class="secondary small-button"
          @click="onCompare(e.from.id, e.to.id)"
        >
          {{
            [e.from, e.to].every((n) => n.type === 'address' || n.type === 'contract')
              ? $t('Comparer les deux adresses')
              : $t('Comparer les deux points')
          }}
        </button>
      </div>
      <footer>
        <button
          class="secondary small-button"
          @click="saveLocal('preuve-' + e.proof.tx + '.json', e)"
        >
          {{ $t('Exporter la preuve') }}
        </button>

        <a
          v-if="!archiveRead && !run.example"
          target="_blank"
          rel="noreferrer"
          class="secondary small-button"
          :href="chains[e.proof.chain].explorer + encodeURIComponent(e.proof.tx)"
        >
          {{ $t('Explorateur') }}
          <Icon name="external" :size="14" />
        </a>
        <button v-if="!archive" class="primary primary-button" @click="timeline(e)">
          {{ $t('Suivre la chronologie') }}
          <Icon name="arrow" :size="15" />
        </button>
      </footer>
    </template>
  </section>
</template>
