<script setup lang="ts">
import { shallowRef } from 'vue';
import { allChains, chains } from '../../../../packages/core/model.ts';
import Modal from '../ui/Modal.vue';
import { clearFilters } from './journal-filters.ts';
const { value, onApply, close } = defineProps<{
  value: typeof clearFilters;
  onApply: (v: typeof clearFilters) => void;
  close: () => void;
}>();

const filters = shallowRef({ ...value });
const update = (key: keyof typeof clearFilters, v: string) =>
  (filters.value = { ...filters.value, [key]: v });
</script>

<template>
  <Modal :title="$t('Filtrer le journal')" :close="close">
    <form
      @submit="
        (e) => {
          e.preventDefault();
          onApply(filters);
        }
      "
    >
      <label>
        {{ $t('Adresse ou transaction') }}
        <input
          :value="filters.search"
          @input="(e) => update('search', (e.target as HTMLInputElement).value.trim())"
          :placeholder="$t('Identifiant complet ou partiel')"
        />
      </label>
      <label>
        {{ $t('Réseau d’origine') }}
        <select
          :value="filters.chain"
          @change="(e) => update('chain', (e.target as HTMLSelectElement).value)"
        >
          <option value="">{{ $t('Tous les réseaux') }}</option>
          <option v-for="c in allChains" :key="c" :value="c">
            {{ chains[c].name }}
          </option>
        </select>
      </label>
      <label>
        {{ $t('Identifiant de l’actif') }}
        <input
          :value="filters.asset"
          @input="(e) => update('asset', (e.target as HTMLInputElement).value.trim())"
          :placeholder="$t('p. ex. btc:native')"
        />
      </label>
      <div class="form-grid">
        <label>
          {{ $t('Du') }}
          <input
            type="date"
            :value="filters.from"
            :max="filters.to || undefined"
            @input="(e) => update('from', (e.target as HTMLInputElement).value)"
          />
        </label>
        <label>
          {{ $t('Au') }}
          <input
            type="date"
            :value="filters.to"
            :min="filters.from || undefined"
            @input="(e) => update('to', (e.target as HTMLInputElement).value)"
          />
        </label>
      </div>
      <footer>
        <button type="button" class="secondary small-button" @click="filters = { ...clearFilters }">
          {{ $t('Réinitialiser') }}
        </button>
        <button class="primary primary-button">{{ $t('Appliquer') }}</button>
      </footer>
    </form>
  </Modal>
</template>
