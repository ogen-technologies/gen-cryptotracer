import { PendingReads } from '../reads.ts';
import {
  vertex,
  relation,
  nativeAsset,
  type Anchor,
  type Relation,
  type Evidence,
  type Asset,
} from '../../../packages/core/model.ts';
import {
  config,
  rpc,
  atTime,
  evtProof,
  SourceError,
  jobProviders,
  type Adapter,
  type Decoded,
  type Data,
} from './base.ts';
import { solSignals, loadWormAccounts, W_SOL } from './protocols.ts';
import { nativeSolWraps, solSwaps, type SolInstruction } from './swaps.ts';
import { base58 } from '@scure/base';
import { solanaAccount } from './solana-account.ts';
export const tokenPrograms = [
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
];
const call = (method: string, params: unknown[]) => rpc(config.sol, method, params);
const version = Number(process.env.SOL_TRANSACTION_VERSION || 1);
export function solInstructions(t: Data) {
  const all: SolInstruction[] = [];
  for (const [i, ix] of t.transaction.message.instructions.entries()) {
    all.push({ ix, pos: 'ix/' + i, outer: ix });
    const stack: ({ program: string; pos: string } | undefined)[] = [
      undefined,
      { program: ix.programId, pos: 'ix/' + i },
    ];
    for (const [j, inner] of (
      t.meta?.innerInstructions?.find((g: Data) => g.index === i)?.instructions || []
    ).entries()) {
      const depth = inner.stackHeight;
      const knownDepth = Number.isSafeInteger(depth) && depth >= 2 && depth <= stack.length;
      all.push({
        ix: inner,
        pos: 'ix/' + i + '/' + j,
        outer: ix,
        parent: knownDepth ? stack[depth - 1]?.program : undefined,
        parentPos: knownDepth ? stack[depth - 1]?.pos : undefined,
      });
      if (knownDepth) {
        stack.length = depth;
        stack.push({ program: inner.programId, pos: 'ix/' + i + '/' + j });
      } else stack.length = 2;
    }
  }
  return all;
}
export function decodeSol(t: Data, b: Anchor, index: number | null = null) {
  const hash = t.transaction.signatures[0],
    msg = t.transaction.message;
  const proof: Evidence = {
    chain: 'sol',
    tx: hash,
    height: t.slot,
    blockHash: b.hash,
    time: b.time,
    index,
    source: 'Solana RPC',
    position: 'tx',
    raw: {
      err: t.meta?.err,
      fee: t.meta?.fee,
      feePayer: msg.accountKeys?.[0]?.pubkey ?? msg.accountKeys?.[0],
    },
  };
  const events: Relation[] = [],
    gaps: string[] = [];
  if (!t.meta)
    return { proof, events, gaps: ['Métadonnées de transaction Solana indisponibles.'], signals: [] };
  if (t.meta.err) return { proof, events, gaps, signals: [] };
  const balances = new Map<string, Data>(),
    address = (v: string) => vertex('sol', v);
  for (const row of [...(t.meta.postTokenBalances || []), ...(t.meta.preTokenBalances || [])]) {
    const key = msg.accountKeys[row.accountIndex];
    if (key) balances.set(key.pubkey || key, row);
  }
  const owner = (v: string) => address(balances.get(v)?.owner || v);
  const txNode = vertex('sol', hash, 'transaction');
  const delegates = new Map<string, string>();
  const instructions = solInstructions(t);
  for (const { ix, pos, parent } of instructions) {
    const info = ix.parsed?.info || {},
      type = ix.parsed?.type,
      p = evtProof(proof, pos, ix);
    const who = info.authority || info.multisigAuthority || info.owner || info.source || info.from;
    if (ix.programId)
      events.push(
        relation(
          p,
          parent ? vertex('sol', parent, 'contract') : who ? address(who) : txNode,
          vertex('sol', ix.programId, 'contract'),
          'call',
        ),
      );
    if (
      ix.programId === W_SOL &&
      ix.data &&
      [2, 3].includes(base58.decode(ix.data)[0]) &&
      !ix.postedVaa
    )
      gaps.push('Preuve de réception Wormhole absente · ' + pos);
    if (
      ix.program === 'system' &&
      ['transfer', 'transferWithSeed', 'createAccount', 'createAccountWithSeed'].includes(type)
    ) {
      if (info.source && (info.destination || info.newAccount) && info.lamports !== undefined)
        events.push(
          relation(
            p,
            address(info.source),
            address(info.destination || info.newAccount),
            'transfer',
            nativeAsset('sol'),
            String(info.lamports),
          ),
        );
    }
    if (
      type === 'withdraw' &&
      ['stake', 'vote'].includes(ix.program) &&
      info.destination &&
      info.lamports !== undefined &&
      (info.stakeAccount || info.voteAccount)
    )
      events.push(
        relation(
          p,
          address(info.stakeAccount || info.voteAccount),
          address(info.destination),
          'transfer',
          nativeAsset('sol'),
          String(info.lamports),
        ),
      );
    if (!tokenPrograms.includes(ix.programId)) continue;
    if (!ix.parsed) {
      gaps.push('Instruction de jeton non décodée · ' + pos);
      continue;
    }
    const source = info.source || info.account,
      dest = info.destination || info.account;
    const row = balances.get(source) || balances.get(dest),
      mint = info.mint || row?.mint;
    const asset: Asset | undefined = mint
      ? {
          id: 'sol:' + mint,
          symbol: 'SPL',
          decimals: info.tokenAmount?.decimals ?? row?.uiTokenAmount?.decimals ?? null,
        }
      : undefined;
    const amount = info.amount ?? info.tokenAmount?.amount;
    if (
      ['initializeAccount', 'initializeAccount2', 'initializeAccount3'].includes(type) &&
      info.account &&
      info.owner
    )
      balances.set(info.account, {
        ...balances.get(info.account),
        owner: info.owner,
        mint: info.mint,
      });
    if (type === 'setAuthority' && info.authorityType === 'accountOwner' && info.account)
      balances.set(info.account, { ...balances.get(info.account), owner: info.newAuthority });
    if (
      ['transfer', 'transferChecked', 'transferCheckedWithFee'].includes(type) &&
      source &&
      dest &&
      amount !== undefined
    ) {
      if (!balances.get(source)?.owner || !balances.get(dest)?.owner)
        gaps.push('Propriétaire historique de compte de jetons indisponible · ' + pos);
      events.push(relation(p, owner(source), owner(dest), 'transfer', asset, String(amount)));
    } else if (['approve', 'approveChecked'].includes(type) && source && info.delegate) {
      delegates.set(source, info.delegate);
      events.push(
        relation(
          p,
          owner(source),
          address(info.delegate),
          'approval',
          asset,
          amount === undefined ? undefined : String(amount),
        ),
      );
    } else if (type === 'revoke' && source) {
      const delegate = info.delegate || delegates.get(source);
      if (delegate)
        events.push(relation(p, owner(source), address(delegate), 'approval', asset, '0'));
      else gaps.push('Délégataire antérieur à la révocation indisponible · ' + pos);
      delegates.delete(source);
    } else if (
      ['mintTo', 'mintToChecked', 'burn', 'burnChecked'].includes(type) &&
      amount !== undefined
    ) {
      const virtual = vertex('sol', 'émission/' + hash + '/' + pos, 'script'),
        burn = type.startsWith('burn');
      events.push(
        relation(
          p,
          burn ? owner(source) : virtual,
          burn ? virtual : owner(dest),
          'transfer',
          asset,
          String(amount),
        ),
      );
    }
  }
  if (
    t.meta.preBalances?.length === msg.accountKeys.length &&
    t.meta.postBalances?.length === msg.accountKeys.length
  ) {
    const keys = msg.accountKeys.map((k: Data | string) => (typeof k === 'string' ? k : k.pubkey));
    const residual = new Map<string, bigint>(
      keys.map((key: string, i: number) => [
        key,
        BigInt(t.meta.postBalances[i]) - BigInt(t.meta.preBalances[i]),
      ]),
    );
    const add = (key: string, delta: bigint) => residual.set(key, (residual.get(key) || 0n) + delta);
    add(keys[0], BigInt(t.meta.fee || 0));
    for (const e of events)
      if (e.asset?.id === 'sol:native' && e.amount !== undefined) {
        add(e.from.value, BigInt(e.amount));
        add(e.to.value, -BigInt(e.amount));
      }
    if ([...residual.values()].some((v) => v !== 0n))
      gaps.push('Variation de solde SOL sans contrepartie établie par les instructions.');
  }
  if (t.meta.innerInstructions === null) gaps.push('Instructions internes indisponibles.');
  const snapshots: NonNullable<Decoded['balances']> = [];
  const keys = msg.accountKeys.map((k: Data | string) => (typeof k === 'string' ? k : k.pubkey));
  for (const phase of ['before', 'after'] as const) {
    const native = phase === 'before' ? t.meta.preBalances : t.meta.postBalances;
    const tokens = phase === 'before' ? t.meta.preTokenBalances : t.meta.postTokenBalances;
    for (const [i, v] of (native ?? []).entries())
      if (keys[i] && /^\d+$/.test(String(v)))
        snapshots.push({
          asset: 'sol:native',
          account: vertex('sol', keys[i]).id,
          phase,
          amount: String(v),
        });
    for (const v of tokens ?? [])
      if (keys[v.accountIndex] && /^\d+$/.test(v.uiTokenAmount?.amount))
        snapshots.push({
          asset: 'sol:' + v.mint,
          account: keys[v.accountIndex],
          phase,
          amount: v.uiTokenAmount.amount,
        });
  }
  const involved = new Map<string, number>();
  for (const e of events.filter((e) => e.kind === 'transfer')) {
    const info = (e.proof.raw as Data)?.parsed?.info ?? {};
    for (const key of new Set([info.source, info.destination, info.account].filter(Boolean)))
      involved.set(key, (involved.get(key) ?? 0) + 1);
  }
  for (const e of events) {
    const ix = e.proof.raw as Data,
      dest = ix?.parsed?.info?.destination;
    if (ix?.programId !== tokenPrograms[1] || !dest || !e.amount || !e.asset) continue;
    if (
      involved.get(dest) !== 1 ||
      gaps.some((v) => v.includes('non décodée') || v.includes('internes indisponibles'))
    )
      continue;
    const rows = snapshots.filter((v) => v.account === dest && v.asset === e.asset!.id);
    const pre = rows.find((v) => v.phase === 'before'),
      post = rows.find((v) => v.phase === 'after');
    if (!pre || !post) continue;
    const credit = BigInt(post.amount) - BigInt(pre.amount);
    if (credit >= 0n && credit <= BigInt(e.amount)) e.credited = credit.toString();
  }
  const d = { proof, events, gaps, balances: snapshots, signals: solSignals(proof, t) };
  nativeSolWraps(d, instructions, tokenPrograms[0], t);
  solSwaps(d, instructions, tokenPrograms);
  return d;
}
export function solana(): Adapter {
  let ownerCoverageTime: number | undefined;
  const blocks = new PendingReads();
  const block = async (slot: number): Promise<Anchor> => {
    const b = await call('getBlock', [
      slot,
      {
        commitment: 'finalized',
        transactionDetails: 'none',
        rewards: false,
        maxSupportedTransactionVersion: version,
      },
    ]);
    if (!b || b.blockTime === null) throw new SourceError('Bloc Solana absent des archives.');
    return { height: slot, hash: b.blockhash, time: b.blockTime * 1000 };
  };
  return {
    chain: 'sol',
    providers: jobProviders(config.sol),
    inspect: solanaAccount(config.sol, tokenPrograms, call),
    block,
    async anchor(at) {
      const slot = await call('getSlot', [{ commitment: 'finalized' }]);
      return atTime(await block(slot), at, async (n) => {
        const [s] = await call('getBlocksWithLimit', [n, 1, { commitment: 'finalized' }]);
        return block(s);
      });
    },
    async history(n, a, c, options, accountOnly, since) {
      if (!accountOnly && process.env.SOL_OWNER_HISTORY === '1') {
        const period = {
          ...(options?.after != null ? { gte: Math.floor(options.after / 1000) } : {}),
          ...(options?.before != null ? { lte: Math.floor(options.before / 1000) } : {}),
        };
        const d = await call('getTransactionsForAddress', [
          n.value,
          {
            transactionDetails: 'signatures',
            sortOrder: 'desc',
            limit: 100,
            filters: {
              slot: { lte: a.height, ...(since ? { gte: since.height } : {}) },
              status: 'succeeded',
              tokenAccounts: 'all',
              ...(Object.keys(period).length ? { blockTime: period } : {}),
            },
            ...(c.token ? { paginationToken: c.token } : {}),
          },
        ]);
        if (!d.paginationToken && options?.after != null && ownerCoverageTime === undefined) {
          try {
            const t = await call('getBlockTime', [111491819]);
            if (t != null) ownerCoverageTime = Number(t) * 1000;
          } catch {
            /* The index can omit times for archived slots. */
          }
        }
        const early =
          options?.after == null ||
          ownerCoverageTime === undefined ||
          options.after < ownerCoverageTime;
        return {
          ids: d.data.map((t: Data) => t.signature),
          next: d.paginationToken ? { token: d.paginationToken } : null,
          limitations:
            !d.paginationToken && early
              ? ['Métadonnées historiques de propriétaire SPL incomplètes avant le slot 111491819.']
              : [],
        };
      }
      let accounts: string[] = c.accounts || (accountOnly ? [n.value] : []),
        gaps: string[] = [];
      if (!accounts.length) {
        accounts = [n.value];
        for (const programId of tokenPrograms) {
          const d = await call('getTokenAccountsByOwner', [
            n.value,
            { programId },
            { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, commitment: 'finalized' },
          ]);
          for (const x of d.value) accounts.push(x.pubkey);
        }
        accounts = [...new Set(accounts)];
        gaps = ['Le RPC public ne répertorie pas les comptes de jetons déjà fermés.'];
      }
      const i = c.i || 0;
      const list = await call('getSignaturesForAddress', [
        accounts[i],
        { limit: 100, commitment: 'finalized', ...(c.before ? { before: c.before } : {}) },
      ]);
      // Newly discovered token accounts have no previous baseline of their own.
      const floor = since && (accounts[i] === n.value || since.accounts?.includes(accounts[i]))
        ? since.height : 0;
      const next =
        list.length === 100 && list.at(-1).slot >= floor
          ? { accounts, i, before: list.at(-1).signature }
          : i + 1 < accounts.length
            ? { accounts, i: i + 1 }
            : null;
      return {
        ids: list.filter((t: Data) => t.slot <= a.height && t.slot >= floor && !t.err).map((t: Data) => t.signature),
        next,
        limitations: gaps,
        ...(!next ? { accounts } : {}),
      };
    },
    async transaction(hash) {
      const t = await call('getTransaction', [
        hash,
        { commitment: 'finalized', encoding: 'jsonParsed', maxSupportedTransactionVersion: version },
      ]);
      if (!t) throw new SourceError('Transaction Solana absente des archives.');
      if (t.transaction?.signatures?.[0] !== hash || !Number.isSafeInteger(t.slot) || t.slot < 0)
        throw new SourceError('Le reçu Solana ne correspond pas à la signature demandée.');
      const b = await blocks.get('signatures/' + t.slot, () => call('getBlock', [
        t.slot,
        {
          commitment: 'finalized',
          transactionDetails: 'signatures',
          rewards: false,
          maxSupportedTransactionVersion: version,
        },
      ]));
      const index = Array.isArray(b?.signatures) ? b.signatures.indexOf(hash) : -1;
      if (!Number.isSafeInteger(b?.blockTime) || b.blockTime < 0 ||
          typeof b.blockhash !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(b.blockhash) ||
          base58.decode(b.blockhash).length !== 32)
        throw new SourceError('Bloc Solana finalisé indisponible ou incohérent.');
      if (index < 0 || b.signatures.lastIndexOf(hash) !== index)
        throw new SourceError('La signature ne figure pas de façon unique dans le bloc Solana finalisé.');
      await loadWormAccounts(t);
      return decodeSol(
        t,
        { height: t.slot, hash: b.blockhash, time: b.blockTime * 1000 },
        index,
      );
    },
  };
}
