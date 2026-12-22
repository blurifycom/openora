import { randomUUID } from 'node:crypto';
import { and, eq, like } from 'drizzle-orm';
import {
  createEventBus,
  createDrizzleOutboxWriter,
  createDrizzleProcessedEventLog,
  type EventBus,
} from '@openora/core/server';
import type {
  MessageBrokerAdapter,
  SportsbookLedgerApplied,
  SportsbookLedgerOutcome,
  SportsbookReserveArgs,
} from '@openora/core/contracts';
import { createIdentityReaderService } from '../pam/identity/adapters/identity-reader.service.js';
import { createWalletCommands } from '../wallet/service/commands/create-wallet-commands.js';
import { createLedgerPlayEligibility } from '../wallet/service/ledger-play-eligibility/create-ledger-play-eligibility.js';
import { createLedgerRgLimits } from '../wallet/service/ledger-rg-limits/create-ledger-rg-limits.js';
import { usdPivotRates } from './exchange-rates.js';
import { createWalletReader } from '../wallet/service/reader/create-wallet-reader.js';
import { ledgerPlayEligibility, walletBalance, walletTransaction } from '../wallet/schema/index.js';
import { auditOutboxWriter } from '../audit/service/outbox/audit-outbox-writer.js';
import { bonusGrantPort } from '../promo/bonus/wiring/grant.js';
import { bonusWageringPort } from '../promo/bonus/wiring/wagering.js';
import { createTestDb, type TestDb } from './real-infra.js';
import { seedWalletWithBalance } from './seed-wallet.js';
import { seedPlayerWithUser } from './seed-player.js';
import { sportsbookConfig, sportsbookSession } from '../sportsbook/betting/schema/index.js';
import { makeSportsbookLedger } from '../sportsbook/betting/wiring/bet.js';

export const PROVIDER = 'int-provider';

const inertBroker: MessageBrokerAdapter = {
  publish: () => undefined,
  subscribe: () => () => undefined,
  close: () => Promise.resolve(),
};

export type LedgerHarness = Awaited<ReturnType<typeof bootLedger>>;

export async function bootLedger() {
  const testDb = await createTestDb();
  const { drizzle } = testDb;
  const events: EventBus = createEventBus({
    broker: inertBroker,
    outbox: createDrizzleOutboxWriter(),
    processedEvents: createDrizzleProcessedEventLog({ db: drizzle.db }),
  });
  const identity = createIdentityReaderService({ drizzle });
  const audit = auditOutboxWriter(drizzle);
  const playEligibility = createLedgerPlayEligibility(drizzle);
  const walletReader = createWalletReader({ drizzle, pivotCurrency: 'USD' });
  const rates = usdPivotRates(drizzle);
  const rgLimits = createLedgerRgLimits(drizzle, rates);
  const grants = bonusGrantPort({ audit, concurrency: 'multiple' });
  const walletCommands = createWalletCommands(playEligibility, audit, {
    identityReader: identity,
    rgLimits,
    bonusWagering: bonusWageringPort({ audit }),
    bonusGrants: grants,
  });
  const config = { drizzle, audit };
  const debts = { drizzle, events, audit, identity, wallet: walletCommands, walletReader };
  const sessions = { drizzle, audit, config, playEligibility, walletReader };
  const ledger = makeSportsbookLedger({
    drizzle,
    events,
    audit,
    config,
    sessions,
    debts,
    playEligibility,
    identity,
    wallet: walletCommands,
    walletReader,
  });
  await drizzle.db.insert(sportsbookConfig).values({
    enabled: true,
    currencies: [{ currency: 'USD', decimals: 2 }],
    promotions: { enabled: true, maxPromotionStakeUsd: null, funder: {} },
  });
  return { testDb, ledger, debts, walletCommands, rgLimits, grants };
}

export const money = (amount: number | string) => {
  const [whole, fraction = ''] = String(amount).split('.');
  return `${whole}.${fraction.padEnd(18, '0')}`;
};

export const txId = () => `tx-${randomUUID()}`;

export async function seedBettor(testDb: TestDb, amount: string) {
  const { db } = testDb.drizzle;
  const { account } = await seedPlayerWithUser(testDb);
  const userId = account.id;
  await db.insert(ledgerPlayEligibility).values({
    userId,
    rgBlocked: false,
    isActive: true,
    banned: false,
    status: 'active',
    version: 1,
  });
  const owned = await seedWalletWithBalance(testDb, userId, amount);
  const [session] = await db
    .insert(sportsbookSession)
    .values({
      userId,
      provider: PROVIDER,
      currency: 'USD',
      countryCode: 'PL',
      expiresAt: new Date(Date.now() + 3_600_000),
      providerOpenedAt: new Date(),
    })
    .returning();
  if (!session) {
    throw new Error('the session insert returned no row');
  }
  return { userId, walletId: owned.id, sessionId: session.id };
}

export function reserveArgs(
  sessionId: string,
  overrides: Partial<SportsbookReserveArgs> = {},
): SportsbookReserveArgs {
  return {
    provider: PROVIDER,
    providerTxId: txId(),
    providerBetId: `bet-${randomUUID()}`,
    sessionId,
    currency: 'USD',
    stake: '10',
    potentialPayout: '25',
    legs: [{ eventId: 'event-1', startsAt: new Date(Date.now() + 3_600_000).toISOString() }],
    ...overrides,
  };
}

export function applied(outcome: SportsbookLedgerOutcome): SportsbookLedgerApplied {
  if (outcome.status === 'refused') {
    throw new Error(`expected the ledger to apply, it refused: ${outcome.reason}`);
  }
  return outcome;
}

export async function balanceOf(testDb: TestDb, walletId: string): Promise<string> {
  const [row] = await testDb.drizzle.db
    .select({ amount: walletBalance.amount })
    .from(walletBalance)
    .where(and(eq(walletBalance.walletId, walletId), eq(walletBalance.currency, 'USD')));
  return row?.amount ?? '0';
}

export const sportsbookWalletRows = (testDb: TestDb, walletId: string) =>
  testDb.drizzle.db
    .select({
      id: walletTransaction.id,
      type: walletTransaction.type,
      amount: walletTransaction.amount,
    })
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.walletId, walletId),
        like(walletTransaction.providerName, 'sportsbook:%'),
      ),
    );

export { ledgerPlayEligibility };
