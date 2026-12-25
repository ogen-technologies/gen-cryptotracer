import { keccak_256 } from '@noble/hashes/sha3.js';
import { ImmutableBlockReads } from '../reads.ts';
import { evmAccount } from './evm-account.ts';
import { hex } from '@scure/base';
import {
  relation,
  vertex,
  nativeAsset,
  ONDO,
  type Relation,
  type Evidence,
  type Chain,
  type Asset,
  type Anchor,
} from '../../../packages/core/model.ts';
import {
  evtProof,
  atTime,
  rpc,
  request,
  config,
  evmRpc,
  jobProviders,
  boundedURL,
  SourceError,
  type Data,
  type Adapter,
} from './base.ts';
import { evmSignals, W_TOKENS } from './protocols.ts';
import { accountSwaps } from './swaps.ts';
export const signature = (s: string) => '0x' + hex.encode(keccak_256(new TextEncoder().encode(s)));
const transfer = signature('Transfer(address,address,uint256)'),
  approval = signature('Approval(address,address,uint256)');
const operator = signature('ApprovalForAll(address,address,bool)'),
  single = signature('TransferSingle(address,address,address,uint256,uint256)'),
  batch = signature('TransferBatch(address,address,address,uint256[],uint256[])');
const integer = (s: string | number | undefined) => BigInt(s || 0).toString();
export function decodeLog(
  base: Evidence,
  log: Data,
  convert: (s: string) => string = (s) => s.toLowerCase(),
  metadata: Record<string, { symbol: string; decimals: number | null }> = {},
): Relation[] {
  const topics = (log.topics || []).map((s: string) => '0x' + s.replace(/^0x/, '').toLowerCase());
  if (![transfer, approval, operator, single, batch].includes(topics[0])) return [];
  const data = String(log.data || '').replace(/^0x/, '');
  const contract = convert(log.address),
    chain = base.chain;
  const token =
    metadata[contract] ||
    (chain === 'eth' && contract === ONDO
      ? { symbol: 'ONDO', decimals: 18 }
      : { symbol: 'Jeton', decimals: null });
  const address = (word: string) => {
    if (!/^0x[0-9a-f]{64}$/.test(word)) throw Error('Adresse ABI invalide.');
    const a = word.slice(-40);
    return /^0+$/.test(a)
      ? vertex(chain, 'émission/' + base.tx + '/' + base.position, 'script')
      : vertex(chain, convert('0x' + a));
  };
  const get = (offset: number) => {
    const word = data.slice(offset, offset + 64);
    if (!/^[a-f0-9]{64}$/i.test(word)) throw Error('Donnée ABI incomplète.');
    return BigInt('0x' + word);
  };
  const asset = (id?: string): Asset => ({
    id: chain + ':' + contract,
    symbol: token.symbol,
    decimals: id === undefined ? token.decimals : 0,
    ...(id === undefined ? {} : { tokenId: id }),
  });
  if (topics[0] === single || topics[0] === batch) {
    const from = address(topics[2]),
      to = address(topics[3]);
    if (topics[0] === single)
      return [relation(base, from, to, 'transfer', asset(get(0).toString()), get(64).toString())];
    const a = Number(get(0)) * 2,
      b = Number(get(64)) * 2,
      count = Number(get(a));
    if (count !== Number(get(b)) || !Number.isSafeInteger(count) || count > data.length / 64)
      throw Error('Lot ERC-1155 incomplet.');
    return Array.from({ length: count }, (_, i) =>
      relation(
        { ...base, position: base.position + '/' + i },
        from,
        to,
        'transfer',
        asset(get(a + (i + 1) * 64).toString()),
        get(b + (i + 1) * 64).toString(),
      ),
    );
  }
  const from = address(topics[1]),
    to = address(topics[2]),
    nft = topics.length === 4;
  if (topics[0] === operator)
    return [relation(base, from, to, 'approval', { ...asset(), decimals: 0 }, get(0).toString())];
  return [
    relation(
      base,
      from,
      to,
      topics[0] === transfer ? 'transfer' : 'approval',
      asset(nft ? integer(topics[3]) : undefined),
      nft ? '1' : get(0).toString(),
    ),
  ];
}
export function decodeEvm(
  chain: Chain,
  tx: Data,
  receipt: Data,
  block: Data,
  traces: Data[],
  metadata: Record<string, { symbol: string; decimals: number | null }> = {},
) {
  const price = receipt.effectiveGasPrice ?? (Number(tx.type ?? 0) <= 1 ? tx.gasPrice : undefined);
  const knownBlobFee = Number(tx.type) !== 3 || (receipt.blobGasUsed != null && receipt.blobGasPrice != null);
  const proof: Evidence = {
    chain,
    tx: tx.hash.toLowerCase(),
    height: Number(receipt.blockNumber),
    blockHash: receipt.blockHash,
    time: Number(block.timestamp) * 1000,
    index: Number(receipt.transactionIndex),
    position: 'tx',
    source: chain === 'bsc' ? 'NodeReal / RPC' : 'Blockscout / RPC',
    raw: {
      from: tx.from,
      to: tx.to,
      status: receipt.status,
      input: tx.input,
      feePayer: tx.from,
      fee:
        receipt.gasUsed != null && price != null && knownBlobFee
          ? (
              BigInt(receipt.gasUsed) * BigInt(price) +
              BigInt(receipt.blobGasUsed ?? 0) * BigInt(receipt.blobGasPrice ?? 0)
            ).toString()
          : undefined,
    },
  };
  const events: Relation[] = [],
    gaps: string[] = [];
  if (receipt.status == null && !receipt.logs?.length)
    return {
      proof,
      events,
      gaps: ['Statut d’exécution historique non vérifié · ' + proof.tx],
      signals: [],
    };
  if (receipt.status !== undefined && Number(receipt.status) === 0)
    return { proof, events, gaps, signals: [] };
  const target = tx.to || receipt.contractAddress;
  if (target) {
    const executed =
      (receipt.logs || []).some((log: Data) => log.address?.toLowerCase() === target.toLowerCase()) ||
      traces.some((t) => t.from?.toLowerCase() === target.toLowerCase());
    const call = !tx.to || tx.toContract === true || executed;
    const from = vertex(chain, tx.from),
      to = vertex(chain, target, call ? 'contract' : 'address');
    if (!call || BigInt(tx.value || 0) > 0n)
      events.push(
        relation(
          evtProof(proof, 'native', { value: tx.value, from: tx.from, to: target, data: tx.input }),
          from,
          to,
          'transfer',
          nativeAsset(chain),
          integer(tx.value),
        ),
      );
    if (call)
      events.push(
        relation(evtProof(proof, 'call', { input: tx.input, created: !tx.to }), from, to, 'call'),
      );
  }
  for (const [i, t] of traces.entries()) {
    if (t.error || t.success === false || t.root || !t.from || !t.to) continue;
    const pos = 'trace/' + (t.path ?? t.index ?? i),
      p = evtProof(proof, pos, t);
    const from = vertex(chain, t.from, 'contract'),
      to = vertex(chain, t.to, t.toContract === true ? 'contract' : 'address');
    events.push(relation(p, from, to, 'call'));
    if (
      !['delegatecall', 'staticcall', 'callcode'].includes(String(t.type).toLowerCase()) &&
      BigInt(t.value || 0) > 0n
    )
      events.push(relation(p, from, to, 'transfer', nativeAsset(chain), integer(t.value)));
  }
  for (const log of receipt.logs || []) {
    try {
      events.push(
        ...decodeLog(evtProof(proof, 'log/' + Number(log.logIndex), log), log, undefined, metadata),
      );
    } catch {
      gaps.push('Événement de jeton illisible dans ' + proof.tx);
    }
  }
  return { proof, events, gaps, signals: evmSignals(proof, tx, receipt) };
}
export function evm(chain: 'eth' | 'etc' | 'bsc'): Adapter {
  const blocks = new ImmutableBlockReads<Data>();
  const url = evmRpc[chain];
  const call = (method: string, params: unknown[]) => rpc(url, method, params);
  const api = (path: string, p: Data = {}) => request(boundedURL(config[chain], '/api/v2/' + path, p));
  const hexN = (n: number) => '0x' + n.toString(16);
  const getBlock = async (n: string) => {
    const b = await call('eth_getBlockByNumber', [n, false]);
    if (!b) throw new SourceError('Bloc EVM indisponible.');
    return { height: Number(b.number), hash: b.hash, time: Number(b.timestamp) * 1000 };
  };
  const block = (n: number) => getBlock(hexN(n));
  const stages =
    chain === 'bsc'
      ? ['from', 'to', 'owner', 'spender']
      : ['transactions', 'token-transfers', 'internal-transactions', 'owner', 'spender'];
  const tokens = new Map<string, { symbol: string; decimals: number | null }>();
  async function bscTraces(hash: string): Promise<Data[]> {
    const rows: Data[] = [];
    try {
      const tree = await call('debug_traceTransaction', [hash, { tracer: 'callTracer' }]);
      if (!tree?.from) throw new SourceError('Trace EVM invalide.');
      function walk(t: Data, path: number[]) {
        if (t.error) return;
        if (path.length) rows.push({ ...t, path: path.join('.') });
        (t.calls || []).forEach((v: Data, i: number) => walk(v, [...path, i]));
      }
      walk(tree, []);
      return rows;
    } catch (e) {
      if (e instanceof SourceError && e.retry) throw e;
    }
    const result = await call('trace_replayTransaction', [hash, ['trace']]);
    if (!Array.isArray(result?.trace)) throw new SourceError('Traces EVM indisponibles.');
    const failed = new Set<string>(
      result.trace.filter((t: Data) => t.error).map((t: Data) => t.traceAddress.join('.')),
    );
    for (const t of result.trace) {
      const path: number[] = t.traceAddress;
      if (!path.length || path.some((_, i) => failed.has(path.slice(0, i + 1).join('.')))) continue;
      const a = t.action;
      rows.push({
        ...a,
        path: path.join('.'),
        type: a.callType || t.type,
        from: a.from || a.address,
        to: a.to || t.result?.address || a.refundAddress,
        value: a.value || a.balance,
        toContract: t.type === 'create',
      });
    }
    return rows;
  }
  async function tokenMetadata(logs: Data[], height: string) {
    const result: Record<string, { symbol: string; decimals: number | null }> = {};
    for (const address of new Set(
      logs
        .filter((l) => [transfer, approval].includes(l.topics?.[0]) && l.topics.length === 3)
        .map((l) => String(l.address).toLowerCase()),
    )) {
      if (chain === 'eth' && address === ONDO) continue;
      // Metadata can change after a proxy upgrade. Cache it at the observed block.
      const key = address + '/' + height;
      let m = tokens.get(key);
      if (!m) {
        try {
          const [dec, sym] = await Promise.all([
            call('eth_call', [{ to: address, data: '0x313ce567' }, height]),
            call('eth_call', [{ to: address, data: '0x95d89b41' }, height]).catch(() => null),
          ]);
          const d = Number(BigInt(dec));
          let symbol = 'Jeton';
          if (typeof sym === 'string' && sym.length >= 66) {
            const h = sym.slice(2);
            const text =
              h.length === 64 ? h : h.slice(128, 128 + Number(BigInt('0x' + h.slice(64, 128))) * 2);
            symbol =
              Buffer.from(text, 'hex').toString('utf8').replace(/\0/g, '').slice(0, 40) || symbol;
          }
          m = { symbol, decimals: Number.isInteger(d) && d >= 0 && d <= 255 ? d : null };
          if (tokens.size >= 4000) tokens.clear();
          tokens.set(key, m);
        } catch {
          /* Raw integer amounts remain usable when metadata is unavailable. */
        }
      }
      if (m) result[address] = m;
    }
    return result;
  }
  return {
    chain,
    inspect: evmAccount(chain, url, config[chain], call, api),
    providers: jobProviders(url, config[chain]),
    historyStreams: stages,
    block,
    async anchor(at) {
      let tip: Anchor;
      if (chain === 'etc') {
        tip = await block(
          Math.max(
            0,
            Number(await call('eth_blockNumber', [])) - Number(process.env.ETC_CONFIRMATIONS || 500),
          ),
        );
      } else tip = await getBlock('finalized');
      return atTime(tip, at, block);
    },
    async history(n, a, c, options, _accountOnly, since) {
      const step = c.stream ? stages.indexOf(c.stream) : Number(c.step || 0),
        stage = stages[step],
        nextStage = !c.stream && step + 1 < stages.length ? { step: step + 1 } : null;
      if (!stage) throw new SourceError('Index EVM inconnu.');
      const stream = c.stream ? { stream: c.stream } : { step };
      const floor = since?.height ?? 0;
      if (stage === 'owner' || stage === 'spender') {
        if (options && !options.kinds.includes('approval')) return { ids: [], next: null, skipped:true };
        const word = '0x' + n.value.slice(2).padStart(64, '0');
        const from = c.from ?? floor;
        let indexed = chain !== 'bsc' && c.backend !== 'rpc';
        let size = c.size || (indexed ? a.height - from + 1 : 10000);
        while (true) {
          const end = Math.min(a.height, from + size - 1);
          try {
            let logs: Data[], saturated: boolean;
            if (indexed) {
              const index = stage === 'owner' ? 1 : 2;
              const pages = await Promise.all(
                [approval, operator].map(async (topic) => {
                  const d = await request(
                    boundedURL(config[chain], '/api', {
                      module: 'logs',
                      action: 'getLogs',
                      fromBlock: from,
                      toBlock: end,
                      topic0: topic,
                      ['topic' + index]: word,
                      ['topic0_' + index + '_opr']: 'and',
                    }),
                  );
                  if (
                    !Array.isArray(d?.result) ||
                    (d.status !== '1' && !/no (logs|records) found/i.test(d.message))
                  )
                    throw new SourceError('Index de journaux indisponible.');
                  return d.result as Data[];
                }),
              );
              logs = pages.flat();
              saturated = pages.some((list) => list.length >= 1000);
            } else {
              logs = await call('eth_getLogs', [
                {
                  fromBlock: hexN(from),
                  toBlock: hexN(end),
                  topics:
                    stage === 'owner'
                      ? [[approval, operator], word]
                      : [[approval, operator], null, word],
                },
              ]);
              saturated = logs.length >= 1000;
            }
            if (saturated && size > 1) {
              size = Math.max(1, Math.floor(size / 2));
              continue;
            }
            return {
              ids: [...new Set<string>(logs.map((l) => l.transactionHash))],
              next:
                end < a.height
                  ? { ...stream, from: end + 1, size, backend: indexed ? 'index' : 'rpc' }
                  : nextStage,
              gaps: saturated ? ['Plafond de journaux atteint sur un bloc.'] : [],
            };
          } catch (e) {
            if (indexed) {
              indexed = false;
              size = Math.min(size, 10000);
              continue;
            }
            if (e instanceof SourceError && e.retry) throw e;
            if (size <= 1)
              return {
                ids: [],
                next: nextStage,
                gaps: ['Index des autorisations indisponible pour le rôle ' + stage + '.'],
              };
            size = Math.max(1, Math.floor(size / 2));
          }
        }
      }
      if (chain === 'bsc') {
        if (!config.bsc)
          return {
            ids: [],
            next: c.stream ? null : { step: 2 },
            gaps: ['Index des transactions BNB à configurer avec NODEREAL_API_KEY ou BSC_RPC_URL.'],
          };
        const end = c.end ?? a.height,
          from = Math.max(floor, end - 99999);
        const q = {
          category: ['external', 'internal', '20', '721', '1155'],
          [stage === 'from' ? 'fromAddress' : 'toAddress']: n.value,
          fromBlock: hexN(from),
          toBlock: hexN(end),
          order: 'desc',
          maxCount: '0x64',
          excludeZeroValue: false,
          ...(c.page ? { pageKey: c.page } : {}),
        };
        try {
          const d = await call('nr_getAssetTransfers', [q]);
          if (!Array.isArray(d?.transfers)) throw new SourceError('Index NodeReal incomplet.');
          return {
            ids: [...new Set<string>(d.transfers.map((t: Data) => t.hash || t.transactionHash))],
            next: d.pageKey
              ? { ...stream, end, page: d.pageKey }
              : from > floor
                ? { ...stream, end: from - 1 }
                : nextStage,
          };
        } catch (e) {
          if (e instanceof SourceError && e.retry) throw e;
          return {
            ids: [],
            next: nextStage,
            gaps: ['Index BNB indisponible pour le rôle ' + stage + '.'],
          };
        }
      }
      try {
        const d = await api('addresses/' + n.value + '/' + stage, c.params || {});
        const height = (t: Data) => t.block_number ?? t.block;
        // Address feeds paginate newest first. An unknown height must reach the receipt reader.
        const past = since && d.items.length && d.items.every((t: Data) => height(t) != null && Number(height(t)) < floor);
        return {
          ids: [
            ...new Set<string>(
              d.items
                .filter((t: Data) => height(t) == null || (Number(height(t)) <= a.height && Number(height(t)) >= floor))
                .map((t: Data) => t.transaction_hash || t.tx_hash || t.hash),
            ),
          ],
          next: d.next_page_params && !past ? { ...stream, params: d.next_page_params } : nextStage,
        };
      } catch (e) {
        if (e instanceof SourceError && e.retry) throw e;
        return {
          ids: [],
          next: nextStage,
          gaps: ['Historique Blockscout indisponible pour ' + stage + '.'],
        };
      }
    },
    async transaction(hash) {
      const [tx, receipt] = await Promise.all([
        call('eth_getTransactionByHash', [hash]),
        call('eth_getTransactionReceipt', [hash]),
      ]);
      if (!tx || !receipt) throw new SourceError('Transaction ou reçu EVM indisponible.');
      const b = await blocks.get(receipt.blockHash, async () => {
        const block = await call('eth_getBlockByHash', [receipt.blockHash, false]);
        if (!block || block.hash !== receipt.blockHash || !Number.isSafeInteger(Number(block.timestamp)))
          throw new SourceError('Bloc du reçu indisponible.');
        return { hash:block.hash, number:block.number, timestamp:block.timestamp };
      });
      if (
        tx.hash.toLowerCase() !== hash.toLowerCase() ||
        receipt.transactionHash?.toLowerCase() !== tx.hash.toLowerCase() ||
        tx.blockHash !== receipt.blockHash ||
        Number(b.number) !== Number(receipt.blockNumber)
      )
        throw new SourceError('Le bloc, la transaction et le reçu EVM divergent.');
      if (receipt.status == null && chain !== 'bsc') {
        try {
          const info = await api('transactions/' + hash);
          if (info.status === 'ok' || info.status === 'error')
            receipt.status = info.status === 'ok' ? '0x1' : '0x0';
        } catch (e) {
          if (e instanceof SourceError && e.retry) throw e;
        }
      }
      const traces: Data[] = [],
        gaps: string[] = [];
      if (Number(receipt.status ?? 1) !== 0) {
        try {
          if (chain === 'bsc') {
            traces.push(...(await bscTraces(hash)));
          } else {
            let params: Data | null = {};
            const cursors = new Set<string>();
            while (params) {
              const cursor = new URLSearchParams(Object.entries(params).sort(([a],[b]) => a.localeCompare(b))).toString();
              if (cursors.has(cursor)) {
                gaps.push('Pagination répétée des traces internes Blockscout.');
                break;
              }
              cursors.add(cursor);
              const d = await api('transactions/' + hash + '/internal-transactions', params);
              for (const t of d.items)
                traces.push({
                  ...t,
                  from: t.from?.hash,
                  to: t.to?.hash || t.created_contract?.hash,
                  toContract: t.to?.is_contract,
                  root:
                    t.index === 0 &&
                    t.from?.hash?.toLowerCase() === tx.from?.toLowerCase() &&
                    t.to?.hash?.toLowerCase() === tx.to?.toLowerCase(),
                });
              params = d.next_page_params;
            }
          }
        } catch (e) {
          if (e instanceof SourceError && e.retry) throw e;
          gaps.push('Traces internes indisponibles pour ' + hash);
        }
      }
      if (tx.to && Number(receipt.status ?? 1) !== 0)
        try {
          tx.toContract = (await call('eth_getCode', [tx.to, receipt.blockNumber])) !== '0x';
        } catch (e) {
          if (e instanceof SourceError && e.retry) throw e;
          gaps.push('Type du destinataire non vérifié.');
        }
      const d = decodeEvm(
        chain,
        tx,
        receipt,
        b,
        traces,
        await tokenMetadata(receipt.logs || [], receipt.blockNumber),
      );
      if (
        d.signals?.some((s) => s.protocol === 'Wormhole WTT') &&
        (chain === 'eth' || chain === 'bsc')
      ) {
        const origins: Record<string, string> = {};
        const contracts = new Set(
          d.events
            .filter(
              (e) =>
                e.kind === 'transfer' &&
                e.asset &&
                (e.from.value.startsWith('émission/') || e.to.value.startsWith('émission/')),
            )
            .map((e) => e.asset!.id.slice(chain.length + 1))
            .filter((v) => /^0x[0-9a-f]{40}$/.test(v)),
        );
        for (const token of contracts) {
          const read = (to: string, data: string) =>
            call('eth_call', [{ to, data }, receipt.blockNumber]);
          try {
            const bridge = W_TOKENS[chain]!;
            if (
              BigInt(
                await read(
                  bridge,
                  signature('isWrappedAsset(address)').slice(0, 10) +
                    token.slice(2).padStart(64, '0'),
                ),
              ) !== 1n
            )
              continue;
            const [origin, address] = await Promise.all([
              read(token, signature('chainId()').slice(0, 10)),
              read(token, signature('nativeContract()').slice(0, 10)),
            ]);
            if (/^0x[0-9a-f]{64}$/i.test(address))
              origins[chain + ':' + token] =
                BigInt(origin).toString() + '/' + address.slice(2).toLowerCase();
          } catch {
            gaps.push('Origine du jeton Wormhole indisponible dans le bloc de la transaction.');
          }
        }
        Object.assign(d, { wrappedOrigins: origins });
      }
      if (Number(receipt.status) === 1)
        await accountSwaps(d, receipt.logs ?? [], async (factory, args) => {
          const request = { to: factory, data: '0xe6a43905' + args };
          try {
            return await call('eth_call', [
              request,
              { blockHash: receipt.blockHash, requireCanonical: true },
            ]);
          } catch (error) {
            if (error instanceof SourceError && error.retry) throw error;
            const pair = await call('eth_call', [request, receipt.blockNumber]);
            return (await call('eth_getBlockByNumber', [receipt.blockNumber, false]))?.hash ===
              receipt.blockHash
              ? pair
              : undefined;
          }
        });
      d.gaps.push(...gaps);
      return d;
    },
  };
}
