import { ADMIN_GUARD, optionalPort } from '@openora/core/server';
import {
  AUDIT_WRITER,
  JOB_QUEUE,
  PAYMENT_PROVIDERS,
  PLATFORM_CONFIG,
  RATE_LIMITER,
  REALTIME_TRANSPORT,
  WITHDRAWAL_SECURITY,
  type PlatformConfig,
} from '@openora/core/contracts';
import { createWalletRouter } from '../router/index.js';
import { cashTransferKindsWithoutTurnover } from '../service/ledger-row/write-transfer-credit-row.js';
import { scheduleCronJobs, scheduleTurnoverPricing } from './jobs.js';
import { reconciliationDepsOf } from './reconciliation.js';
import { onRampPortsOf, swapPortsOf } from './vendors.js';
import { WALLET_RECONCILIATION_QUEUE, type WalletContainer } from './shared.js';
import { walletLogger } from '../service/shared/deps.js';
import { type WalletServices } from './services.js';

type MountOptions = { mounted?: boolean };

type Mount = { services: WalletServices; options: MountOptions | undefined };

function warnOnUnaudited(platformConfig: PlatformConfig | undefined) {
  if (Object.keys(platformConfig?.wallet?.significantAmountThresholds ?? {}).length === 0) {
    walletLogger.warn(
      'wallet.significantAmountThresholds is not configured - large bets and wins are not audited',
    );
  }
  const untracked = cashTransferKindsWithoutTurnover(platformConfig?.wallet);
  if (untracked.length > 0) {
    walletLogger.warn(
      { kinds: untracked },
      'wallet.transferCredits is cash but these transfer kinds carry no turnover requirement - a received transfer can be withdrawn at once',
    );
  }
}

export function walletRouterOf(c: WalletContainer, { services, options }: Mount) {
  const realtime = c.get(REALTIME_TRANSPORT);
  services.realtime.set(realtime);
  services.playEligibility.of(c);
  services.rgLimits.of(c);
  const platformConfig = optionalPort(c, PLATFORM_CONFIG);
  warnOnUnaudited(platformConfig);
  const wallet = services.wallet.of(c);
  const reconciliation = reconciliationDepsOf(c, { services, wallet, platformConfig });
  services.reconciliation.set(reconciliation);

  const jobQueue = c.get(JOB_QUEUE);

  services.sweep.of(c);
  if (options?.mounted !== false) {
    scheduleCronJobs({ jobQueue, platformConfig });
  }
  scheduleTurnoverPricing({ jobQueue, platformConfig }, services.turnover.of(c));

  const { swap, swapWebhook } = swapPortsOf(c, { services, platformConfig });
  const { onRamp, onRampWebhook } = onRampPortsOf(c, { services, platformConfig, wallet });

  return createWalletRouter({
    wallet,
    adminGuard: c.get(ADMIN_GUARD),
    audit: c.get(AUDIT_WRITER),
    withdrawalSecurity: c.get(WITHDRAWAL_SECURITY),
    paymentProviders: c.get(PAYMENT_PROVIDERS),
    reconciliation,
    jobQueue,
    reconciliationQueue: WALLET_RECONCILIATION_QUEUE,
    realtime,
    turnover: services.turnover.of(c),
    limiter: c.get(RATE_LIMITER),
    swap,
    swapWebhook,
    onRamp,
    onRampWebhook,
  });
}
