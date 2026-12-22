import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { verification } from '../../schema/index.js';
import type { TwoFactorLockoutDeps } from './two-factor.types.js';

const PENDING_2FA_IDENTIFIER_PREFIX = '2fa-';

export function pendingIdentifier(cookieValue: string | undefined): string | undefined {
  if (!cookieValue) {
    return undefined;
  }
  const [identifier = ''] = cookieValue.split('.');
  return identifier.startsWith(PENDING_2FA_IDENTIFIER_PREFIX) ? identifier : undefined;
}

export async function resolvePendingUserId(
  deps: TwoFactorLockoutDeps,
  cookieValue: string | undefined,
): Promise<User['id'] | undefined> {
  const identifier = pendingIdentifier(cookieValue);
  if (!identifier) {
    return undefined;
  }
  const [row] = await deps.drizzle.db
    .select({ value: verification.value })
    .from(verification)
    .where(eq(verification.identifier, identifier))
    .limit(1);
  return row?.value;
}
