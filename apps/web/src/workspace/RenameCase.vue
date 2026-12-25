<script setup lang="ts">
import { onMounted, shallowRef } from 'vue';
import { caseNameLimit, type Run } from '../../../../packages/core/model.ts';
import Modal from '../ui/Modal.vue';

const props = defineProps<{ run: Run; save: (id: string, name: string) => Promise<void> }>();
const emit = defineEmits<{ close: [] }>();
const name = shallowRef(props.run.name),
  field = shallowRef<HTMLInputElement>();
const saving = shallowRef(false),
  error = shallowRef('');
onMounted(() => {
  field.value?.focus();
  field.value?.select();
});
function close() {
  if (!saving.value) emit('close');
}
async function submit() {
  if (saving.value || !name.value.trim()) return;
  saving.value = true;
  error.value = '';
  try {
    await props.save(props.run.id, name.value.trim());
    emit('close');
  } catch (cause) {
    error.value = (cause as Error).message;
  } finally {
    saving.value = false;
  }
}
</script>
<template>
  <Modal :title="$t(run.project?'Renommer le nœud principal':'Renommer le dossier')" :close="close">
    <form @submit.prevent="submit" :aria-busy="saving">
      <label
        >{{ $t(run.project?'Nom du nœud principal':'Nom du dossier') }}
        <input ref="field" v-model="name" required :maxlength="caseNameLimit" :disabled="saving" />
      </label>
      <p v-if="error" class="error" role="alert">{{ $message(error) }}</p>
      <footer>
        <button type="button" class="secondary small-button" :disabled="saving" @click="close">
          {{ $t('Annuler') }}
        </button>
        <button class="primary primary-button" :disabled="saving || !name.trim()">
          {{ $t('Enregistrer') }}
        </button>
      </footer>
    </form>
  </Modal>
</template>
