import { createHmac, randomUUID } from 'node:crypto';
import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import {
  KYC_ADAPTER,
  KYC_VENDOR_STATUSES,
  type KycResult,
  type KycVendorStatus,
} from '@openora/core/contracts';

export const TEST_KYC_WEBHOOK_SECRET = 'e2e-test-kyc-webhook-secret-000000';

export const signTestKycWebhook = (rawBody: string) =>
  `sha256=${createHmac('sha256', TEST_KYC_WEBHOOK_SECRET).update(rawBody, 'utf8').digest('hex')}`;

const isVendorStatus = (value: unknown): value is KycVendorStatus =>
  KYC_VENDOR_STATUSES.some((status) => status === value);

function parseDecision(rawBody: string): KycResult | null {
  const value: unknown = JSON.parse(rawBody);
  if (
    typeof value === 'object' &&
    value !== null &&
    'referenceId' in value &&
    typeof value.referenceId === 'string' &&
    'status' in value &&
    isVendorStatus(value.status)
  ) {
    return { referenceId: value.referenceId, status: value.status, tier: 'basic' };
  }
  return null;
}

export default {
  id: 'testing-kyc-vendor',
  dependsOn: ['identity', 'compliance'],
  register(ctx) {
    ctx.provide(KYC_ADAPTER, () => ({
      async submit(_userId, _documents, tier) {
        return { referenceId: `test-kyc-${randomUUID()}`, status: 'pending', tier };
      },
      async getStatus() {
        return 'pending';
      },
      parseWebhook: parseDecision,
    }));
  },
} satisfies Plugin<CoreTokenCatalog>;
