import { useLiveMap } from '../apps/web/src/map/use-live-map.ts';
import { readHiddenNodes, useHiddenNodes } from '../apps/web/src/workspace/hidden-nodes.ts';
import { useMapDetail } from '../apps/web/src/map/use-detail.ts';
import { useMapUnfold } from '../apps/web/src/map/use-map-unfold.ts';
import { mergeProject } from '../apps/web/src/activities/atlas/use-project-session.ts';
import { createReaderQueue } from '../apps/web/src/portable/reader-queue.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { effectScope, nextTick, shallowRef } from 'vue';
import { createGenVue } from '@ogen-technologies/gen-vue/runtime';
import {
  createHttpFeature,
  type HttpTransport,
  type HttpTransportRequest,
} from '@ogen-technologies/gen-vue/http';
import { createQueryFeature } from '@ogen-technologies/gen-vue/query';
import {
  atlasFeature,
  ATLAS,
  type ArchiveConnection,
} from '../apps/web/src/providers/atlas/atlas.provider.ts';
import { dossiersFeature, DOSSIERS } from '../apps/web/src/providers/dossiers/dossiers.provider.ts';
import {
  TRANSMISSIONS,
  transmissionsFeature,
} from '../apps/web/src/providers/transmissions/transmissions.provider.ts';
import { createViewPreferences } from '../apps/web/src/workspace/preferences.ts';

const runtime = (transport: HttpTransport, archive?: ArchiveConnection) =>
  createGenVue({
    features: [
      createHttpFeature({ transport, baseUrl: '/api/v1' }),
      createQueryFeature(),
      atlasFeature(() => {
        throw Error('unexpected layout request');
      }, archive),
      dossiersFeature,
      transmissionsFeature,
    ],
  });
const response = (data: unknown) => ({ data, status: 200, headers: {} });
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test('Vue partage la lecture entre panneaux, regroupe les révisions et annule au dernier démontage', async (t) => {
  const pending: {
    request: HttpTransportRequest;
    resolve: (value: ReturnType<typeof response>) => void;
  }[] = [];
  const gen = runtime({
    request: (request) => new Promise((resolve) => pending.push({ request, resolve })),
  });
  await gen.start();
  t.after(() => gen.stop());
  const atlas = gen.kernel.get(ATLAS),
    revision = shallowRef(0),
    route = shallowRef('/runs/a/events');
  const first = effectScope(),
    second = effectScope();
  const subscribe = () =>
    atlas.useLoad<string>(
      () => route.value,
      () => revision.value,
    );
  const a = first.run(subscribe)!,
    b = second.run(subscribe)!;
  await settle();
  assert.equal(pending.length, 1);
  revision.value = 1;
  await nextTick();
  revision.value = 2;
  await nextTick();
  assert.equal(pending.length, 1);
  first.stop();
  assert.equal(pending[0].request.signal.aborted, false);
  pending[0].resolve(response('révision initiale'));
  await settle();
  assert.equal(pending.length, 2);
  assert.equal(a.data, undefined);
  assert.equal(b.data, 'révision initiale');
  route.value = '/runs/b/events';
  await nextTick();
  await settle();
  assert.equal(pending[1].request.signal.aborted, true);
  assert.equal(b.data, undefined);
  pending[1].resolve(response('ancien dossier'));
  pending[2].resolve(response('nouveau dossier'));
  await settle();
  assert.equal(b.data, 'nouveau dossier');
  revision.value++;
  await nextTick();
  await settle();
  second.stop();
  assert.equal(pending.at(-1)!.request.signal.aborted, true);
  pending.at(-1)!.resolve(response('fermé'));
});

