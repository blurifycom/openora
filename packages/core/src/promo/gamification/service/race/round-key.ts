import { promoRaceRoundWager } from '../../schema/index.js';

export const ROUND_KEY = [
  promoRaceRoundWager.raceId,
  promoRaceRoundWager.userId,
  promoRaceRoundWager.providerName,
  promoRaceRoundWager.currency,
  promoRaceRoundWager.externalRoundId,
];
