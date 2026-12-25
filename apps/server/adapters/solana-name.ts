import { createHash } from 'node:crypto';
import { base58 } from '@scure/base';
import { pda } from './protocols.ts';
import { SourceError } from './transport.ts';
import type { Data } from './base.ts';

// Mainnet deployments from the SNS SDK. A primary name is a wallet preference.
const nameProgram = 'namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX';
const offers = '85iDfUvr3HJyLM2zcq5BXSiDvUWfw6cSE1FfNBo8Ap29';
const tokenizer = 'nftD3vbNkNqfj2Sd3HZwbpw4BxxKWr4AjGb9X38JeZk';
const root = '58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx';
const reverseClass = '33m47vH6Eav6jr5Ry86XjhRft2jRBLDnDgPSHoquXi2Z';
const zero = '11111111111111111111111111111111';
const token = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const invalid = () => new SourceError('Données du registre SNS incohérentes.');
const keyAt = (buffer: Buffer, offset: number) =>
  base58.encode(buffer.subarray(offset, offset + 32));
function derived(program: string, ...seeds: Uint8Array[]) {
  return base58.encode(Buffer.from(pda(Buffer.concat(seeds), program), 'hex'));
}
function registryKey(label: string, parent: string, ownerClass = zero) {
  const hash = createHash('sha256').update('SPL Name Service').update(label).digest();
  return derived(nameProgram, hash, base58.decode(ownerClass), base58.decode(parent));
}
function bytes(row: Data | null, owner: string, length: number) {
  if (!row || row.owner !== owner || row.data?.[1] !== 'base64' || typeof row.data[0] !== 'string')
    throw invalid();
  const data = Buffer.from(row.data[0], 'base64');
  if (data.length < length) throw invalid();
  return data;
}
function reverseLabel(row: Data, domain: string, parent: string) {
  const data = bytes(row, nameProgram, 100);
  const sub = parent !== root;
  const size = data.readUInt32LE(96);
  if (
    keyAt(data, 64) !== reverseClass ||
    keyAt(data, 0) !== (sub ? parent : zero) ||
    size === 0 ||
    size > 240 ||
    size + 100 > data.length
  )
    throw invalid();
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(100, 100 + size));
  const label = sub && raw.startsWith('\0') ? raw.slice(1) : raw;
  if (
    !label ||
    /[.\s/\\\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(label) ||
    registryKey((sub ? '\0' : '') + label, parent) !== domain
  )
    throw invalid();
  return label;
}

/** Re-read the preference, registry, reverse records and any NFT holding at one finalized slot. */
export async function solanaName(
  wallet: string,
  call: (method: string, params: unknown[]) => Promise<any>,
) {
  let height = 0;
  async function read(method: string, args: unknown[]) {
    const r = await call(method, [
      ...args,
      {
        encoding: 'base64',
        commitment: 'finalized',
        minContextSlot: height,
        dataSlice: { offset: 0, length: 340 },
      },
    ]);
    if (
      !r ||
      !Object.hasOwn(r, 'value') ||
      !Number.isSafeInteger(r.context?.slot) ||
      r.context.slot < height
    )
      throw invalid();
    height = r.context.slot;
    return r.value;
  }
  const primary = derived(offers, Buffer.from('favourite_domain'), base58.decode(wallet));
  const chosen = await read('getAccountInfo', [primary]);
  if (chosen === null) return { height };
  const domain = keyAt(bytes(chosen, offers, 33), 1);
  const record = await read('getAccountInfo', [domain]);
  if (record === null) return { height }; // Burned or expired preference.
  const registered = bytes(record, nameProgram, 96);
  const parent = keyAt(registered, 0);
  const owner = keyAt(registered, 32);
  const keys = [
    primary,
    domain,
    registryKey(domain, parent === root ? zero : parent, reverseClass),
  ];
  if (parent !== root) keys.push(parent, registryKey(parent, zero, reverseClass));

  let mint: string | undefined;
  if (owner !== wallet) {
    if (owner !== derived(tokenizer, Buffer.from('nft_record'), base58.decode(domain)))
      return { height };
    mint = derived(tokenizer, Buffer.from('tokenized_name'), base58.decode(domain));
    const holdings = await read('getTokenAccountsByOwner', [wallet, { mint }]);
    if (!Array.isArray(holdings)) throw invalid();
    const held = holdings.find((h) => bytes(h.account, token, 165).readBigUInt64LE(64) === 1n);
    if (!held) return { height };
    keys.push(held.pubkey);
  }
  const rows = await read('getMultipleAccounts', [keys]);
  if (!Array.isArray(rows) || rows.length !== keys.length) throw invalid();
  if (!rows[0] || !rows[1]) return { height };
  if (
    keyAt(bytes(rows[0], offers, 33), 1) !== domain ||
    !bytes(rows[1], nameProgram, 96).subarray(0, 96).equals(registered.subarray(0, 96))
  )
    throw invalid();
  if (keyAt(registered, 64) !== zero) throw invalid();
  if (mint) {
    const holding = bytes(rows.at(-1), token, 165);
    if (
      keyAt(holding, 0) !== mint ||
      keyAt(holding, 32) !== wallet ||
      holding.readBigUInt64LE(64) !== 1n
    )
      return { height };
  }
  const parts = [reverseLabel(rows[2], domain, parent)];
  if (parent !== root) {
    const top = bytes(rows[3], nameProgram, 96);
    if (keyAt(top, 0) !== root || keyAt(top, 64) !== zero) throw invalid();
    parts.push(reverseLabel(rows[4], parent, root));
  }
  const name = [...parts, 'sns'].join('.');
  if (name.length > 240) throw invalid();
  return { height, name };
}
