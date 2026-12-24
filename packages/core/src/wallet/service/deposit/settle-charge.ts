import { and, eq } from 'drizzle-orm';
import { DEFAULT_PAYMENT_PROVIDER, type Player, type User } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { TransactionResult } from '../../contract/index.js';
import { type WalletTransaction, walletTransaction } from '../../schema/index.js';
import { isDepositSettled } from '../deposit-address/is-deposit-settled.js';
import { lockVendorDeposit } from '../reconciliation-finding/insert-finding.js';
import { linkFindingToLedger } from '../reconciliation-finding/link-finding-to-ledger.js';
import { creditAndStampBalance } from '../shared/credit-wallet-balance.js';
import type { WalletDeps } from '../shared/deps.js';
import { depositCompleted } from './announce-deposit-completed.js';
import { fileUncreditedCharge } from './file-uncredited-charge.js';
import { settleDepositFindings } from './settle-deposit-findings.js';

type Charge = {
  userId: User['id'];
  amount: string;
  currency: string;
  externalId: NonNullable<WalletTransaction['providerRefId']>;
  providerStatus: string;
};

type AnsweredCharge = Pick<WalletTransaction, 'id'> & {
  playerId: Player['id'] | null;
  charge: Charge;
};

function ledgerStatusOf(providerStatus: string) {
  return providerStatus === 'completed' || providerStatus === 'failed' ? providerStatus : 'pending';
}

export async function settleCharge(
  deps: WalletDeps,
  { id, walletId }: Pick<WalletTransaction, 'id' | 'walletId'>,
  charge: Charge,
): Promise<TransactionResult> {
  const { userId, amount, currency, externalId } = charge;
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  return deps.drizzle.db.transaction(async (txn) => {
    await lockVendorDeposit(txn, DEFAULT_PAYMENT_PROVIDER, externalId);
    if (await isDepositSettled(txn, DEFAULT_PAYMENT_PROVIDER, externalId)) {
      return refuseReusedReference(deps, txn, { id, playerId, charge });
    }
    const answered = ledgerStatusOf(charge.providerStatus);
    const [settled] = await txn
      .update(walletTransaction)
      .set({ status: answered, providerRefId: externalId })
      .where(and(eq(walletTransaction.id, id), eq(walletTransaction.status, 'pending')))
      .returning({ status: walletTransaction.status });
    if (!settled) {
      return fileUncreditedCharge(deps, txn, { ...charge, id, findingRef: externalId });
    }
    const reference = { providerName: DEFAULT_PAYMENT_PROVIDER, externalId, transactionId: id };
    if (settled.status === 'completed') {
      await creditAndStampBalance(txn, id, walletId, currency, amount);
      await depositCompleted(deps, txn, { userId, playerId, amount, currency, transactionId: id });
      await settleDepositFindings(deps, txn, { ...reference, amount, currency });
    } else {
      await linkFindingToLedger(txn, reference, deps.audit);
    }
    if (settled.status === 'failed') {
      await auditFailedDeposit(deps, txn, { id, playerId, charge });
    }
    return { transactionId: id, status: settled.status };
  });
}

async function refuseReusedReference(
  deps: Pick<WalletDeps, 'audit'>,
  txn: DrizzleTx,
  refused: AnsweredCharge,
): Promise<TransactionResult> {
  const { id, charge } = refused;
  const [failed] = await txn
    .update(walletTransaction)
    .set({ status: 'failed' })
    .where(and(eq(walletTransaction.id, id), eq(walletTransaction.status, 'pending')))
    .returning({ id: walletTransaction.id });
  if (failed) {
    await auditFailedDeposit(deps, txn, refused);
  }
  return fileUncreditedCharge(deps, txn, { ...charge, id, findingRef: id });
}

async function auditFailedDeposit(
  { audit }: Pick<WalletDeps, 'audit'>,
  txn: DrizzleTx,
  { id, playerId, charge }: AnsweredCharge,
): Promise<void> {
  const { userId, amount, currency, externalId, providerStatus } = charge;
  await audit.recordInTransaction(txn, {
    actorType: 'system',
    action: 'wallet.deposit.failed',
    resourceType: playerId ? 'player' : 'user',
    resourceId: playerId ?? userId,
    result: 'failure',
    after: {
      providerName: DEFAULT_PAYMENT_PROVIDER,
      externalId,
      amount,
      currency,
      transactionId: id,
      vendorStatus: providerStatus,
    },
  });
}
