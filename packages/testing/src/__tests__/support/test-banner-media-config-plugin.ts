import { PLATFORM_CONFIG, definePlatformConfig } from '@openora/core/contracts';
import type { CoreTokenCatalog, Plugin } from '@openora/core/server';

export const BANNER_TEST_MEDIA_HOST = 'media.example.test';

export default {
  id: 'testing-banner-media-config',
  dependsOn: ['identity', 'testing-registration-config'],
  register(ctx) {
    ctx.provide(PLATFORM_CONFIG, () =>
      definePlatformConfig({
        registration: { termsVersion: 'test-v1' },
        cms: { allowedBannerImageHosts: [BANNER_TEST_MEDIA_HOST] },
      }),
    );
  },
} satisfies Plugin<CoreTokenCatalog>;
