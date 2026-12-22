import { DRIZZLE, optionalPort } from '@openora/core/server';
import {
  EXCHANGE_RATE_READER,
  IDENTITY_READER,
  McpToolError,
  PLATFORM_CONFIG,
  PLAYER_SEGMENT_READER,
  resolveExchangeRatePivot,
  runActorAdminId,
  userIdOfPlayer,
} from '@openora/core/contracts';
import {
  holdWithdrawalAction,
  playersDepositCompareTool,
  transactionsFindTool,
  walletActivityTool,
  withdrawalsQueueTool,
} from '../contract/index.js';
import {
  WithdrawalNotFoundError,
  WithdrawalNotPendingError,
} from '../service/withdrawal/withdrawal.errors.js';
import { getActivity } from '../service/balance/get-activity.js';
import {
  findTransactions,
  type TransactionsFindDeps,
} from '../service/history/find-transactions.js';
import {
  SegmentTooLargeError,
  compareDeposits,
  type DepositCompareDeps,
} from '../service/reporting/compare-deposits.js';
import { getPlayerWithdrawalStatus } from '../service/withdrawal/get-player-withdrawal-status.js';
import { holdWithdrawal } from '../service/withdrawal-approval/hold-withdrawal.js';
import { withdrawalQueueOverview } from '../service/withdrawal-queue/withdrawal-queue-overview.js';
import { type WalletPluginContext } from './shared.js';
import { walletLogger } from '../service/shared/deps.js';
import { type WalletServices } from './services.js';

function depositCompareRefusal(err: unknown): never {
  if (err instanceof SegmentTooLargeError) {
    throw new McpToolError('segment_too_large');
  }
  throw err;
}

function holdRefusalCode(err: unknown) {
  if (err instanceof WithdrawalNotFoundError) {
    return 'withdrawal_not_found';
  }
  if (err instanceof WithdrawalNotPendingError) {
    return 'withdrawal_not_pending';
  }
  throw err;
}
export function wireWalletAgentTools(ctx: WalletPluginContext, services: WalletServices) {
  wireWalletTools(ctx, services);
  wireDepositCompareTool(ctx);
  wireHoldWithdrawalAction(ctx, services);
}

function wireWalletTools(ctx: WalletPluginContext, services: WalletServices) {
  ctx.mcp.tool(walletActivityTool, (c) => {
    const identity = c.get(IDENTITY_READER);
    if (!identity.getUserIdByPlayerId) {
      walletLogger.warn(
        'the bound IDENTITY_READER has no getUserIdByPlayerId - wallet.activity and hold_withdrawal will answer internal_error',
      );
    }
    const wallet = services.wallet.of(c);
    return async ({ playerId, windowDays }) => {
      const userId = await userIdOfPlayer(identity, playerId);
      if (!userId) {
        throw new McpToolError('player_not_found');
      }
      return { playerId, ...(await getActivity(wallet, { userId, windowDays })) };
    };
  });

  ctx.mcp.tool(withdrawalsQueueTool, (c) => {
    const wallet = services.wallet.of(c);
    return (input) => withdrawalQueueOverview(wallet, input);
  });

  ctx.mcp.tool(transactionsFindTool, (c) => {
    const transactions = {
      drizzle: c.get(DRIZZLE),
      identity: c.get(IDENTITY_READER),
    } satisfies TransactionsFindDeps;
    return (input) => findTransactions(transactions, input);
  });
}

function wireDepositCompareTool(ctx: WalletPluginContext) {
  ctx.mcp.tool(playersDepositCompareTool, (c) => {
    const identity = c.get(IDENTITY_READER);
    if (!identity.getUserIdsByPlayerIds) {
      walletLogger.warn(
        'the bound IDENTITY_READER has no getUserIdsByPlayerIds - players.deposit_compare will answer internal_error',
      );
    }
    if (!c.has(PLAYER_SEGMENT_READER)) {
      walletLogger.warn(
        'no PLAYER_SEGMENT_READER is bound (the tag module binds it) - players.deposit_compare will answer internal_error',
      );
      return async () => {
        throw new Error('players.deposit_compare needs a bound PLAYER_SEGMENT_READER');
      };
    }
    const deposits = {
      drizzle: c.get(DRIZZLE),
      segments: c.get(PLAYER_SEGMENT_READER),
      identity,
      rates: optionalPort(c, EXCHANGE_RATE_READER),
      pivotCurrency: resolveExchangeRatePivot(
        c.has(PLATFORM_CONFIG) ? c.get(PLATFORM_CONFIG).exchangeRate : undefined,
      ),
    } satisfies DepositCompareDeps;
    return (input) => compareDeposits(deposits, input).catch(depositCompareRefusal);
  });
}

function wireHoldWithdrawalAction(ctx: WalletPluginContext, services: WalletServices) {
  ctx.actions.register(holdWithdrawalAction, (c) => {
    const identity = c.get(IDENTITY_READER);
    const wallet = services.wallet.of(c);
    return {
      precondition: async ({ playerId, withdrawalId }) => {
        const userId = await userIdOfPlayer(identity, playerId);
        if (!userId) {
          return { ok: false, code: 'player_not_found' };
        }
        const status = await getPlayerWithdrawalStatus(wallet, { userId, withdrawalId });
        if (status === null) {
          return { ok: false, code: 'withdrawal_not_found' };
        }
        if (status !== 'pending') {
          return { ok: false, code: 'withdrawal_not_pending' };
        }
        return { ok: true };
      },
      execute: async ({ playerId, withdrawalId, reason }, proposalId, actor) => {
        const userId = await userIdOfPlayer(identity, playerId);
        if (!userId) {
          throw new McpToolError('player_not_found');
        }
        const { changed } = await holdWithdrawal(wallet, {
          adminId: runActorAdminId(actor),
          userId,
          withdrawalId,
          reason,
          proposalId,
        }).catch((err: unknown) => {
          throw new McpToolError(holdRefusalCode(err));
        });
        return { outcome: changed ? 'applied' : 'already_applied' };
      },
    };
  });
}
