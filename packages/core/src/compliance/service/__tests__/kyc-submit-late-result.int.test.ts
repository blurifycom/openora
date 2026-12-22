import { reverifyOnDeposit } from '../kyc-staff/reverify-on-deposit.js';
import { overrideKycStatus } from '../kyc-staff/override-kyc-status.js';
import { requestKycResubmission } from '../kyc-staff/request-kyc-resubmission.js';
import { reconcileKyc } from '../kyc-decision/reconcile-kyc.js';
import { getKycForPlayer } from '../kyc/get-kyc-standing.js';
import { applyKycExemption } from '../kyc-staff/apply-kyc-exemption.js';
import { bulkApproveKyc } from '../kyc-staff/bulk-approve-kyc.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { KycTier, User } from '@openora/core/contracts';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { migrate as migrateIdentity } from '@openora/core/pam/migrate/identity';
import { migrate as migrateProfile } from '@openora/core/pam/migrate/profile';
import { createTestDb, waitForAdvisoryLockWaiter, type TestDb } from '@openora/core/testing';
import { migrate } from '../../migrate.js';
import { kycVerification } from '../../schema/index.js';
import { kycQueue } from '../queue/kyc-queue.js';
import { KYC_SUBMISSION_CLAIM_LIFETIME_SECONDS } from '../kyc-submission/take-kyc-submission-claim.js';
import { withKycSubmitLock } from '../kyc-submission/with-kyc-submit-lock.js';
import { heldVendor, kycSubmitFixture } from './kyc-submit-fixture.js';

const UNDERAGE_BIRTH_DATE = '2020-01-01';

let db: TestDb;
let kyc: ReturnType<typeof kycSubmitFixture>;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrateIdentity, migrateProfile, migrate]);
  kyc = kycSubmitFixture(db);
});

afterEach(async () => {
  await db.drop();
});

async function submitPastLifetime(userId: User['id'], tier: KycTier = 'basic') {
  const late = await kyc.submitHeld(userId, tier);
  await kyc.expireClaim(userId);
  return late;
}

it('claims a submission for the named lifetime', async () => {
  const userId = await kyc.seedPlayer();
  const { vendor, outcome } = await kyc.submitHeld(userId);
  const [claim] = await kyc.claims(userId);
  vendor.resolve({ referenceId: 'held-session', status: 'pending' });
  await outcome;

  const lifetimeMs = claim ? claim.expiresAt.getTime() - new Date(claim.claimedAt).getTime() : 0;
  expect(Math.round(lifetimeMs / 1000)).toBe(KYC_SUBMISSION_CLAIM_LIFETIME_SECONDS);
});

it('takes an expired claim over, and closes the late result in the history', async () => {
  const userId = await kyc.seedPlayer();
  const late = await submitPastLifetime(userId);
  const next = await kyc.submitHeld(userId);
  next.vendor.resolve({ referenceId: 'next-session', status: 'pending' });
  const { id } = await next.outcome;

  late.vendor.resolve({ referenceId: 'late-session', status: 'pending' });

  expect(await late.outcome).toMatchObject({ id, verificationUrl: undefined });
  expect(await kyc.latest(userId)).toMatchObject({ id });
  expect(await kyc.verifications(userId)).toContainEqual(
    expect.objectContaining({
      referenceId: 'late-session',
      status: 'rejected',
      decisionReason: 'submission_superseded',
    }),
  );
});

it('leaves the claim of the submission that took over in place', async () => {
  const userId = await kyc.seedPlayer();
  const late = await submitPastLifetime(userId);
  const next = await kyc.submitHeld(userId);

  late.vendor.reject(new Error('vendor unavailable'));
  await expect(late.outcome).rejects.toThrow('vendor unavailable');

  expect(await kyc.claims(userId)).toHaveLength(1);
  next.vendor.resolve({ referenceId: 'next-session', status: 'pending' });
  await next.outcome;
});

