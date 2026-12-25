import type { Asset, Graph, Relation, Run, Vertex } from './model.ts';
import { hasBlockPosition } from './evidence-order.ts';

export type Reading = 'whole' | 'partial';
export type TraceDirection = 'forward' | 'backward';
export interface ResearchBudget {
  hops: number;
  receipts: number;
  seconds: number;
}
export const defaultResearchBudget: ResearchBudget = { hops: 4, receipts: 200, seconds: 300 };
export interface ResearchSettings {
  principal: string;
  budget: ResearchBudget;
  direction: TraceDirection;
  /** Shared by successive evidence versions; independent of the case collector. */
  investigation: string;
  track?: string;
  continuation?: {
    parent: string;
    result: string;
    event: string;
    min: string;
    max: string;
    asset: string;
  };
}
export interface ResearchProgress {
  grants: number;
  waiting: number;
  receipts: number;
  elapsedMs: number;
  paused: boolean;
  reason: string;
  latest: string;
}
export interface SwapEvidence {
  oneToOne?: boolean;
  protocol: string;
  pool: string;
  position: string;
  input: string;
  output: string;
  proof: Relation['proof'];
}
export interface ConversionBranch {
  evidence: SwapEvidence;
  next: Relation;
  min: string;
  max: string;
}
export function principalUnits(text: string, decimals: number | null): string | undefined {
  if (decimals !== null && (!Number.isInteger(decimals) || decimals < 0 || decimals > 255)) return;
  const value = text.trim().replace(',', '.');
  if (value.length > 110 || !/^\d+(?:\.\d+)?$/.test(value)) return;
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > (decimals ?? 0)) return;
  return String(BigInt(whole + fraction.padEnd(decimals ?? 0, '0')));
}
export function principalInput(units: string, decimals: number | null) {
  if (!decimals) return units;
  const digits = units.padStart(decimals + 1, '0');
  const fraction = digits.slice(-decimals).replace(/0+$/, '');
  return digits.slice(0, -decimals) + (fraction ? '.' + fraction : '');
}
export interface Enrichment {
  event: string;
  node: Vertex;
  sim: string;
  state: 'queued' | 'running' | 'paused' | 'failed' | 'complete';
  scanned: number;
  added: number;
  message: string;
  derived?: string;
  retryAt?: number;
}
export const enrichmentStatus: Record<Enrichment['state'], string> = {
  queued: 'En attente',
  running: 'Collecte en cours',
  paused: 'Collecte suspendue',
  failed: 'Collecte interrompue',
  complete: 'Collecte terminée',
};
export type SimulationStatus = 'queued' | 'running' | 'paused' | 'complete' | 'failed';
export const simulationStatus: Record<SimulationStatus, string> = {
  queued: 'En attente du moteur',
  running: 'Calcul en cours',
  paused: 'Calcul suspendu',
  complete: 'Recherche terminée',
  failed: 'Calcul interrompu',
};
import { creditedAmount } from './money.ts';
export { creditedAmount } from './money.ts';
export function eligibleSeed(e: Relation) {
  const credit = creditedAmount(e);
  return (
    e.kind === 'transfer' && hasBlockPosition(e.proof) &&
    !!e.asset &&
    e.asset.tokenId === undefined &&
    e.amount !== undefined &&
    /^[0-9]+$/.test(e.amount) &&
    BigInt(e.amount) > 0n &&
    e.from.id !== e.to.id &&
    (e.proof.chain !== 'btc' || e.proof.position.startsWith('vout/')) &&
    !!credit &&
    /^\d+$/.test(credit) &&
    BigInt(credit) > 0n &&
    BigInt(credit) <= BigInt(e.amount)
  );
}
export interface ScenarioStep {
  at?: Pick<Relation['proof'], 'chain' | 'time' | 'tx' | 'position' | 'height' | 'index'>;
  event: string;
  proofs: string[];
  from: Vertex;
  to: Vertex;
  asset: Asset;
  observed: string;
  net?: string;
  attributed: string;
  kind: 'transfer' | 'bridge' | 'fee';
  /** Amounts supplied by individual receipt lots, expressed in the scenario unit. */
  funding?: { event: string; amount: string }[];
  depth?: number;
  charges?: { asset: Asset; amount: string; proofs: string[] }[];
}
export interface Holding {
  node: Vertex;
  amount: string;
}
export interface Scenario {
  conversions?: ConversionBranch[];
  id: string;
  direction?: TraceDirection;
  openOrigins?: {
    event: string;
    node: Vertex;
    amount: string;
    reason: string;
    collectable?: boolean;
  }[];
  reading: Reading;
  total: boolean;
  unit: Asset;
  principal: string;
  traced: string;
  fees: string;
  local: string;
  unresolved: string;
  ends: Holding[];
  steps: ScenarioStep[];
  // Residual receipt lots are necessary to extend a split without funding it a second time.
  frontier: { move: string; amount: string }[];
  cut: number;
  chainCuts?: Record<string, number>;
  structure?: { depth: number; splits: number; merges: number };
}
export const automaticReasons = {
  split: 'Dispersion vers plusieurs destinataires',
  merge: 'Regroupement de plusieurs sources',
  meeting: 'Rencontre de points de départ',
  bridge: 'Passage interchaînes documenté',
} as const;
export interface ScenarioSuggestion {
  node: string;
  reason: AutomaticReason;
  direction: TraceDirection;
  seed: Relation;
  proofs: string[];
}

