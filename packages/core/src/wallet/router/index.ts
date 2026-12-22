import { randomUUID } from 'node:crypto';
import { implement, ORPCError } from '@orpc/server';
import {
  createEventStreamGenerator,
  createLogger,
  getUserId,
  mapErrors,
  assertRateLimit,
  type AdminGuard,
  type OssContext,
} from '@openora/core/server';
import {
  MINUTE_MS,
  BonusFundsLockedError,
  BonusForfeitNotAcknowledgedError,
  DEFAULT_PAYMENT_PROVIDER,
  RATE_LIMIT_KEYS,
  RgLimitExceededError,
  PaymentRejectedError,
  SwapLimitExceededError,
  SwapRefusedError,
  TurnoverLockedError,
  OnRampRefusedError,
  DepositRefusedError,
  OnRampVendorUnavailableError,
  makeRateLimitKey,
  type AuditWritePort,
  type JobQueueAdapter,
  type PaymentProviderRegistry,
  type PaymentWebhookEvent,
  type QueueName,
  type RateLimiterAdapter,
  type RateLimitKey,
  type RealtimeTransport,
  type SwapWebhookEvent,
  type OnRampWebhookEvent,
  type User,
  type WithdrawalSecurity,
  LedgerProjectionStaleError,
} from '@openora/core/contracts';
import { walletContract, type WalletBalanceUpdate } from '../contract/index.js';
import { CUSTODY_SWEEP_QUEUE } from '../service/custody-sweep/custody-sweep-queue.js';
import {
  WalletNotFoundError,
  AddressBlockedError,
  InsufficientBalanceError,
  IdempotencyKeyReuseError,
  WalletAssetUnknownProviderError,
  AmbiguousNetworkError,
  UnsupportedNetworkError,
  PlayerNotFoundError,
  WalletReferenceRateUnavailableError,
  UnsupportedAmountCurrencyError,
} from '../service/shared/shared.errors.js';
import {
  WithdrawalNotFoundError,
  WithdrawalNotPendingError,
  KycRequiredError,
  WithdrawalLockedError,
  WithdrawalHeldError,
  WithdrawalPinRequiredError,
  WithdrawalPinIncorrectError,
  WithdrawalPinLockedError,
  DestinationAddressCoolingDownError,
  DestinationAddressRequiredError,
  WithdrawalDisabledError,
  BelowMinimumWithdrawalError,
  WithdrawalAmountNotAboveFeeError,
  WithdrawalPrecisionError,
} from '../service/withdrawal/withdrawal.errors.js';
import {
  DepositAddressUnsupportedError,
  DepositDisabledError,
  BelowMinimumDepositError,
  HeldDepositNotFoundError,
  DepositStillHeldError,
  DepositAlreadyOnLedgerError,
} from '../service/deposit/deposit.errors.js';
import {
  DestinationAddressNotWhitelistedError,
  WithdrawalAddressAlreadyExistsError,
  WithdrawalAddressLimitReachedError,
} from '../service/address-book/address-book.errors.js';
import { AutoWithdrawalConfigNotFoundError } from '../service/auto-approval/auto-approval.errors.js';
import {
  WalletAssetNotFoundError,
  WalletAssetAlreadyExistsError,
  WalletAssetUnsupportedError,
  WalletAssetInUseError,
  WalletAssetHasIssuedAddressesError,
  WalletAssetHasInFlightTransactionsError,
} from '../service/asset/asset.errors.js';
import {
  ManualAdjustmentNotFoundError,
  ManualAdjustmentNotPendingError,
  ManualAdjustmentRequesterMissingError,
  ManualAdjustmentSelfApprovalError,
} from '../service/adjustment/adjustment.errors.js';
import { creditDepositByAddress } from '../service/deposit-address/credit-deposit-by-address.js';
import { recordDepositStatus } from '../service/deposit-address/record-deposit-status.js';
import { reconcileWithdrawalStatus } from '../service/withdrawal-approval/reconcile-withdrawal-status.js';
import { getBalance, getBalances } from '../service/balance/get-balance.js';
import { getWithdrawalAvailability } from '../service/withdrawal/get-withdrawal-availability.js';
import { setActiveCurrency } from '../service/balance/set-active-currency.js';
import { deposit } from '../service/deposit/deposit.js';
import { withdraw } from '../service/withdrawal/withdraw.js';
import { manualAdjust } from '../service/adjustment/manual-adjust.js';
import { listPendingManualAdjustments } from '../service/adjustment/list-pending-manual-adjustments.js';
import { approveManualAdjustment } from '../service/adjustment/approve-manual-adjustment.js';
import { rejectManualAdjustment } from '../service/adjustment/reject-manual-adjustment.js';
import { getTransactions } from '../service/history/get-transactions.js';
import { listWithdrawals } from '../service/withdrawal-queue/list-withdrawals.js';
import { summarizeWithdrawals } from '../service/withdrawal-queue/summarize-withdrawals.js';
import { approveWithdrawal } from '../service/withdrawal-approval/approve-withdrawal.js';
import { rejectWithdrawal } from '../service/withdrawal-approval/reject-withdrawal.js';
import { getAutoWithdrawalRule } from '../service/auto-approval/get-auto-withdrawal-rule.js';
import { setAutoWithdrawalRule } from '../service/auto-approval/set-auto-withdrawal-rule.js';
import { deleteAutoWithdrawalRule } from '../service/auto-approval/delete-auto-withdrawal-rule.js';
import { setAutoWithdrawalConfig } from '../service/auto-approval/set-auto-withdrawal-config.js';
import { getAutoWithdrawalConfig } from '../service/auto-approval/get-auto-withdrawal-config.js';
import { listEnabledWalletAssets, listWalletAssets } from '../service/asset/list-wallet-assets.js';
import { createWalletAsset } from '../service/asset/create-wallet-asset.js';
import { updateWalletAsset } from '../service/asset/update-wallet-asset.js';
import { deleteWalletAsset } from '../service/asset/delete-wallet-asset.js';
import { listWithdrawalAddresses } from '../service/address-book/list-withdrawal-addresses.js';
import { createWithdrawalAddress } from '../service/address-book/create-withdrawal-address.js';
import { deleteWithdrawalAddress } from '../service/address-book/delete-withdrawal-address.js';
import { getOrCreateDepositAddress } from '../service/deposit-address/get-or-create-deposit-address.js';
import { type WalletDeps } from '../service/shared/deps.js';
import { SwapPairUnsupportedError, SwapUnavailableError } from '../service/swap/swap.errors.js';
import { quoteSwap } from '../service/swap/quote-swap.js';
import { swapCurrency } from '../service/swap/swap-currency.js';
import { reconcileSwapStatus } from '../service/swap/reconcile-swap-status.js';
import { type SwapDeps } from '../service/swap/deps.js';
import {
  OnRampGeoBlockedError,
  OnRampOrderNotFoundError,
  OnRampRestrictedError,
  OnRampUnavailableError,
} from '../service/on-ramp/on-ramp.errors.js';
import { getOnRampOptions } from '../service/on-ramp/get-on-ramp-options.js';
import { quoteOnRamp } from '../service/on-ramp/quote-on-ramp.js';
import { checkoutOnRamp } from '../service/on-ramp/checkout-on-ramp.js';
import { getOnRampOrder } from '../service/on-ramp/get-on-ramp-order.js';
import { recordOnRampWebhook } from '../service/on-ramp/record-on-ramp-webhook.js';
import { type OnRampDeps } from '../service/on-ramp/deps.js';
import {
  ReconciliationFindingNotFoundError,
  ReconciliationCreditTransactionNotFoundError,
  ReconciliationCreditMismatchError,
  ReconciliationOutcomeNotAllowedError,
  ReconciliationRefundAmountError,
  ReconciliationAttributionError,
  DepositAlreadyRefundedError,
} from '../service/reconciliation/reconciliation.errors.js';
import { LEDGER_INVARIANT_QUEUE } from '../service/ledger-invariant/run-ledger-invariant-check.js';
import { listFindings } from '../service/reconciliation/list-findings.js';
import { isLedgerFinding } from '../service/reconciliation/assert-outcome-allowed.js';
import { resolveFinding } from '../service/reconciliation/resolve-finding.js';
import { type ReconciliationDeps } from '../service/reconciliation/deps.js';
import { turnoverSummary, turnoverSummaryForAdmin } from '../service/turnover/turnover-summary.js';
import {
  listTurnoverEntries,
  listTurnoverEntriesForAdmin,
} from '../service/turnover/list-turnover-entries.js';
import { clearTurnover } from '../service/turnover/clear-turnover.js';
import {
  getTurnoverConfig,
  updateTurnoverConfig,
} from '../service/turnover/get-turnover-config.js';
import { type WalletTurnoverDeps } from '../service/turnover/deps.js';

