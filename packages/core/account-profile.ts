import type { Asset, Chain, Vertex } from './model.ts';

export type ProfilePart = 'identity' | 'assets';
export type Coverage = 'covered' | 'partial' | 'unavailable';
export type HoldingKind = 'native' | 'staked' | 'token' | 'nft';
export const holdingKinds: Record<HoldingKind, string> = {
  native: 'Monnaie native',
  staked: 'Immobilisé',
  token: 'Jeton',
  nft: 'NFT',
};
export const profilePageSize = 25;
export const profileFreshness = { identity: 86_400_000, assets: 300_000 };
export const nameLookupVersion = 2;
export const tronscanTag = { source: 'apilist.tronscanapi.com', label: 'Nom public TRONSCAN' } as const;
// The TRONSCAN upgrade should not expire fresh identities on other chains.
export const nameVersionFor = (id: string) => id.startsWith('tron:account:') ? nameLookupVersion : 1;
export const canInspectAccount = (node: Pick<Vertex, 'type'>) =>
  node.type === 'address' || node.type === 'contract';
export interface ProfileFact {
  label: string;
  value: string;
  source: string;
  nameKind?: 'explorer' | 'domain' | 'contract' | 'declared' | 'token';
  section?: string;
  /** Original observation when kept through a partial refresh of its source. */
  observedAt?: number;
}
export interface ProfileCoverage {
  label: string;
  source: string;
  state: Coverage;
  detail?: string;
  height?: number;
  /** This section explicitly consulted a source of names for the selected address. */
  names?: boolean;
}
export function coverageState(coverage: ProfileCoverage[]): Coverage {
  if (coverage.every((c) => c.state === 'unavailable')) return 'unavailable';
  return coverage.every((c) => c.state === 'covered') ? 'covered' : 'partial';
}
export interface Holding extends Asset {
  category: HoldingKind;
  amount: string;
  name?: string;
  standard: string;
  source: string;
}
export interface ProfileSnapshot {
  observedAt: number;
  nameLookupVersion?: number;
  accountType?: 'address' | 'contract';
  names: ProfileFact[];
  facts: ProfileFact[];
  coverage: ProfileCoverage[];
}
export interface AccountSection {
  state: 'idle' | 'queued' | 'running' | 'done';
  snapshot?: ProfileSnapshot;
  attempt?: { at: number; issues: string[]; retryAt: number };
  items: Holding[];
  total: number;
}
export const emptySection = (): AccountSection => ({ state: 'idle', items: [], total: 0 });

// Older snapshots only recorded the translated field key.
const legacyNameKinds: Record<string, NonNullable<ProfileFact['nameKind']>> = {
  'Nom public Blockscout': 'explorer',
  'Étiquette publique Blockscout': 'explorer',
  'Nom de domaine': 'domain',
  'Nom du contrat vérifié': 'contract',
  'Nom du contrat': 'contract',
  'Nom déclaré par le contrat': 'contract',
  'Nom déclaré sur TRON': 'declared',
};
export function isTronscanName(f?: ProfileFact) {
  return f?.nameKind === 'explorer' && f.label === tronscanTag.label && f.source === tronscanTag.source;
}
export function rankedNames(names: ProfileFact[]) {
  const order = { explorer: 0, domain: 1, contract: 2, declared: 3, token: 4 };
  const rank = (f: ProfileFact) => order[f.nameKind ?? legacyNameKinds[f.label] ?? 'token'];
  return [...names].sort(
    // A new self-declared name cannot supersede a dated public tag during
    // an explorer outage. A successful empty response removes the old tag.
    (a, b) => Number(isTronscanName(b)) - Number(isTronscanName(a)) ||
      Number(!!a.observedAt) - Number(!!b.observedAt) || rank(a) - rank(b),
  );
}

/** Call only when no documented label or recorded name is available. */
export function missingNameMessage(chain: Chain, snapshot: ProfileSnapshot, failed: boolean) {
  const checked = snapshot.coverage.filter((c) => c.names);
  if (
    checked.some((c) => c.state !== 'covered') ||
    failed ||
    coverageState(snapshot.coverage) === 'unavailable'
  )
    return 'La vérification du nom est incomplète. Aucun nom enregistré dans ce dossier.';
  if (chain === 'btc')
    return 'Aucune étiquette documentée pour cette adresse Bitcoin. Esplora fournit son activité et ses soldes.';
  if (!checked.length)
    return 'Aucun nom enregistré pour cette adresse dans les sources du dossier.';
  if (chain === 'tron')
    return 'Aucun nom renvoyé par les sources TRON consultées. Aucune étiquette documentée pour cette adresse dans le répertoire local.';
  return 'Les sources de noms consultées ne renseignent aucun nom pour cette adresse.';
}
