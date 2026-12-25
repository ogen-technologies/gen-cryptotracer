import type { Chain, NodeType, Run } from './model.ts';
import type { Enrichment } from './simulation.ts';
import { storageLabel, type StorageIssue, type StorageScope } from './storage.ts';

export interface MapSubject {
  homePoint?: string;
  id: string;
  chain: Chain;
  type: NodeType;
  depth: number;
  value: string;
  label: string | null;
}

export interface ActiveSubject extends MapSubject {
  tasks: { task: string; count: number }[];
}

export interface CollectionActivity {
  nodes: ActiveSubject[];
  verifying: number;
}

export const idleActivity: CollectionActivity = { nodes: [], verifying: 0 };
export const taskNames: Record<string, string> = {
  history: 'Lecture de l’historique',
  index: 'Indexation de l’historique',
  transaction: 'Lecture de la transaction',
  detail: 'Décodage des transactions',
  account: 'Vérification du compte',
  bridge: 'Suivi inter-chaînes',
  repair: 'Récupération du reçu',
  verify: 'Vérification des blocs de référence',
};

export interface BranchAction {
  state: 'available' | 'priority' | 'blocked' | 'covered';
  reason: string;
  grantedDepth?: number;
  canWithdraw?: boolean;
}

export type ExplorationAction =
  'pause' | 'resume' | 'branches' | 'coverage' | 'limits' | 'storage' | 'recheck';
export interface ExplorationDiagnosis {
  label: string;
  action?: ExplorationAction;
  retryAt?: number;
}
export const replayPauseReason = 'Exploration suspendue pendant la relecture.';
export type RefreshMode = 'incremental' | 'full';
export function isRefreshMode(value: unknown): value is RefreshMode {
  return value === 'incremental' || value === 'full';
}
export function diagnoseExploration(
  run: Pick<Run, 'example' | 'status' | 'events' | 'storageLevel' | 'storageIssue' | 'storageScope'> & Partial<Pick<Run, 'reason'>>,
  live?: Pick<OperationsOverview, 'storageLevel' | 'storageIssue' | 'storageScope' | 'services' | 'ready' | 'waits' | 'leased'>,
): ExplorationDiagnosis {
  if (run.example) return { label: 'Dossier de démonstration' };
  if ((live?.storageLevel ?? run.storageLevel) === 100)
    return { label: storageLabel(live?.storageIssue ?? run.storageIssue, live?.storageScope ?? run.storageScope), action: 'storage' };
  switch (run.status) {
    case 'running':
      if (live && !live.services.some((s) => s.service === 'collector' && s.workers > 0))
        return { label: 'En attente du collecteur', action: 'pause' };
      if (live && !live.ready && !live.leased && live.waits.length)
        return { label: 'En attente du fournisseur', action: 'pause', retryAt: live.waits[0].wake };
      return { label: 'Exploration en cours', action: 'pause' };
    case 'waiting':
      return { label: 'En attente d’un nœud', action: 'branches' };
    case 'paused':
      if (run.reason === replayPauseReason) return { label: 'Relecture chronologique en cours' };
      return { label: 'En pause', action: 'resume' };
    case 'limited':
      return { label: 'Limite de collecte', action: 'limits' };
    case 'partial':
      return { label: 'Couverture partielle', action: 'coverage' };
    case 'complete':
      return run.events
        ? { label: 'Exploration complète' }
        : { label: 'Aucune relation trouvée', action: 'recheck' };
  }
}
export const branchStages = {
  rediscovery: 'En attente de redécouverte',
  leased: 'En cours d’exploration',
  ready: 'Travaux en file',
  limited: 'Limite de collecte',
  gap: 'Couverture incomplète',
  held: 'En attente de votre choix',
  done: 'Lecture terminée',
} as const;
export interface ManagedBranch extends MapSubject {
  color?: string | null;
  watchMinutes?: number | null;
  stage: keyof typeof branchStages | null;
  seed: boolean;
  active: boolean;
  grantedDepth: number | null;
  pending: number;
}
export interface OperationsOverview {
  branchRefresh?: boolean;
  diagnosis: ExplorationDiagnosis;
  revision: number;
  storage: {
    used: number; limit: number; scenarioUsed: number; scenarioLimit: number;
    atlasUsed?: number; atlasLimit?: number; projectUsed?: number; projectLimit?: number;
  };
  storageLevel?: number;
  storageIssue?: StorageIssue;
  storageScope?: StorageScope;
  enrichments?: Enrichment[];
  services: { service: string; seen: number; workers: number; capacity: number }[];
  waiting: number;
  ready: number;
  leased: number;
  waits: { chain: Chain; provider: string | null; wake: number; n: number }[];
  lastActivity: number;
  hasActivity: boolean;
}

export interface Operations extends OperationsOverview {
  queue: Record<string, number>;
  priorities: { node: string; count: number }[];
  branch?: string;
  simulation: { count: number; seen: number; pending: number; active: number };
}
