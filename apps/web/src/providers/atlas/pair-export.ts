import type { PairDetail, PairExportPart } from '../../../../../packages/core/flows.ts';
import { readAmountFilter, readFlowAssets } from '../../../../../packages/core/flows.ts';
import type { ResourceReader } from './actions/observe.action.ts';
import { receiveStream } from './replay.ts';

// Offline archives are immutable and expose the same paged reads as the live application.
async function archivePages(path: string, params: URLSearchParams, signal: AbortSignal,
  read: ResourceReader, receive: (part: PairExportPart) => void) {
  const page = new URLSearchParams(params);
  page.set('limit', '100');
  let events = 0, bitcoin = 0;
  for (;;) {
    signal.throwIfAborted();
    page.set('offset', String(events));
    page.set('btcOffset', String(bitcoin));
    const data = await read<PairDetail>(path + '?' + page, signal);
    signal.throwIfAborted();
    if (!events && !bitcoin) receive({ summary: data });
    receive({ proofs: data.proofs });
    events += data.proofs.length;
    if (data.bitcoin) {
      receive({ bitcoin: data.bitcoin.proofs });
      bitcoin += data.bitcoin.proofs.length;
    }
    if (events === data.pair.events && bitcoin === (data.bitcoin?.shared ?? 0)) break;
    if (!data.proofs.length && !data.bitcoin?.proofs.length) throw Error('Export incomplet.');
  }
}

// Keep binary chunks outside Vue. A download is only offered after both counts have been verified.
export async function pairFile(base: string, params: URLSearchParams, signal: AbortSignal,
  progress: (count: number, total?: number) => void, offline?: ResourceReader) {
  const path = base + '/flows/pair';
  const proofs: BlobPart[] = [], receipts: BlobPart[] = [];
  let summary: PairDetail | undefined;
  let events = 0, bitcoin = 0;
  function append(parts: BlobPart[], batch: unknown[]) {
    if (!batch.length) return;
    if (parts.length) parts.push(',');
    parts.push(new Blob([batch.map(v => JSON.stringify(v)).join(',')]));
  }
  function receive(part: PairExportPart) {
    if ('summary' in part) summary = part.summary;
    if ('proofs' in part) {
      append(proofs, part.proofs);
      events += part.proofs.length;
    }
    if ('bitcoin' in part) {
      append(receipts, part.bitcoin);
      bitcoin += part.bitcoin.length;
    }
    progress(events + bitcoin, summary && summary.pair.events + (summary.bitcoin?.shared ?? 0));
  }
  if (offline) await archivePages(path, params, signal, offline, receive);
  else await receiveStream<PairExportPart>(path + '/export?' + params, signal, receive);
  signal.throwIfAborted();
  const data = summary as PairDetail | undefined;
  if (!data || events !== data.pair.events || bitcoin !== (data.bitcoin?.shared ?? 0))
    throw Error('Export incomplet.');
  const criteria = {
    scope: base,
    ...Object.fromEntries(params),
    assets: readFlowAssets(params.get('assets') ?? undefined),
    amountFilter: readAmountFilter(params.get('amountFilter') ?? undefined),
  };
  const head = JSON.stringify({ ...data, criteria, proofs: undefined, bitcoin: undefined });
  const result: BlobPart[] = [head.slice(0, -1), ',"proofs":[', ...proofs, ']'];
  if (data.bitcoin) {
    const btc = JSON.stringify({ ...data.bitcoin, proofs: undefined });
    result.push(',"bitcoin":', btc.slice(0, -1), ',"proofs":[', ...receipts, ']}');
  }
  result.push('}');
  return new Blob(result, { type: 'application/json' });
}
