<script setup lang="ts">
import { computed, onMounted, shallowRef } from 'vue';
import Icon from '../ui/Icon.vue';
import { regionalLocale } from '../locales/messages.ts';
import { nodeLabel, displayAmount } from '../locales/format.ts';
import type { Layout } from './layout.ts';
import { chains, kindNames, short } from '../../../../packages/core/model.ts';
import type { useFlowReplay } from './use-flow-replay.ts';
import { momentTypes, upperBound } from './replay-index.ts';
const { replay, updated, layout, example } = defineProps<{
  replay: ReturnType<typeof useFlowReplay>;
  updated: boolean;
  layout: Layout;
  example: boolean;
}>();
const title = shallowRef<HTMLElement>();
const emit = defineEmits<{ exit: [] }>();
onMounted(() => title.value?.focus());
const utc = (t: number) =>
  new Date(t).toLocaleString(regionalLocale(), {
    timeZone: 'UTC',
    fractionalSecondDigits: 3,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
const label = computed(() => {
  const i = replay.index;
  if (!i || !replay.count) return '';
  const type = momentTypes[i.types[replay.count - 1]];
  return type === 'arrival'
    ? 'Réception du pont'
    : type === 'bridge'
      ? 'Départ du pont'
      : type === 'deployment'
        ? 'Création de contrat'
        : type === 'creation'
          ? 'Création de compte attestée'
          : kindNames[type];
});
function endpoint(node: number) {
  const v = layout.nodes[node]?.data;
  return v ? nodeLabel(v, example) || short(v.value) : '';
}
const amount = computed(() => {
  const d = replay.detail;
  return d?.amount !== undefined && d.symbol
    ? displayAmount(d.amount, { id: '', symbol: d.symbol, decimals: d.decimals ?? null })
    : '';
});
const clockScale = computed(() => {
  const seconds = (replay.index?.rate ?? 1) * replay.speed;
  const [unit, ratio] =
    seconds >= 86400
      ? (['day', 86400] as const)
      : seconds >= 3600
        ? (['hour', 3600] as const)
        : seconds >= 60
          ? (['minute', 60] as const)
          : (['second', 1] as const);
  return new Intl.NumberFormat(regionalLocale(), {
    style: 'unit',
    unit,
    unitDisplay: 'short',
    maximumFractionDigits: 2,
  }).format(seconds / ratio);
});
const gap = computed(() => {
  const i = replay.index;
  if (!i || !replay.compact) return 0;
  const j = upperBound(i.times, replay.at),
    span = (i.times[j] ?? i.to) - (i.times[j - 1] ?? i.from);
  return span > i.rate * 1500 ? Math.ceil(span / 1000) : 0;
});
</script>

<template>
  <div class="flow-player">
    <div class="flow-playhead">
      <strong ref="title" tabindex="-1">{{ $t('Relecture') }}</strong>
      <button class="flow-player-exit" type="button" @click="emit('exit')">
        {{ $t('Quitter la relecture') }}
      </button>
    </div>
    <div v-if="replay.origin" class="replay-origin" :title="replay.origin.tx">
      <Icon name="target" :size="13" />
      <span>{{ $t('Départ') }} · {{ chains[replay.origin.chain].name }} · <code>{{ short(replay.origin.tx) }}</code><template v-if="replay.origin.evidence"> · {{ replay.origin.evidence.position }}</template></span>
      <button type="button" class="flow-player-exit" :disabled="!replay.index || replay.count <= 1" @click="replay.index && replay.seek(replay.index.from)">{{ $t('Revenir au départ') }}</button>
    </div>
    <small v-if="replay.collectionPaused" role="status">{{
      $t('Collecte suspendue jusqu’à la fin de la relecture.')
    }}</small>
    <small v-if="replay.phase === 'loading'" role="status">{{
      $t('Préparation de la chronologie…')
    }}</small>
    <template v-else-if="replay.index?.times.length">
      <output class="flow-clock">{{ utc(replay.at) }} UTC</output>
      <input
        class="play-scrub"
        type="range"
        :aria-label="$t('Position dans la relecture')"
        :aria-valuetext="utc(replay.at) + ' UTC'"
        :min="replay.index.from"
        :max="replay.index.to"
        :value="replay.at"
        @input="replay.seek(($event.target as HTMLInputElement).valueAsNumber)"
      />
      <div class="flow-transport">
        <button
          type="button"
          :aria-label="$t('Mouvement précédent')"
          :disabled="replay.count <= (replay.origin ? 1 : 0)"
          @click="replay.step(-1)"
        >
          <Icon name="previous" :size="14" />
        </button>
        <button
          type="button"
          class="flow-primary"
          :aria-label="$t(replay.playing ? 'Mettre en pause' : 'Lire la chronologie')"
          @click="replay.play()"
        >
          <Icon :name="replay.playing ? 'pause' : 'play'" :size="15" />
        </button>
        <button
          type="button"
          :aria-label="$t('Mouvement suivant')"
          :disabled="replay.count >= replay.index.times.length"
          @click="replay.step(1)"
        >
          <Icon name="next" :size="14" />
        </button>
        <select :aria-label="$t('Rythme de lecture')" v-model="replay.compact">
          <option :value="false">{{ $t('Proportionnel') }}</option>
          <option :value="true">{{ $t('Compact') }}</option>
        </select>
        <select :aria-label="$t('Vitesse de lecture')" v-model="replay.speed">
          <option v-for="s in [0.25, 0.5, 1, 2, 4, 8]" :key="s" :value="s">×{{ s }}</option>
        </select>
      </div>
      <small>{{ $t('1 s de lecture') }} ≈ {{ clockScale }}</small>
      <div v-if="replay.count" class="moment-route">
        <span>{{ endpoint(replay.index.senders[replay.count - 1]) }}</span
        ><Icon name="arrow" :size="14" />
        <span>{{ endpoint(replay.index.recipients[replay.count - 1]) }}</span>
        <small v-if="replay.detail" :title="replay.detail.tx"
          >{{ chains[replay.detail.chain].name
          }}<template v-if="amount"> · {{ amount }}</template></small
        >
      </div>
      <div class="moment-proof">
        <span
          >{{ replay.count.toLocaleString($region()) }} /
          {{ replay.index.times.length.toLocaleString($region()) }} · {{ $t('mouvements') }}</span
        >
        <button v-if="label" type="button" @click="replay.proof()" :title="$t('Ouvrir la preuve')">
          {{ $t(label) }} <Icon name="file" :size="13" />
        </button>
      </div>
      <small
        v-if="
          replay.count &&
          (replay.index.times[replay.count - 1] === replay.index.times[replay.count] ||
            replay.index.times[replay.count - 1] === replay.index.times[replay.count - 2])
        "
        >{{ $t('Plusieurs mouvements au même horodatage.') }}</small
      >
      <small v-if="gap"
        >{{ $t('Intervalle raccourci') }} · {{ gap.toLocaleString($region()) }} s</small
      >
    </template>
    <small v-else>{{ $t('Aucun mouvement daté dans cette vue.') }}</small>
    <small v-if="updated">{{
      $t('Le dossier a évolué. Relancez la relecture pour intégrer les nouvelles preuves.')
    }}</small>
  </div>
</template>