it('does not let a late approval undo the rejection of a newer submission', async () => {
  const userId = await kyc.seedPlayer();
  const late = await submitPastLifetime(userId);
  const next = await kyc.submitHeld(userId);
  next.vendor.resolve({ referenceId: 'next-session', status: 'rejected' });
  await next.outcome;

  late.vendor.resolve({ referenceId: 'late-session', status: 'approved' });
  await late.outcome;

  expect(await kyc.playerStatus(userId)).toBe('rejected');
  expect(await kyc.latest(userId)).toMatchObject({ referenceId: 'next-session' });
});

it('does not let a late approval undo a re-verification that fired meanwhile', async () => {
  const userId = await kyc.seedPlayer('approved');
  const late = await submitPastLifetime(userId);
  await reverifyOnDeposit(late.service, userId);

  late.vendor.resolve({ referenceId: 'late-session', status: 'approved' });
  await late.outcome;

  expect(await kyc.playerStatus(userId)).toBe('resubmission_requested');
  expect(await kyc.latest(userId)).toMatchObject({ triggeredBy: 'reverify_threshold' });
});

it('records a late underage result as the latest verification', async () => {
  const userId = await kyc.seedPlayer();
  const late = await submitPastLifetime(userId);
  const next = await kyc.submitHeld(userId);
  next.vendor.resolve({ referenceId: 'next-session', status: 'pending' });
  await next.outcome;

  late.vendor.resolve({
    referenceId: 'late-session',
    status: 'approved',
    dateOfBirth: UNDERAGE_BIRTH_DATE,
  });
  await late.outcome;

  expect(await kyc.playerStatus(userId)).toBe('rejected');
  expect(await kyc.latest(userId)).toMatchObject({
    referenceId: 'late-session',
    status: 'rejected',
    decisionReason: 'underage',
  });
  expect(late.events.emitInTransaction).toHaveBeenCalledWith(
    expect.anything(),
    'compliance.kyc.underage_detected',
    expect.objectContaining({ userId, referenceId: 'late-session' }),
  );
});

it('keeps a late underage result above a submission still at the vendor', async () => {
  const userId = await kyc.seedPlayer();
  const late = await submitPastLifetime(userId);
  const next = await kyc.submitHeld(userId);
  late.vendor.resolve({
    referenceId: 'late-session',
    status: 'approved',
    dateOfBirth: UNDERAGE_BIRTH_DATE,
  });
  await late.outcome;

  next.vendor.resolve({ referenceId: 'next-session', status: 'approved' });
  await next.outcome;

  expect(await kyc.playerStatus(userId)).toBe('rejected');
  expect(await kyc.latest(userId)).toMatchObject({ decisionReason: 'underage' });
});

it('records a late result when the submission that took over failed', async () => {
  const userId = await kyc.seedPlayer();
  const late = await submitPastLifetime(userId);
  const next = await kyc.submitHeld(userId);
  next.vendor.reject(new Error('vendor unavailable'));
  await expect(next.outcome).rejects.toThrow('vendor unavailable');

  late.vendor.resolve({ referenceId: 'late-session', status: 'approved' });

  expect(await late.outcome).toMatchObject({ referenceId: 'late-session', status: 'approved' });
  expect(await kyc.playerStatus(userId)).toBe('approved');
});

it('leaves the claim holder in charge while its vendor has not answered', async () => {
  const userId = await kyc.seedPlayer();
  const late = await submitPastLifetime(userId);
  const next = await kyc.submitHeld(userId);
  late.vendor.resolve({ referenceId: 'late-session', status: 'approved' });
  await late.outcome;
  expect(await kyc.playerStatus(userId)).toBe('not_started');

  next.vendor.resolve({ referenceId: 'next-session', status: 'pending' });

  expect(await next.outcome).toMatchObject({ referenceId: 'next-session', status: 'pending' });
  expect(await kyc.latest(userId)).toMatchObject({ referenceId: 'next-session' });
});

