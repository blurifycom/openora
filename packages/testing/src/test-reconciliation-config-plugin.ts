import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { PLATFORM_CONFIG, definePlatformConfig } from '@openora/core/contracts';

export default {
  id: 'testing-reconciliation-config',
  dependsOn: ['wallet', 'testing-registration-config'],
  register(ctx) {
    ctx.provide(PLATFORM_CONFIG, () =>
      definePlatformConfig({
        registration: { termsVersion: 'test-v1' },
        wallet: { reconciliation: { cron: '0 0 1 1 *' } },
      }),
    );
  },
} satisfies Plugin<CoreTokenCatalog>;
