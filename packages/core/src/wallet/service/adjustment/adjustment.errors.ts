import { makeNotFoundError, makeConflictError } from '@openora/core/server';

export const ManualAdjustmentNotFoundError = makeNotFoundError('ManualAdjustment');

export const ManualAdjustmentNotPendingError = makeConflictError(
  'ManualAdjustmentNotPendingError',
  'The adjustment is not awaiting approval',
  { reason: 'manual_adjustment_not_pending' },
);

export const ManualAdjustmentRequesterMissingError = makeConflictError(
  'ManualAdjustmentRequesterMissingError',
  'The adjustment does not record who requested it and cannot be decided',
  { reason: 'manual_adjustment_requester_missing' },
);

export const ManualAdjustmentSelfApprovalError = makeConflictError(
  'ManualAdjustmentSelfApprovalError',
  'An adjustment must be approved by a different admin than the one who requested it',
  { reason: 'manual_adjustment_self_approval' },
);
