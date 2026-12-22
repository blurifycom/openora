import { afterEach, beforeEach, expect, it } from 'vitest';
import type { User } from '@openora/core/contracts';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { migrate as migrateIdentity } from '@openora/core/pam/migrate/identity';
import { migrate as migrateProfile } from '@openora/core/pam/migrate/profile';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { migrate } from '../../migrate.js';
import { KYC_SUBMISSION_CLAIM_LIFETIME_SECONDS } from '../kyc-submission-claim.service.js';
import { kycSubmitFixture } from './kyc-submit-fixture.js';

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

it('takes an expired claim over, and the late result opens no second verification', async () => {
  const userId = await kyc.seedPlayer();
  const late = await submitPastLifetime(userId);
  const next = await kyc.submitHeld(userId);
  next.vendor.resolve({ referenceId: 'next-session', status: 'pending' });
  const { id } = await next.outcome;

  late.vendor.resolve({ referenceId: 'late-session', status: 'pending' });

  expect(await late.outcome).toMatchObject({ id, verificationUrl: undefined });
  expect(await kyc.verifications(userId)).toHaveLength(1);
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