it('leaves the standing verification the latest when the submission that took over fails', async () => {
  const userId = await kyc.seedPlayer();
  const { service } = kyc.makeService(heldVendor().submit);
  await overrideKycStatus(service, {
    userId,
    tier: 'basic',
    status: 'approved',
    reason: 'documents seen',
    actorId: randomUUID(),
  });
  const late = await submitPastLifetime(userId);
  const next = await kyc.submitHeld(userId);
  late.vendor.resolve({ referenceId: 'late-session', status: 'pending' });

  expect(await late.outcome).toMatchObject({ status: 'approved', verificationUrl: undefined });
  next.vendor.reject(new Error('vendor unavailable'));
  await expect(next.outcome).rejects.toThrow('vendor unavailable');
  expect(await kyc.playerStatus(userId)).toBe('approved');
  expect(await kyc.latest(userId)).toMatchObject({ status: 'approved', triggeredBy: 'manual' });
});

it('keeps the verification of a session both submissions were given', async () => {
  const userId = await kyc.seedPlayer();
  const late = await submitPastLifetime(userId);
  const next = await kyc.submitHeld(userId);
  next.vendor.resolve({ referenceId: 'shared-session', status: 'pending' });
  const { id } = await next.outcome;

  late.vendor.resolve({ referenceId: 'shared-session', status: 'pending' });
  await late.outcome;

  expect(await kyc.verifications(userId)).toEqual([
    expect.objectContaining({ id, status: 'pending', decisionReason: null }),
  ]);
});

it('does not let a late approval undo a staff rejection made after the claim lapsed', async () => {
  const userId = await kyc.seedPlayer();
  const late = await submitPastLifetime(userId);
  await overrideKycStatus(late.service, {
    userId,
    tier: 'basic',
    status: 'rejected',
    reason: 'fraud',
    actorId: randomUUID(),
  });

  late.vendor.resolve({ referenceId: 'late-session', status: 'approved' });
  await late.outcome;

  expect(await kyc.playerStatus(userId)).toBe('rejected');
  expect(await kyc.latest(userId)).toMatchObject({ triggeredBy: 'manual', status: 'rejected' });
});

it('does not let a late approval undo a resubmission request dated before the lapse', async () => {
  const userId = await kyc.seedPlayer();
  const late = await submitPastLifetime(userId);
  await requestKycResubmission(late.service, {
    userId,
    tier: 'basic',
    reason: 'blurred document',
    actorId: randomUUID(),
  });
  await kyc.expireClaim(userId);

  late.vendor.resolve({ referenceId: 'late-session', status: 'approved' });
  await late.outcome;

  expect(await kyc.playerStatus(userId)).toBe('resubmission_requested');
  expect(await kyc.latest(userId)).toMatchObject({ status: 'resubmission_requested' });
});

describe('a vendor decision on a closed late result', () => {
  async function closeLateResult(userId: User['id']) {
    const late = await submitPastLifetime(userId);
    const next = await kyc.submitHeld(userId);
    next.vendor.resolve({ referenceId: 'next-session', status: 'pending' });
    await next.outcome;
    late.vendor.resolve({ referenceId: 'late-session', status: 'pending' });
    await late.outcome;
    return late;
  }

  it.each(['approved', 'rejected', 'pending'] as const)('ignores %s', async (status) => {
    const userId = await kyc.seedPlayer();
    const { service } = await closeLateResult(userId);

    await reconcileKyc(service, 'late-session', status);

    expect(await kyc.playerStatus(userId)).toBe('pending');
    expect(await kyc.latest(userId)).toMatchObject({ referenceId: 'next-session' });
    expect(await kyc.verifications(userId)).toContainEqual(
      expect.objectContaining({
        referenceId: 'late-session',
        decisionReason: 'submission_superseded',
      }),
    );
  });

  it('applies an underage one and makes it the latest', async () => {
    const userId = await kyc.seedPlayer();
    const { service, events } = await closeLateResult(userId);

    await reconcileKyc(service, 'late-session', 'approved', { dateOfBirth: UNDERAGE_BIRTH_DATE });

    expect(await kyc.playerStatus(userId)).toBe('rejected');
    expect(await kyc.latest(userId)).toMatchObject({
      referenceId: 'late-session',
      decisionReason: 'underage',
    });
    expect(events.emitInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      'compliance.kyc.underage_detected',
      expect.objectContaining({ userId, referenceId: 'late-session' }),
    );
  });
});

