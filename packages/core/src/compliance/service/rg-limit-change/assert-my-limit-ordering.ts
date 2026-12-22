import type { User } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { UpsertLimitInput } from '../../contract/index.js';
import { assertLimitOrdering } from '../rg-limit/assert-limit-ordering.js';
import { toDbCurrency } from '../rg-limit/to-limit-dto.js';
import type { RgSelfDeps } from '../rg-self-service/deps.js';

export async function assertMyLimitOrdering(
  deps: RgSelfDeps,
  tx: DrizzleTx,
  userId: User['id'],
  input: Pick<UpsertLimitInput, 'type' | 'period' | 'amount' | 'currency'>,
): Promise<void> {
  if (input.type === 'session' || input.amount === null || input.currency === null) {
    return;
  }
  await assertLimitOrdering(tx, deps.rates, {
    userId,
    type: input.type,
    period: input.period,
    value: { amount: input.amount, currency: toDbCurrency(input.type, input.currency) },
  });
}
