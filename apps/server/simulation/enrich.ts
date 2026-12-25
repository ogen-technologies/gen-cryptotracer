import { pauseScenario, scenarioCapacityMessage } from '../storage/capacity.ts';
import { admitted, excluded } from '../storage/exclusions.ts';
import {
  vertex,
  type Anchor,
  type Options,
  type Relation,
  type Vertex,
} from '../../../packages/core/model.ts';
import { creditedAmount } from '../../../packages/core/money.ts';
import type { Adapter, Decoded, Data } from '../adapters/base.ts';
import { SourceError } from '../adapters/transport.ts';
import { outpoint } from '../../../packages/core/outpoint.ts';
import { evidenceOrder } from '../chronology.ts';
import { leaseMs } from '../jobs.ts';
import { readReceipt } from '../receipt-data.ts';
import { readScope, waitForRead, type PendingReads } from '../reads.ts';
import type { Store } from '../sql.ts';
import { transfer, type Move } from './index.ts';
import { archived, simulation } from './reads.ts';
import {
  prepareCopy,
  publishPage,
  stopAtLimit,
  type Ticket,
  type Checkpoint,
  type CollectedPage,
} from './enrichment-store.ts';

async function loadReceipt(
  db: Store,
  t: Ticket,
  adapter: Adapter,
  reads: PendingReads,
  scope: Move,
  tx: string,
  gaps: Set<string>,
) {
  const [r] = await db.rows(
    'SELECT data FROM sim_receipts WHERE version=$1 AND chain=$2 AND tx=$3',
    [t.version, t.chain, tx],
  );
  const cached = readReceipt(r?.data, t.chain, tx);
  const reusable =
    cached &&
    !cached.gaps?.length &&
    !(tx === scope.at.tx && (scope.missingTokenSource || scope.missingTokenDestination)) &&
    !cached.events.some(
      (e) =>
        e.kind === 'transfer' && e.asset?.id === scope.asset.id && creditedAmount(e) === undefined,
    );
  let d: Decoded;
  try {
    d = reusable
      ? cached
      : await reads.get('enrichment/receipt/' + t.chain + '/' + scope.at.blockHash + '/' + tx, () =>
          adapter.transaction(tx),
        );
  } catch (e) {
    if (e instanceof SourceError && !e.retry && /HTTP (404|410)\b/.test(e.message)) {
      gaps.add('Reçu indisponible pour ' + tx + '.');
      return cached ? { data: cached, fresh: false } : undefined;
    }
    throw e;
  }
  const p = d.proof,
    cut = scope.at;
  if (
    p.chain !== t.chain ||
    p.tx !== vertex(t.chain, tx, 'transaction').value ||
    !Number.isSafeInteger(p.height) ||
    !p.blockHash ||
    (p.height === cut.height && p.blockHash !== cut.blockHash) ||
    (cached && (cached.proof.blockHash !== p.blockHash || cached.proof.height !== p.height))
  )
    throw Error('Le reçu ne correspond pas à la branche archivée.');
  return { data: d, fresh: !reusable, newlyRead: !cached };
}
function scopedEvents(d: Decoded, scope: Move, options: Options, c: Checkpoint, forward: boolean) {
  const p = d.proof,
    key = forward ? scope.credit : scope.debit;
  const spend =
    forward &&
    p.chain === 'btc' &&
    d.events.some((e) => {
      const raw = e.proof.raw as { txid?: string; vout?: number };
      return e.proof.position.startsWith('vin/') && outpoint(raw?.txid, raw?.vout) === scope.credit;
    });
  const selected = d.events.filter((e) => {
    if (
      e.proof.chain !== p.chain ||
      e.proof.tx !== p.tx ||
      e.proof.blockHash !== p.blockHash ||
      e.proof.height !== p.height
    )
      throw Error('Mouvement incompatible avec son reçu.');
    if (
      e.asset?.id !== scope.asset.id ||
      e.kind !== 'transfer' ||
      !e.amount ||
      !/^\d+$/.test(e.amount) ||
      BigInt(e.amount) < BigInt(options.minAmounts[scope.asset.id] ?? '0')
    )
      return false;
    if (p.chain === 'btc' && c.inputOutputs?.[p.tx]?.includes(e.proof.position)) return true;
    if (e.id === scope.id) return true;
    const m = transfer(e);
    if (
      spend &&
      p.height >= scope.at.height &&
      (e.proof.position.startsWith('vout/') || m?.debit === scope.credit)
    )
      return true;
    if (!m || (m.debit !== key && m.credit !== key)) return false;
    return (forward ? 1 : -1) * evidenceOrder(e.proof, scope.at) > 0;
  });
  const ids = new Set(selected.map((e) => e.id));
  for (const swap of d.conversions ?? []) {
    const next = forward ? swap.output : swap.input;
    if (!ids.has(forward ? swap.input : swap.output) || ids.has(next)) continue;
    const leg = d.events.find((e) => e.id === next);
    if (
      leg?.asset &&
      (!options.assets.length || options.assets.includes(leg.asset.id)) &&
      BigInt(leg.amount ?? 0) >= BigInt(options.minAmounts[leg.asset.id] ?? 0)
    ) {
      selected.push(leg);
      ids.add(next);
    }
  }
  return selected;
}
async function readPage(
  db: Store,
  adapter: Adapter,
  t: Ticket,
  reads: PendingReads,
  signal: AbortSignal,
): Promise<CollectedPage> {
  const start = Date.now(),
    c: Checkpoint = JSON.parse(t.cursor);
  const base = await simulation(db, t.run, t.sim);
  await prepareCopy(db, t, base.version, c);
  const obligation = await archived(db, t.version, t.event);
  const scope = transfer(obligation);
  if (!scope) throw Error('Débit de cette branche indisponible.');
  const { chain } = t,
    node: Vertex = JSON.parse(t.node),
    o = base.coverage.options;
  const cut = scope.at,
    ceiling = { height: cut.height, hash: cut.blockHash, time: cut.time };
  const blocked = await excluded(db, t.run);
  if (blocked.has(node.id) || !admitted(obligation, blocked))
    throw Error('Cette branche est exclue.');
  const forward = base.direction === 'forward';
  const pin =
    base.coverage.anchors[chain] ??
    c.anchor ??
    (forward ? await adapter.anchor(base.created) : undefined);
  if (pin) c.anchor = pin;
  if (pin && ceiling.height > pin.height)
    throw Error('La dépense dépasse le bloc de référence archivé.');
  const verify = async () => {
    const pins = pin && pin.height !== cut.height ? [pin, ceiling] : [pin ?? ceiling];
    for (const p of pins) {
      const block = await reads.get('enrichment/block/' + chain + '/' + p.height, () =>
        adapter.block(p.height),
      );
      if (block.hash !== p.hash || (p.height === cut.height && block.hash !== cut.blockHash))
        throw Error(
          'Réorganisation de chaîne au bloc de référence. Les preuves archivées sont conservées.',
        );
    }
    c.verified = Date.now();
  };
  const gaps = new Set<string>();
  const batch: { data: Decoded; events: Relation[] }[] = [];
  let scanned = 0,
    fresh = 0;
  const saved = structuredClone(c);
  const caseDuration =
    o.maxSeconds === null
      ? Infinity
      : o.maxSeconds * 1000 - (base.coverage.elapsedMs ?? 0) - c.spentMs;
  const expire = Math.min(caseDuration, t.remainingMs ?? Infinity);
  const deadline =
    Number.isFinite(expire) && expire > 0 && expire < 2_147_483_647
      ? AbortSignal.timeout(expire)
      : undefined;
  const expired = () => expire <= Date.now() - start;
  try {
    await readScope.run(deadline ? AbortSignal.any([signal, deadline]) : signal, async () => {
      if (expired()) {
        if (expire === caseDuration)
          stopAtLimit(c, gaps, 'Durée maximale de collecte ciblée atteinte.');
        return;
      }
      if (o.maxEvents !== null && base.coverage.events + Number(t.added) >= o.maxEvents)
        return stopAtLimit(c, gaps, 'Nombre maximal de relations atteint.');
      if (Date.now() - c.verified > 60_000) await verify();
      if (!c.initiated) {
        c.initiated = true;
        c.pending = [cut.tx];
        if (chain === 'sol')
          c.history = forward
            ? scope.missingTokenDestination
              ? null
              : {}
            : scope.missingTokenSource
              ? null
              : { before: cut.tx };
        if (chain === 'btc') {
          c.history = forward && cut.position.startsWith('vout/') ? {} : null;
          if (!forward && cut.position.startsWith('vin/')) {
            const raw = obligation.proof.raw as { txid?: string; vout?: number };
            if (raw?.txid && raw.vout !== undefined) {
              c.inputOutputs = { [raw.txid]: ['vout/' + raw.vout] };
              c.pending.push(raw.txid);
            }
          }
        }
      }
      if (!c.pending.length && c.history !== null) {
        let account = node;
        if (chain === 'sol' && scope.asset.id !== 'sol:native')
          account = vertex(chain, JSON.parse(forward ? scope.credit : scope.debit)[1]);
        const page = await waitForRead(
          adapter.history(
            account,
            forward ? pin! : ceiling,
            c.history,
            {
              ...o,
              direction: forward ? 'out' : 'in',
              kinds: ['transfer'],
              assets: [scope.asset.id],
              before: forward ? o.before : Math.min(cut.time, o.before ?? cut.time),
              after: forward ? Math.max(cut.time, o.after ?? cut.time) : o.after,
            },
            true,
          ),
        );
        if (page.next && JSON.stringify(c.history) === JSON.stringify(page.next))
          throw Error('Pagination bloquée chez la source.');
        c.history = page.next;
        c.pending = [...new Set(page.ids.filter((id) => id && !(c.fetched ?? []).includes(id)))];
        for (const g of [...(page.gaps ?? []), ...(page.limitations ?? [])]) gaps.add(g);
      }
      const hashes = c.pending.splice(0, t.width);
      const responses = await Promise.allSettled(
        hashes.map((tx) => loadReceipt(db, t, adapter, reads, scope, tx, gaps)),
      );
      const receipts = responses.map((response) => {
        if (response.status === 'rejected') throw response.reason;
        return response.value;
      });
      if (base.research) c.fetched = [...(c.fetched ?? []), ...hashes];
      const blockChecks = new Map<number, Promise<Anchor>>();
      for (const receipt of receipts) {
        if (!receipt) continue;
        const d = receipt.data;
        scanned++;
        if (receipt.newlyRead) fresh++;
        const p = d.proof;
        if (
          (forward ? p.height < cut.height || p.height > pin!.height : p.height > cut.height) ||
          (o.after !== null && p.time < o.after) ||
          (o.before !== null && p.time > o.before)
        )
          continue;
        if (
          p.height === cut.height &&
          p.tx !== cut.tx &&
          p.index !== null &&
          cut.index !== null &&
          (forward ? p.index < cut.index : p.index > cut.index)
        )
          continue;
        const events = scopedEvents(d, scope, o, c, forward).filter((e) => admitted(e, blocked));
        if (
          (forward ? scope.missingTokenDestination : scope.missingTokenSource) &&
          p.tx === cut.tx
        ) {
          const debit = events.find((e) => e.id === scope.id);
          const documented = debit && transfer(debit);
          if (
            documented &&
            !(forward ? documented.missingTokenDestination : documented.missingTokenSource)
          )
            c.history = forward ? {} : { before: cut.tx };
          else
            gaps.add(
              forward
                ? 'Le reçu ne précise pas le compte de jetons SPL crédité.'
                : 'Le reçu ne précise pas le compte de jetons SPL débité.',
            );
        }
        if (!forward && chain === 'btc' && p.tx === cut.tx && cut.position.startsWith('vout/')) {
          for (const input of events.filter((e) => e.proof.position.startsWith('vin/'))) {
            const raw = input.proof.raw as { txid: string; vout: number };
            c.inputOutputs ??= {};
            if (!c.inputOutputs[raw.txid]) {
              c.inputOutputs[raw.txid] = [];
              c.pending.push(raw.txid);
            }
            c.inputOutputs[raw.txid].push('vout/' + raw.vout);
          }
        }
        const hasBalance = d.balances?.some(
          (b) =>
            b.asset === scope.asset.id &&
            JSON.stringify([b.asset, b.account]) === (forward ? scope.credit : scope.debit),
        );
        if (events.length || hasBalance || p.tx === cut.tx) {
          if (receipt.fresh && p.height !== cut.height) {
            let check = blockChecks.get(p.height);
            if (!check) {
              check = reads.get('enrichment/block/' + chain + '/' + p.height, () =>
                adapter.block(p.height),
              );
              blockChecks.set(p.height, check);
            }
            if ((await check).hash !== p.blockHash)
              throw Error('Le bloc historique du reçu a changé.');
          }
          batch.push({ data: d, events });
          for (const g of d.gaps ?? []) gaps.add(g);
        }
      }
      if (!c.pending.length && !c.history) await verify();
    });
  } catch (e) {
    if (!deadline?.aborted || signal.aborted) throw e;
    if (expire === caseDuration)
      stopAtLimit(c, gaps, 'Durée maximale de collecte ciblée atteinte.');
    else {
      for (const key of Object.keys(c)) delete (c as unknown as Data)[key];
      Object.assign(c, saved);
      batch.length = 0;
    }
  }
  signal.throwIfAborted();
  const duration = Date.now() - start;
  c.spentMs += duration;
  return { base, node, checkpoint: c, gaps, batch, scanned, fresh, duration };
}
export async function collectEnrichment(
  db: Store,
  adapter: Adapter,
  t: Ticket,
  reads: PendingReads,
  shutdown?: AbortSignal,
  defer?: (origin: string, ms: number) => void,
) {
  const owner = new AbortController();
  const started = Date.now();
  const signal = shutdown ? AbortSignal.any([owner.signal, shutdown]) : owner.signal;
  const ids = [t.sim, t.event, t.token];
  const owned = 'sim=$1 AND event=$2 AND token=$3 AND NOT EXISTS(SELECT 1 FROM case_deletions WHERE run=$4)';
  let heartbeat = false,
    renewed = Date.now();
  const monitor = setInterval(async () => {
    if (heartbeat) return;
    heartbeat = true;
    try {
      if (Date.now() - renewed > leaseMs / 3) {
        if (
          !(
            await db.rows(
              'UPDATE sim_enrichments SET wake=$5 WHERE ' + owned + ' RETURNING sim',
              [...ids, t.run, Date.now() + leaseMs],
            )
          ).length
        )
          owner.abort();
        renewed = Date.now();
      } else if (
        !(
          await db.rows('SELECT 1 FROM sim_enrichments WHERE ' + owned, [...ids, t.run])
        ).length
      )
        owner.abort();
    } catch {
      owner.abort();
    } finally {
      heartbeat = false;
    }
  }, 350);
  try {
    const page = await readScope.run(signal, () => readPage(db, adapter, t, reads, signal));
    signal.throwIfAborted();
    await publishPage(db, t, page);
  } catch (e) {
    if ((e as Error).message === scenarioCapacityMessage) {
      await db.atomic(async (q) => {
        if (db.dialect === 'pg') {
          await q.rows('SELECT id FROM runs WHERE id=$1 FOR UPDATE', [t.run]);
          await q.rows('SELECT id FROM simulations WHERE id=$1 FOR UPDATE', [t.sim]);
        }
        const owned = await q.rows(
          'SELECT 1 FROM sim_enrichments WHERE sim=$1 AND event=$2 AND token=$3' +
            (db.dialect === 'pg' ? ' FOR UPDATE' : ''),
          ids,
        );
        if (owned.length) await pauseScenario(q, t.sim);
      });
    } else if (signal.aborted) {
      await db.rows(
        "UPDATE sim_enrichments SET state='queued',token=NULL,wake=0 WHERE sim=$1 AND event=$2 AND token=$3",
        ids,
      );
    } else {
      const retry = e instanceof SourceError ? e.retry : 0;
      if (retry && e instanceof SourceError && e.origin) defer?.(e.origin, retry);
      const again = retry > 0;
      const checkpoint: Checkpoint = JSON.parse(t.cursor);
      checkpoint.spentMs += Date.now() - started;
      const backoff = Math.max(retry, Math.min(300_000, 1000 * 2 ** Math.min(t.attempt, 9)));
      await db.atomic(async (q) => {
        const owned = await q.rows(
          'UPDATE sim_enrichments SET state=$4,message=$5,token=NULL,wake=$6,attempt=attempt+1,updated=$7,cursor=$8 WHERE sim=$1 AND event=$2 AND token=$3 RETURNING sim',
          [
            ...ids,
            again ? 'queued' : 'failed',
            (e as Error).message,
            again ? Date.now() + backoff : 0,
            Date.now(),
            JSON.stringify(checkpoint),
          ],
        );
        if (owned.length && t.settings) {
          const key = JSON.parse(t.settings).investigation;
          await q.rows('UPDATE sim_investigations SET elapsed=elapsed+$3 WHERE run=$1 AND id=$2', [
            t.run,
            key,
            Date.now() - started,
          ]);
          if (!again)
            await q.rows(
              "UPDATE sim_investigations SET paused=1,reason='failed' WHERE run=$1 AND id=$2",
              [t.run, key],
            );
        }
      });
    }
  } finally {
    clearInterval(monitor);
    owner.abort();
  }
}
