import { createServiceToken, defineFeature } from '@ogen-technologies/gen-vue/runtime';
import {
  HTTP_CLIENT,
  createEndpoint,
  requiredField,
  schema,
  type HttpClient,
} from '@ogen-technologies/gen-vue/http';
import type { ArchiveKind, ExportJob } from '../../../../../packages/core/archive.ts';
import type { CaseView } from '../../workspace/preferences.ts';
import { ATLAS, type AtlasService } from '../atlas/atlas.provider.ts';

const isFile = (value: unknown): value is Blob => value instanceof Blob;
const restoreEndpoint = createEndpoint(
  { path: '/restore', method: 'POST', body: { file: requiredField([isFile]) } },
  schema((value: unknown) => {
    if (typeof value !== 'object' || !value || !('id' in value) || typeof value.id !== 'string')
      throw Error('Dossier restauré illisible.');
    return value.id;
  }),
);
function createTransmissions(atlas: AtlasService, http: HttpClient) {
  // The backup protocol streams the original bytes, including files beyond the JSON body limit.
  const removeMiddleware = http.use((request, next) => {
    if (request.url !== '/api/v1/restore' || request.method !== 'POST') return next(request);
    const { file } = request.body as { file: Blob };
    return next({
      ...request,
      body: file,
      headers: { ...request.headers, 'content-type': 'application/vnd.cryptotracer.backup' },
    });
  });
  const service = {
    list: (path: string, signal: AbortSignal) =>
      atlas.call<ExportJob[]>(path, 'GET', undefined, signal),
    create(path: string, kind: ArchiveKind, notes: boolean, view: CaseView, points?: string[], selection?: { folders?: string[]; wholeMap: boolean }) {
      if (selection && !selection.wholeMap && !selection.folders?.length)
        throw Error('Choisissez les dossiers ou la carte entière.');
      return atlas.call<ExportJob>(path, 'POST', {
        kind,
        notes: points || selection ? notes : kind === 'transmission' && notes,
        view,
        ...(selection ?? { points }),
      });
    },
    remove: (path: string, id: string) => atlas.call(path + '/' + id, 'DELETE'),
    async restore(file: File) {
      if (atlas.archive) throw Error('Copie en lecture seule.');
      const result = await http.execute(restoreEndpoint, { body: { file } });
      if (result.ok) return result.value.data;
      const response = result.error.response as { error?: string } | undefined;
      throw Error(response?.error ?? 'Restauration impossible.');
    },
  };
  return { service, stop: removeMiddleware };
}
export const TRANSMISSIONS = createServiceToken<ReturnType<typeof createTransmissions>['service']>(
  'cryptotracer.transmissions',
);
export const transmissionsFeature = defineFeature({
  token: TRANSMISSIONS,
  dependencies: [ATLAS, HTTP_CLIENT],
  setup: (ctx) => createTransmissions(ctx.get(ATLAS), ctx.get(HTTP_CLIENT)),
});
