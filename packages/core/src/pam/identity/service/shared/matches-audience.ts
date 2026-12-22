import type { LoginAudience } from '@openora/core/contracts';
import { isStaffRole } from '@openora/core/server';

export function matchesAudience(role: string, audience: LoginAudience): boolean {
  return isStaffRole(role) === (audience === 'staff');
}
