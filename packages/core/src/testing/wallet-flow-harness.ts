import { randomUUID } from 'node:crypto';
import { onTestFinished } from 'vitest';
import { createRouterClient } from '@orpc/server';
import { and, eq, sql } from 'drizzle-orm';
import {
  AdminSecurityConfigSchema,
  DEFAULT_PAYMENT_PROVIDER,
  RATE_LIMIT_KEYS,
  makeRateLimitKey,
  queue,
  definePlatformConfig,
  resolvePromoConfig,
  WalletTurnoverConfigSchema,
  type PaymentAdapter,
  type PaymentWebhookEvent,
  type WalletTurnoverConfig,
} from '@openora/core/contracts';
import {
  AdminGuard,
  BullMqJobQueue,
  DrizzleOutboxWriter,
  DrizzleProcessedEventLog,
  RedisPubSubRealtimeTransport,
  RedisRateLimiter,
  RedisStreamsBroker,
  auditOutbox,
  createAuth,
  createEventBus,
  eventOutbox,
  findOneOrThrow,
  moneyCompare,
} from '@openora/core/server';
import {
  redisUrlForWorker,
  seedPlayerWithUser,
  seedUser,
  type TestDb,
  type TestRedis,
} from './index.js';
import { AuditService } from '@openora/core/audit/server';
import { usdPivotRates } from './exchange-rates.js';
import { KycWithdrawalGate } from '../compliance/adapters/kyc-withdrawal-gate.js';
import { adminRole, adminRoleAssignment, adminRolePermission } from '../iam/schema/index.js';
import { DbAdminPermissionResolver } from '../iam/service/iam.service.js';
import { IdentityReaderService } from '../pam/identity/adapters/identity-reader.service.js';
import { hashWithdrawalPin } from '../pam/identity/service/withdrawal-pin-hash.service.js';
import { user } from '@openora/core/pam/schema/identity';
import { TwoFactorLockoutService } from '../pam/identity/service/two-factor-lockout.service.js';
import {
  WithdrawalPinService,
  type WithdrawalPinServiceDeps,
} from '../pam/identity/service/withdrawal-pin.service.js';
import { TagService } from '../pam/tag/index.js';
import { FundLockService } from '../promo/bonus/service/fund-lock.service.js';
import { GrantLifecycleService } from '../promo/bonus/service/grant-lifecycle.service.js';
import { WalletReaderService } from '../wallet/adapters/wallet-reader.service.js';
import { createWalletRouter } from '../wallet/router/index.js';
import {
  ledgerPlayEligibility,
  wallet,
  walletBalance,
  walletTransaction,
} from '../wallet/schema/index.js';
import { LedgerPlayEligibilityService } from '../wallet/service/ledger-play-eligibility.service.js';
import { ReconciliationService } from '../wallet/service/reconciliation.service.js';
import { TurnoverService } from '../wallet/service/turnover.service.js';
import { WalletCommandsService } from '../wallet/service/wallet-commands.service.js';
import { WalletService, type WalletServiceDeps } from '../wallet/service/wallet.service.js';

const clientMeta = { ip: null, userAgent: null };
const pinSecret = 'wallet-integration-withdrawal-pin';

function withdrawalPinService({
  drizzle,
  events,
  limiter,
  identityReader,
}: Pick<WithdrawalPinServiceDeps, 'drizzle' | 'events' | 'limiter' | 'identityReader'>) {
  return new WithdrawalPinService({
    drizzle,
    events,
    limiter,
    identityReader,
    auth: createAuth({ db: drizzle.db }),
    hmacSecret: pinSecret,
    trustedDeviceDays: 30,
    twoFactorLockout: new TwoFactorLockoutService({
      drizzle,
      events,
      identityReader,
      config: AdminSecurityConfigSchema.parse({}).twoFactorLockout,
    }),
  });
}

