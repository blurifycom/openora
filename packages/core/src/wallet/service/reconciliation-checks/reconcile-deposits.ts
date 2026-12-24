import type { PaymentWebhookEvent, WalletDepositStatusEventStatus } from '@openora/core/contracts';
import { moneyEquals } from '@openora/core/server';
import type { WalletTransaction, WalletJobRun } from '../../schema/index.js';
import { isRecordableDeposit } from '../deposit-address/assert-recordable-deposit.js';
import { recordDepositIfBelowMinimum } from '../deposit-address/refuse-if-below-minimum.js';
import { recordFindingIfRow } from '../reconciliation-finding/record-finding-if-row.js';
import { recordReconciliationFinding } from '../reconciliation-finding/record-reconciliation-finding.js';
import type { CycleTally } from '../reconciliation/cycle-tally.js';
import { isUncredited } from '../deposit/is-uncredited.js';
import { reconciliationLogger, type ReconciliationDeps } from '../reconciliation/deps.js';

export const sameAddress = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

type LedgerMatch = Pick<WalletTransaction, 'id' | 'status' | 'currency' | 'amount' | 'network'>;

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
  return isUncredited(tx) ? 'missing_deposit' : null;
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

type DepositComparisonInput = {
  runId: WalletJobRun['runId'];
  providerName: string;
  ledger: ReadonlyMap<string, WalletTransaction>;
  seen: ReadonlyMap<string, ReadonlySet<WalletDepositStatusEventStatus>>;
  tally: CycleTally;
};

const MISMATCH_COUNT = {
  missing_deposit: 'missingDeposit',
  currency_mismatch: 'currencyMismatch',
  amount_mismatch: 'amountMismatch',
} as const;

export async function reconcileDeposits(
  deps: ReconciliationDeps,
  {
    deposits,
    ...input
  }: DepositComparisonInput & {
    deposits: readonly Extract<PaymentWebhookEvent, { kind: 'deposit' }>[];
  },
): Promise<void> {
  for (const event of deposits) {
    if (!isRecordableDeposit(event)) {
      await reportUnreadableDeposit(deps, event, input);
      continue;
    }
    await reportDepositMismatch(deps, event, input);
  }
}

async function reportUnreadableDeposit(
  deps: ReconciliationDeps,
  event: Extract<PaymentWebhookEvent, { kind: 'deposit' }>,
  { runId, providerName, ledger, seen, tally }: DepositComparisonInput,
) {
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
    tally.add({ missingDeposit: 1 });
  }
}

async function reportDepositMismatch(
  deps: ReconciliationDeps,
  event: Extract<PaymentWebhookEvent, { kind: 'deposit' }>,
  { runId, providerName, ledger, seen, tally }: DepositComparisonInput,
) {
  const tx = ledger.get(event.externalId);
  const result = diffDeposit(event, tx);
  if (result === null) {
    return;
  }
  if (!tx) {
    if (seen.get(event.externalId)?.has('below_minimum')) {
      return;
    }
    const refused = await recordDepositIfBelowMinimum(deps.wallet, event);
    if (refused) {
      return;
    }
  }
  tally.add({ [MISMATCH_COUNT[result]]: 1 });
  const finding = {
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
    detail: mismatchDetail(result, event, tx),
  };
  if (tx && result === 'missing_deposit') {
    await recordFindingIfRow(deps, { ...finding, transactionId: tx.id }, isUncredited);
    return;
  }
  await recordReconciliationFinding(deps.drizzle.db, finding, deps.audit);
}

function mismatchDetail(
  result: NonNullable<ReturnType<typeof diffDeposit>>,
  event: Extract<PaymentWebhookEvent, { kind: 'deposit' }>,
  tx: LedgerMatch | undefined,
) {
  if (result === 'currency_mismatch') {
    return `ledger currency ${tx?.currency}, vendor reported ${event.currency}`;
  }
  if (result === 'amount_mismatch') {
    return `ledger amount ${tx?.amount}, vendor reported ${event.amount}`;
  }
  return tx ? `the vendor reported this deposit while ledger row ${tx.id} was ${tx.status}` : null;
}
