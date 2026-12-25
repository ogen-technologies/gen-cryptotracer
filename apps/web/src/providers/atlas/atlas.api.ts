import {
  createEndpoint,
  optionalField,
  requiredField,
  type HttpClient,
  type HttpMethod,
} from '@ogen-technologies/gen-vue/http';
import type { Graph, Run, GraphCounts } from '../../../../../packages/core/model.ts';
import { isBookmarkColor } from '../../../../../packages/core/bookmarks.ts';
import { isRefreshMode } from '../../../../../packages/core/supervision.ts';
import { isNodeTag } from '../../../../../packages/core/node-tags.ts';

import { validChanges } from '../../../../../packages/core/project-layout.ts';
import { isAnnotationEdit } from '../../../../../packages/core/annotations.ts';

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown) => typeof v === 'string';
const fields = {
  depth: optionalField([
    (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && Number(v) >= 0,
  ]),
  mode: optionalField([
    (v: unknown): v is string =>
      typeof v === 'string' && ['auto', 'manual', 'exclude', 'purge', 'restore'].includes(v),
  ]),
  expectedMode: optionalField([(v: unknown) => v === 'auto' || v === 'manual']),
  selection: optionalField([(v: unknown) => Array.isArray(v) && v.every(text)]),
  points: optionalField([(v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(text)]),
  scope: optionalField([(v: unknown) => v === 'project']),
  neighbors: optionalField([(v: unknown) => typeof v === 'boolean']),
  minutes: optionalField([(v: unknown): v is number => typeof v === 'number' && [0,15,60,360,1440].includes(v)]),
  digest: optionalField([text]),
  limitMiB: optionalField([
    (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v),
  ]),
  input: optionalField([text]),
  candidate: optionalField([text]),
  name: optionalField([text]),
  options: optionalField([object]),
  node: optionalField([text]),
  color: optionalField([isBookmarkColor]),
  tag: optionalField([isNodeTag]),
  part: optionalField([(v: unknown) => v === 'identity' || v === 'assets']),
  refresh: optionalField([(v: unknown) => typeof v === 'boolean']),
  chain: optionalField([text]),
  tx: optionalField([text]),
  event: optionalField([text]),
  body: optionalField([text]),
  seed: optionalField([text]),
  reference: optionalField([text]),
  principal: optionalField([text]),
  transaction: optionalField([object]),
  conversion: optionalField([object]),
  budget: optionalField([object]),
  direction: optionalField([(v: unknown) => v === 'forward' || v === 'backward']),
  fromSeed: optionalField([(v: unknown) => typeof v === 'boolean']),
  parent: optionalField([text]),
  result: optionalField([text]),
  target: optionalField([object]),
  kind: optionalField([text]),
  view: optionalField([object]),
  notes: optionalField([(v: unknown) => typeof v === 'boolean']),
  enabled: optionalField([(v: unknown) => typeof v === 'boolean']),
};

const annotationFields = { node: fields.node, points: fields.points, edit: optionalField([isAnnotationEdit]) };
const positionFields = {
  mode: optionalField([(v: unknown) => v === 'orbit' || v === 'plan']),
  revision: optionalField([(v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0]),
  changes: optionalField([validChanges]),
};
const branchRefreshFields = { ...fields, mode: optionalField([isRefreshMode]) };
const folderFields = {
  name: fields.name,
  visible: optionalField([(value: unknown) => typeof value === 'boolean']),
};
const archiveFields = {
  kind: requiredField([(value: unknown) => value === 'transmission' || value === 'backup']),
  notes: fields.notes,
  view: fields.view,
};
const projectArchiveFields = {
  ...archiveFields,
  folders: optionalField([(value: unknown): value is string[] =>
    Array.isArray(value) && value.every(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(id))]),
  wholeMap: requiredField([(value: unknown) => typeof value === 'boolean']),
};
const runArchiveFields = { ...archiveFields, points: fields.points };
const folderPath = /^\/projects\/[^/]+\/folders\/([^/]+)$/;
const archivePath = /^\/(runs|projects)\/[^/]+\/exports$/;

function requestFields(path: string, method: HttpMethod) {
  if (method === 'PATCH' && folderPath.test(path)) return folderFields;
  if (method === 'POST' && archivePath.test(path)) return path.startsWith('/projects/') ? projectArchiveFields : runArchiveFields;
  if (path.endsWith('/atlas/annotations')) return annotationFields;
  if (path.endsWith('/atlas/positions')) return positionFields;
  if (path.endsWith('/branches/refresh')) return branchRefreshFields;
  return fields;
}
function validExport(value: unknown) {
  return object(value) && typeof value.id === 'string' && typeof value.run === 'string' &&
    (value.kind === 'transmission' || value.kind === 'backup') &&
    typeof value.state === 'string' && ['preparing', 'ready', 'failed', 'cancelled'].includes(value.state) &&
    typeof value.phase === 'string' && Number.isSafeInteger(value.rows) && Number.isSafeInteger(value.bytes);
}
function validateResponse(path: string, method: HttpMethod, value: unknown) {
  const command = method === 'POST' && /^\/runs\/([^/]+)\/(?:mode|actions\/[^/]+)$/.exec(path);
  if (command && (!object(value) || value.id !== decodeURIComponent(command[1]) ||
    !object(value.options) || !Number.isSafeInteger(value.revision) || typeof value.status !== 'string' ||
    (path.endsWith('/mode') && !['auto', 'manual'].includes(String(value.options.explorationMode)))))
    throw Error('Dossier illisible.');
  const folder = method === 'PATCH' && folderPath.exec(path);
  if (folder && (!object(value) || value.id !== decodeURIComponent(folder[1]) || typeof value.name !== 'string' ||
    typeof value.visible !== 'boolean' || !Number.isSafeInteger(value.revision) || !Array.isArray(value.nodes) || !value.nodes.every(text))) {
    throw Error('Réponse du service illisible.');
  }
  if (archivePath.test(path) && ((method === 'POST' && !validExport(value)) ||
    (method === 'GET' && (!Array.isArray(value) || !value.every(validExport))))) {
    throw Error('Réponse du service illisible.');
  }
  if (method === 'GET' && /\/graph$/.test(path)) {
    const graph = value as Graph;
    if (
      !object(value) ||
      !(
        (Array.isArray(graph.nodes) && Array.isArray(graph.edges)) ||
        (Array.isArray((value as unknown as GraphCounts).counts) &&
          Number.isSafeInteger(value.graphRevision))
      )
    )
      throw Error('Carte illisible.');
  }
  if (
    (/^\/runs\/[^/]+$/.test(path) && method === 'GET') ||
    (/^\/runs\/[^/]+\/name$/.test(path) && method === 'PUT') ||
    (path === '/runs' && method === 'POST')
  ) {
    const run = value as Run;
    if (
      !object(value) ||
      typeof run.id !== 'string' ||
      !object(run.root) ||
      typeof run.revision !== 'number'
    )
      throw Error('Dossier illisible.');
  }
  return value;
}

export async function requestJson<T>(
  http: HttpClient,
  resource: string,
  method: HttpMethod,
  body?: object,
  signal?: AbortSignal,
): Promise<T> {
  const [path, search] = resource.split('?');
  const query = Object.fromEntries(new URLSearchParams(search));
  const queryFields = Object.fromEntries(
    Object.keys(query).map((key) => [key, optionalField([text])]),
  );
  const endpoint = createEndpoint(
    { method, path, query: queryFields, body: body === undefined ? undefined : requestFields(path, method) },
    {
      parse: (value: unknown) => validateResponse(path, method, value) as T,
    },
  );
  const result = await http.execute(
    endpoint,
    { query, ...(body === undefined ? {} : { body }) },
    { signal },
  );
  if (result.ok) return result.value.data;
  const { status, response, kind } = result.error;
  if (kind === 'aborted') throw new DOMException('Lecture annulée.', 'AbortError');
  const fallback = kind === 'request-validation' ? 'Les paramètres de la commande sont invalides.'
    : kind === 'response-validation' || kind === 'response-adapter' ? 'Réponse du service illisible.'
    : status === 409 ? 'Les données ont changé. Actualisez la vue.'
    : 'Le service du dossier est indisponible.';
  const message =
    object(response) && typeof response.error === 'string' ? response.error : fallback;
  throw Object.assign(Error(message), { status, kind, cause: result.error });
}
