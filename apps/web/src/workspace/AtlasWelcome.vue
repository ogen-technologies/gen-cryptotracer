<script setup lang="ts">
import BrandMark from '../ui/BrandMark.vue';
import Icon from '../ui/Icon.vue';
import LanguagePicker from '../ui/LanguagePicker.vue';
import DemoLink from './DemoLink.vue';
import LibraryLocation from './LibraryLocation.vue';

defineProps<{ opening: boolean; projectName?: string }>();
const emit = defineEmits<{ open: []; create: []; sources: [] }>();
</script>

<template>
  <main class="atlas-workspace atlas-welcome">
    <div v-if="projectName && !opening" class="welcome-project"><slot /></div>
    <header v-else class="welcome-bar">
      <span class="atlas-brand"><span>Crypto<strong>Tracer</strong></span></span>
      <button type="button" class="welcome-sources" :aria-label="$t('Sources de données')" @click="emit('sources')">
        <Icon name="globe" :size="17" /><span>{{ $t('Sources de données') }}</span>
      </button>
      <LanguagePicker />
    </header>
    <section class="welcome-card" :aria-busy="opening">
      <BrandMark :size="56" />
      <h1>{{ projectName || $t(opening ? 'Ouverture du projet…' : 'Atlas des relations') }}</h1>
      <template v-if="!opening">
        <p>{{ $t(projectName
          ? 'Ajoutez un nœud principal pour lancer la première collecte.'
          : 'Partez d’une adresse publique ou d’une transaction pour visualiser les transferts sur la carte.') }}</p>
        <div class="welcome-actions">
          <button type="button" class="primary primary-button" @click="emit('create')">
            <Icon name="plus" :size="17" />
            {{ $t(projectName ? 'Ajouter un nœud principal' : 'Créer un projet') }}
          </button>
          <button v-if="!projectName" type="button" class="secondary small-button" @click="emit('open')">
            <Icon name="folder" :size="17" />
            {{ $t('Ouvrir un projet') }}
          </button>
        </div>
        <DemoLink />
      </template>
    </section>
    <footer><LibraryLocation v-if="!opening" /></footer>
  </main>
</template>

<style lang="scss">
.atlas-workspace.atlas-welcome {
  display: grid;
  grid-template-rows: auto 1fr auto;
  overflow: auto;
  background: var(--gen-background-app);

  .welcome-bar, footer {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 10px clamp(16px, 3vw, 40px);
    min-height: 64px;
  }
  footer { justify-content: center; }
  .welcome-project { height: var(--rail); }
  .welcome-bar .atlas-brand {
    margin-inline-end: auto;
    border: none;
    padding: 0;
    > span { display: inline; font-size: 20px; }
  }
  .welcome-sources {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 40px;
    min-height: 40px;
    gap: 7px;
    color: var(--muted);
    &:hover { color: var(--ink); }
  }
  .welcome-card {
    display: grid;
    place-items: center;
    align-self: center;
    width: min(390px, calc(100% - 36px));
    margin: 24px auto;
    text-align: center;
    h1 {
      font-size: clamp(26px, 5vw, 34px);
      margin: 18px 0 10px;
      color: var(--ink);
      overflow-wrap: anywhere;
      max-width: 100%;
    }
    p {
      max-width: 42ch;
      font-size: 15px;
      line-height: 1.5;
      color: var(--muted);
      text-wrap: balance;
    }
  }
  .welcome-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 10px;
    width: 100%;
    margin: 24px 0;
    button {
      display: inline-flex;
      flex: 1 0 auto;
      align-items: center;
      justify-content: center;
      gap: 7px;
      min-height: 44px;
      font-size: 14px;
    }
  }
  .demo-link { width: 100%; }
  @media (max-width: 480px) {
    .welcome-sources span { display: none; }
    .welcome-actions { flex-direction: column; }
  }
}
</style>
