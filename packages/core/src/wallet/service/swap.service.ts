import {
  assertRateLimit,
  createDomainError,
  createLogger,
  findOneOrThrow,
  isPositiveMoney,
  makeConflictError,
  moneyEquals,
  type DrizzleService,
  type EventBus,
  type DrizzleTx,
} from '@openora/core/server';
import {
  MINUTE_MS,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
  type AuditWritePort,
  type BonusFundLockCommands,
  type PlatformConfig,
  type RateLimitKey,
  type RateLimiterAdapter,
  type SwapAdapter,
  type SwapExecution,
  type SwapQuote,
  type SwapWebhookEvent,
  type User,
} from '@openora/core/contracts';
import { and, eq } from 'drizzle-orm';
import * as z from 'zod';
import { wallet, walletTransaction, type Wallet, type WalletTransaction } from '../schema/index.js';
import {
  InsufficientBalanceError,
  IdempotencyKeyReuseError,
  WalletNotFoundError,
  balanceKey,
  creditWalletBalance,
  railFor,
  recordHoldRefund,
  debitWalletBalance,
  readWalletBalance,
  stampBalanceAfter,
} from './wallet.service.js';
import { SWAP_DESK_PROVIDER_LABEL } from './ledger-invariant.service.js';
import {
  OUT_OF_CYCLE_RUN_ID,
  recordReconciliationFindingInTransaction,
} from './reconciliation-finding.service.js';
import type { TurnoverService } from './turnover.service.js';

const logger = createLogger('wallet-swap');

const SWAP_RATE_LIMIT = { limit: 30, windowMs: MINUTE_MS };

export const SwapUnavailableError = makeConflictError(
  'SwapUnavailableError',
  'no swap vendor is configured',
);

export const SwapPairUnsupportedError = createDomainError<[from: string, to: string]>(
  'SwapPairUnsupportedError',
  (from, to) => `swap pair ${from}->${to} is not supported`,
);

const SwapFillAmountMissingError = createDomainError<[externalId: string]>(
  'SwapFillAmountMissingError',
  (externalId) => `swap ${externalId} completed without a fill amount`,
);

type SwapSettlementSource = 'desk' | 'reconciliation';

type LateSwapFill = {
  externalId: SwapExecution['externalId'];
  toAmount: string | undefined;
  source: SwapSettlementSource;
};

const SwapLegMetadataSchema = z.object({
  toCurrency: z.string(),
  quoteId: z.string().optional(),
});

export type SwapResult = {
  transactionId: WalletTransaction['id'];
  status: WalletTransaction['status'];
  toAmount: string | null;
};

export class SwapService {
  private readonly drizzle: DrizzleService;
  private readonly events: EventBus;
  private readonly adapter: SwapAdapter;
  private readonly audit: AuditWritePort;
  private readonly platformConfig?: PlatformConfig;
  private readonly limiter?: RateLimiterAdapter<RateLimitKey>;
  private readonly bonusFundLocks?: BonusFundLockCommands;
  private readonly turnover?: TurnoverService;

  constructor(deps: {
    drizzle: DrizzleService;
    events: EventBus;
    adapter: SwapAdapter;
    audit: AuditWritePort;
    platformConfig?: PlatformConfig;
    limiter?: RateLimiterAdapter<RateLimitKey>;
    bonusFundLocks?: BonusFundLockCommands;
    turnover?: TurnoverService;
  }) {
    this.drizzle = deps.drizzle;
    this.events = deps.events;
    this.adapter = deps.adapter;
    this.audit = deps.audit;
    this.platformConfig = deps.platformConfig;
    this.limiter = deps.limiter;
    this.bonusFundLocks = deps.bonusFundLocks;
    this.turnover = deps.turnover;
  }

  async quote({
    userId,
    ...input
  }: {
    userId: User['id'];
    fromCurrency: string;
    toCurrency: string;
    fromAmount: string;
  }): Promise<SwapQuote> {
    await this.rateLimit(userId);
    this.assertPair(input.fromCurrency, input.toCurrency);
    const quote = await this.adapter.getQuote({ ...input, userId });
    if (!quote) {
      throw new SwapPairUnsupportedError(input.fromCurrency, input.toCurrency);
    }
    return quote;
  }

