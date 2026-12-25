import { tronAddress } from '../../../packages/core/input.ts';
import { tronUsdt as usdt } from '../../../packages/core/labels.ts';
import { tronAccount } from './tron-account.ts';
import { tronscanNames } from './tronscan.ts';
import {
  vertex,
  relation,
  nativeAsset,
  type Anchor,
  type Evidence,
  type Relation,
} from '../../../packages/core/model.ts';
import { accountSwaps } from './swaps.ts';
import { decodeLog } from './evm.ts';
import { PendingReads } from '../reads.ts';
import {
  config,
  request,
  boundedURL,
  atTime,
  evtProof,
  SourceError,
  type Adapter,
  type Data,
} from './base.ts';
const headers: Record<string, string> = {
  'content-type': 'application/json',
  ...(process.env.TRONGRID_API_KEY ? { 'TRON-PRO-API-KEY': process.env.TRONGRID_API_KEY } : {}),
};
const streams = ['transactions', 'transactions/trc20', 'internal-transactions'] as const;
const streamLabels = [
  'transactions TRX et opérations de compte',
  'transferts de jetons',
  'opérations internes',
];
const hashPattern = /^[0-9a-f]{64}$/i;
const address = (v: string, contract = false) =>
  vertex('tron', tronAddress(v), contract ? 'contract' : 'address');
