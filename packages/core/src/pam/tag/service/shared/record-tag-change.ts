import type { DomainEventPayload } from '@openora/core/contracts';
import { DrizzleTx } from '@openora/core/server';
import { SYSTEM_ACTOR_ID } from '../../contract/index.js';
import type { TagDeps } from './deps.js';

type TagPlayerChange = DomainEventPayload<'tag.player.assigned'>;

export function tagChangeAuditEntry(
  action: 'tag.player.assigned' | 'tag.player.removed',
  change: TagPlayerChange,
) {
  return {
    actorType: change.actorId === SYSTEM_ACTOR_ID ? ('system' as const) : ('admin' as const),
    actorId: change.actorId,
    action,
    resourceType: 'player',
    resourceId: change.playerId,
    after: { tagKey: change.tagKey, reason: change.reason },
    ip: change.ip ?? null,
    userAgent: change.userAgent ?? null,
  };
}

export async function recordTagChange(
  deps: TagDeps,
  trx: DrizzleTx,
  action: 'tag.player.assigned' | 'tag.player.removed',
  change: TagPlayerChange,
) {
  await deps.audit.recordInTransaction(trx, tagChangeAuditEntry(action, change));
  return { ...change, auditRecorded: true as const };
}
