import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { PLATFORM_CONFIG, definePlatformConfig } from '@openora/core/contracts';

export const TEST_REGISTRATION_CONFIG = { termsVersion: 'test-v1' } as const;

export default {
  id: 'testing-registration-config',
  dependsOn: ['identity'],
  register(ctx) {
    ctx.provide(PLATFORM_CONFIG, () =>
      definePlatformConfig({ registration: TEST_REGISTRATION_CONFIG }),
    );
  },
} satisfies Plugin<CoreTokenCatalog>;
