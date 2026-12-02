import { vi, type Mock } from 'vitest';
import type { AuditWritePort } from '@openora/core/contracts';
import type { EventBus } from '@openora/core/server';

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
