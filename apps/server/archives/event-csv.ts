import type { Relation } from '../../../packages/core/model.ts';
import { creditedAmount, withheldAmount } from '../../../packages/core/money.ts';
export const csvHeader = (provenance: boolean) =>
  '\uFEFFréseau,transaction,position,date,type,origine,destination,actif,unités_entières,source,réseau_destination,transaction_destination,bloc,hash_bloc,index_transaction,id_jeton,décimales,bloc_destination,position_destination,crédit_net,retenue,crédit_inconnu' +
  (provenance ? ',points' : '') +
  '\r\n';
export function csvEvent(e: Relation, points?: string) {
  const cells = [
    e.proof.chain,
    e.proof.tx,
    e.proof.position,
    new Date(e.proof.time).toISOString(),
    e.kind,
    e.from.value,
    e.to.value,
    e.asset?.id,
    e.amount,
    e.proof.source,
    e.counterpart?.chain,
    e.counterpart?.tx,
    e.proof.height,
    e.proof.blockHash,
    e.proof.index,
    e.asset?.tokenId,
    e.asset?.decimals,
    e.counterpart?.height,
    e.counterpart?.position,
    e.kind === 'transfer' ? creditedAmount(e) : undefined,
    e.kind === 'transfer' ? withheldAmount(e) : undefined,
    e.kind === 'transfer' ? Number(creditedAmount(e) === undefined) : undefined,
  ];
  if (points !== undefined) cells.push(points);
  return (
    cells
      .map(
        (cell) =>
          '"' +
          String(cell ?? '')
            .replace(/^[=+@-]/, "'$&")
            .replace(/"/g, '""') +
          '"',
      )
      .join(',') + '\r\n'
  );
}
