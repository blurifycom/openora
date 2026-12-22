import {
  DRIZZLE,
  EVENT_BUS,
  envMs,
  optionalPort,
  parseInternalCallers,
} from '@openora/core/server';
import {
  MINUTE_MS,
  createCell,
  resolveExchangeRatePivot,
  resolveWalletTurnoverConfig,
  ADDRESS_BLOCKLIST,
  ADMIN_USER_DIRECTORY,
  AUDIT_WRITER,
  BONUS_DEPOSITS,
  BONUS_GRANT_LEDGER,
  BONUS_LIFECYCLE,
  DEPOSIT_ADMISSION_POLICY,
  DEPOSIT_HOLD_POLICY,
  EXCHANGE_RATE_READER,
  IDENTITY_READER,
  KYC_WITHDRAWAL_POLICY,
  MAIL_DISPATCH,
  PAYMENT_ADAPTER,
  PAYMENT_PROVIDERS,
  PLATFORM_CONFIG,
  PLAYER_TAGS,
  RATE_LIMITER,
  RG_LIMITS,
  WITHDRAWAL_SECURITY,
  type RealtimeTransport,
} from '@openora/core/contracts';
import { createLedgerPlayEligibility } from '../service/ledger-play-eligibility/create-ledger-play-eligibility.js';
import { createLedgerRgLimits } from '../service/ledger-rg-limits/create-ledger-rg-limits.js';
import { type CustodySweepDeps } from '../service/custody-sweep/deps.js';
import { type ReconciliationDeps } from '../service/reconciliation/deps.js';
import { type WalletDeps } from '../service/shared/deps.js';
import { createTurnoverDeps } from '../service/turnover/deps.js';
import { bonusFundLocksOf, peekable } from './shared.js';

export function readLedgerConfig() {
  const moneyPortsCallers = parseInternalCallers(process.env['MONEY_PORTS_CALLERS']);
  const remoteWriter = () => moneyPortsCallers.size > 0;
  const staleMs = envMs('LEDGER_PROJECTION_STALE_MS', MINUTE_MS);
  const alertMs = envMs('LEDGER_PROJECTION_ALERT_MS', 30_000);
  if (alertMs >= staleMs) {
    throw new Error(
      `LEDGER_PROJECTION_ALERT_MS (${alertMs}) must be below LEDGER_PROJECTION_STALE_MS (${staleMs})`,
    );
  }
  return { moneyPortsCallers, projection: { remoteWriter, staleMs, alertMs } };
}

export type ProjectionConfig = ReturnType<typeof readLedgerConfig>['projection'];

function createTurnoverService() {
  return peekable((c) => {
    const platformConfig = optionalPort(c, PLATFORM_CONFIG);
    return createTurnoverDeps({
      drizzle: c.get(DRIZZLE),
      events: c.get(EVENT_BUS),
      audit: c.get(AUDIT_WRITER),
      config: resolveWalletTurnoverConfig(platformConfig?.wallet),
      pivotCurrency: resolveExchangeRatePivot(platformConfig?.exchangeRate),
      rates: optionalPort(c, EXCHANGE_RATE_READER),
    });
  });
}

export function createWalletServices(projection: ProjectionConfig) {
  const playEligibility = peekable((c) => createLedgerPlayEligibility(c.get(DRIZZLE), projection));
  const rgLimits = peekable((c) =>
    createLedgerRgLimits(c.get(DRIZZLE), optionalPort(c, EXCHANGE_RATE_READER), projection),
  );
  const turnover = createTurnoverService();
  const sweep = peekable(
    (c): CustodySweepDeps => ({
      drizzle: c.get(DRIZZLE),
      paymentProviders: c.get(PAYMENT_PROVIDERS),
      audit: c.get(AUDIT_WRITER),
      platformConfig: optionalPort(c, PLATFORM_CONFIG),
    }),
  );
  const wallet = peekable(
    (c): WalletDeps => ({
      drizzle: c.get(DRIZZLE),
      events: c.get(EVENT_BUS),
      payment: c.get(PAYMENT_ADAPTER),
      paymentProviders: c.get(PAYMENT_PROVIDERS),
      identityReader: c.get(IDENTITY_READER),
      directory: c.get(ADMIN_USER_DIRECTORY),
      platformConfig: optionalPort(c, PLATFORM_CONFIG),
      limiter: c.get(RATE_LIMITER),
      riskTags: c.get(PLAYER_TAGS),
      audit: c.get(AUDIT_WRITER),
      rgLimits: c.get(RG_LIMITS),
      rates: optionalPort(c, EXCHANGE_RATE_READER),
      kycPolicy: c.get(KYC_WITHDRAWAL_POLICY),
      withdrawalSecurity: c.get(WITHDRAWAL_SECURITY),
      mailDispatch: optionalPort(c, MAIL_DISPATCH),
      depositHold: optionalPort(c, DEPOSIT_HOLD_POLICY),
      depositAdmission: c.has(DEPOSIT_ADMISSION_POLICY)
        ? c.get(DEPOSIT_ADMISSION_POLICY)
        : undefined,
      addressBlocklist: optionalPort(c, ADDRESS_BLOCKLIST),
      playEligibility: playEligibility.of(c),
      grantLedger: optionalPort(c, BONUS_GRANT_LEDGER),
      bonusFundLocks: bonusFundLocksOf(c),
      bonusLifecycle: optionalPort(c, BONUS_LIFECYCLE),
      depositBonus: optionalPort(c, BONUS_DEPOSITS),
      turnover: turnover.of(c),
    }),
  );

  return {
    playEligibility,
    rgLimits,
    turnover,
    sweep,
    wallet,
    reconciliation: createCell<ReconciliationDeps | null>(null),
    realtime: createCell<RealtimeTransport | null>(null),
  };
}

export type WalletServices = ReturnType<typeof createWalletServices>;