describe('a closed late result with no other verification of the tier', () => {
  async function closeWhileNextIsHeld(userId: User['id'], tier: KycTier) {
    const late = await submitPastLifetime(userId, tier);
    const next = await kyc.submitHeld(userId, tier);
    late.vendor.resolve({ referenceId: 'late-session', status: 'approved' });
    await late.outcome;
    return next;
  }

  it('stays in the history and is not the current verification', async () => {
    const userId = await kyc.seedPlayer();
    const next = await closeWhileNextIsHeld(userId, 'advanced');

    const { advanced } = await getKycForPlayer(next.service, userId);

    expect(advanced.current).toBeNull();
    expect(advanced.history).toEqual([
      expect.objectContaining({ decisionReason: 'submission_superseded' }),
    ]);
    next.vendor.resolve({ referenceId: 'next-session', status: 'pending' });
    await next.outcome;
  });

  it('does not hide the rejection of the submission that took over', async () => {
    const userId = await kyc.seedPlayer();
    const next = await closeWhileNextIsHeld(userId, 'advanced');

    next.vendor.resolve({ referenceId: 'next-session', status: 'rejected' });
    await next.outcome;

    expect(next.events.emitInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      'compliance.kyc.updated',
      expect.objectContaining({ status: 'rejected', previousStatus: 'not_started' }),
    );
  });

  it('does not make a staff rejection a repeated decision', async () => {
    const userId = await kyc.seedPlayer();
    const next = await closeWhileNextIsHeld(userId, 'advanced');
    next.vendor.reject(new Error('vendor unavailable'));
    await expect(next.outcome).rejects.toThrow('vendor unavailable');

    await overrideKycStatus(next.service, {
      userId,
      tier: 'advanced',
      status: 'rejected',
      reason: 'fraud',
      actorId: randomUUID(),
    });

    expect(await kyc.latest(userId, 'advanced')).toMatchObject({
      triggeredBy: 'manual',
      decisionReason: 'fraud',
    });
  });

  it('does not block an exemption', async () => {
    const userId = await kyc.seedPlayer();
    const next = await closeWhileNextIsHeld(userId, 'basic');
    next.vendor.reject(new Error('vendor unavailable'));
    await expect(next.outcome).rejects.toThrow('vendor unavailable');

    await applyKycExemption(next.service, userId, { countryCode: null, reason: 'global_disabled' });

    expect(await kyc.playerStatus(userId)).toBe('approved');
    expect(await kyc.latest(userId)).toMatchObject({ triggeredBy: 'exemption' });
  });
});

it('keeps a resubmission request in the staff queue above a closed late result', async () => {
  const userId = await kyc.seedPlayer();
  const { service } = kyc.makeService(heldVendor().submit);
  await requestKycResubmission(service, {
    userId,
    tier: 'basic',
    reason: 'blurred document',
    actorId: randomUUID(),
  });
  const late = await submitPastLifetime(userId);
  const next = await kyc.submitHeld(userId);
  late.vendor.resolve({ referenceId: 'late-session', status: 'approved' });
  await late.outcome;
  next.vendor.reject(new Error('vendor unavailable'));
  await expect(next.outcome).rejects.toThrow('vendor unavailable');

  const queue = await kycQueue({ drizzle: db.drizzle }, { limit: 10 });

  expect(queue.resubmissionRequestedCount).toBe(1);
});

