import { MoneyAmountSchema } from '@openora/core/contracts';
import { MalformedDepositEventError } from '../deposit/deposit.errors.js';
import type { DepositEvent } from '../deposit/deposit.types.js';

export function isRecordableDeposit({
  externalId,
  amount,
}: Pick<DepositEvent, 'externalId' | 'amount'>) {
  return externalId.trim() !== '' && MoneyAmountSchema.safeParse(amount).success;
}

export function assertRecordableDeposit(event: Pick<DepositEvent, 'externalId' | 'amount'>) {
  if (!isRecordableDeposit(event)) {
    throw new MalformedDepositEventError(event.externalId);
  }
}
