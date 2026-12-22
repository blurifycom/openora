import { eq } from 'drizzle-orm';
import {
  type WalletTransactionType,
  WALLET_LOCK_EXEMPT_DEBIT_TYPES,
  type WalletDebitArgs,
  type WalletDebitOutcome,
  WalletCorrectionTypeError,
  isPlayRefused,
  WalletCommandAmountError,
  type WalletProviderRef,
  RgLimitExceededError,
  MaxBetExceededError,
  WalletReplayMismatchError,
} from '@openora/core/contracts';
import {
  type DrizzleDb,
  isPositiveMoney,
  moneyAdd,
  moneySubtract,
  moneyCompare,
} from '@openora/core/server';
import { wallet, type WalletTransaction } from '../../schema/index.js';
import {
  writeLedgerRow,
  findByProviderRef,
  auditSignificantAmount,
} from '../ledger-row/write-ledger-row.js';
import { balanceKey } from '../shared/balance-key.js';
import { debitWalletBalance } from '../shared/debit-wallet-balance.js';
import { readWalletBalanceForUpdate, readWalletBalance } from '../shared/read-wallet-balance.js';
import { settleRound } from '../turnover-round/settle-round.js';
import { assertOutflow } from '../turnover/assert-outflow.js';
import { stakeStamp, countStake } from '../turnover-round/stake-stamp.js';
import { type LedgerRequest, assertReplayMatches } from './assert-replay-matches.js';
import {
  WalletFeeRefRequiredError,
  WalletRgRestrictedError,
  DebitRefused,
} from './commands.errors.js';
import { convertAll } from './convert-all.js';
import { type WalletCommandsDeps, activeTurnover } from './deps.js';

const isLockExemptDebit = (type: WalletTransactionType): boolean =>
  (WALLET_LOCK_EXEMPT_DEBIT_TYPES as readonly WalletTransactionType[]).includes(type);

