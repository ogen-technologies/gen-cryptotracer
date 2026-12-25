import assert from 'node:assert/strict';
import test from 'node:test';
import { base58 } from '@scure/base';
import { bnbName } from '../apps/server/adapters/bnb-name.ts';
import { solanaName } from '../apps/server/adapters/solana-name.ts';
import { retainUnverifiedFacts } from '../apps/server/profile-names.ts';
import { binanceDisclosure } from '../packages/core/binance-disclosure.ts';
import { publicLabel } from '../packages/core/labels.ts';
import { resolveInput } from '../packages/core/input.ts';
import { vertex } from '../packages/core/model.ts';
import {
  missingNameMessage,
  rankedNames,
  type ProfileSnapshot,
} from '../packages/core/account-profile.ts';

test('les adresses documentées sont valides et isolées par réseau et type de nœud', () => {
  for (const [chain, addresses] of Object.entries(binanceDisclosure))
    for (const address of addresses) {
      const match = resolveInput(address).find((c) => c.node.chain === chain);
      assert.ok(match, address);
      assert.ok(publicLabel(match.node)?.source.startsWith('https://'), address);
    }
  const bsc = binanceDisclosure.bsc[3];
  assert.equal(publicLabel(vertex('bsc', bsc))?.asOf, '2022-11-10');
  assert.equal(publicLabel(vertex('eth', bsc)), undefined);
  assert.equal(publicLabel(vertex('bsc', bsc, 'transaction')), undefined);
});

test('une panne de la source conserve le nom daté et un relevé positif vide peut le retirer', () => {
  const previous: ProfileSnapshot = {
    observedAt: 12345,
    names: [
      {
        source: 'index.test',
        label: 'Étiquette publique Blockscout',
        value: 'Atelier',
        section: 'Index',
      },
      { source: 'rpc.test', label: 'Nom du contrat', value: 'Ancien nom', section: 'Code' },
    ],
    facts: [],
    coverage: [],
  };
  const current: ProfileSnapshot = {
    observedAt: 23456,
    names: [],
    facts: [],
    coverage: [
      { label: 'Index', source: 'index.test', names: true, state: 'unavailable' },
      { label: 'Code', source: 'rpc.test', names: true, state: 'covered' },
    ],
  };
  assert.match(missingNameMessage('eth', current, false), /incomplète/);
  retainUnverifiedFacts(current, previous);
  assert.deepEqual(
    current.names.map((n) => [n.value, n.observedAt]),
    [['Atelier', 12345]],
  );
  assert.equal(
    rankedNames([
      ...current.names,
      { source: 'rpc.test', label: 'Nom du contrat', value: 'Nom actuel' },
    ])[0].value,
    'Nom actuel',
  );
  assert.match(
    missingNameMessage('btc', { ...current, coverage: [current.coverage[1]] }, false),
    /Esplora/,
  );
});

test('SPACE ID vérifie la résolution directe de la préférence inverse au même bloc', async () => {
  const wallet = '0xb5932a6b7d50a966aec6c74c97385412fb497540';
  const registry = '0x08ced32a7f3eec915ba84415e9c07a7286977956',
    resolver = '0x' + '1'.repeat(40);
  const reverse = '3c461069c03608a9dab0a93be02bb506d6ff8aaa1ec05ca34ad099dade7f5085';
  const forward = 'b79823769e3cb2b91391009234a048603f0fe259882303d115d10603fbcbf28e';
  const word = (x: string) => x.padStart(64, '0');
  let destination = wallet;
  const call = async (method: string, params: unknown[]) => {
    if (method === 'eth_blockNumber') return '0x2a';
    const [contract, at] = params as [{ to: string; data: string }, string];
    assert.equal(method, 'eth_call');
    assert.equal(at, '0x2a');
    if (contract.to === registry) {
      assert.ok([reverse, forward].includes(contract.data.slice(10)));
      assert.equal(contract.data.slice(0, 10), '0x0178b8bf');
      return '0x' + word(resolver.slice(2));
    }
    assert.equal(contract.to, resolver);
    if (contract.data === '0x691f3431' + reverse)
      return (
        '0x' + word('20') + word('b') + Buffer.from('spaceid.bnb').toString('hex').padEnd(64, '0')
      );
    assert.equal(contract.data, '0x3b3b57de' + forward);
    return '0x' + word(destination.slice(2));
  };
  assert.deepEqual(await bnbName(wallet, call), { height: 42, name: 'spaceid.bnb' });
  destination = resolver;
  assert.equal((await bnbName(wallet, call)).name, undefined);
});

test('SNS lie le sous-domaine et son parent au registre et relit le détenteur au même slot', async () => {
  const wallet = 'US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx';
  const primary = '2UZbNPuKjqmBzzXagSeZEr2JyXHn6T8e7Qtc8PJf9CXm';
  const parent = 'CgZFNuhHjTiU5Dx7jBcsj2CgcpKdPd1afPUeC5ZJejMH';
  const sub = 'Es8hHpkKgzZmquEYfebA8nPcGN3AXybLZq8eVBaE2ZA3';
  const reverseSub = '3Sd8svaE4gPKLyAochAJocp3b5D97QMKCAuN8dRDYUcJ';
  const reverseParent = '2JTWNpp8rKDQQfYWGoFLaQCzoALsmcqQ1khtSkEf3Uaa';
  const root = '58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx';
  const cls = '33m47vH6Eav6jr5Ry86XjhRft2jRBLDnDgPSHoquXi2Z',
    zero = '1'.repeat(32);
  const row = (owner: string, data: Buffer) => ({
    owner,
    data: [data.toString('base64'), 'base64'],
  });
  const registry = (p: string, owner: string, c: string, name = '') => {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(Buffer.byteLength(name));
    return row(
      'namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX',
      Buffer.concat([
        base58.decode(p),
        base58.decode(owner),
        base58.decode(c),
        size,
        Buffer.from(name),
      ]),
    );
  };
  const records = new Map([
    [
      primary,
      row(
        '85iDfUvr3HJyLM2zcq5BXSiDvUWfw6cSE1FfNBo8Ap29',
        Buffer.concat([Buffer.of(1), base58.decode(sub)]),
      ),
    ],
    [sub, registry(parent, wallet, zero)],
    [parent, registry(root, wallet, zero)],
    [reverseSub, registry(parent, cls, cls, '\0pay')],
    [reverseParent, registry(zero, cls, cls, 'atlas')],
  ]);
  const call = async (method: string, params: unknown[]) => {
    if (method === 'getAccountInfo')
      return { context: { slot: 100 }, value: records.get(String(params[0])) ?? null };
    assert.equal(method, 'getMultipleAccounts');
    assert.deepEqual(params[0], [primary, sub, reverseSub, parent, reverseParent]);
    return { context: { slot: 101 }, value: (params[0] as string[]).map((k) => records.get(k)) };
  };
  assert.equal((await solanaName(wallet, call)).name, 'pay.atlas.sns');
  records.set(reverseParent, registry(zero, cls, cls, 'other'));
  await assert.rejects(solanaName(wallet, call), /SNS/);
  records.set(sub, registry(parent, parent, zero));
  assert.equal((await solanaName(wallet, call)).name, undefined);
  records.delete(primary);
  assert.equal((await solanaName(wallet, call)).name, undefined);
});
