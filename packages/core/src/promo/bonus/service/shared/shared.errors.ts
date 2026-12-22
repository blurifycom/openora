import { makeConflictError } from '@openora/core/server';

export const BonusSlotTakenError = makeConflictError(
  { name: 'BonusSlotTakenError', code: 'CONFLICT' },
  'Another bonus is already active for this currency; finish or forfeit it first',
  { code: 'BONUS_SLOT_TAKEN' },
);
