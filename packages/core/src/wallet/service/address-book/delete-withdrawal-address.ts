import { and, eq } from 'drizzle-orm';
import type { Uuid, ClientMeta } from '@openora/core/contracts';
import type { WithdrawalAddress } from '../../contract/index.js';
import { walletWithdrawalAddress } from '../../schema/index.js';
import { type WalletDeps, rateLimit } from '../shared/deps.js';

export async function deleteWithdrawalAddress(
  deps: WalletDeps,
  userId: Uuid,
  id: WithdrawalAddress['id'],
  meta?: Partial<ClientMeta>,
): Promise<boolean> {
  await rateLimit(deps, userId);
  const [row] = await deps.drizzle.db
    .delete(walletWithdrawalAddress)
    .where(and(eq(walletWithdrawalAddress.id, id), eq(walletWithdrawalAddress.userId, userId)))
    .returning();
  if (!row) {
    return false;
  }

  await deps.audit.record({
    actorId: userId,
    actorType: 'player',
    action: 'wallet.withdrawal_address.deleted',
    resourceType: 'wallet_withdrawal_address',
    resourceId: row.id,
    before: { label: row.label, currency: row.currency, network: row.network },
    ...meta,
  });
  return true;
}
