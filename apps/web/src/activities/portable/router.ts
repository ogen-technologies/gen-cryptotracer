import type { RouteRecordRaw } from 'vue-router';
import Reader from './index.vue';
export const portableRoute: RouteRecordRaw = {
  path: '/',
  name: 'reader',
  component: Reader,
  meta: { genVue: { title: 'CryptoTracer · Dossier transmis' } },
};
