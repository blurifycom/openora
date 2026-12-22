import { eq } from 'drizzle-orm';
import type { WagerReversalArgs, WagerRound } from '@openora/core/contracts';
import { promoRakebackAccrual } from '../../schema/index.js';

export const roundMatch = (
  userId: WagerReversalArgs['userId'],
  currency: string,
  round: WagerRound,
) => [
  eq(promoRakebackAccrual.userId, userId),
  eq(promoRakebackAccrual.providerName, round.providerName),
  eq(promoRakebackAccrual.currency, currency),
  eq(promoRakebackAccrual.externalRoundId, round.externalRoundId),
];
