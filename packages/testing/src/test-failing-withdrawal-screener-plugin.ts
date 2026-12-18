import { WITHDRAWAL_SCREENER } from '@openora/core/contracts';
import type { CoreTokenCatalog, Plugin } from '@openora/core/server';

export default {
  id: 'testing-failing-withdrawal-screener',
  dependsOn: ['wallet'],
  register(ctx) {
    const key = process.env.TESTING_SCREENER_VENDOR_KEY;
    if (!key) {
      throw new Error('screener vendor key is missing');
    }
    ctx.provide(WITHDRAWAL_SCREENER, () => ({
      screen: async () => ({ reviewRequired: false }),
    }));
  },
} satisfies Plugin<CoreTokenCatalog>;