test('Les commandes du dossier conservent les montants textuels et la restauration transmet le fichier original', async (t) => {
  const seen: HttpTransportRequest[] = [];
  const gen = runtime({
    async request(r) {
      seen.push(r);
      return response({ id: 'restaure' });
    },
  });
  await gen.start();
  t.after(() => gen.stop());
  const dossiers = gen.kernel.get(DOSSIERS),
    exports = gen.kernel.get(TRANSMISSIONS);
  await dossiers.saveNote('/runs/a', 'tron:account:T', '500.000001 TRX');
  assert.equal(seen[0].url, '/api/v1/runs/a/note');
  assert.deepEqual(
    { ...(seen[0].body as object) },
    { node: 'tron:account:T', body: '500.000001 TRX' },
  );
  const file = new File([Uint8Array.of(0, 255, 1)], 'dossier.ctbackup');
  assert.equal(await exports.restore(file), 'restaure');
  assert.equal(seen[1].body, file);
  assert.equal(seen[1].headers['content-type'], 'application/vnd.cryptotracer.backup');
});

test('Le lecteur autonome isole sa connexion SQLite et ses caméras pour chaque montage', async (t) => {
  let requests = 0;
  const unavailable: HttpTransport = {
    async request() {
      requests++;
      throw Error('network');
    },
  };
  const left = runtime(unavailable, {}),
    right = runtime(unavailable, {});
  await Promise.all([left.start(), right.start()]);
  t.after(() => Promise.all([left.stop(), right.stop()]).then(() => {}));
  const a = left.kernel.get(ATLAS),
    b = right.kernel.get(ATLAS);
  a.attachArchive(async <T>() => 'archive A' as T);
  b.attachArchive(async <T>() => 'archive B' as T);
  assert.equal(await a.call('/runs/a'), 'archive A');
  assert.equal(await b.call('/runs/a'), 'archive B');
  a.views.openPortableView('a', { version: 1, projection: 'plan' });
  b.views.openPortableView('a', { version: 1, projection: 'orbit' });
  a.views.rememberCase('a', { selected: 'tron:account:T' });
  assert.equal(a.views.readCaseView('a').projection, 'plan');
  assert.equal(b.views.readCaseView('a').selected, undefined);
  await assert.rejects(a.call('/runs/a', 'DELETE'), /lecture seule/);
  assert.throws(() => a.stream('/runs/a/stream'), /lecture seule/);
  assert.equal(createViewPreferences(true).readCaseView('unknown').projection, 'orbit');
  assert.equal(requests, 0);
});

test('Les vues portables relisent les anciens réglages et conservent le type de liens masqué', () => {
  const prefs = createViewPreferences(true);
  prefs.openPortableView('case', { version: 1, display: { links: false }, density: 'essential' });
  const { display } = prefs.readCaseView('case');
  assert.deepEqual(display, { nodes: true, links: false, linkFamily: 'both', labels: true, groupCounts: false, density: 'essential' });
  prefs.rememberCase('case', { display: { ...display, linkFamily: 'transactions' } });
  assert.equal(prefs.readCaseView('case').display.linkFamily, 'transactions');
  assert.equal(prefs.readCaseView('case').display.links, false);
  prefs.openPortableView('legacy', { version: 1, display: { linkFamily: 'obsolete' } });
  assert.equal(prefs.readCaseView('legacy').display.linkFamily, 'both');
  assert.equal(prefs.readCaseView('legacy').display.density, 'auto');
  prefs.openPortableView('old', { version: 1, display: { allLinks: false } });
  assert.equal(prefs.readCaseView('old').display.density, 'essential');
  prefs.openPortableView('complete', { version: 1, density: 'all' });
  assert.equal(prefs.readCaseView('complete').display.density, 'all');
  prefs.rememberCase('complete', { display: { ...display, density: 'auto' } });
  assert.equal(prefs.readCaseView('complete').display.density, 'auto');
});

test('Le masquage local valide les identifiants et une copie hors ligne conserve ses choix en mémoire', () => {
  const id = 'eth:account:0xabc', tx = 'btc:tx:hash';
  assert.equal(readHiddenNodes('invalide').size, 0);
  assert.deepEqual([...readHiddenNodes(JSON.stringify([[id, 'point-a'], [tx, 'point-b'], [null], ['group:eth:2', 'p'],
    ['eth:account:bad', '../project'], [tx, false], { id }]))], [[id, 'point-a'], [tx, 'point-b']]);
  const scope = effectScope();
  const local = scope.run(() => useHiddenNodes('copy', true))!;
  local.hide(id, 'point-a');
  local.hide(tx, 'point-b');
  local.hide(id, 'point-b');
  assert.equal(local.hidden.value.get(id), 'point-a');
  assert.equal(scope.run(() => useHiddenNodes('copy', true))!.hidden.value.size, 0);
  local.restore([tx]);
  assert.deepEqual([...local.hidden.value], [[id, 'point-a']]);
  scope.stop();
});

