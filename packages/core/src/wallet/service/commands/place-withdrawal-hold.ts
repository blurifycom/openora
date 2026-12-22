import { and, eq } from 'drizzle-orm';
import {
  type WalletWithdrawalHoldArgs,
  WalletHoldWithoutWalletError,
} from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { walletWithdrawalHold } from '../../schema/index.js';
import { auditSubject } from '../ledger-row/audit-subject.js';
import { selectWallet } from '../ledger-row/lock-wallets.js';
import type { WalletCommandsDeps } from './deps.js';

export async function placeWithdrawalHold(
  deps: WalletCommandsDeps,
  tx: unknown,
  { userId, source, reason }: WalletWithdrawalHoldArgs,
): Promise<{ placed: boolean }> {
  const txn = tx as DrizzleDb;
  if (!(await selectWallet(txn, userId, true))) {
    throw new WalletHoldWithoutWalletError(userId);
  }
  const bySource = and(
    eq(walletWithdrawalHold.userId, userId),
    eq(walletWithdrawalHold.source, source),
  );
  const [existing] = await txn.select().from(walletWithdrawalHold).where(bySource);
  if (existing?.reason === reason) {
    return { placed: false };
  }
  const [held] = existing
    ? await txn.update(walletWithdrawalHold).set({ reason }).where(bySource).returning()
    : await txn.insert(walletWithdrawalHold).values({ userId, source, reason }).returning();
  if (!held) {
    throw new Error('wallet withdrawal hold: write returned no row');
  }
  await deps.audit.recordInTransaction(txn, {
    actorType: 'system',
    action: 'wallet.withdrawal_hold.placed',
    ...(await auditSubject(deps, txn, {
      userId,
      resourceType: 'wallet_withdrawal_hold',
      resourceId: held.id,
    })),
    before: existing ? { userId, source, reason: existing.reason } : null,
    after: { holdId: held.id, userId, source, reason },
  });
  return { placed: !existing };
}

export async function releaseWithdrawalHold(
  deps: WalletCommandsDeps,
  tx: unknown,
  { userId, source }: Omit<WalletWithdrawalHoldArgs, 'reason'>,
): Promise<{ released: boolean }> {
  const txn = tx as DrizzleDb;
  await selectWallet(txn, userId, true);
  const [released] = await txn
    .delete(walletWithdrawalHold)
    .where(and(eq(walletWithdrawalHold.userId, userId), eq(walletWithdrawalHold.source, source)))
    .returning();
  if (!released) {
    return { released: false };
  }
  await deps.audit.recordInTransaction(txn, {
    actorType: 'system',
    action: 'wallet.withdrawal_hold.released',
    ...(await auditSubject(deps, txn, {
      userId,
      resourceType: 'wallet_withdrawal_hold',
      resourceId: released.id,
    })),
    before: { holdId: released.id, userId, source, reason: released.reason },
    after: null,
  });
  return { released: true };
}
