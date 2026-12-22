import { reverifyOnDeposit } from '../kyc-staff/reverify-on-deposit.js';
import { applyKycExemption } from '../kyc-staff/apply-kyc-exemption.js';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { queue, UuidSchema, type Uuid } from '@openora/core/contracts';
import {
  createBullMqJobQueue,
  createEventBus,
  createDrizzleOutboxWriter,
  createDrizzleProcessedEventLog,
  createRedisStreamsBroker,
} from '@openora/core/server';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { migrate as migrateIdentity } from '@openora/core/pam/migrate/identity';
import { migrate as migrateProfile } from '@openora/core/pam/migrate/profile';
import {
  createTestDb,
  createTestRedis,
  redisUrlForWorker,
  type TestDb,
  type TestRedis,
} from '@openora/core/testing';
import { migrate } from '../../migrate.js';
import { KycVerificationInProgressError } from '../shared/shared.errors.js';
import { kycSubmitFixture } from './kyc-submit-fixture.js';

const DEPOSIT_TOPIC = 'wallet.deposit.completed';
const WAIT = { timeout: 10_000, interval: 25 };

let db: TestDb;
let redis: TestRedis;
let kyc: ReturnType<typeof kycSubmitFixture>;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrateIdentity, migrateProfile, migrate]);
  redis = await createTestRedis();
  kyc = kycSubmitFixture(db);
});

afterEach(async () => {
  await Promise.all([db.drop(), redis.quit()]);
});

it('re-delivers a deposit that met a live submission, and repeats no other handler', async () => {
  const userId = await kyc.seedPlayer('approved');
  const { vendor, service, outcome } = await kyc.submitHeld(userId);
  const events = createEventBus({
    broker: createRedisStreamsBroker(redis.client, {
      serviceName: randomUUID(),
      startId: '0',
      reclaim: { intervalMs: 50, minIdleMs: 50 },
    }),
    outbox: createDrizzleOutboxWriter(),
    processedEvents: createDrizzleProcessedEventLog({ db: db.drizzle.db }),
  });
  const reverify = vi.fn(() => reverifyOnDeposit(service, userId));
  const sibling = vi.fn();
  const subscriptions = [
    events.on(DEPOSIT_TOPIC, reverify, { consumer: 'compliance' }),
    events.on(DEPOSIT_TOPIC, sibling, { consumer: 'compliance#1' }),
  ];

  try {
    events.emit(DEPOSIT_TOPIC, {
      userId,
      playerId: null,
      transactionId: randomUUID(),
      amount: '1500.00',
      currency: 'EUR',
    });
    await vi.waitFor(() => expect(reverify).toHaveBeenCalled(), WAIT);
    await expect(reverify.mock.results[0]?.value).rejects.toBeInstanceOf(
      KycVerificationInProgressError,
    );
    expect(await kyc.verifications(userId)).toEqual([]);

    vendor.reject(new Error('vendor unavailable'));
    await expect(outcome).rejects.toThrow('vendor unavailable');

    await vi.waitFor(
      async () => expect(await kyc.playerStatus(userId)).toBe('resubmission_requested'),
      WAIT,
    );
    expect(await kyc.latest(userId)).toMatchObject({ triggeredBy: 'reverify_threshold' });
    expect(await kyc.verifications(userId)).toHaveLength(1);
    expect(sibling).toHaveBeenCalledTimes(1);
  } finally {
    subscriptions.forEach((unsubscribe) => unsubscribe());
  }
});

it('retries an exemption that met a live submission until it is applied', async () => {
  const userId = await kyc.seedPlayer();
  const { vendor, service, outcome } = await kyc.submitHeld(userId);
  const jobs = createBullMqJobQueue(redisUrlForWorker());
  const exemptions = queue(`kyc-exemption-${randomUUID()}`);
  const exempt = vi.fn((payload: { userId: Uuid }) =>
    applyKycExemption(service, payload.userId, { countryCode: 'MT', reason: 'country_exempt' }),
  );
  jobs.registerWorker({
    queue: exemptions,
    schema: z.object({ userId: UuidSchema }),
    handler: ({ payload }) => exempt(payload),
  });

  try {
    await jobs.enqueue(
      exemptions,
      { userId },
      { attempts: 10, backoff: { type: 'exponential', delayMs: 50 } },
    );
    await vi.waitFor(() => expect(exempt).toHaveBeenCalled(), WAIT);
    await expect(exempt.mock.results[0]?.value).rejects.toBeInstanceOf(
      KycVerificationInProgressError,
    );
    expect(await kyc.verifications(userId)).toEqual([]);

    vendor.reject(new Error('vendor unavailable'));
    await expect(outcome).rejects.toThrow('vendor unavailable');

    await vi.waitFor(async () => expect(await kyc.playerStatus(userId)).toBe('approved'), WAIT);
    expect(await kyc.latest(userId)).toMatchObject({ triggeredBy: 'exemption' });
    expect(await kyc.verifications(userId)).toHaveLength(1);
  } finally {
    await jobs.close();
  }
});
