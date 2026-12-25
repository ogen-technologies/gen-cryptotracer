import { nativeAsset, type Vertex } from '../../../packages/core/model.ts';
import type { ProfileCoverage } from '../../../packages/core/account-profile.ts';
import {
  clean,
  cursorGuard,
  decimals,
  units,
  type AccountInspection,
  type AccountReading,
  type KnownAssets,
} from './account-reading.ts';
import { SourceError, type Data } from './base.ts';
import { bnbName } from './bnb-name.ts';

type Evm = 'eth' | 'etc' | 'bsc';
type Call = (method: string, params: unknown[]) => Promise<any>;
type Api = (path: string, params?: Data) => Promise<any>;
function address(value: unknown): string {
  if (typeof value !== 'string' || !/^0x[\da-f]{40}$/i.test(value))
    throw new SourceError('Adresse de contrat EVM illisible.');
  return value.toLowerCase();
}
const standards: Record<string, string> = {
  'ERC-20': 'Jeton fongible échangeable entre comptes.',
  'ERC-721': 'Collection dont chaque NFT possède un identifiant unique.',
  'ERC-1155': 'Contrat gérant plusieurs types de jetons, chacun avec son propre identifiant.',
};
async function blockscoutPages(api: Api, path: string, params: Data, accept: (r: Data) => void) {
  const guard = cursorGuard();
  let next: Data | null = {};
  while (next) {
    guard(next);
    const page = await api(path, { ...next, ...params });
    if (!Array.isArray(page?.items) || !Object.hasOwn(page, 'next_page_params'))
      throw new SourceError('Pagination Blockscout illisible.');
    for (const item of page.items) accept(item);
    next = page.next_page_params;
    if (next !== null && (typeof next !== 'object' || Array.isArray(next)))
      throw new SourceError('Curseur Blockscout invalide.');
  }
}
function blockscoutIdentity(d: Data, reading: AccountReading, c: ProfileCoverage) {
  for (const t of d.public_tags ?? [])
    reading.fact(c, 'Étiquette publique Blockscout', t?.display_name || t?.label, 'explorer');
  for (const t of d.metadata?.tags ?? []) {
    if (!t) continue;
    if (t.tagType === 'protocol' || t.tagType === 'generic' || t.tagType === 'category') {
      const category = String(t.name ?? '')
        .trim()
        .toLowerCase();
      if (['cex', 'centralized exchange', 'custodian', 'custodial service'].includes(category))
        reading.fact(c, 'Catégorie du service', category);
    }
    if (t.tagType === 'name' || t.tagType === 'name_tag')
      reading.fact(c, 'Étiquette publique Blockscout', t.name, 'explorer');
  }
  reading.fact(c, 'Nom de domaine', d.ens_domain_name, 'domain');
  reading.fact(c, d.is_contract ? 'Nom du contrat' : 'Nom public Blockscout', d.name,
    d.is_contract ? 'contract' : 'explorer');
  if (typeof d.is_contract === 'boolean') {
    reading.snapshot.accountType = d.is_contract ? 'contract' : 'address';
    reading.fact(
      c,
      'État de l’adresse',
      d.is_contract ? 'Code de contrat présent' : 'Adresse sans code de contrat',
    );
  }
  if (!d.is_contract) return;
  if (!d.token?.address_hash || address(d.token.address_hash) === address(d.hash))
    reading.fact(c, 'Nom du jeton', d.token?.name, 'token');
  reading.fact(c, 'Standard', d.token?.type);
  reading.fact(c, 'Fonction du standard', standards[d.token?.type]);
  if (typeof d.is_verified === 'boolean')
    reading.fact(
      c,
      'Code source',
      d.is_verified ? 'Vérifié par Blockscout' : 'Non vérifié par Blockscout',
    );
  reading.fact(c, 'Créateur', d.creator_address_hash);
  reading.fact(c, 'Proxy', d.proxy_type);
  for (const impl of d.implementations ?? [])
    reading.fact(c, 'Implémentation', impl.address_hash || impl.address);
}
async function knownBalances(
  node: Vertex,
  at: string,
  call: Call,
  known: KnownAssets,
  reading: AccountReading,
  c: ProfileCoverage,
) {
  c.state = 'partial';
  c.detail = 'Inventaire limité aux jetons déjà observés pour cette adresse dans le dossier.';
  if (at !== 'latest' && Number.isSafeInteger(Number(at))) c.height = Number(at);
  const owner = address(node.value).slice(2).padStart(64, '0');
  let failures = 0;
  for (const asset of await known()) {
    const to = asset.id.split(':')[1];
    if (!/^0x[\da-f]{40}$/i.test(to)) continue;
    const read = (data: string) => call('eth_call', [{ to, data }, at]);
    try {
      if (asset.tokenId === undefined) {
        reading.holding(c, asset, await read('0x70a08231' + owner), 'token', 'Jeton EVM');
      } else {
        const id = BigInt(units(asset.tokenId)).toString(16).padStart(64, '0');
        const supports = async (id: string) =>
          units(await read('0x01ffc9a7' + id.padEnd(64, '0'))) === '1';
        const is721 = await supports('80ac58cd');
        if (!is721 && !(await supports('d9b67a26')))
          throw new SourceError('Interface NFT non reconnue.');
        const quantity = is721
          ? Number(String(await read('0x6352211e' + id)).toLowerCase() === '0x' + owner)
          : await read('0x00fdd58e' + owner + id);
        reading.holding(c, asset, quantity, 'nft', is721 ? 'ERC-721' : 'ERC-1155');
      }
    } catch (e) {
      if (e instanceof SourceError && e.retry) throw e;
      failures++;
    }
  }
  if (failures) {
    c.detail += ' Soldes non vérifiés : ' + failures + '.';
    reading.issues.push(c.label + ' · ' + c.detail);
  }
}
async function nodeRealPages(
  call: Call,
  method: string,
  args: string[],
  accept: (r: Data) => Promise<void> | void,
) {
  const guard = cursorGuard();
  let count = 0n;
  for (let page = 1; ; page++) {
    const r = await call(method, [...args, '0x' + page.toString(16), '0x64']);
    if (!Array.isArray(r?.details)) throw new SourceError('Liste NodeReal illisible.');
    if (r.details.length) guard(r.details.map((d: Data) => d.tokenAddress));
    for (const item of r.details) await accept(item);
    count += BigInt(r.details.length);
    if (count >= BigInt(units(r.totalCount))) return;
    if (!r.details.length) throw new SourceError('Page NodeReal manquante.');
  }
}
function rpcText(raw: unknown) {
  if (typeof raw !== 'string' || !/^0x(?:[\da-f]{2})+$/i.test(raw)) return '';
  const bytes = Buffer.from(raw.slice(2), 'hex');
  if (bytes.length === 32) return clean(bytes.toString('utf8'));
  if (bytes.length < 64 || BigInt('0x' + bytes.subarray(0, 32).toString('hex')) !== 32n) return '';
  const len = BigInt('0x' + bytes.subarray(32, 64).toString('hex'));
  return len <= BigInt(bytes.length - 64)
    ? clean(bytes.subarray(64, 64 + Math.min(Number(len), 240)).toString())
    : '';
}
export function evmAccount(
  chain: Evm,
  url: string,
  index: string,
  call: Call,
  api: Api,
): AccountInspection {
  return async (node, part, reading, known) => {
    const addr = address(node.value),
      path = 'addresses/' + addr;
    let contract = false,
      verified = false;
    if (part === 'identity') {
      if (chain !== 'bsc') {
        await reading.section('Identité publique Blockscout', index, async (c) => {
          c.names = true;
          const d = await api(path);
          if (address(d.hash) !== addr) throw new SourceError('Adresse Blockscout incohérente.');
          c.names = ['public_tags', 'metadata', 'ens_domain_name', 'name'].some(key => Object.hasOwn(d, key));
          blockscoutIdentity(d, reading, c);
          contract = d.is_contract === true;
          verified = d.is_verified === true;
        });
        if (verified && contract)
          await reading.section('Interface du contrat vérifié', index, async (c) => {
            c.names = true;
            const d = await api('smart-contracts/' + addr);
            reading.fact(c, 'Nom du contrat vérifié', d.name, 'contract');
            if (Array.isArray(d.abi))
              reading.fact(
                c,
                'Fonctions déclarées dans l’ABI',
                [
                  ...new Set(
                    d.abi
                      .filter((f: Data) => f.type === 'function')
                      .map((f: Data) => clean(f.name)),
                  ),
                ]
                  .slice(0, 12)
                  .join(', '),
              );
          });
        if (!reading.issues.length || contract) return;
      }
      await reading.section('Code déployé', url, async (c) => {
        const code = await call('eth_getCode', [addr, 'latest']);
        if (typeof code !== 'string' || !/^0x(?:[\da-f]{2})*$/i.test(code))
          throw new SourceError('Code EVM illisible.');
        contract = code !== '0x' && !/^0xef0100[\da-f]{40}$/i.test(code);
        reading.snapshot.accountType = contract ? 'contract' : 'address';
        reading.fact(
          c,
          'État de l’adresse',
          contract
            ? 'Contrat avec code déployé'
            : code === '0x'
              ? 'Adresse sans code de contrat'
              : 'Compte à code délégué',
        );
        if (contract) {
          c.names = true;
          for (const [id, standard] of [
            ['80ac58cd', 'ERC-721'],
            ['d9b67a26', 'ERC-1155'],
          ]) {
            try {
              const result = await call('eth_call', [
                { to: addr, data: '0x01ffc9a7' + id.padEnd(64, '0') },
                'latest',
              ]);
              if (units(result) === '1') {
                reading.fact(c, 'Standard déclaré', standard);
                reading.fact(c, 'Fonction du standard', standards[standard]);
              }
            } catch (e) {
              if (e instanceof SourceError && e.retry) throw e;
            }
          }
          try {
            reading.fact(
              c,
              'Nom déclaré par le contrat',
              rpcText(await call('eth_call', [{ to: addr, data: '0x06fdde03' }, 'latest'])),
              'contract',
            );
          } catch (e) {
            if (e instanceof SourceError && e.retry) throw e;
            c.state = 'partial';
            c.detail = 'Le contrat n’a pas fourni de réponse exploitable pour son nom.';
          }
        }
      });
      if (chain === 'bsc' && reading.snapshot.accountType === 'address')
        await reading.section('Domaine principal BNB', url, async c => {
          c.names = true;
          const result = await bnbName(addr, call);
          c.height = result.height;
          reading.fact(c, 'Domaine .bnb confirmé', result.name, 'domain');
        });
      if (contract && chain === 'bsc' && index)
        await reading.section('Métadonnées NodeReal', url, async (c) => {
          c.names = true;
          try {
            const meta = await call('nr_getTokenMeta', [addr]);
            if (meta?.tokenAddress && address(meta.tokenAddress) !== addr)
              throw new SourceError('Adresse de contrat NodeReal incohérente.');
            const standard = (
              { erc20: 'ERC-20', erc721: 'ERC-721', erc1155: 'ERC-1155' } as Record<string, string>
            )[String(meta?.tokenType).toLowerCase()];
            reading.fact(c, 'Nom du jeton', meta?.tokenName ?? meta?.name, 'token');
            reading.fact(c, 'Standard indexé', standard);
            reading.fact(c, 'Fonction du standard', standards[standard]);
          } catch (e) {
            if (!(e instanceof SourceError) || e.rpcCode !== -32601) throw e;
            c.state = 'unavailable';
            c.detail = 'Méthode NodeReal absente du RPC configuré.';
          }
        });
      return;
    }
    let at = 'latest';
    await reading.section('Solde natif', url, async (c) => {
      at = await call('eth_blockNumber', []);
      const height = Number(units(at));
      reading.holding(
        c,
        nativeAsset(chain),
        await call('eth_getBalance', [addr, at]),
        'native',
        nativeAsset(chain).symbol,
      );
      if (Number.isSafeInteger(height)) c.height = height;
    });
    if (chain !== 'bsc') {
      await reading.section('Jetons ERC-20 indexés', index, async (c) => {
        await blockscoutPages(api, path + '/tokens', { type: 'ERC-20' }, (r) => {
          const t = r.token,
            id = address(t.address_hash ?? t.address);
          reading.holding(
            c,
            {
              id: chain + ':' + id,
              symbol: clean(t.symbol) || 'Jeton',
              decimals: decimals(t.decimals),
            },
            r.value,
            'token',
            t.type || 'ERC-20',
            t.name,
          );
        });
      });
      await reading.section('NFT ERC-721 et ERC-1155 indexés', index, async (c) => {
        await blockscoutPages(api, path + '/nft', {}, (r) => {
          const t = r.token,
            id = address(t.address_hash ?? t.address);
          reading.holding(
            c,
            {
              id: chain + ':' + id,
              symbol: clean(t.symbol) || 'NFT',
              decimals: 0,
              tokenId: units(r.id),
            },
            r.value ?? (t.type === 'ERC-721' ? '1' : undefined),
            'nft',
            clean(t.type) || 'NFT',
            t.name,
          );
        });
      });
      return;
    }
    let fallback = !index;
    if (index) {
      await reading.section('Jetons BEP-20 indexés', url, async (c) => {
        try {
          await nodeRealPages(call, 'nr_getTokenHoldings', [addr], (d) => {
            reading.holding(
              c,
              {
                id: chain + ':' + address(d.tokenAddress),
                symbol: clean(d.tokenSymbol) || 'Jeton',
                decimals: decimals(d.tokenDecimals ?? d.tokenDecimails),
              },
              d.tokenBalance,
              'token',
              'BEP-20',
              d.tokenName,
            );
          });
        } catch (e) {
          if (!(e instanceof SourceError && e.retry)) fallback = true;
          if (!(e instanceof SourceError) || e.rpcCode !== -32601) throw e;
          c.state = 'unavailable';
          c.detail = 'Méthode NodeReal absente du RPC configuré.';
        }
      });
      if (!fallback)
        for (const standard of ['ERC721', 'ERC1155']) {
          await reading.section('NFT ' + standard + ' indexés', url, async (c) => {
            await nodeRealPages(
              call,
              'nr_getNFTHoldings',
              [addr, standard.toLowerCase()],
              async (d) => {
                const token = address(d.tokenAddress);
                const guard = cursorGuard();
                let key = '';
                do {
                  guard(key);
                  const page = await call('nr_getNFTInventory', [addr, token, '0x64', key]);
                  if (!Array.isArray(page?.details))
                    throw new SourceError('Inventaire NFT illisible.');
                  for (const item of page.details) {
                    if (address(item.tokenAddress) !== token)
                      throw new SourceError('Collection NFT incohérente.');
                    reading.holding(
                      c,
                      {
                        id: 'bsc:' + token,
                        symbol: clean(d.tokenSymbol) || 'NFT',
                        decimals: 0,
                        tokenId: units(item.tokenId),
                      },
                      item.balance,
                      'nft',
                      standard,
                      d.tokenName,
                    );
                  }
                  key = page.pageKey || '';
                } while (key);
              },
            );
          });
        }
    }
    if (fallback)
      await reading.section('Jetons connus du dossier', url, (c) =>
        knownBalances(node, at, call, known, reading, c),
      );
  };
}
