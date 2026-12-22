import { implement } from '@orpc/server';
import { assertRateLimit, type AdminGuard, type OssContext } from '@openora/core/server';
import {
  MINUTE_MS,
  RATE_LIMIT_KEYS,
  makeRateLimitKey,
  type AuditWritePort,
  type JobQueueAdapter,
  type OnRampWebhookEvent,
  type PaymentProviderRegistry,
  type QueueName,
  type RateLimiterAdapter,
  type RateLimitKey,
  type RealtimeTransport,
  type SwapWebhookEvent,
  type WithdrawalSecurity,
} from '@openora/core/contracts';
import { walletContract } from '../contract/index.js';
import { type WalletDeps } from '../service/shared/deps.js';
import { type SwapDeps } from '../service/swap/deps.js';
import { type OnRampDeps } from '../service/on-ramp/deps.js';
import { type ReconciliationDeps } from '../service/reconciliation/deps.js';
import { type WalletTurnoverDeps } from '../service/turnover/deps.js';

const WALLET_WEBHOOK_RATE_LIMIT = { limit: 120, windowMs: MINUTE_MS };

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

export type WalletGroupDeps = {
  wallet: WalletDeps;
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

export type WalletRouterDeps = WalletGroupDeps & { adminGuard: AdminGuard };

export function walletImplementer() {
  return implement(walletContract).$context<OssContext>();
}

export type WalletOs = ReturnType<typeof walletImplementer>;

export function throttleWebhook(limiter: WalletGroupDeps['limiter'], context: OssContext) {
  return assertRateLimit(
    limiter,
    makeRateLimitKey(RATE_LIMIT_KEYS.WALLET_WEBHOOK, context.clientMeta.ip ?? 'unknown'),
    WALLET_WEBHOOK_RATE_LIMIT,
  );
}
