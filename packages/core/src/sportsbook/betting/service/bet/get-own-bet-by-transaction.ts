import { and, eq } from 'drizzle-orm';
import type { User, Uuid } from '@openora/core/contracts';
import { type SportsbookBet, SPORTSBOOK_WALLET_PROVIDER_PREFIX } from '../../contract/index.js';
import { sportsbookBet } from '../../schema/index.js';
import { SportsbookBetNotFoundError } from './bet.errors.js';
import { toBet } from './bet.mappers.js';
import type { BetQueryDeps } from './bet.types.js';

export async function getOwnBetByTransaction(
  deps: BetQueryDeps,
  userId: User['id'],
  transactionId: Uuid,
): Promise<SportsbookBet> {
  const move = await deps.walletReader.findOwnProviderTransaction?.(userId, transactionId);
  const provider = move?.providerName.startsWith(SPORTSBOOK_WALLET_PROVIDER_PREFIX)
    ? move.providerName.slice(SPORTSBOOK_WALLET_PROVIDER_PREFIX.length)
    : null;
  const [row] =
    provider && move?.externalRoundId
      ? await deps.drizzle.db
          .select()
          .from(sportsbookBet)
          .where(
            and(
              eq(sportsbookBet.provider, provider),
              eq(sportsbookBet.providerBetId, move.externalRoundId),
              eq(sportsbookBet.userId, userId),
            ),
          )
      : [];
  if (!row) {
    throw new SportsbookBetNotFoundError(transactionId);
  }
  return toBet(row);
}
