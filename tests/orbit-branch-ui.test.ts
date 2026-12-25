import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { app } from '../apps/server/app.ts';
import { database } from '../apps/server/db.ts';
import { control, createRun, insertEvent, insertNode } from '../apps/server/store.ts';
import { vertex, type Graph } from '../packages/core/model.ts';
import { layoutGraph, visibleGraph, type Point } from '../apps/web/src/map/layout.ts';
import { orbitLayout } from '../apps/web/src/map/orbit.ts';
import { branchScene, orbitForest } from '../apps/web/src/map/orbit-branch.ts';
import { route, onCurve } from '../apps/web/src/map/geometry.ts';
import { executablePath, screenPoint } from './browser-support.ts';
import { payment } from './simulation-store.ts';

test('Orbite ouvre des branches imbriquées, restitue la caméra et donne accès aux contreparties et à leurs preuves', {
  skip: !executablePath, timeout: 60000,
}, async t => {
  const db = await database('', ':memory:'), api = app(db);
  t.after(async () => { await api.close(); await db.close(); });
  const root = vertex('tron', 'origine'), hub = vertex('tron', 'pivot'), outside = vertex('tron', 'externe');
  const id = await createRun(db, root, {}, 'Branches orbitales');
  await db.atomic(async q => {
    await insertNode(q, id, hub, 1, root.id);
    await insertNode(q, id, outside, 1, root.id);
    for (let i = 0; i < 85; i++) {
      const row = payment(i + 1, hub.value, 'wallet-' + i, 1);
      await insertNode(q, id, row.to, 2, hub.id, row.id);
      await insertEvent(q, id, row);
    }
    await insertEvent(q, id, payment(99, 'wallet-0', outside.value, 25));
  });
  await control(db, id, 'pause');
  const url = await api.listen({ host: '127.0.0.1', port: 0 });
  const graph = (await api.inject('/api/v1/runs/' + id + '/graph?mode=full')).json<Graph>();
  const layout = orbitLayout(layoutGraph(graph, root.id)), forest = orbitForest(layout);
  const local = (id: string, limit: number) => branchScene(layout, visibleGraph(layout,'','',false,false,true),
    forest, new Set(layout.nodes.map(n => n.index)), layout.index.get(id)!, limit);
  const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'fr-FR', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 }, hasTouch: true });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(7500);
  await page.addInitScript(id => { localStorage.setItem('tracer.dossier', id); }, id);
  await page.goto(url);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const surface = page.locator('canvas.surface'), overlay = page.locator('.map-stage .overlay');
  const draw = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  async function clickAt(p: Point) {
    await draw();
    const screen = await screenPoint(surface, p), box = (await overlay.boundingBox())!;
    await page.mouse.click(box.x + screen.x, box.y + screen.y);
  }
  async function camera() {
    await draw();
    return surface.evaluate(el => {
      const gl = (el as HTMLCanvasElement).getContext('webgl2')!, pr = gl.getParameter(gl.CURRENT_PROGRAM);
      const uniform = (key: string) => gl.getUniform(pr, gl.getUniformLocation(pr, key)!);
      return [uniform('scale'), ...uniform('center'), ...uniform('rotation'), uniform('inverseDistance')];
    });
  }
  await button('Orbite').click();
  await page.locator('.map-stage[data-renderer="webgl2"][data-motion="idle"]').waitFor();
  await clickAt(layout.nodes[layout.root].point);
  const explore = button('Explorer la branche');
  await explore.waitFor();
  await button('Zoom avant').click();
  const original = await camera();
  await explore.press('Enter');
  const bar = page.locator('.orbit-branch');
  await bar.getByText('Descendants directs 2 / 2', { exact: false }).waitFor();
  const first = local(root.id, 80);
  await clickAt(first.layout.nodes[layout.index.get(hub.id)!].point);
  await explore.waitFor();
  await button('Zoom avant').click();
  const prior = await camera();
  await explore.click();
  await bar.getByText(/Descendants directs 80 \/ 85/).waitFor();
  await button('Types de liens').click();
  const relations = page.getByRole('radio', { name: 'Relations', exact: true });
  await relations.check();
  await relations.press('Escape');
  await bar.getByText(/Contreparties externes 1$/).waitFor();
  await button('Types de liens').click();
  const both = page.getByRole('radio', {name:'Les deux',exact:true});
  await both.check();
  await both.press('Escape');
  await bar.getByText(/Contreparties externes 2$/).waitFor();
  await button('Tout afficher').click();
  await bar.getByText(/Descendants directs 85 \/ 85/).waitFor();
  await page.keyboard.press('Escape');
  await bar.getByText(/Descendants directs 2 \/ 2/).waitFor();
  assert.deepEqual(await camera(), prior);
  for (let i = 0; i < 21; i++) await button('Zoom arrière').click();
  await draw();
  const tap = await screenPoint(surface, first.layout.nodes[layout.root].point), canvasBox = (await overlay.boundingBox())!;
  await page.touchscreen.tap(canvasBox.x + tap.x, canvasBox.y + tap.y);
  const choices = page.getByRole('dialog', { name: 'Nœuds superposés' });
  await choices.getByRole('searchbox').fill('pivot');
  await choices.locator('li button').click();
  await choices.waitFor({ state: 'hidden' });
  await explore.click();
  const branch = local(hub.id, 80);
  const counterparty = branch.layout.nodes[layout.index.get(outside.id)!];
  assert.equal(counterparty.orbitRole, 'counterparty');
  await clickAt(counterparty.point);
  await page.getByRole('region', {name:'Inspection',exact:true}).getByText('externe', {exact:false}).first().waitFor();
  const link = branch.view.links.find(l => l.data.to === outside.id && l.data.count)!;
  await draw();
  const a = await screenPoint(surface, branch.layout.nodes[link.a].point), b = await screenPoint(surface, branch.layout.nodes[link.b].point);
  const at = onCurve(route(a,b,link.lane,false,true), .63), box = (await overlay.boundingBox())!;
  // Loss of WebGL must preserve the local draw coordinates and proof hit targets.
  await surface.evaluate(el => (el as HTMLCanvasElement).getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext());
  await page.locator('.map-stage[data-renderer="canvas2d"][data-motion="idle"]').waitFor();
  await page.mouse.click(box.x + at.x, box.y + at.y);
  await page.locator('.pair-sheet').waitFor();
  await button('Retour').click();
  await button('Retour').click();
  await bar.getByText(/Descendants directs/).waitFor({ state:'hidden' });
  assert.equal(await bar.getByRole('button',{name:'Explorer la branche'}).count(), 1);
  // Persisted overview belongs to the camera captured before opening the first branch.
  const stored = await page.evaluate(() => Object.entries(localStorage).filter(([k])=>k.startsWith('tracer.atlas.v1.'))
    .map(([,s]) => JSON.parse(s).cameras?.orbit).find(Boolean));
  assert.ok(stored?.scale > 0 && original[0] > 0);
  assert.deepEqual(errors, []);
});

