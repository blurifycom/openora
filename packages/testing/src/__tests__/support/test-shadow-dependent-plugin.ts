import type { CoreTokenCatalog, Plugin } from '@openora/core/server';

export default {
  id: 'testing-shadow-dependent',
  dependsOn: ['testing-shadow-payment'],
  register() {},
} satisfies Plugin<CoreTokenCatalog>;
