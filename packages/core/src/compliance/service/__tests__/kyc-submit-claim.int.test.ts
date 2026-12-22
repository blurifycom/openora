import { submitKycVerification } from '../kyc-submission/submit-kyc-verification.js';
import { requestKycResubmission } from '../kyc-staff/request-kyc-resubmission.js';
import { overrideKycStatus } from '../kyc-staff/override-kyc-status.js';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { migrate as migrateIdentity } from '@openora/core/pam/migrate/identity';
import { migrate as migrateProfile } from '@openora/core/pam/migrate/profile';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { migrate } from '../../migrate.js';
import { KycVerificationInProgressError } from '../shared/shared.errors.js';
import { heldVendor, kycSubmitFixture, submission } from './kyc-submit-fixture.js';

let db: TestDb;
let kyc: ReturnType<typeof kycSubmitFixture>;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrateIdentity, migrateProfile, migrate]);
  kyc = kycSubmitFixture(db);
});

afterEach(async () => {
  await db.drop();
});

function takeSubmitLock(userId: User['id']) {
  return db.drizzle.db.transaction(async (trx) => {
    await trx.execute(sql`set local lock_timeout = '1s'`);
    await trx.execute(sql`select pg_advisory_xact_lock(hashtext(${`kyc-submit:${userId}:basic`}))`);
  });
}

describe('a KYC submission while the vendor has not answered', () => {
  it('leaves the submit lock free for its other holders', async () => {
    const userId = await kyc.seedPlayer();
    const { vendor, outcome } = await kyc.submitHeld(userId);

    try {
      await expect(takeSubmitLock(userId)).resolves.toBeUndefined();
    } finally {
      vendor.resolve({ referenceId: 'held-session', status: 'pending' });
      await outcome;
    }
  });

  it('calls the vendor once when two submissions start together', async () => {
    const userId = await kyc.seedPlayer();
    const vendor = heldVendor();
    const { service } = kyc.makeService(vendor.submit);

    const both = [
      submitKycVerification(service, userId, submission()),
      submitKycVerification(service, userId, submission()),
    ];
    await expect(Promise.race(both)).rejects.toBeInstanceOf(KycVerificationInProgressError);
    vendor.resolve({ referenceId: 'only-session', status: 'pending' });

    const settled = await Promise.allSettled(both);
    expect(settled.map((s) => s.status)).toEqual(expect.arrayContaining(['fulfilled', 'rejected']));
    expect(vendor.submit).toHaveBeenCalledTimes(1);
    expect(await kyc.verifications(userId)).toHaveLength(1);
    expect(await kyc.claims(userId)).toEqual([]);
  });

  it('returns the recorded verification to a submission made after the answer', async () => {
    const userId = await kyc.seedPlayer();
    const { vendor, service, outcome } = await kyc.submitHeld(userId);
    vendor.resolve({
      referenceId: 'only-session',
      status: 'pending',
      verificationUrl: 'https://kyc.test/session',
    });
    const first = await outcome;

    expect(first).toMatchObject({ verificationUrl: 'https://kyc.test/session' });
    expect(await submitKycVerification(service, userId, submission())).toMatchObject({
      id: first.id,
      verificationUrl: undefined,
    });
    expect(vendor.submit).toHaveBeenCalledTimes(1);
  });

  it('refuses a staff resubmission request, also when one is already recorded', async () => {
    const userId = await kyc.seedPlayer();
    const { service: staff } = kyc.makeService(heldVendor().submit);
    const requestResubmission = () =>
      requestKycResubmission(staff, {
        userId,
        tier: 'basic',
        reason: 'blurred document',
        actorId: randomUUID(),
      });
    await requestResubmission();
    const { vendor, outcome } = await kyc.submitHeld(userId);

    await expect(requestResubmission()).rejects.toBeInstanceOf(KycVerificationInProgressError);

    vendor.resolve({ referenceId: 'held-session', status: 'pending' });
    expect(await outcome).toMatchObject({ referenceId: 'held-session', status: 'pending' });
  });

  it('keeps a staff rejection of the advanced tier above the submission', async () => {
    const userId = await kyc.seedPlayer('approved');
    const { vendor, service, outcome } = await kyc.submitHeld(userId, 'advanced');
    await overrideKycStatus(service, {
      userId,
      tier: 'advanced',
      status: 'rejected',
      reason: 'fraud',
      actorId: randomUUID(),
    });

    vendor.resolve({ referenceId: 'held-session', status: 'pending' });
    await outcome;

    expect(await kyc.latest(userId, 'advanced')).toMatchObject({
      status: 'rejected',
      triggeredBy: 'manual',
    });
    expect(await kyc.verifications(userId)).toHaveLength(2);
  });

  it('records the vendor result also when staff reopened the tier meanwhile', async () => {
    const userId = await kyc.seedPlayer();
    const { vendor, service, outcome } = await kyc.submitHeld(userId);
    await overrideKycStatus(service, {
      userId,
      tier: 'basic',
      status: 'pending',
      reason: 'case',
      actorId: randomUUID(),
    });

    vendor.resolve({
      referenceId: 'held-session',
      status: 'rejected',
      verificationUrl: 'https://kyc.test/session',
    });

    expect(await outcome).toMatchObject({
      referenceId: 'held-session',
      status: 'rejected',
      verificationUrl: 'https://kyc.test/session',
    });
    expect(await kyc.playerStatus(userId)).toBe('pending');
    expect(await kyc.verifications(userId)).toHaveLength(2);
  });

  it('names the status staff set meanwhile as the previous one', async () => {
    const userId = await kyc.seedPlayer('approved');
    const { vendor, service, events, outcome } = await kyc.submitHeld(userId, 'advanced');
    await overrideKycStatus(service, {
      userId,
      tier: 'advanced',
      status: 'approved',
      reason: 'documents seen',
      actorId: randomUUID(),
    });

    vendor.resolve({ referenceId: 'held-session', status: 'rejected' });
    await outcome;

    expect(events.emitInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      'compliance.kyc.updated',
      expect.objectContaining({
        source: 'vendor',
        status: 'rejected',
        previousStatus: 'approved',
      }),
    );
  });
});

describe('a KYC submission that fails', () => {
  it('frees the claim when the vendor fails, so a retry goes through', async () => {
    const userId = await kyc.seedPlayer();
    const submit = vi
      .fn()
      .mockRejectedValueOnce(new Error('vendor unavailable'))
      .mockResolvedValueOnce({ referenceId: 'retry-session', status: 'pending' });
    const { service } = kyc.makeService(submit);

    await expect(submitKycVerification(service, userId, submission())).rejects.toThrow(
      'vendor unavailable',
    );
    expect(await kyc.claims(userId)).toEqual([]);
    expect(await submitKycVerification(service, userId, submission())).toMatchObject({
      referenceId: 'retry-session',
    });
  });

  it('frees the claim and writes nothing when recording the result fails', async () => {
    const userId = await kyc.seedPlayer();
    const submit = vi.fn(async () => ({ referenceId: 'session', status: 'pending' as const }));
    const { service, statusWriter } = kyc.makeService(submit);
    vi.spyOn(statusWriter, 'setStatus').mockRejectedValueOnce(new Error('write failed'));

    await expect(submitKycVerification(service, userId, submission())).rejects.toThrow(
      'write failed',
    );
    expect(await kyc.verifications(userId)).toEqual([]);
    expect(await kyc.claims(userId)).toEqual([]);
    expect(await submitKycVerification(service, userId, submission())).toMatchObject({
      status: 'pending',
    });
  });
});
