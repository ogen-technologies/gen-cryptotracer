import { useService } from '@ogen-technologies/gen-vue/runtime';
import { LABELS } from '../locales/runtime.ts';
import { ATLAS } from './atlas/atlas.provider.ts';
import { DOSSIERS } from './dossiers/dossiers.provider.ts';
import { SIMULATIONS } from './simulations/simulations.provider.ts';
import { TRANSMISSIONS } from './transmissions/transmissions.provider.ts';

export function useAtlasServices() {
  return useService(ATLAS);
}
export function useDossiers() {
  return useService(DOSSIERS);
}
export function useSimulations() {
  return useService(SIMULATIONS);
}
export function useTransmissions() {
  return useService(TRANSMISSIONS);
}
export function useLabels() {
  return useService(LABELS);
}
