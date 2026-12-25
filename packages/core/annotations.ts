import { isBookmarkColor, type BookmarkColor } from './bookmarks.ts';
import { isNodeTag, type NodeTag } from './node-tags.ts';
export interface LayerAnnotation {
  point: string;
  observed: boolean;
  note: string;
  color: BookmarkColor | null;
  tag: NodeTag | null;
}
export type AnnotationEdit =
  | { kind: 'note'; value: string }
  | { kind: 'tag'; value: NodeTag | null }
  | { kind: 'mark'; value: BookmarkColor | null };

export function isAnnotationEdit(value: unknown): value is AnnotationEdit {
  if (!value || typeof value !== 'object' || !('kind' in value) || !('value' in value))
    return false;
  switch (value.kind) {
    case 'note':
      return typeof value.value === 'string' && value.value.length <= 12000;
    case 'tag':
      return value.value === null || isNodeTag(value.value);
    case 'mark':
      return value.value === null || isBookmarkColor(value.value);
    default:
      return false;
  }
}
