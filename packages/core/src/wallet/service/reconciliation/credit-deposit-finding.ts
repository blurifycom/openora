import { eq, sql } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import {
  type DrizzleTx,
  isPositiveMoney,
  moneyCompare,
  moneyEquals,
  moneySubtract,
} from '@openora/core/server';
import {
  type WalletTransaction,
  type WalletReconciliationFindingRow,
  walletTransaction,
  wallet,
} from '../../schema/index.js';
import { depositAddressOwner } from '../deposit-address/deposit-address-owner.js';
import { confirmDepositByHand, creditDepositByHand } from '../deposit/credit-deposit-by-hand.js';
import { isUncredited } from '../deposit/is-uncredited.js';
import { isRefundedDeposit } from '../reconciliation-finding/insert-finding.js';
import {
  recordReconciliationFinding,
  OUT_OF_CYCLE_RUN_ID,
} from '../reconciliation-finding/record-reconciliation-finding.js';
import { rgDecisionForLandedCredit } from '../reconciliation-finding/rg-decision-for-landed-credit.js';
import { type ReconciliationDeps, reconciliationLogger } from './deps.js';
import {
  ReconciliationCreditMismatchError,
  DepositAlreadyRefundedError,
  ReconciliationOutcomeNotAllowedError,
  ReconciliationAttributionError,
} from './reconciliation.errors.js';

export type CreditedDeposit = {
  transactionId: WalletTransaction['id'];
  userId: User['id'];
  amount: string;
  currency: string;
};

export async function creditDepositFinding(
  deps: ReconciliationDeps,
  txn: DrizzleTx,
  {
    finding,
    adminId,
    attributedUserId,
  }: {
    finding: WalletReconciliationFindingRow;
    adminId: User['id'];
    attributedUserId: User['id'] | undefined;
  },
): Promise<CreditedDeposit> {
  if (finding.currency === null || finding.amount === null || !isPositiveMoney(finding.amount)) {
    throw new ReconciliationCreditMismatchError();
  }
  if (
    finding.externalId &&
    (await isRefundedDeposit(txn, finding.providerName, finding.externalId))
  ) {
    throw new DepositAlreadyRefundedError();
  }
  const { owner, amount, providerRefId, uncredited }: DepositTarget = finding.transactionId
    ? await ledgerDepositTarget(txn, {
        finding,
        transactionId: finding.transactionId,
        currency: finding.currency,
        reported: finding.amount,
      })
    : {
        owner: finding.address ? await addressOwner(deps, finding, finding.address) : undefined,
        amount: finding.amount,
        providerRefId: finding.externalId,
      };
  if (attributedUserId && owner && attributedUserId !== owner) {
    throw new ReconciliationAttributionError('the deposit belongs to another player');
  }
  const userId = owner ?? attributedUserId;
  if (!userId) {
    throw new ReconciliationAttributionError('name the player it belongs to');
  }
  if (uncredited?.confirmable) {
    return confirmDepositByHand(deps.wallet, txn, {
      row: uncredited.row,
      adminId,
      txHash: finding.txHash,
    });
  }
  if (uncredited) {
    await freeReference(txn, uncredited.row, adminId);
  }
  return creditDepositByHand(deps.wallet, txn, {
    userId,
    adminId,
    amount,
    currency: finding.currency,
    network: finding.network,
    providerName: finding.providerName,
    providerRefId,
    address: finding.address,
    tag: finding.tag,
    txHash: finding.txHash,
  });
}

function addressOwner(
  deps: ReconciliationDeps,
  finding: WalletReconciliationFindingRow,
  address: NonNullable<WalletReconciliationFindingRow['address']>,
) {
  return depositAddressOwner(deps.wallet, {
    address,
    network: finding.network ?? undefined,
    tag: finding.tag ?? undefined,
  });
}

type LedgerDeposit = Pick<
  WalletTransaction,
  'id' | 'walletId' | 'type' | 'status' | 'amount' | 'currency' | 'network'
> & { userId: User['id'] };

type DepositTarget = {
  owner: User['id'] | undefined;
  amount: string;
  providerRefId: string | null;
  uncredited?: { row: LedgerDeposit; confirmable: boolean };
};

