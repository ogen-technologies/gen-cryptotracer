/** A private classification made by the investigator on one point. */
export interface TagStyle {
  foreground: string;
  background: string;
}
export interface NodeTag extends TagStyle {
  title: string;
}
export interface LayerTag extends NodeTag {
  point: string;
  node: string;
}
export const tagTitleLimit = 64;
export const tagPresets = [
  { name: 'Menthe', foreground: '#beffe8', background: '#17453d' },
  { name: 'Ambre', foreground: '#ffe2a8', background: '#513813' },
  { name: 'Bleu ciel', foreground: '#c9ecff', background: '#193f60' },
  { name: 'Lavande', foreground: '#eaddff', background: '#403058' },
  { name: 'Rose', foreground: '#ffd7e8', background: '#542d43' },
  { name: 'Argent', foreground: '#273544', background: '#dce7ef' },
] as const;

export function isNodeTag(value: unknown): value is NodeTag {
  if (!value || typeof value !== 'object') return false;
  const { title, foreground, background } = value as Partial<NodeTag>;
  return typeof title === 'string' && title.trim().length > 0 && title.length <= tagTitleLimit &&
    !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(title) &&
    [foreground, background].every(color => typeof color === 'string' && /^#[\da-f]{6}$/i.test(color));
}
export const tagSearchKey = (text: string) =>
  text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