export function walletWorld(
  db: TestDb,
  redis: TestRedis,
  options: {
    autoWithdrawal?: boolean;
    payment?: Partial<PaymentAdapter>;
    webhook?: PaymentWebhookEvent;
    turnover?: boolean;
    turnoverConfig?: Partial<WalletTurnoverConfig>;
    blockBonusWithdrawals?: boolean;
    depositHold?: WalletServiceDeps['depositHold'];
    significantAmountThresholds?: Record<string, string>;
  } = {},
) {
  const namespace = randomUUID();
  const { drizzle } = db;
  const requestIp = namespace.replaceAll('-', '').replace(/(.{4})(?=.)/g, '$1:');
  const rates = usdPivotRates(drizzle);
  const broker = new RedisStreamsBroker(redis.client, { serviceName: namespace });
  const events = createEventBus({
    broker,
    outbox: new DrizzleOutboxWriter(),
    processedEvents: new DrizzleProcessedEventLog(drizzle.db),
  });
  const identityReader = new IdentityReaderService(drizzle);
  const audit = Object.assign(new AuditService(drizzle, events, identityReader), {
    auditedTopics: new Set<string>(),
  });
  const playEligibility = new LedgerPlayEligibilityService(drizzle);
  const limiter = new RedisRateLimiter(redis.client);
  const withdrawalSecurity = withdrawalPinService({ drizzle, events, limiter, identityReader });
  const payment: PaymentAdapter = {
    processDeposit: async () => ({ status: 'completed', externalId: randomUUID() }),
    processWithdrawal: async () => ({ status: 'completed', externalId: randomUUID() }),
    parseWebhook: () => options.webhook ?? null,
    ...options.payment,
  };
  const paymentProviders = {
    get: (name: string) =>
      name === DEFAULT_PAYMENT_PROVIDER
        ? { adapter: payment, webhookVerifier: { verify: () => true } }
        : null,
    names: () => [DEFAULT_PAYMENT_PROVIDER],
  };
  const turnoverConfig = WalletTurnoverConfigSchema.parse({
    multiplier: options.turnover ? '1' : '0',
    ...options.turnoverConfig,
  });
  const platformConfig = definePlatformConfig({
    autoWithdrawal: { enabled: options.autoWithdrawal ?? false },
    wallet: {
      turnover: turnoverConfig,
      reconciliation: {},
      significantAmountThresholds: options.significantAmountThresholds,
    },
  });
  const turnover = new TurnoverService({
    drizzle,
    events,
    audit,
    config: turnoverConfig,
    pivotCurrency: 'USD',
    rates,
  });
  const walletReader = new WalletReaderService({ drizzle, pivotCurrency: 'USD' });
  const bonusFundLocks = options.blockBonusWithdrawals
    ? new FundLockService(new GrantLifecycleService(drizzle, audit, events, playEligibility), {
        ...resolvePromoConfig(undefined).bonus,
        withdrawalWhileActive: 'block',
      })
    : undefined;
  const service = new WalletService({
    drizzle,
    events,
    audit,
    payment,
    paymentProviders,
    identityReader,
    withdrawalSecurity,
    riskTags: new TagService(drizzle, events, playEligibility, audit),
    kycPolicy: new KycWithdrawalGate(drizzle, rates, walletReader),
    platformConfig,
    turnover,
    playEligibility,
    rates,
    depositHold: options.depositHold,
    bonusFundLocks,
  });
  const reconciliation = new ReconciliationService({
    drizzle,
    events,
    wallet: service,
    paymentProviders,
    audit,
    identityReader,
    platformConfig,
  });
  const commands = new WalletCommandsService(playEligibility, audit, {
    platformConfig,
    turnover: () => turnover,
  });
  const realtime = new RedisPubSubRealtimeTransport(redis.client, namespace);
  const jobQueue = new BullMqJobQueue(redisUrlForWorker());
  onTestFinished(async () => {
    await Promise.all([
      realtime.close(),
      jobQueue.close(),
      broker.close(),
      limiter.reset(makeRateLimitKey(RATE_LIMIT_KEYS.WALLET_WEBHOOK, requestIp)),
    ]);
  });
  const router = createWalletRouter({
    wallet: service,
    adminGuard: new AdminGuard(drizzle, undefined, new DbAdminPermissionResolver(drizzle), events),
    audit,
    withdrawalSecurity,
    paymentProviders,
    reconciliation,
    turnover,
    realtime,
    jobQueue,
    reconciliationQueue: queue('wallet-reconciliation'),
    limiter,
  });
  return {
    service,
    reconciliation,
    commands,
    realtime,
    namespace,
    client: (userId?: string) =>
      createRouterClient(router, {
        context: {
          request: { headers: {} },
          clientMeta: { ...clientMeta, ip: requestIp },
          ...(userId ? { auth: { userId } } : {}),
          ...(options.webhook ? { rawBody: '{}' } : {}),
        },
      }),
  };
}

