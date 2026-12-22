import {
  MINUTE_MS,
  type PaymentAdapter,
  type PaymentProviderRegistry,
  type IdentityReader,
  type AdminUserDirectory,
  type PlatformConfig,
  type RateLimiterAdapter,
  type RateLimitKey,
  type PlayerTags,
  type AuditWritePort,
  type RgLimitsPort,
  type ExchangeRateReader,
  type KycWithdrawalPolicy,
  type WithdrawalSecurity,
  type MailDispatchPort,
  type DepositHoldPolicy,
  type DepositAdmissionPolicy,
  type AddressBlocklist,
  type PlayEligibilityPort,
  type BonusGrantLedgerReader,
  type BonusFundLockCommands,
  type BonusLifecycleCommands,
  type BonusDepositCommands,
  type User,
} from '@openora/core/contracts';
import { createLogger, DrizzleService, type EventBus, assertRateLimit } from '@openora/core/server';
import type { WalletTurnoverDeps } from '../turnover/deps.js';

export const walletLogger = createLogger('wallet');

const WALLET_MUTATION_RATE_LIMIT = { limit: 30, windowMs: MINUTE_MS };

export type WalletServiceDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  payment: PaymentAdapter;
  paymentProviders: PaymentProviderRegistry;
  identityReader: IdentityReader;
  directory?: AdminUserDirectory;
  platformConfig?: PlatformConfig;
  limiter?: RateLimiterAdapter<RateLimitKey>;
  riskTags: PlayerTags;
  audit: AuditWritePort;
  rgLimits?: RgLimitsPort;
  rates?: ExchangeRateReader;
  kycPolicy: KycWithdrawalPolicy;
  withdrawalSecurity: WithdrawalSecurity;
  mailDispatch?: MailDispatchPort;
  depositHold?: DepositHoldPolicy;
  depositAdmission?: DepositAdmissionPolicy;
  addressBlocklist?: AddressBlocklist;
  playEligibility?: PlayEligibilityPort;
  grantLedger?: BonusGrantLedgerReader;
  bonusFundLocks?: BonusFundLockCommands;
  bonusLifecycle?: BonusLifecycleCommands;
  depositBonus?: BonusDepositCommands;
  turnover?: WalletTurnoverDeps;
};

export type WalletDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  payment: PaymentAdapter;
  paymentProviders: PaymentProviderRegistry;
  identityReader: IdentityReader;
  directory?: AdminUserDirectory;
  platformConfig?: PlatformConfig;
  limiter?: RateLimiterAdapter<RateLimitKey>;
  riskTags: PlayerTags;
  audit: AuditWritePort;
  rgLimits?: RgLimitsPort;
  rates?: ExchangeRateReader;
  kycPolicy: KycWithdrawalPolicy;
  withdrawalSecurity: WithdrawalSecurity;
  mailDispatch?: MailDispatchPort;
  depositHold?: DepositHoldPolicy;
  depositAdmission?: DepositAdmissionPolicy;
  addressBlocklist?: AddressBlocklist;
  playEligibility?: PlayEligibilityPort;
  grantLedger?: BonusGrantLedgerReader;
  bonusFundLocks?: BonusFundLockCommands;
  bonusLifecycle?: BonusLifecycleCommands;
  depositBonus?: BonusDepositCommands;
  turnover?: WalletTurnoverDeps;
};

export function rateLimit(deps: WalletDeps, userId: User['id']) {
  return deps.limiter
    ? assertRateLimit(deps.limiter, `wallet-mutation:${userId}`, WALLET_MUTATION_RATE_LIMIT)
    : Promise.resolve();
}
