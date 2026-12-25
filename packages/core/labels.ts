import { ONDO, type Chain, type Vertex } from './model.ts';
import { binanceDisclosure } from './binance-disclosure.ts';
import { isTronscanName, type ProfileFact } from './account-profile.ts';
export interface PublicLabel {
  name: string;
  role: string;
  source: string;
  publisher: string;
  /** Date on the cited publication or explorer observation (UTC). */
  asOf?: string;
  kind?: 'explorer' | 'disclosure';
}
const wormhole = 'https://wormhole.com/docs/build/reference/contract-addresses/';
const circle = 'https://developers.circle.com/cctp/references/contract-addresses';
const known = new Map<string, PublicLabel>();
export const tronUsdt = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
function label(
  chain: Chain,
  value: string,
  name: string,
  role: string,
  publisher: string,
  source: string,
  attribution?: Pick<PublicLabel, 'asOf' | 'kind'>,
) {
  known.set(chain + ':account:' + value, { name, role, publisher, source, ...attribution });
}
for (const chain of ['btc', 'eth', 'bsc', 'tron'] as const)
  for (const address of binanceDisclosure[chain])
    label(
      chain,
      address,
      'Binance (2022)',
      'Adresse de réserve publiée',
      'Binance',
      'https://www.binance.com/en/blog/community/2895840147147652626',
      { kind: 'disclosure', asOf: '2022-11-10' },
    );

export function tronAccountPage(address: string) {
  return 'https://tronscan.org/address/' + encodeURIComponent(address) + '/transactions';
}
const accountExplorers = {
  btc: ['mempool.space', 'https://mempool.space/address/'],
  eth: ['Blockscout', 'https://eth.blockscout.com/address/'],
  etc: ['Blockscout', 'https://etc.blockscout.com/address/'],
  bsc: ['BscScan', 'https://bscscan.com/address/'],
  sol: ['Solana Explorer', 'https://explorer.solana.com/address/'],
} as const;
export function accountExplorer(node: Pick<Vertex, 'chain' | 'value'>) {
  if (node.chain === 'tron') return { publisher: 'TRONSCAN', url: tronAccountPage(node.value) };
  const [publisher, base] = accountExplorers[node.chain];
  return { publisher, url: base + encodeURIComponent(node.value) };
}
for (const [address, name, asOf] of [
  ['TG2CMGxnTPgQ6V58kiKd7wbyN8ewtAmY76', 'Kraken: Hot Wallet', '2026-12-04'],
  ['TMuA6YqfCeX8EhbfYEg5y7S4DqzSJireY9', 'Binance-Cold 1', '2026-12-03'],
  ['TWd4WrZ9wn84f5x1hZhL4DHvk738ns5jwb', 'Binance-Cold 2', '2026-12-04'],
  ['TKHuVq1oKVruCGLvqVexFs6dawKv6fQgFs', 'Tether Treasury', '2026-12-04'],
  ['TLaGjwhvA8XQYSxFAcAXy7Dvuue9eGYitv', 'OKX Hot Wallet 8', '2026-11-27'],
  ['TU4vEruvZwLLkSfV9bNw12EJTPvNr7Pvaa', 'Bybit', '2026-11-27'],
])
  label(
    'tron',
    address,
    name,
    'Étiquette publique de l’explorateur',
    'TRONSCAN',
    tronAccountPage(address),
    { kind: 'explorer', asOf },
  );

label(
  'tron',
  tronUsdt,
  'USDT',
  'Contrat du jeton USDT émis par Tether',
  'Tether',
  'https://tether.to/en/supported-protocols/',
);
label(
  'eth',
  ONDO,
  'ONDO',
  'Contrat du jeton de gouvernance',
  'Ondo Foundation',
  'https://docs.ondo.foundation/ondo-token',
);
for (const [chain, contract] of [
  ['eth', '0x3ee18b2214aff97000d974cf647e7c347e8fa585'],
  ['bsc', '0xb6f6d86a8f9879a9c87f643768d9efc38c1da6e7'],
  ['sol', 'wormDTUJ6AWPNvk59vGQbDvGJmqbDTdgWgAqcLBCgUb'],
] as const) {
  label(chain, contract, 'Wormhole WTT', 'Pont de jetons', 'Wormhole', wormhole);
}
label(
  'eth',
  '0x81d40f21f12a8f0e3252bccb954d722d4c464b64',
  'Circle CCTP V2',
  'Vérification des messages',
  'Circle',
  circle,
);
label(
  'eth',
  '0x28b5a0e9c621a5badaa536219b3a228c8168cf5d',
  'Circle TokenMessenger V2',
  'Transfert interchaînes USDC',
  'Circle',
  circle,
);
label(
  'sol',
  'CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC',
  'Circle CCTP V2',
  'Vérification des messages',
  'Circle',
  'https://developers.circle.com/cctp/references/solana-programs',
);
for (const [program, name] of [
  ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'SPL Token'],
  ['TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', 'Token-2022'],
])
  label(
    'sol',
    program,
    name,
    'Programme de jetons',
    'Solana',
    'https://solana.com/developers/docs/tokens',
  );
export function publicLabel(node: Pick<Vertex, 'id'>) {
  return known.get(node.id);
}
/** A name observed for this exact account takes precedence over a historical reserve disclosure. */
export function publicDisplayName(documented: PublicLabel | undefined, observed?: string | null) {
  if (documented?.kind === 'disclosure' && observed) return observed;
  return documented?.name || observed || undefined;
}
/** Resolve the displayed name and its citation together for the map, sheet and exports. */
export function accountIdentity(id: string, top?: ProfileFact, observedAt?: number) {
  let attribution = publicLabel({ id });
  const prefix = 'tron:account:';
  // Keep the issuer's canonical token name. A live tag supersedes the
  // directory's historical explorer observations and reserve disclosures.
  if ((!attribution || attribution.kind) && id.startsWith(prefix) && top && isTronscanName(top)) {
    const date = new Date(top.observedAt ?? observedAt ?? NaN);
    attribution = {
      name: top.value, role: top.label, publisher: 'TRONSCAN', kind: 'explorer',
      source: tronAccountPage(id.slice(prefix.length)),
      asOf: Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : undefined,
    };
  }
  return { attribution, name: publicDisplayName(attribution, top?.value) };
}
export function matchingPublicLabels(term: string) {
  const search = term.trim().toLocaleLowerCase('fr');
  return [...known]
    .filter(([, label]) => label.name.toLocaleLowerCase('fr').includes(search))
    .map(([id]) => id);
}
