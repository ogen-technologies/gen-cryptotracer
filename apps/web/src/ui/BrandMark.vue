<script setup lang="ts">
import logo from '../assets/cryptotracer.webp';

defineProps<{ size: number }>();
</script>
<template>
  <img :src="logo" :width="size" :height="size" alt="CryptoTracer" draggable="false" />
</template>
