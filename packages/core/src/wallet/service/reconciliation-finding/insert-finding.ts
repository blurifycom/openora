import { and, eq } from 'drizzle-orm';
import type { WalletReconciliationFindingKind } from '@openora/core/contracts';
import {
  createLogger,
  type DrizzleDb,
  type DrizzleTx,
  acquireAdvisoryXactLock,
} from '@openora/core/server';
import {
  type WalletRefundedDeposit,
  walletRefundedDeposit,
  type WalletReconciliationFinding as WalletReconciliationFindingRow,
  walletReconciliationFinding,
} from '../../schema/index.js';
import { type ReconciliationFindingInput, findingValues } from './finding-values.js';

export const findingLogger = createLogger('wallet-finding');

export const DEPOSIT_FINDING_KINDS: ReadonlySet<WalletReconciliationFindingKind> = new Set([
  'missing_deposit',
  'unattributed_deposit',
  'amount_mismatch',
  'currency_mismatch',
  'held_deposit',
  'below_minimum_deposit',
]);

export async function isRefundedDeposit(
  db: DrizzleDb | DrizzleTx,
  providerName: WalletRefundedDeposit['providerName'],
  externalId: WalletRefundedDeposit['externalId'],
): Promise<boolean> {
  const [row] = await db
    .select({ id: walletRefundedDeposit.id })
    .from(walletRefundedDeposit)
    .where(
      and(
        eq(walletRefundedDeposit.providerName, providerName),
        eq(walletRefundedDeposit.externalId, externalId),
      ),
    );
  return row !== undefined;
}

export async function lockVendorDeposit(
  txn: DrizzleTx,
  providerName: WalletRefundedDeposit['providerName'],
  externalId: WalletRefundedDeposit['externalId'],
): Promise<void> {
  const key = `wallet-vendor-deposit:${providerName}:${externalId}`;
  await acquireAdvisoryXactLock(txn, key);
}

export const SAME_DEPOSIT_KIND: Partial<
  Record<WalletReconciliationFindingKind, WalletReconciliationFindingKind>
> = {
  missing_deposit: 'unattributed_deposit',
  unattributed_deposit: 'missing_deposit',
};

async function hasFinding(
  db: DrizzleDb | DrizzleTx,
  kind: WalletReconciliationFindingKind,
  providerName: WalletReconciliationFindingRow['providerName'],
  externalId: NonNullable<WalletReconciliationFindingRow['externalId']>,
): Promise<boolean> {
  const [row] = await db
    .select({ id: walletReconciliationFinding.id })
    .from(walletReconciliationFinding)
    .where(
      and(
        eq(walletReconciliationFinding.kind, kind),
        eq(walletReconciliationFinding.providerName, providerName),
        eq(walletReconciliationFinding.externalId, externalId),
      ),
    );
  return row !== undefined;
}

export async function insertFinding(db: DrizzleDb | DrizzleTx, input: ReconciliationFindingInput) {
  if (
    DEPOSIT_FINDING_KINDS.has(input.kind) &&
    input.externalId &&
    (await isRefundedDeposit(db, input.providerName, input.externalId))
  ) {
    findingLogger.warn(
      { kind: input.kind, providerName: input.providerName, externalId: input.externalId },
      'reconciliation finding not filed: the deposit was already refunded on chain',
    );
    return undefined;
  }
  const sameDepositKind = SAME_DEPOSIT_KIND[input.kind];
  if (
    sameDepositKind &&
    input.externalId &&
    (await hasFinding(db, sameDepositKind, input.providerName, input.externalId))
  ) {
    return undefined;
  }
  const [row] = await db
    .insert(walletReconciliationFinding)
    .values(findingValues(input))
    .onConflictDoNothing()
    .returning();
  return row;
}
