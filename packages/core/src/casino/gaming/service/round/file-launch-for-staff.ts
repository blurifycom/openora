import type { DrizzleTx } from '@openora/core/server';
import type { GamingDeps } from '../shared/deps.js';
import type { StakedRound } from './cancel-refused-round.js';
import { INTERNAL_ROUND_PROVIDER } from './internal-round-provider.js';

export function fileLaunchForStaff(
  { walletCommands }: Pick<GamingDeps, 'walletCommands'>,
  tx: DrizzleTx,
  round: Omit<StakedRound, 'userId'>,
  cause: string,
) {
  return walletCommands.reportUnconfirmedLaunch(tx, {
    amount: round.betAmount,
    currency: round.currency,
    providerName: INTERNAL_ROUND_PROVIDER,
    externalRoundId: round.id,
    transactionId: round.stakeTransactionId,
    cause,
  });
}