test('Les effectifs sont communs aux trois vues et reprennent le choix explicite enregistré en Orbite', () => {
  const prefs = createViewPreferences(true);
  assert.equal(prefs.readCaseView('new').display.groupCounts, false);
  for (const key of ['groupCounts', 'orbitGroupCounts']) {
    for (const value of [undefined, false, 'true', 1, null, true]) {
      prefs.openPortableView('case', { version: 1, projection: 'plan', display: { [key]: value } });
      assert.equal(prefs.readCaseView('case').display.groupCounts, value === true);
    }
  }
  prefs.openPortableView('case', { version: 1, display: { orbitGroupCounts: true, groupCounts: false } });
  const display = prefs.readCaseView('case').display;
  assert.equal(display.groupCounts, false);
  assert.equal('orbitGroupCounts' in display, false);
  prefs.rememberCase('case', { display: { ...display, groupCounts: true, labels: false } });
  for (const planLayout of ['relations', 'chronology'] as const) {
    prefs.rememberCase('case', { projection: 'plan', planLayout });
    assert.deepEqual(prefs.readCaseView('case').display, { ...display, groupCounts: true, labels: false });
  }
  assert.equal(prefs.readCaseView('other').display.groupCounts, false);
});

test('Le plan relit la largeur des anciens dossiers et conserve ses deux dimensions dans une vue portable', () => {
  const prefs = createViewPreferences(true);
  prefs.openPortableView('case', { version: 1, planSpacing: 370 });
  assert.equal(prefs.readCaseView('case').planSpacing, 370);
  assert.equal(prefs.readCaseView('case').planVerticalSpacing, 100);
  prefs.rememberCase('case', { planSpacing: 10_000, planVerticalSpacing: 6820 });
  const view = prefs.readCaseView('case');
  assert.equal(view.planSpacing, 10_000);
  assert.equal(view.planVerticalSpacing, 6820);
  prefs.openPortableView('other', { version: 1, planSpacing: Infinity, planVerticalSpacing: -4000 });
  assert.equal(prefs.readCaseView('other').planSpacing, 100);
  assert.equal(prefs.readCaseView('other').planVerticalSpacing, 100);
});

test('Les mutations du projet valident leur propre corps avant transport', async t => {
  const requests: HttpTransportRequest[] = [];
  const folder = { id: 'A', name: 'Analyse', visible: false, revision: 2, nodes: [] };
  const job = { id: 'job', run: 'atlas', kind: 'transmission', state: 'preparing', phase: 'En attente', rows: 0, bytes: 0 };
  const gen = runtime({ async request(req) {
    requests.push(req);
    if (req.method === 'GET') return response([{ id: 'incomplet' }]);
    return response(req.method === 'PATCH' ? folder : job);
  } });
  await gen.start(); t.after(() => gen.stop());
  const atlas = gen.kernel.get(ATLAS), dossiers = gen.kernel.get(DOSSIERS), exports = gen.kernel.get(TRANSMISSIONS);
  await dossiers.updateFolder('P', 'A', { visible: false });
  await exports.create('/projects/P/exports', 'transmission', false, atlas.views.readCaseView('P'), undefined, { folders: [], wholeMap: true });
  assert.deepEqual({ ...requests[0].body as object }, { visible: false });
  assert.deepEqual(Object.keys(requests[1].body as object).sort(), ['folders', 'kind', 'notes', 'view', 'wholeMap']);
  await assert.rejects(atlas.call('/projects/P/folders/A', 'PATCH', { visible: 'false' }), { kind: 'request-validation' });
  await assert.rejects(atlas.call('/projects/P/exports', 'POST', { kind: 'backup', wholeMap: true, points: ['P'] }), { kind: 'request-validation' });
  await assert.rejects(atlas.call('/runs/A/exports', 'POST', { kind: 'backup', folders: ['A'] }), { kind: 'request-validation' });
  assert.equal(requests.length, 2);
  await assert.rejects(exports.list('/projects/P/exports', new AbortController().signal), { kind: 'response-validation' });
});

