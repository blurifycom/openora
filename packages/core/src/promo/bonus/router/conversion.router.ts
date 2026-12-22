import type { AdminGuard } from '@openora/core/server';
import { randomUUID } from 'node:crypto';
import type { BonusBalanceUpdate } from '../contract/index.js';
import { convertTransferGrants } from '../service/conversion/convert-transfer-grants.js';
import { bonusBalanceChannel } from '../service/shared/bonus-balance-channel.js';
import type { BonusRouterOs, BonusRouterDeps } from './shared.js';

export function conversionAdminRouter(
  os: BonusRouterOs,
  { conversion, realtime }: BonusRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    convertTransferGrants: os.admin.grants.convertTransferGrants.handler(
      async ({ input, context }) => {
        const { userId } = await adminGuard.assertSuperAdmin(context, {
          resource: 'bonus',
          action: 'convert-transfer-grants',
        });
        const result = await convertTransferGrants(conversion, input, {
          id: userId,
          meta: context.clientMeta,
        });
        if (!input.dryRun) {
          for (const grant of result.converted) {
            await Promise.resolve(
              realtime.publish(bonusBalanceChannel(grant.userId), {
                eventId: randomUUID(),
                currency: grant.currency,
                reason: 'completed',
              } satisfies BonusBalanceUpdate),
            ).catch(() => undefined);
          }
        }
        return result;
      },
    ),
  };
}
