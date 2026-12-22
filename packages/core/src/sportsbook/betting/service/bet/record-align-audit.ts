import type { SportsbookProviderBetStatus } from '@openora/core/contracts';
import type { DrizzleTx, AdminCaller } from '@openora/core/server';
import type { SportsbookTransactionKind } from '../../contract/index.js';
import type { SportsbookBetRow } from '../../schema/index.js';
import type { AlignDeps } from './bet.types.js';

function betSnapshot(bet: SportsbookBetRow) {
  return {
    status: bet.status,
    version: bet.version,
    result: bet.result,
    payoutTotal: bet.payoutTotal,
  };
}

export async function recordAlignAudit(
  deps: AlignDeps,
  tx: DrizzleTx,
  {
    actor,
    before,
    after,
    step,
    providerStatus,
  }: {
    actor: AdminCaller | null;
    before: SportsbookBetRow;
    after: SportsbookBetRow;
    step: SportsbookTransactionKind | null;
    providerStatus: SportsbookProviderBetStatus;
  },
): Promise<void> {
  await deps.audit.recordInTransaction(tx, {
    actorId: actor?.userId ?? null,
    actorType: actor ? 'admin' : 'system',
    action: 'sportsbook.bet.aligned',
    resourceType: 'sportsbook_bet',
    resourceId: after.id,
    before: betSnapshot(before),
    after: { ...betSnapshot(after), step, providerStatus },
    ip: actor?.ip,
    userAgent: actor?.userAgent,
  });
}
