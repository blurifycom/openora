import type { User } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { usersWithoutMcpAccess } from '../../shared/admin-grants.js';
import { lockSuperAdminManagement } from '../../shared/super-admin-retention.js';
import {
  lockMcpTokensForRevocation,
  revokeMcpTokensForUsers,
} from '../mcp-token/revoke-mcp-token.js';
import type { IamDeps, Caller } from './deps.js';

export function changeGrants<T>(
  deps: IamDeps,
  caller: Caller,
  change: (tx: DrizzleTx) => Promise<{ result: T; affectedUserIds: readonly User['id'][] }>,
  { superAdminManagement = false }: { superAdminManagement?: boolean } = {},
) {
  return deps.drizzle.db.transaction(async (tx) => {
    if (superAdminManagement) {
      await lockSuperAdminManagement(tx);
    }
    await lockMcpTokensForRevocation(tx);
    const { result, affectedUserIds } = await change(tx);
    if (affectedUserIds.length > 0) {
      await revokeMcpTokensForUsers(
        deps.mcpTokens,
        {
          userIds: await usersWithoutMcpAccess(tx, affectedUserIds),
          reason: 'admin_role_removed',
          actorId: caller.userId,
          ip: caller.ip,
          userAgent: caller.userAgent,
        },
        tx,
      );
    }
    return result;
  });
}
