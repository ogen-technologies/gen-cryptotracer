import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import { tronAddress } from '../packages/core/input.ts';
import type { OperationsOverview } from '../packages/core/supervision.ts';

test('sans base explicite, npm start et npm stop pilotent Docker sans basculer sur SQLite', {
  skip: process.platform === 'win32' && 'Shell POSIX requis',
}, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cryptotracer-docker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Use the real npm script, with a stub in place of the Docker launcher.
  copyFileSync('package.json', join(dir, 'package.json'));
  mkdirSync(join(dir, 'apps/server'), { recursive: true });
  copyFileSync('apps/server/launch.ts', join(dir, 'apps/server/launch.ts'));
  writeFileSync(join(dir, 'cryptotracer.sh'), 'echo "$@"\nexit "$TEST_STATUS"\n');
  for (const command of ['start', 'stop']) {
    for (const status of [0, 7]) {
      const result = spawnSync('npm', [command, '--silent'], {
        cwd: dir,
        env: { PATH: process.env.PATH, HOME: dir, TEST_STATUS: String(status) },
        encoding: 'utf8',
        timeout: 5000,
      });
      assert.equal(result.stdout.trim(), command);
      assert.equal(result.status, status, result.stderr);
      assert.equal(existsSync(join(dir, '.data')), false);
    }
  }
});

