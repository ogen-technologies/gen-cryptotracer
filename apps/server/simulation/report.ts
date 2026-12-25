import { creditedAmount, withheldAmount } from '../../../packages/core/money.ts';
import type { Store } from '../sql.ts';
import type { Relation } from '../../../packages/core/model.ts';
import { simulation, scenario, archived } from './reads.ts';
export function scenarioRecord(db: Store, id: string, sim: string, result: string) {
  return db.snapshot(async (q) => {
    const analysis = await simulation(q, id, sim),
      r = await scenario(q, sim, result);
    const proofs: Relation[] = [];
    for (const key of new Set([
      ...r.steps.flatMap((s) => [...s.proofs, ...(s.charges ?? []).flatMap((c) => c.proofs)]),
      ...(r.conversions ?? []).flatMap((c) => [c.evidence.input, c.evidence.output]),
    ]))
      proofs.push(await archived(q, analysis.version, key));
    return { simulation: analysis, scenario: r, proofs };
  });
}
export function scenarioCsv(record: Awaited<ReturnType<typeof scenarioRecord>>) {
  const r = record.scenario;
  const proofs = new Map(record.proofs.map((p) => [p.id, p]));
  const rows = [
    [
      'type',
      'origine',
      'destination',
      'observé',
      'attribué',
      'actif',
      'précision',
      'preuve',
      'transaction',
      'version',
      'lecture',
      'crédit_net',
      'retenue',
      'crédit_inconnu',
      'niveau',
      'financements_attribués',
      'actif_des_financements',
      'précision_des_financements',
      'sens',
      'motif',
      'bloc',
      'empreinte_bloc',
      'position',
      'minimum',
      'maximum',
      'protocole',
      'paire',
    ],
    ...r.steps.flatMap((s) =>
      s.proofs.map((key) => [
        s.kind,
        s.from.value,
        s.to.value,
        s.observed,
        s.attributed,
        s.asset.id,
        String(s.asset.decimals ?? ''),
        key,
        proofs.get(key)?.proof.tx ?? '',
        record.simulation.version,
        r.reading,
        proofs.get(key)?.kind === 'transfer' ? (creditedAmount(proofs.get(key)!) ?? '') : '',
        proofs.get(key)?.kind === 'transfer' ? (withheldAmount(proofs.get(key)!) ?? '') : '',
        proofs.get(key)?.kind === 'transfer'
          ? String(Number(creditedAmount(proofs.get(key)!) === undefined))
          : '',
        String(s.depth ?? ''),
        s.funding ? JSON.stringify(s.funding) : '',
        s.funding ? r.unit.id : '',
        s.funding ? String(r.unit.decimals ?? '') : '',
      ]),
    ),
    ...r.ends.map((h) => [
      r.direction === 'backward' ? 'source' : 'destination',
      r.direction === 'backward' ? h.node.value : '',
      r.direction === 'backward' ? '' : h.node.value,
      '',
      h.amount,
      r.unit.id,
      String(r.unit.decimals ?? ''),
      '',
      '',
      '',
      '',
    ]),
    ...(['principal', 'traced', 'fees', 'local', 'unresolved'] as const).map((k) => [
      k,
      '',
      '',
      '',
      r[k],
      r.unit.id,
      String(r.unit.decimals ?? ''),
      '',
      '',
      '',
      '',
    ]),
  ];
  for (const branch of r.openOrigins ?? []) {
    const row = Array<string>(20).fill('');
    row[0] = r.direction === 'backward' ? 'origine_inexpliquée' : 'destination_inexpliquée';
    row[1] = branch.node.value;
    row[4] = branch.amount;
    row[5] = r.unit.id;
    row[6] = String(r.unit.decimals ?? '');
    row[7] = branch.event;
    row[19] = branch.reason;
    rows.push(row);
  }
  for (const c of r.conversions ?? []) {
    const row = Array<string>(27).fill('');
    row[0] = 'conversion';
    row[5] = c.next.asset!.id;
    row[6] = String(c.next.asset!.decimals ?? '');
    row[7] = c.next.id;
    row[8] = c.evidence.proof.tx;
    row[20] = String(c.evidence.proof.height);
    row[21] = c.evidence.proof.blockHash;
    row[22] = c.evidence.position;
    row[23] = c.min;
    row[24] = c.max;
    row[25] = c.evidence.protocol;
    row[26] = c.evidence.pool;
    rows.push(row);
  }
  const seen = new Set<string>();
  for (const s of r.steps)
    for (const c of s.charges ?? []) {
      const key = JSON.stringify(c);
      if (seen.has(key)) continue;
      seen.add(key);
      const row = Array<string>(20).fill('');
      row[0] = 'frais_documentés';
      row[3] = c.amount;
      row[5] = c.asset.id;
      row[6] = String(c.asset.decimals ?? '');
      row[7] = c.proofs.join(' ');
      rows.push(row);
    }
  for (const row of rows.slice(1)) {
    while (row.length < 20) row.push('');
    row[9] = record.simulation.version;
    row[10] = r.reading;
    const proof = proofs.get(row[7])?.proof;
    if (proof && row[0] !== 'conversion') {
      row[8] = proof.tx;
      row[20] = String(proof.height);
      row[21] = proof.blockHash;
      row[22] = proof.position;
    }
    row[18] = record.simulation.direction ?? 'forward';
  }
  return rows
    .map((row) =>
      row
        .concat(Array(Math.max(0, rows[0].length - row.length)).fill(''))
        .map((c) => '"' + (/^[=+@\-\t\r]/.test(c) ? "'" : '') + c.replaceAll('"', '""') + '"')
        .join(','),
    )
    .join('\r\n');
}
