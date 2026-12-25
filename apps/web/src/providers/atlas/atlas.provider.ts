import { createServiceToken, defineFeature } from '@ogen-technologies/gen-vue/runtime';
import { HTTP_CLIENT, type HttpClient, type HttpMethod } from '@ogen-technologies/gen-vue/http';
import { QUERY_CLIENT, type QueryClient } from '@ogen-technologies/gen-vue/query';
import type { ReplayChunk } from '../../../../../packages/core/flow-time.ts';
import { receiveReplay } from './replay.ts';
import { pairFile } from './pair-export.ts';
import { requestJson } from './atlas.api.ts';
import { createResourceObserver, type ResourceReader } from './actions/observe.action.ts';

import { createViewPreferences } from '../../workspace/preferences.ts';
export interface ArchiveConnection {
  read?: ResourceReader;
}
function createAtlas(
  http: HttpClient,
  cache: QueryClient,
  createLayoutWorker: () => Worker,
  archive?: ArchiveConnection,
) {
  const streams = new Set<EventSource>();
  const savedDrafts = new Map<string, Map<string, string>>();
  const call = async <T>(
    path: string,
    method: HttpMethod = 'GET',
    body?: object,
    signal?: AbortSignal,
  ): Promise<T> => {
    if (!archive) return requestJson<T>(http, path, method, body, signal);
    if (method !== 'GET' || !archive.read) throw Error('Copie en lecture seule.');
    return archive.read<T>(path, signal);
  };
  function stream(path: string) {
    if (archive) throw Error('Copie en lecture seule.');
    const source = new EventSource('/api/v1' + path);
    streams.add(source);
    return {
      source,
      close() {
        source.close();
        streams.delete(source);
      },
    };
  }
  return {
    service: {
      call,
      stream,
      noteDrafts: {
        take(owner: string) {
          const drafts = savedDrafts.get(owner) ?? new Map<string, string>();
          savedDrafts.delete(owner);
          return drafts;
        },
        keep(owner: string, drafts: Map<string, string>) {
          if (drafts.size) savedDrafts.set(owner, drafts); else savedDrafts.delete(owner);
        },
      },
      createLayoutWorker,
      exportPair(base: string, params: URLSearchParams, signal: AbortSignal,
        progress: (count: number, total?: number) => void) {
        if (archive && !archive.read) throw Error('Copie en lecture seule.');
        return pairFile(base, params, signal, progress, archive?.read);
      },
      readReplay(path: string, signal: AbortSignal, receive: (part: ReplayChunk) => void) {
        if (archive && !archive.read) throw Error('Copie en lecture seule.');
        return receiveReplay(path, signal, receive, archive?.read);
      },
      views: createViewPreferences(!!archive),
      archive: !!archive,
      useLoad: createResourceObserver(cache, (p, s) => call(p, 'GET', undefined, s)),
      attachArchive(read?: ResourceReader) {
        if (archive) archive.read = read;
      },
    },
    stop() {
      for (const source of streams) source.close();
      streams.clear();
      savedDrafts.clear();
      if (archive) delete archive.read;
    },
  };
}
export const ATLAS =
  createServiceToken<ReturnType<typeof createAtlas>['service']>('cryptotracer.atlas');
export const atlasFeature = (createLayoutWorker: () => Worker, archive?: ArchiveConnection) =>
  defineFeature({
    token: ATLAS,
    dependencies: [HTTP_CLIENT, QUERY_CLIENT],
    setup: (ctx) =>
      createAtlas(ctx.get(HTTP_CLIENT), ctx.get(QUERY_CLIENT), createLayoutWorker, archive),
  });
export type AtlasService = ReturnType<typeof createAtlas>['service'];
