import type { AuditWritePort } from '@openora/core/contracts';

type AuditEntry = Parameters<AuditWritePort['record']>[0];

export const mock = <T>(partial: object = {}): T => partial as unknown as T;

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