export type AutomaticReason = keyof typeof automaticReasons;
export interface Coverage {
  points?: { id: string; graphRevision: number; anchors: Run['anchors'] }[];
  capturedEvents?: number;
  capturedReceipts?: number;
  boundaries?: { node: string; reason: string; source?: string }[];
  capture?: { event: string; direction: TraceDirection; epoch: number; key: string };
  automatic?: { reason: AutomaticReason; node: string; proofs: string[]; limited: boolean };
  derivedFrom?: number;
  branch?: string;
  status: Run['status'];
  anchors: Run['anchors'];
  options: Run['options'];
  pending: number;
  gaps: number;
  events: number;
  nodes?: number;
  elapsedMs?: number;
  graphRevision: number;
}
export interface Simulation {
  research?: ResearchSettings;
  id: string;
  direction?: TraceDirection;
  version: string;
  model: number;
  reading?: Reading;
  revision: number;
  created: number;
  status: SimulationStatus;
  seed: string;
  title: string;
  explored: number;
  found: number;
  error: string;
  coverage: Coverage;
  issues: string[];
  target?: { node: string; amount: string };
}
export interface SimulationPage {
  moreRanges: boolean;
  simulation: Simulation;
  items: Scenario[];
  total: number;
  ranges: { node: Vertex; min: string; max: string; unit: Asset; reading: Reading }[];
}
export interface ScenarioSummary {
  id: string;
  total: boolean;
  traced: string;
  unit: Asset;
  destinations: number;
  preview: Holding[];
  movements: number;
  structure?: Scenario['structure'];
  feesOnly: boolean;
  upstream?: { credits: number; sources: Holding[]; addresses: number; deeper: string };
  family?: string;
  variants?: number;
}
export function stepUnits(s: ScenarioStep, unit: Asset) {
  return BigInt(s.attributed) * 10n ** BigInt((unit.decimals ?? 0) - (s.asset.decimals ?? 0));
}
function upstreamSummary(r: Scenario): ScenarioSummary['upstream'] {
  if (r.direction !== 'backward' || !r.steps[0]?.funding) return;
  const steps = new Map(r.steps.map((s) => [s.event, s]));
  const sources = new Map<string, Holding>();
  let deeper = 0n;
  for (const link of r.steps[0].funding) {
    const credit = steps.get(link.event);
    if (!credit) continue;
    const part = BigInt(link.amount),
      old = sources.get(credit.from.id);
    sources.set(credit.from.id, {
      node: credit.from,
      amount: String(part + BigInt(old?.amount ?? 0)),
    });
    const inputs = (credit.funding ?? []).reduce((n, item) => n + BigInt(item.amount), 0n);
    // When a credit funds several expenses, only its necessarily re-funded share counts.
    const documented = part - (stepUnits(credit, r.unit) - inputs);
    if (documented > 0n) deeper += documented;
  }
  const ordered = [...sources.values()].sort((a, b) => {
    const x = BigInt(a.amount),
      y = BigInt(b.amount);
    return x === y ? a.node.id.localeCompare(b.node.id) : x > y ? -1 : 1;
  });
  return {
    credits: r.steps[0].funding.length,
    addresses: ordered.length,
    sources: ordered.slice(0, 3),
    deeper: String(deeper),
  };
}
export function summarizeScenario(r: Scenario): ScenarioSummary {
  return {
    id: r.id,
    total: r.total,
    traced: r.traced,
    unit: r.unit,
    destinations: r.ends.length,
    preview: r.ends.slice(0, 3),
    movements: r.steps.length - 1,
    structure: r.structure,
    feesOnly: r.total && r.fees === r.principal,
    upstream: upstreamSummary(r),
  };
}
export type SimulationView = 'paths' | 'destinations' | 'evidence';
export type SimulationOverview = Omit<SimulationPage, 'items'> & {
  items: ScenarioSummary[];
  progress?: ResearchProgress;
};
export interface ScenarioOverlay {
  scenario: Scenario;
  simulation: string;
  graph: Graph;
}
