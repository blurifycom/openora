import type { AuditWritePort } from '@openora/core/contracts';

export type AuditActorType = Parameters<AuditWritePort['recordInTransaction']>[1]['actorType'];