test('La session fusionne les révisions sans réintroduire un dossier retiré ni rétablir sa visibilité', () => {
  const folder = { id: 'F', name: 'F', visible: true, nodes: [], revision: 1 };
  const a = { id: 'P', name: 'Initial', created: 0, membershipRevision: 1, layoutRevision: 1, points: [], folders: [folder] };
  const hidden = { ...a, layoutRevision: 3, folders: [{ ...folder, visible: false, revision: 2 }] };
  const late = mergeProject(hidden, a);
  assert.equal(late.layoutRevision, 3); assert.equal(late.folders![0].visible, false);
  const removed = { ...hidden, name: 'Renommé', membershipRevision: 2, folders: [] };
  assert.deepEqual(mergeProject(removed, a).folders, []);
  assert.equal(mergeProject(removed, a).name, 'Renommé');
});

test('Une page masquée libère sa dernière réponse et recharge à la réouverture', async t => {
  let count = 0;
  const gen = runtime({ async request() { return response({ count: ++count }); } });
  await gen.start(); t.after(() => gen.stop());
  const path = shallowRef<string | null>('/events'), scope = effectScope();
  t.after(() => scope.stop());
  const view = scope.run(() => gen.kernel.get(ATLAS).useLoad<{ count: number }>(() => path.value))!;
  await settle(); assert.equal(view.data?.count, 1); assert.equal(view.status, 'ready');
  path.value = null; await nextTick(); assert.equal(view.data, undefined); assert.equal(view.updatedAt, undefined);
  path.value = '/events'; await nextTick(); assert.equal(view.status, 'loading'); assert.equal(view.data, undefined);
  await settle(); assert.deepEqual(view.data, { count: 2 });
});

test('Le lecteur SQLite écarte une lecture en file annulée et libère chaque requête à la fermeture', async () => {
  const sent: { id: number; path: string }[] = [];
  const queue = createReaderQueue(message => sent.push(message as typeof sent[number]));
  const first = new AbortController(), second = new AbortController();
  const obsolete = queue.read({ path: '/first' }, first.signal), skipped = queue.read({ path: '/skipped' }, second.signal);
  const last = queue.read({ path: '/last' });
  second.abort(); first.abort();
  await assert.rejects(obsolete, { name: 'AbortError' }); await assert.rejects(skipped, { name: 'AbortError' });
  assert.deepEqual(sent.map(r => r.path), ['/first']);
  queue.complete(sent[0].id, undefined, 'late');
  assert.deepEqual(sent.map(r => r.path), ['/first', '/last']);
  queue.close('Lecteur fermé.'); await assert.rejects(last, /Lecteur fermé/);
});

test('Le dernier lot reste en attente tant que la carte présente encore le groupe replié', async t => {
  const scope = effectScope();
  t.after(() => scope.stop());
  const pending = shallowRef(true), ready = shallowRef(false);
  const prefs = createViewPreferences(true);
  const history = scope.run(() => useMapDetail(() => 'late-layout', prefs))!;
  const expand = scope.run(() => useMapUnfold({
    detail: () => history.detail,
    groups: () => [{ id: 'group:eth:2:address', chain: 'eth', depth: 2, type: 'address', total: 800, shown: 0 }],
    selected: () => '', pending: () => pending.value, ready: () => ready.value,
    blocked: () => false, error: () => undefined, stage: history.stage, commit: history.change,
  }))!;
  expand.start('all');
  await nextTick();
  pending.value = false;
  await nextTick();
  assert.equal(expand.step.value?.batch?.last, true);
  assert.equal(history.previous, undefined);
  ready.value = true;
  await nextTick();
  assert.equal(expand.step.value, undefined);
  assert.equal(history.detail.mode, 'full');
  history.move(-1);
  assert.equal(history.detail.mode, 'auto');
});

