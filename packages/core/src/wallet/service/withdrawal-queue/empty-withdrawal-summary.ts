import type { WithdrawalQueueSummary } from '../../contract/index.js';

export const EMPTY_WITHDRAWAL_SUMMARY: WithdrawalQueueSummary = {
  pendingCount: 0,
  onHoldCount: 0,
  queuedTotals: [],
  avgPendingWaitSeconds: null,
};
