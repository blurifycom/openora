import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { KYC_ADAPTER, type KycResult } from '@openora/core/contracts';

export const kycAdapterState = {
  result: {} as Omit<KycResult, 'referenceId'>,
  reset() {
    kycAdapterState.result = { status: 'approved' };
  },
};

const state = kycAdapterState;

export default {
  id: 'testing-kyc-adapter',
  dependsOn: ['identity'],
  register(ctx) {
    ctx.provide(KYC_ADAPTER, () => ({
      submit: async (userId, _documents, tier) => ({
        referenceId: `e2e-${userId}-${tier}`,
        ...state.result,
      }),
      getStatus: async () => state.result.status,
    }));
  },
} satisfies Plugin<CoreTokenCatalog>;
