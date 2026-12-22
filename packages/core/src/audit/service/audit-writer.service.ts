import type { DrizzleService, DrizzleTx } from '@openora/core/server';
import type { AuditWritePort } from '@openora/core/contracts';
import { enqueueAuditInTransaction, enqueueManyAuditInTransaction } from './audit.service.js';

export function auditOutboxWriter(drizzle: DrizzleService): AuditWritePort {
  return {
    record: (entry) => drizzle.db.transaction((tx) => enqueueAuditInTransaction(tx, entry)),
    recordInTransaction: (tx, entry) => enqueueAuditInTransaction(tx as DrizzleTx, entry),
    recordManyInTransaction: (tx, entries) =>
      enqueueManyAuditInTransaction(tx as DrizzleTx, entries),
  };
}
