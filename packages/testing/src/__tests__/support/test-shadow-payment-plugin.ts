import { randomUUID } from 'node:crypto';
import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { PAYMENT_ADAPTER, type PaymentAdapter } from '@openora/core/contracts';
import { parseTestWebhook } from './payment-webhook-event.js';

export default {
  id: 'testing-shadow-payment',
  dependsOn: ['wallet'],
  register(ctx) {
    ctx.provide(
      PAYMENT_ADAPTER,
      () =>
        ({
          async processDeposit() {
            return { externalId: `shadow-${randomUUID()}`, status: 'completed' };
          },
          async processWithdrawal() {
            return { externalId: `shadow-${randomUUID()}`, status: 'completed' };
          },
          async issueDepositAddress(userId, currency) {
            return { address: `shadow-${userId}-${currency}` };
          },
          parseWebhook: parseTestWebhook,
        }) satisfies PaymentAdapter,
    );
  },
} satisfies Plugin<CoreTokenCatalog>;
