<script setup lang="ts">
import { displayAmount } from '../locales/format.ts';
import { computed, watch } from 'vue';
import { type GraphNode } from '../../../../packages/core/model.ts';
import {
  coverageState,
  holdingKinds,
  profilePageSize,
} from '../../../../packages/core/account-profile.ts';
import { useAccountSection } from './use-account-section.ts';
import ProfileReading from './ProfileReading.vue';
import Pagination from '../ui/Pagination.vue';
import Icon from '../ui/Icon.vue';
const { node, base, writeBase, offline, copy, search, offset, change, preview } = defineProps<{
  node: GraphNode;
  base: string;
  writeBase?: string;
  offline: boolean;
  copy: (s: string) => void;
  search: string;
  offset: number;
  change: (term: string, page: number) => void;
  preview: boolean;
}>();
const emit = defineEmits<{ open: [] }>();
const { data, loading, error, refresh } = useAccountSection(
  'assets',
  () => base,
  () => node.id,
  () => offline,
  () => preview ? '' : search,
  () => preview ? 0 : offset,
  () => writeBase ?? base,
);
watch(data, (value) => {
  if (!preview && value?.snapshot && offset > 0 && offset >= value.total)
    change(search, Math.max(0, Math.ceil(value.total / profilePageSize) - 1) * profilePageSize);
});
const emptyMessage = computed(() => {
  const coverage = coverageState(data.value?.snapshot?.coverage ?? []);
  if (coverage === 'unavailable')
    return 'Les sources sont indisponibles. Le solde de cette adresse reste inconnu.';
  if (!preview && search) return 'Aucun actif ne correspond à la recherche.';
  return coverage === 'partial'
    ? 'Aucun avoir identifié dans la partie couverte.'
    : 'Aucun avoir trouvé parmi les actifs couverts par ces sources.';
});
function filter(e: Event) {
  change((e.target as HTMLInputElement).value, 0);
}
</script>
<template>
  <section class="profile-section held-assets" :class="{ 'holdings-preview': preview }" :aria-label="$t('Actifs détenus')">
    <div class="section-title">
      <h4>{{ $t('Actifs détenus') }}</h4>
      <button v-if="preview && data?.total" type="button" class="profile-link" @click="emit('open')">
        {{ $t('Voir tout') }} ({{ data.total.toLocaleString($region()) }}) <Icon name="right" :size="12" />
      </button>
    </div>
    <ProfileReading
      :data="data"
      :error="error"
      :loading="loading"
      :offline="offline"
      :solana="node.chain === 'sol'"
      :refresh="refresh"
      assets
    />
    <template v-if="data?.snapshot">
      <label v-if="!preview" class="holding-filter">
        <span>{{ $t('Rechercher un actif') }}</span>
        <input
          type="search"
          :value="search"
          :placeholder="$t('Nom, symbole ou identifiant')"
          @input="filter"
        />
      </label>
      <ul class="holding-list">
        <li v-for="h in preview ? data.items.slice(0, 3) : data.items" :key="JSON.stringify([h.category, h.id, h.tokenId])">
          <div class="holding-line">
            <b>{{ h.name || h.symbol }}</b>
            <strong>{{ displayAmount(h.amount, { ...h, tokenId: undefined }) }}</strong>
          </div>
          <small>{{ $t(holdingKinds[h.category]) }}<template v-if="h.standard"> · {{ $t(h.standard) }}</template><template v-if="preview && h.tokenId != null"> #{{ h.tokenId }}</template></small>
          <details v-if="!preview && (h.category === 'token' || h.category === 'nft')" class="holding-id">
            <summary>
              {{ h.tokenId != null ? $t('Identifiant NFT #') + h.tokenId : $t('Identifiant du jeton') }}
            </summary>
            <div class="profile-id">
              <code>{{ h.id.slice(h.id.indexOf(':') + 1) }}</code>
              <button
                :aria-label="$t('Copier l’identifiant du jeton')"
                @click="copy(h.id.slice(h.id.indexOf(':') + 1))"
              >
                <Icon name="copy" :size="14" />
              </button>
            </div>
            <button v-if="h.tokenId != null" class="profile-link" @click="copy(h.tokenId)">
              {{ $t('Copier le numéro du NFT') }}
            </button>
          </details>
          <small v-if="!preview" class="holding-source">{{ h.source === 'Exemple synthétique local' ? $t(h.source) : h.source }}</small>
        </li>
      </ul>
      <p v-if="!data.total && !loading" class="profile-empty">{{ $t(emptyMessage) }}</p>
      <Pagination
        v-if="!preview"
        compact
        :offset="offset"
        :size="profilePageSize"
        :total="data.total"
        :onChange="(n) => change(search, n)"
      />
    </template>
  </section>
</template>
