export type StorageIssue = 'quota' | 'reserve' | 'review' | 'probe' | 'inventory';
export type StorageScope = 'point' | 'case' | 'atlas' | 'project' | 'instance' | 'disk';

export interface StorageUsage {
  scope?: 'point' | 'case' | 'atlas';
  used: number;
  limit: number;
  blocked: string;
  atlasUsed?: number;
  atlasLimit?: number;
  atlasBlocked?: string;
  projectUsed?: number;
  projectLimit?: number;
  projectBlocked?: string;
  instanceUsed: number;
  instanceLimit: number;
  free: number | null;
  reserve: number;
  diskPending?: number;
  probeUnavailable?: boolean;
  inventory?: number;
}

export interface StorageStatus {
  storageLevel: 0 | 80 | 100;
  storageIssue?: StorageIssue;
  storageScope?: StorageScope;
}

/** All write targets count. A previous refusal is distinguishable from a limit
 * that still applies, since the refused transaction has already rolled back. */
export function storageStatus(u: StorageUsage): StorageStatus {
  const reached = (fraction: number): StorageScope | undefined => {
    if (u.instanceUsed >= fraction * u.instanceLimit) return 'instance';
    if (u.projectUsed != null && u.projectLimit != null && u.projectUsed >= fraction * u.projectLimit)
      return 'project';
    if (u.atlasUsed != null && u.atlasLimit != null && u.atlasUsed >= fraction * u.atlasLimit)
      return 'atlas';
    if (u.used >= fraction * u.limit) return u.scope ?? 'case';
  };
  if (u.inventory) return { storageLevel: 100, storageIssue: 'inventory', storageScope: 'instance' };
  if (u.probeUnavailable) return { storageLevel: 100, storageIssue: 'probe', storageScope: 'disk' };
  if (u.free != null && u.free <= u.reserve + (u.diskPending ?? 0))
    return { storageLevel: 100, storageIssue: 'reserve', storageScope: 'disk' };
  const full = reached(1);
  if (full) return { storageLevel: 100, storageIssue: 'quota', storageScope: full };
  if (u.blocked || u.atlasBlocked || u.projectBlocked)
    return { storageLevel: 100, storageIssue: 'review',
      storageScope: u.projectBlocked ? 'project' : u.atlasBlocked ? 'atlas' : u.scope ?? 'case' };
  const warning = reached(.8);
  return warning ? { storageLevel: 80, storageScope: warning } : { storageLevel: 0 };
}

export function storageLabel(issue?: StorageIssue, scope?: StorageScope) {
  if (issue === 'review') return 'Stockage à vérifier';
  if (issue === 'reserve') return 'Réserve disque atteinte';
  if (issue === 'probe') return 'Mesure du disque indisponible';
  if (issue === 'inventory') return 'Inventaire du stockage en cours.';
  if (scope === 'project') return 'Quota du projet atteint';
  if (scope === 'atlas') return 'Quota de la carte commune atteint';
  if (scope === 'point') return 'Quota du nœud principal atteint';
  if (scope === 'instance') return 'Quota de l’instance atteint';
  return 'Limite de stockage atteinte';
}

export function storageAdvice(issue?: StorageIssue, scope?: StorageScope) {
  if (issue === 'probe')
    return 'La mesure de l’espace libre est absente ou trop ancienne. Vérifiez la sonde du disque puis réessayez.';
  if (issue === 'inventory') return 'Inventaire du stockage en cours.';
  if (issue === 'review')
    return 'Le stockage reste bloqué après l’annulation d’une écriture. Vous pouvez le vérifier et le débloquer sans relancer la collecte.';
  if (issue === 'reserve')
    return 'Le stockage disponible ne couvre plus la réserve disque et les écritures prévues. Attendez la fin des exports ou libérez de l’espace.';
  if (scope === 'project')
    return 'La limite de stockage du projet est atteinte. Libérez de l’espace ou augmentez le quota du projet.';
  if (scope === 'atlas')
    return 'La limite de stockage de la carte commune est atteinte. Ajustez son quota dans Stockage du projet.';
  if (scope === 'point')
    return 'La limite de stockage du nœud principal est atteinte. Libérez de l’espace ou augmentez son quota.';
  if (scope === 'instance')
    return 'La limite de stockage de l’instance est atteinte. Libérez de l’espace ou ajustez la configuration du serveur.';
  return 'Limite de stockage atteinte. Libérez de l’espace ou ajustez le quota, puis reprenez le travail.';
}

export interface StorageMember extends StorageStatus {
  id: string;
  name: string;
  role: 'primary' | 'legacy' | 'folder';
  retired: boolean;
  used: number;
  limit: number;
  blocked: string;
  scenarioUsed: number;
}

export interface StorageReport extends StorageUsage {
  members?: StorageMember[];
  scenarioUsed: number;
  scenarioLimit: number;
  physical: number | null;
  exportFree: number;
  inventory: number;
  categories: { kind: string; bytes: number }[];
  simulations: { id: string; title: string; status: string; bytes: number }[];
  exports: { id: string; name?: string; kind: string; state: string; bytes: number }[];
  branches: { id: string; kind: string; created: number; count: number; cleaning: boolean }[];
  purges: { sim: string }[];
}
export interface BranchImpact {
  count: number;
  sample: string[];
  protected: string[];
  events: number;
  notes: number;
  tags: number;
  shared: number;
  versions: number;
  digest: string;
  down: number;
}
export interface CalculationImpact {
  calculations: { id: string; title: string }[];
  bytes: number;
  shared: number;
  digest: string;
}
