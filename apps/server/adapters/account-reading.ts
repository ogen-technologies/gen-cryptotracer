import { assetKey } from '../../../packages/core/flows.ts';
import type { Asset, Vertex } from '../../../packages/core/model.ts';
import type {
  Holding,
  ProfileFact,
  ProfileCoverage,
  ProfilePart,
  ProfileSnapshot,
} from '../../../packages/core/account-profile.ts';
import { readScope } from '../reads.ts';
import { SourceError } from './transport.ts';

export type KnownAssets = () => Promise<Asset[]>;
export type AccountInspection = (
  node: Vertex,
  part: ProfilePart,
  reading: AccountReading,
  known: KnownAssets,
) => Promise<void>;

export function units(value: unknown): string {
  if (
    (typeof value === 'string' && /^(?:[0-9]+|0x[\da-f]+)$/i.test(value)) ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
  )
    return BigInt(value).toString();
  throw new SourceError('Quantité entière absente ou illisible.');
}
export function decimals(value: unknown) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 255 ? n : null;
}
export function clean(value: unknown) {
  return typeof value === 'string'
    ? value
        .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
        .trim()
        .slice(0, 240)
    : '';
}
export function cursorGuard() {
  const seen = new Set<string>();
  return (key: unknown) => {
    const text = JSON.stringify(key);
    if (seen.has(text)) throw new SourceError('Le fournisseur répète une page de résultats.');
    seen.add(text);
  };
}
export class AccountReading {
  readonly snapshot: ProfileSnapshot = {
    observedAt: Date.now(),
    names: [],
    facts: [],
    coverage: [],
  };
  readonly assets = new Map<string, Holding>();
  readonly issues: string[] = [];
  retryAt = 0;

  async section(label: string, url: string, collect: (c: ProfileCoverage) => Promise<void>) {
    const c: ProfileCoverage = { label, source: new URL(url).hostname, state: 'covered' };
    this.snapshot.coverage.push(c);
    const assets = this.assets.size;
    try {
      await collect(c);
    } catch (error) {
      readScope.getStore()?.throwIfAborted();
      // Independent identity sources can finish concurrently. A successful
      // observation from another provider says nothing about this section.
      const belongs = (f: ProfileFact) => f.section === label && f.source === c.source;
      c.state = this.assets.size > assets || this.snapshot.names.some(belongs) || this.snapshot.facts.some(belongs)
        ? 'partial' : 'unavailable';
      c.detail =
        error instanceof SourceError ? error.message : 'Réponse du fournisseur inexploitable.';
      this.issues.push(label + ' · ' + c.detail);
      if (error instanceof SourceError && error.retry)
        this.retryAt = Math.max(this.retryAt, Date.now() + error.retry);
    }
  }
  fact(c: ProfileCoverage, label: string, value: unknown, asName: boolean | ProfileFact['nameKind'] = false) {
    const text = clean(value);
    if (!text) return;
    const list = asName ? this.snapshot.names : this.snapshot.facts;
    if (
      !list.some((f) => (asName || f.label === label) && f.value === text && f.source === c.source)
    )
      list.push({ label, value: text, source: c.source, section: c.label,
        ...(typeof asName === 'string' && { nameKind: asName }) });
  }
  holding(
    c: ProfileCoverage,
    asset: Asset,
    amount: unknown,
    category: Holding['category'],
    standard: string,
    name?: string,
  ) {
    const quantity = units(amount);
    if (quantity === '0' && category !== 'native') return;
    const key = (category === 'staked' ? 'staked:' : '') + assetKey(asset);
    this.assets.set(key, {
      ...asset,
      amount: quantity,
      category,
      standard,
      name: clean(name) || undefined,
      source: c.source,
    });
  }
}