export async function seedWallet(
  db: TestDb,
  balances: Record<string, string> = { USD: '10' },
  opening = balances,
) {
  const { account, player } = await seedPlayerWithUser(db);
  const funds = Object.entries(balances).map(([currency, amount]) => ({ currency, amount }));
  const { id: walletId } = findOneOrThrow(
    await db.drizzle.db.insert(wallet).values({ userId: account.id, currency: 'USD' }).returning(),
    new Error('wallet seed did not return a row'),
  );
  await db.drizzle.db.transaction(async (tx) => {
    await tx
      .insert(ledgerPlayEligibility)
      .values({ userId: account.id, version: 1, rgBlocked: false, isActive: true, banned: false });
    await tx.insert(walletBalance).values(funds.map((fund) => ({ ...fund, walletId })));
    await tx.insert(walletTransaction).values(
      Object.entries(opening)
        .filter(([, amount]) => moneyCompare(amount, '0') > 0)
        .map(([currency, amount]) => ({
          amount,
          currency,
          walletId,
          balanceAfter: amount,
          type: 'deposit' as const,
          status: 'completed' as const,
        })),
    );
  });
  return { userId: account.id, playerId: player.id, walletId };
}

export async function seedWalletAdmin(db: TestDb, isSuperAdmin: boolean) {
  const account = await seedUser(db, { role: 'admin' });
  const role = findOneOrThrow(
    await db.drizzle.db.insert(adminRole).values({ name: randomUUID(), isSuperAdmin }).returning(),
    new Error('admin role seed did not return a row'),
  );
  await Promise.all([
    db.drizzle.db.insert(adminRoleAssignment).values({ userId: account.id, roleId: role.id }),
    db.drizzle.db
      .insert(adminRolePermission)
      .values({ roleId: role.id, resource: 'turnover', level: 'read' }),
  ]);
  return account.id;
}

export async function balanceOf(db: TestDb, walletId: string, currency = 'USD') {
  const [row] = await db.drizzle.db
    .select()
    .from(walletBalance)
    .where(and(eq(walletBalance.walletId, walletId), eq(walletBalance.currency, currency)));
  return row?.amount ?? '0';
}

export const ledgerOf = (db: TestDb, walletId: string) =>
  db.drizzle.db.select().from(walletTransaction).where(eq(walletTransaction.walletId, walletId));

export const eventsFor = (db: TestDb, topic: string, transactionId: string) =>
  db.drizzle.db
    .select()
    .from(eventOutbox)
    .where(
      and(
        eq(eventOutbox.topic, topic),
        sql`${eventOutbox.payload}->>'transactionId' = ${transactionId}`,
      ),
    );

export const auditFor = (db: TestDb, action: string, resourceId: string) =>
  db.drizzle.db
    .select()
    .from(auditOutbox)
    .where(
      sql`${auditOutbox.entry}->>'action' = ${action} AND ${auditOutbox.entry}->>'resourceId' = ${resourceId}`,
    );

export const seedWithdrawalPin = (db: TestDb, userId: string, pin: string) =>
  db.drizzle.db
    .update(user)
    .set({ withdrawalPinHash: hashWithdrawalPin(pin, pinSecret) })
    .where(eq(user.id, userId));
