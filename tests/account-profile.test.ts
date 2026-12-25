import assert from 'node:assert/strict';
import test from 'node:test';
import { base58 } from '@scure/base';
import { database } from '../apps/server/db.ts';
import { vertex } from '../packages/core/model.ts';
import { AccountReading } from '../apps/server/adapters/account-reading.ts';
import { tronAccount } from '../apps/server/adapters/tron-account.ts';
import { evmAccount } from '../apps/server/adapters/evm-account.ts';
import { solanaAccount } from '../apps/server/adapters/solana-account.ts';
import { tokenPrograms } from '../apps/server/adapters/solana.ts';
import { address, verifyAccountProfiles } from './account-profile-fixture.ts';
import { SourceError } from '../apps/server/adapters/base.ts';

test('fiche SQLite, lectures progressives et idempotentes, quotas, pagination et suppression', async () => {
  const db = await database('', ':memory:');
  try {
    await verifyAccountProfiles(db);
  } finally {
    await db.close();
  }
});
test('TRON conserve les noms sourcés, le rôle et la distinction TRX disponible / immobilisé', async () => {
  const account = vertex('tron', address(1));
  const inspect = tronAccount(
    'https://node.test',
    'https://index.test',
    async (path) => {
      if (path.endsWith('getcontract'))
        return {
          contract_address: account.value,
          name: 'Contrat déclaré',
          origin_address: address(2),
          abi: { entrys: [{ type: 'Function', name: 'transfer' }] },
        };
      if (path.endsWith('getassetissuebyid')) return { id: '1000123', abbr: '4142', precision: 2 };
      return {
        address: account.value,
        account_name: Buffer.from('Nom du compte').toString('hex'),
        type: 'Contract',
        balance: 0,
        assetV2: [{ key: '1000123', value: '800' }],
        frozenV2: [{ amount: '90' }],
      };
    },
    async (path) =>
      path.includes('/info')
        ? {
            success: true,
            data: [{ contract_address: account.value, type: 'trc20', name: 'Mon jeton' }],
          }
        : { success: true, meta: {}, data: [] },
  );
  const identity = new AccountReading(),
    holdings = new AccountReading();
  await inspect(account, 'identity', identity, async () => []);
  assert.deepEqual(
    identity.snapshot.names.map((n) => [n.value, n.source]),
    [
      ['Nom du compte', 'node.test'],
      ['Contrat déclaré', 'node.test'],
      ['Mon jeton', 'index.test'],
    ],
  );
  assert.ok(identity.snapshot.facts.some((f) => f.value === 'transfer'));
  await inspect(account, 'assets', holdings, async () => []);
  assert.deepEqual(
    [...holdings.assets.values()].map((h) => [h.category, h.symbol, h.amount]),
    [
      ['native', 'TRX', '0'],
      ['staked', 'TRX', '90'],
      ['token', 'AB', '800'],
    ],
  );
});
test('Blockscout retient les noms publics, le proxy et les NFT individualisés', async () => {
  const node = vertex('eth', '0x' + '1'.repeat(40)),
    token = '0x' + '2'.repeat(40);
  const inspect = evmAccount(
    'eth',
    'https://rpc.test',
    'https://index.test',
    async (m) => (m === 'eth_blockNumber' ? '0x10' : '0x0'),
    async (path) => {
      if (path.endsWith('/tokens'))
        return {
          items: [
            {
              token: { address_hash: token, symbol: 'ABC', decimals: '0' },
              value: '9007199254740993111',
            },
          ],
          next_page_params: null,
        };
      if (path.endsWith('/nft'))
        return {
          items: [{ token: { address_hash: token, symbol: 'ABC', type: 'ERC-721' }, id: '0' }],
          next_page_params: null,
        };
      if (path.startsWith('smart-contracts/'))
        return { name: 'Jeton vérifié', abi: [{ name: 'approve', type: 'function' }] };
      return {
        hash: node.value,
        is_contract: true,
        is_verified: true,
        name: 'Token A',
        ens_domain_name: 'public.eth',
        public_tags: [{ display_name: 'Tag public' }],
        metadata: {tags: [{tagType:'name',name:'Deuxième nom'}, {tagType:'category',name:'CEX'}]},
        private_tags: [{ display_name: 'Secret' }],
        watchlist_names: [{ display_name: 'Liste privée' }],
        proxy_type: 'eip1967',
        implementations: [{ address_hash: token }],
        token: { type: 'ERC-20' },
      };
    },
  );
  const info = new AccountReading(),
    held = new AccountReading();
  await inspect(node, 'identity', info, async () => []);
  assert.ok(info.snapshot.names.some((n) => n.value === 'Tag public'));
  assert.ok(info.snapshot.names.some((n) => n.value === 'Deuxième nom' && n.nameKind === 'explorer'));
  assert.ok(!info.snapshot.names.some(n => n.value.toLowerCase() === 'cex'));
  assert.equal(info.snapshot.names[0].value, 'Tag public');
  assert.ok(!JSON.stringify(info.snapshot).includes('Secret'));
  assert.ok(!JSON.stringify(info.snapshot).includes('Liste privée'));
  assert.ok(info.snapshot.facts.some((n) => n.value === 'eip1967'));
  await inspect(node, 'assets', held, async () => []);
  assert.equal(held.assets.size, 3);
  assert.equal([...held.assets.values()].find((h) => h.tokenId === '0')?.amount, '1');
  assert.equal(held.snapshot.coverage[0].height, 16);
});
test('BSC sans index confirme au bloc le solde de chaque jeton connu et expose la couverture partielle', async () => {
  const node = vertex('bsc', '0x' + '1'.repeat(40)),
    token = '0x' + '2'.repeat(40);
  const inspect = evmAccount(
    'bsc',
    'https://rpc.test',
    'https://rpc.test',
    async (m, args) => {
      if (m === 'nr_getTokenHoldings')
        throw Object.assign(new SourceError('Méthode inconnue'), { rpcCode: -32601 });
      if (m === 'eth_blockNumber') return '0x2a';
      if (m === 'eth_getBalance') return '0x01';
      assert.equal(m, 'eth_call');
      assert.equal(args[1], '0x2a');
      return '0x20000000000001';
    },
    async () => assert.fail(),
  );
  const held = new AccountReading();
  await inspect(node, 'assets', held, async () => [
    { id: 'bsc:' + token, symbol: 'X', decimals: 0 },
  ]);
  assert.deepEqual(held.issues, []);
  assert.equal([...held.assets.values()][1].amount, '9007199254740993');
  assert.equal(held.snapshot.coverage.at(-1)?.state, 'partial');
});
test('NodeReal parcourt les pages BEP-20, les collections et tous les identifiants de NFT', async () => {
  const addr = (n: number) => '0x' + n.toString(16).padStart(40, '0');
  const node = vertex('bsc', addr(1));
  const inspect = evmAccount(
    'bsc',
    'https://rpc.test',
    'https://rpc.test',
    async (method, args) => {
      switch (method) {
        case 'eth_blockNumber':
          return '0x10';
        case 'eth_getBalance':
          return '0x0';
        case 'nr_getTokenHoldings':
          return {
            totalCount: '0x2',
            details: [
              {
                tokenAddress: addr(args[1] === '0x1' ? 2 : 3),
                tokenSymbol: 'A',
                tokenDecimails: '0x12',
                tokenBalance: '0x20000000000001',
              },
            ],
          };
        case 'nr_getNFTHoldings':
          return args[1] === 'erc1155'
            ? { totalCount: '0x0', details: [] }
            : { totalCount: '0x1', details: [{ tokenAddress: addr(4), tokenName: 'Collection' }] };
        case 'nr_getNFTInventory':
          return {
            pageKey: args[3] === '' ? 'next' : '',
            details: [
              {
                tokenAddress: addr(4),
                tokenId: args[3] === '' ? '0x0' : '0x11',
                balance: '0x1',
              },
            ],
          };
        default:
          assert.fail(method);
      }
    },
    async () => assert.fail(),
  );
  const held = new AccountReading();
  await inspect(node, 'assets', held, async () => assert.fail());
  assert.deepEqual(held.issues, []);
  const tokens = [...held.assets.values()].filter((h) => h.category === 'token');
  assert.deepEqual(
    tokens.map((t) => [t.decimals, t.amount]),
    [
      [18, '9007199254740993'],
      [18, '9007199254740993'],
    ],
  );
  assert.deepEqual(
    [...held.assets.values()].filter((h) => h.category === 'nft').map((h) => h.tokenId),
    ['0', '17'],
  );
});
test('Solana additionne les comptes d’un même mint, conserve les slots et les soldes en l’absence du compte système', async () => {
  const key = (n: number) => base58.encode(new Uint8Array(32).fill(n));
  const node = vertex('sol', key(3)),
    mint = key(8);
  const inspect = solanaAccount('https://sol.test', tokenPrograms, async (m, args) => {
    if (m === 'getAccountInfo') return { context: { slot: 98 }, value: null };
    if (m === 'getMultipleAccounts') return { value: [null] };
    assert.equal(m, 'getTokenAccountsByOwner');
    const program = (args[1] as { programId: string }).programId;
    return {
      context: { slot: 99 },
      value:
        program === tokenPrograms[1]
          ? []
          : ['5', '20'].map((amount, i) => ({
              pubkey: key(10 + i),
              account: {
                owner: program,
                data: {
                  parsed: {
                    type: 'account',
                    info: {
                      mint,
                      owner: node.value,
                      tokenAmount: { amount, decimals: 0 },
                    },
                  },
                },
              },
            })),
    };
  });
  const held = new AccountReading();
  await inspect(node, 'assets', held, async () => []);
  assert.equal(held.assets.size, 1);
  assert.deepEqual(held.issues, []);
  assert.equal([...held.assets.values()][0].amount, '25');
  assert.equal([...held.assets.values()][0].category, 'token');
  assert.equal(held.snapshot.coverage[1].height, 99);
});
