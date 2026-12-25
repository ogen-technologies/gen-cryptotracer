<script setup lang="ts">
import { useService } from '@ogen-technologies/gen-vue/runtime';
import { LOCALE_RUNTIME } from '@ogen-technologies/gen-vue/i18n';
import { language } from '../locales/messages.ts';

const runtime = useService(LOCALE_RUNTIME);
</script>

<template>
  <span class="language-control">
    <span class="language-code" aria-hidden="true">{{ language.toUpperCase() }}</span>
    <select aria-label="Language / Langue" :value="language"
      @change="runtime.setLocale(($event.target as HTMLSelectElement).value)">
      <option value="en" lang="en">English</option>
      <option value="fr" lang="fr">Français</option>
    </select>
  </span>
</template>

<style lang="scss">
.language-control {
  display: inline-grid;
  flex: none;
  place-items: center;
  position: relative;
  color: var(--ink);
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 6px;
  &:focus-within { outline: 2px solid var(--accent); }
  select {
    color: inherit;
    background: inherit;
    border: 0;
    border-radius: inherit;
    padding: 5px;
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .language-code { display: none; }
  @media (max-width: 900px) {
    & { width: 32px; height: 30px; }
    .language-code { display: block; font-size: 11px; font-weight: 650; }
    select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; }
  }
}
</style>
