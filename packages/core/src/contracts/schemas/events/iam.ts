import * as z from 'zod';
import { UuidSchema } from '../common.js';
import { PermissionLevelSchema } from '../iam.js';
import { authContextBase } from './shared.js';

const iamRoleEventBase = z
  .object({ roleId: UuidSchema, actorId: UuidSchema })
  .extend(authContextBase.shape);

const permissionLevelEntries = z.array(
  z.object({ resource: z.string(), level: PermissionLevelSchema }),
);

export const iamEvents = {
  'iam.invitation.created': authContextBase.extend({
    email: z.email(),
    roleId: UuidSchema,
    invitationId: UuidSchema,
    actorId: UuidSchema,
  }),

  'iam.invitation.accepted': authContextBase.extend({
    email: z.email(),
    roleId: UuidSchema,
    invitationId: UuidSchema,
    userId: UuidSchema,
  }),

  'iam.role.created': iamRoleEventBase.extend({
    name: z.string(),
  }),
  'iam.role.updated': iamRoleEventBase.extend({
    name: z.string().optional(),
    previousName: z.string().optional(),
  }),
  'iam.role.deleted': iamRoleEventBase.extend({
    name: z.string().optional(),
  }),
  'iam.role.permissions.changed': iamRoleEventBase.extend({
    before: permissionLevelEntries,
    after: permissionLevelEntries,
  }),
  'iam.role.assigned': iamRoleEventBase.extend({ userId: UuidSchema }),
  'iam.role.revoked': iamRoleEventBase.extend({ userId: UuidSchema }),
} as const;
