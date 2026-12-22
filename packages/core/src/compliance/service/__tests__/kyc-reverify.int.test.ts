import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { and, asc, eq, sql } from 'drizzle-orm';
import type {
  ExchangeRateReader,
  IdentityReader,
  KycAdapter,
  KycStatus,
  PlatformConfig,
  User,
  WalletCurrencyTotal,
  WalletReader,
} from '@openora/core/contracts';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { migrate as migrateIdentity } from '@openora/core/pam/migrate/identity';
import { migrate as migrateProfile } from '@openora/core/pam/migrate/profile';
import { player } from '@openora/core/pam/schema/profile';
import {
  createTestDb,
  makeAuditWriter,
  makeEventBus,
  makeKycStatusWriter,
  mock,
  seedPlayerWithUser,
  waitForAdvisoryLockWaiter,
  type TestDb,
} from '@openora/core/testing';
import { migrate } from '../../migrate.js';
import { kycVerification } from '../../schema/index.js';
import { createKycDeps, type KycDeps } from '../kyc/deps.js';
import { applyKycExemption } from '../kyc-staff/apply-kyc-exemption.js';
import { reverifyOnDeposit } from '../kyc-staff/reverify-on-deposit.js';
import { overrideKycStatus } from '../kyc-staff/override-kyc-status.js';
import { requestKycResubmission } from '../kyc-staff/request-kyc-resubmission.js';

const PIVOT = 'EUR';
const THRESHOLD = '1000.00';
const ADMIN_ID = randomUUID();

