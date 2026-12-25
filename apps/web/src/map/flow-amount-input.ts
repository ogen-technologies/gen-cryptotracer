import { assetKey, type AmountBounds } from '../../../../packages/core/flows.ts';
import type { Asset } from '../../../../packages/core/model.ts';
import { principalInput, principalUnits } from '../../../../packages/core/simulation.ts';
import { regionalLocale, translate } from '../locales/messages.ts';

export interface AmountDraft {
  asset: string;
  min: string;
  max: string;
  exact: boolean;
  value: string;
}
function units(value: string | undefined, asset?: Asset) {
  if (value === undefined || !asset) return '';
  const text = principalInput(value, asset.decimals);
  return regionalLocale() === 'fr-FR' ? text.replace('.', ',') : text;
}
export function amountDraft(rule: AmountBounds | undefined, assets: Asset[], preferred: string): AmountDraft {
  const key = rule ? assetKey({ id: rule.asset, tokenId: rule.tokenId }) : preferred;
  const asset = assets.find(a => assetKey(a) === key) ?? (rule ? undefined : assets[0]);
  const min = units(rule?.min, asset), max = units(rule?.max, asset);
  return { asset: asset ? assetKey(asset) : key, min, max, exact: !!min && min === max, value: min === max ? min : '' };
}
export function draftBounds(draft: AmountDraft, assets: Asset[]): AmountBounds | undefined {
  const asset = assets.find(a => assetKey(a) === draft.asset);
  if (!asset) return;
  const low = (draft.exact ? draft.value : draft.min).trim();
  const high = (draft.exact ? draft.value : draft.max).trim();
  const min = low ? principalUnits(low, asset.decimals) : undefined;
  const max = high ? principalUnits(high, asset.decimals) : undefined;
  if ((!low && !high) || (low && min === undefined) || (high && max === undefined) ||
      (min !== undefined && max !== undefined && BigInt(min) > BigInt(max))) return;
  return { asset: asset.id, tokenId: asset.tokenId, min, max };
}
export function boundsSummary(rule: AmountBounds, assets: Asset[]) {
  const a = assets.find(a => a.id === rule.asset && a.tokenId === rule.tokenId);
  const low = a ? units(rule.min, a) : rule.min, high = a ? units(rule.max, a) : rule.max;
  const bounds = low && low === high ? '= ' + low : low && high ? low + ' – ' + high : low ? '≥ ' + low : '≤ ' + high;
  const name = a?.symbol ?? rule.asset;
  return bounds + ' ' + (a?.decimals == null ? translate('unités brutes') + ' ' : '') + name +
    (rule.tokenId !== undefined ? ' #' + rule.tokenId : '');
}
