import { baseCheck, tronAddress } from '../../../packages/core/input.ts';
import { nativeAsset } from '../../../packages/core/model.ts';
import { tronscanTag, type ProfileCoverage } from '../../../packages/core/account-profile.ts';
import { clean, cursorGuard, decimals, units, type AccountInspection } from './account-reading.ts';
import { SourceError, type Data } from './base.ts';
import { tronscanOrigin } from './tronscan.ts';

function bytesName(value: unknown) {
  const raw = clean(value);
  if (!/^(?:[\da-f]{2})+$/i.test(raw)) return raw;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(raw, 'hex'));
    return clean(text);
  } catch {
    return '';
  }
}
function rows(value: unknown): Data[] {
  if (!Array.isArray(value)) throw new SourceError('Liste de jetons TRON illisible.');
  return value;
}
export function tronAccount(
  nodeUrl: string,
  indexUrl: string,
  post: (path: string, data: Data) => Promise<Data>,
  get: (path: string, params: Data) => Promise<Data>,
  publicName?: (address: string) => Promise<string | undefined>,
): AccountInspection {
  return async (node, part, reading) => {
    const address = tronAddress(node.value);
    let contract = node.type === 'contract';
    const stateRead = reading.section(
      part === 'identity' ? 'Compte TRON confirmé' : 'TRX et TRC-10',
      nodeUrl,
      async (c) => {
        if (part === 'identity') c.names = true;
        // The binary response encodes account_name as hex even if the name itself looks hexadecimal.
        const state = await post('walletsolidity/getaccount', {
          address: Buffer.from(baseCheck.decode(address)).toString('hex'),
          visible: false,
        });
        if (state?.Error || !state || typeof state !== 'object' || Array.isArray(state))
          throw new SourceError('État du compte TRON illisible.');
        if (!Object.keys(state).length) {
          c.detail = 'Aucun compte activé dans l’état confirmé.';
          if (part === 'identity') reading.fact(c, 'Activation', 'Compte non activé');
          return;
        }
        if (tronAddress(state.address) !== address)
          throw new SourceError('Adresse du compte incohérente.');
        contract = state.type === 'Contract' || state.type === 2;
        if (part === 'identity') {
          reading.snapshot.accountType = contract ? 'contract' : 'address';
          reading.fact(c, 'Nom déclaré sur TRON', bytesName(state.account_name), 'declared');
          reading.fact(
            c,
            'Type de compte',
            contract
              ? 'Contrat TRON'
              : state.type === 'AssetIssue'
                ? 'Émetteur TRC-10'
                : 'Compte TRON',
          );
          if (Number.isSafeInteger(state.create_time) && state.create_time > 0)
            reading.fact(c, 'Activation', new Date(state.create_time).toISOString());
          return;
        }
        const trx = nativeAsset('tron');
        reading.holding(c, trx, state.balance ?? 0, 'native', 'TRX disponible');
        const frozen = [
          ...(state.frozen ?? []).map((r: Data) => r.frozen_balance ?? 0),
          state.account_resource?.frozen_balance_for_energy?.frozen_balance ?? 0,
          ...(state.frozenV2 ?? []).map((r: Data) => r.amount ?? 0),
        ];
        const staked = frozen.reduce((sum: bigint, v) => sum + BigInt(units(v)), 0n);
        reading.holding(c, trx, staked.toString(), 'staked', 'TRX immobilisés sur le compte');
        for (const row of rows(state.assetV2 ?? [])) {
          const id = units(row.key);
          reading.holding(
            c,
            { id: 'tron:' + id, symbol: id, decimals: null },
            row.value,
            'token',
            'TRC-10',
          );
        }
      },
    );
    const tagRead = part === 'identity' && reading.section(tronscanTag.label, tronscanOrigin, async c => {
      c.names = true;
      if (!publicName) {
        c.state = 'unavailable';
        c.detail = 'Recherche des noms TRONSCAN désactivée sur ce serveur.';
        return;
      }
      const name = await publicName(address);
      if (name) reading.fact(c, tronscanTag.label, name, 'explorer');
      else c.detail = 'TRONSCAN ne publie aucun nom pour cette adresse.';
    });
    await Promise.all([stateRead, tagRead]);
    const metadata = async (contracts: string[]) => {
      const info = await get('v1/trc20/info', { contract_list: contracts.join(',') });
      if (info.success !== true) throw new SourceError('Métadonnées de jeton TRON indisponibles.');
      return rows(info.data);
    };
    if (part === 'identity') {
      if (!contract) return;
      await reading.section('Contrat TRON', nodeUrl, async (c) => {
        c.names = true;
        const d = await post('wallet/getcontract', { value: address, visible: true });
        if (!d.contract_address || tronAddress(d.contract_address) !== address)
          throw new SourceError('Informations du contrat indisponibles.');
        reading.snapshot.accountType = 'contract';
        reading.fact(c, 'Nom du contrat', d.name, 'contract');
        if (d.origin_address) reading.fact(c, 'Créateur', tronAddress(d.origin_address));
        const functions = (d.abi?.entrys ?? [])
          .filter((e: Data) => String(e.type).toLowerCase() === 'function')
          .map((e: Data) => clean(e.name))
          .filter(Boolean);
        reading.fact(
          c,
          'Fonctions déclarées dans l’ABI',
          [...new Set(functions)].slice(0, 12).join(', '),
        );
      });
      await reading.section('Standard du jeton', indexUrl, async (c) => {
        c.names = true;
        for (const d of await metadata([address])) {
          if (tronAddress(d.contract_address) !== address) continue;
          reading.fact(c, 'Nom du jeton', d.name, 'token');
          reading.fact(c, 'Standard', d.type);
          const role = (
            {
              trc20: 'Jeton fongible transférable entre comptes.',
              trc721: 'Collection de NFT à identifiants uniques.',
              trc1155: 'Contrat gérant plusieurs types de jetons.',
            } as Record<string, string>
          )[String(d.type).toLowerCase().replace('-', '')];
          reading.fact(c, 'Fonction du standard', role);
          reading.fact(c, 'Symbole', d.symbol);
        }
      });
      return;
    }
    const trc10 = [...reading.assets.values()].filter((h) => h.standard === 'TRC-10');
    if (trc10.length)
      await reading.section('Métadonnées TRC-10', nodeUrl, async (c) => {
        for (const h of trc10) {
          const id = h.id.slice(5);
          const d = await post('wallet/getassetissuebyid', { value: id });
          if (String(d.id) !== id) {
            c.state = 'partial';
            continue;
          }
          h.symbol = bytesName(d.abbr) || bytesName(d.name) || id;
          h.name = bytesName(d.name) || undefined;
          h.decimals = decimals(d.precision ?? 0);
        }
      });
    const indexed = new Map<string, { amount: string; source: ProfileCoverage }>();
    await reading.section('Jetons TRC-20 indexés', indexUrl, async (c) => {
      c.detail = 'Cet index couvre les jetons fongibles TRC-20. Les NFT TRON en sont exclus.';
      const guard = cursorGuard();
      let fingerprint: string | undefined;
      do {
        const page = await get('v1/accounts/' + address + '/trc20/balance', {
          limit: 200,
          fingerprint,
        });
        if (page.success !== true) throw new SourceError('Index des soldes TRC-20 indisponible.');
        for (const row of rows(page.data)) {
          for (const [key, value] of Object.entries(row)) {
            const token = tronAddress(key),
              amount = units(value);
            if (amount === '0') continue;
            indexed.set(token, { amount, source: c });
            reading.holding(
              c,
              { id: 'tron:' + token, symbol: 'Jeton', decimals: null },
              amount,
              'token',
              'TRC-20',
            );
          }
        }
        fingerprint = page.meta?.fingerprint || undefined;
        if (!fingerprint && page.meta?.links?.next)
          fingerprint =
            new URL(page.meta.links.next, indexUrl).searchParams.get('fingerprint') || undefined;
        if (page.meta?.links?.next && !fingerprint)
          throw new SourceError('Page TRC-20 suivante illisible.');
        if (fingerprint) guard(fingerprint);
      } while (fingerprint);
    });
    if (indexed.size)
      await reading.section('Métadonnées TRC-20', indexUrl, async (c) => {
        const ids = [...indexed.keys()];
        for (let i = 0; i < ids.length; i += 20) {
          const batch = ids.slice(i, i + 20);
          const found = new Set<string>();
          for (const d of await metadata(batch)) {
            const token = tronAddress(d.contract_address),
              h = indexed.get(token);
            if (!batch.includes(token) || !h) continue;
            found.add(token);
            reading.holding(
              h.source,
              {
                id: 'tron:' + token,
                symbol: clean(d.symbol) || 'Jeton',
                decimals: decimals(d.decimals),
              },
              h.amount,
              'token',
              'TRC-20',
              d.name,
            );
          }
          if (found.size !== batch.length) {
            c.state = 'partial';
            c.detail = 'Métadonnées absentes pour certains contrats.';
          }
        }
      });
  };
}
