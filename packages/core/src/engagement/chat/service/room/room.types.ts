import type { AuditWritePort } from '@openora/core/contracts';

export type ChatAuditActorType = Parameters<AuditWritePort['recordInTransaction']>[1]['actorType'];
