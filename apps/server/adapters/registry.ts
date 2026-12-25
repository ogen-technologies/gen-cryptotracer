import { bitcoin } from './bitcoin.ts';
import { evm } from './evm.ts';
import { solana } from './solana.ts';
import { tron } from './tron.ts';
import type { Chain } from '../../../packages/core/model.ts';
import { observeCapability, type Adapter } from './base.ts';
function construct(chain: Chain) {
  switch (chain) {
    case 'btc':
      return bitcoin();
    case 'sol':
      return solana();
    case 'tron':
      return tron();
    default:
      return evm(chain);
  }
}
export function networkAdapter(chain: Chain): Adapter {
  const adapter = construct(chain);
  return {
    ...adapter,
    async block(height) {
      const block = await adapter.block(height);
      await observeCapability(chain, 'blocks');
      return block;
    },
    async anchor(at) {
      const head = await adapter.anchor(at);
      await observeCapability(chain, 'blocks');
      return head;
    },
    async history(...args) {
      const page = await adapter.history(...args);
      if (!page.skipped && !page.gaps?.length) await observeCapability(chain, 'history');
      return page;
    },
    async transaction(hash) {
      const receipt = await adapter.transaction(hash);
      if (receipt.proof.tx === hash) await observeCapability(chain, 'receipts');
      return receipt;
    },
  };
}
