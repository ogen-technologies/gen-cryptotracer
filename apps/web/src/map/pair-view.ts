import { language, translate } from '../locales/messages.ts';
import { displayAmount } from '../locales/format.ts';
import {
  kindNames,
  type Asset,
  type Kind,
} from '../../../../packages/core/model.ts';
import { number } from '../api.ts';
import type { ActivityFilter } from '../../../../packages/core/flows.ts';
export function assetLabel(a: Asset) {
  return a.symbol + (a.tokenId === undefined ? '' : ' #' + a.tokenId) + ' · ' + a.id;
}

export function amount(n: string, a: Asset) {
  const sign = n.startsWith('-') ? '−' : '';
  return (
    sign + displayAmount(sign ? n.slice(1) : n, a) + (a.decimals === null ? ' · ' + a.symbol : '')
  );
}

export function observed(n: string, a: Asset, known: number, unknown: number) {
  return unknown ? (known ? '≥ ' + amount(n, a) : translate('Inconnu')) : amount(n, a);
}

export function relationLabel(kind: string) {
  return translate(kind === 'context' ? 'Participant' : (kindNames[kind as Kind] ?? kind));
}

export function directionCounts(transactions: number, events: number) {
  const plural = (count: number) => count > 1 || (count === 0 && language.value === 'en');
  return (
    number(transactions) +
    (plural(transactions) ? ' transactions' : ' transaction') +
    ' · ' +
    number(events) +
    translate(plural(events) ? ' événements' : ' événement')
  );
}

export const pairTabs = [['summary', 'Bilan'], ['activity', 'Activité'], ['common', 'Communs']] as const;
export interface PairView {
  contextLink: boolean;
  a: string;
  b: string;
  params: string;
  tab: typeof pairTabs[number][0];
  filter: ActivityFilter;
  expanded?: boolean;
  assetOffset?: number;
  commonOffset: number;
  offset: number;
  btcOffset: number;
}
export function newPair(a: string, b: string, params: string, contextLink = false): PairView {
  return { a, b, params, contextLink, tab: 'summary', filter: {}, offset: 0, btcOffset: 0, commonOffset: 0 };
}
