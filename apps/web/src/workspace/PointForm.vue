<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { caseNameLimit, defaults, type Options } from '../../../../packages/core/model.ts';
import { resolveInput, type Candidate } from '../../../../packages/core/input.ts';
import Icon from '../ui/Icon.vue';
import Modal from '../ui/Modal.vue';

defineProps<{ projectPoint: boolean; busy: boolean }>();
const emit = defineEmits<{ close: []; configure: []; submit: [choices: Candidate[]]; example: [] }>();
const input = defineModel<string>('input', { required: true });
const name = defineModel<string>('name', { required: true });
const settings = defineModel<Options>('settings', { required: true });
const error = defineModel<string>('error', { required: true });
const depth = defineModel<number>('depth', { required: true });
const searchField = shallowRef<HTMLInputElement>();
const limitsLabel = computed(() => {
  const { explorationMode, ...filters } = settings.value;
  const { explorationMode: _, ...initial } = defaults;
  if (JSON.stringify(filters) !== JSON.stringify(initial)) return 'Paramètres personnalisés';
  return explorationMode === 'manual' ? 'Filtres, durée et volume' : 'Sans plafond de collecte';
});

function prefill() {
  error.value = '';
  input.value = 'f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16';
  depth.value = 1;
  emit('example');
  searchField.value?.focus();
}

function submit() {
  const found = resolveInput(input.value);
  error.value = '';
  if (!found.length) {
    error.value = 'Saisir une adresse publique, une clé publique convertible ou un identifiant de transaction valide.';
    searchField.value?.focus();
    return;
  }
  emit('submit', found);
}
</script>

<template>
  <Modal :title="$t(projectPoint ? 'Ajouter un nœud principal' : 'Nouveau traçage')" :close="() => emit('close')">
    <form class="launch-form point-form" @submit.prevent="submit">
      <label>
        {{ $t('Identifiant public à tracer') }}
        <input
          autofocus
          ref="searchField"
          :placeholder="$t('Adresse, clé publique ou transaction')"
          v-model="input"
          autocomplete="off"
          aria-describedby="point-privacy"
          autocapitalize="none"
          :spellcheck="false"
        />
      </label>
      <p id="point-privacy" class="muted">
        {{ $t('Les sources reçoivent les identifiants publics. Ne saisissez jamais de clé privée ni de phrase de récupération.') }}
      </p>
      <button v-if="!input.trim()" class="point-example" type="button" @click="prefill">
        <Icon name="plus" :size="16" />{{ $t('Utiliser l’exemple Bitcoin') }}
      </button>
      <label v-if="projectPoint">
        {{ $t('Nom du nœud principal') }}
        <input v-model="name" :maxlength="caseNameLimit" :placeholder="$t('Facultatif')" />
      </label>
      <label
        >{{ $t('Mode d’exploration') }}
        <select
          :value="settings.explorationMode ?? 'auto'"
          @change="
            settings = {
              ...settings,
              explorationMode: ($event.target as HTMLSelectElement).value as 'auto' | 'manual',
            }
          "
        >
          <option value="auto">{{ $t('Automatique') }}</option>
          <option value="manual">{{ $t('Manuel') }}</option>
        </select>
      </label>
      <p v-if="settings.explorationMode !== 'manual'" class="muted">
        {{ $t('Le collecteur suit les nouvelles branches jusqu’aux limites choisies. Par défaut, la profondeur est illimitée.') }}
      </p>
      <fieldset v-else class="initial-scope">
        <legend>{{ $t('Collecte initiale') }}</legend>
        <label
          ><input type="radio" name="initial" :checked="depth > 0" @change="depth = 1" />
          {{ $t('Explorer depuis cet identifiant') }}</label
        >
        <label
          ><input type="radio" name="initial" :checked="depth === 0" @change="depth = 0" />
          {{ $t('Ajouter seulement') }}</label
        >
        <p v-if="depth === 1" class="muted">
          {{ $t('Un niveau lit cet identifiant et enregistre ses voisins directs.') }}
        </p>
        <label v-if="depth !== 0" class="point-depth"
          >{{ $t('Profondeur initiale')
          }}<input type="number" min="1" step="1" v-model.number="depth" required
        /></label>
      </fieldset>
      <button type="button" class="launch-limits" @click="emit('configure')">
        <Icon name="sliders" :size="18" />
        <span>
          {{ $t('Réglages de collecte') }}
          <small>{{ $t(limitsLabel) }}</small>
        </span>
        <Icon name="right" :size="15" />
      </button>
      <p v-if="error" class="error" role="alert">
        {{ $message(error) }}
      </p>
      <footer>
        <button type="button" class="secondary small-button" @click="emit('close')">
          {{ $t('Annuler') }}
        </button>
        <button class="primary primary-button" :disabled="busy">
          {{ busy ? $t('Lancement…') : $t('Tracer') }}
          <Icon name="arrow" :size="16" />
        </button>
      </footer>
    </form>
  </Modal>
</template>

<style lang="scss">
.dialog-content .point-form {
  .point-example {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 40px;
    color: var(--accent);
    font-size: 13px;
    font-weight: 600;
    &:hover { text-decoration: underline; }
  }
  .initial-scope {
    min-width: 0;
    margin-block: 8px;
    padding-block: 0;
    label:has(input[type='radio']) {
      min-height: 32px;
      margin-block: 2px;
    }
    .point-depth {
      flex-direction: row;
      align-items: center;
      justify-content: space-between;
      margin-block: 8px;
      input { width: 6em; }
    }
  }
}
</style>
