<script setup lang="ts">
import { computed } from 'vue';
import { allChains, chains, kindNames, short, type Run } from '../../../../packages/core/model.ts';
import { number } from '../api.ts';
const { run } = defineProps<{ run: Run; branchRefresh?: boolean }>();
const emit = defineEmits<{ edit: [] }>();
const relationKinds = computed(() => run.options.kinds.map(kind => kindNames[kind]));
</script>
<template>
  <section class="cv-section">
    <h3>{{ $t('Périmètre historique') }}</h3>
    <dl class="cv-facts">
      <div>
        <dt>{{ $t('Sens de collecte') }}</dt>
        <dd>
          {{
            $t(
              ({ both: 'Entrant et sortant', in: 'Entrant', out: 'Sortant' } as const)[
                run.options.direction
              ],
            )
          }}
        </dd>
      </div>
      <div>
        <dt>{{ $t('Du') }}</dt>
        <dd>
          {{
            run.options.after == null
              ? $t('Sans limite')
              : new Date(run.options.after).toLocaleDateString($region())
          }}
        </dd>
      </div>
      <div>
        <dt>{{ $t('Au') }}</dt>
        <dd>
          {{
            run.options.before == null
              ? $t('Sans limite')
              : new Date(run.options.before).toLocaleDateString($region())
          }}
        </dd>
      </div>
      <div>
        <dt>{{ $t('Actifs à suivre') }}</dt>
        <dd>{{ run.options.assets.join(', ') || $t('Tous les actifs') }}</dd>
      </div>
      <div>
        <dt>{{ $t('Relations à explorer') }}</dt>
        <dd>{{ relationKinds.map(kind => $t(kind)).join(', ') }}</dd>
      </div>
      <div v-for="(v, k) in run.options.minAmounts" :key="k">
        <dt>{{ k }}</dt>
        <dd>{{ v }} {{ $t('unités minimales') }}</dd>
      </div>
    </dl>
    <button v-if="!run.example" class="cv-link" @click="emit('edit')">
      {{ $t(run.role==='primary' ? 'Modifier le périmètre de collecte' : run.project ? 'Créer un point avec un autre périmètre' : 'Créer un dossier avec un autre périmètre') }}
    </button>
  </section>
  <section class="cv-section">
    <h3>{{ $t('Blocs de référence') }}</h3>
    <p v-if="branchRefresh" class="cv-muted">{{ $t('Après une réexploration ciblée, seules les branches relues ont été vérifiées au nouveau bloc.') }}</p>
    <div v-for="c in allChains.filter((c) => run.anchors[c])" :key="c" class="cv-row">
      <div>
        <strong>{{ chains[c].name }}</strong
        ><small>{{ $t('Bloc') }} {{ number(run.anchors[c]!.height) }}</small
        ><code :title="run.anchors[c]!.hash">{{ short(run.anchors[c]!.hash) }}</code>
      </div>
    </div>
    <p v-if="!Object.keys(run.anchors).length" class="cv-muted">
      {{ $t('Aucun bloc de référence enregistré.') }}
    </p>
    <a
      v-if="run.root.chain === 'tron' && run.root.type !== 'transaction'"
      class="cv-link"
      :href="'https://tronscan.org/#/address/' + encodeURIComponent(run.root.value)"
      target="_blank"
      rel="noreferrer"
      >{{ $t('Voir l’identifiant du point sur TRONSCAN ↗') }}</a
    >
  </section>
</template>
