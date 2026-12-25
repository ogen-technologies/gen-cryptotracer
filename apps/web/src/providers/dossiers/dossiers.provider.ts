import { createServiceToken, defineFeature } from '@ogen-technologies/gen-vue/runtime';
import type { Options, Run, ExplorationMode } from '../../../../../packages/core/model.ts';
import type { CaseDeletion } from '../../../../../packages/core/case-deletion.ts';
import type { BranchAction, CollectionActivity } from '../../../../../packages/core/supervision.ts';
import type { BookmarkChange, BookmarkColor } from '../../../../../packages/core/bookmarks.ts';
import type { LayerTag, NodeTag } from '../../../../../packages/core/node-tags.ts';
import { ATLAS, type AtlasService } from '../atlas/atlas.provider.ts';

type NewTrace = {
  input: string;
  candidate: string;
  name: string;
  options: Options;
  depth?: number;
};
type Branch = { node: string } | { event: string; chain: string; tx: string };
function createDossiers({ call, stream }: AtlasService) {
  return {
    updateFolder: (project: string, folder: string, edit: { visible: boolean } | { name: string }) =>
      call<import('../../../../../packages/core/projects.ts').InvestigationFolder>(
        '/projects/' + encodeURIComponent(project) + '/folders/' + encodeURIComponent(folder), 'PATCH', edit),
    load: (path: string, signal: AbortSignal) => call<Run>(path, 'GET', undefined, signal),
    create: (trace: NewTrace) => call<Run>('/runs', 'POST', trace),
    rename: (id: string, name: string) => call<Run>('/runs/' + id + '/name', 'PUT', { name }),
    setMode: (path: string, mode: ExplorationMode, expectedMode: ExplorationMode, signal: AbortSignal) =>
      call<Run>(path + '/mode', 'POST', { mode, expectedMode }, signal),
    control: (
      path: string,
      action: 'pause' | 'resume' | 'recheck' | 'limits',
      options?: Partial<Options>,
      signal?: AbortSignal,
    ) => call<Run>(path + '/actions/' + action, 'POST', { options }, signal),
    remove: (id: string) => call('/runs/' + id + '?background=1', 'DELETE'),
    deletions: (signal: AbortSignal) =>
      call<CaseDeletion[]>('/case-deletions', 'GET', undefined, signal),
    retry: (path: string, target: Branch) => call<void>(path + '/branches/retry', 'POST', target),
    explore: (path: string, node: string, depth = 1, expectedMode?: ExplorationMode) =>
      call<BranchAction>(path + '/branches/explore', 'POST', { node, depth, expectedMode }),
    withdrawPriority: (path: string, node: string) =>
      call<BranchAction>(path + '/branches/priority?node=' + encodeURIComponent(node), 'DELETE'),
    mark: (path: string, node: string, enabled: boolean, color?: BookmarkColor) =>
      call<BookmarkChange>(path + '/highlights', 'PUT', { node, enabled, color }),
    setTag: (path: string, node: string, tag: NodeTag | null) =>
      tag
        ? call<{ tag: LayerTag; marksRevision: number }>(path + '/tags', 'PUT', { node, tag })
        : call<{ tag: null; marksRevision: number }>(path + '/tags?node=' + encodeURIComponent(node), 'DELETE'),
    saveNote: (path: string, node: string, body: string) =>
      call<void>(path + '/note', 'PUT', { node, body }),
    subscribe(
      path: string,
      update: (value: Run) => void,
      deleted: () => void,
      activity: (value?: CollectionActivity) => void,
    ) {
      const subscription = stream(path + '/stream');
      subscription.source.onmessage = ({ data }) => {
        const next = JSON.parse(data) as Run;
        update(next);
      };
      subscription.source.addEventListener('activity', ({ data }) => activity(JSON.parse(data)));
      subscription.source.onerror = () => activity();
      subscription.source.addEventListener('deleted', () => {
        subscription.close();
        deleted();
      });
      return subscription.close;
    },
  };
}
export const DOSSIERS =
  createServiceToken<ReturnType<typeof createDossiers>>('cryptotracer.dossiers');
export const dossiersFeature = defineFeature({
  token: DOSSIERS,
  dependencies: [ATLAS],
  setup: (ctx) => ({ service: createDossiers(ctx.get(ATLAS)) }),
});
