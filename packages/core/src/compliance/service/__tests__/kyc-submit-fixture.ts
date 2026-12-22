import { vi } from 'vitest';
import { and, desc, eq, sql } from 'drizzle-orm';
import type {
  IdentityReader,
  KycAdapter,
  KycResult,
  KycTier,
  PlatformConfig,
  User,
  WalletReader,
} from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import {
  makeAuditWriter,
  makeEventBus,
  makeKycStatusWriter,
  mock,
  seedPlayerWithUser,
  type TestDb,
} from '../../../testing/index.js';
import { kycSubmissionClaim, kycVerification } from '../../schema/index.js';
import { KycVerificationService } from '../kyc.service.js';

const PIVOT = 'EUR';

export const submission = (tier: KycTier = 'basic') => ({ tier, documents: [] });

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (err: Error) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

export function heldVendor() {
  const answer = deferred<KycResult>();
  const called = deferred<void>();
  const submit = vi.fn(() => {
    called.resolve();
    return answer.promise;
  });
  return { submit, called: called.promise, resolve: answer.resolve, reject: answer.reject };
}

export function kycSubmitFixture(db: TestDb) {
  const makeService = (submit: KycAdapter['submit']) => {
    const events = makeEventBus();
    const statusWriter = makeKycStatusWriter(db);
    const service = new KycVerificationService({
      drizzle: db.drizzle,
      events,
      audit: makeAuditWriter(),
      kycAdapter: mock<KycAdapter>({ submit }),
      statusWriter,
      identityReader: mock<IdentityReader>({ getPlayerIdByUserId: vi.fn(async () => null) }),
      platformConfig: mock<PlatformConfig>({
        kyc: { reverifyThresholds: { [PIVOT]: '1000.00' } },
        exchangeRate: { pivot: PIVOT },
      }),
      walletReader: mock<WalletReader>({
        getDepositsByCurrency: vi.fn(async () => [{ currency: PIVOT, total: '1500.00' }]),
      }),
    });
    return { service, events, statusWriter };
  };
  return {
    async latest(userId: User['id'], tier: KycTier = 'basic') {
      const [row] = await db.drizzle.db
        .select()
        .from(kycVerification)
        .where(and(eq(kycVerification.userId, userId), eq(kycVerification.tier, tier)))
        .orderBy(desc(kycVerification.createdAt))
        .limit(1);
      return row;
    },
    makeService,
    async submitHeld(userId: User['id'], tier: KycTier = 'basic') {
      const vendor = heldVendor();
      const { service, events } = makeService(vendor.submit);
      const outcome = service.submit(userId, submission(tier));
      outcome.catch(() => undefined);
      await vendor.called;
      return { vendor, service, events, outcome };
    },
    async seedPlayer(kycStatus: 'not_started' | 'approved' = 'not_started') {
      const seeded = await seedPlayerWithUser(db, { currency: PIVOT, kycStatus });
      return seeded.player.userId;
    },
    async playerStatus(userId: User['id']) {
      const [row] = await db.drizzle.db
        .select({ kycStatus: player.kycStatus })
        .from(player)
        .where(eq(player.userId, userId));
      return row?.kycStatus;
    },
    verifications: (userId: User['id']) =>
      db.drizzle.db.select().from(kycVerification).where(eq(kycVerification.userId, userId)),
    claims: (userId: User['id']) =>
      db.drizzle.db.select().from(kycSubmissionClaim).where(eq(kycSubmissionClaim.userId, userId)),
    expireClaim: (userId: User['id']) =>
      db.drizzle.db
        .update(kycSubmissionClaim)
        .set({ expiresAt: sql`clock_timestamp()` })
        .where(eq(kycSubmissionClaim.userId, userId)),
  };
}
