import type { PaymentAdapter } from '@openora/core/contracts';

export function createMockPaymentAdapter(): PaymentAdapter {
  return {
    processDeposit: async (amount, currency, _metadata) => {
      const externalId = `mock-deposit-${currency}-${amount}-${Date.now()}`;
      return { externalId, status: 'completed' };
    },
    processWithdrawal: async (amount, currency, _metadata) => {
      const externalId = `mock-withdrawal-${currency}-${amount}-${Date.now()}`;
      return { externalId, status: 'completed' };
    },
  };
}
