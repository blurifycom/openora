import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { JobContext, KycTier, User, WorkerRegistration } from '@openora/core/contracts';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { migrate as migrateIdentity } from '@openora/core/pam/migrate/identity';
import { migrate as migrateProfile } from '@openora/core/pam/migrate/profile';
import { createTestDb, mock, type TestDb } from '@openora/core/testing';
import { migrate } from '../../migrate.js';
import { KYC_DECISION_SYNC_QUEUE, wireKycJobs } from '../../wiring/kyc.js';
import type { ComplianceRuntime, CompliancePluginContext } from '../../wiring/shared.js';
import { overrideKycStatus } from '../kyc-staff/override-kyc-status.js';
import { KycReferenceUnknownError } from '../kyc/kyc.errors.js';
import { kycQueue } from '../queue/kyc-queue.js';
import { heldVendor, kycSubmitFixture } from './kyc-submit-fixture.js';

type DecisionJob = {
  referenceId: string;
  status: 'approved' | 'rejected' | 'pending';
  tier?: KycTier;
  receivedAt: string;
};

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

let db: TestDb;
let kyc: ReturnType<typeof kycSubmitFixture>;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrateIdentity, migrateProfile, migrate]);
  kyc = kycSubmitFixture(db);
});

afterEach(async () => {
  await db.drop();
});

function decisionWorker() {
  const { service, audit } = kyc.makeService(heldVendor().submit);
  const worker = vi.fn();
  wireKycJobs(mock<CompliancePluginContext>({ jobs: { worker, schedule: vi.fn() } }), () =>
    mock<ComplianceRuntime>({ kyc: service }),
  );
  const registration: WorkerRegistration<DecisionJob> = worker.mock.calls
    .map(([registered]) => registered)
    .find((registered) => registered.queue === KYC_DECISION_SYNC_QUEUE);
  const jobOf = (payload: DecisionJob): JobContext<DecisionJob> => ({
    id: randomUUID(),
    name: KYC_DECISION_SYNC_QUEUE,
    payload,
    attempt: 10,
    enqueuedAt: new Date(payload.receivedAt),
    meta: {},
  });
  return {
    service,
    audit,
    attempt: async (payload: DecisionJob) => registration.handler(jobOf(payload)),
    giveUp: async (payload: DecisionJob, error: Error) =>
      registration.onDeadLetter?.(jobOf(payload), error),
  };
}

const decisionOn = (referenceId: string, over: Partial<DecisionJob> = {}): DecisionJob => ({
  referenceId,
  status: 'approved',
  tier: 'basic',
  receivedAt: new Date().toISOString(),
  ...over,
});

const queueOf = (tier?: KycTier) => kycQueue({ drizzle: db.drizzle }, { limit: 10, tier });

async function recordPending(userId: User['id'], referenceId: string) {
  const { vendor, outcome } = await kyc.submitHeld(userId);
  vendor.resolve({ referenceId, status: 'pending' });
  await outcome;
}

it('fails the job of a decision whose reference is not recorded, so it is retried', async () => {
  const { attempt } = decisionWorker();

  await expect(attempt(decisionOn('early-session'))).rejects.toBeInstanceOf(
    KycReferenceUnknownError,
  );

  const userId = await kyc.seedPlayer();
  await recordPending(userId, 'early-session');
  await attempt(decisionOn('early-session'));
  expect(await kyc.playerStatus(userId)).toBe('approved');
});

it('applies a decision received while the submission waited for the vendor', async () => {
  const userId = await kyc.seedPlayer();
  const { vendor, outcome } = await kyc.submitHeld(userId);
  const early = decisionOn('early-session');
  vendor.resolve({ referenceId: 'early-session', status: 'pending' });
  await outcome;

  await decisionWorker().attempt(early);

  expect(await kyc.playerStatus(userId)).toBe('approved');
});

it('refuses a decision received before the submission of a reused reference started', async () => {
  const userId = await kyc.seedPlayer();
  await recordPending(userId, 'reused-session');

  await decisionWorker().attempt(
    decisionOn('reused-session', { receivedAt: new Date(Date.now() - HOUR_MS).toISOString() }),
  );

  expect(await kyc.playerStatus(userId)).toBe('pending');
});

it('shows staff a decision that ran out of retries, once, with one audit record', async () => {
  const { giveUp, audit } = decisionWorker();
  const lost = decisionOn('lost-session');

  await giveUp(lost, new KycReferenceUnknownError(lost.referenceId));
  await giveUp(lost, new KycReferenceUnknownError(lost.referenceId));

  expect(await queueOf()).toMatchObject({
    unappliedDecisionCount: 1,
    unappliedDecisions: [
      {
        referenceId: 'lost-session',
        tier: 'basic',
        status: 'approved',
        reason: 'unknown_reference',
        receivedAt: lost.receivedAt,
      },
    ],
  });
  expect((await queueOf('advanced')).unappliedDecisionCount).toBe(0);
  expect(audit.recordInTransaction).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    actorType: 'system',
    action: 'compliance.kyc.decision_not_applied',
    resourceType: 'kyc_reference',
    resourceId: 'lost-session',
    after: {
      kycStatus: 'approved',
      tier: 'basic',
      source: 'webhook',
      reason: 'unknown_reference',
    },
    result: 'failure',
  });
});

it('keeps one entry for a reference without a tier and moves it to the newest decision', async () => {
  const { giveUp } = decisionWorker();
  const newest = decisionOn('lost-session', { tier: undefined, status: 'rejected' });
  const older = decisionOn('lost-session', {
    tier: undefined,
    receivedAt: new Date(Date.now() - HOUR_MS).toISOString(),
  });

  await giveUp(older, new KycReferenceUnknownError('lost-session'));
  await giveUp(newest, new Error('vendor unavailable'));
  await giveUp(older, new KycReferenceUnknownError('lost-session'));

  expect((await queueOf()).unappliedDecisions).toMatchObject([
    { tier: null, status: 'rejected', reason: 'processing_failed', receivedAt: newest.receivedAt },
  ]);
});

it('drops the entry when the decision is delivered again and applied', async () => {
  const { attempt, giveUp } = decisionWorker();
  const userId = await kyc.seedPlayer();
  await recordPending(userId, 'failed-session');
  await giveUp(decisionOn('failed-session'), new Error('vendor unavailable'));
  expect((await queueOf()).unappliedDecisionCount).toBe(1);

  await attempt(decisionOn('failed-session'));

  expect((await queueOf()).unappliedDecisionCount).toBe(0);
});

it('drops the entry when staff decide the tier themselves', async () => {
  const { service, giveUp } = decisionWorker();
  const userId = await kyc.seedPlayer();
  await recordPending(userId, 'failed-session');
  await giveUp(decisionOn('failed-session'), new Error('vendor unavailable'));

  await overrideKycStatus(service, {
    userId,
    tier: 'basic',
    status: 'approved',
    reason: 'checked in the vendor dashboard',
    actorId: randomUUID(),
  });

  expect((await queueOf()).unappliedDecisionCount).toBe(0);
});

it('stops showing a decision nobody could match after the visible window', async () => {
  const { giveUp } = decisionWorker();
  await giveUp(
    decisionOn('old-session', { receivedAt: new Date(Date.now() - 31 * DAY_MS).toISOString() }),
    new KycReferenceUnknownError('old-session'),
  );

  expect((await queueOf()).unappliedDecisionCount).toBe(0);
});
