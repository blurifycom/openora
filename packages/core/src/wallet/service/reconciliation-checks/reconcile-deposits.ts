import type { PaymentWebhookEvent, WalletDepositStatusEventStatus } from '@openora/core/contracts';
import { moneyEquals } from '@openora/core/server';
import type { WalletTransaction, WalletJobRun } from '../../schema/index.js';
import { isRecordableDeposit } from '../deposit-address/assert-recordable-deposit.js';
import { recordDepositIfBelowMinimum } from '../deposit-address/refuse-if-below-minimum.js';
import { recordReconciliationFinding } from '../reconciliation-finding/record-reconciliation-finding.js';
import { reconciliationLogger, type ReconciliationDeps } from '../reconciliation/deps.js';

export const sameAddress = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

type LedgerMatch = Pick<WalletTransaction, 'id' | 'currency' | 'amount' | 'network'>;

export function diffDeposit(
  event: Extract<PaymentWebhookEvent, { kind: 'deposit' }>,
  tx: LedgerMatch | undefined,
): 'missing_deposit' | 'currency_mismatch' | 'amount_mismatch' | null {
  if (!tx) {
    return 'missing_deposit';
  }
  if (tx.currency.toUpperCase() !== event.currency.toUpperCase()) {
    return 'currency_mismatch';
  }
  if (!moneyEquals(tx.amount, event.amount)) {
    return 'amount_mismatch';
  }
  return null;
}

export function keepRecordable(
  events: readonly Extract<PaymentWebhookEvent, { kind: 'deposit_status' }>[],
  providerName: string,
) {
  return events.filter((event) => {
    if (isRecordableDeposit(event)) {
      return true;
    }
    reconciliationLogger.error(
      { providerName, externalId: event.externalId },
      'wallet reconciliation: malformed deposit status event skipped',
    );
    return false;
  });
}

async function fileUnreadableDeposit(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  providerName: string,
  event: Extract<PaymentWebhookEvent, { kind: 'deposit' }>,
) {
  await recordReconciliationFinding(
    deps.drizzle.db,
    {
      runId,
      providerName,
      kind: 'missing_deposit',
      currency: event.currency,
      network: event.network ?? null,
      amount: null,
      address: event.address,
      tag: event.tag ?? null,
      txHash: event.txHash,
      sourceAddress: event.sourceAddress ?? null,
      externalId: event.externalId,
      detail: `vendor reported an unreadable amount: ${[...String(JSON.stringify(event.amount))].slice(0, 200).join('')}`,
    },
    deps.audit,
  );
}

export async function reconcileDeposits(
  deps: ReconciliationDeps,
  {
    runId,
    providerName,
    deposits,
    ledger,
    seen,
    counts,
  }: {
    runId: WalletJobRun['runId'];
    providerName: string;
    deposits: readonly Extract<PaymentWebhookEvent, { kind: 'deposit' }>[];
    ledger: ReadonlyMap<string, WalletTransaction>;
    seen: ReadonlyMap<string, ReadonlySet<WalletDepositStatusEventStatus>>;
    counts: { missingDeposit: number; currencyMismatch: number; amountMismatch: number };
  },
): Promise<void> {
  for (const event of deposits) {
    if (!isRecordableDeposit(event)) {
      if (event.externalId.trim() === '') {
        reconciliationLogger.error(
          { providerName },
          'wallet reconciliation: deposit with no id skipped',
        );
      } else if (ledger.has(event.externalId) || seen.get(event.externalId)?.has('below_minimum')) {
        reconciliationLogger.error(
          { providerName, externalId: event.externalId },
          'wallet reconciliation: unreadable amount reported for a settled deposit, skipped',
        );
      } else {
        await fileUnreadableDeposit(deps, runId, providerName, event);
        counts.missingDeposit += 1;
      }
      continue;
    }
    const tx = ledger.get(event.externalId);
    const result = diffDeposit(event, tx);
    if (result === null) {
      continue;
    }
    if (result === 'missing_deposit') {
      if (seen.get(event.externalId)?.has('below_minimum')) {
        continue;
      }
      const refused = await recordDepositIfBelowMinimum(deps.wallet, event);
      if (refused) {
        continue;
      }
    }
    counts[
      result === 'missing_deposit'
        ? 'missingDeposit'
        : result === 'currency_mismatch'
          ? 'currencyMismatch'
          : 'amountMismatch'
    ] += 1;
    await recordReconciliationFinding(
      deps.drizzle.db,
      {
        runId,
        providerName,
        kind: result,
        currency: event.currency,
        network: event.network ?? tx?.network ?? null,
        amount: event.amount,
        address: event.address,
        tag: event.tag ?? null,
        txHash: event.txHash,
        sourceAddress: event.sourceAddress ?? null,
        externalId: event.externalId,
        transactionId: tx?.id ?? null,
        detail:
          result === 'currency_mismatch'
            ? `ledger currency ${tx?.currency}, vendor reported ${event.currency}`
            : result === 'amount_mismatch'
              ? `ledger amount ${tx?.amount}, vendor reported ${event.amount}`
              : null,
      },
      deps.audit,
    );
  }
}
