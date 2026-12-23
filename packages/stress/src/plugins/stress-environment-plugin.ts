import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { GEO_IP_ADAPTER, PLATFORM_CONFIG, definePlatformConfig } from '@openora/core/contracts';

export default {
  id: 'stress-environment',
  dependsOn: ['compliance', 'identity'],
  register(ctx) {
    ctx.provide(GEO_IP_ADAPTER, () => ({ lookup: async () => ({ countryCode: 'PL' }) }));
    ctx.provide(PLATFORM_CONFIG, () =>
      definePlatformConfig({ registration: { termsVersion: 'stress-v1' } }),
    );
  },
} satisfies Plugin<CoreTokenCatalog>;
