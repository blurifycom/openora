import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { type DrizzleTx, isPositiveMoney, moneySubtract, moneyCompare } from '@openora/core/server';
import {
  type WalletTransaction,
  type WalletReconciliationFinding as WalletReconciliationFindingRow,
  walletTransaction,
  wallet,
} from '../../schema/index.js';
import { depositAddressOwner } from '../deposit-address/deposit-address-owner.js';
import { creditDepositByHand } from '../deposit/credit-deposit-by-hand.js';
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
  finding: WalletReconciliationFindingRow,
  adminId: User['id'],
  attributedUserId: User['id'] | undefined,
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
  let owner: User['id'] | undefined;
  let amount = finding.amount;
  let providerRefId = finding.externalId;
  if (finding.transactionId) {
    const [ledger] = await txn
      .select({
        type: walletTransaction.type,
        status: walletTransaction.status,
        amount: walletTransaction.amount,
        currency: walletTransaction.currency,
        userId: wallet.userId,
      })
      .from(walletTransaction)
      .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
      .where(eq(walletTransaction.id, finding.transactionId));
    if (
      finding.kind !== 'amount_mismatch' ||
      ledger?.type !== 'deposit' ||
      ledger.status !== 'completed' ||
      ledger.currency.toUpperCase() !== finding.currency.toUpperCase()
    ) {
      throw new ReconciliationOutcomeNotAllowedError(
        finding.kind,
        'credited',
        'ledger_deposit_not_completed',
      );
    }
    amount = moneySubtract(finding.amount, ledger.amount);
    if (moneyCompare(amount, '0') <= 0) {
      throw new ReconciliationCreditMismatchError();
    }
    owner = ledger.userId;
    providerRefId = null;
  } else if (finding.address) {
    owner = await depositAddressOwner(deps.wallet, {
      address: finding.address,
      network: finding.network ?? undefined,
      tag: finding.tag ?? undefined,
    });
  }
  if (attributedUserId && owner && attributedUserId !== owner) {
    throw new ReconciliationAttributionError('the deposit belongs to another player');
  }
  const userId = owner ?? attributedUserId;
  if (!userId) {
    throw new ReconciliationAttributionError('name the player it belongs to');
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