  async swap({
    userId,
    fromCurrency,
    toCurrency,
    fromAmount,
    quoteId,
    idempotencyKey,
  }: {
    userId: User['id'];
    fromCurrency: string;
    toCurrency: string;
    fromAmount: string;
    quoteId?: SwapQuote['quoteId'];
    idempotencyKey: NonNullable<WalletTransaction['idempotencyKey']>;
  }): Promise<SwapResult> {
    await this.rateLimit(userId);
    this.assertPair(fromCurrency, toCurrency);

    const { row, replayed } = await this.drizzle.db.transaction(async (txn) => {
      const current = findOneOrThrow(
        await txn.select().from(wallet).where(eq(wallet.userId, userId)).for('update'),
        new WalletNotFoundError(userId),
      );

      const existing = await this.findByIdempotencyKey(txn, current.id, idempotencyKey);
      if (existing) {
        this.assertReplayMatches(existing, fromAmount, fromCurrency);
        return { row: existing, replayed: true };
      }

      const [inserted] = await txn
        .insert(walletTransaction)
        .values({
          walletId: current.id,
          type: 'swap_out',
          amount: fromAmount,
          currency: balanceKey(fromCurrency),
          status: 'processing',
          direction: 'debit',
          rail: railFor(fromCurrency, this.platformConfig?.wallet?.cryptoCurrencies),
          idempotencyKey,
          metadata: JSON.stringify({ toCurrency: balanceKey(toCurrency), quoteId }),
        })
        .onConflictDoNothing()
        .returning();

      if (!inserted) {
        const winner = findOneOrThrow(
          await this.findByIdempotencyKeyRows(txn, current.id, idempotencyKey),
          new IdempotencyKeyReuseError(),
        );
        this.assertReplayMatches(winner, fromAmount, fromCurrency);
        return { row: winner, replayed: true };
      }

      const [debited] = await debitWalletBalance(txn, current.id, fromCurrency, fromAmount);
      if (!debited) {
        throw new InsufficientBalanceError(
          await readWalletBalance(txn, current.id, fromCurrency),
          fromAmount,
        );
      }
      await stampBalanceAfter(txn, inserted.id, debited.amount);
      await this.bonusFundLocks?.onOutflow(txn, {
        userId,
        currency: balanceKey(fromCurrency),
        amount: fromAmount,
        balanceAfter: debited.amount,
        outflow: 'swap',
      });

      return { row: inserted, replayed: false };
    });

    if (replayed) {
      return this.toResult(row);
    }

    let execution;
    try {
      execution = await this.adapter.execute({
        userId,
        quoteId,
        fromCurrency,
        toCurrency,
        fromAmount,
        idempotencyKey: row.id,
      });
    } catch (err) {
      await this.refund(row);
      throw err;
    }

    if (execution.status === 'failed') {
      const status = await this.refund(row, execution.externalId);
      return { transactionId: row.id, status, toAmount: null };
    }

    if (execution.status === 'processing') {
      await this.drizzle.db
        .update(walletTransaction)
        .set({ providerRefId: execution.externalId })
        .where(eq(walletTransaction.id, row.id));
      return { transactionId: row.id, status: 'processing', toAmount: null };
    }

    return this.settle(row, execution.externalId, execution.toAmount);
  }

  async reconcileSwapStatus(event: SwapWebhookEvent): Promise<void> {
    const [row] = await this.drizzle.db
      .select()
      .from(walletTransaction)
      .where(eq(walletTransaction.providerRefId, event.externalId));
    if (!row || row.type !== 'swap_out') {
      logger.warn(
        { externalId: event.externalId },
        'swap webhook: no matching swap for externalId',
      );
      return;
    }
    if (row.status === 'failed' && event.status === 'completed') {
      await this.drizzle.db.transaction((txn) =>
        this.reportFillAfterRefund(txn, row, {
          externalId: event.externalId,
          toAmount: event.toAmount,
          source: 'desk',
        }),
      );
      return;
    }
    if (row.status !== 'processing') {
      return;
    }
    if (event.status === 'completed') {
      await this.settle(row, event.externalId, event.toAmount);
      return;
    }
    if (event.status === 'failed') {
      await this.refund(row, event.externalId);
    }
  }

  async recoverStaleSwap(out: WalletTransaction): Promise<WalletTransaction['status']> {
    if (!this.adapter.findExecution) {
      return out.status;
    }
    const { toCurrency, quoteId } = this.legMetadataOf(out);
    const lookup = await this.adapter.findExecution({
      userId: await this.ownerOf(out.walletId),
      idempotencyKey: out.id,
      externalId: out.providerRefId ?? undefined,
      quoteId,
      fromCurrency: out.currency,
      toCurrency,
      fromAmount: out.amount,
    });
    if (lookup.status === 'failed') {
      return this.refund(out, lookup.externalId, 'reconciliation');
    }
    if (lookup.status === 'completed' && isPositiveMoney(lookup.toAmount)) {
      const settled = await this.settle(out, lookup.externalId, lookup.toAmount, 'reconciliation');
      return settled.status;
    }
    logger.warn(
      { transactionId: out.id, lookup },
      'swap recovery: the desk gave no usable outcome, the swap stays with staff',
    );
    return out.status;
  }