export async function debit(
  deps: WalletCommandsDeps,
  tx: unknown,
  { userId, amount, type, currency, providerRef, context }: WalletDebitArgs,
): Promise<WalletDebitOutcome> {
  const txn = tx as DrizzleDb;

  if (type === 'win_reversal' || type === 'fee_refund') {
    throw new WalletCorrectionTypeError(type);
  }
  if (type === 'fee' && !providerRef?.providerRefId) {
    throw new WalletFeeRefRequiredError(type);
  }
  if (type === 'bet' && (await isPlayRefused(deps.playEligibility, userId, txn))) {
    throw new WalletRgRestrictedError();
  }

  if (type !== 'loss' && !isPositiveMoney(amount)) {
    throw new WalletCommandAmountError('debit', amount);
  }

  const [row] = await txn.select().from(wallet).where(eq(wallet.userId, userId)).for('update');
  if (!row) {
    return { ok: false, available: '0' };
  }

  const debitCurrency = balanceKey(currency ?? row.currency);
  const debitRow = { ...row, currency: debitCurrency };

  const available = await readWalletBalanceForUpdate(txn, row.id, debitCurrency);

  const request: LedgerRequest = {
    walletId: row.id,
    type,
    direction: 'debit',
    amount,
    currency: currency === undefined ? undefined : debitCurrency,
    externalRoundId: providerRef?.externalRoundId,
  };
  const replay = async (
    stored: WalletTransaction,
    ref: WalletProviderRef,
    asked: LedgerRequest,
  ): Promise<WalletDebitOutcome> => {
    assertReplayMatches(stored, asked, ref);
    const storedCurrency = balanceKey(stored.currency);
    return {
      ok: true,
      moved: false,
      newBalance:
        storedCurrency === debitCurrency
          ? available
          : await readWalletBalance(txn, row.id, storedCurrency),
      currency: storedCurrency,
      replayedTransactionId: stored.id,
    };
  };

  if (type === 'loss') {
    const loss = await writeLedgerRow(deps, txn, {
      row: debitRow,
      type: 'loss',
      amount: '0',
      direction: 'debit',
      providerRef,
      balanceAfter: available,
    });
    if (loss.replayed && providerRef) {
      return replay(loss.row, providerRef, { ...request, amount: '0' });
    }
    const closed =
      deps.ports.bonusWagering && providerRef?.externalRoundId
        ? await deps.ports.bonusWagering.closeRound(txn, {
            userId,
            currency: debitCurrency,
            providerName: providerRef.providerName,
            externalRoundId: providerRef.externalRoundId,
            realBalance: available,
          })
        : { completed: [] };
    const newBalance = await convertAll(deps, txn, {
      debitRow,
      completed: closed.completed,
      balance: available,
    });
    if (providerRef?.externalRoundId) {
      const turnover = activeTurnover(deps);
      if (turnover) {
        await settleRound(turnover, txn, {
          userId,
          walletId: row.id,
          currency: debitCurrency,
          providerName: providerRef.providerName,
          externalRoundId: providerRef.externalRoundId,
        });
      }
    }
    return {
      ok: true,
      moved: false,
      newBalance,
      currency: debitCurrency,
      ...(closed.completed.length > 0 ? { completed: closed.completed } : {}),
    };
  }

  const stored = providerRef && (await findByProviderRef(txn, providerRef));
  if (stored) {
    return replay(stored, providerRef, request);
  }
  if (type === 'fee' && (await isPlayRefused(deps.playEligibility, userId, txn))) {
    throw new WalletRgRestrictedError();
  }

  if (type === 'bet' && deps.ports.rgLimits) {
    const decision = await deps.ports.rgLimits.checkWager(
      txn,
      userId,
      amount,
      currency ?? row.currency,
    );
    if (!decision.allowed) {
      throw new RgLimitExceededError('wager_limit_exceeded', decision);
    }
  }

  const move = await txn
    .transaction(async (sp) => {
      const wagered =
        type === 'bet' && deps.ports.bonusWagering && context && providerRef?.externalRoundId
          ? await deps.ports.bonusWagering.wager(sp, {
              userId,
              currency: debitCurrency,
              stake: amount,
              realAvailable: available,
              context,
              providerName: providerRef.providerName,
              externalRoundId: providerRef.externalRoundId,
            })
          : undefined;
      if (wagered && !wagered.ok) {
        if (wagered.reason === 'max_bet_exceeded') {
          throw new MaxBetExceededError(amount, wagered.maxBet, wagered.roundStake);
        }
        if (wagered.reason === 'restricted_funds') {
          throw new DebitRefused(wagered.permitted);
        }
        throw new DebitRefused(moneyAdd(available, wagered.bonusAvailable));
      }
      const realPart = wagered ? moneySubtract(amount, wagered.bonusSpent) : amount;

      const debited =
        type === 'bet' && moneyCompare(realPart, '0') <= 0
          ? [{ amount: available }]
          : await debitWalletBalance(sp, row.id, debitCurrency, type === 'bet' ? realPart : amount);
      const debitedBalance = debited[0]?.amount;
      if (debitedBalance === undefined) {
        throw new DebitRefused(available);
      }
      if (!isLockExemptDebit(type)) {
        const outflow = { userId, currency: debitCurrency, amount, balanceAfter: debitedBalance };
        await deps.ports.bonusFundLocks?.onOutflow(
          sp,
          type === 'withdrawal'
            ? {
                ...outflow,
                outflow: 'withdrawal',
                actor: { id: userId, isAdmin: false },
                note: `withdrawal ${providerRef?.providerRefId ?? ''}`.trim(),
                acknowledgedGrantIds: [],
              }
            : { ...outflow, outflow: type === 'swap_out' ? 'swap' : 'transfer' },
        );
        if (type !== 'swap_out') {
          const turnover = activeTurnover(deps);
          if (turnover) {
            await assertOutflow(turnover, sp, {
              userId,
              outflow: type === 'withdrawal' ? 'withdrawal' : 'transfer',
            });
          }
        }
      }

      const turnover = activeTurnover(deps);
      const stake =
        type === 'bet' && turnover
          ? await stakeStamp(turnover, sp, {
              userId,
              product: context?.product,
              currency: debitCurrency,
              realPart,
            })
          : null;
      const { row: ledgerRow, replayed } = await writeLedgerRow(deps, sp, {
        row: debitRow,
        type,
        amount,
        direction: 'debit',
        providerRef,
        balanceAfter: debitedBalance,
        ...(type === 'bet' ? { wager: context, realShare: realPart, turnover: stake } : {}),
      });
      if (replayed && providerRef) {
        throw new WalletReplayMismatchError(
          providerRef.providerName,
          providerRef.providerRefId,
          ledgerRow.id,
        );
      }
      if (stake?.state === 'counted') {
        if (turnover) {
          await countStake(turnover, sp, stake);
        }
      }
      return { wagered, ledgerRow, debitedBalance };
    })
    .catch((error: unknown) => {
      if (error instanceof DebitRefused) {
        return error;
      }
      throw error;
    });
  if (move instanceof DebitRefused) {
    return { ok: false, available: move.available };
  }
  const { wagered, ledgerRow, debitedBalance } = move;
  if (type === 'bet' || type === 'fee') {
    await auditSignificantAmount(deps, txn, {
      action: type === 'bet' ? 'wallet.large_bet.recorded' : 'wallet.large_fee.recorded',
      userId,
      ledgerRow,
      balance: { before: available, after: debitedBalance },
    });
  }

  if (!wagered) {
    return {
      ok: true,
      moved: true,
      transactionId: ledgerRow.id,
      newBalance: debitedBalance,
      currency: debitCurrency,
    };
  }

  return {
    ok: true,
    moved: true,
    transactionId: ledgerRow.id,
    newBalance: debitedBalance,
    currency: debitCurrency,
    bonusSpent: wagered.bonusSpent,
    bonusBalance: wagered.bonusBalanceAfter,
    wagerTrackingCredits: wagered.walletCredits,
  };
}
