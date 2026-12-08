import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import {
  AUDIT_WRITER,
  BONUS_GRANTS,
  IDENTITY_READER,
  LEDGER_API_V1,
  PLATFORM_CONFIG,
  PLAY_ELIGIBILITY,
  WAGER_TRACKING,
  type MessageBrokerAdapter,
  type PlatformConfig,
  type WagerProduct,
  type WagerTrackingCommands,
} from '@openora/core/contracts';
import {
  Container,
  DRIZZLE,
  EVENT_BUS,
  DrizzleOutboxWriter,
  DrizzleProcessedEventLog,
  ModuleRegistryImpl,
  createEventBus,
  findOneOrThrow,
  type CoreTokenCatalog,
} from '@openora/core/server';
import { AuditService } from '../audit/service/audit.service.js';
import gamingPlugin from '../casino/gaming/plugin.js';
import { game, gameProvider } from '../casino/gaming/schema/index.js';
import { applyLedgerGames } from '../casino/gaming/service/ledger-game.service.js';
import { IdentityReaderService } from '../pam/identity/adapters/identity-reader.service.js';
import { PlayEligibilityService } from '../pam/identity/service/play-eligibility.service.js';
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
    config,
  }: {
    broker?: MessageBrokerAdapter;
    wagerTracking?: WagerTrackingCommands;
    config?: PlatformConfig;
  } = {},
) {
  const events = createEventBus({
    broker,
    outbox: new DrizzleOutboxWriter(),
    processedEvents: new DrizzleProcessedEventLog(db.drizzle.db),
  });
  const identity = new IdentityReaderService(db.drizzle);
  const audit = new AuditService(db.drizzle, events, identity);
  const container = new Container<CoreTokenCatalog>();
  container.register(DRIZZLE, () => db.drizzle);
  container.register(EVENT_BUS, () => events);
  container.register(AUDIT_WRITER, () => audit);
  container.register(IDENTITY_READER, () => identity);
  container.register(PLAY_ELIGIBILITY, () => new PlayEligibilityService(db.drizzle));
  if (wagerTracking) {
    container.register(WAGER_TRACKING, () => wagerTracking);
  }
  if (config) {
    container.register(PLATFORM_CONFIG, () => config);
  }
  const registry = new ModuleRegistryImpl<CoreTokenCatalog>(container);
  walletPlugin.register(registry);
  gamingPlugin.register(registry);
  bonusPlugin.register(registry);
  return { api: container.get(LEDGER_API_V1), grants: container.get(BONUS_GRANTS), events, audit };
}

export async function seedCasinoRound(
  testDb: TestDb,
  amount: string,
  product: WagerProduct = 'casino',
) {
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
        wagerProduct: product,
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
      wagerProduct: product,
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
      const { amount: current } = findOneOrThrow(
        await db
          .select({ amount: walletBalance.amount })
          .from(walletBalance)
          .where(and(eq(walletBalance.walletId, wallet.id), eq(walletBalance.currency, 'USD'))),
        new Error('Missing seeded wallet balance'),
      );
      return current;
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