it('records the result of a session whose late result was closed as the latest', async () => {
  const userId = await kyc.seedPlayer();
  const late = await submitPastLifetime(userId);
  await requestKycResubmission(late.service, {
    userId,
    tier: 'basic',
    reason: 'blurred document',
    actorId: randomUUID(),
  });
  const next = await kyc.submitHeld(userId);
  late.vendor.resolve({ referenceId: 'shared-session', status: 'pending' });
  await late.outcome;

  next.vendor.resolve({ referenceId: 'shared-session', status: 'approved' });
  await next.outcome;

  expect(await kyc.playerStatus(userId)).toBe('approved');
  expect(await kyc.latest(userId)).toMatchObject({
    referenceId: 'shared-session',
    status: 'approved',
  });
});

it('reports the approval an underage decision on a closed late result ends', async () => {
  const userId = await kyc.seedPlayer();
  const late = await submitPastLifetime(userId, 'advanced');
  const next = await kyc.submitHeld(userId, 'advanced');
  next.vendor.resolve({ referenceId: 'next-session', status: 'approved' });
  await next.outcome;
  late.vendor.resolve({ referenceId: 'late-session', status: 'pending' });
  await late.outcome;

  await reconcileKyc(late.service, 'late-session', 'approved', {
    dateOfBirth: UNDERAGE_BIRTH_DATE,
  });

  expect(late.events.emitInTransaction).toHaveBeenCalledWith(
    expect.anything(),
    'compliance.kyc.updated',
    expect.objectContaining({ status: 'rejected', previousStatus: 'approved' }),
  );
});

describe('an underage result', () => {
  it('is the latest verification although staff approved during the vendor call', async () => {
    const userId = await kyc.seedPlayer();
    const { vendor, service, outcome } = await kyc.submitHeld(userId);
    await overrideKycStatus(service, {
      userId,
      tier: 'basic',
      status: 'approved',
      reason: 'documents seen',
      actorId: randomUUID(),
    });

    vendor.resolve({
      referenceId: 'held-session',
      status: 'approved',
      dateOfBirth: UNDERAGE_BIRTH_DATE,
    });
    await outcome;

    expect(await kyc.playerStatus(userId)).toBe('rejected');
    expect(await kyc.latest(userId)).toMatchObject({ decisionReason: 'underage' });
  });

  async function rejectFirstSession(userId: User['id']) {
    const first = await kyc.submitHeld(userId);
    first.vendor.resolve({ referenceId: 'first-session', status: 'rejected' });
    await first.outcome;
    return first.service;
  }

  it('from an earlier session holds against a submission still at the vendor', async () => {
    const userId = await kyc.seedPlayer();
    const service = await rejectFirstSession(userId);
    const next = await kyc.submitHeld(userId);
    await reconcileKyc(service, 'first-session', 'approved', { dateOfBirth: UNDERAGE_BIRTH_DATE });

    next.vendor.resolve({ referenceId: 'next-session', status: 'approved' });
    await next.outcome;

    expect(await kyc.playerStatus(userId)).toBe('rejected');
    expect(await kyc.latest(userId)).toMatchObject({ decisionReason: 'underage' });
  });

  it('from a webhook waits for the submission being recorded', async () => {
    const userId = await kyc.seedPlayer();
    const service = await rejectFirstSession(userId);
    const reconciled = await withKycSubmitLock(db.drizzle.db, userId, 'basic', async () => {
      const reconcile = reconcileKyc(service, 'first-session', 'approved', {
        dateOfBirth: UNDERAGE_BIRTH_DATE,
      });
      await waitForAdvisoryLockWaiter(db);
      expect(await kyc.latest(userId)).not.toMatchObject({ decisionReason: 'underage' });
      return { reconcile };
    });
    await reconciled.reconcile;

    expect(await kyc.latest(userId)).toMatchObject({ decisionReason: 'underage' });
  });

  it('from a webhook older than the recorded result is still applied', async () => {
    const userId = await kyc.seedPlayer();
    const { service, vendor, outcome } = await kyc.submitHeld(userId);
    const receivedAt = new Date(Date.now() - 60_000);
    vendor.resolve({ referenceId: 'reused-session', status: 'approved' });
    await outcome;

    await reconcileKyc(service, 'reused-session', 'approved', {
      dateOfBirth: UNDERAGE_BIRTH_DATE,
      receivedAt,
    });

    expect(await kyc.playerStatus(userId)).toBe('rejected');
    expect(await kyc.latest(userId)).toMatchObject({ decisionReason: 'underage' });
  });
});

