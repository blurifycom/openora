import { MONEY_ZERO, type DrizzleTx } from '@openora/core/server';
import type { Wallet, WalletTransaction } from '../../schema/index.js';
import { depositCompleted } from '../deposit/announce-deposit-completed.js';
import type { LandedDeposit } from '../deposit/deposit.types.js';
import type { depositHoldReason } from '../deposit/deposit-hold-reason.js';
import {
  recordReconciliationFinding,
  OUT_OF_CYCLE_RUN_ID,
  recordReconciliationFindingInTransaction,
} from '../reconciliation-finding/record-reconciliation-finding.js';
import { rgDecisionForLandedCredit } from '../reconciliation-finding/rg-decision-for-landed-credit.js';
import { creditAndStampBalance } from '../shared/credit-wallet-balance.js';
import type { WalletDeps } from '../shared/deps.js';

export async function applyLandedDeposit(
  deps: WalletDeps,
  txn: DrizzleTx,
  { event, owner, playerId }: LandedDeposit,
  {
    transactionId,
    walletId,
    holdReason,
  }: {
    transactionId: WalletTransaction['id'];
    walletId: Wallet['id'];
    holdReason: Awaited<ReturnType<typeof depositHoldReason>>;
  },
) {
  const payload = {
    userId: owner.userId,
    playerId,
    amount: event.amount,
    currency: event.currency,
    transactionId,
  };
  if (holdReason === null) {
    await creditAndStampBalance(txn, transactionId, walletId, event.currency, event.amount);
    await depositCompleted(deps, txn, payload);
    return;
  }
  await recordReconciliationFindingInTransaction(
    txn,
    {
      runId: OUT_OF_CYCLE_RUN_ID,
      providerName: owner.providerName,
      kind: 'held_deposit',
      currency: event.currency,
      network: event.network ?? owner.network,
      amount: event.amount,
      address: event.address,
      tag: event.tag ?? null,
      txHash: event.txHash,
      sourceAddress: event.sourceAddress ?? null,
      externalId: event.externalId,
      transactionId,
      detail: `held, not credited: ${holdReason}`,
    },
    deps.audit,
  );
  await deps.events.emitInTransaction(txn, 'wallet.deposit.held', payload);
}

export async function recordRgBreachOnCredit(
  deps: Pick<WalletDeps, 'drizzle' | 'rgLimits' | 'audit'>,
  {
    event,
    owner,
    transactionId,
  }: Pick<LandedDeposit, 'event' | 'owner'> & {
    transactionId: WalletTransaction['id'];
  },
) {
  const rgDecision = await rgDecisionForLandedCredit(
    deps.drizzle.db,
    deps.rgLimits,
    { userId: owner.userId, attempted: MONEY_ZERO, currency: event.currency },
    { externalId: event.externalId, txHash: event.txHash },
  );
  if (rgDecision) {
    await recordReconciliationFinding(
      deps.drizzle.db,
      {
        runId: OUT_OF_CYCLE_RUN_ID,
        providerName: owner.providerName,
        kind: 'rg_limit_breach',
        currency: event.currency,
        network: event.network ?? owner.network,
        amount: event.amount,
        address: event.address,
        tag: event.tag ?? null,
        txHash: event.txHash,
        externalId: event.externalId,
        transactionId,
        detail: `credited past the player's ${rgDecision.period} ${rgDecision.limitType} limit of ${rgDecision.limit} (${rgDecision.used} in the window, this deposit included) - the funds were already on chain`,
      },
      deps.audit,
    );
  }
}
