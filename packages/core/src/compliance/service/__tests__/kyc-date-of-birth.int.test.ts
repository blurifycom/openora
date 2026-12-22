import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import type {
  IdentityReader,
  KycAdapter,
  KycTier,
  KycVendorStatus,
  Player,
  WalletReader,
} from '@openora/core/contracts';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { migrate as migrateIdentity } from '@openora/core/pam/migrate/identity';
import { migrate as migrateProfile } from '@openora/core/pam/migrate/profile';
import { player } from '@openora/core/pam/schema/profile';
import {
  createTestDb,
  makeEventBus,
  makeKycStatusWriter,
  mock,
  recordingAuditWriter,
  seedPlayerWithUser,
  type TestDb,
} from '@openora/core/testing';
import { migrate } from '../../migrate.js';
import { kycVerification, type KycVerificationRow } from '../../schema/index.js';
import { createKycDeps } from '../kyc/deps.js';
import { submitKycVerification } from '../kyc-submission/submit-kyc-verification.js';
import { reconcileKyc } from '../kyc-decision/reconcile-kyc.js';

const VERIFIED = '1990-05-17';
const REFERENCE = 'ref-1';

let db: TestDb;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrateIdentity, migrateProfile, migrate]);
});

afterEach(async () => {
  await db.drop();
});

const declaredDateOfBirth = async (playerId: Player['id']) => {
  const [row] = await db.drizzle.db
    .select({ dateOfBirth: player.dateOfBirth })
    .from(player)
    .where(eq(player.id, playerId));
  return row?.dateOfBirth ?? null;
};

const waitForPlayerLockWait = () =>
  vi.waitFor(
    async () => {
      const { rows } = await db.drizzle.db.execute<{ waiting: number }>(
        sql`select count(*)::int as waiting from pg_stat_activity
            where datname = current_database()
              and wait_event_type = 'Lock'
              and query ilike '%"player"%'`,
      );
      expect(rows[0]?.waiting).toBe(1);
    },
    { timeout: 10_000, interval: 20 },
  );

function makeService(identityReader: IdentityReader) {
  const events = makeEventBus();
  const audit = recordingAuditWriter();
  const service = createKycDeps({
    drizzle: db.drizzle,
    events,
    audit,
    kycAdapter: mock<KycAdapter>({
      submit: vi.fn(async () => ({
        referenceId: REFERENCE,
        status: 'approved',
        dateOfBirth: VERIFIED,
      })),
    }),
    statusWriter: makeKycStatusWriter(db),
    identityReader,
    walletReader: mock<WalletReader>(),
  });
  const topics = () => events.emitInTransaction.mock.calls.map(([, topic]) => topic);
  return { service, audit, topics };
}

const readerOf = (playerId: Player['id']) =>
  mock<IdentityReader>({
    getPlayerIdByUserId: vi.fn(async () => playerId),
    getPlayerDateOfBirthByUserId: vi.fn(() => declaredDateOfBirth(playerId)),
  });

describe('a verified date of birth when the identity reader cannot read the declared one', () => {
  it('neither fills the profile nor reports a mismatch', async () => {
    const { player: seeded } = await seedPlayerWithUser(db, { kycStatus: 'not_started' });
    const { service, topics } = makeService(
      mock<IdentityReader>({ getPlayerIdByUserId: vi.fn(async () => seeded.id) }),
    );

    await submitKycVerification(service, seeded.userId, { tier: 'basic', documents: [] });

    expect(await declaredDateOfBirth(seeded.id)).toBeNull();
    expect(topics()).not.toContain('compliance.kyc.dob_mismatch_detected');
  });
});

