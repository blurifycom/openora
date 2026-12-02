import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { and, asc, eq, sql } from 'drizzle-orm';
import type {
  AuditWritePort,
  ExchangeRateReader,
  IdentityReader,
  KycAdapter,
  KycStatus,
  KycStatusWriter,
  PlatformConfig,
  User,
  WalletCurrencyTotal,
  WalletReader,
} from '@openora/core/contracts';
import type { EventBus } from '@openora/core/server';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { migrate as migrateIdentity } from '@openora/core/pam/migrate/identity';
import { migrate as migrateProfile } from '@openora/core/pam/migrate/profile';
import { player } from '@openora/core/pam/schema/profile';
import {
  createTestDb,
  seedPlayerWithUser,
  waitForAdvisoryLockWaiter,
  type TestDb,
} from '@openora/core/testing';
import { migrate } from '../../migrate.js';
import { kycVerification } from '../../schema/index.js';
import { KycVerificationService } from '../kyc.service.js';

const PIVOT = 'EUR';
const THRESHOLD = '1000.00';
const ADMIN_ID = randomUUID();

type Harness = {
  service: KycVerificationService;
  emitInTransaction: Mock;
  convert: Mock;
  setDeposits: (rows: WalletCurrencyTotal[]) => void;
};

let db: TestDb;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrateIdentity, migrateProfile, migrate]);
});

afterEach(async () => {
  await db.drop();
});

function makeStatusWriter(): KycStatusWriter {
  return {
    async setStatus(userId, status, _opts, tx) {
      const target = (tx as TestDb['drizzle']['db'] | undefined) ?? db.drizzle.db;
      const [before] = await target
        .select({ id: player.id, kycStatus: player.kycStatus })
        .from(player)
        .where(eq(player.userId, userId))
        .for('update');
      if (!before || before.kycStatus === status) {
        return null;
      }
      await target.update(player).set({ kycStatus: status }).where(eq(player.userId, userId));
      return { playerId: before.id, previousStatus: before.kycStatus };
    },
  };
}

function makeHarness(): Harness {
  let deposits: WalletCurrencyTotal[] = [];
  const emitInTransaction = vi.fn(async () => undefined);
  const convert = vi.fn(async () => null);
  const audit: AuditWritePort = {
    auditedTopics: new Set<string>(),
    record: vi.fn(async () => undefined),
    recordInTransaction: vi.fn(async () => undefined),
    recordManyInTransaction: vi.fn(async () => undefined),
  };
  const service = new KycVerificationService({
    drizzle: db.drizzle,
    events: { emit: vi.fn(), on: vi.fn(), emitInTransaction } as unknown as EventBus,
    audit,
    kycAdapter: {} as KycAdapter,
    statusWriter: makeStatusWriter(),
    identityReader: {
      getPlayerIdByUserId: vi.fn(async () => null),
    } as unknown as IdentityReader,
    platformConfig: {
      kyc: { reverifyThresholds: { [PIVOT]: THRESHOLD } },
      exchangeRate: { pivot: PIVOT },
    } as unknown as PlatformConfig,
    exchangeRateReader: { getRate: vi.fn(async () => null), convert } as ExchangeRateReader,
    walletReader: {
      getDepositsByCurrency: vi.fn(async () => deposits),
    } as unknown as WalletReader,
  });
  return {
    service,
    emitInTransaction,
    convert,
    setDeposits: (rows) => {
      deposits = rows;
    },
  };
}

async function seedPlayer() {
  const seeded = await seedPlayerWithUser(db, { currency: PIVOT, kycStatus: 'pending' });
  return seeded.player.userId;
}

async function seedVendorApproval(userId: User['id']) {
  await db.drizzle.db.insert(kycVerification).values({
    userId,
    provider: 'test-vendor',
    referenceId: `applicant-${randomUUID()}`,
    tier: 'basic',
    status: 'approved',
    documentTypes: [],
    triggeredBy: 'submission',
    decidedAt: new Date(),
  });
  await db.drizzle.db
    .update(player)
    .set({ kycStatus: 'approved' })
    .where(eq(player.userId, userId));
}

async function basicRows(userId: User['id']) {
  return db.drizzle.db
    .select({ status: kycVerification.status, triggeredBy: kycVerification.triggeredBy })
    .from(kycVerification)
    .where(and(eq(kycVerification.userId, userId), eq(kycVerification.tier, 'basic')))
    .orderBy(asc(kycVerification.createdAt));
}

async function playerStatus(userId: User['id']): Promise<KycStatus | undefined> {
  const [row] = await db.drizzle.db
    .select({ kycStatus: player.kycStatus })
    .from(player)
    .where(eq(player.userId, userId));
  return row?.kycStatus;
}

async function holdReverifyLock(userId: User['id']) {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked: () => void = () => undefined;
  const lockTaken = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const done = db.drizzle.db.transaction(async (trx) => {
    await trx.execute(sql`select pg_advisory_xact_lock(hashtext(${`kyc-submit:${userId}:basic`}))`);
    locked();
    await held;
  });
  await lockTaken;
  return async () => {
    release();
    await done;
  };
}

const reverifyEvents = (emit: Mock) =>
  emit.mock.calls.filter(([, topic]) => topic === 'compliance.kyc.reverify_required');

const crossing: WalletCurrencyTotal[] = [{ currency: PIVOT, total: '1500.00' }];

