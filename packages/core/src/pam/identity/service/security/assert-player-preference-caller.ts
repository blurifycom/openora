import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import type { ClientMeta } from '@openora/core/contracts';
import { type NodeHeaders, extractClientMeta } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { user } from '../../schema/index.js';
import { currentUserId } from '../shared/current-user-id.js';
import type { IdentityDeps } from '../shared/deps.js';

export async function assertPlayerPreferenceCaller(
  deps: IdentityDeps,
  reqHeaders: NodeHeaders,
  resource: string,
): Promise<{ userId: string } & ClientMeta> {
  const { ip, userAgent } = extractClientMeta(reqHeaders);
  const userId = await currentUserId(deps, nodeHeadersToHeaders(reqHeaders));
  if (!userId) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in.' });
  }
  const [caller] = await deps.drizzle.db
    .select({ role: user.role })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (caller?.role !== 'player') {
    deps.events.emit('identity.user.unauthorized_access', {
      userId,
      playerId: null,
      resource,
      action: 'set',
      ...(caller?.role ? { role: caller.role } : {}),
      ip,
      userAgent,
    });
    throw new ORPCError('FORBIDDEN', {
      message: 'Only players can set this preference.',
    });
  }
  return { userId, ip, userAgent };
}
