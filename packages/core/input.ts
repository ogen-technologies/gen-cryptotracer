import { sha256 } from '@noble/hashes/sha2.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { base58, base58check, bech32, bech32m, hex } from '@scure/base';
import { allChains, vertex, type Vertex, type Chain } from './model.ts';
export const baseCheck = base58check(sha256);
export const evmChains: Chain[] = ['eth', 'bsc', 'etc'];
export function tronAddress(value: string): string {
  const h = value.replace(/^0x/i, '');
  if (/^41[0-9a-f]{40}$/i.test(h)) return baseCheck.encode(hex.decode(h));
  if (/^[0-9a-f]{40}$/i.test(h)) return baseCheck.encode(hex.decode('41' + h));
  const decoded = baseCheck.decode(value);
  if (decoded.length !== 21 || decoded[0] !== 65) throw Error('Adresse TRON invalide.');
  return baseCheck.encode(decoded);
}
function evmValid(s: string) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(s)) return false;
  const h = s.slice(2);
  if (h === h.toLowerCase() || h === h.toUpperCase()) return true;
  const hash = hex.encode(keccak_256(new TextEncoder().encode(h.toLowerCase())));
  return [...h].every(
    (c, i) =>
      !/[a-f]/i.test(c) || (parseInt(hash[i], 16) >= 8 ? c === c.toUpperCase() : c === c.toLowerCase()),
  );
}
function bitcoinAddress(s: string): string | undefined {
  try {
    if (/^bc1/i.test(s)) {
      const modern = !/^bc1q/i.test(s),
        codec = modern ? bech32m : bech32;
      const { prefix, words } = codec.decode(s as `${string}1${string}`);
      const program = codec.fromWords(words.slice(1));
      if (
        prefix === 'bc' &&
        words[0] <= 16 &&
        program.length >= 2 &&
        program.length <= 40 &&
        (words[0] !== 0 || [20, 32].includes(program.length))
      )
        return s.toLowerCase();
    } else {
      const data = baseCheck.decode(s);
      if (data.length === 21 && [0, 5].includes(data[0])) return s;
    }
  } catch {
    /* Another network can share a Base58 alphabet. */
  }
}
export interface Candidate {
  node: Vertex;
  format: string;
}
export function resolveInput(raw: string): Candidate[] {
  const s = raw.trim();
  if (!s || s.length > 150 || /\s/.test(s)) return [];
  const out: Candidate[] = [];
  const add = (chain: Chain, value: string, format: string, tx = false) =>
    out.push({ node: vertex(chain, value, tx ? 'transaction' : 'address'), format });
  const btc = bitcoinAddress(s);
  if (btc) add('btc', btc, 'Adresse Bitcoin');
  if (evmValid(s)) for (const chain of evmChains) add(chain, s, 'Adresse EVM');
  if (/^T/.test(s) || /^(?:0x)?41[0-9a-f]{40}$/i.test(s)) {
    try {
      add('tron', tronAddress(s), 'Adresse TRON');
    } catch {}
  }
  if (/^(0x)?[0-9a-f]{64}$/i.test(s)) {
    const hash = s.replace(/^0x/i, '').toLowerCase();
    if (!/^0x/i.test(s)) {
      add('btc', hash, 'Transaction');
      add('tron', hash, 'Transaction');
    }
    for (const chain of evmChains) add(chain, '0x' + hash, 'Transaction');
  }
  try {
    const bytes = base58.decode(s);
    if (bytes.length === 32) add('sol', s, 'Compte Solana');
    if (bytes.length === 64) add('sol', s, 'Signature de transaction', true);
  } catch {}
  for (const c of out)
    if (c.format === 'Transaction') c.node = vertex(c.node.chain, c.node.value, 'transaction');
  const rawKey = s.replace(/^0x/, '');
  const publicHex = /^[0-9a-f]{128}$/i.test(rawKey) ? '04' + rawKey : rawKey;
  if (/^(0[23][a-f0-9]{64}|04[a-f0-9]{128})$/i.test(publicHex)) {
    try {
      const key = secp256k1.Point.fromHex(publicHex);
      const addr = hex.encode(keccak_256(key.toBytes(false).slice(1)).slice(-20));
      for (const chain of evmChains) add(chain, '0x' + addr, 'Clé publique · EVM');
      add('tron', tronAddress(addr), 'Clé publique · TRON');
      out.push({
        node: vertex(
          'btc',
          (publicHex.length === 66 ? '21' : '41') + publicHex.toLowerCase() + 'ac',
          'script',
        ),
        format: 'Clé publique · script P2PK',
      });
      const hash = ripemd160(sha256(hex.decode(publicHex)));
      add('btc', baseCheck.encode(Uint8Array.from([0, ...hash])), 'Clé publique · P2PKH');
      if (publicHex.length === 66) {
        add('btc', bech32.encode('bc', [0, ...bech32.toWords(hash)]), 'Clé publique · SegWit');
        const inner = secp256k1.Point.fromHex('02' + publicHex.slice(2)),
          tag = sha256(new TextEncoder().encode('TapTweak'));
        const tweak = BigInt(
          '0x' + hex.encode(sha256(Uint8Array.from([...tag, ...tag, ...inner.toBytes(true).slice(1)]))),
        );
        const output = tweak === 0n ? inner : inner.add(secp256k1.Point.BASE.multiply(tweak));
        add(
          'btc',
          bech32m.encode('bc', [1, ...bech32m.toWords(output.toBytes(true).slice(1))]),
          'Clé publique interne · Taproot BIP86',
        );
        const scriptHash = ripemd160(sha256(Uint8Array.from([0, 20, ...hash])));
        add(
          'btc',
          baseCheck.encode(Uint8Array.from([5, ...scriptHash])),
          'Clé publique · SegWit encapsulé',
        );
      }
    } catch {}
  }
  return out;
}
export function normalizeStops(values: string[]) {
  const ids = new Set<string>();
  for (const entry of values) {
    const text = entry.trim();
    if (!text) continue;
    const qualified = /^([^:]+):(account|tx):(.+)$/.exec(text);
    if (qualified && allChains.includes(qualified[1] as Chain)) {
      ids.add(
        vertex(qualified[1] as Chain, qualified[3], qualified[2] === 'tx' ? 'transaction' : 'address')
          .id,
      );
      continue;
    }
    const matches = resolveInput(text);
    if (!matches.length) throw Error('Adresse d’arrêt invalide : ' + text);
    for (const match of matches) ids.add(match.node.id);
  }
  return [...ids];
}
