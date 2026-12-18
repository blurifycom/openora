import { WITHDRAWAL_SCREENER } from '@openora/core/contracts';
import type { CoreTokenCatalog, Plugin } from '@openora/core/server';

export default {
  id: 'testing-withdrawal-screener',
  dependsOn: ['wallet'],
  register(ctx) {
    ctx.provide(WITHDRAWAL_SCREENER, () => ({
      screen: async () => ({ reviewRequired: false }),
    }));
  },
} satisfies Plugin<CoreTokenCatalog>;
