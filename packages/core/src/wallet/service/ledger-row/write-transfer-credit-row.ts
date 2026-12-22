import { and, eq } from 'drizzle-orm';
import {
  WALLET_TRANSFER_CREDIT_KINDS,
  type WalletTransactionType,
  type WalletConfig,
  resolveWalletTurnoverConfig,
  isTurnoverEnabled,
  type WalletProviderRef,
} from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { type WalletTransaction, walletTransaction } from '../../schema/index.js';
import type { WalletCommandsDeps } from '../commands/deps.js';
import { namespacedIdempotencyKey } from '../shared/insert-idempotent-transaction.js';
import { railFor } from '../shared/payment-adapter-for.js';

export type TransferCreditType = (typeof WALLET_TRANSFER_CREDIT_KINDS)[number];

export const isTransferCredit = (type: WalletTransactionType): type is TransferCreditType =>
  (WALLET_TRANSFER_CREDIT_KINDS as readonly WalletTransactionType[]).includes(type);

const TRANSFER_CREDIT_NAMESPACE = 'transfer-credit';

export function cashTransferKindsWithoutTurnover(
  config: WalletConfig | undefined,
): TransferCreditType[] {
  if (config?.transferCredits !== 'cash') {
    return [];
  }
  const turnover = resolveWalletTurnoverConfig(config);
  if (!isTurnoverEnabled(turnover)) {
    return [...WALLET_TRANSFER_CREDIT_KINDS];
  }
  return WALLET_TRANSFER_CREDIT_KINDS.filter((kind) => !turnover.creditTypes.includes(kind));
}

export async function writeTransferCreditRow(
  deps: WalletCommandsDeps,
  {
    txn,
    row,
    type,
    amount,
    providerRef,
  }: {
    txn: DrizzleDb;
    row: { id: string; currency: string };
    type: TransferCreditType;
    amount: string;
    providerRef: WalletProviderRef;
  },
): Promise<{ row: WalletTransaction; replayed: boolean }> {
  const idempotencyKey = namespacedIdempotencyKey(
    TRANSFER_CREDIT_NAMESPACE,
    JSON.stringify([type, providerRef.providerName, providerRef.providerRefId]),
  );
  const [inserted] = await txn
    .insert(walletTransaction)
    .values({
      walletId: row.id,
      type,
      amount,
      currency: row.currency,
      status: 'completed',
      direction: 'credit',
      rail: railFor(row.currency, deps.ports.platformConfig?.wallet?.cryptoCurrencies),
      providerName: providerRef.providerName,
      idempotencyKey,
      metadata: JSON.stringify({ providerRefId: providerRef.providerRefId }),
    })
    .onConflictDoNothing()
    .returning();
  if (inserted) {
    return { row: inserted, replayed: false };
  }
  const [existing] = await txn
    .select()
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.walletId, row.id),
        eq(walletTransaction.idempotencyKey, idempotencyKey),
      ),
    );
  if (!existing) {
    throw new Error(`wallet ledger row: ${type} credit conflict but no row found`);
  }
  return { row: existing, replayed: true };
}
