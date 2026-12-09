import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type {
  IdentityReader,
  KycAdapter,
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
import { kycVerification } from '../../schema/index.js';
import { KycVerificationService } from '../kyc.service.js';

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

function makeService(identityReader: IdentityReader) {
  const events = makeEventBus();
  const audit = recordingAuditWriter();
  const service = new KycVerificationService({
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

    await service.submit(seeded.userId, { tier: 'basic', documents: [] });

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
    await harness.service.reconcile(REFERENCE, status, { dateOfBirth: VERIFIED });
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

  it('writes nothing and reports no mismatch on a rejection', async () => {
    const { seeded, audit, topics } = await reconcileWith('rejected');

    expect(await declaredDateOfBirth(seeded.id)).toBeNull();
    expect(topics()).not.toContain('compliance.kyc.dob_mismatch_detected');
    expect(audit.entries.map((entry) => entry.action)).not.toContain('player.profile.updated');
  });
});
