import type { DomainEventPayload } from '@openora/core/contracts';
import type { EventRecordMappers, EventRecordOverrides } from './event-record.types.js';
import { withdrawalSubject } from './withdrawal-subject.js';

const withdrawalDecisionRecord = (
  p: DomainEventPayload<
    'wallet.withdrawal.approved' | 'wallet.withdrawal.rejected' | 'wallet.withdrawal.completed'
  >,
): EventRecordOverrides => {
  const adminId = 'adminId' in p ? p.adminId : null;
  return {
    actorType: adminId ? 'admin' : 'system',
    actorId: adminId,
    ...withdrawalSubject(p),
    result: 'success',
    after: {
      userId: p.userId,
      transactionId: p.transactionId,
      amount: p.amount,
      currency: p.currency,
      reason: 'reason' in p ? p.reason : null,
    },
  };
};

export const WALLET_EVENT_RECORDS = {
  'wallet.withdrawal.requested': (p) => ({
    actorType: 'player',
    actorId: p.playerId,
    resourceType: 'withdrawal',
    resourceId: p.transactionId,
    after: { amount: p.amount, currency: p.currency },
  }),
  'wallet.withdrawal.approved': withdrawalDecisionRecord,
  'wallet.withdrawal.rejected': withdrawalDecisionRecord,
  'wallet.withdrawal.completed': withdrawalDecisionRecord,
  'wallet.reconciliation.alert': (p) => ({
    resourceType: 'wallet_job_run',
    resourceId: p.runId,
    after: {
      openFindings: p.openFindings,
      threshold: p.threshold,
      failedChecks: p.failedChecks ?? null,
      projectionRepairsDeferred: p.projectionRepairsDeferred ?? null,
    },
  }),
  'wallet.deposit.completed': (p) => ({
    actorType: 'player',
    actorId: p.playerId,
    resourceType: 'transaction',
    resourceId: p.transactionId,
  }),
} satisfies EventRecordMappers<'wallet'>;
