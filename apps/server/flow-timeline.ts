import { kinds, type Asset, type Relation, type Run } from '../../packages/core/model.ts';
import { readAmountFilter, readFlowAssets, withinFlowAssets, type FlowHistogram } from '../../packages/core/flows.ts';
import type {
  FlowMoment,
  MomentType,
  ReplayChunk,
  ReplayHeader,
} from '../../packages/core/flow-time.ts';
import { readDetail } from '../../packages/core/map-view.ts';
import { flowMap, flowScope, type FlowRequest, type FlowScope } from './flows.ts';
import { graph, getRun } from './case-store.ts';
import { readMapSnapshot } from './map.ts';
import { applyAccountNames } from './profile-names.ts';
import { periodBounds } from './atlas-facts.ts';
import { jsonText, type Conn, type Row, type Store } from './sql.ts';

const invalid = (message: string) => Object.assign(Error(message), { statusCode: 400 });
const validStamp = (v: unknown) =>
  typeof v === 'string' && /^\d+$/.test(v) && Number.isSafeInteger(+v) && +v <= 8640000000000000;
type ReplayAsset = Pick<Asset, 'id' | 'tokenId'>;
export function readReplayAsset(v: Row): ReplayAsset | undefined {
  if (v.asset === undefined && v.tokenId === undefined) return;
  const valid = (s: unknown) => typeof s === 'string' && s.length > 0 && s.length <= 8192;
  if (!valid(v.asset) || (v.tokenId !== undefined && !valid(v.tokenId)))
    throw invalid('Actif de relecture invalide.');
  return { id: v.asset, tokenId: v.tokenId };
}
export function readFlowRequest(v: Row): FlowRequest {
  let detail;
  try {
    detail = readDetail(
      v.mode === 'path' ? 'full' : (v.mode ?? 'auto'),
      JSON.parse(v.groups ?? '{}'),
      v.pin,
      v.near,
    );
  } catch {
    throw invalid('Vue ou groupe de carte invalide.');
  }
  if (v.kind && v.kind !== 'context' && !kinds.includes(v.kind))
    throw invalid('Type de relation inconnu.');
  const dated = v.from !== undefined || v.to !== undefined;
  if (dated && (!validStamp(v.from) || !validStamp(v.to) || +v.from > +v.to))
    throw invalid('Période UTC invalide.');
  const assets = readFlowAssets(v.assets), amountFilter = readAmountFilter(v.amountFilter);
  if (withinFlowAssets(amountFilter, assets) !== amountFilter)
    throw invalid('L’actif du montant doit figurer dans les actifs étudiés.');
  return {
    detail,
    amountFilter, assets,
    kind: v.kind,
    focus: v.focus,
    ...(dated ? { period: { from: +v.from, to: +v.to } } : {}),
  };
}
// Restrict the evidence scan without changing the map's measured totals or spectrum.
export function replayWindow(request: FlowRequest, startAt: unknown): FlowRequest {
  if (startAt === undefined) return request;
  if (!validStamp(startAt) || Number(startAt) <= 0) throw invalid('Position de relecture invalide.');
  const from = Number(startAt);
  if (request.period && (from < request.period.from || from > request.period.to))
    throw invalid('Cette transaction est hors de la période choisie.');
  return { ...request, walletPeriod: request.period ?? null, period: { from, to: request.period?.to ?? 8640000000000000 } };
}
export async function flowHistogram(
  q: Conn,
  dialect: Store['dialect'],
  run: Run,
  request: FlowRequest,
): Promise<FlowHistogram> {
  const s = await flowScope(q, dialect, run, { ...request, walletPeriod: request.period, period: undefined });
  const landing = 'CAST(' + jsonText(dialect, 'e.payload', 'counterpart', 'time') + ' AS BIGINT)';
  const rows = await q.rows(
    'WITH ' +
      [
        ...s.ctes,
        `times(t) AS (SELECT e.ts FROM events e WHERE ${s.proofGate} AND e.ts>0
      UNION ALL SELECT ${landing} FROM events e WHERE ${s.proofGate} AND e.kind='bridge' AND ${landing}>0)`,
        'limits AS (SELECT MIN(t) AS lo,MAX(t) AS hi FROM times)',
      ].join(',') +
      ' SELECT lo,hi,CAST((t-lo)*48/(hi-lo+1) AS INTEGER) AS bin,COUNT(*) AS n FROM times CROSS JOIN limits GROUP BY lo,hi,bin',
    s.args,
  );
  const bins = Array<number>(48).fill(0);
  for (const row of rows) bins[row.bin] = Number(row.n);
  return { from: rows[0]?.lo ?? null, to: rows[0]?.hi ?? null, bins };
}

