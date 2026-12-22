import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { User } from '@openora/core/contracts';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { migrate as migrateIdentity } from '@openora/core/pam/migrate/identity';
import { migrate as migrateProfile } from '@openora/core/pam/migrate/profile';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { migrate } from '../../migrate.js';
import { KYC_SUBMISSION_CLAIM_LIFETIME_SECONDS } from '../kyc-submission-claim.service.js';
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

async function submitPastLifetime(userId: User['id']) {
  const late = await kyc.submitHeld(userId);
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
  await late.service.handleDeposit(userId);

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
  await service.overrideStatus(userId, 'basic', 'approved', 'documents seen', randomUUID());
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
  await late.service.overrideStatus(userId, 'basic', 'rejected', 'fraud', randomUUID());

  late.vendor.resolve({ referenceId: 'late-session', status: 'approved' });
  await late.outcome;

  expect(await kyc.playerStatus(userId)).toBe('rejected');
  expect(await kyc.latest(userId)).toMatchObject({ triggeredBy: 'manual', status: 'rejected' });
});

it('does not let a late approval undo a resubmission request dated before the lapse', async () => {
  const userId = await kyc.seedPlayer();
  const late = await submitPastLifetime(userId);
  await late.service.requestResubmission(userId, 'basic', 'blurred document', randomUUID());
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

    await service.reconcile('late-session', status);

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

    await service.reconcile('late-session', 'approved', { dateOfBirth: UNDERAGE_BIRTH_DATE });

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