it('makes a staff override wait for the submission being recorded', async () => {
  const userId = await kyc.seedPlayer();
  const { service, vendor, outcome } = await kyc.submitHeld(userId);
  vendor.resolve({ referenceId: 'first-session', status: 'pending' });
  await outcome;

  const held = await withKycSubmitLock(db.drizzle.db, userId, 'basic', async () => {
    const override = overrideKycStatus(service, {
      userId,
      tier: 'basic',
      status: 'approved',
      reason: 'checked',
      actorId: randomUUID(),
    });
    await waitForAdvisoryLockWaiter(db);
    expect(await kyc.playerStatus(userId)).not.toBe('approved');
    return { override };
  });
  await held.override;

  expect(await kyc.playerStatus(userId)).toBe('approved');
});

describe('an underage decision that lands while another decision is in flight', () => {
  const RACE_LOST = { name: 'KycUnderageDecisionLandedError' };

  async function openSession(userId: User['id'], referenceId: string, tier: KycTier) {
    const { vendor, service, outcome } = await kyc.submitHeld(userId, tier);
    vendor.resolve({ referenceId, status: 'pending' });
    await outcome;
    return service;
  }

  async function landUnderage(userId: User['id'], tier: KycTier = 'advanced') {
    const service = await openSession(userId, `underage-${tier}`, tier);
    await reconcileKyc(service, `underage-${tier}`, 'approved', {
      dateOfBirth: UNDERAGE_BIRTH_DATE,
    });
  }

  async function landUnderageWhileWaiting(userId: User['id'], action: () => Promise<unknown>) {
    const { settled } = await withKycSubmitLock(db.drizzle.db, userId, 'basic', async () => {
      const settled = Promise.allSettled([action()]);
      await waitForAdvisoryLockWaiter(db);
      await landUnderage(userId);
      return { settled };
    });
    const [outcome] = await settled;
    return outcome;
  }

  const basicRows = async (userId: User['id']) =>
    (await kyc.verifications(userId)).filter((row) => row.tier === 'basic');

  it('refuses the staff approval queued behind it on the same tier', async () => {
    const userId = await kyc.seedPlayer();
    const service = await openSession(userId, 'first-session', 'basic');
    const queued = await withKycSubmitLock(db.drizzle.db, userId, 'basic', async () => {
      const underage = reconcileKyc(service, 'first-session', 'approved', {
        dateOfBirth: UNDERAGE_BIRTH_DATE,
      });
      await waitForAdvisoryLockWaiter(db);
      const approval = Promise.allSettled([
        overrideKycStatus(service, {
          userId,
          tier: 'basic',
          status: 'approved',
          reason: 'documents seen',
          actorId: randomUUID(),
        }),
      ]);
      await waitForAdvisoryLockWaiter(db, { waiters: 2 });
      return { underage, approval };
    });
    await queued.underage;

    expect(await queued.approval).toMatchObject([{ status: 'rejected', reason: RACE_LOST }]);
    expect(await kyc.playerStatus(userId)).toBe('rejected');
    expect(await kyc.verifications(userId)).toMatchObject([{ decisionReason: 'underage' }]);
  });

  it('refuses the staff approval waiting on the other tier', async () => {
    const userId = await kyc.seedPlayer();
    const { service } = kyc.makeService(heldVendor().submit);

    const outcome = await landUnderageWhileWaiting(userId, () =>
      overrideKycStatus(service, {
        userId,
        tier: 'basic',
        status: 'approved',
        reason: 'documents seen',
        actorId: randomUUID(),
      }),
    );

    expect(outcome).toMatchObject({ status: 'rejected', reason: RACE_LOST });
    expect(await kyc.playerStatus(userId)).toBe('not_started');
    expect(await basicRows(userId)).toEqual([]);
  });

  it('refuses the staff resubmission request waiting on the other tier', async () => {
    const userId = await kyc.seedPlayer();
    const { service } = kyc.makeService(heldVendor().submit);

    const outcome = await landUnderageWhileWaiting(userId, () =>
      requestKycResubmission(service, {
        userId,
        tier: 'basic',
        reason: 'blurred document',
        actorId: randomUUID(),
      }),
    );

    expect(outcome).toMatchObject({ status: 'rejected', reason: RACE_LOST });
    expect(await basicRows(userId)).toEqual([]);
  });

  it('refuses only the held player of a bulk approval', async () => {
    const userId = await kyc.seedPlayer();
    const otherUserId = await kyc.seedPlayer();
    const { service } = kyc.makeService(heldVendor().submit);

    const outcome = await landUnderageWhileWaiting(userId, () =>
      bulkApproveKyc(service, {
        userIds: [userId, otherUserId],
        tier: 'basic',
        reason: 'documents seen',
        actorId: randomUUID(),
      }),
    );

    expect(outcome).toMatchObject({
      status: 'fulfilled',
      value: [
        { userId, success: false },
        { userId: otherUserId, success: true },
      ],
    });
    expect(await kyc.playerStatus(userId)).toBe('not_started');
    expect(await kyc.playerStatus(otherUserId)).toBe('approved');
  });

  it('refuses the waiting exemption, audited and without a retry', async () => {
    const userId = await kyc.seedPlayer();
    const { service, audit } = kyc.makeService(heldVendor().submit);

    const outcome = await landUnderageWhileWaiting(userId, () =>
      applyKycExemption(service, userId, { countryCode: null, reason: 'global_disabled' }),
    );

    expect(outcome).toMatchObject({ status: 'fulfilled' });
    expect(await kyc.playerStatus(userId)).toBe('not_started');
    expect(await basicRows(userId)).toEqual([]);
    expect(audit.recordInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'compliance.kyc.decision_not_applied',
        after: expect.objectContaining({ source: 'exemption' }),
        result: 'failure',
      }),
    );
  });

  it('closes a submission of the other tier that is still at the vendor', async () => {
    const userId = await kyc.seedPlayer();
    const { vendor, outcome } = await kyc.submitHeld(userId);
    await landUnderage(userId);

    vendor.resolve({ referenceId: 'held-session', status: 'approved' });
    await outcome;

    expect(await kyc.playerStatus(userId)).toBe('not_started');
    expect(await basicRows(userId)).toMatchObject([{ decisionReason: 'submission_superseded' }]);
  });

  it('keeps a vendor approval waiting on the other tier from being applied', async () => {
    const userId = await kyc.seedPlayer();
    const service = await openSession(userId, 'open-session', 'basic');

    await landUnderageWhileWaiting(userId, () => reconcileKyc(service, 'open-session', 'approved'));

    expect(await kyc.playerStatus(userId)).toBe('pending');
    expect(await basicRows(userId)).toMatchObject([{ status: 'pending' }]);
  });

  it('leaves a staff approval that starts after it as a decision of the staff', async () => {
    const userId = await kyc.seedPlayer();
    const { service } = kyc.makeService(heldVendor().submit);
    await landUnderage(userId, 'basic');

    await overrideKycStatus(service, {
      userId,
      tier: 'basic',
      status: 'approved',
      reason: 'date corrected',
      actorId: randomUUID(),
    });

    expect(await kyc.playerStatus(userId)).toBe('approved');
    expect(await kyc.latest(userId)).toMatchObject({ status: 'approved', triggeredBy: 'manual' });
  });
});

