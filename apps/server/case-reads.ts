import { evidencedPath } from './connections.ts';
import { folderScenario } from './simulation/reads.ts';
import { readBookmarks } from './bookmarks.ts';
import { tagSearchKey, type LayerTag } from '../../packages/core/node-tags.ts';
import { receiptScope } from './receipt-coverage.ts';
import { emptySection, type ProfilePart } from '../../packages/core/account-profile.ts';
import { readAccountSection } from './profile-reads.ts';
import { applyAccountNames, matchingAccountNames } from './profile-names.ts';
import { matchesBlock, readReceipt } from './receipt-data.ts';
import { allChains, kinds, type Kind, type Run, type Vertex } from '../../packages/core/model.ts';
import { matchingPublicLabels, type PublicLabel } from '../../packages/core/labels.ts';
import { readDetail, validMapGroup, type MapDetail } from '../../packages/core/map-view.ts';
import { sides, typeLabels, type Side } from '../../packages/core/inspection.ts';
import { pathTo, getRun, graph, graphCounts } from './case-store.ts';
import { asNode, readMapSnapshot } from './map.ts';
import { mapDates } from './map-dates.ts';
import { flowHistogram, readFlowRequest, readReplayAsset, replayWindow, timelineCursor, timelinePage } from './flow-timeline.ts';
import { flowScope, flowMap, pairDetail } from './flows.ts';
import { pairActivity, pairCommon, readActivity, readPoints } from './pair-investigation.ts';
import { amountAssets } from './flow-amounts.ts';
import { nodeInfo, peerPage, eventPage } from './inspection.ts';
import { chronology } from './chronology.ts';
import type { Conn, Store, Row } from './sql.ts';
export const num = (v: unknown, def: number, max = Number.MAX_SAFE_INTEGER) =>
  v === undefined ? def : Math.max(0, Math.min(max, Math.floor(Number(v) || 0)));
export const http = (statusCode: number, message: string) =>
  Object.assign(Error(message), { statusCode });