export function decodeTron(
  t: Data,
  info: Data,
  b: Anchor,
  index: number | null = null,
  metadata: Record<string, { symbol: string; decimals: number | null }> = {},
  source = 'TronGrid',
) {
  const proof: Evidence = {
    chain: 'tron',
    tx: t.txID,
    height: b.height,
    blockHash: b.hash,
    time: b.time,
    index,
    source,
    position: 'tx',
    raw: { result: info.receipt?.result, fee: info.fee, ret: t.ret },
  };
  const events: Relation[] = [],
    gaps: string[] = [];
  const sender = t.raw_data?.contract?.[0]?.parameter?.value?.owner_address;
  if (sender) (proof.raw as Data).feePayer = address(sender).value;
  if (
    t.ret?.some((v: Data) => v.contractRet && v.contractRet !== 'SUCCESS') ||
    info.result === 'FAILED' ||
    (info.receipt?.result && info.receipt.result !== 'SUCCESS')
  )
    return { proof, events, gaps };
  function move(p: Evidence, from: VertexLike, to: VertexLike, amount: unknown, id?: string) {
    if (amount === undefined) return;
    const asset = id
      ? {
          id: 'tron:' + id,
          symbol: metadata[id]?.symbol || id,
          decimals: metadata[id]?.decimals ?? null,
        }
      : nativeAsset('tron');
    events.push(relation(p, from, to, 'transfer', asset, String(amount)));
  }
  type VertexLike = ReturnType<typeof vertex>;
  for (const [i, c] of (t.raw_data?.contract || []).entries()) {
    const v = c.parameter?.value || {},
      p = evtProof(proof, 'contract/' + i, c);
    if (
      c.type === 'AccountCreateContract' ||
      c.type === 'DelegateResourceContract' ||
      c.type === 'UnDelegateResourceContract' ||
      ((c.type === 'FreezeBalanceContract' || c.type === 'UnfreezeBalanceContract') &&
        v.receiver_address)
    ) {
      const target = c.type === 'AccountCreateContract' ? v.account_address : v.receiver_address;
      if (!v.owner_address || !target) gaps.push('Destinataire TRON manquant · ' + c.type);
      else if (v.owner_address !== target)
        events.push(relation(p, address(v.owner_address), address(target), 'operation'));
    } else if (c.type === 'VoteWitnessContract') {
      for (const [j, vote] of (v.votes || []).entries())
        events.push(
          relation(
            { ...p, position: p.position + '/vote/' + j },
            address(v.owner_address),
            address(vote.vote_address),
            'operation',
          ),
        );
    } else if (
      ![
        'TransferContract',
        'TransferAssetContract',
        'TriggerSmartContract',
        'CreateSmartContract',
        'FreezeBalanceContract',
        'UnfreezeBalanceContract',
        'FreezeBalanceV2Contract',
        'UnfreezeBalanceV2Contract',
        'WithdrawExpireUnfreezeContract',
        'CancelAllUnfreezeV2Contract',
        'WithdrawBalanceContract',
        'AccountUpdateContract',
        'SetAccountIdContract',
      ].includes(c.type)
    ) {
      gaps.push('Type d’opération TRON non décodé · ' + String(c.type));
    }
    if (c.type === 'TransferContract')
      move(p, address(v.owner_address), address(v.to_address), v.amount);
    if (c.type === 'TransferAssetContract')
      move(
        p,
        address(v.owner_address),
        address(v.to_address),
        v.amount,
        Buffer.from(v.asset_name, 'hex').toString('utf8') || v.asset_name,
      );
    if (c.type === 'TriggerSmartContract') {
      const from = address(v.owner_address),
        to = address(v.contract_address, true);
      events.push(relation(p, from, to, 'call'));
      if (v.call_value) move(p, from, to, v.call_value);
      if (v.call_token_value)
        move(
          { ...p, position: p.position + '/asset' },
          from,
          to,
          v.call_token_value,
          String(v.token_id),
        );
    }
    if (c.type === 'CreateSmartContract' && v.owner_address && info.contract_address) {
      const from = address(v.owner_address),
        to = address(info.contract_address, true);
      events.push(relation(p, from, to, 'call'));
      if (v.new_contract?.call_value) move(p, from, to, v.new_contract.call_value);
    }
  }
  for (const [i, v] of (info.internal_transactions || []).entries()) {
    if (v.rejected || !v.caller_address || !v.transferTo_address) continue;
    const p = evtProof(proof, 'internal/' + (v.hash || i), v),
      from = address(v.caller_address, true),
      to = address(v.transferTo_address);
    events.push(relation(p, from, to, 'call'));
    for (const [j, x] of (v.callValueInfo || []).entries())
      if (x.callValue)
        move(
          { ...p, position: p.position + '/' + j },
          from,
          to,
          x.callValue,
          x.tokenId && x.tokenId !== '_' ? x.tokenId : undefined,
        );
  }
  for (const [i, l] of (info.log || []).entries())
    try {
      events.push(
        ...decodeLog(evtProof(proof, 'log/' + i, l), l, tronAddress, {
          [usdt]: { symbol: 'USDT', decimals: 6 },
          ...metadata,
        }),
      );
    } catch {
      gaps.push('Journal TRON non décodable · ' + i);
    }
  return { proof, events, gaps };
}
export function tron(indexURL = config.tron, nodeURL = config.tronNode): Adapter {
  const indexHeaders =
    new URL(indexURL).origin === new URL(config.tron).origin
      ? headers
      : { 'content-type': 'application/json' };
  const nodeHeaders =
    new URL(nodeURL).origin === new URL(indexURL).origin
      ? indexHeaders
      : { 'content-type': 'application/json' };
  const post = (path: string, data: Data = {}) =>
    request(boundedURL(nodeURL, path), {
      method: 'POST',
      headers: nodeHeaders,
      body: JSON.stringify(data),
    });
  const header = (d: Data): Anchor => {
    const raw = d?.block_header?.raw_data,
      height = raw?.number ?? 0;
    if (
      !raw ||
      !hashPattern.test(d.blockID) ||
      !Number.isSafeInteger(height) ||
      !Number.isSafeInteger(raw.timestamp ?? (height === 0 ? 0 : NaN))
    )
      throw new SourceError('En-tête de bloc TRON illisible.');
    return { height, hash: d.blockID, time: raw.timestamp ?? 0 };
  };
  const reads = new PendingReads();
  const get = (height: number) => post('walletsolidity/getblockbynum', { num: height });
  const block = async (n: number) => header(await get(n));
  return {
    chain: 'tron',
    inspect: tronAccount(nodeURL, indexURL, post, (path, params) =>
      request(boundedURL(indexURL, path, params), { headers: indexHeaders }),
      process.env.TRONSCAN_PUBLIC_NAMES === '0' ? undefined : tronscanNames()),
    providers: {
      index: new URL(indexURL).origin,
      account: new URL(nodeURL).origin,
      detail: new URL(nodeURL).origin,
      transaction: new URL(nodeURL).origin,
      verify: new URL(nodeURL).origin,
    },
    historyStreams: streams,
    block,
    async anchor(at) {
      return atTime(header(await post('walletsolidity/getnowblock')), at, block);
    },
    async history(n, a, c, options, _accountOnly, since) {
      const i = c.stream ? streams.indexOf(c.stream) : Number(c.step || 0);
      if (!streams[i]) throw new SourceError('Index TRON inconnu.');
      const lower = Math.max(options?.after ?? 0, since?.time ?? 0);
      const upper = Math.min(a.time, options?.before ?? a.time);
      if (lower > upper) return { ids: [], next: null, skipped:true };
      const d = await request(
        boundedURL(indexURL, 'v1/accounts/' + n.value + '/' + streams[i], {
          limit: 200,
          only_confirmed: true,
          min_timestamp: lower || undefined,
          max_timestamp: upper,
          fingerprint: c.page,
        }),
        { headers: indexHeaders },
      );
      if (d?.success !== true || !Array.isArray(d.data))
        throw new SourceError('Index TronGrid indisponible · ' + streamLabels[i] + '.');
      const ids = new Set<string>(),
        gaps: string[] = [];
      for (const row of d.data) {
        const tx = row?.txID || row?.transaction_id || row?.tx_id;
        if (typeof tx === 'string' && hashPattern.test(tx)) ids.add(tx.toLowerCase());
        else if (!gaps.length)
          gaps.push(
            'Identifiant de transaction illisible dans l’index TronGrid des ' + streamLabels[i] + '.',
          );
      }
      let page = d.meta?.fingerprint;
      const link = d.meta?.links?.next;
      if (!page && link) {
        try {
          page = new URL(link, indexURL).searchParams.get('fingerprint');
        } catch {}
        if (!page)
          gaps.push('Page suivante illisible dans l’index TronGrid des ' + streamLabels[i] + '.');
      }
      if (page && (typeof page !== 'string' || page === c.page)) {
        gaps.push('Pagination bloquée dans l’index TronGrid des ' + streamLabels[i] + '.');
        page = undefined;
      }
      const next = page
        ? { ...(c.stream ? { stream: c.stream } : { step: i }), page }
        : !c.stream && i + 1 < streams.length
          ? { step: i + 1 }
          : null;
      return { ids: [...ids], next, gaps };
    },
    async verifyEmpty(n, a) {
      const state = await post('walletsolidity/getaccount', { address: n.value, visible: true });
      if (!state || typeof state !== 'object' || Array.isArray(state))
        throw new SourceError('État du compte TRON illisible.');
      if (!Object.keys(state).length)
        return 'Les trois historiques TRON sont vides au bloc de référence. Le nœud ne trouve aucun compte activé à cette adresse dans son état confirmé.';
      if (typeof state.address !== 'string' || tronAddress(state.address) !== n.value)
        throw new SourceError('Le nœud TRON n’a pas confirmé l’état de cette adresse.');
      if (Number.isSafeInteger(state.create_time) && state.create_time > a.time)
        return 'Les trois historiques TRON sont vides au bloc de référence. Le compte a été activé après ce bloc.';
      throw new SourceError(
        'Le compte TRON est activé, mais les trois index ne renvoient aucune transaction au bloc de référence. Historique à revérifier.',
      );
    },
    async transaction(hash) {
      const [t, info] = await Promise.all([
        post('walletsolidity/gettransactionbyid', { value: hash }),
        post('walletsolidity/gettransactioninfobyid', { value: hash }),
      ]);
      if (
        t?.txID !== hash ||
        info?.id !== hash ||
        !Number.isSafeInteger(info.blockNumber) ||
        !t.raw_data?.contract?.length
      )
        throw new SourceError('Transaction ou reçu TRON absent ou incohérent.');
      const b = await reads.get('receipt-block/' + info.blockNumber, () => get(info.blockNumber));
      const anchor = header(b),
        index = b.transactions?.findIndex((tx: Data) => tx.txID === hash) ?? -1;
      if (anchor.height !== info.blockNumber || index < 0)
        throw new SourceError('Le bloc confirmé ne contient pas la transaction TRON demandée.');
      const d = decodeTron(t, info, anchor, index, {}, new URL(nodeURL).hostname);
      if (d.events.length)
        await accountSwaps(d, info.log ?? [], async (factory, args) => {
          const result = await post('walletsolidity/triggerconstantcontract', {
            visible: true,
            owner_address: factory,
            contract_address: factory,
            function_selector: 'getPair(address,address)',
            parameter: args,
          });
          return result.result?.result ? result.constant_result?.[0] : undefined;
        });
      return d;
    },
  };
}