const WALLET_WEBHOOK_RATE_LIMIT = { limit: 120, windowMs: MINUTE_MS };

async function dispatchWebhook(
  wallet: WalletDeps,
  paymentProviders: PaymentProviderRegistry,
  providerName: string,
  rawBody: string | undefined,
  headers: Record<string, string | string[] | undefined>,
): Promise<{ ok: true }> {
  const provider = paymentProviders.get(providerName);
  if (
    rawBody === undefined ||
    !provider ||
    !(await provider.webhookVerifier.verify(rawBody, headers))
  ) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Invalid payment webhook signature' });
  }
  const event: PaymentWebhookEvent | null | undefined = provider.adapter.parseWebhook?.(
    rawBody,
    headers,
  );
  if (event) {
    if (event.kind === 'deposit') {
      await creditDepositByAddress(wallet, event, providerName);
    } else if (event.kind === 'deposit_status') {
      await recordDepositStatus(wallet, event);
    } else {
      await reconcileWithdrawalStatus(wallet, event, providerName);
    }
  }
  return { ok: true as const };
}

export function walletBalanceChannel(userId: User['id']): string {
  return `wallet:balance:${userId}`;
}

function createWalletBalanceStream(
  realtime: RealtimeTransport,
  userId: User['id'],
  signal: AbortSignal | undefined,
): AsyncGenerator<WalletBalanceUpdate> {
  return createEventStreamGenerator(
    (push) => realtime.subscribe<WalletBalanceUpdate>(walletBalanceChannel(userId), push),
    { signal },
  );
}

