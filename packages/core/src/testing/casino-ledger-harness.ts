import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import {
  AUDIT_WRITER,
  BONUS_GRANTS,
  IDENTITY_READER,
  LEDGER_API_V1,
  MONEY_REPORTING,
  PLAY_ELIGIBILITY,
  RG_LIMIT_LEDGER,
  WAGER_TRACKING,
  WALLET_COMMANDS,
  type MessageBrokerAdapter,
  type WagerTrackingCommands,
} from '@openora/core/contracts';
import {
  createContainer,
  DRIZZLE,
  EVENT_BUS,
  createDrizzleOutboxWriter,
  createDrizzleProcessedEventLog,
  createModuleRegistry,
  createEventBus,
  findOneOrThrow,
  type CoreTokenCatalog,
} from '@openora/core/server';
import { auditOutboxWriter } from '../audit/service/outbox/audit-outbox-writer.js';
import gamingPlugin from '../casino/gaming/plugin.js';
import { game, gameProvider } from '../casino/gaming/schema/index.js';
import { applyLedgerGames } from '../casino/gaming/service/shared/apply-ledger-games.js';
import { createIdentityReaderService } from '../pam/identity/adapters/identity-reader.service.js';
import { createPlayEligibilityService } from '../pam/identity/service/eligibility/play-eligibility.service.js';
import bonusPlugin from '../promo/bonus/plugin.js';
import walletPlugin from '../wallet/plugin.js';
import { ledgerPlayEligibility, walletBalance, walletTransaction } from '../wallet/schema/index.js';
import type { TestDb } from './real-infra.js';
import { seedPlayerWithUser } from './seed-player.js';
import { seedWalletWithBalance } from './seed-wallet.js';

const inertBroker: MessageBrokerAdapter = {
  publish: () => undefined,
  subscribe: () => () => undefined,
  close: () => Promise.resolve(),
};

export function createCasinoLedger(
  db: TestDb,
  {
    broker = inertBroker,
    wagerTracking,
  }: { broker?: MessageBrokerAdapter; wagerTracking?: WagerTrackingCommands } = {},
) {
  const events = createEventBus({
    broker,
    outbox: createDrizzleOutboxWriter(),
    processedEvents: createDrizzleProcessedEventLog({ db: db.drizzle.db }),
  });
  const identity = createIdentityReaderService({ drizzle: db.drizzle });
  const audit = auditOutboxWriter(db.drizzle);
  const playEligibility = createPlayEligibilityService(db.drizzle);
  const container = createContainer<CoreTokenCatalog>();
  container.register(DRIZZLE, () => db.drizzle);
  container.register(EVENT_BUS, () => events);
  container.register(AUDIT_WRITER, () => audit);
  container.register(IDENTITY_READER, () => identity);
  container.register(PLAY_ELIGIBILITY, () => playEligibility);
  if (wagerTracking) {
    container.register(WAGER_TRACKING, () => wagerTracking);
  }
  const registry = createModuleRegistry<CoreTokenCatalog>(container);
  walletPlugin.register(registry);
  gamingPlugin.register(registry);
  bonusPlugin.register(registry);
  return {
    api: container.get(LEDGER_API_V1),
    grants: container.get(BONUS_GRANTS),
    commands: container.get(WALLET_COMMANDS),
    rgLedger: container.get(RG_LIMIT_LEDGER),
    reporting: container.get(MONEY_REPORTING),
    events,
    audit,
    identity,
    playEligibility,
  };
}

export async function seedCasinoRound(testDb: TestDb, amount: string) {
  const { db } = testDb.drizzle;
  const providerName = `studio-${randomUUID()}`;
  const [providerRows, { account }] = await Promise.all([
    db
      .insert(gameProvider)
      .values({ slug: providerName, name: 'Studio', isActive: true })
      .returning(),
    seedPlayerWithUser(testDb),
  ]);
  const provider = findOneOrThrow(providerRows, new Error('Missing seeded provider'));
  const [gameRows, wallet] = await Promise.all([
    db
      .insert(game)
      .values({
        reviewStatus: 'approved',
        name: 'Game',
        slug: `game-${randomUUID()}`,
        providerId: provider.id,
        aggregator: 'direct',
        isActive: true,
        wagerProduct: 'casino',
        rtp: '0.96',
      })
      .returning(),
    seedWalletWithBalance(testDb, account.id, amount),
    db.insert(ledgerPlayEligibility).values({
      userId: account.id,
      rgBlocked: false,
      isActive: true,
      banned: false,
      status: 'active',
      version: 1,
    }),
  ]);
  const row = findOneOrThrow(gameRows, new Error('Missing seeded game'));
  await applyLedgerGames(db, [
    {
      gameId: row.id,
      providerId: row.providerId,
      gameType: row.gameType,
      wagerProduct: 'casino',
      rtp: '0.96',
      version: 1,
    },
  ]);
  return {
    base: {
      providerName,
      userId: account.id,
      gameId: row.id,
      externalRoundId: randomUUID(),
      currency: 'USD',
    },
    balance: async () => {
      const [balance] = await db
        .select({ amount: walletBalance.amount })
        .from(walletBalance)
        .where(and(eq(walletBalance.walletId, wallet.id), eq(walletBalance.currency, 'USD')));
      return balance?.amount;
    },
    moves: () =>
      db
        .select()
        .from(walletTransaction)
        .where(
          and(
            eq(walletTransaction.walletId, wallet.id),
            eq(walletTransaction.providerName, providerName),
          ),
        ),
  };
}
