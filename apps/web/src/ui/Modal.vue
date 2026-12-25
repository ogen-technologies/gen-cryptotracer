<script setup lang="ts">
import { shallowRef, onMounted, onBeforeUnmount, useId } from 'vue';
import { useLabels } from '../providers/composables.ts';
import Icon from './Icon.vue';
const labels = useLabels();
const { title, close } = defineProps<{
  title: string;
  close: () => void;
}>();

const dialogElement = shallowRef<HTMLDialogElement | null>(null);
const heading = useId();

onMounted(() => dialogElement.value?.showModal());
onBeforeUnmount(() => dialogElement.value?.close());
</script>

<template>
  <dialog
    ref="dialogElement"
    :aria-labelledby="heading"
    @cancel.prevent="close"
    @click.self="close"
  >
    <section class="dialog-content">
      <header>
        <h2 :id="heading">{{ $t(title) }}</h2>
        <button class="icon-btn icon-button" @click="close" :aria-label="labels.close">
          <Icon name="close" />
        </button>
      </header>
      <slot />
    </section>
  </dialog>
</template>
