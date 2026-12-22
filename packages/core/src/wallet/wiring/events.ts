import { onValidEvent } from '@openora/core/server';
import { domainEventSchemas, type DomainEventPayload } from '@openora/core/contracts';
import { type WalletBalanceChangeReason } from '../contract/index.js';
import { walletBalanceChannel } from '../router/index.js';
import { autoApproveScreenedWithdrawal } from '../service/auto-approval/auto-approve-screened-withdrawal.js';
import { type WalletPluginContext } from './shared.js';
import { walletLogger } from '../service/shared/deps.js';
import { type WalletServices } from './services.js';

type BalanceTopic =
  | 'wallet.deposit.completed'
  | 'wallet.withdrawal.requested'
  | 'wallet.withdrawal.failed'
  | 'wallet.withdrawal.rejected'
  | 'wallet.manual_adjustment.created'
  | 'wallet.balance.changed';

type BalanceChange = {
  userId: string;
  currency: string;
  reason: WalletBalanceChangeReason;
  eventId: string;
};

function createBalancePublisher({ realtime }: WalletServices) {
  return ({ userId, currency, reason, eventId }: BalanceChange) =>
    realtime.get()?.publish(walletBalanceChannel(userId), { eventId, currency, reason });
}

export function wireWalletEvents(ctx: WalletPluginContext, services: WalletServices) {
  const publishBalanceChanged = createBalancePublisher(services);
  const publishOn = (topic: BalanceTopic, reason: WalletBalanceChangeReason) =>
    onValidEvent(ctx.events, topic, (payload: DomainEventPayload<BalanceTopic>, envelope) => {
      if (!envelope) {
        return;
      }
      const { userId, currency } = payload;
      return publishBalanceChanged({ userId, currency, reason, eventId: envelope.eventId });
    });

  publishOn('wallet.deposit.completed', 'deposit');
  publishOn('wallet.withdrawal.requested', 'withdrawal');
  wireScreenedWithdrawal(ctx, services);
  publishOn('wallet.withdrawal.failed', 'withdrawal');
  publishOn('wallet.withdrawal.rejected', 'withdrawal');
  wireSwapCompleted(ctx, publishBalanceChanged);
  publishOn('wallet.manual_adjustment.created', 'adjustment');
  wireProjections(ctx, services);
  publishOn('wallet.balance.changed', 'gameplay');
}

function wireScreenedWithdrawal(ctx: WalletPluginContext, services: WalletServices) {
  ctx.events.on('tag.withdrawal.screened', async (payload) => {
    const parsed = domainEventSchemas['tag.withdrawal.screened'].safeParse(payload);
    if (!parsed.success) {
      walletLogger.error(
        { issues: parsed.error.issues },
        'malformed tag.withdrawal.screened dropped',
      );
      return;
    }
    const walletSvc = services.wallet.peek();
    if (!walletSvc) {
      throw new Error('wallet service not constructed');
    }
    await autoApproveScreenedWithdrawal(walletSvc, parsed.data);
  });
}

function wireSwapCompleted(
  ctx: WalletPluginContext,
  publishBalanceChanged: ReturnType<typeof createBalancePublisher>,
) {
  onValidEvent(ctx.events, 'wallet.swap.completed', (payload, envelope) => {
    if (!envelope) {
      return;
    }
    return Promise.all([
      publishBalanceChanged({
        userId: payload.userId,
        currency: payload.fromCurrency,
        reason: 'swap',
        eventId: envelope.eventId,
      }),
      publishBalanceChanged({
        userId: payload.userId,
        currency: payload.toCurrency,
        reason: 'swap',
        eventId: envelope.eventId,
      }),
    ]).then(() => undefined);
  });
}

function wireProjections(ctx: WalletPluginContext, services: WalletServices) {
  ctx.events.on('identity.play_eligibility.changed', async (payload) => {
    const playEligibility = services.playEligibility.peek();
    if (!playEligibility) {
      throw new Error('wallet: play eligibility projection not constructed yet');
    }
    const snapshot = domainEventSchemas['identity.play_eligibility.changed'].parse(payload);
    await playEligibility.reconcile([snapshot]);
  });
  ctx.events.on('compliance.rg_limits.changed', async (payload) => {
    const rgLimitsRef = services.rgLimits.peek();
    if (!rgLimitsRef) {
      throw new Error('wallet: limits projection not constructed yet');
    }
    const parsed = domainEventSchemas['compliance.rg_limits.changed'].safeParse(payload);
    if (!parsed.success) {
      walletLogger.error(
        { issues: parsed.error.issues },
        'wallet: invalid rg limits snapshot dropped',
      );
      return;
    }
    await rgLimitsRef.reconcile([parsed.data]);
  });
}
