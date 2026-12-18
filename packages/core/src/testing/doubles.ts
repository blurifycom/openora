import { vi, type Mock } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import type { AuditWritePort, KycStatusWriter, RgLimitLedgerPort } from '@openora/core/contracts';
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

export const makeRgSpendLedger = (
  spendByPeriodCurrency: Readonly<Record<string, string>>,
): Pick<RgLimitLedgerPort, 'spendFor'> => ({
  spendFor: async (_db, _userId, _type, period, _from, currency) =>
    spendByPeriodCurrency[`${period}:${currency}`] ?? '0',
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
  async fillDateOfBirth(userId, dateOfBirth, tx) {
    const target = (tx as DrizzleDb | undefined) ?? db.drizzle.db;
    const [filled] = await target
      .update(player)
      .set({ dateOfBirth })
      .where(and(eq(player.userId, userId), isNull(player.dateOfBirth)))
      .returning({ id: player.id });
    return filled?.id ?? null;
  },
});

type AuditEntry = Parameters<AuditWritePort['record']>[0];

export type RecordingAuditWriter = AuditWritePort & { readonly entries: readonly AuditEntry[] };

export function recordingAuditWriter(
  beforeWrite: () => Promise<void> = async () => {},
): RecordingAuditWriter {
  const entries: AuditEntry[] = [];
  const write = async (written: readonly AuditEntry[]) => {
    await beforeWrite();
    entries.push(...written);
  };
  return {
    entries,
    auditedTopics: new Set<string>(),
    record: (entry) => write([entry]),
    recordInTransaction: (_tx, entry) => write([entry]),
    recordManyInTransaction: (_tx, written) => write(written),
  };
}
