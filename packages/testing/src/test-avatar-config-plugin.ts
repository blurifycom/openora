import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { PLATFORM_CONFIG, definePlatformConfig } from '@openora/core/contracts';

export const TEST_AVATAR_HOST = 'cdn.avatars.test';

export default {
  id: 'testing-avatar-config',
  dependsOn: ['identity'],
  register(ctx) {
    ctx.provide(PLATFORM_CONFIG, () =>
      definePlatformConfig({
        registration: { termsVersion: 'test-v1' },
        identity: { allowedAvatarHosts: [TEST_AVATAR_HOST], allowedAvatarUrlPrefixes: [] },
      }),
    );
  },
} satisfies Plugin<CoreTokenCatalog>;
