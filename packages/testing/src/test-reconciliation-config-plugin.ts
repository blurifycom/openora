import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { PLATFORM_CONFIG, definePlatformConfig } from '@openora/core/contracts';
import { TEST_REGISTRATION_CONFIG } from './test-registration-config-plugin.js';

export default {
  id: 'testing-reconciliation-config',
  dependsOn: ['wallet', 'testing-registration-config'],
  register(ctx) {
    ctx.provide(PLATFORM_CONFIG, () =>
      definePlatformConfig({
        registration: TEST_REGISTRATION_CONFIG,
        wallet: { reconciliation: { cron: '0 0 1 1 *' } },
      }),
    );
  },
} satisfies Plugin<CoreTokenCatalog>;
