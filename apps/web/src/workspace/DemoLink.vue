<script setup lang="ts">
import Icon from '../ui/Icon.vue';
</script>

<template>
  <a class="demo-link" href="/demo.html" target="_blank" rel="noopener noreferrer">
    <Icon name="network" :size="23" />
    <span>
      <strong>{{ $t('Explorer la démo') }}</strong>
      <small>{{ $t('Données fictives · Lecture seule') }}</small>
    </span>
    <Icon name="external" :size="16" />
    <span class="visually-hidden">{{ $t('Nouvel onglet') }}</span>
  </a>
</template>

<style lang="scss">
.demo-link {
  display: flex;
  align-items: center;
  gap: 14px;
  color: var(--accent);
  text-align: start;
  padding: 14px 18px;
  border: 1px solid var(--line);
  border-radius: var(--gen-radius-md);
  background: var(--gen-background-control);
  text-decoration: none;
  &:hover {
    background: var(--hover);
    border-color: var(--accent);
  }
  svg { flex: none; }
  strong, small { display: block; }
  strong { color: var(--ink); font-size: 14px; }
  small { margin-top: 3px; color: var(--muted); font-size: 13px; }
  svg:last-of-type { margin-inline-start: auto; }
}
</style>
