import { diagnoseExploration } from '../../../../packages/core/supervision.ts';
import { translate } from '../locales/messages.ts';
import { statusNames, type Chain, type Run } from '../../../../packages/core/model.ts';
export type Source = { chain: Chain; configured: boolean; host: string; extended: boolean;
  capabilities: { key: 'blocks' | 'receipts' | 'history'; state: 'configured' | 'partial' | 'unconfigured';
    host: string | null; lastSuccess: number | null; retryAt: number | null }[] };

export type Dialog =
  | 'projectNew' | 'projects' | 'layers' | 'folders' | 'folderNew'
  | 'new'
  | 'settings'
  | 'newSettings'
  | 'scope'
  | 'network'
  | 'export'
  | 'storage'
  | 'cases'
  | 'sources'
  | null;

export function caseTitle(run: Pick<Run, 'example' | 'name'>) {
  return run.example ? translate(run.name) : run.name;
}

export function statusLabel(run: Run) {
  return run.status === 'complete' && run.events === 0 && !run.example
    ? 'Aucune relation trouvée'
    : statusNames[run.status];
}

export function transportAction(point: Run) {
  const action = diagnoseExploration(point).action;
  return action === 'pause' || action === 'resume' ? action : undefined;
}
