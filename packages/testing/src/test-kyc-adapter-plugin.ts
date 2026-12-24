import { createHmac, timingSafeEqual } from 'node:crypto';
import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { KYC_ADAPTER, KYC_WEBHOOK_VERIFIER, type KycResult } from '@openora/core/contracts';

const TEST_KYC_WEBHOOK_KEY = 'test-kyc-webhook-key';

export const TEST_KYC_SIGNATURE_HEADER = 'x-test-kyc-signature';

export const signTestKycWebhook = (rawBody: string) =>
  createHmac('sha256', TEST_KYC_WEBHOOK_KEY).update(rawBody).digest('hex');

export const kycAdapterState = {
  result: {} as Omit<KycResult, 'referenceId'>,
  submitResult: undefined as Omit<KycResult, 'referenceId'> | undefined,
  resolvedReferences: [] as readonly string[],
  beforeAnswer: async () => {},
  reset() {
    kycAdapterState.result = { status: 'approved' };
    kycAdapterState.submitResult = undefined;
    kycAdapterState.resolvedReferences = [];
    kycAdapterState.beforeAnswer = async () => {};
  },
};

const state = kycAdapterState;

export default {
  id: 'testing-kyc-adapter',
  dependsOn: ['identity'],
  register(ctx) {
    ctx.provide(KYC_ADAPTER, () => ({
      submit: async (userId, _documents, tier) => {
        await state.beforeAnswer();
        return { referenceId: `e2e-${userId}-${tier}`, ...(state.submitResult ?? state.result) };
      },
      getStatus: async () => state.result.status,
      parseWebhook: (rawBody) => JSON.parse(rawBody) as KycResult,
      resolveDecision: async (referenceId) => {
        state.resolvedReferences = [...state.resolvedReferences, referenceId];
        return { referenceId, ...state.result };
      },
    }));
    ctx.provide(KYC_WEBHOOK_VERIFIER, () => ({
      verify(rawBody, headers) {
        const signature = headers[TEST_KYC_SIGNATURE_HEADER];
        if (typeof signature !== 'string') {
          return false;
        }
        const expected = Buffer.from(signTestKycWebhook(rawBody));
        const actual = Buffer.from(signature);
        return actual.length === expected.length && timingSafeEqual(actual, expected);
      },
    }));
  },
} satisfies Plugin<CoreTokenCatalog>;
