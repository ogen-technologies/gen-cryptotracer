import { computed, onScopeDispose, shallowRef } from 'vue';
import type { Run } from '../../../../packages/core/model.ts';
import type { AnnotationEdit, LayerAnnotation } from '../../../../packages/core/annotations.ts';
import type { Bookmark, BookmarkColor } from '../../../../packages/core/bookmarks.ts';
import type { LayerTag, NodeTag } from '../../../../packages/core/node-tags.ts';
import type { InvestigationFolder } from '../../../../packages/core/projects.ts';
import { query } from '../api.ts';
import { useAtlasServices, useDossiers } from '../providers/composables.ts';
import { useBookmarks } from './use-bookmarks.ts';

interface Context {
  drafts: Map<string, string>;
  run: () => Run; others: () => Run[]; folders: () => InvestigationFolder[];
  destination: () => string | undefined; ensureFolder: () => Promise<string | undefined> | undefined;
  shared: () => boolean; durable: () => boolean; membership: () => string;
  base: () => string; writeBase: () => string; node: () => string;
}
export function useInvestigationAnnotations(ctx: Context) {
  const { call, useLoad } = useAtlasServices(), dossiers = useDossiers();
  const bookmarks = useBookmarks(() => ctx.shared() ? null : ctx.writeBase(), () => ctx.run().marksRevision ?? 0);
  const refresh = shallowRef(0), savedRevision = shallowRef(0), selected = shallowRef<string[]>([]);
  const folderRevision = computed(() => ctx.folders().map(f => [f.id, f.visible, f.revision].join('/')).join(','));
  const annotationRevision = computed(() => ctx.others().reduce((sum, p) => sum + (p.marksRevision ?? 0), Math.max(ctx.run().marksRevision ?? 0, savedRevision.value)));
  const revision = () => [ctx.membership(), folderRevision.value, annotationRevision.value, refresh.value].join('/');
  const marks = useLoad<Bookmark[]>(() => ctx.shared() ? ctx.base() + '/highlights' : null, revision);
  const displayedMarks = computed(() => ctx.shared() ? marks.data ?? [] : bookmarks.marks.value);
  const tags = useLoad<LayerTag[]>(() => ctx.base() + '/tags', revision);
  const tagsByNode = computed(() => {
    const index = new Map<string, LayerTag[]>();
    for (const tag of tags.data ?? []) {
      const entries = index.get(tag.node);
      if (entries) entries.push(tag); else index.set(tag.node, [tag]);
    }
    return index;
  });
  const annotations = useLoad<LayerAnnotation[]>(() => ctx.shared() && ctx.node()
    ? query(ctx.base() + '/annotations', { node: ctx.node() }) : null, revision);
  const eligible = computed(() => annotations.data ?? []);
  const visibleAnnotations = computed(() => {
    if (!ctx.durable()) return eligible.value;
    const visible = new Set(ctx.folders().filter(f => f.visible).map(f => f.id));
    return eligible.value.filter(a => visible.has(a.point));
  });
  const annotationIds = computed(() => {
    const destination = ctx.destination();
    if (ctx.durable()) return destination ? [destination] : [];
    const ids = selected.value.filter(id => eligible.value.some(a => a.point === id));
    const first = eligible.value.find(p => p.point === ctx.run().id) ?? eligible.value[0];
    return ids.length ? ids : first ? [first.point] : [];
  });
  const primary = computed(() => eligible.value.find(p => p.point === annotationIds.value[0]));
  function chooseAnnotation(id: string) {
    const ids = annotationIds.value;
    if (!ids.includes(id)) selected.value = [...ids, id];
    else if (ids.length > 1) selected.value = ids.filter(p => p !== id);
  }
  let alive = true;
  onScopeDispose(() => { alive = false; });
  async function writeAnnotation(node: string, edit: AnnotationEdit) {
    const base = ctx.base();
    let ids = annotationIds.value;
    const needsFolder = !ids.length;
    if (!ids.length) {
      const folder = await ctx.ensureFolder();
      ids = folder ? [folder] : [];
    }
    if (!alive || !ids.length || node !== ctx.node() || base !== ctx.base()) throw Error('Annotation non enregistrée.');
    if (needsFolder && edit.kind === 'note' && ctx.drafts.has(node)) {
      const target = node + '/' + ids[0];
      if (!ctx.drafts.has(target)) ctx.drafts.set(target, ctx.drafts.get(node)!);
      ctx.drafts.delete(node);
    }
    await call(base + '/annotations', 'PUT', { node, edit, points: ids });
    if (alive) refresh.value++;
  }
  async function setNodeTag(node: string, value: NodeTag | null) {
    if (ctx.shared()) return writeAnnotation(node, { kind: 'tag', value });
    const change = await dossiers.setTag(ctx.writeBase(), node, value);
    savedRevision.value = Math.max(savedRevision.value, change.marksRevision);
  }
  function saveMark(node: string, enabled: boolean, color?: BookmarkColor) {
    return ctx.shared() ? writeAnnotation(node, { kind: 'mark', value: enabled ? color ?? primary.value?.color ?? '#ff58dc' : null })
      : bookmarks.set(node, enabled, color);
  }
  return { bookmarkIndex: bookmarks.byId, tags, tagsByNode, displayedMarks, annotations, eligible, visibleAnnotations, annotationIds, primary,
    annotationRevision, chooseAnnotation, writeAnnotation, setNodeTag, saveMark, retry: () => { refresh.value++; } };
}
