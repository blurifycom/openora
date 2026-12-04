import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { PLATFORM_CONFIG, definePlatformConfig } from '@openora/core/contracts';

export const OPERATOR_RESERVED_USERNAME = 'houseteam';

export default {
  id: 'testing-reserved-usernames',
  dependsOn: ['identity', 'testing-registration-config'],
  register(ctx) {
    ctx.provide(PLATFORM_CONFIG, () =>
      definePlatformConfig({
        registration: { termsVersion: 'test-v1' },
        reservedUsernames: [OPERATOR_RESERVED_USERNAME],
      }),
    );
  },
} satisfies Plugin<CoreTokenCatalog>;
