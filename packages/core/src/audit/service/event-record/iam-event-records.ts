import type { DomainEventPayload } from '@openora/core/contracts';
import type { EventRecordMappers, EventRecordOverrides } from './event-record.types.js';

const invitationRecord = (
  p: DomainEventPayload<'iam.invitation.created' | 'iam.invitation.accepted'>,
): EventRecordOverrides => ({
  actorType: 'admin',
  resourceType: 'invitation',
  resourceId: p.invitationId,
});

const roleRecord = (
  p: DomainEventPayload<
    | 'iam.role.created'
    | 'iam.role.updated'
    | 'iam.role.deleted'
    | 'iam.role.permissions.changed'
    | 'iam.role.assigned'
    | 'iam.role.revoked'
  >,
): EventRecordOverrides => ({
  actorType: 'admin',
  actorId: p.actorId,
  resourceType: 'role',
  resourceId: p.roleId,
  before: null,
  after: null,
});

const roleMemberRecord = (
  p: DomainEventPayload<'iam.role.assigned' | 'iam.role.revoked'>,
): EventRecordOverrides => ({ ...roleRecord(p), after: { userId: p.userId } });

export const IAM_EVENT_RECORDS = {
  'iam.invitation.created': (p) => ({
    ...invitationRecord(p),
    actorId: p.actorId,
    after: { email: p.email, roleId: p.roleId },
  }),
  'iam.invitation.accepted': (p) => ({
    ...invitationRecord(p),
    actorId: p.userId,
    after: { email: p.email, roleId: p.roleId, userId: p.userId },
  }),
  'iam.role.created': roleRecord,
  'iam.role.updated': roleRecord,
  'iam.role.deleted': roleRecord,
  'iam.role.permissions.changed': (p) => ({ ...roleRecord(p), before: p.before, after: p.after }),
  'iam.role.assigned': roleMemberRecord,
  'iam.role.revoked': roleMemberRecord,
} satisfies EventRecordMappers<'iam'>;
