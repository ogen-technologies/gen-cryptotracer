import { base58 } from '@scure/base';
import { nativeAsset, short } from '../../../packages/core/model.ts';
import type { ProfileCoverage } from '../../../packages/core/account-profile.ts';
import { pda } from './protocols.ts';
import { solanaName } from './solana-name.ts';
import { clean, decimals, units, type AccountInspection } from './account-reading.ts';
import { SourceError, type Data } from './base.ts';

const metaplex = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';
function metadataAddress(mint: string) {
  const seeds = Buffer.concat([
    Buffer.from('metadata'),
    base58.decode(metaplex),
    base58.decode(mint),
  ]);
  return base58.encode(Buffer.from(pda(seeds, metaplex), 'hex'));
}
// Only the mint, display strings and optional token standard are needed from MetadataV1.
function metadata(row: Data | null, mint: string) {
  if (!row || row.owner !== metaplex || row.data?.[1] !== 'base64') return;
  const b = Buffer.from(row.data[0], 'base64');
  if (b[0] !== 4 || base58.encode(b.subarray(33, 65)) !== mint) return;
  let at = 65;
  function string() {
    const length = b.readUInt32LE(at);
    at += 4;
    if (at + length > b.length) throw Error('Métadonnées SPL tronquées.');
    const text = clean(b.toString('utf8', at, at + length));
    at += length;
    return text;
  }
  const name = string(),
    symbol = string();
  string(); // URI is never requested.
  at += 2;
  if (b[at++] === 1) {
    const count = b.readUInt32LE(at);
    at += 4 + 34 * count;
  }
  at += 2; // primary_sale_happened, is_mutable
  if (b[at++] === 1) at++;
  const nft = b[at++] === 1 && [0, 3, 4, 5].includes(b[at]);
  return { name, symbol, nft };
}
export function solanaAccount(
  url: string,
  programs: string[],
  call: (m: string, p: unknown[]) => Promise<any>,
): AccountInspection {
  const options = { encoding: 'jsonParsed', commitment: 'finalized' };
  const raw = { encoding: 'base64', commitment: 'finalized' };
  return async (node, part, reading) => {
    let wallet = false;
    const lots = new Map<
      string,
      { amount: bigint; digits: number | null; program: string; coverage: ProfileCoverage }
    >();
    const accounts = new Set<string>();
    const record = (key: string, program: string, t: Data, c: ProfileCoverage) => {
      if (accounts.has(key)) return;
      const amount = BigInt(units(t.tokenAmount?.amount));
      if (!t.mint || base58.decode(t.mint).length !== 32)
        throw new SourceError('Mint Solana illisible.');
      accounts.add(key);
      if (t.extensions?.some((x: Data) => x.extension === 'confidentialTransferAccount')) {
        c.state = 'partial';
        c.detail = 'Seuls les soldes publics des comptes confidentiels sont lisibles.';
      }
      if (!amount) return;
      const lot = lots.get(t.mint) ?? {
        amount: 0n,
        digits: decimals(t.tokenAmount.decimals),
        program,
        coverage: c,
      };
      if (lot.program !== program || lot.digits !== decimals(t.tokenAmount.decimals))
        throw new SourceError('Comptes de jeton incohérents.');
      lot.amount += amount;
      lots.set(t.mint, lot);
    };
    await reading.section('Compte Solana finalisé', url, async (c) => {
      const d = await call('getAccountInfo', [node.value, options]);
      if (!d || !Object.hasOwn(d, 'value') || !Number.isSafeInteger(d.context?.slot))
        throw new SourceError('État Solana illisible.');
      c.height = d.context.slot;
      const a = d.value;
      wallet = a === null || (a.owner === '11111111111111111111111111111111' && !a.executable);
      if (a === null) {
        c.detail = 'Compte absent à ce slot finalisé.';
        return;
      }
      const p = a.data?.parsed;
      if (part === 'assets') {
        reading.holding(c, nativeAsset('sol'), a.lamports, 'native', 'SOL du compte');
        if (programs.includes(a.owner) && p?.type === 'account')
          record(node.value, a.owner, p.info, c);
        return;
      }
      const type = a.executable
        ? 'Programme exécutable'
        : programs.includes(a.owner)
          ? {
              mint: 'Mint de jeton',
              account: 'Compte de jeton',
              multisig: 'Compte multisignature',
            }[String(p?.type)] || 'Compte de programme de jetons'
          : a.owner === '11111111111111111111111111111111'
            ? 'Compte système'
            : 'Compte de programme';
      reading.fact(c, 'Type de compte', type);
      if (typeof a.executable === 'boolean')
        reading.snapshot.accountType = a.executable ? 'contract' : 'address';
      reading.fact(c, 'Programme propriétaire', a.owner);
      if (p?.type === 'account') {
        reading.fact(c, 'Mint', p.info?.mint);
        reading.fact(c, 'Autorité du compte de jeton', p.info?.owner);
      }
      if (programs.includes(a.owner) && p?.type === 'mint') {
        c.names = true;
        reading.fact(c, 'Autorité d’émission', p.info?.mintAuthority);
        reading.fact(c, 'Autorité de gel', p.info?.freezeAuthority);
        const ext = p.info?.extensions?.find((e: Data) => e.extension === 'tokenMetadata')?.state;
        if (ext?.mint === node.value) reading.fact(c, 'Nom déclaré par le mint', ext.name, 'token');
        const md = await call('getAccountInfo', [metadataAddress(node.value), raw]);
        const m = metadata(md?.value, node.value);
        if (m) {
          reading.fact(c, 'Nom du jeton Metaplex', m.name, 'token');
          reading.fact(c, 'Symbole', m.symbol);
          if (m.nft) reading.fact(c, 'Standard', 'NFT Metaplex');
        }
      }
    });
    if (part === 'identity') {
      if (wallet) await reading.section('Domaine principal SNS', url, async c => {
        c.names = true;
        const result = await solanaName(node.value, call);
        c.height = result.height;
        reading.fact(c, 'Domaine principal SNS', result.name, 'domain');
      });
      return;
    }
    for (const [i, programId] of programs.entries()) {
      await reading.section(i ? 'Comptes Token-2022' : 'Comptes SPL Token', url, async (c) => {
        const d = await call('getTokenAccountsByOwner', [node.value, { programId }, options]);
        if (!Array.isArray(d?.value) || !Number.isSafeInteger(d.context?.slot))
          throw new SourceError('Liste de comptes SPL illisible.');
        c.height = d.context.slot;
        c.detail =
          'Comptes de jetons du propriétaire. Les actifs compressés sont hors de cet index.';
        for (const row of d.value) {
          const parsed = row.account?.data?.parsed;
          if (
            row.account?.owner !== programId ||
            parsed?.type !== 'account' ||
            parsed.info?.owner !== node.value
          )
            throw new SourceError('Compte de jeton ou propriétaire incohérent.');
          record(row.pubkey, programId, parsed.info, c);
        }
      });
    }
    const ids = [...lots.keys()];
    const asset = (mint: string, m?: { name?: string; symbol?: string; nft?: boolean }) => {
      const lot = lots.get(mint)!;
      reading.holding(
        lot.coverage,
        { id: 'sol:' + mint, symbol: clean(m?.symbol) || short(mint), decimals: lot.digits },
        lot.amount.toString(),
        m?.nft ? 'nft' : 'token',
        lot.program === programs[1] ? 'Token-2022' : 'SPL Token',
        m?.name,
      );
    };
    // Balances survive a metadata failure. NFT status requires a declared standard.
    for (const mint of ids) asset(mint);
    if (ids.length)
      await reading.section('Métadonnées des mints', url, async () => {
        for (let i = 0; i < ids.length; i += 100) {
          const batch = ids.slice(i, i + 100);
          const d = await call('getMultipleAccounts', [batch.map(metadataAddress), raw]);
          if (!Array.isArray(d?.value) || d.value.length !== batch.length)
            throw new SourceError('Métadonnées de mints incomplètes.');
          for (const [j, mint] of batch.entries()) {
            const m = metadata(d.value[j], mint);
            if (m) asset(mint, m);
          }
          const modern = batch.filter(
            (mint, j) => !d.value[j] && lots.get(mint)!.program === programs[1],
          );
          if (!modern.length) continue;
          const details = await call('getMultipleAccounts', [modern, options]);
          if (!Array.isArray(details?.value) || details.value.length !== modern.length)
            throw new SourceError('Métadonnées Token-2022 incomplètes.');
          for (const [j, mint] of modern.entries()) {
            const a = details.value[j],
              ext = a?.data?.parsed?.info?.extensions?.find(
                (e: Data) => e.extension === 'tokenMetadata',
              )?.state;
            if (a?.owner === programs[1] && ext?.mint === mint) asset(mint, ext);
          }
        }
      });
  };
}
