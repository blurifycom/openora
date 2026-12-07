import { ADMIN_PERMISSION_RESOLVER, ADMIN_SECURITY_POLICY } from '@openora/core/contracts';
import type { CoreTokenCatalog } from '../runtime/core-token-catalog.js';
import type { HostControl } from './service-placement.js';

export const ADMIN_GUARD_CONTROLS = [
  {
    owner: 'AdminGuard',
    port: ADMIN_PERMISSION_RESOLVER,
    boundBy: 'iam',
    without:
      'grants come from the static role table, so an admin whose role was revoked still acts',
  },
  {
    owner: 'AdminGuard',
    port: ADMIN_SECURITY_POLICY,
    boundBy: 'identity',
    without: 'admins skip the 2FA enrolment and session-integrity checks',
  },
] as const satisfies readonly HostControl<CoreTokenCatalog>[];
