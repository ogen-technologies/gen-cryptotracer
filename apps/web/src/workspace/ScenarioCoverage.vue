<script setup lang="ts">
import { translate } from '../locales/messages.ts';
import { automaticReasons } from '../../../../packages/core/simulation.ts';
import { computed } from 'vue';
import { allChains, chains, kindNames, statusNames } from '../../../../packages/core/model.ts';
import type { Simulation } from '../../../../packages/core/simulation.ts';
import { number } from '../api.ts';
import { formatTime } from '../inspection/identity.ts';

const props = defineProps<{ simulation: Simulation; onProof?: (id: string) => void }>();
const scope = computed(() => {
  const o = props.simulation.coverage.options;
  return [
    ['Sens', translate({ both: 'Entrées et sorties', in: 'Entrées', out: 'Sorties' }[o.direction])],
    ['Relations', o.kinds.map((k) => translate(kindNames[k])).join(', ')],
    ['Actifs filtrés', o.assets.join(', ')],
    [
      'Seuils en unités minimales',
      Object.entries(o.minAmounts)
        .map(([k, v]) => k + ' ≥ ' + v)
        .join(', '),
    ],
    ['Adresses d’arrêt', o.stops.join(', ')],
    ['Du', o.after != null ? formatTime.format(o.after) + ' UTC' : ''],
    ['Au', o.before != null ? formatTime.format(o.before) + ' UTC' : ''],
    ['Profondeur maximale', o.maxDepth],
    ['Nœuds maximum', o.maxNodes],
    ['Relations maximum', o.maxEvents],
    ['Durée maximale', o.maxSeconds != null ? number(o.maxSeconds) + ' s' : ''],
  ].filter(([, v]) => v != null && v !== '');
});
const references = computed(() =>
  allChains.flatMap((c) => {
    const anchor = props.simulation.coverage.anchors[c];
    return anchor ? [{ chain: c, anchor }] : [];
  }),
);
</script>
<template>
  <div class="sim-evidence-view">
    <section>
      <h3>{{ $t('Preuves du calcul') }}</h3>
      <div v-if="simulation.coverage.automatic">
        <h4>{{ $t(automaticReasons[simulation.coverage.automatic.reason]) }}</h4>
        <p>{{ $t('Reconstitution locale sur un périmètre ciblé. D’autres mouvements peuvent expliquer les mêmes montants.') }}</p>
        <p v-if="simulation.coverage.automatic.limited">{{ $t('Une limite de capture ou un reçu manquant réduit la couverture.') }}</p>
        <details><summary>{{ $t('Preuves du signal') }}</summary>
          <button v-for="proof in simulation.coverage.automatic.proofs" :key="proof" class="profile-link" @click="onProof?.(proof)">{{ proof }}</button>
        </details>
      </div>
      <dl class="sim-facts">
        <div v-if="simulation.coverage.capturedEvents!==undefined"><dt>{{ $t('Mouvements dans la capture') }}</dt><dd>{{ number(simulation.coverage.capturedEvents) }}</dd></div>
        <div v-if="simulation.coverage.capturedReceipts!==undefined"><dt>{{ $t('Reçus dans la capture') }}</dt><dd>{{ number(simulation.coverage.capturedReceipts) }}</dd></div>
        <div>
          <dt>{{ $t('Version du dossier') }}</dt>
          <dd>{{ number(simulation.revision) }}</dd>
        </div>
        <div v-if="simulation.coverage.derivedFrom !== undefined">
          <dt>{{ $t('Version d’origine') }}</dt>
          <dd>v{{ number(simulation.coverage.derivedFrom) }} {{ $t('· collecte ciblée') }}</dd>
        </div>
        <div>
          <dt>{{ $t('Collecte à la capture') }}</dt>
          <dd>{{ $t(statusNames[simulation.coverage.status]) }}</dd>
        </div>
        <div>
          <dt>{{ $t('Relations enregistrées') }}</dt>
          <dd>{{ number(simulation.coverage.events) }}</dd>
        </div>
        <div>
          <dt>{{ $t('Travaux de collecte en attente') }}</dt>
          <dd>{{ number(simulation.coverage.pending) }}</dd>
        </div>
        <div>
          <dt>{{ $t('Lacunes de collecte') }}</dt>
          <dd>{{ number(simulation.coverage.gaps) }}</dd>
        </div>
      </dl>
      <details>
        <summary>{{ $t('Périmètre de la collecte') }}</summary>
        <dl class="sim-facts">
        <div v-if="simulation.coverage.capturedEvents!==undefined"><dt>{{ $t('Mouvements dans la capture') }}</dt><dd>{{ number(simulation.coverage.capturedEvents) }}</dd></div>
        <div v-if="simulation.coverage.capturedReceipts!==undefined"><dt>{{ $t('Reçus dans la capture') }}</dt><dd>{{ number(simulation.coverage.capturedReceipts) }}</dd></div>
          <div v-for="[label, value] in scope" :key="String(label)">
            <dt>{{ $t(String(label)) }}</dt>
            <dd>{{ value }}</dd>
          </div>
        </dl>
      </details>
      <details v-if="references.length">
        <summary>{{ $t('Blocs de référence (') }}{{ number(references.length) }})</summary>
        <dl class="sim-facts">
        <div v-if="simulation.coverage.capturedEvents!==undefined"><dt>{{ $t('Mouvements dans la capture') }}</dt><dd>{{ number(simulation.coverage.capturedEvents) }}</dd></div>
        <div v-if="simulation.coverage.capturedReceipts!==undefined"><dt>{{ $t('Reçus dans la capture') }}</dt><dd>{{ number(simulation.coverage.capturedReceipts) }}</dd></div>
          <div v-for="r in references" :key="r.chain">
            <dt>{{ chains[r.chain].name }}</dt>
            <dd>
              <strong>{{ $t('Bloc') }} {{ number(r.anchor.height) }}</strong
              ><code>{{ r.anchor.hash }}</code>
            </dd>
          </div>
        </dl>
      </details>
    </section>
    <section>
      <h3>{{ $t('Lecture des résultats') }}</h3>
      <p v-if="simulation.direction === 'backward'">
        {{ $t('L’analyse part du montant net reçu et remonte les crédits compatibles. Les sources indiquent les adresses contributrices au niveau atteint dans cette hypothèse.') }}
      </p>
      <p v-else-if="simulation.model >= 2">
        {{ $t('Chaque hypothèse suit les mouvements compatibles jusqu’aux dernières preuves de cette version. Une branche peut conserver un reliquat ou financer plusieurs sorties.') }}
      </p>
      <p v-else>
        {{ $t('Ce calcul historique s’arrête à la première répartition complète de chaque hypothèse.') }}
      </p>
      <p>
        {{ $t('Les montants des transactions sont observés sur la chaîne. Leur attribution au transfert de départ reste une hypothèse lorsque plusieurs fonds se mélangent.') }}
      </p>
      <p v-if="simulation.model >= 2">
        {{ $t('Chaque parcours présente une répartition compatible. Les crédits qui financent un même mouvement peuvent admettre plusieurs attributions.') }}
      </p>
      <h4 v-if="simulation.issues.length">{{ $t('Limites relevées') }}</h4>
      <ul v-if="simulation.issues.length">
        <li v-for="issue in simulation.issues" :key="issue">{{ $message(issue) }}</li>
      </ul>
    </section>
  </div>
</template>
