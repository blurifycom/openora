import { vi } from 'vitest';
import {
  DEFAULT_PAYMENT_PROVIDER,
  type IdentityReader,
  type KycWithdrawalPolicy,
  type PaymentAdapter,
  type PaymentProviderRegistry,
  type PaymentWebhookVerifier,
  type PlayerTags,
  type WithdrawalSecurity,
} from '@openora/core/contracts';
import { makeAuditWriter, makeEventBus, mock } from '@openora/core/testing';

export { makeAuditWriter, makeEventBus, mock };

export const makeWithdrawalPorts = (): {
  riskTags: PlayerTags;
  kycPolicy: KycWithdrawalPolicy;
  withdrawalSecurity: WithdrawalSecurity;
} => ({
  riskTags: { getActiveTagKeys: vi.fn(async () => new Map()) },
  kycPolicy: { requiresKycForWithdrawal: vi.fn(async () => true) },
  withdrawalSecurity: {
    verifyPin: vi.fn<WithdrawalSecurity['verifyPin']>(async () => ({ status: 'not_set' })),
    pinLockedUntil: vi.fn<WithdrawalSecurity['pinLockedUntil']>(async () => null),
    assertReauthentication: vi.fn<WithdrawalSecurity['assertReauthentication']>(
      async () => undefined,
    ),
  },
});

export const makePaymentProviderRegistry = (
  adapter: PaymentAdapter = mock<PaymentAdapter>(),
): PaymentProviderRegistry => {
  const webhookVerifier = mock<PaymentWebhookVerifier>({ verify: vi.fn(() => false) });
  return {
    get: (name) => (name === DEFAULT_PAYMENT_PROVIDER ? { adapter, webhookVerifier } : null),
    names: () => [DEFAULT_PAYMENT_PROVIDER],
  };
};

export const makeIdentityReader = (): IdentityReader =>
  mock<IdentityReader>({
    getPlayerIdByUserIdSafe: vi.fn().mockResolvedValue(null),
    getPlayerIdsByUserIdsSafe: vi.fn().mockResolvedValue(new Map()),
  });
