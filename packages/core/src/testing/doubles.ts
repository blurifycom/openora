import { vi, type Mock } from 'vitest';
import { eq } from 'drizzle-orm';
import type { AuditWritePort, KycStatusWriter } from '@openora/core/contracts';
import type { DrizzleDb, EventBus } from '@openora/core/server';
import { player } from '../pam/profile/schema/index.js';
import type { TestDb } from './real-infra.js';

export const mock = <T>(partial: object = {}): T => partial as unknown as T;

export type MockedEventBus = EventBus & { emit: Mock; on: Mock; emitInTransaction: Mock };

export const makeEventBus = (): MockedEventBus =>
  mock<MockedEventBus>({ emit: vi.fn(), on: vi.fn(), emitInTransaction: vi.fn() });

export const makeAuditWriter = (): AuditWritePort & {
  record: Mock;
  recordInTransaction: Mock;
  recordManyInTransaction: Mock;
} => ({
  auditedTopics: new Set<string>(),
  record: vi.fn(async () => undefined),
  recordInTransaction: vi.fn(async () => undefined),
  recordManyInTransaction: vi.fn(async () => undefined),
});

export const makeKycStatusWriter = (db: TestDb): KycStatusWriter => ({
  async setStatus(userId, status, _opts, tx) {
    const target = (tx as DrizzleDb | undefined) ?? db.drizzle.db;
    const [before] = await target
      .select({ id: player.id, kycStatus: player.kycStatus })
      .from(player)
      .where(eq(player.userId, userId))
      .for('update');
    if (!before || before.kycStatus === status) {
      return null;
    }
    await target.update(player).set({ kycStatus: status }).where(eq(player.userId, userId));
    return { playerId: before.id, previousStatus: before.kycStatus };
  },
});