export type ReadHandler = (req: { params: { id: string }; query: Row }) => Promise<any>;
export function isRecordRead(route: string, query: Row) {
  return ['/profile', '/peers', '/trail', '/evidence', '/receipt'].includes(route) || (route === '/events' && !!query.node);
}
export function caseReads(db: Store, hasAccountProfiles = true, hasNodeTags = true, sharedProfile = false) {
  const routes = new Map<string, ReadHandler>();
  const get = (route: string, h: ReadHandler) => routes.set(route, h);
  const names = <T extends Pick<Vertex, 'id' | 'label'>>(q: Conn, id: string, nodes: T[]) =>
    applyAccountNames(q, db.dialect, id, nodes, hasAccountProfiles);
  async function namedGraph(q: Conn, run: Run, focus?: string, pathOnly?: boolean, detail?: MapDetail) {
    const result = await graph(q, run, focus, pathOnly, detail);
    await names(q, run.id, result.nodes);
    return result;
  }
  async function namedProfile(q: Conn, id: string, node: string) {
    const p = await nodeInfo(q, db.dialect, id, node, sharedProfile);
    if (p) {
      const attributions = new Map<string, PublicLabel>();
      await applyAccountNames(q, db.dialect, id, [p.node, ...p.path.nodes, ...p.counterparties.map(peer => peer.node)],
        hasAccountProfiles, { attributions });
      p.publicLabel = attributions.get(node);
    }
    return p;
  }
  // Revision-bound reads can be shared by tabs. Large full views bypass retention.
  const cache = new Map<string, { promise: Promise<any>; weight: number }>();
  let retained = 0;
  async function cached<T>(
    key: string,
    read: () => Promise<T>,
    weight: (v: T) => number,
  ): Promise<T> {
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit.promise;
    }
    const entry = { promise: read(), weight: 0 };
    cache.set(key, entry);
    try {
      const data = await entry.promise;
      if (cache.get(key) === entry) {
        entry.weight = weight(data);
        retained += entry.weight;
        if (entry.weight > 30000) {
          cache.delete(key);
          retained -= entry.weight;
        }
        while (cache.size > 24 || retained > 60000) {
          const first = cache.keys().next().value!;
          retained -= cache.get(first)!.weight;
          cache.delete(first);
        }
      }
      return data;
    } catch (e) {
      if (cache.get(key) === entry) cache.delete(key);
      throw e;
    }
  }
  async function must(id: string, countPending = true) {
    const r = await getRun(db, id, countPending);
    if (!r) throw http(404, 'Dossier introuvable.');
    return r;
  }
  get('/seeds', async ({ params }) => {
    await must(params.id, false);
    return names(db, params.id, (
      await db.rows(
        'SELECT * FROM node_records WHERE run=$1 AND depth=0 AND parent IS NULL ORDER BY map_order,id',
        [params.id],
      )
    ).map(row => asNode(row, db.atlasPoint)));
  });
  get('/trail', ({ params, query }) => db.snapshot(async (q) => {
    const node = String(query.node ?? '');
    if (!q.durableAtlas || !query.point) return pathTo(q, params.id, node);
    const [source] = await q.rows(
      'SELECT p.run FROM primary_nodes p JOIN runs a ON a.project=p.project WHERE a.id=$1 AND p.run=$2',
      [params.id, query.point],
    );
    if (!source) throw http(404, 'Nœud principal absent du projet.');
    return pathTo(q, source.run, node, false, params.id);
  }));
  get('/connections', ({ params, query }) =>
    db.snapshot(async (q) => {
      const { a, b } = query;
      if ([a, b].some((v) => typeof v !== 'string' || !v || v.length > 8192) || a === b)
        throw http(400, 'Choisissez deux points distincts.');
      const nodes = await q.rows('SELECT id FROM node_records WHERE run=$1 AND id IN ($2,$3)', [
        params.id,
        a,
        b,
      ]);
      if (nodes.length !== 2) throw http(404, 'Nœud absent du dossier.');
      return evidencedPath(q, params.id, a, b);
    }),
  );
  get('/graph/dates', ({ params, query }) => readMapSnapshot(db, async q => {
    const request = readFlowRequest(query);
    const detail: MapDetail = request.focus ? { mode: 'full', groups: {} } : request.detail;
    const focus = query.mode === 'path' ? request.focus : undefined;
    const run = await getRun(q, params.id, false);
    if (!run) throw http(404, 'Dossier introuvable.');
    return cached(JSON.stringify(['mapDates', run.id, run.graphRevision, run.revision, detail, focus]),
      () => mapDates(q, db.dialect, run, detail, focus), result => result.length);
  }));
  get('/graph', async (req) => {
    const { focus, mode, groups, pin, near } = req.query;
    let detail: MapDetail | undefined;
    if (mode && mode !== 'path') {
      try {
        detail = readDetail(mode, JSON.parse(groups ?? '{}'), pin, near);
      } catch {
        throw http(400, 'Vue ou groupe de carte invalide.');
      }
    }
    return readMapSnapshot(db, async (q) => {
      const run = await getRun(q, req.params.id, false);
      if (!run) throw http(404, 'Dossier introuvable.');
      if (
        !focus &&
        req.query.structureRevision !== undefined &&
        Number(req.query.structureRevision) === run.structureRevision
      ) {
        return cached(
          JSON.stringify(['counts', run.id, run.graphRevision, detail]),
          () => graphCounts(q, run, detail),
          (result) => result.counts.length,
        );
      }
      return cached(
        JSON.stringify([
          'graph',
          run.id,
          q.durableAtlas ? run.revision : 0,
          run.graphRevision,
          run.nodes,
          run.events,
          focus,
          mode,
          detail,
        ]),
        () => namedGraph(q, run, focus, mode === 'path', detail),
        (v) => v.nodes.length + v.edges.length,
      );
    });
  });
  get('/flows/assets', ({ params }) => db.snapshot(async q => {
    const run = await getRun(q, params.id, false);
    if (!run) throw http(404, 'Dossier introuvable.');
    return cached(JSON.stringify(['amountAssets',run.id,run.graphRevision]),
      () => amountAssets(q,db.dialect,run.id), assets => assets.length);
  }));
  for (const path of ['/flows/time', '/flows/timeline']) get(path, async ({ params, query }) =>
    readMapSnapshot(db, async q => {
      const request = readFlowRequest(query), run = await getRun(q, params.id, false);
      if (!run) throw http(404, 'Dossier introuvable.');
      if (path === '/flows/time') return cached(
        JSON.stringify(['time', run.id, run.graphRevision, request.kind, request.focus, request.assets, request.amountFilter,
          request.amountFilter?.basis === 'wallets' && request.amountFilter.volume ? request.period : undefined]),
        () => flowHistogram(q, db.dialect, run, request), () => 48,
      );
      const window = replayWindow(request, query.startAt);
      const s = await flowScope(q, db.dialect, run, window);
      return { revision: run.graphRevision, ...await timelinePage(q, db.dialect, s, window, timelineCursor(query.cursor), readReplayAsset(query)) };
    }),
  );
  for (const tab of ['activity', 'common']) get('/flows/pair/' + tab, ({ params, query }) =>
    readMapSnapshot(db, async q => {
      const request = readFlowRequest(query), points = readPoints(query);
      const filter = tab === 'activity' ? readActivity(query) : undefined;
      const offset = num(query.offset, 0), limit = Math.max(1, num(query.limit, 8, 50));
      const run = await getRun(q, params.id, false);
      if (!run) throw http(404, 'Dossier introuvable.');
      const key = JSON.stringify([tab, run.id, run.revision, run.graphRevision, request, points, filter, offset, limit]);
      if (filter) return cached(key,
        () => pairActivity(q, db.dialect, run, request, points, filter, offset, limit),
        value => 32 + value.items.length * 8);
      return cached(key, async () => {
        const common = await pairCommon(q, db.dialect, run, request, points, offset, limit);
        await names(q, run.id, common.items.map(item => item.node));
        return common;
      }, value => 1 + value.items.length * 64);
    }),
  );
  for (const pair of [false, true]) {
    get(pair ? '/flows/pair' : '/flows', async (req) => {
      const v = req.query;
      const request = readFlowRequest(v), { detail } = request;
      if (pair) readPoints(v);
      if (
        [v.graphRevision, v.structureRevision].some(
          (n) => n !== undefined && (!/^\d+$/.test(n) || !Number.isSafeInteger(Number(n))),
        )
      )
        throw http(400, 'Révision de carte invalide.');
      return readMapSnapshot(db, async (q) => {
        const run = await getRun(q, req.params.id, false);
        if (!run) throw http(404, 'Dossier introuvable.');
        if (pair) {
          const offset = num(v.offset, 0),
            limit = v.summary === '1' ? 0 : Math.max(1, num(v.limit, 12, 100)),
            btcOffset = num(v.btcOffset, 0);
          return cached(
            JSON.stringify([
              'pair',
              run.id,
              run.revision,
              run.graphRevision,
              request,
              v.a,
              v.b,
              offset,
              limit,
              btcOffset,
            ]),
            () => pairDetail(q, db.dialect, run, request, v.a, v.b, offset, limit, btcOffset),
            (value) => 1 + value.proofs.length * 8 + value.assets.length,
          );
        }
        const flows = await cached(
          JSON.stringify(['flows', run.id, run.graphRevision, run.nodes, run.events, request]),
          () => flowMap(q, db.dialect, run, request),
          (v) => v.pairs.reduce((n, p) => n + 1 + p.volumes.length, 0),
        );
        const changed =
          v.structureRevision !== undefined && run.structureRevision !== undefined
            ? Number(v.structureRevision) !== run.structureRevision
            : v.graphRevision !== undefined && Number(v.graphRevision) !== flows.revision;
        if (changed || v.topology === '1') {
          return { ...flows, topology: await namedGraph(q, run, v.focus, v.mode === 'path', detail) };
        }
        return flows;
      });
    });
  }
  get('/nodes', async (req) => {
    const run = await must(req.params.id),
      v = req.query,
      args: any[] = [run.id],
      where = ['run=$1'];
    const term = String(v.search ?? '').trim();
    const exact =
      /^(0x[0-9a-f]{40}|[0-9a-f]{64})$/i.test(term) || /^[1-9A-HJ-NP-Za-km-z]{32,100}$/.test(term);
    if (
      exact &&
      (
        await db.rows('SELECT 1 FROM node_records WHERE run=$1 AND value IN ($2,$3) LIMIT 1', [
          run.id,
          term,
          /^0x/i.test(term) ? term.toLowerCase() : term,
        ])
      ).length
    ) {
      args.push(term, /^0x/i.test(term) ? term.toLowerCase() : term);
      where.push('value IN ($2,$3)');
    } else if (v.search) {
      const term = String(v.search).trim();
      args.push('%' + term.toLowerCase().replace(/[!_%]/g, (c) => '!' + c) + '%');
      const labels = matchingPublicLabels(term).map((id) => '$' + args.push(id));
      const normal = tagSearchKey(term);
      const tagMatch = hasNodeTags && normal
        ? ' OR id IN (SELECT node FROM node_tag_records WHERE run=$1 AND lookup LIKE $' +
          args.push('%' + normal.replace(/[!_%]/g, c => '!' + c) + '%') + " ESCAPE '!')"
        : '';
      where.push(
        "(LOWER(value) LIKE $2 ESCAPE '!' OR LOWER(label) LIKE $2 ESCAPE '!'" +
          (hasAccountProfiles ? ' OR id IN (' + matchingAccountNames(db.dialect) + ')' : '') +
          (labels.length ? ' OR id IN (' + labels.join(',') + ')' : '') +
          tagMatch +
          ')',
      );
    }
    if (v.group) {
      const parts = String(v.group).split(':');
      if (!validMapGroup(String(v.group))) throw http(400, 'Groupe invalide.');
      const point = parts[4] ?? (run.atlasMulti ? run.id : undefined);
      if (point) {
        if (run.atlasMulti) where.push('home_point=$' + args.push(point));
        else if (db.atlasPoint !== point) throw http(400, 'Groupe invalide.');
      }
      for (const [k, val] of [
        ['chain', parts[1]],
        ['depth', Number(parts[2])],
        ['type', parts[3]],
      ]) {
        args.push(val);
        where.push(k + (k === 'depth' && val === 6 ? '>=' : '=') + '$' + args.length);
      }
    }
    if (v.group) {
      args.push(run.root.id);
      where.push('id<>$' + args.length+' AND NOT (depth=0 AND parent IS NULL)');
    }
    if (v.type) {
      if (!Object.hasOwn(typeLabels, v.type)) throw http(400, 'Type de nœud inconnu.');
      args.push(v.type);
      where.push('type=$' + args.length);
    }
    if (v.chain) {
      if (!allChains.some((chain) => chain === v.chain)) throw http(400, 'Réseau inconnu.');
      args.push(v.chain);
      where.push('chain=$' + args.length);
    }
    const sql = ' FROM node_records WHERE ' + where.join(' AND '),
      [n] = await db.rows('SELECT COUNT(*) AS n' + sql, args);
    args.push(num(v.limit, 50, 200), num(v.offset, 0));
    const list = await db.rows(
      'SELECT *' +
        sql +
        ' ORDER BY depth,id LIMIT $' +
        (args.length - 1) +
        ' OFFSET $' +
        args.length,
      args,
    );
    return { total: Number(n.n), items: await names(db, run.id, list.map(row => asNode(row, db.atlasPoint))) };
  });
  get('/profile', async (req) => {
    if (!req.query.node) throw http(400, 'Choisissez un nœud.');
    const { part, node, search, offset } = req.query;
    if (part != null) {
      if (!['identity', 'assets', 'export'].includes(part)) throw http(400, 'Volet de fiche inconnu.');
      return db.snapshot(async source => {
        const q=source.forRecord?.({node}) ?? source;
        const run = req.params.id;
        if (!(await q.rows('SELECT id FROM node_records WHERE run=$1 AND id=$2', [run, node])).length)
          throw http(404, 'Nœud absent de ce dossier.');
        const section = (p: ProfilePart, all = false) => hasAccountProfiles
          ? readAccountSection(q, run, node, p, all ? '' : String(search ?? '').slice(0, 240), num(offset, 0), all)
          : Promise.resolve(emptySection());
        if (part === 'export') return {
          ...await namedProfile(q, run, node),
          identity: await section('identity'), holdings: await section('assets', true),
        };
        return section(part);
      });
    }
    const profile = await db.snapshot(async source => {
      const q=source.forRecord?.({node}) ?? source, run=req.params.id;
      const revision=q.recordRevision ? await q.recordRevision() : (await getRun(q,run,false))?.revision;
      if (revision===undefined) return;
      return cached(
        JSON.stringify(['profile',run,revision,node]),
        () => namedProfile(q,run,node),
        (v) => 1 + (v?.volumes.length ?? 0),
      );
    });
    if (!profile) throw http(404, 'Nœud absent de ce dossier.');
    return profile;
  });
  get('/peers', async (req) => {
    const { node, offset, limit } = req.query;
    if (!node) throw http(400, 'Choisissez un nœud.');
    return db.snapshot(async source => {
      const q=source.forRecord?.({node}) ?? source;
      if (
        !(await q.rows('SELECT id FROM node_records WHERE run=$1 AND id=$2', [req.params.id, node])).length
      )
        throw http(404, 'Nœud absent de ce dossier.');
      const peers = await peerPage(q, db.dialect, req.params.id, node, num(offset, 0), num(limit, 5, 200));
      await names(q, req.params.id, peers.items.map(peer => peer.node));
      return peers;
    });
  });
  get('/receipt', async ({ params: { id }, query: v }) => {
    if (!allChains.includes(v.chain) || typeof v.tx !== 'string')
      throw http(400, 'Transaction invalide.');
    const anchored = v.blockHash !== undefined || v.height !== undefined;
    if (
      anchored &&
      (typeof v.blockHash !== 'string' ||
        !v.blockHash ||
        !/^\d+$/.test(String(v.height)) ||
        !Number.isSafeInteger(Number(v.height)))
    )
      throw http(400, 'Bloc de preuve invalide.');
    const records = db.forRecord?.({chain:v.chain, tx:v.tx}) ?? db;
    const owner = v.simulation && db.durableAtlas ? (await folderScenario(records, id, v.simulation)).run : id;
    const [row] = v.simulation
      ? await records.rows(
          'SELECT r.data FROM simulations s JOIN sim_versions v ON v.id=s.version JOIN sim_receipts r ON r.version=v.id WHERE v.run=$1 AND s.id=$2 AND r.chain=$3 AND r.tx=$4 UNION ALL SELECT r.data FROM simulations s JOIN sim_versions v ON v.id=s.version JOIN receipt_records r ON r.run=v.run WHERE v.run=$1 AND s.id=$2 AND v.frozen=0 AND r.chain=$3 AND r.tx=$4 LIMIT 1',
          [owner, v.simulation, v.chain, v.tx],
        )
      : await records.rows('SELECT data FROM receipt_records WHERE run=$1 AND chain=$2 AND tx=$3', [
          id,
          v.chain,
          v.tx,
        ]);
    const receipt = readReceipt(row?.data, v.chain, v.tx);
    let raw: unknown;
    try {
      raw = row ? JSON.parse(row.data) : undefined;
    } catch {
      raw = row?.data;
    }
    const blockMatches =
      receipt && anchored
        ? matchesBlock(receipt.proof, { height: Number(v.height), blockHash: v.blockHash })
        : undefined;
    return {
      available: !!row,
      complete: !!receipt && !receipt.gaps?.length && blockMatches !== false,
      blockMatches,
      receipt: raw,
    };
  });
  get('/events', async (req) => {
    const v = req.query;
    if (v.side && (!v.node || !sides.includes(v.side)))
      throw http(400, 'Le sens doit correspondre à un nœud sélectionné.');
    return db.snapshot((q) =>
      eventPage(v.node && q.forRecord ? q.forRecord({node:v.node}) : q, db.dialect, req.params.id, {
        node: v.node,
        side: v.side as Side,
        kind: v.kind as Kind,
        search: v.search,
        chain: v.chain,
        asset: v.asset,
        cursor: v.cursor,
        offset: num(v.offset, 0),
        limit: num(v.limit, 50, 200),
        after: num(v.after, 0),
        before: num(v.before, 0),
      }),
    );
  });
  get('/evidence', async (req) => {
    const records = db.forRecord?.({event:req.query.event}) ?? db;
    const [r] = await records.rows('SELECT payload'+(db.scopeRun || db.durableAtlas ? ',point_ids':'')+' FROM event_records WHERE run=$1 AND id=$2', [
      req.params.id,
      req.query.event,
    ]);
    if (!r) throw http(404, 'Preuve inconnue.');
    const relation = JSON.parse(r.payload);
    if (r.point_ids) relation.pointIds = r.point_ids.split(',');
    else if (records.atlasPoint) relation.pointIds = [records.atlasPoint];
    return relation;
  });
  get('/chronology', async (req) => {
    return (
      (await chronology(
        db,
        req.params.id,
        req.query.event,
        req.query.direction,
        num(req.query.offset, 0),
        num(req.query.limit, 40, 200),
        db.dialect,
        req.query.cursor,
      )) || Promise.reject(http(404, 'Événement inconnu.'))
    );
  });
  get('/missing-receipts', async (req) =>
    db.snapshot(async (q) => {
      const id = req.params.id,
        offset = num(req.query.offset, 0),
        withMissing = receiptScope(db.dialect);
      const [count] = await q.rows(withMissing + 'SELECT COUNT(*) AS n FROM absent', [id]);
      return {
        total: Number(count.n),
        items: await q.rows(
          withMissing + 'SELECT * FROM absent ORDER BY chain,tx LIMIT 25 OFFSET $2',
          [id, offset],
        ),
      };
    }),
  );
  get('/highlights', ({ params: { id } }) => db.snapshot(async q => readBookmarks(q,db.dialect,id,hasAccountProfiles,undefined,q.projectMap)));
  get('/tags', ({ params: { id } }) => hasNodeTags
    ? db.rows<LayerTag>('SELECT node,point,title,foreground,background FROM node_tag_records WHERE run=$1 ORDER BY node,CASE WHEN point=$1 THEN 0 ELSE 1 END,point', [id])
    : Promise.resolve([]));
  get('/gaps', async (req) => {
    const args = [req.params.id, num(req.query.offset, 0)];
    return db.rows(
      "SELECT node,reason,kind FROM (SELECT node,reason,'gap' AS kind FROM gaps WHERE run=$1 UNION SELECT node,reason,'limit' AS kind FROM jobs WHERE run=$1 AND state='limited') g ORDER BY node,reason,kind LIMIT 100 OFFSET $2",
      args,
    );
  });
  return routes;
}
