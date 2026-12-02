import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { PLATFORM_CONFIG, definePlatformConfig } from '@openora/core/contracts';

export const TEST_MANUAL_ADJUSTMENT_THRESHOLD = '1000';

export default {
  id: 'testing-manual-adjustment-approval',
  dependsOn: ['wallet', 'testing-registration-config'],
  register(ctx) {
    ctx.provide(PLATFORM_CONFIG, () =>
      definePlatformConfig({
        registration: { termsVersion: 'test-v1' },
        wallet: { manualAdjustmentApprovalThreshold: TEST_MANUAL_ADJUSTMENT_THRESHOLD },
      }),
    );
  },
} satisfies Plugin<CoreTokenCatalog>;