test('Un dépliage en attente ne survit pas au changement de dossier, une pause sur réception garde un seul retour', async t => {
  const scope = effectScope();
  t.after(() => scope.stop());
  const id = shallowRef('first'), pending = shallowRef(true), shown = shallowRef(420);
  const prefs = createViewPreferences(true);
  prefs.openPortableView(id.value, { version: 1 });
  const history = scope.run(() => useMapDetail(() => id.value, prefs))!;
  const group = 'group:eth:2:address';
  const expand = scope.run(() => useMapUnfold({
    detail: () => history.detail,
    groups: () => [{ id: group, chain: 'eth', depth: 2, type: 'address', total: 2250, shown: shown.value }],
    selected: () => '', pending: () => pending.value, ready: () => true,
    blocked: () => false, error: () => undefined, stage: history.stage, commit: history.change,
  }))!;
  const step = () => expand.step.value;
  expand.start('all');
  await nextTick();
  assert.equal(history.detail.groups[group], 1444);
  assert.equal(prefs.readCaseView('first').detail.mode, 'auto');
  id.value = 'second';
  await nextTick();
  id.value = 'first';
  await nextTick();
  assert.equal(step(), undefined);
  assert.equal(history.detail.mode, 'auto');
  expand.start('all');
  await nextTick();
  shown.value = 1444;
  pending.value = false;
  expand.pause();
  await nextTick();
  assert.equal(step()?.paused, true);
  assert.equal(prefs.readCaseView('first').detail.groups[group], 1444);
  pending.value = true;
  expand.resume();
  await nextTick();
  pending.value = false;
  expand.pause();
  await nextTick();
  assert.equal(step(), undefined);
  assert.equal(history.detail.mode, 'full');
  history.move(-1);
  assert.equal(history.detail.mode, 'auto');
  assert.equal(history.previous, undefined);
});

test('Le direct conserve la dernière carte pendant un échec et attend une relance explicite du nouveau périmètre', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const doc = Object.assign(new EventTarget(), { hidden: false });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  const scope = effectScope();
  t.after(() => {
    scope.stop();
    if (descriptor) Object.defineProperty(globalThis, 'document', descriptor);
    else Reflect.deleteProperty(globalThis, 'document');
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const current = shallowRef({ path: '/first', revision: 1, status: 'running' as const, flows: false, kind: '', suspended: false });
  const reads: string[] = [];
  let failing = true;
  const live = scope.run(() => useLiveMap(async <T>(path: string) => {
    reads.push(path);
    if (failing && path === '/second') throw new Error('Données indisponibles');
    return { nodes: [], edges: [], totalNodes: 0, totalEvents: 0, grouped: false, graphRevision: current.value.revision } as T;
  }, () => current.value))!;
  const flush = async () => { await nextTick(); t.mock.timers.tick(15001); await settle(); };
  await flush();
  const first = live.data;
  assert.ok(first);
  current.value = { ...current.value, path: '/second' };
  await flush();
  assert.equal(live.path, '/first');
  assert.match(live.error, /indisponibles/);
  for (let revision = 2; revision <= 10; revision++) {
    current.value = { ...current.value, revision };
    doc.dispatchEvent(new Event('visibilitychange'));
    await flush();
  }
  assert.equal(live.data, first);
  assert.deepEqual(reads, ['/first', '/second']);
  failing = false;
  live.retry();
  await flush();
  assert.equal(live.error, '');
  assert.equal(live.path, '/second');
  assert.equal(live.data?.graphRevision, 10);
  current.value = { ...current.value, revision: 11 };
  await flush();
  assert.equal(live.data?.graphRevision, 11);
  scope.stop();
  doc.dispatchEvent(new Event('visibilitychange'));
  current.value = { ...current.value, path: '/third' };
  await flush();
  assert.deepEqual(reads, ['/first', '/second', '/second', '/second']);
});
