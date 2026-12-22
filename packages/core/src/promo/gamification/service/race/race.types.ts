import type {
  ExchangeRateReader,
  AuditWritePort,
  IdentityReader,
  Uuid,
} from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';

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

export type RaceDeps = {
  drizzle: DrizzleService;
  rates: ExchangeRateReader;
  logger: { warn: (context: object, message: string) => void };
  identity: IdentityReader;
};

export type RaceAdminDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
};