describe('deposit re-KYC trigger', () => {
  it.each([
    ['a country rule', { countryCode: 'MT', reason: 'country_exempt' }],
    ['KYC globally disabled', { countryCode: null, reason: 'global_disabled' }],
  ] as const)('leaves a player exempted by %s approved', async (_name, exemption) => {
    const { service, emitInTransaction, setDeposits } = makeHarness();
    const userId = await seedPlayer();
    await service.applyExemption(userId, exemption);
    setDeposits(crossing);

    await service.handleDeposit(userId);

    expect(await playerStatus(userId)).toBe('approved');
    expect(await basicRows(userId)).toEqual([{ status: 'approved', triggeredBy: 'exemption' }]);
    expect(reverifyEvents(emitInTransaction)).toHaveLength(0);
  });

  it('requests re-verification from a vendor-approved player crossing the threshold', async () => {
    const { service, emitInTransaction, setDeposits } = makeHarness();
    const userId = await seedPlayer();
    await seedVendorApproval(userId);
    setDeposits(crossing);

    await service.handleDeposit(userId);

    expect(await playerStatus(userId)).toBe('resubmission_requested');
    expect((await basicRows(userId)).at(-1)).toEqual({
      status: 'resubmission_requested',
      triggeredBy: 'reverify_threshold',
    });
    expect(reverifyEvents(emitInTransaction)).toHaveLength(1);
  });

  it('applies the standard trigger once an admin decision follows the exemption', async () => {
    const { service, setDeposits } = makeHarness();
    const userId = await seedPlayer();
    await service.applyExemption(userId, { countryCode: 'MT', reason: 'country_exempt' });
    await service.overrideStatus(userId, 'basic', 'rejected', 'documents required', ADMIN_ID);
    await seedVendorApproval(userId);
    setDeposits(crossing);

    await service.handleDeposit(userId);

    expect(await playerStatus(userId)).toBe('resubmission_requested');
    expect((await basicRows(userId)).map((row) => row.triggeredBy)).toEqual([
      'exemption',
      'manual',
      'submission',
      'reverify_threshold',
    ]);
  });

  it('applies the standard trigger after an admin resubmission request and re-approval', async () => {
    const { service, setDeposits } = makeHarness();
    const userId = await seedPlayer();
    await service.applyExemption(userId, { countryCode: null, reason: 'global_disabled' });
    await service.requestResubmission(userId, 'basic', 'policy changed', ADMIN_ID);
    await seedVendorApproval(userId);
    setDeposits(crossing);

    await service.handleDeposit(userId);

    expect(await playerStatus(userId)).toBe('resubmission_requested');
    expect((await basicRows(userId)).at(-1)?.triggeredBy).toBe('reverify_threshold');
  });

  it('keeps skipping an exempt player whose only admin action is on the advanced tier', async () => {
    const { service, setDeposits } = makeHarness();
    const userId = await seedPlayer();
    await service.applyExemption(userId, { countryCode: 'MT', reason: 'country_exempt' });
    await service.overrideStatus(userId, 'advanced', 'approved', 'source of funds ok', ADMIN_ID);
    setDeposits(crossing);

    await service.handleDeposit(userId);

    expect(await playerStatus(userId)).toBe('approved');
    expect(await basicRows(userId)).toEqual([{ status: 'approved', triggeredBy: 'exemption' }]);
  });

  it('skips an exempt player before pricing a currency without a rate', async () => {
    const { service, convert, setDeposits } = makeHarness();
    const userId = await seedPlayer();
    await service.applyExemption(userId, { countryCode: 'MT', reason: 'country_exempt' });
    setDeposits([{ currency: 'XTS', total: '5000.00' }]);

    await service.handleDeposit(userId);

    expect(convert).not.toHaveBeenCalled();
    expect(await playerStatus(userId)).toBe('approved');
  });

  it('creates one re-verification row when two deposits cross the threshold at once', async () => {
    const { service, emitInTransaction, setDeposits } = makeHarness();
    const userId = await seedPlayer();
    await seedVendorApproval(userId);
    setDeposits(crossing);

    const releaseLock = await holdReverifyLock(userId);
    const deposits = Promise.all([service.handleDeposit(userId), service.handleDeposit(userId)]);
    await waitForAdvisoryLockWaiter(db, 3000, 2);
    await releaseLock();
    await deposits;

    const reverifications = (await basicRows(userId)).filter(
      (row) => row.triggeredBy === 'reverify_threshold',
    );
    expect(reverifications).toHaveLength(1);
    expect(reverifyEvents(emitInTransaction)).toHaveLength(1);
  });

  it('honours an admin rejection that commits while a deposit waits for the lock', async () => {
    const { service, emitInTransaction, setDeposits } = makeHarness();
    const userId = await seedPlayer();
    await seedVendorApproval(userId);
    setDeposits(crossing);

    const releaseLock = await holdReverifyLock(userId);

    const deposit = service.handleDeposit(userId);
    await waitForAdvisoryLockWaiter(db);
    await service.overrideStatus(userId, 'basic', 'rejected', 'fraud review', ADMIN_ID);
    await releaseLock();
    await deposit;

    expect(await playerStatus(userId)).toBe('rejected');
    expect((await basicRows(userId)).at(-1)).toEqual({ status: 'rejected', triggeredBy: 'manual' });
    expect(reverifyEvents(emitInTransaction)).toHaveLength(0);
  });
});
