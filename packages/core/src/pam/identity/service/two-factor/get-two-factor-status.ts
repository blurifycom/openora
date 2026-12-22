import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import type { TwoFactorStatus } from '@openora/core/contracts';
import { type NodeHeaders, maskEmail } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { user } from '../../schema/index.js';
import { countRemainingBackupCodes } from './count-remaining-backup-codes.js';
import { currentUserId } from '../shared/current-user-id.js';
import type { IdentityDeps } from '../shared/deps.js';
import { UserNotFoundError } from '../shared/shared.errors.js';
import { maskPhone } from './two-factor-delivery.service.js';

export async function getTwoFactorStatus(
  deps: IdentityDeps,
  reqHeaders: NodeHeaders,
): Promise<TwoFactorStatus> {
  const headers = nodeHeadersToHeaders(reqHeaders);
  const userId = await currentUserId(deps, headers);
  if (!userId) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in' });
  }
  const [row] = await deps.drizzle.db
    .select({
      email: user.email,
      phoneNumber: user.phoneNumber,
      phoneVerified: user.phoneVerified,
      twoFactorEnabled: user.twoFactorEnabled,
      twoFactorMethod: user.twoFactorMethod,
    })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (!row) {
    throw new UserNotFoundError(userId);
  }
  const enabled = row.twoFactorEnabled ?? false;
  return {
    enabled,
    method: enabled ? (row.twoFactorMethod ?? null) : null,
    maskedEmail: maskEmail(row.email),
    maskedPhone: row.phoneVerified && row.phoneNumber ? maskPhone(row.phoneNumber) : null,
    backupCodesRemaining: enabled ? await countRemainingBackupCodes(deps.auth, userId) : null,
  };
}
