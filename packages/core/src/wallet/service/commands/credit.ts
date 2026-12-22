import { eq } from 'drizzle-orm';
import {
  type AddTurnoverRequirementArgs,
  type AddTurnoverRequirementResult,
  TurnoverDisabledError,
  type WalletCreditArgs,
  type WalletCreditOutcome,
  WalletCorrectionTypeError,
  WalletCommandAmountError,
  UuidSchema,
  WALLET_FEE_REFUND_UNMATCHED,
  WALLET_REVERSAL_UNMATCHED,
} from '@openora/core/contracts';
import { type DrizzleDb, isPositiveMoney, moneyCompare, moneySubtract } from '@openora/core/server';
import { walletTransaction } from '../../schema/index.js';
import { assertCorrects, assertRoundCovers } from '../ledger-row/assert-corrects.js';
import { resolveOrOpenWallet, selectWallet } from '../ledger-row/lock-wallets.js';
import { writeLedgerRow, auditSignificantAmount } from '../ledger-row/write-ledger-row.js';
import {
  isTransferCredit,
  writeTransferCreditRow,
} from '../ledger-row/write-transfer-credit-row.js';
import { balanceKey } from '../shared/balance-key.js';
import { creditWalletBalance, stampBalanceAfter } from '../shared/credit-wallet-balance.js';
import { readWalletBalance, readWalletBalanceForUpdate } from '../shared/read-wallet-balance.js';
import { addRequirement, addCredit } from '../turnover/add-requirement.js';
import { reverseStake } from '../turnover-round/reverse-stake.js';
import { settleRound } from '../turnover-round/settle-round.js';
import { type LedgerRequest, assertReplayMatches } from './assert-replay-matches.js';
import {
  WalletFeeRefRequiredError,
  WalletReferralRewardRefRequiredError,
  WalletBonusSourceRefRequiredError,
  WalletBonusEngineUnavailableError,
  WalletBonusGrantRefusedError,
  WalletCreditFailedError,
  ReversalRefused,
} from './commands.errors.js';
import { convertAll } from './convert-all.js';
import { type WalletCommandsDeps, activeTurnover } from './deps.js';

export async function addTurnoverRequirement(
  deps: WalletCommandsDeps,
  tx: unknown,
  args: AddTurnoverRequirementArgs,
): Promise<AddTurnoverRequirementResult> {
  if (!deps.ports.turnover) {
    throw new TurnoverDisabledError();
  }
  return addRequirement(deps.ports.turnover(), tx, args);
}

export function credit(
  deps: WalletCommandsDeps,
  tx: unknown,
  args: WalletCreditArgs,
): Promise<WalletCreditOutcome> {
  return args.type === 'bet_reversal' || args.type === 'fee_refund'
    ? (tx as DrizzleDb).transaction((t) => creditIn(deps, t, args))
    : creditIn(deps, tx as DrizzleDb, args);
}