const UNCREDITED_DEPOSIT_KINDS: ReadonlySet<WalletReconciliationFindingRow['kind']> = new Set([
  'missing_deposit',
  'unattributed_deposit',
  'amount_mismatch',
  'currency_mismatch',
]);

async function ledgerDepositTarget(
  txn: DrizzleTx,
  {
    finding,
    transactionId,
    currency,
    reported,
  }: {
    finding: WalletReconciliationFindingRow;
    transactionId: WalletTransaction['id'];
    currency: string;
    reported: string;
  },
): Promise<DepositTarget> {
  const ledger = await lockLedgerDeposit(txn, transactionId);
  const sameCurrency = ledger?.currency.toUpperCase() === currency.toUpperCase();
  if (
    ledger?.type === 'deposit' &&
    isUncredited(ledger) &&
    UNCREDITED_DEPOSIT_KINDS.has(finding.kind) &&
    (sameCurrency || finding.kind === 'currency_mismatch')
  ) {
    return {
      owner: ledger.userId,
      amount: reported,
      providerRefId: finding.externalId,
      uncredited: {
        row: ledger,
        confirmable:
          ledger.status === 'pending' && sameCurrency && moneyEquals(ledger.amount, reported),
      },
    };
  }
  if (
    finding.kind !== 'amount_mismatch' ||
    ledger?.type !== 'deposit' ||
    ledger.status !== 'completed' ||
    !sameCurrency
  ) {
    throw new ReconciliationOutcomeNotAllowedError(
      finding.kind,
      'credited',
      finding.kind === 'missing_deposit'
        ? 'ledger_deposit_not_failed'
        : 'ledger_deposit_not_completed',
    );
  }
  const amount = moneySubtract(reported, ledger.amount);
  if (moneyCompare(amount, '0') <= 0) {
    throw new ReconciliationCreditMismatchError();
  }
  return { owner: ledger.userId, amount, providerRefId: null };
}

async function lockLedgerDeposit(
  txn: DrizzleTx,
  transactionId: WalletTransaction['id'],
): Promise<LedgerDeposit | undefined> {
  const [row] = await txn
    .select({
      id: walletTransaction.id,
      walletId: walletTransaction.walletId,
      type: walletTransaction.type,
      status: walletTransaction.status,
      amount: walletTransaction.amount,
      currency: walletTransaction.currency,
      network: walletTransaction.network,
      userId: wallet.userId,
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(eq(walletTransaction.id, transactionId))
    .for('update', { of: walletTransaction });
  return row;
}

async function freeReference(
  txn: DrizzleTx,
  { id, status }: LedgerDeposit,
  adminId: User['id'],
): Promise<void> {
  await txn
    .update(walletTransaction)
    .set({
      providerRefId: null,
      ...(status === 'pending'
        ? { status: 'failed', reviewedBy: adminId, reviewedAt: sql`now()` }
        : {}),
    })
    .where(eq(walletTransaction.id, id));
}

export async function recordRgBreachForHandCredit(
  deps: ReconciliationDeps,
  finding: WalletReconciliationFindingRow,
  deposit: CreditedDeposit,
): Promise<void> {
  try {
    const decision = await rgDecisionForLandedCredit(
      deps.drizzle.db,
      deps.rgLimits,
      { userId: deposit.userId, attempted: '0', currency: deposit.currency },
      { externalId: finding.externalId, txHash: finding.txHash },
    );
    if (!decision) {
      return;
    }
    await recordReconciliationFinding(
      deps.drizzle.db,
      {
        runId: OUT_OF_CYCLE_RUN_ID,
        providerName: finding.providerName,
        kind: 'rg_limit_breach',
        currency: deposit.currency,
        network: finding.network,
        amount: deposit.amount,
        address: finding.address,
        tag: finding.tag,
        txHash: finding.txHash,
        externalId: finding.id,
        transactionId: deposit.transactionId,
        detail: `credited by hand past the player's ${decision.period} ${decision.limitType} limit of ${decision.limit} (${decision.used} in the window, this credit included) - resolving finding ${finding.id}`,
      },
      deps.audit,
    );
  } catch (err) {
    reconciliationLogger.error(
      { err, findingId: finding.id, transactionId: deposit.transactionId },
      'RG breach finding for a hand-credited deposit could not be recorded',
    );
  }
}
