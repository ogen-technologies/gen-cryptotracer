import { language, translate } from '../locales/messages.ts';
import { displayAmount, eventAmount } from '../locales/format.ts';
import { creditedAmount, withheldAmount } from '../../../../packages/core/money.ts';
import {
  chains,
  kindNames,
  type Relation,
} from '../../../../packages/core/model.ts';


const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

const votesFormat = { fr: new Intl.NumberFormat('fr-FR'), en: new Intl.NumberFormat('en-US') };
export function tronVote(e: Relation): { voices?: string } | undefined {
  if (e.kind !== 'operation' || e.proof.chain !== 'tron') return;
  const raw = object(e.proof.raw);
  if (raw.type !== 'VoteWitnessContract') return;
  // Each relation is one ballot entry, including in proofs saved by earlier collectors.
  const entry = /^contract\/\d+\/vote\/(\d+)$/.exec(e.proof.position);
  const votes = object(object(raw.parameter).value).votes;
  const value =
    entry && Array.isArray(votes) ? object(votes[Number(entry[1])]).vote_count : undefined;
  if (
    (typeof value === 'string' && /^\d+$/.test(value)) ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
  )
    return { voices: votesFormat[language.value].format(BigInt(value)) + translate(' voix') };
  return {};
}
export function evidenceDisplay(e: Relation) {
  const vote = tronVote(e);
  if (vote)
    return { title: 'Vote TRON', value: vote.voices ?? translate('Nombre de voix inconnu'), vote: true };
  let value = e.protocol || chains[e.proof.chain].name;
  if (e.amount !== undefined && e.asset) value = eventAmount(e);
  else if (e.kind === 'transfer') value = translate('Montant inconnu');
  return { title: kindNames[e.kind], value, vote: false };
}
export function evidenceFields(e: Relation) {
  const { chain, position } = e.proof,
    raw = object(e.proof.raw),
    result: [string, string][] = [];
  function field(label: string, value: unknown) {
    if ((typeof value === 'string' && value.length) || typeof value === 'number')
      result.push([label, String(value)]);
  }
  field('Transaction', e.proof.tx);
  field('Réseau', chains[chain].name);
  field(chain === 'sol' ? 'Slot' : 'Bloc', e.proof.height);
  field('Index dans le bloc', e.proof.index);
  field('Position', position);
  if (e.kind === 'transfer' && e.asset) {
    field('Montant brut', e.amount !== undefined ? displayAmount(e.amount, e.asset) : translate('Inconnu'));
    field(
      'Crédit net',
      creditedAmount(e) !== undefined ? displayAmount(creditedAmount(e), e.asset) : translate('Indéterminé'),
    );
    field(
      'Retenue',
      withheldAmount(e) !== undefined ? displayAmount(withheldAmount(e), e.asset) : translate('Indéterminée'),
    );
  }
  if (chain === 'btc') {
    const vin = /^vin\/(\d+)$/.exec(position),
      vout = /^vout\/(\d+)$/.exec(position);
    if (vin) {
      field('Index de l’entrée', vin[1]);
      field('Transaction de la sortie dépensée', raw.txid);
      field('Index de la sortie dépensée', raw.vout);
      field('Type du script dépensé', object(raw.prevout).scriptpubkey_type);
    } else if (vout) {
      field('Index de la sortie', vout[1]);
      field('Type de script', raw.scriptpubkey_type);
    }
  } else if (chain === 'sol') {
    field('Programme', raw.programId);
    field('Instruction', object(raw.parsed).type);
  } else {
    if (chain === 'tron') field('Opération TRON', raw.type);
    if (e.kind === 'call' && !raw.created) {
      const input = raw.input ?? object(object(raw.parameter).value).data;
      if (typeof input === 'string' && /^(?:0x)?[0-9a-f]{8}(?:[0-9a-f]{2})*$/i.test(input))
        field('Sélecteur de fonction', '0x' + input.replace(/^0x/i, '').slice(0, 8).toLowerCase());
    }
    if (raw.created === true) field('Opération', translate('Création de contrat'));
  }
  if (e.asset) {
    field('Actif', e.asset.symbol);
    field('Identifiant de l’actif', e.asset.id);
    field('Identifiant du jeton', e.asset.tokenId);
  }
  field(e.kind === 'approval' ? 'Valeur enregistrée' : 'Quantité en unités minimales', e.amount);
  return result;
}