async function creditIn(
  deps: WalletCommandsDeps,
  txn: DrizzleDb,
  {
    userId,
    amount,
    currency,
    type,
    allowNewCurrency,
    allowNewWallet,
    providerRef,
    terms,
    reversesTransactionId,
    closesRound,
  }: WalletCreditArgs,
): Promise<WalletCreditOutcome> {
  if (type === 'win_reversal' || type === 'fee') {
    throw new WalletCorrectionTypeError(type);
  }
  if (!isPositiveMoney(amount)) {
    throw new WalletCommandAmountError('credit', amount);
  }
  if (type === 'fee_refund' && !providerRef?.providerRefId) {
    throw new WalletFeeRefRequiredError(type);
  }
  if (
    type === 'fee_refund' &&
    (reversesTransactionId === undefined || !UuidSchema.safeParse(reversesTransactionId).success)
  ) {
    return { ok: false, reason: WALLET_FEE_REFUND_UNMATCHED };
  }
  if (type === 'referral_reward' && !providerRef?.providerRefId) {
    throw new WalletReferralRewardRefRequiredError();
  }

  const transfer = isTransferCredit(type) ? type : null;
  const cashTransfer =
    transfer !== null && deps.ports.platformConfig?.wallet?.transferCredits === 'cash'
      ? transfer
      : null;
  const bonusSource = cashTransfer === null ? transfer : null;
  if (cashTransfer !== null && !providerRef?.providerRefId) {
    throw new WalletBonusSourceRefRequiredError(type);
  }
  const row = allowNewWallet
    ? await resolveOrOpenWallet(txn, userId, currency, bonusSource === null)
    : await selectWallet(txn, userId, bonusSource === null);
  if (!row) {
    return { ok: false, reason: 'wallet not found' };
  }
  if (!allowNewCurrency && balanceKey(row.currency) !== balanceKey(currency)) {
    return { ok: false, reason: 'currency mismatch' };
  }

  if (
    type === 'bet_reversal' &&
    !providerRef?.externalRoundId &&
    (deps.ports.bonusWagering || !reversesTransactionId)
  ) {
    return { ok: false, reason: WALLET_REVERSAL_UNMATCHED };
  }
  if (reversesTransactionId !== undefined && !UuidSchema.safeParse(reversesTransactionId).success) {
    return { ok: false, reason: WALLET_REVERSAL_UNMATCHED };
  }

  const creditRow = { ...row, currency: balanceKey(currency) };

  if (bonusSource !== null) {
    if (!deps.ports.bonusGrants) {
      throw new WalletBonusEngineUnavailableError(type);
    }
    if (!providerRef?.providerRefId) {
      throw new WalletBonusSourceRefRequiredError(type);
    }
    const granted = await deps.ports.bonusGrants.grant(txn, {
      userId,
      currency: balanceKey(currency),
      amount,
      source: bonusSource,
      sourceRef: providerRef.providerRefId,
      actor: { type: 'system' },
      terms,
    });
    if (!granted.ok) {
      throw new WalletBonusGrantRefusedError(granted.reason);
    }
    return {
      ok: true,
      moved: false,
      newBalance: await readWalletBalance(txn, row.id, balanceKey(currency)),
    };
  }

  const request: LedgerRequest = {
    walletId: row.id,
    type,
    direction: 'credit',
    amount,
    currency: creditRow.currency,
    externalRoundId: providerRef?.externalRoundId,
    ...(type === 'fee_refund' ? { reversesTransactionId } : {}),
  };
  const move = await txn
    .transaction(async (sp) => {
      if ((type === 'bet_reversal' || type === 'fee_refund') && reversesTransactionId) {
        await assertCorrects(sp, row.id, reversesTransactionId, {
          type,
          amount,
          currency: creditRow.currency,
          providerRef,
        });
      }
      const { row: ledgerRow, replayed } =
        cashTransfer !== null && providerRef
          ? await writeTransferCreditRow(deps, {
              txn: sp,
              row: creditRow,
              type: cashTransfer,
              amount,
              providerRef,
            })
          : await writeLedgerRow(deps, sp, {
              row: creditRow,
              type,
              amount,
              direction: 'credit',
              providerRef,
              ...(type === 'bet_reversal' || type === 'fee_refund'
                ? { reversedTransactionId: reversesTransactionId }
                : {}),
            });
      if (replayed && providerRef) {
        assertReplayMatches(ledgerRow, request, providerRef);
        return { replayedId: ledgerRow.id };
      }
      if (type === 'bet_reversal' && providerRef?.externalRoundId) {
        await assertRoundCovers(sp, row.id, creditRow.currency, {
          ...providerRef,
          externalRoundId: providerRef.externalRoundId,
        });
      }

      const realBalance = await readWalletBalanceForUpdate(sp, row.id, balanceKey(currency));

      const settlement =
        deps.ports.bonusWagering &&
        providerRef?.externalRoundId &&
        (type === 'win' || type === 'bet_reversal')
          ? await deps.ports.bonusWagering.settle(sp, {
              userId,
              currency: balanceKey(currency),
              amount,
              providerName: providerRef.providerName,
              externalRoundId: providerRef.externalRoundId,
              kind: type,
              realBalance,
              ...(closesRound ? { final: true } : {}),
            })
          : { realShare: amount, completed: [] };

      const [credited] = await creditWalletBalance(sp, row.id, currency, settlement.realShare);
      if (!credited) {
        throw new WalletCreditFailedError(row.id, currency);
      }
      await stampBalanceAfter(sp, ledgerRow.id, credited.amount);
      const turnover = activeTurnover(deps);
      if (cashTransfer !== null) {
        if (turnover) {
          await addCredit(turnover, sp, {
            userId,
            kind: cashTransfer,
            sourceRef: ledgerRow.id,
            currency: creditRow.currency,
            amount,
          });
        }
      }
      if (turnover && type === 'bet_reversal' && providerRef) {
        await reverseStake(turnover, sp, {
          userId,
          walletId: row.id,
          currency: creditRow.currency,
          providerName: providerRef.providerName,
          externalRoundId: providerRef.externalRoundId,
          ledgerRowId: ledgerRow.id,
          amount,
          reversesTransactionId,
        });
      }
      if (
        turnover &&
        closesRound &&
        providerRef?.externalRoundId &&
        (type === 'win' || type === 'bet_reversal')
      ) {
        await settleRound(turnover, sp, {
          userId,
          walletId: row.id,
          currency: creditRow.currency,
          providerName: providerRef.providerName,
          externalRoundId: providerRef.externalRoundId,
        });
      }
      if (moneyCompare(settlement.realShare, amount) !== 0) {
        await sp
          .update(walletTransaction)
          .set({ realShare: settlement.realShare })
          .where(eq(walletTransaction.id, ledgerRow.id));
      }
      return {
        ledgerRow,
        realShare: settlement.realShare,
        newBalance: credited.amount,
        completed: settlement.completed,
      };
    })
    .catch((err: unknown) => {
      if (err instanceof ReversalRefused) {
        return { refused: err.reason };
      }
      throw err;
    });
  if ('replayedId' in move) {
    return {
      ok: true,
      moved: false,
      newBalance: await readWalletBalance(txn, row.id, balanceKey(currency)),
      replayedTransactionId: move.replayedId,
    };
  }
  if ('refused' in move) {
    return { ok: false, reason: move.refused };
  }
  const { ledgerRow, realShare, newBalance: creditedBalance, completed } = move;
  const balanceBefore = moneySubtract(creditedBalance, realShare);

  if (type === 'win') {
    await auditSignificantAmount(deps, txn, {
      action: 'wallet.large_win.recorded',
      userId,
      ledgerRow,
      balance: { before: balanceBefore, after: creditedBalance },
    });
  }
  if (type === 'bet_reversal' || type === 'fee_refund') {
    await deps.audit.recordInTransaction(txn, {
      actorType: 'system',
      action: type === 'bet_reversal' ? 'wallet.bet.reversed' : 'wallet.fee.refunded',
      resourceType: 'wallet_transaction',
      resourceId: ledgerRow.id,
      before: { balance: balanceBefore },
      after: {
        userId,
        amount,
        currency: creditRow.currency,
        credited: realShare,
        balance: creditedBalance,
        providerName: ledgerRow.providerName,
        providerRefId: ledgerRow.providerRefId,
        externalRoundId: ledgerRow.externalRoundId,
      },
    });
  }

  const newBalance = await convertAll(deps, txn, {
    debitRow: creditRow,
    completed,
    balance: creditedBalance,
  });
  return {
    ok: true,
    moved: true,
    transactionId: ledgerRow.id,
    newBalance,
    ...(completed.length > 0 ? { completed } : {}),
  };
}
