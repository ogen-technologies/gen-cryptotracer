import type { MapSubject } from './supervision.ts';

export const bookmarkPalette = [
  ['#ff58dc', 'Magenta'],
  ['#ff98ba', 'Rose'],
  ['#ff7881', 'Corail'],
  ['#ffa36e', 'Abricot'],
  ['#ffc857', 'Ambre'],
  ['#f4e980', 'Citron'],
  ['#b2dc76', 'Pistache'],
  ['#64d495', 'Jade'],
  ['#82edd0', 'Menthe'],
  ['#46ccc6', 'Turquoise'],
  ['#77d6ff', 'Bleu ciel'],
  ['#7ba5ff', 'Azur'],
  ['#a092ff', 'Iris'],
  ['#ce9dfb', 'Lavande'],
  ['#b8c8d9', 'Argent'],
  ['#fff0cc', 'Ivoire'],
] as const;
export type BookmarkColor = (typeof bookmarkPalette)[number][0];
export const defaultBookmarkColor = bookmarkPalette[0][0];
const colors = new Map<string, string>(bookmarkPalette);
export const bookmarkColorName = (color: BookmarkColor) => colors.get(color)!;
export function isBookmarkColor(value: unknown): value is BookmarkColor {
  return typeof value === 'string' && colors.has(value);
}
export interface Bookmark extends MapSubject {
  color: BookmarkColor;
}
export interface BookmarkChange {
  enabled: boolean;
  marksRevision: number;
  mark?: Bookmark;
}
