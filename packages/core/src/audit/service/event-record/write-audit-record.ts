import type { EventEnvelope } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import {
  enqueueAuditInTransaction,
  enqueueEventAuditInTransaction,
} from '../outbox/enqueue-audit-in-transaction.js';
import type { RecordInput } from '../outbox/outbox-entry.js';

export function writeAuditRecord(db: DrizzleDb, record: RecordInput, envelope?: EventEnvelope) {
  return db.transaction((tx) =>
    envelope
      ? enqueueEventAuditInTransaction(tx, record, envelope)
      : enqueueAuditInTransaction(tx, record),
  );
}