export function timelineCursor(raw?: string): [number, string] | undefined {
  if (!raw) return;
  try {
    const v = JSON.parse(raw);
    if (
      Array.isArray(v) &&
      v.length === 2 &&
      Number.isSafeInteger(v[0]) &&
      typeof v[1] === 'string' &&
      v[1].length <= 8192
    )
      return [v[0], v[1]];
  } catch {
    /* Invalid cursor below. */
  }
  throw invalid('Position de relecture invalide.');
}
function movement(r: Relation): MomentType {
  const raw = r.proof.raw as
    { type?: string; created?: boolean; program?: string; parsed?: { type?: string } } | undefined;
  if (
    ['eth', 'bsc', 'etc'].includes(r.proof.chain) &&
    r.kind === 'call' &&
    r.to.type === 'contract' &&
    raw?.created === true
  )
    return 'deployment';
  if (
    (r.proof.chain === 'tron' && r.kind === 'operation' && raw?.type === 'AccountCreateContract') ||
    (r.proof.chain === 'sol' &&
      r.kind === 'transfer' &&
      raw?.program === 'system' &&
      ['createAccount', 'createAccountWithSeed'].includes(raw.parsed?.type ?? ''))
  )
    return 'creation';
  return r.kind;
}

export async function timelinePage(
  q: Conn,
  dialect: Store['dialect'],
  s: FlowScope,
  request: FlowRequest,
  cursor?: [number, string],
  asset?: ReplayAsset,
) {
  const args = [...s.args];
  const where = [s.proofGate];
  if (s.period) where.push(periodBounds(dialect, s.period.from, s.period.to).gate);
  if (asset) {
    where.push(`e.kind='transfer' AND e.asset=$${args.push(asset.id)}`);
    const token = jsonText(dialect, 'e.payload', 'asset', 'tokenId');
    where.push(
      asset.tokenId === undefined ? `${token} IS NULL` : `${token}=$${args.push(asset.tokenId)}`,
    );
  }
  if (cursor) where.push(`(e.ts,e.id)>($${args.push(cursor[0])},$${args.push(cursor[1])})`);
  const size = 1024;
  const rows = await q.rows(
    (s.ctes.length ? 'WITH ' + s.ctes.join(',') + ' ' : '') +
      `SELECT e.ts,e.id,e.payload,${s.src} AS src,${s.dst} AS dst FROM event_records e${s.joins}
     WHERE ${where.join(' AND ')} ORDER BY e.ts,e.id LIMIT ${size}`,
    args,
  );
  const moments: FlowMoment[] = [];
  const period = request.period;
  for (const row of rows) {
    const r: Relation = JSON.parse(row.payload);
    const add = (p: Relation['proof'], type: MomentType) => {
      if (
        p.time <= 0 ||
        !Number.isSafeInteger(p.time) ||
        (period && (p.time < period.from || p.time > period.to))
      )
        return;
      const moment: FlowMoment = [
        r.id,
        row.src,
        row.dst,
        p.time,
        p.chain,
        p.height,
        p.index,
        p.tx,
        p.position,
        type,
      ];
      if (r.kind === 'transfer' && r.asset && r.amount !== undefined)
        moment.push(r.amount, r.asset.symbol, r.asset.decimals);
      moments.push(moment);
    };
    add(r.proof, movement(r));
    if (r.kind === 'bridge' && r.counterpart) add(r.counterpart, 'arrival');
  }
  const last = rows.at(-1);
  const next: [number, string] | undefined =
    rows.length === size && last ? [last.ts, last.id] : undefined;
  return { moments, next };
}

// Capture both the projection and the facts under the same repeatable read. Release it before playback.
export async function captureReplay(
  db: Store,
  id: string,
  v: Row,
  send: (chunk: ReplayChunk) => Promise<void>,
) {
  const request = readFlowRequest(v),
    window = replayWindow(request, v.startAt),
    asset = readReplayAsset(v);
  await readMapSnapshot(db, async (q) => {
    const run = await getRun(q, id, false);
    if (!run) throw Object.assign(Error('Dossier introuvable.'), { statusCode: 404 });
    const header: ReplayHeader = { revision: run.graphRevision };
    if (Number(v.graphRevision) !== run.graphRevision) {
      const topology = await graph(q, run, v.focus, v.mode === 'path', request.detail);
      await applyAccountNames(q, db.dialect, id, topology.nodes);
      header.snapshot = { ...(await flowMap(q, db.dialect, run, request)), topology };
    }
    await send(header);
    const s = await flowScope(q, db.dialect, run, window);
    let next: [number, string] | undefined;
    do {
      const page = await timelinePage(q, db.dialect, s, window, next, asset);
      await send({ moments: page.moments });
      next = page.next;
    } while (next);
  }, true);
  await send({ done: true });
}
