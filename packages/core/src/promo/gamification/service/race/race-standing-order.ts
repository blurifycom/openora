import { desc, asc } from 'drizzle-orm';
import { promoRaceWager } from '../../schema/index.js';

export const RACE_STANDING_ORDER = [
  desc(promoRaceWager.wagered),
  asc(promoRaceWager.updatedAt),
  asc(promoRaceWager.userId),
];
