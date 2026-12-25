import {
  allChains,
  type Chain,
  type Anchor,
  type Options,
  type Vertex,
  type Evidence,
  type Relation,
} from '../../../packages/core/model.ts';
import type { SwapEvidence } from '../../../packages/core/simulation.ts';
import { tronscanTag } from '../../../packages/core/account-profile.ts';
import { ProviderPool, SourceError } from './transport.ts';
import { ProviderState, type Capability } from './provider-state.ts';
import type { Conn } from '../sql.ts';
import { readScope } from '../reads.ts';
import type { AccountInspection } from './account-reading.ts';
export { SourceError } from './transport.ts';
export type Data = Record<string, any>;
export interface Page {
  ids: string[];
  next: Data | null;
  gaps?: string[];
  /** Source limitations stay visible even when the accessible index was fully paged. */
  limitations?: string[];
  accounts?: string[];
  skipped?: boolean;
  note?: string;
}
export interface HistoryWindow {
  height: number;
  time: number;
  accounts?: string[];
}
export interface Signal {
  protocol: 'Wormhole WTT' | 'Circle CCTP V2';
  side: 'send' | 'receive';
  key: string;
  source: Chain;
  destination: Chain;
  target: string;
  sender?: string;
  lookup?: string;
  payload: string;
  proof: Evidence;
}
export interface Decoded {
  conversions?: SwapEvidence[];
  conversionLimits?: { event: string; side: 'input' | 'output'; reason: string }[];
  proof: Evidence;
  events: Relation[];
  signals?: Signal[];
  balances?: { asset: string; account: string; amount: string; phase: 'before' | 'after' }[];
  wrappedOrigins?: Record<string, string>;
  gaps?: string[];
}
export interface Adapter {
  chain: Chain;
  inspect?: AccountInspection;
  historyStreams?: readonly string[];
  /** Primary HTTP origin for job types that can be held back together under a provider quota. */
  providers?: Readonly<Record<string, string>>;
  verifyEmpty?(node: Vertex, anchor: Anchor): Promise<string>;
  anchor(at: number): Promise<Anchor>;
  block(height: number): Promise<Anchor>;
  history(node: Vertex, anchor: Anchor, cursor: Data, options?: Options, accountOnly?: boolean,
    since?: HistoryWindow): Promise<Page>;
  transaction(tx: string): Promise<Decoded>;
}
const env = process.env;
export const config = {
  btc: env.BTC_ESPLORA_URL || 'https://blockstream.info/api',
  eth: env.ETH_BLOCKSCOUT_URL || 'https://eth.blockscout.com',
  etc: env.ETC_BLOCKSCOUT_URL || 'https://etc.blockscout.com',
  bsc:
    env.BSC_RPC_URL ||
    (env.NODEREAL_API_KEY ? 'https://bsc-mainnet.nodereal.io/v1/' + env.NODEREAL_API_KEY : ''),
  tron: env.TRON_API_URL || 'https://api.trongrid.io',
  tronNode:
    env.TRON_NODE_URL ||
    env.TRON_API_URL ||
    (env.TRONGRID_API_KEY ? 'https://api.trongrid.io' : 'https://tron-rpc.publicnode.com'),
  sol: env.SOL_RPC_URL || 'https://api.mainnet-beta.solana.com',
  wormhole: env.WORMHOLESCAN_URL || 'https://api.wormholescan.io',
  circle: env.CIRCLE_IRIS_URL || 'https://iris-api.circle.com',
};
export const evmRpc = {
  eth: env.ETH_RPC_URL || 'https://ethereum-rpc.publicnode.com',
  etc: env.ETC_RPC_URL || config.etc.replace(/\/$/, '') + '/api/eth-rpc',
  bsc: config.bsc || 'https://bsc-rpc.publicnode.com',
};
export function capabilityEndpoints(chain: Chain) {
  const node = chain === 'tron' ? config.tronNode : evmRpc[chain as keyof typeof evmRpc] || config[chain];
  return { blocks: node, receipts: node, history: config[chain] };
}
export async function sources(db: Conn) {
  const [observations, limits] = await Promise.all([
    db.rows('SELECT chain,capability,origin,success FROM provider_observations'),
    db.rows('SELECT origin,retry_at FROM provider_limits WHERE retry_at>$1',[Date.now()]),
  ]);
  return allChains.map((chain) => {
    const urls = [
      config[chain],
      ...(chain === 'tron' ? [config.tronNode] : []),
      ...(chain === 'tron' && env.TRONSCAN_PUBLIC_NAMES !== '0' ? ['https://' + tronscanTag.source] : []),
      ...(chain in evmRpc ? [evmRpc[chain as keyof typeof evmRpc]] : []),
      ...(['eth', 'sol', 'bsc'].includes(chain) ? [config.wormhole] : []),
      ...(['eth', 'sol'].includes(chain) ? [config.circle] : []),
    ].filter(Boolean);
    return {
      chain,
      configured: !!config[chain],
      host: [...new Set(urls.map((url) => new URL(url).hostname))].join(' · '),
      extended: chain === 'sol' && env.SOL_OWNER_HISTORY === '1',
      capabilities: Object.entries(capabilityEndpoints(chain)).map(([key,url]) => {
        const origin = url ? new URL(url).origin : undefined;
        const limited = key === 'history' && chain === 'sol' && env.SOL_OWNER_HISTORY !== '1';
        return { key, state: !origin ? 'unconfigured' : limited ? 'partial' : 'configured',
          host: origin ? new URL(origin).host : null,
          lastSuccess: observations.find(x => x.chain === chain && x.capability === key && x.origin === origin)?.success ?? null,
          retryAt: limits.find(x => x.origin === origin)?.retry_at ?? null };
      }),
    };
  });
}
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export function jobProviders(nodeURL: string, indexURL = nodeURL) {
  const node = new URL(nodeURL).origin;
  return {
    history: new URL(indexURL || nodeURL).origin,
    index: new URL(indexURL || nodeURL).origin,
    detail: node,
    transaction: node,
    verify: node,
  };
}
export function parseJSON(s: string): any {
  return JSON.parse(s, ((_: string, v: unknown, c?: { source: string }) =>
    typeof v === 'number' && !Number.isSafeInteger(v) && c?.source && /^-?\d+$/.test(c.source)
      ? c.source
      : v) as any);
}
const providers = new ProviderPool();
export function shareProviderState(db: Conn) { providers.shared = new ProviderState(db); }
export function observeCapability(chain: Chain, key: Capability) {
  const url = capabilityEndpoints(chain)[key];
  if (url) return providers.shared?.success(chain, key, new URL(url).origin);
}
export async function request(url: string, init: RequestInit = {}, plain = false, rpcMethod?: string): Promise<any> {
  const owner = readScope.getStore();
  const signal =
    owner && init.signal
      ? AbortSignal.any([owner, init.signal])
      : (owner ?? init.signal ?? undefined);
  signal?.throwIfAborted();
  const host = new URL(url).host;
  const read = async () => {
    let response: Response, body: string;
    try {
      const timeout = AbortSignal.timeout(18000);
      response = await fetch(url, {
        ...init,
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
        redirect: 'error',
      });
      body = await response.text();
    } catch {
      signal?.throwIfAborted();
      throw providers.defer(url, 'Source injoignable · ' + host, 15000);
    }
    signal?.throwIfAborted();
    if (!response.ok) {
      const wait = response.headers.get('retry-after');
      const retry = wait
        ? /^\d+(?:\.\d+)?$/.test(wait)
          ? Number(wait) * 1000
          : Date.parse(wait) - Date.now()
        : 0;
      const quota =
        response.status === 429 ||
        (response.status === 403 &&
          (!!wait ||
            /too many requests|frequency|rate.?limit|quota|temporarily blocked|suspended for/i.test(
              body,
            )));
      const delay =
        quota || response.status >= 500
          ? Math.max(
              quota && host === 'api.trongrid.io' ? 30000 : 5000,
              Number.isFinite(retry) ? retry : 0,
            )
          : 0;
      const failure = providers.defer(
        url,
        (quota ? 'Quota HTTP ' : 'Réponse HTTP ') + response.status + ' · ' + host,
        delay,
      );
      failure.status = response.status;
      throw failure;
    }
    if (plain) return body.trim();
    let data;
    try { data = parseJSON(body); }
    catch { throw new SourceError('Réponse illisible · ' + host); }
    return rpcMethod ? rpcResult(url, rpcMethod, data) : data;
  };
  return providers.run(url, read, signal);
}
export async function rpc(
  url: string,
  method: string,
  params: unknown[],
  headers: Record<string, string> = {},
): Promise<any> {
  if (!url) throw new SourceError('Source à configurer pour ' + method);
  return request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }, false, method);
}
function rpcResult(url: string, method: string, data: Data) {
  if (data?.error) {
    const range =
      method === 'eth_getLogs' &&
      /too many results|block range|response size|query returned more|range is too|limit.*blocks/i.test(
        String(data.error.message),
      );
    const failure = providers.defer(
      url,
      'RPC ' + method + ' · erreur ' + data.error.code,
      !range && [-32005, 429].includes(data.error.code) ? 15000 : 0,
    );
    failure.rpcCode = data.error.code;
    throw failure;
  }
  if (!data || !Object.hasOwn(data, 'result')) throw new SourceError('Résultat RPC absent pour ' + method);
  return data.result;
}
export function boundedURL(base: string, path: string, params: Record<string, unknown> = {}) {
  const url = new URL(base.replace(/\/$/, '') + '/' + path.replace(/^\//, ''));
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  return url.href;
}
export async function atTime(
  tip: Anchor,
  at: number,
  get: (height: number) => Promise<Anchor>,
): Promise<Anchor> {
  if (tip.time <= at) return tip;
  let left = 0,
    right = tip.height - 1,
    best: Anchor | undefined;
  while (left <= right) {
    const mid = Math.floor((left + right) / 2);
    const block = await get(mid);
    if (block.time <= at) {
      best = block;
      left = block.height + 1;
    } else right = mid - 1;
  }
  if (!best) throw new SourceError('Aucun bloc de référence à cette date.');
  return best;
}
export function evtProof(base: Evidence, position: string, raw: unknown): Evidence {
  return { ...base, position, raw };
}