async function runtime(t: TestContext, source: ReturnType<typeof createServer>) {
  source.listen(0, '127.0.0.1');
  await once(source, 'listening');
  const dir = mkdtempSync(join(tmpdir(), 'cryptotracer-runtime-'));
  const children: ChildProcess[] = [];
  t.after(async () => {
    await Promise.all(children.map(async child => {
      if (child.exitCode !== null || child.signalCode) return;
      const stopped = once(child, 'exit');
      child.kill('SIGTERM');
      await stopped;
    }));
    source.closeAllConnections();
    await new Promise<void>((ok) => source.close(() => ok()));
    rmSync(dir, { recursive: true, force: true });
  });
  const provider = 'http://127.0.0.1:' + (source.address() as AddressInfo).port;
  const env = {
    ...process.env,
    DATABASE_URL: '',
    TRACER_SQLITE: join(dir, 'case.sqlite'),
    TRACER_EXPORT_DIR: join(dir, 'exports'),
    TRACER_SIM_THREADS: '1',
    PORT: '0',
    TRACER_PUBLISHED_PORT: '',
    BIND_HOST: '127.0.0.1',
    BTC_ESPLORA_URL: provider,
    TRON_API_URL: provider,
    TRON_NODE_URL: provider,
    TRONSCAN_PUBLIC_NAMES: '0',
    TRONGRID_API_KEY: '',
  };
  let diagnostics = '';
  function start(script: string) {
    const child = spawn(process.execPath, ['apps/server/' + script + '.ts'], {
      env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr.on('data', chunk => { diagnostics += String(chunk).slice(-2000); });
    children.push(child);
    return child;
  }
  async function listen(script: string) {
    const lines = createInterface({ input: start(script).stdout });
    for await (const line of lines) {
      const origin = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (origin) return origin;
    }
    throw Error(diagnostics || 'Console indisponible');
  }
  return { start, listen, errors: () => diagnostics };
}

test('le lancement local traite le premier nœud automatique TRON sans commande supplémentaire', {
  timeout: 30000,
}, async (t) => {
  const sample = JSON.parse(readFileSync(new URL('./fixtures/tron-usdt.json', import.meta.url), 'utf8'));
  const address = tronAddress(sample.info.log[0].topics[2].slice(-40));
  const block = { ...sample.header, transactions: sample.orderedTxIds.map((txID: string) => ({ txID })) };
  const responses = new Map([
    ['/walletsolidity/getnowblock', block],
    ['/walletsolidity/getblockbynum', block],
    ['/walletsolidity/gettransactionbyid', sample.tx],
    ['/walletsolidity/gettransactioninfobyid', sample.info],
    ['/walletsolidity/getaccount', {}],
  ]);
  const source = createServer((req, res) => {
    const path = req.url!.split('?')[0];
    if (path.startsWith('/v1/accounts/')) {
      const data = path === '/v1/accounts/' + address + '/transactions/trc20'
        ? [{ transaction_id: sample.tx.txID }] : [];
      res.end(JSON.stringify({ success: true, data, meta: {} }));
    } else {
      res.writeHead(responses.has(path) ? 200 : 404);
      res.end(JSON.stringify(responses.get(path)));
    }
  });
  const server = await runtime(t, source);
  const base = (await server.listen('launch')) + '/api/v1';
  async function post(path: string, data: object) {
    const res = await fetch(base + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
    assert.equal(res.status, 201, server.errors());
    return res.json();
  }
  const project = await post('/projects', { name: 'Test TRON' });
  const path = '/projects/' + project.id;
  const point = await post(path + '/primary-nodes', {
    input: address, candidate: 'tron:account:' + address, options: { explorationMode: 'auto' },
  });
  assert.equal(point.status, 'running');
  const run = base + '/runs/' + point.id;
  let result = point, ops: OperationsOverview | undefined;
  for (let i = 0; i < 100; i++) {
    await delay(100);
    result = await (await fetch(run)).json();
    if (result.status !== 'running') {
      ops = await (await fetch(run + '/operations?view=summary')).json();
      if (ops?.services.some(s => s.service === 'simulation' && s.workers > 0)) break;
    }
  }
  assert.equal(result.status, 'complete', server.errors() || result.reason);
  const { atlas } = await (await fetch(base + path)).json();
  assert.equal(atlas.nodes, 2);
  assert.equal(atlas.events, 1);
  assert.ok(ops?.hasActivity);
  assert.deepEqual(ops.services.filter(s => s.workers === 1).map(s => s.service).sort(), ['collector', 'simulation']);
});

test(
  'les processus distribués de la V1 tracent la transaction Bitcoin du bloc 170 via l’API',
  { timeout: 30000 },
  async (t) => {
    const { btc } = JSON.parse(
      readFileSync(new URL('./fixtures/mainnet.json', import.meta.url), 'utf8'),
    );
    const hash = btc.status.block_hash;
    const es = new Map<string, string>([
      ['/blocks/tip/height', '175'],
      ['/block-height/170', hash],
      ['/block/' + hash, JSON.stringify({ height: 170, id: hash, timestamp: btc.status.block_time })],
      ['/tx/' + btc.txid, JSON.stringify(btc)],
      [
        '/block/' + hash + '/txids',
        JSON.stringify(['b1fea52486ce0c62bb442b530a3f0132b826c74e473d1f2c220bfa78111c5082', btc.txid]),
      ],
    ]);
    const source = createServer((req, res) => {
      const entry = es.get(req.url!);
      res.writeHead(entry === undefined ? 404 : 200);
      res.end(entry);
    });
    const server = await runtime(t, source);
    const origin = await server.listen('main');
    const make = await fetch(origin + '/api/v1/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        input: btc.txid,
        candidate: 'btc:tx:' + btc.txid,
        options: { maxDepth: 1 },
      }),
    });
    assert.equal(make.status, 201);
    const url = origin + '/api/v1/runs/' + (await make.json()).id;
    const queued: OperationsOverview = await (await fetch(url + '/operations?view=summary')).json();
    assert.equal(queued.diagnosis.label, 'En attente du collecteur');
    assert.equal(queued.ready, 1);
    assert.equal(queued.hasActivity, false);
    server.start('worker');
    let result;
    for (let i = 0; i < 100; i++) {
      result = await (await fetch(url)).json();
      if (result.status !== 'running') break;
      await delay(100);
    }
    assert.equal(result.status, 'limited', server.errors() || result.reason);
    assert.equal(result.anchors.btc.hash, hash);
    assert.equal(result.events, 3);
    const dossier = await (await fetch(url + '/export/json')).json();
    const payment = dossier.events.find((e: { amount: string }) => e.amount === '1000000000');
    assert.equal(payment.proof.index, 1);
    assert.equal(payment.proof.position, 'vout/0');
    assert.ok(dossier.frontier.some((j: { state: string }) => j.state === 'limited'));
  },
);