type Harness = {
  service: KycDeps;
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

function makeHarness(): Harness {
  let deposits: WalletCurrencyTotal[] = [];
  const events = makeEventBus();
  const convert = vi.fn(async () => null);
  const service = createKycDeps({
    drizzle: db.drizzle,
    events,
    audit: makeAuditWriter(),
    kycAdapter: mock<KycAdapter>(),
    statusWriter: makeKycStatusWriter(db),
    identityReader: mock<IdentityReader>({ getPlayerIdByUserId: vi.fn(async () => null) }),
    platformConfig: mock<PlatformConfig>({
      kyc: { reverifyThresholds: { [PIVOT]: THRESHOLD } },
      exchangeRate: { pivot: PIVOT },
    }),
    exchangeRateReader: mock<ExchangeRateReader>({ getRate: vi.fn(async () => null), convert }),
    walletReader: mock<WalletReader>({ getDepositsByCurrency: vi.fn(async () => deposits) }),
  });
  return {
    service,
    emitInTransaction: events.emitInTransaction,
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

const kycUpdatedEvents = (emit: Mock) =>
  emit.mock.calls.filter(([, topic]) => topic === 'compliance.kyc.updated');

const crossing: WalletCurrencyTotal[] = [{ currency: PIVOT, total: '1500.00' }];

describe('deposit re-KYC trigger', () => {
  it.each([
    ['a country rule', { countryCode: 'MT', reason: 'country_exempt' }],
    ['KYC globally disabled', { countryCode: null, reason: 'global_disabled' }],
  ] as const)('leaves a player exempted by %s approved', async (_name, exemption) => {
    const { service, emitInTransaction, setDeposits } = makeHarness();
    const userId = await seedPlayer();
    await applyKycExemption(service, userId, exemption);
    setDeposits(crossing);

    await reverifyOnDeposit(service, userId);

    expect(await playerStatus(userId)).toBe('approved');
    expect(await basicRows(userId)).toEqual([{ status: 'approved', triggeredBy: 'exemption' }]);
    expect(reverifyEvents(emitInTransaction)).toHaveLength(0);
  });

  it('requests re-verification from a vendor-approved player crossing the threshold', async () => {
    const { service, emitInTransaction, setDeposits } = makeHarness();
    const userId = await seedPlayer();
    await seedVendorApproval(userId);
    setDeposits(crossing);

    await reverifyOnDeposit(service, userId);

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
    await applyKycExemption(service, userId, { countryCode: 'MT', reason: 'country_exempt' });
    await overrideKycStatus(service, {
      userId,
      tier: 'basic',
      status: 'rejected',
      reason: 'documents required',
      actorId: ADMIN_ID,
    });
    await seedVendorApproval(userId);
    setDeposits(crossing);

    await reverifyOnDeposit(service, userId);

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
    await applyKycExemption(service, userId, { countryCode: null, reason: 'global_disabled' });
    await requestKycResubmission(service, {
      userId,
      tier: 'basic',
      reason: 'policy changed',
      actorId: ADMIN_ID,
    });
    await seedVendorApproval(userId);
    setDeposits(crossing);

    await reverifyOnDeposit(service, userId);

    expect(await playerStatus(userId)).toBe('resubmission_requested');
    expect((await basicRows(userId)).at(-1)?.triggeredBy).toBe('reverify_threshold');
  });

  it('keeps skipping an exempt player whose only admin action is on the advanced tier', async () => {
    const { service, setDeposits } = makeHarness();
    const userId = await seedPlayer();
    await applyKycExemption(service, userId, { countryCode: 'MT', reason: 'country_exempt' });
    await overrideKycStatus(service, {
      userId,
      tier: 'advanced',
      status: 'approved',
      reason: 'source of funds ok',
      actorId: ADMIN_ID,
    });
    setDeposits(crossing);

    await reverifyOnDeposit(service, userId);

    expect(await playerStatus(userId)).toBe('approved');
    expect(await basicRows(userId)).toEqual([{ status: 'approved', triggeredBy: 'exemption' }]);
  });

  it('skips an exempt player before pricing a currency without a rate', async () => {
    const { service, convert, setDeposits } = makeHarness();
    const userId = await seedPlayer();
    await applyKycExemption(service, userId, { countryCode: 'MT', reason: 'country_exempt' });
    setDeposits([{ currency: 'XTS', total: '5000.00' }]);

    await reverifyOnDeposit(service, userId);

    expect(convert).not.toHaveBeenCalled();
    expect(await playerStatus(userId)).toBe('approved');
  });

  it('creates one re-verification row when two deposits cross the threshold at once', async () => {
    const { service, emitInTransaction, setDeposits } = makeHarness();
    const userId = await seedPlayer();
    await seedVendorApproval(userId);
    setDeposits(crossing);

    const releaseLock = await holdReverifyLock(userId);
    const deposits = Promise.all([
      reverifyOnDeposit(service, userId),
      reverifyOnDeposit(service, userId),
    ]);
    try {
      await waitForAdvisoryLockWaiter(db, { waiters: 2 });
    } finally {
      await releaseLock();
    }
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

    const rejection = overrideKycStatus(service, {
      userId,
      tier: 'basic',
      status: 'rejected',
      reason: 'fraud review',
      actorId: ADMIN_ID,
    });
    await waitForAdvisoryLockWaiter(db);
    const deposit = reverifyOnDeposit(service, userId);
    try {
      await waitForAdvisoryLockWaiter(db, { waiters: 2 });
      expect(await playerStatus(userId)).toBe('approved');
    } finally {
      await releaseLock();
    }
    await Promise.all([rejection, deposit]);

    expect(await playerStatus(userId)).toBe('rejected');
    expect((await basicRows(userId)).at(-1)).toEqual({ status: 'rejected', triggeredBy: 'manual' });
    expect(reverifyEvents(emitInTransaction)).toHaveLength(0);
  });

  it('stores a manual approval as approved with the manual origin kept on the row', async () => {
    const { service } = makeHarness();
    const userId = await seedPlayer();

    await overrideKycStatus(service, {
      userId,
      tier: 'basic',
      status: 'approved',
      reason: 'documents checked',
      actorId: ADMIN_ID,
    });

    expect(await playerStatus(userId)).toBe('approved');
    expect(await basicRows(userId)).toEqual([{ status: 'approved', triggeredBy: 'manual' }]);
  });

  it('leaves a manually approved player approved when deposits cross the threshold', async () => {
    const { service, emitInTransaction, setDeposits } = makeHarness();
    const userId = await seedPlayer();
    await overrideKycStatus(service, {
      userId,
      tier: 'basic',
      status: 'approved',
      reason: 'documents checked',
      actorId: ADMIN_ID,
    });
    setDeposits(crossing);

    await reverifyOnDeposit(service, userId);

    expect(await playerStatus(userId)).toBe('approved');
    expect(await basicRows(userId)).toEqual([{ status: 'approved', triggeredBy: 'manual' }]);
    expect(reverifyEvents(emitInTransaction)).toHaveLength(0);
  });

  it('honours an admin approval that commits while a deposit waits for the lock', async () => {
    const { service, emitInTransaction, setDeposits } = makeHarness();
    const userId = await seedPlayer();
    await seedVendorApproval(userId);
    setDeposits(crossing);

    const releaseLock = await holdReverifyLock(userId);

    const rejection = overrideKycStatus(service, {
      userId,
      tier: 'basic',
      status: 'rejected',
      reason: 'fraud review',
      actorId: ADMIN_ID,
    });
    await waitForAdvisoryLockWaiter(db);
    const approval = overrideKycStatus(service, {
      userId,
      tier: 'basic',
      status: 'approved',
      reason: 'manual review passed',
      actorId: ADMIN_ID,
    });
    await waitForAdvisoryLockWaiter(db, { waiters: 2 });
    const deposit = reverifyOnDeposit(service, userId);
    try {
      await waitForAdvisoryLockWaiter(db, { waiters: 3 });
      expect(await basicRows(userId)).toHaveLength(1);
    } finally {
      await releaseLock();
    }
    await Promise.all([rejection, approval, deposit]);

    expect(await playerStatus(userId)).toBe('approved');
    expect((await basicRows(userId)).map((row) => row.status)).toEqual([
      'approved',
      'rejected',
      'approved',
    ]);
    expect((await basicRows(userId)).at(-1)?.triggeredBy).toBe('manual');
    expect(reverifyEvents(emitInTransaction)).toHaveLength(0);
  });

  it('records a manual row when an override matches the stored status but no row exists', async () => {
    const { service, emitInTransaction } = makeHarness();
    const userId = await seedPlayer();
    await db.drizzle.db
      .update(player)
      .set({ kycStatus: 'approved' })
      .where(eq(player.userId, userId));

    const row = await overrideKycStatus(service, {
      userId,
      tier: 'basic',
      status: 'approved',
      reason: 'backfill',
      actorId: ADMIN_ID,
    });

    expect(row.status).toBe('approved');
    expect(await basicRows(userId)).toEqual([{ status: 'approved', triggeredBy: 'manual' }]);
    expect(kycUpdatedEvents(emitInTransaction)).toHaveLength(1);
  });

  it('treats a repeat override to the current status as a no-op', async () => {
    const { service, emitInTransaction } = makeHarness();
    const userId = await seedPlayer();
    await overrideKycStatus(service, {
      userId,
      tier: 'basic',
      status: 'approved',
      reason: 'documents checked',
      actorId: ADMIN_ID,
    });

    const row = await overrideKycStatus(service, {
      userId,
      tier: 'basic',
      status: 'approved',
      reason: 'again',
      actorId: ADMIN_ID,
    });

    expect(row.status).toBe('approved');
    expect(await basicRows(userId)).toHaveLength(1);
    expect(kycUpdatedEvents(emitInTransaction)).toHaveLength(1);
  });
});
