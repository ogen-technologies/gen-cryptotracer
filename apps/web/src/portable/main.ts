import { createMemoryHistory } from 'vue-router';
import { mountAtlas } from '../app.gen-vue.ts';
import { portableRoute } from '../activities/portable/router.ts';
import { inlineWorker } from './transport.ts';
void mountAtlas(portableRoute, createMemoryHistory(), () => inlineWorker('archive-layout'), {});
