<script setup lang="ts">
import { shallowRef } from 'vue';
import {
  defaults,
  caseNameLimit,
  kinds,
  kindNames,
  ONDO,
  options,
  type Options,
} from '../../../../packages/core/model.ts';
import { normalizeStops } from '../../../../packages/core/input.ts';
import Modal from '../ui/Modal.vue';
const {
  initial,
  name,
  onSave,
  close,
  activeCase = false,
  limited = false,
  createCopy = false,
  projectPoint = false, primaryNode = false,
} = defineProps<{
  initial: Options;
  name: string;
  onSave: (o: Options, n: string) => void | Promise<void>;
  close: () => void;
  activeCase?: boolean;
  limited?: boolean;
  createCopy?: boolean;
  projectPoint?: boolean;
  primaryNode?: boolean;
}>();

const o = shallowRef<Options>({ ...initial });
const assetText = shallowRef(initial.assets.join(', '));
const title = shallowRef(name);
const error = shallowRef('');
const mins = shallowRef(
  Object.entries(initial.minAmounts)
    .map(([k, v]) => k + '=' + v)
    .join('\n'),
);

const update = <K extends keyof Options>(key: K, value: Options[K]) =>
  (o.value = { ...o.value, [key]: value });
const saving = shallowRef(false);
async function save() {
  if (saving.value) return;
  saving.value = true;
  error.value = '';
  try {
    const minAmounts: Record<string, string> = {};
    for (const line of mins.value.split('\n').filter(Boolean)) {
      const [asset, value] = line.trim().split('=');
      if (!asset || !value) throw Error('Indiquer actif=unités minimales.');
      minAmounts[asset] = value;
    }
    await onSave(
      options({
        ...o.value,
        stops: normalizeStops(o.value.stops),
        minAmounts,
        assets: assetText.value
          .split(',')
          .map((asset) => asset.trim())
          .filter(Boolean),
      }),
      title.value,
    );
  } catch (cause) {
    error.value = (cause as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Modal
    :title="
      createCopy
        ? $t('Nouveau périmètre')
        : activeCase
          ? $t(projectPoint ? 'Limites de collecte' : 'Limites du dossier')
          : $t('Réglages de collecte')
    "
    :close="close"
  >
    <form @submit.prevent="save">
      <strong v-if="activeCase">{{ name }}</strong>
      <p v-if="createCopy" class="muted">
        {{
          $t(
            primaryNode ? 'La collecte repartira avec ce périmètre. Les preuves existantes resteront dans le projet.' : projectPoint ? 'Un nouveau point utilisera le même identifiant avec ces réglages.' :
              'Un nouveau dossier sera créé depuis la même racine. Le dossier actuel conserve ses preuves.',
          )
        }}
      </p>
      <label v-if="!activeCase && (!projectPoint || createCopy)">
        {{ $t(projectPoint ? 'Nom du nœud principal' : 'Nom du dossier') }}
        <input
          :value="title"
          @input="(e) => (title = (e.target as HTMLInputElement).value)"
          :placeholder="$t(projectPoint ? 'Nom du nœud principal' : 'Nommer cette enquête')"
          :maxlength="caseNameLimit"
        />
      </label>
      <p class="muted">
        {{ $t('Les champs de limite vides permettent une exploration sans plafond.') }}
      </p>
      <div class="form-grid">
        <label
          v-for="[k, v] in [
            ['maxDepth', 'Profondeur'],
            ['maxNodes', 'Nœuds'],
            ['maxEvents', 'Événements'],
            ['maxSeconds', 'Durée en secondes'],
          ] as const"
          :key="k"
        >
          {{ $t(v) }}
          <input
            type="number"
            :min="k === 'maxNodes' ? 1 : 0"
            :placeholder="$t('Sans limite')"
            :value="o[k] ?? ''"
            @input="
              (e) =>
                update(
                  k,
                  (e.target as HTMLInputElement).value === ''
                    ? null
                    : Number((e.target as HTMLInputElement).value),
                )
            "
          />
        </label>
      </div>
      <template v-if="!activeCase">
        <label>
          {{ $t('Sens de collecte') }}
          <select
            :value="o.direction"
            @change="
              (e) =>
                update('direction', (e.target as HTMLSelectElement).value as Options['direction'])
            "
          >
            <option value="both">{{ $t('Entrant et sortant') }}</option>
            <option value="in">{{ $t('Entrant') }}</option>
            <option value="out">{{ $t('Sortant') }}</option>
          </select>
        </label>
        <fieldset>
          <legend>{{ $t('Relations à explorer') }}</legend>
          <div class="checkboxes">
            <label v-for="k in kinds" :key="k">
              <input
                type="checkbox"
                :checked="o.kinds.includes(k)"
                @change="
                  (e) =>
                    update(
                      'kinds',
                      (e.target as HTMLInputElement).checked
                        ? [...o.kinds, k]
                        : o.kinds.filter((v) => v !== k),
                    )
                "
              />
              {{ $t(kindNames[k]) }}
            </label>
          </div>
        </fieldset>
        <div class="form-grid">
          <label
            v-for="[k, v] in [
              ['after', 'Du'],
              ['before', 'Au'],
            ] as const"
            :key="k"
          >
            {{ $t(v) }}
            <input
              type="date"
              :value="o[k] ? new Date(o[k]!).toISOString().slice(0, 10) : ''"
              @input="
                (e) =>
                  update(
                    k,
                    (e.target as HTMLInputElement).value
                      ? Date.parse(
                          (e.target as HTMLInputElement).value +
                            'T' +
                            (k === 'after' ? '00:00:00.000' : '23:59:59.999') +
                            'Z',
                        )
                      : null,
                  )
              "
            />
          </label>
        </div>
        <label>
          {{ $t('Actifs à suivre') }}
          <input
            :value="assetText"
            :placeholder="$t('Tous les actifs')"
            @input="(e) => (assetText = (e.target as HTMLInputElement).value)"
          />
        </label>
        <button class="text-button" type="button" @click="assetText = 'eth:' + ONDO">
          {{ $t('Limiter au jeton ONDO') }}
        </button>
        <label>
          {{ $t('Seuils par actif, en unités minimales') }}
          <textarea
            :rows="2"
            placeholder="btc:native=1000"
            :value="mins"
            @input="(e) => (mins = (e.target as HTMLTextAreaElement).value)"
          />
        </label>
      </template>
      <label>
        {{ $t('Adresses d’arrêt') }}
        <textarea
          :rows="2"
          :placeholder="$t('Une adresse par ligne, avec le réseau si nécessaire')"
          :value="o.stops.join('\n')"
          @input="(e) => update('stops', (e.target as HTMLTextAreaElement).value.split('\n'))"
        />
      </label>
      <p v-if="error" role="alert" class="error">
        {{ $message(error) }}
      </p>
      <footer>
        <button
          type="button"
          class="secondary small-button"
          @click="
            () => {
              o = activeCase
                ? {
                    ...o,
                    maxDepth: null,
                    maxEvents: null,
                    maxNodes: null,
                    maxSeconds: null,
                    stops: [],
                  }
                : { ...defaults };
              assetText = '';
              mins = '';
            }
          "
        >
          {{ $t('Réinitialiser') }}
        </button>
        <button class="primary primary-button" :disabled="saving">
          {{
            createCopy
              ? $t(primaryNode ? 'Relancer la collecte' : projectPoint ? 'Créer le point' : 'Créer le nouveau dossier')
              : activeCase && limited
                ? $t('Appliquer et reprendre')
                : $t('Appliquer')
          }}
        </button>
      </footer>
    </form>
  </Modal>
</template>
