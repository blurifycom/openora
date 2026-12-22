import { DRIZZLE, EVENT_BUS, optionalPort } from '@openora/core/server';
import {
  AUDIT_WRITER,
  IDENTITY_READER,
  MESSAGE_BROKER,
  PAYMENT_PROVIDERS,
  PLAY_ELIGIBILITY_SOURCE,
  RG_LIMITS_SOURCE,
  type PlatformConfig,
} from '@openora/core/contracts';
import { createReconciliationDeps } from '../service/reconciliation/deps.js';
import { projectionDriftCheck } from '../service/reconciliation/projection-drift-check.js';
import { type WalletDeps } from '../service/shared/deps.js';
import { type WalletContainer } from './shared.js';
import { walletLogger } from '../service/shared/deps.js';
import { type WalletServices } from './services.js';

type ReconciliationSources = {
  services: WalletServices;
  wallet: WalletDeps;
  platformConfig: PlatformConfig | undefined;
};

export function reconciliationDepsOf(
  c: WalletContainer,
  { services, wallet, platformConfig }: ReconciliationSources,
) {
  const rgLimits = services.rgLimits.of(c);
  const identityReader = c.get(IDENTITY_READER);
  if (!identityReader.getPlayerIdsByUserIds) {
    walletLogger.warn(
      'the bound IDENTITY_READER has no getPlayerIdsByUserIds - wallet.reconciliation.list will answer internal_error',
    );
  }
  return createReconciliationDeps({
    drizzle: c.get(DRIZZLE),
    events: c.get(EVENT_BUS),
    wallet,
    paymentProviders: c.get(PAYMENT_PROVIDERS),
    audit: c.get(AUDIT_WRITER),
    identityReader,
    platformConfig,
    rgLimits,
    projectionChecks: [
      ...(c.has(PLAY_ELIGIBILITY_SOURCE)
        ? [
            projectionDriftCheck(
              'play_eligibility_drift',
              c.get(PLAY_ELIGIBILITY_SOURCE),
              services.playEligibility.of(c),
            ),
          ]
        : []),
      ...(c.has(RG_LIMITS_SOURCE)
        ? [projectionDriftCheck('rg_limits_drift', c.get(RG_LIMITS_SOURCE), rgLimits)]
        : []),
    ],
    broker: optionalPort(c, MESSAGE_BROKER),
  });
}