describe('a verified date of birth on a reconciled vendor decision', () => {
  const pendingVerification = async () => {
    const { player: seeded } = await seedPlayerWithUser(db, { kycStatus: 'pending' });
    await db.drizzle.db.insert(kycVerification).values({
      userId: seeded.userId,
      provider: 'mock',
      referenceId: REFERENCE,
      tier: 'basic',
      status: 'pending',
      documentTypes: [],
      triggeredBy: 'submission',
    });
    return seeded;
  };

  const reconcileWith = async (status: KycVendorStatus) => {
    const seeded = await pendingVerification();
    const harness = makeService(readerOf(seeded.id));
    await reconcileKyc(harness.service, REFERENCE, status, { dateOfBirth: VERIFIED });
    return { seeded, ...harness };
  };

  it('fills an empty declared date on an approval and audits it', async () => {
    const { seeded, audit, topics } = await reconcileWith('approved');

    expect(await declaredDateOfBirth(seeded.id)).toBe(VERIFIED);
    expect(topics()).not.toContain('compliance.kyc.dob_mismatch_detected');
    expect(audit.entries).toContainEqual(
      expect.objectContaining({
        actorType: 'system',
        action: 'player.profile.updated',
        resourceId: seeded.id,
        before: { dateOfBirth: null },
        after: { dateOfBirth: VERIFIED },
        correlationId: REFERENCE,
      }),
    );
  });

  describe('when the approval was already applied without a date', () => {
    const appliedApproval = async (declared: string | null, tier: KycTier = 'basic') => {
      const { player: seeded } = await seedPlayerWithUser(db, { kycStatus: 'approved' });
      await db.drizzle.db
        .update(player)
        .set({ dateOfBirth: declared })
        .where(eq(player.id, seeded.id));
      const verification = (
        values: Partial<typeof kycVerification.$inferInsert> & { tier: KycTier },
      ) =>
        db.drizzle.db.insert(kycVerification).values({
          userId: seeded.userId,
          provider: 'mock',
          referenceId: REFERENCE,
          status: 'approved',
          decidedAt: new Date(),
          documentTypes: [],
          triggeredBy: 'submission',
          ...values,
        });
      await verification({ tier, createdAt: new Date(Date.now() - 60_000) });
      const harness = makeService(readerOf(seeded.id));
      const confirm = () =>
        reconcileKyc(harness.service, REFERENCE, 'approved', { tier, dateOfBirth: VERIFIED });
      return { seeded, verification, confirm, ...harness };
    };

    it('fills an empty declared date once, however often the approval is confirmed', async () => {
      const { seeded, confirm, audit, topics } = await appliedApproval(null);

      await confirm();
      await confirm();

      expect(await declaredDateOfBirth(seeded.id)).toBe(VERIFIED);
      expect(topics()).toEqual([]);
      expect(audit.entries.filter((entry) => entry.action === 'player.profile.updated')).toEqual([
        expect.objectContaining({
          before: { dateOfBirth: null },
          after: { dateOfBirth: VERIFIED },
          correlationId: REFERENCE,
        }),
      ]);
    });

    it('keeps a different declared date and reports the mismatch on a confirmation', async () => {
      const { seeded, confirm, audit, topics } = await appliedApproval('1988-02-03');

      await confirm();

      expect(await declaredDateOfBirth(seeded.id)).toBe('1988-02-03');
      expect(topics()).toEqual(['compliance.kyc.dob_mismatch_detected']);
      expect(audit.entries).toEqual([]);
    });

    it('fills nothing from an approval staff have since replaced', async () => {
      const { seeded, verification, confirm, audit } = await appliedApproval(null);
      await verification({
        tier: 'basic',
        referenceId: 'manual-override-1',
        status: 'rejected',
        triggeredBy: 'manual',
      });

      await confirm();

      expect(await declaredDateOfBirth(seeded.id)).toBeNull();
      expect(audit.entries).toEqual([]);
    });

    it('fills nothing for a player another tier holds as underage', async () => {
      const { seeded, verification, confirm, audit } = await appliedApproval(null);
      await verification({ tier: 'advanced', status: 'rejected', decisionReason: 'underage' });

      await confirm();

      expect(await declaredDateOfBirth(seeded.id)).toBeNull();
      expect(audit.entries).toEqual([]);
    });

    const basicCheck = (
      status: KycVerificationRow['status'],
      triggeredBy: KycVerificationRow['triggeredBy'] = 'submission',
    ) => ({
      tier: 'basic' as const,
      referenceId: 'basic-check-1',
      status,
      triggeredBy,
      createdAt: new Date(Date.now() - 120_000),
    });

    it.each([
      ['no basic check', null],
      ['a basic check not started', basicCheck('not_started')],
      ['a pending basic check', basicCheck('pending')],
      ['a basic check sent back for resubmission', basicCheck('resubmission_requested')],
      ['a basic check staff rejected', basicCheck('rejected', 'manual')],
    ])('fills nothing from an advanced approval with %s', async (_label, basic) => {
      const { seeded, verification, confirm, audit } = await appliedApproval(null, 'advanced');
      if (basic) {
        await verification(basic);
      }

      await confirm();

      expect(await declaredDateOfBirth(seeded.id)).toBeNull();
      expect(audit.entries).toEqual([]);
    });

    it.each([
      ['an approved basic check', basicCheck('approved')],
      ['a verified basic check', basicCheck('verified')],
      ['a basic check staff approved', basicCheck('manually_overridden', 'manual')],
      ['an exempted basic check', basicCheck('approved', 'exemption')],
    ])('fills an empty declared date from an advanced approval with %s', async (_label, basic) => {
      const { seeded, verification, confirm, audit } = await appliedApproval(null, 'advanced');
      await verification(basic);

      await confirm();

      expect(await declaredDateOfBirth(seeded.id)).toBe(VERIFIED);
      expect(audit.entries).toHaveLength(1);
    });

    it('fills nothing when a staff override commits while the confirmation waits on the player', async () => {
      const { seeded, confirm, audit } = await appliedApproval(null);
      let releaseOverride = () => {};
      const released = new Promise<void>((resolve) => {
        releaseOverride = resolve;
      });
      let markLocked = () => {};
      const locked = new Promise<void>((resolve) => {
        markLocked = resolve;
      });
      const override = db.drizzle.db.transaction(async (tx) => {
        await tx
          .select({ id: player.id })
          .from(player)
          .where(eq(player.id, seeded.id))
          .for('update');
        await tx.insert(kycVerification).values({
          userId: seeded.userId,
          provider: 'manual',
          referenceId: 'manual-override-1',
          tier: 'basic',
          status: 'rejected',
          decidedAt: new Date(),
          documentTypes: [],
          triggeredBy: 'manual',
        });
        markLocked();
        await released;
      });
      await locked;

      const confirming = confirm();
      await waitForPlayerLockWait();
      releaseOverride();
      await override;
      await confirming;

      expect(await declaredDateOfBirth(seeded.id)).toBeNull();
      expect(audit.entries).toEqual([]);
    });
  });

  it('fills nothing when an advanced approval lands while the basic check is rejected', async () => {
    const { player: seeded } = await seedPlayerWithUser(db, { kycStatus: 'rejected' });
    await db.drizzle.db.insert(kycVerification).values([
      {
        userId: seeded.userId,
        provider: 'manual',
        referenceId: 'manual-override-1',
        tier: 'basic',
        status: 'rejected',
        decidedAt: new Date(),
        documentTypes: [],
        triggeredBy: 'manual',
        createdAt: new Date(Date.now() - 60_000),
      },
      {
        userId: seeded.userId,
        provider: 'mock',
        referenceId: REFERENCE,
        tier: 'advanced',
        status: 'pending',
        documentTypes: [],
        triggeredBy: 'submission',
      },
    ]);
    const { service, audit } = makeService(readerOf(seeded.id));

    await reconcileKyc(service, REFERENCE, 'approved', { tier: 'advanced', dateOfBirth: VERIFIED });

    expect(await declaredDateOfBirth(seeded.id)).toBeNull();
    expect(audit.entries.map((entry) => entry.action)).not.toContain('player.profile.updated');
  });

  it('writes nothing and reports no mismatch on a rejection', async () => {
    const { seeded, audit, topics } = await reconcileWith('rejected');

    expect(await declaredDateOfBirth(seeded.id)).toBeNull();
    expect(topics()).not.toContain('compliance.kyc.dob_mismatch_detected');
    expect(audit.entries.map((entry) => entry.action)).not.toContain('player.profile.updated');
  });
});
