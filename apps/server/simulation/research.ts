import { ensureScenarioAvailable } from '../storage/capacity.ts';
import type { ResearchProgress, Scenario, Simulation } from '../../../packages/core/simulation.ts';
import type { Conn, Store } from '../sql.ts';
import { fail, simulation } from './reads.ts';

export async function researchProgress(
  q: Conn,
  run: string,
  s: Simulation,
): Promise<ResearchProgress | undefined> {
  if (!s.research) return;
  const [r] = await q.rows(
    "SELECT i.*,h.latest AS head,(SELECT COUNT(*) FROM sim_leads l JOIN sim_tracks t ON t.run=l.run AND t.investigation=l.investigation AND t.latest=l.sim WHERE l.run=i.run AND l.investigation=i.id AND l.state='waiting') AS waiting FROM sim_investigations i JOIN sim_tracks h ON h.run=i.run AND h.investigation=i.id WHERE i.run=$1 AND i.id=$2 AND h.branch=$3",
    [run, s.research.investigation, s.research.track ?? 'root'],
  );
  if (r)
    return {
      receipts: Number(r.receipts),
      elapsedMs: Number(r.elapsed),
      paused: !!r.paused,
      reason: r.reason,
      latest: r.head,
      grants: Number(r.grants),
      waiting: Number(r.waiting),
    };
}
export async function registerLeads(q: Conn, run: string, sim: string, results: Scenario[]) {
  const [i] = await q.rows(
    'SELECT i.id,i.reason,h.level,h.branch,r.example FROM sim_investigations i JOIN runs r ON r.id=i.run JOIN sim_tracks h ON h.run=i.run AND h.investigation=i.id WHERE h.run=$1 AND h.latest=$2',
    [run, sim],
  );
  if (!i || i.example || i.reason === 'local') return;
  const leads = new Map<
    string,
    { result: string; amount: string; explained: string; unresolved: number }
  >();
  for (const r of results) {
    const blocked = new Set(
      r.conversions?.map((c) =>
        r.direction === 'backward' ? c.evidence.output : c.evidence.input,
      ),
    );
    const lots = [
      ...(r.openOrigins ?? [])
        .filter((b) => b.collectable !== false)
        .map((b) => ({ move: b.event, amount: b.amount, unresolved: 1 })),
      ...r.frontier.map((l) => ({ ...l, unresolved: 0 })),
    ];
    for (const l of lots) {
      if (blocked.has(l.move)) continue;
      const prior = leads.get(l.move);
      if (
        !prior ||
        BigInt(r.traced) > BigInt(prior.explained) ||
        (r.traced === prior.explained &&
          (l.unresolved > prior.unresolved ||
            (l.unresolved === prior.unresolved && BigInt(l.amount) > BigInt(prior.amount))))
      )
        leads.set(l.move, {
          amount: l.amount,
          result: r.id,
          explained: r.traced,
          unresolved: l.unresolved,
        });
    }
  }
  const list = [...leads],
    now = Date.now();
  for (let n = 0; n < list.length; n += 80) {
    const args: unknown[] = [run, i.id, sim, Number(i.level) + 1, now, i.branch];
    const rows = list
      .slice(n, n + 80)
      .map(
        ([event, entry]) =>
          '($1,$2,$3,$4,$5,$6,' +
          [event, entry.result, entry.amount, entry.explained, entry.unresolved]
            .map((v) => '$' + args.push(v))
            .join(',') +
          ')',
      );
    await q.rows(
      'INSERT INTO sim_leads(run,investigation,sim,level,created,branch,event,result,amount,explained,unresolved) VALUES' +
        rows.join(',') +
        " ON CONFLICT(run,investigation,branch,event) DO UPDATE SET sim=excluded.sim,result=excluded.result,amount=excluded.amount,explained=excluded.explained,unresolved=excluded.unresolved WHERE sim_leads.state='waiting' AND (sim_leads.sim<>excluded.sim OR (length(excluded.explained),excluded.explained,excluded.unresolved,length(excluded.amount),excluded.amount)>(length(sim_leads.explained),sim_leads.explained,sim_leads.unresolved,length(sim_leads.amount),sim_leads.amount))",
      args,
    );
  }
}
export async function controlResearch(db: Store, run: string, sim: string, action: string) {
  if (!['pause', 'resume', 'extend'].includes(action)) throw fail(400, 'Commande inconnue.');
  return db.atomic(async (q) => {
    if (db.dialect === 'pg') await q.rows('SELECT id FROM runs WHERE id=$1 FOR UPDATE', [run]);
    if (action !== 'pause') await ensureScenarioAvailable(q, run);
    const s = await simulation(q, run, sim),
      key = s.research?.investigation;
    if (!key) throw fail(400, 'Aucune collecte de scénario pour ce calcul.');
    const [row] = await q.rows('SELECT * FROM sim_investigations WHERE run=$1 AND id=$2', [
      run,
      key,
    ]);
    if (action === 'extend' && row.reason !== 'budget')
      throw fail(409, 'Le budget en cours reste disponible.');
    if (action === 'resume' && row.reason === 'budget')
      throw fail(409, 'Le budget de recherche est atteint.');
    if (row.reason === 'local') throw fail(409, 'Calcul sur les preuves locales.');
    const paused = action === 'pause';
    const [active] = await q.rows(
      "SELECT 1 FROM sim_leads WHERE run=$1 AND investigation=$2 AND state='scheduled' LIMIT 1",
      [run, key],
    );
    await q.rows(
      'UPDATE sim_investigations SET paused=$3,grants=grants+$4,reason=$5 WHERE run=$1 AND id=$2',
      [
        run,
        key,
        Number(paused),
        Number(action === 'extend'),
        paused ? (row.reason === 'budget' ? 'budget' : 'user') : active ? 'collecting' : '',
      ],
    );
    await q.rows(
      'UPDATE sim_enrichments SET state=$3,token=NULL,wake=0 WHERE sim IN (SELECT latest FROM sim_tracks WHERE run=$1 AND investigation=$4) AND state IN (' +
        (paused ? "'queued','running'" : "'paused','failed'") +
        ") AND event IN (SELECT event FROM sim_leads WHERE run=$2 AND investigation=$4 AND state='scheduled')",
      [run, run, paused ? 'paused' : 'queued', key],
    );
    return researchProgress(q, run, s);
  });
}