describe('a vendor decision on a basic verification older than a staff one', () => {
  const NOT_APPLIED = expect.objectContaining({
    action: 'compliance.kyc.decision_not_applied',
    after: expect.objectContaining({ reason: 'newer_verification_stands' }),
  });

  it.each([
    { staff: 'approved', vendorStatus: 'rejected' },
    { staff: 'approved', vendorStatus: 'pending' },
    { staff: 'rejected', vendorStatus: 'approved' },
  ] as const)(
    'keeps the staff $staff when the held submission answers $vendorStatus',
    async ({ staff, vendorStatus }) => {
      const userId = await kyc.seedPlayer();
      const { vendor, service, audit, outcome } = await kyc.submitHeld(userId);
      await overrideKycStatus(service, {
        userId,
        tier: 'basic',
        status: staff,
        reason: 'documents seen',
        actorId: randomUUID(),
      });

      vendor.resolve({ referenceId: 'held-session', status: vendorStatus });
      await outcome;

      expect(await kyc.playerStatus(userId)).toBe(staff);
      expect(await kyc.latest(userId)).toMatchObject({ status: staff, triggeredBy: 'manual' });
      expect(await kyc.verifications(userId)).toHaveLength(2);
      expect(audit.recordInTransaction).toHaveBeenCalledWith(expect.anything(), NOT_APPLIED);
    },
  );

  it.each([
    { staff: 'approved', vendorStatus: 'rejected' },
    { staff: 'rejected', vendorStatus: 'approved' },
  ] as const)(
    'keeps the staff $staff when a later webhook says $vendorStatus',
    async ({ staff, vendorStatus }) => {
      const userId = await kyc.seedPlayer();
      const { vendor, service, audit, outcome } = await kyc.submitHeld(userId);
      vendor.resolve({ referenceId: 'open-session', status: 'pending' });
      await outcome;
      await overrideKycStatus(service, {
        userId,
        tier: 'basic',
        status: staff,
        reason: 'documents seen',
        actorId: randomUUID(),
      });

      await reconcileKyc(service, 'open-session', vendorStatus);

      expect(await kyc.playerStatus(userId)).toBe(staff);
      expect(await kyc.latest(userId)).toMatchObject({ status: staff, triggeredBy: 'manual' });
      expect(await kyc.verifications(userId)).toContainEqual(
        expect.objectContaining({ referenceId: 'open-session', status: vendorStatus }),
      );
      expect(audit.recordInTransaction).toHaveBeenCalledWith(expect.anything(), NOT_APPLIED);
    },
  );

  it('dates a staff decision by when it was made, not by when it began to wait', async () => {
    const userId = await kyc.seedPlayer();
    const { service } = kyc.makeService(heldVendor().submit);
    const { approval } = await withKycSubmitLock(db.drizzle.db, userId, 'basic', async (trx) => {
      const approval = overrideKycStatus(service, {
        userId,
        tier: 'basic',
        status: 'approved',
        reason: 'seen',
        actorId: randomUUID(),
      });
      await waitForAdvisoryLockWaiter(db);
      await trx.insert(kycVerification).values({
        userId,
        provider: 'mock',
        referenceId: 'open-session',
        tier: 'basic',
        status: 'pending',
        documentTypes: [],
        triggeredBy: 'submission',
        createdAt: sql`clock_timestamp()`,
      });
      return { approval };
    });
    await approval;

    expect(await kyc.latest(userId)).toMatchObject({ status: 'approved', triggeredBy: 'manual' });
    expect(await kyc.playerStatus(userId)).toBe('approved');
  });
});