const logger = createLogger('wallet-router');

export type WalletRouterDeps = {
  wallet: WalletDeps;
  adminGuard: AdminGuard;
  audit: AuditWritePort;
  withdrawalSecurity: WithdrawalSecurity;
  paymentProviders: PaymentProviderRegistry;
  reconciliation: ReconciliationDeps;
  jobQueue: JobQueueAdapter;
  reconciliationQueue: QueueName;
  realtime: RealtimeTransport;
  turnover: WalletTurnoverDeps;
  limiter?: RateLimiterAdapter<RateLimitKey>;
  swap?: SwapDeps;
  swapWebhook?: SwapWebhookPort;
  onRamp?: OnRampDeps;
  onRampWebhook?: OnRampWebhookPort;
};

type OnRampWebhookPort = {
  verify(
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
  ): boolean | Promise<boolean>;
  parse(
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
  ): OnRampWebhookEvent | null;
};

type SwapWebhookPort = {
  verify(
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
  ): boolean | Promise<boolean>;
  parse(
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
  ): SwapWebhookEvent | null;
};

export function createWalletRouter({
  wallet,
  adminGuard,
  audit,
  withdrawalSecurity,
  paymentProviders,
  reconciliation,
  jobQueue,
  reconciliationQueue,
  realtime,
  turnover,
  limiter,
  swap,
  swapWebhook,
  onRamp,
  onRampWebhook,
}: WalletRouterDeps) {
  const os = implement(walletContract).$context<OssContext>();

  const throttleWebhook = (context: OssContext) =>
    assertRateLimit(
      limiter,
      makeRateLimitKey(RATE_LIMIT_KEYS.WALLET_WEBHOOK, context.clientMeta.ip ?? 'unknown'),
      WALLET_WEBHOOK_RATE_LIMIT,
    );

  const requireSwap = (): SwapDeps => {
    if (!swap) {
      throw new SwapUnavailableError();
    }
    return swap;
  };

  const requireOnRamp = (): OnRampDeps => {
    if (!onRamp) {
      throw new OnRampUnavailableError();
    }
    return onRamp;
  };

  const onRampRefusals = {
    FORBIDDEN: [
      OnRampRestrictedError,
      OnRampGeoBlockedError,
      DepositRefusedError,
      AddressBlockedError,
    ],
    CONFLICT: [
      OnRampUnavailableError,
      OnRampVendorUnavailableError,
      RgLimitExceededError,
      DepositAddressUnsupportedError,
      IdempotencyKeyReuseError,
    ],
    SERVICE_UNAVAILABLE: WalletReferenceRateUnavailableError,
    BAD_REQUEST: [OnRampRefusedError, UnsupportedNetworkError, DepositDisabledError],
  };

  return os.router({
    getBalance: os.getBalance.handler(({ context }) => getBalance(wallet, getUserId(context))),

    getBalances: os.getBalances.handler(({ context }) => getBalances(wallet, getUserId(context))),

    getWithdrawalAvailability: os.getWithdrawalAvailability.handler(({ context }) =>
      getWithdrawalAvailability(wallet, getUserId(context)),
    ),

    streamBalance: os.streamBalance.handler(({ signal, context }) => {
      return createWalletBalanceStream(realtime, getUserId(context), signal);
    }),

    setActiveCurrency: os.setActiveCurrency.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: WalletNotFoundError }, () =>
        setActiveCurrency(wallet, getUserId(context), input.currency),
      ),
    ),

    deposit: os.deposit.handler(({ input, context }) =>
      mapErrors(
        {
          BAD_REQUEST: [UnsupportedNetworkError, BelowMinimumDepositError, DepositDisabledError],
          CONFLICT: [IdempotencyKeyReuseError, RgLimitExceededError],
          FORBIDDEN: DepositRefusedError,
          SERVICE_UNAVAILABLE: [WalletReferenceRateUnavailableError, LedgerProjectionStaleError],
        },
        () =>
          deposit(wallet, {
            userId: getUserId(context),
            amount: input.amount,
            currency: input.currency,
            provider: input.provider,
            idempotencyKey: input.idempotencyKey,
          }),
      ),
    ),

    withdraw: os.withdraw.handler(({ input, context }) => {
      return mapErrors(
        {
          NOT_FOUND: WalletNotFoundError,
          BAD_REQUEST: [
            InsufficientBalanceError,
            AmbiguousNetworkError,
            UnsupportedNetworkError,
            BelowMinimumWithdrawalError,
            WithdrawalAmountNotAboveFeeError,
            WithdrawalPrecisionError,
          ],
          CONFLICT: [
            WithdrawalLockedError,
            WithdrawalHeldError,
            KycRequiredError,
            IdempotencyKeyReuseError,
            DestinationAddressRequiredError,
            DestinationAddressNotWhitelistedError,
            DestinationAddressCoolingDownError,
            WithdrawalPinRequiredError,
            WithdrawalPinIncorrectError,
            WithdrawalPinLockedError,
            WithdrawalDisabledError,
            BonusFundsLockedError,
            BonusForfeitNotAcknowledgedError,
            TurnoverLockedError,
          ],
          FORBIDDEN: AddressBlockedError,
          SERVICE_UNAVAILABLE: WalletReferenceRateUnavailableError,
        },
        () =>
          withdraw(wallet, {
            userId: getUserId(context),
            amount: input.amount,
            currency: input.currency,
            network: input.network,
            idempotencyKey: input.idempotencyKey,
            destinationAddress: input.destinationAddress,
            destinationTag: input.destinationTag,
            withdrawalPin: input.withdrawalPin,
            acknowledgedBonusGrantIds: input.acknowledgedBonusGrantIds,
            ...context.clientMeta,
          }),
      );
    }),

    manualAdjustment: os.manualAdjustment.handler(async ({ input, context }) => {
      const {
        userId: adminId,
        ip,
        userAgent,
      } = await adminGuard.assertSuperAdmin(context, {
        resource: 'wallet',
        action: 'manualAdjustment',
      });
      return mapErrors(
        {
          NOT_FOUND: PlayerNotFoundError,
          BAD_REQUEST: InsufficientBalanceError,
          CONFLICT: IdempotencyKeyReuseError,
          SERVICE_UNAVAILABLE: WalletReferenceRateUnavailableError,
        },
        () => manualAdjust(wallet, { ...input, adminId, ip, userAgent }),
      );
    }),

    manualAdjustments: {
      listPending: os.manualAdjustments.listPending.handler(async ({ input, context }) => {
        await adminGuard.assertSuperAdmin(context, {
          resource: 'wallet',
          action: 'listManualAdjustments',
        });
        return listPendingManualAdjustments(wallet, input);
      }),

      approve: os.manualAdjustments.approve.handler(async ({ input, context }) => {
        const {
          userId: adminId,
          ip,
          userAgent,
        } = await adminGuard.assertSuperAdmin(context, {
          resource: 'wallet',
          action: 'approveManualAdjustment',
        });
        return mapErrors(
          {
            NOT_FOUND: [ManualAdjustmentNotFoundError, PlayerNotFoundError],
            BAD_REQUEST: InsufficientBalanceError,
            CONFLICT: [
              ManualAdjustmentNotPendingError,
              ManualAdjustmentSelfApprovalError,
              ManualAdjustmentRequesterMissingError,
            ],
          },
          () =>
            approveManualAdjustment(wallet, {
              adminId,
              transactionId: input.transactionId,
              ip,
              userAgent,
            }),
        );
      }),

      reject: os.manualAdjustments.reject.handler(async ({ input, context }) => {
        const {
          userId: adminId,
          ip,
          userAgent,
        } = await adminGuard.assertSuperAdmin(context, {
          resource: 'wallet',
          action: 'rejectManualAdjustment',
        });
        return mapErrors(
          {
            NOT_FOUND: ManualAdjustmentNotFoundError,
            CONFLICT: [ManualAdjustmentNotPendingError, ManualAdjustmentRequesterMissingError],
          },
          () =>
            rejectManualAdjustment(wallet, {
              adminId,
              transactionId: input.transactionId,
              reason: input.reason,
              ip,
              userAgent,
            }),
        );
      }),
    },

    listTransactions: os.listTransactions.handler(({ context, input }) =>
      mapErrors({ BAD_REQUEST: UnsupportedAmountCurrencyError }, () =>
        getTransactions(wallet, { ...input, userId: getUserId(context), includeGrants: true }),
      ),
    ),

    listPlayerTransactions: os.listPlayerTransactions.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'transaction', 'view');
      return mapErrors({ BAD_REQUEST: UnsupportedAmountCurrencyError }, () =>
        getTransactions(wallet, { ...input, includeInternal: true }),
      );
    }),

    withdrawals: {
      list: os.withdrawals.list.handler(async ({ input, context }) => {
        await adminGuard.assert(context, 'withdrawal', 'view');
        return listWithdrawals(wallet, input);
      }),

      summary: os.withdrawals.summary.handler(async ({ input, context }) => {
        await adminGuard.assert(context, 'withdrawal', 'view');
        return summarizeWithdrawals(wallet, input);
      }),

      approve: os.withdrawals.approve.handler(async ({ input, context }) => {
        const {
          userId: adminId,
          ip,
          userAgent,
        } = await adminGuard.assert(context, 'withdrawal', 'approve');
        return mapErrors(
          {
            NOT_FOUND: WithdrawalNotFoundError,
            CONFLICT: [
              WithdrawalNotPendingError,
              WithdrawalLockedError,
              WithdrawalHeldError,
              WithdrawalPinLockedError,
              KycRequiredError,
              PaymentRejectedError,
            ],
          },
          () => approveWithdrawal(wallet, adminId, input.withdrawalId, { ip, userAgent }),
        );
      }),

      reject: os.withdrawals.reject.handler(async ({ input, context }) => {
        const {
          userId: adminId,
          ip,
          userAgent,
        } = await adminGuard.assert(context, 'withdrawal', 'reject');
        return mapErrors(
          { NOT_FOUND: WithdrawalNotFoundError, CONFLICT: WithdrawalNotPendingError },
          () =>
            rejectWithdrawal(wallet, {
              adminId,
              withdrawalId: input.withdrawalId,
              reason: input.reason,
              meta: { ip, userAgent },
            }),
        );
      }),
    },

    autoWithdrawalRules: {
      set: os.autoWithdrawalRules.set.handler(async ({ input, context }) => {
        const {
          userId: adminId,
          ip,
          userAgent,
        } = await adminGuard.assert(context, 'withdrawal', 'auto-rule');
        const before = await getAutoWithdrawalRule(wallet, input.userId);
        const rule = await setAutoWithdrawalRule(wallet, {
          userId: input.userId,
          threshold: input.threshold,
          reason: input.reason,
          createdBy: adminId,
        });
        await audit.record({
          actorId: adminId,
          actorType: 'admin',
          action: 'wallet.auto_withdrawal_rule.set',
          resourceType: 'auto_withdrawal_rule',
          resourceId: input.userId,
          before: before ? { threshold: before.threshold, reason: before.reason } : null,
          after: { threshold: rule.threshold, reason: rule.reason },
          ip,
          userAgent,
        });
        return rule;
      }),

      get: os.autoWithdrawalRules.get.handler(async ({ input, context }) => {
        await adminGuard.assert(context, 'withdrawal', 'auto-rule');
        return getAutoWithdrawalRule(wallet, input.userId);
      }),

      delete: os.autoWithdrawalRules.delete.handler(async ({ input, context }) => {
        const {
          userId: adminId,
          ip,
          userAgent,
        } = await adminGuard.assert(context, 'withdrawal', 'auto-rule');
        const before = await getAutoWithdrawalRule(wallet, input.userId);
        const deleted = await deleteAutoWithdrawalRule(wallet, input.userId);
        if (deleted) {
          await audit.record({
            actorId: adminId,
            actorType: 'admin',
            action: 'wallet.auto_withdrawal_rule.deleted',
            resourceType: 'auto_withdrawal_rule',
            resourceId: input.userId,
            before: before ? { threshold: before.threshold, reason: before.reason } : null,
            after: null,
            ip,
            userAgent,
          });
        }
        return deleted;
      }),
    },

    autoWithdrawalConfig: {
      set: os.autoWithdrawalConfig.set.handler(async ({ input, context }) => {
        const {
          userId: adminId,
          ip,
          userAgent,
        } = await adminGuard.assert(context, 'auto-withdrawal-config', 'update');
        return setAutoWithdrawalConfig(wallet, adminId, input, { ip, userAgent });
      }),

      get: os.autoWithdrawalConfig.get.handler(async ({ context }) => {
        await adminGuard.assert(context, 'auto-withdrawal-config', 'view');
        return mapErrors({ NOT_FOUND: AutoWithdrawalConfigNotFoundError }, () =>
          getAutoWithdrawalConfig(wallet),
        );
      }),
    },

    turnover: {
      get: os.turnover.get.handler(({ context }) => turnoverSummary(turnover, getUserId(context))),

      entries: os.turnover.entries.handler(({ input, context }) =>
        listTurnoverEntries(turnover, getUserId(context), input),
      ),
    },

    admin: {
      turnover: {
        get: os.admin.turnover.get.handler(async ({ input, context }) => {
          await adminGuard.assert(context, 'turnover', 'view');
          return turnoverSummaryForAdmin(turnover, input.userId);
        }),

        entries: os.admin.turnover.entries.handler(async ({ input, context }) => {
          await adminGuard.assert(context, 'turnover', 'view');
          const { userId, ...page } = input;
          return listTurnoverEntriesForAdmin(turnover, userId, page);
        }),

        clear: os.admin.turnover.clear.handler(async ({ input, context }) => {
          const {
            userId: adminId,
            ip,
            userAgent,
          } = await adminGuard.assert(context, 'turnover', 'clear');
          return clearTurnover(turnover, adminId, input, { ip, userAgent });
        }),
      },

      turnoverConfig: {
        get: os.admin.turnoverConfig.get.handler(async ({ context }) => {
          await adminGuard.assert(context, 'turnover-config', 'view');
          return getTurnoverConfig(turnover);
        }),

        update: os.admin.turnoverConfig.update.handler(async ({ input, context }) => {
          const {
            userId: adminId,
            ip,
            userAgent,
          } = await adminGuard.assert(context, 'turnover-config', 'update');
          return updateTurnoverConfig(turnover, adminId, input, { ip, userAgent });
        }),
      },
    },

    listAssets: os.listAssets.handler(() => listEnabledWalletAssets(wallet)),

    assets: {
      list: os.assets.list.handler(async ({ context }) => {
        await adminGuard.assert(context, 'wallet-asset', 'view');
        return listWalletAssets(wallet);
      }),

      create: os.assets.create.handler(async ({ input, context }) => {
        const {
          userId: adminId,
          ip,
          userAgent,
        } = await adminGuard.assert(context, 'wallet-asset', 'create');
        return mapErrors(
          {
            CONFLICT: [
              WalletAssetAlreadyExistsError,
              WalletAssetUnsupportedError,
              WalletAssetUnknownProviderError,
            ],
          },
          () => createWalletAsset(wallet, adminId, input, { ip, userAgent }),
        );
      }),

      update: os.assets.update.handler(async ({ input, context }) => {
        const {
          userId: adminId,
          ip,
          userAgent,
        } = await adminGuard.assert(context, 'wallet-asset', 'update');
        return mapErrors(
          {
            NOT_FOUND: WalletAssetNotFoundError,
            CONFLICT: WalletAssetUnsupportedError,
          },
          () => updateWalletAsset(wallet, adminId, input, { ip, userAgent }),
        );
      }),

      delete: os.assets.delete.handler(async ({ input, context }) => {
        const {
          userId: adminId,
          ip,
          userAgent,
        } = await adminGuard.assert(context, 'wallet-asset', 'delete');
        return mapErrors(
          {
            CONFLICT: [
              WalletAssetInUseError,
              WalletAssetHasIssuedAddressesError,
              WalletAssetHasInFlightTransactionsError,
            ],
          },
          () =>
            deleteWalletAsset(wallet, {
              adminId,
              currency: input.currency,
              network: input.network,
              meta: { ip, userAgent },
            }),
        );
      }),
    },

    withdrawalAddresses: {
      list: os.withdrawalAddresses.list.handler(({ input, context }) =>
        listWithdrawalAddresses(wallet, getUserId(context), input.currency),
      ),

      create: os.withdrawalAddresses.create.handler(async ({ input, context }) => {
        const userId = getUserId(context);
        const { currentPassword, totpCode, ...address } = input;
        await withdrawalSecurity.assertReauthentication({
          userId,
          headers: context.request.headers,
          currentPassword,
          totpCode,
          meta: context.clientMeta,
        });
        return mapErrors(
          {
            CONFLICT: [WithdrawalAddressAlreadyExistsError, WithdrawalAddressLimitReachedError],
          },
          () => createWithdrawalAddress(wallet, userId, address, context.clientMeta),
        );
      }),

      delete: os.withdrawalAddresses.delete.handler(({ input, context }) =>
        deleteWithdrawalAddress(wallet, getUserId(context), input.id, context.clientMeta),
      ),
    },

    deposits: {
      getAddress: os.deposits.getAddress.handler(({ input, context }) =>
        mapErrors(
          {
            BAD_REQUEST: [UnsupportedNetworkError, DepositDisabledError],
            CONFLICT: DepositAddressUnsupportedError,
            FORBIDDEN: [DepositRefusedError, AddressBlockedError],
          },
          () =>
            getOrCreateDepositAddress(wallet, {
              userId: getUserId(context),
              currency: input.currency,
              network: input.network,
              meta: context.clientMeta,
            }),
        ),
      ),
    },

    swap: {
      quote: os.swap.quote.handler(({ input, context }) =>
        mapErrors(
          {
            CONFLICT: [SwapUnavailableError, SwapPairUnsupportedError, SwapRefusedError],
            BAD_REQUEST: SwapLimitExceededError,
          },
          () => quoteSwap(requireSwap(), { userId: getUserId(context), ...input }),
        ),
      ),

      execute: os.swap.execute.handler(({ input, context }) =>
        mapErrors(
          {
            NOT_FOUND: WalletNotFoundError,
            CONFLICT: [
              SwapUnavailableError,
              SwapPairUnsupportedError,
              IdempotencyKeyReuseError,
              SwapRefusedError,
              BonusFundsLockedError,
            ],
            BAD_REQUEST: [InsufficientBalanceError, SwapLimitExceededError],
          },
          () => swapCurrency(requireSwap(), { userId: getUserId(context), ...input }),
        ),
      ),

      webhook: os.swap.webhook.handler(async ({ context }) => {
        await throttleWebhook(context);
        const rawBody = context.rawBody;
        if (
          !swap ||
          !swapWebhook ||
          rawBody === undefined ||
          !(await swapWebhook.verify(rawBody, context.request.headers))
        ) {
          throw new ORPCError('UNAUTHORIZED', { message: 'Invalid swap webhook signature' });
        }
        const event = swapWebhook.parse(rawBody, context.request.headers);
        if (event) {
          await reconcileSwapStatus(swap, event);
        }
        return { ok: true as const };
      }),
    },

    onRamp: {
      options: os.onRamp.options.handler(({ context }) =>
        mapErrors(onRampRefusals, () =>
          getOnRampOptions(requireOnRamp(), getUserId(context), context.clientMeta),
        ),
      ),

      quote: os.onRamp.quote.handler(({ input, context }) =>
        mapErrors(onRampRefusals, () =>
          quoteOnRamp(requireOnRamp(), {
            userId: getUserId(context),
            meta: context.clientMeta,
            ...input,
          }),
        ),
      ),

      checkout: os.onRamp.checkout.handler(({ input, context }) =>
        mapErrors(onRampRefusals, () =>
          checkoutOnRamp(requireOnRamp(), {
            userId: getUserId(context),
            meta: context.clientMeta,
            fiatCurrency: input.fiatCurrency,
            fiatAmount: input.fiatAmount,
            currency: input.currency,
            network: input.network,
            idempotencyKey: input.idempotencyKey,
          }),
        ),
      ),

      order: os.onRamp.order.handler(({ input, context }) =>
        mapErrors({ NOT_FOUND: OnRampOrderNotFoundError, CONFLICT: OnRampUnavailableError }, () =>
          getOnRampOrder(requireOnRamp(), getUserId(context), input.purchaseId),
        ),
      ),

      webhook: os.onRamp.webhook.handler(async ({ context }) => {
        await throttleWebhook(context);
        const rawBody = context.rawBody;
        const verified =
          onRampWebhook !== undefined &&
          rawBody !== undefined &&
          (await Promise.resolve()
            .then(() => onRampWebhook.verify(rawBody, context.request.headers))
            .catch((err: unknown) => {
              logger.warn({ err }, 'on-ramp webhook verifier threw - rejected');
              return false;
            }));
        if (!onRamp || !onRampWebhook || !verified) {
          throw new ORPCError('UNAUTHORIZED', { message: 'Invalid on-ramp webhook signature' });
        }
        const event = onRampWebhook.parse(rawBody, context.request.headers);
        if (event) {
          await recordOnRampWebhook(onRamp, event);
        }
        return { ok: true as const };
      }),
    },

    webhook: os.webhook.handler(async ({ context }) => {
      await throttleWebhook(context);
      return dispatchWebhook(
        wallet,
        paymentProviders,
        DEFAULT_PAYMENT_PROVIDER,
        context.rawBody,
        context.request.headers,
      );
    }),

    webhookForProvider: os.webhookForProvider.handler(async ({ input, context }) => {
      await throttleWebhook(context);
      return dispatchWebhook(
        wallet,
        paymentProviders,
        input.provider,
        context.rawBody,
        context.request.headers,
      );
    }),

    custody: {
      sweep: {
        run: os.custody.sweep.run.handler(async ({ context }) => {
          await adminGuard.assert(context, 'wallet-custody', 'run');
          const runId = randomUUID();
          await jobQueue.enqueue(CUSTODY_SWEEP_QUEUE, { runId });
          return { runId };
        }),
      },
    },

    reconciliation: {
      list: os.reconciliation.list.handler(async ({ input, context }) => {
        await adminGuard.assert(context, 'wallet-reconciliation', 'view');
        return listFindings(reconciliation, input);
      }),

      resolve: os.reconciliation.resolve.handler(async ({ input, context }) => {
        const {
          userId: adminId,
          ip,
          userAgent,
        } = await adminGuard.assert(context, 'wallet-reconciliation', 'resolve');
        const { outcome } = input.resolution;
        if (
          outcome === 'credited' ||
          outcome === 'released' ||
          outcome === 'rebaselined' ||
          (outcome === 'dismissed' && (await isLedgerFinding(reconciliation, input.id)))
        ) {
          await adminGuard.assertSuperAdmin(context);
        }
        return mapErrors(
          {
            NOT_FOUND: [
              ReconciliationFindingNotFoundError,
              ReconciliationCreditTransactionNotFoundError,
              PlayerNotFoundError,
            ],
            CONFLICT: [
              ReconciliationCreditMismatchError,
              ReconciliationOutcomeNotAllowedError,
              ReconciliationRefundAmountError,
              ReconciliationAttributionError,
              HeldDepositNotFoundError,
              DepositStillHeldError,
              DepositAlreadyOnLedgerError,
              DepositAlreadyRefundedError,
            ],
          },
          () => resolveFinding(reconciliation, { ...input, adminId, meta: { ip, userAgent } }),
        );
      }),

      run: os.reconciliation.run.handler(async ({ context }) => {
        await adminGuard.assert(context, 'wallet-reconciliation', 'run');
        const runId = randomUUID();
        await jobQueue.enqueue(reconciliationQueue, { runId });
        return { runId };
      }),

      ledgerInvariant: os.reconciliation.ledgerInvariant.handler(async ({ input, context }) => {
        const { userId: adminId } = await adminGuard.assert(
          context,
          'wallet-reconciliation',
          'run',
        );
        const runId = randomUUID();
        if (input.backfillBaselines) {
          const { ip, userAgent } = await adminGuard.assertSuperAdmin(context, {
            resource: 'wallet-reconciliation',
            action: 'ledgerInvariant',
          });
          await audit.record({
            actorId: adminId,
            actorType: 'admin',
            action: 'wallet.ledger_invariant_run.requested',
            resourceType: 'wallet_job_run',
            resourceId: runId,
            after: { runId, backfillBaselines: true },
            ip,
            userAgent,
          });
        }
        await jobQueue.enqueue(LEDGER_INVARIANT_QUEUE, {
          runId,
          backfillBaselines: input.backfillBaselines,
        });
        return { runId };
      }),
    },
  });
}