test('Une collecte en rafale attend la fin du geste et garde le nœud inspecté au même pixel', {
  skip: !executablePath, timeout: 45000,
}, async t => {
  const db = await database('', ':memory:'), api = app(db);
  t.after(async () => { await api.close(); await db.close(); });
  const seed = vertex('tron', 'origine'), id = await createRun(db, seed, {}, 'Collecte orbitale');
  const graph: Graph = { nodes: [{ ...seed, depth: 0 }], edges: [], totalNodes: 1, totalEvents: 0, grouped: false };
  function add(name: string, parent: Graph['nodes'][number], orbitSlot: number) {
    const n = { ...vertex('tron', name), depth: parent.depth + 1, parent: parent.id, orbitSlot };
    graph.nodes.push(n);
    graph.edges.push({ id: String(graph.edges.length), from: parent.id, to: n.id, count: 1, kind: 'transfer' });
    graph.totalNodes++; graph.totalEvents++;
    return n;
  }
  const hubs = Array.from({ length: 24 }, (_, i) => add('hub-' + i,graph.nodes[0],i));
  const children = hubs.map(h => Array.from({length:16}, (_,i) => add(h.value + '-' + i,h,i)));
  const old = structuredClone(graph), before = layoutGraph(old, seed.id);
  for (let i=0; i<250; i++) add('new-' + i,children[0][i % 16],Math.floor(i / 16));
  const after = layoutGraph(graph, seed.id);
  const move = (n: typeof hubs[number]) => {
    const a=before.nodes[before.index.get(n.id)!].orbit, b=after.nodes[after.index.get(n.id)!].orbit;
    return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
  };
  const tracked = [...hubs].sort((a,b) => move(b) - move(a))[0];
  assert.ok(move(tracked) > 10);
  const url = await api.listen({ host:'127.0.0.1', port:0 });
  const browser = await chromium.launch({executablePath, args:['--enable-unsafe-swiftshader']});
  t.after(() => browser.close());
  const page = await browser.newPage({locale:'fr-FR',reducedMotion:'reduce',viewport:{width:1440,height:900}});
  page.setDefaultTimeout(7500);
  await page.addInitScript(({id,selected})=>{
    localStorage.setItem('tracer.dossier',id);
    localStorage.setItem('tracer.atlas.v1.'+id,JSON.stringify({ version:1, selected, density:'all', projection:'orbit', detail:{mode:'full',groups:{}} }));
    const gl=WebGL2RenderingContext.prototype, draw=gl.drawArrays;
    gl.drawArrays=function(mode, first, count) {
      if(mode===this.POINTS) document.documentElement.dataset.orbitPoints=String(count);
      return draw.call(this,mode,first,count);
    };
  },{id,selected:tracked.id});
  let response=old, reads=0;
  await page.route('**/graph?*',async req => { reads++; await req.fulfill({ json:response }); });
  const errors: string[]=[]; page.on('pageerror',err=>errors.push(err.message));
  await page.goto(url);
  const canvas=page.locator('canvas.surface'), overlay=page.locator('canvas.overlay');
  const points=(n:number)=>page.waitForFunction(count=>Number(document.documentElement.dataset.orbitPoints)===count,n);
  await points(old.nodes.length);
  const at=await screenPoint(canvas,before.nodes[before.index.get(tracked.id)!].orbit);
  const box=(await overlay.boundingBox())!;
  // Hold a camera gesture while the real revision stream delivers a new graph.
  await page.mouse.move(box.x+box.width*.64,box.y+box.height*.56);
  await page.mouse.down();
  const priorReads=reads;
  response=graph;
  const revision = page.waitForResponse(r => r.url().includes('/graph?') && r.ok());
  await db.atomic(async q => {
    const row = payment(1, seed.value, 'new-0', 10);
    await insertNode(q, id, row.to, 1, seed.id, row.id);
    await insertEvent(q, id, row);
    await q.rows('UPDATE runs SET revision=revision+1 WHERE id=$1', [id]);
  });
  await revision;
  await page.waitForTimeout(250);
  assert.ok(reads>priorReads);
  assert.equal(await page.evaluate(()=>Number(document.documentElement.dataset.orbitPoints)),old.nodes.length);
  await page.mouse.move(box.x+box.width*.64+4,box.y+box.height*.56);
  await page.mouse.move(box.x+box.width*.64,box.y+box.height*.56);
  await page.mouse.up();
  await page.waitForFunction(count=>Number(document.documentElement.dataset.orbitPoints)>count,old.nodes.length);
  const next=await screenPoint(canvas,after.nodes[after.index.get(tracked.id)!].orbit);
  assert.ok(Math.hypot(at.x-next.x,at.y-next.y)<1, 'The inspected node should remain within one CSS pixel');
  assert.deepEqual(errors,[]);
});
