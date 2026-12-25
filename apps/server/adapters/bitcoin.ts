import { createHash } from 'node:crypto';
import { ImmutableBlockReads } from '../reads.ts';
import { units } from './account-reading.ts';
import {
  vertex,
  relation,
  nativeAsset,
  type Anchor,
  type Evidence,
  type Relation,
  type Vertex,
} from '../../../packages/core/model.ts';
import { request, config, atTime, evtProof, jobProviders, type Data, type Adapter } from './base.ts';
const get = (path: string, plain = false) => request(config.btc + '/' + path, {}, plain);
export function decodeBitcoin(t: Data, index: number | null = null) {
  const proof: Evidence = {
    chain: 'btc',
    tx: t.txid,
    height: t.status.block_height,
    blockHash: t.status.block_hash,
    time: t.status.block_time * 1000,
    index,
    source: 'Esplora',
    position: 'tx',
    raw: { fee: t.fee, version: t.version },
  };
  const tx = vertex('btc', t.txid, 'transaction'),
    asset = nativeAsset('btc');
  const recipient = (o: Data) =>
    o.scriptpubkey_address
      ? vertex('btc', o.scriptpubkey_address)
      : vertex('btc', o.scriptpubkey, 'script');
  const events: Relation[] = t.vin.flatMap((v: Data, i: number) =>
    v.is_coinbase || !v.prevout
      ? []
      : [
          relation(
            evtProof(proof, 'vin/' + i, { txid: v.txid, vout: v.vout, prevout: v.prevout }),
            recipient(v.prevout),
            tx,
            'transfer',
            asset,
            String(v.prevout.value),
          ),
        ],
  );
  for (const [i, out] of t.vout.entries())
    events.push(
      relation(
        evtProof(proof, 'vout/' + i, out),
        tx,
        recipient(out),
        'transfer',
        asset,
        String(out.value),
      ),
    );
  return {
    proof,
    events,
    gaps: t.vin.some((v: Data) => !v.is_coinbase && !v.prevout) ? ['Sortie antérieure absente.'] : [],
  };
}
export function bitcoin(): Adapter {
  const blocks = new ImmutableBlockReads<Map<string,number>>(positions => positions.size);
  const block = async (height: number): Promise<Anchor> => {
    const hash = await get('block-height/' + height, true),
      b = await get('block/' + hash);
    return { height: b.height, hash: b.id, time: b.timestamp * 1000 };
  };
  return {
    chain: 'btc',
    async inspect(node, part, reading) {
      await reading.section('Adresse Bitcoin · données confirmées', config.btc, async c => {
        const data = await get('address/' + encodeURIComponent(node.value));
        if (data.address !== node.value || !data.chain_stats) throw Error('Adresse inattendue.');
        const s = data.chain_stats;
        if (part === 'identity') {
          reading.fact(c, 'Transactions confirmées de l’adresse', units(s.tx_count));
        } else {
          const balance = BigInt(units(s.funded_txo_sum)) - BigInt(units(s.spent_txo_sum));
          reading.holding(c, nativeAsset('btc'), balance.toString(), 'native', 'BTC confirmé');
        }
      });
    },
    providers: jobProviders(config.btc),
    block,
    async anchor(at) {
      return atTime(
        await block(Math.max(0, Number(await get('blocks/tip/height', true)) - 5)),
        at,
        block,
      );
    },
    async history(n: Vertex, a, c, _options, _accountOnly, since) {
      const endpoint =
        n.type === 'script'
          ? 'scripthash/' + createHash('sha256').update(Buffer.from(n.value, 'hex')).digest('hex')
          : 'address/' + encodeURIComponent(n.value);
      const list = await get(
        endpoint + '/txs/chain' + (c.last ? '/' + encodeURIComponent(c.last) : ''),
      );
      return {
        ids: list
          .filter((t: Data) => t.status.confirmed && t.status.block_height <= a.height &&
            t.status.block_height >= (since?.height ?? 0))
          .map((t: Data) => t.txid),
        next: list.length === 25 && !(since && list.at(-1).status.block_height < since.height)
          ? { last: list.at(-1).txid } : null,
      };
    },
    async transaction(hash) {
      const t = await get('tx/' + encodeURIComponent(hash));
      if (t.txid !== hash) throw Error('Le reçu ne correspond pas à la transaction demandée.');
      if (!t.status.confirmed) throw Error('Transaction Bitcoin en attente de confirmation.');
      const positions = await blocks.get(t.status.block_hash, async () => {
        const hashes = await get('block/' + t.status.block_hash + '/txids');
        if (!Array.isArray(hashes) || !hashes.length) throw Error('Transaction absente du bloc annoncé.');
        return new Map<string,number>(hashes.map((tx,index) => [tx,index]));
      });
      const index = positions.get(hash);
      if (index === undefined) {
        blocks.forget(t.status.block_hash);
        throw Error('Transaction absente du bloc annoncé.');
      }
      return decodeBitcoin(t, index);
    },
  };
}
