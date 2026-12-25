<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import Icon from '../ui/Icon.vue';
import { useDossiers, useAtlasServices } from '../providers/composables.ts';
const dossiers = useDossiers();
const { archive: archiveRead } = useAtlasServices();
const { base, node, saved, drafts, notify, saveNote, draftKey } = defineProps<{
  base: string;
  node: string;
  saved?: string;
  draftKey?: string;
  saveNote?: (node:string,body:string)=>Promise<void>;
  drafts: Map<string, string>;
  notify: (message: string) => void;
}>();

const key = draftKey ? node+'/'+draftKey : node;
const open = shallowRef(drafts.has(key));
const draft = computed(() => drafts.get(key) ?? null);
watch(draft, (value, previous) => { if (value !== null && previous === null) open.value = true; });
const saving = shallowRef(false);

watch(
  [() => saved, () => drafts, () => node],
  () => {
    if (saved === undefined) return;
    if (drafts.get(key) === saved) drafts.delete(key);
  },
  { immediate: true },
);

function edit(event: Event) {
  const value = (event.target as HTMLTextAreaElement).value;
  if (value === saved) drafts.delete(key);
  else drafts.set(key, value);
  notify('');
}

async function save() {
  if (saving.value) return;
  saving.value = true;
  const target = node;
  const body = draft.value ?? saved ?? '';
  try {
    if(saveNote) await saveNote(target,body);
    else await dossiers.saveNote(base, target, body);
    if (drafts.get(key) === body) drafts.delete(key);
    if (node === target) notify('Note enregistrée.');
  } catch (cause) {
    if (node === target) notify((cause as Error).message);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <template v-if="archiveRead">
    <details v-if="saved" class="profile-note">
      <summary>{{ $t('Note transmise') }}</summary>
      <p>{{ saved }}</p>
    </details>
  </template>
  <div v-else class="profile-note">
    <button class="profile-note-toggle" :aria-expanded="open" @click="open = !open">
      <Icon name="note" :size="14" />
      {{ $t('Note privée') }}
      <small v-if="draft !== null && draft !== saved">{{ $t('Brouillon') }}</small>
      <template v-else><i v-if="saved" :aria-label="$t('Note existante')" /></template>
      <Icon :name="open ? 'minus' : 'plus'" :size="13" />
    </button>
    <div :hidden="!open">
      <textarea
        :aria-label="$t('Note privée')"
        :rows="3"
        :maxlength="12000"
        :value="draft ?? saved ?? ''"
        @input="edit"
      />
      <button class="profile-link" :disabled="saving" @click="save">{{ $t('Enregistrer la note') }}</button>
    </div>
  </div>
</template>
