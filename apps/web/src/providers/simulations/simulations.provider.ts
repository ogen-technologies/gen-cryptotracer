import { createServiceToken, defineFeature } from '@ogen-technologies/gen-vue/runtime';
import type { Chain } from '../../../../../packages/core/model.ts';
import type {
  Simulation,
  TraceDirection,
  ResearchBudget,
} from '../../../../../packages/core/simulation.ts';
import { ATLAS, type AtlasService } from '../atlas/atlas.provider.ts';
export interface ScenarioRequest {
  points?: string[];
  principal?: string;
  budget?: ResearchBudget;
  transaction?: { chain: Chain; tx: string };
  conversion?: { result: string; event: string };
  direction?: TraceDirection;
  seed?: string;
  reference?: string;
  parent?: string;
  result?: string;
  fromSeed?: boolean;
  target?: { node: string; amount: string };
}
function createSimulations({ call, stream }: AtlasService) {
  return {
    start: (path: string, request: ScenarioRequest) => call<Simulation>(path, 'POST', request),
    control: (path: string, id: string, action: 'pause' | 'resume') =>
      call<Simulation>(path + '/' + id + '/actions/' + action, 'POST', {}),
    enrich: (path: string, id: string, result: string, event: string) =>
      call(path + '/' + id + '/results/' + result + '/enrich', 'POST', { event }),
    collection: (path: string, id: string, action: 'pause' | 'resume', event: string) =>
      call(path + '/' + id + '/enrichments/actions/' + action, 'POST', { event }),
    research: (path: string, id: string, action: string) => call(path + '/' + id + '/research/' + action, 'POST', {}),
    subscribe(path: string, id: string, update: () => void) {
      const subscription = stream(path + '/' + id + '/stream');
      subscription.source.onmessage = update;
      return subscription.close;
    },
  };
}
export const SIMULATIONS = createServiceToken<ReturnType<typeof createSimulations>>(
  'cryptotracer.simulations',
);
export const simulationsFeature = defineFeature({
  token: SIMULATIONS,
  dependencies: [ATLAS],
  setup: (ctx) => ({ service: createSimulations(ctx.get(ATLAS)) }),
});
