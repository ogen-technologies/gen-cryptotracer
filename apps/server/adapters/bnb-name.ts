import { keccak_256 } from '@noble/hashes/sha3.js';
import { SourceError } from './transport.ts';

// SPACE ID's mainnet registry, published in Space-ID/sidjs (chain ID 56).
const registry = '0x08ced32a7f3eec915ba84415e9c07a7286977956';
type Call = (method: string, params: unknown[]) => Promise<unknown>;
function namehash(name: string) {
  let node: Uint8Array = new Uint8Array(32);
  for (const label of name.split('.').reverse())
    node = keccak_256(Buffer.concat([node, keccak_256(Buffer.from(label))]));
  return Buffer.from(node).toString('hex');
}
function addressResult(value: unknown) {
  if (typeof value !== 'string' || !/^0x0{24}[\da-f]{40}$/i.test(value))
    throw new SourceError('Réponse du registre de noms BNB illisible.');
  return /^0x0{64}$/.test(value) ? undefined : '0x' + value.slice(-40).toLowerCase();
}
function domainResult(value: unknown) {
  if (typeof value === 'string' && /^0x(?:[\da-f]{2}){64,352}$/i.test(value)) {
    const data = Buffer.from(value.slice(2), 'hex');
    const start = BigInt('0x' + data.subarray(0, 32).toString('hex'));
    const length = BigInt('0x' + data.subarray(32, 64).toString('hex'));
    if (start === 32n && length <= 240n && length <= BigInt(data.length - 64))
      return new TextDecoder('utf-8', { fatal: true }).decode(
        data.subarray(64, 64 + Number(length)),
      );
  }
  throw new SourceError('Réponse du registre de noms BNB illisible.');
}

/** Match both directions at the same block before presenting a primary .bnb name. */
export async function bnbName(wallet: string, call: Call) {
  const at = await call('eth_blockNumber', []);
  if (typeof at !== 'string' || !/^0x[\da-f]+$/i.test(at) || !Number.isSafeInteger(Number(at)))
    throw new SourceError('Hauteur BNB illisible.');
  const read = (to: string, selector: string, hash: string) =>
    call('eth_call', [{ to, data: '0x' + selector + hash }, at]);
  const resolver = async (hash: string) => addressResult(await read(registry, '0178b8bf', hash));
  const reverse = namehash(wallet.slice(2).toLowerCase() + '.addr.reverse');
  const from = await resolver(reverse);
  let name: string | undefined;
  if (from) {
    const candidate = domainResult(await read(from, '691f3431', reverse));
    if (
      /^(?:[^.\s/\\@?#:\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+\.)+bnb$/u.test(
        candidate,
      )
    ) {
      const forward = namehash(candidate);
      const to = await resolver(forward);
      if (to && addressResult(await read(to, '3b3b57de', forward)) === wallet.toLowerCase())
        name = candidate;
    }
  }
  return { height: Number(at), name };
}
