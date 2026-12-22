import type { User, Player, ClientMeta } from '@openora/core/contracts';
import { type DrizzleTx, moneySubtract, moneyAdd } from '@openora/core/server';
import type { ManualAdjustmentDirection } from '../../contract/index.js';
import type { WalletTransaction } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { toReferenceDto } from '../shared/reference-snapshot.js';

export async function recordAppliedManualAdjustment(
  deps: WalletDeps,
  txn: DrizzleTx,
  {
    row,
    amount,
    currency,
    balance,
    direction,
    actorId,
    userId,
    playerId,
    reason,
    ip,
    userAgent,
  }: {
    row: WalletTransaction;
    amount: string;
    currency: string;
    balance: string;
    direction: ManualAdjustmentDirection;
    actorId: User['id'];
    userId: User['id'];
    playerId: Player['id'] | null;
    reason: string;
  } & ClientMeta,
): Promise<void> {
  const balanceBefore =
    direction === 'credit' ? moneySubtract(balance, amount) : moneyAdd(balance, amount);
  await deps.audit.recordInTransaction(txn, {
    actorId,
    actorType: 'admin',
    action: 'wallet.manual_adjustment.created',
    resourceType: 'player',
    resourceId: playerId,
    before: { balance: balanceBefore, currency },
    after: {
      balance,
      currency,
      transactionId: row.id,
      direction,
      amount,
      reason,
      reference: toReferenceDto(row),
    },
    ip,
    userAgent,
  });
  await deps.events.emitInTransaction(txn, 'wallet.manual_adjustment.created', {
    userId,
    playerId,
    adminId: actorId,
    amount,
    currency,
    transactionId: row.id,
    direction,
    reason,
    ip,
    userAgent,
  });
}
