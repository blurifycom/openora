import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import {
  PLATFORM_CONFIG,
  WalletTurnoverConfigSchema,
  definePlatformConfig,
} from '@openora/core/contracts';
import { TEST_REGISTRATION_CONFIG } from './test-registration-config-plugin.js';

export default {
  id: 'testing-turnover-config',
  dependsOn: ['wallet', 'testing-registration-config'],
  register(ctx) {
    ctx.provide(PLATFORM_CONFIG, () =>
      definePlatformConfig({
        registration: TEST_REGISTRATION_CONFIG,
        wallet: {
          turnover: WalletTurnoverConfigSchema.parse({
            multiplier: '1',
            creditTypes: ['deposit', 'swap_in'],
          }),
        },
      }),
    );
  },
} satisfies Plugin<CoreTokenCatalog>;
