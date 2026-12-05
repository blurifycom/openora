import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { PLATFORM_CONFIG, definePlatformConfig } from '@openora/core/contracts';

export default {
  id: 'testing-turnover',
  dependsOn: ['wallet', 'identity', 'testing-registration-config'],
  register(ctx) {
    ctx.provide(PLATFORM_CONFIG, () =>
      definePlatformConfig({
        registration: { termsVersion: 'test-v1' },
        wallet: { turnover: { multiplier: '1' } },
      }),
    );
  },
} satisfies Plugin<CoreTokenCatalog>;