  private async settle(
    out: WalletTransaction,
    externalId: SwapExecution['externalId'],
    toAmount: string | undefined,
    source: SwapSettlementSource = 'desk',
  ): Promise<SwapResult> {
    if (toAmount === undefined || !isPositiveMoney(toAmount)) {
      await this.audit.record({
        actorType: 'system',
        action: 'wallet.swap.fill_rejected',
        resourceType: 'wallet_transaction',
        resourceId: out.id,
        after: { externalId, toAmount: toAmount ?? null },
      });
      throw new SwapFillAmountMissingError(externalId);
    }
    const { toCurrency } = this.legMetadataOf(out);

    return this.drizzle.db.transaction(async (txn): Promise<SwapResult> => {
      const userId = await this.userIdForWallet(txn, out.walletId);
      const flipped = await txn
        .update(walletTransaction)
        .set({ status: 'completed', providerRefId: externalId })
        .where(and(eq(walletTransaction.id, out.id), eq(walletTransaction.status, 'processing')))
        .returning({ id: walletTransaction.id });
      if (flipped.length === 0) {
        const status = await this.statusOf(txn, out.id);
        if (status !== 'failed') {
          return { transactionId: out.id, status, toAmount };
        }
        await this.reportFillAfterRefund(txn, out, { externalId, toAmount, source });
        return { transactionId: out.id, status, toAmount: null };
      }

      const [credited] = await creditWalletBalance(txn, out.walletId, toCurrency, toAmount);
      const [inLeg] = await txn
        .insert(walletTransaction)
        .values({
          walletId: out.walletId,
          type: 'swap_in',
          amount: toAmount,
          currency: balanceKey(toCurrency),
          balanceAfter: credited?.amount,
          status: 'completed',
          direction: 'credit',
          rail: railFor(toCurrency, this.platformConfig?.wallet?.cryptoCurrencies),
          metadata: JSON.stringify({ swapTransactionId: out.id, externalId }),
        })
        .returning({ id: walletTransaction.id });
      if (!inLeg) {
        throw new Error(`wallet swap: in-leg of ${out.id} was not written`);
      }
      await this.turnover?.addCredit(txn, {
        userId,
        kind: 'swap_in',
        sourceRef: inLeg.id,
        currency: balanceKey(toCurrency),
        amount: toAmount,
      });
      await this.audit.recordInTransaction(txn, {
        actorType: 'system',
        action: 'wallet.swap.completed',
        resourceType: 'wallet_transaction',
        resourceId: out.id,
        after: {
          userId,
          fromCurrency: out.currency,
          fromAmount: out.amount,
          toCurrency: balanceKey(toCurrency),
          toAmount,
          externalId,
          source,
        },
      });
      await this.events.emitInTransaction(txn, 'wallet.swap.completed', {
        userId,
        transactionId: out.id,
        fromCurrency: out.currency,
        fromAmount: out.amount,
        toCurrency: balanceKey(toCurrency),
        toAmount,
      });
      return { transactionId: out.id, status: 'completed', toAmount };
    });
  }

  private async reportFillAfterRefund(
    txn: DrizzleTx,
    out: WalletTransaction,
    { externalId, toAmount, source }: LateSwapFill,
  ): Promise<void> {
    const userId = await this.userIdForWallet(txn, out.walletId);
    const toCurrency = balanceKey(this.legMetadataOf(out).toCurrency);
    const amount = toAmount !== undefined && isPositiveMoney(toAmount) ? toAmount : null;
    logger.error(
      { transactionId: out.id, externalId, toAmount },
      'swap filled at the desk after its debit was refunded',
    );
    const isFirstReport = await recordReconciliationFindingInTransaction(
      txn,
      {
        runId: OUT_OF_CYCLE_RUN_ID,
        providerName: out.providerName ?? SWAP_DESK_PROVIDER_LABEL,
        kind: 'status_mismatch',
        currency: toCurrency,
        amount,
        transactionId: out.id,
        externalId: out.id,
        detail: `the desk filled swap_out ${out.id} as ${externalId} after its debit of ${out.amount} ${out.currency} was refunded; the player was not credited`,
      },
      this.audit,
    );
    if (!isFirstReport) {
      return;
    }
    await this.audit.recordInTransaction(txn, {
      actorType: 'system',
      action: 'wallet.swap.fill_after_refund',
      resourceType: 'wallet_transaction',
      resourceId: out.id,
      after: {
        userId,
        externalId,
        toCurrency,
        toAmount: toAmount ?? null,
        source,
      },
    });
  }

