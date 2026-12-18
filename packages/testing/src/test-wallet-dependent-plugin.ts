import type { CoreTokenCatalog, Plugin } from '@openora/core/server';

export default {
  id: 'testing-wallet-dependent',
  dependsOn: ['wallet'],
  register() {},
} satisfies Plugin<CoreTokenCatalog>;
