<script setup lang="ts">
import { regionalLocale, translate } from '../locales/messages.ts';
import { computed } from 'vue';
import { chains, short } from '../../../../packages/core/model.ts';
import {
  taskNames,
  type ActiveSubject,
  type CollectionActivity,
  type Operations,
} from '../../../../packages/core/supervision.ts';
import { enrichmentStatus } from '../../../../packages/core/simulation.ts';
import { number } from '../api.ts';
import Icon from '../ui/Icon.vue';
import Pagination from '../ui/Pagination.vue';
const { activity, state, offset, onPage, onLocate } = defineProps<{
  activity?: CollectionActivity;
  state?: Operations;
  offset: number;
  onPage: (offset: number) => void;
  onLocate: (id: string) => void;
}>();
const active = computed(() => activity?.nodes ?? []);
const start = computed(() =>
  Math.min(offset, Math.max(0, Math.ceil(active.value.length / 15) - 1) * 15),
);
const time = (stamp: number) => new Date(stamp).toLocaleTimeString(regionalLocale());
const describeTasks = (node: ActiveSubject) =>
  node.tasks
    .map((t) => translate(taskNames[t.task] || t.task) + (t.count > 1 ? ' × ' + number(t.count) : ''))
    .join(' · ');
</script>
<template>
  <section class="cv-section">
    <h3>
      {{ $t('Nœuds en cours') }} <span>{{ activity ? number(active.length) : '—' }}</span>
    </h3>
    <p v-if="!activity" class="cv-muted">{{ $t('Connexion au suivi en direct…') }}</p>
    <p v-else-if="!active.length" class="cv-muted">{{ $t('Aucun nœud en cours d’exploration.') }}</p>
    <div v-for="n in active.slice(start, start + 15)" :key="n.id" class="cv-row">
      <i class="signal-dot" />
      <div>
        <strong>{{ n.label || short(n.value) }}</strong
        ><small>{{ chains[n.chain].symbol }} · {{ describeTasks(n) }}</small>
      </div>
      <button
        class="cv-link"
        :aria-label="$t('Localiser sur la carte ') + n.value"
        @click="onLocate(n.id)"
      >
        <Icon name="focus" :size="15" /> {{ $t('Localiser') }}
      </button>
    </div>
    <Pagination compact :offset="start" :size="15" :total="active.length" :onChange="onPage" />
    <p v-if="activity?.verifying" class="cv-muted">
      {{ $t('Vérification des blocs de référence du dossier en cours.') }}
    </p>
  </section>
  <template v-if="state">
    <section class="cv-section">
      <h3>{{ $t('File de collecte') }}</h3>
      <dl class="cv-facts">
        <div>
          <dt>{{ $t('Travaux prêts') }}</dt>
          <dd>{{ number(state.ready) }}</dd>
        </div>
        <div>
          <dt>{{ $t('Travaux différés') }}</dt>
          <dd>{{ number(state.waiting) }}</dd>
        </div>
      </dl>
      <div v-for="p in state.priorities" :key="p.node" class="cv-row">
        <Icon name="route" :size="16" />
        <div>
          <strong>{{ $t('Branche prioritaire') }}</strong
          ><small
            >{{ short(p.node.split(':').at(-1)!) }} · {{ number(p.count) }} {{ $t('travaux restants') }}</small
          >
        </div>
        <button class="cv-link" @click="onLocate(p.node)">{{ $t('Localiser') }}</button>
      </div>
      <div v-if="state.branch" class="cv-row">
        <div>
          <strong>{{ $t('Réparation ciblée') }}</strong><small>{{ short(state.branch) }}</small>
        </div>
        <button class="cv-link" @click="onLocate(state.branch)">{{ $t('Localiser') }}</button>
      </div>
      <div v-for="w in state.waits" :key="w.chain + '/' + w.provider" class="cv-row">
        <Icon name="time" :size="15" />
        <div>
          <strong>{{ chains[w.chain]?.name }} · {{ w.provider || $t('Fournisseur') }}</strong
          ><small>{{ number(w.n) }} {{ $t('en attente · prochaine tentative à') }} {{ time(w.wake) }}</small>
        </div>
      </div>
    </section>
    <section v-if="state.enrichments?.length" class="cv-section">
      <h3>{{ $t('Collectes ciblées de provenance') }}</h3>
      <div v-for="t in state.enrichments" :key="t.sim+t.event" class="cv-row">
        <div><strong>{{ t.node.label || short(t.node.value) }} · {{ $t(enrichmentStatus[t.state]) }}</strong>
          <small>{{ number(t.scanned) }} {{ $t('reçus examinés ·') }} {{ number(t.added) }} {{ $t('nouvelles relations') }}</small>
          <small v-if="t.message">{{ $message(t.message) }}</small></div>
      </div>
    </section>
    <section class="cv-section">
      <h3>Services</h3>
      <div
        v-for="[key, label] in [
          ['collector', 'Collecteur'],
          ['simulation', 'Simulateur'],
        ]"
        :key="key"
        class="cv-row"
      >
        <div>
          <strong>{{ $t(label) }}</strong
          ><small v-if="key === 'simulation'"
            >{{ number(state.simulation.active) }} {{ $t('travaux en cours ·') }}
            {{ number(state.simulation.pending - state.simulation.active) }} {{ $t('en file pour ce dossier') }}</small
          >
          <small v-for="s in state.services.filter((s) => s.service === key)" :key="s.service"
            >{{
              s.workers
                ? number(s.workers) +
                  $t(' processus · capacité globale de ') +
                  number(s.capacity) +
                  $t(' travaux')
                : $t('Aucun processus disponible')
            }}
            {{ $t('· dernier signal à') }} {{ time(s.seen) }}</small
          >
          <small v-if="!state.services.some((s) => s.service === key)"
            >{{ $t('En attente d’un premier signal') }}</small
          >
        </div>
      </div>
    </section>
  </template>
</template>