  private async refund(
    out: WalletTransaction,
    externalId?: SwapExecution['externalId'],
    source: SwapSettlementSource = 'desk',
  ): Promise<WalletTransaction['status']> {
    return this.drizzle.db.transaction(async (txn) => {
      const userId = await this.userIdForWallet(txn, out.walletId);
      const flipped = await txn
        .update(walletTransaction)
        .set({ status: 'failed', ...(externalId ? { providerRefId: externalId } : {}) })
        .where(and(eq(walletTransaction.id, out.id), eq(walletTransaction.status, 'processing')))
        .returning({ id: walletTransaction.id });
      if (flipped.length === 0) {
        return this.statusOf(txn, out.id);
      }
      await recordHoldRefund(txn, out);
      await this.audit.recordInTransaction(txn, {
        actorType: 'system',
        action: 'wallet.swap.refunded',
        resourceType: 'wallet_transaction',
        resourceId: out.id,
        after: {
          userId,
          currency: out.currency,
          amount: out.amount,
          externalId: externalId ?? null,
          source,
        },
      });
      return 'failed';
    });
  }

  private assertPair(fromCurrency: string, toCurrency: string): void {
    if (balanceKey(fromCurrency) === balanceKey(toCurrency)) {
      throw new SwapPairUnsupportedError(fromCurrency, toCurrency);
    }
    if (this.adapter.supportsPair && !this.adapter.supportsPair(fromCurrency, toCurrency)) {
      throw new SwapPairUnsupportedError(fromCurrency, toCurrency);
    }
  }

  private legMetadataOf(out: WalletTransaction) {
    const parsed = SwapLegMetadataSchema.safeParse(
      out.metadata ? (JSON.parse(out.metadata) as unknown) : null,
    );
    if (!parsed.success) {
      throw new Error(`wallet swap: transaction ${out.id} has no target currency recorded`);
    }
    return parsed.data;
  }

  private toResult(row: WalletTransaction): SwapResult {
    return { transactionId: row.id, status: row.status, toAmount: null };
  }

  private assertReplayMatches(
    existing: WalletTransaction,
    fromAmount: string,
    fromCurrency: string,
  ): void {
    if (
      existing.type !== 'swap_out' ||
      !moneyEquals(existing.amount, fromAmount) ||
      existing.currency !== balanceKey(fromCurrency)
    ) {
      throw new IdempotencyKeyReuseError();
    }
  }

  private async findByIdempotencyKey(
    txn: DrizzleTx,
    walletId: Wallet['id'],
    idempotencyKey: NonNullable<WalletTransaction['idempotencyKey']>,
  ): Promise<WalletTransaction | undefined> {
    const [row] = await this.findByIdempotencyKeyRows(txn, walletId, idempotencyKey);
    return row;
  }

  private findByIdempotencyKeyRows(
    txn: DrizzleTx,
    walletId: Wallet['id'],
    idempotencyKey: NonNullable<WalletTransaction['idempotencyKey']>,
  ) {
    return txn
      .select()
      .from(walletTransaction)
      .where(
        and(
          eq(walletTransaction.walletId, walletId),
          eq(walletTransaction.idempotencyKey, idempotencyKey),
        ),
      );
  }

  private async statusOf(
    txn: DrizzleTx,
    id: WalletTransaction['id'],
  ): Promise<WalletTransaction['status']> {
    const [row] = await txn
      .select({ status: walletTransaction.status })
      .from(walletTransaction)
      .where(eq(walletTransaction.id, id));
    if (!row) {
      throw new Error(`wallet swap: transaction ${id} is gone`);
    }
    return row.status;
  }

  private async ownerOf(walletId: Wallet['id']): Promise<User['id']> {
    const row = findOneOrThrow(
      await this.drizzle.db
        .select({ userId: wallet.userId })
        .from(wallet)
        .where(eq(wallet.id, walletId)),
      new WalletNotFoundError(walletId),
    );
    return row.userId;
  }

  private async userIdForWallet(txn: DrizzleTx, walletId: Wallet['id']): Promise<User['id']> {
    const [row] = await txn
      .select({ userId: wallet.userId })
      .from(wallet)
      .where(eq(wallet.id, walletId))
      .for('update');
    if (!row) {
      throw new WalletNotFoundError(walletId);
    }
    return row.userId;
  }

  private rateLimit(userId: User['id']) {
    return this.limiter
      ? assertRateLimit(
          this.limiter,
          makeRateLimitKey(RATE_LIMIT_KEYS.WALLET_MUTATION, userId),
          SWAP_RATE_LIMIT,
        )
      : Promise.resolve();
  }
}
