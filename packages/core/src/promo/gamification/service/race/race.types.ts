import type { Uuid } from '@openora/core/contracts';

export type OpenRace = { id: string; currency: string; eligibleProducts: readonly string[] };

export type RaceWon = {
  userId: Uuid;
  raceId: Uuid;
  raceName: string;
  position: number;
  amount: string;
  currency: string;
  transactionId: string | null;
};
