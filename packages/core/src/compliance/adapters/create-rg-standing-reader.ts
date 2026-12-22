import {
  foldAsync,
  moneyCompare,
  sumInPivot,
  type DrizzleService,
  type DrizzleTx,
} from '@openora/core/server';
import {
  DAY_MS,
  MAX_RG_STANDING_WINDOWS,
  MAX_RG_STANDING_WINDOW_DAYS,
  type ExchangeRateReader,
  type PlayEligibilityPort,
  type RgStanding,
  type RgStandingReader,
  type RgStandingWindow,
  type User,
  type WalletReader,
  type WalletWindowMetric,
  type WalletWindowTotals,
} from '@openora/core/contracts';
import { readActiveFlags } from '../service/rg-standing/read-active-flags.js';
import { readExclusionFacts } from '../service/rg-standing/read-exclusion-facts.js';
import { readStandingLimits } from '../service/rg-standing/read-standing-limits.js';
import { readPlayerCurrency } from '../service/rg-standing/read-player-currency.js';

export type RgStandingReaderDeps = {
  drizzle: DrizzleService;
  eligibility: PlayEligibilityPort;
  rates: ExchangeRateReader;
  walletReader: WalletReader;
  pivotCurrency: string;
};

function assertWindowDays(windowDays: readonly number[]): void {
  if (windowDays.length > MAX_RG_STANDING_WINDOWS) {
    throw new RangeError(`windowDays takes at most ${MAX_RG_STANDING_WINDOWS} windows`);
  }
  const valid = (days: number) =>
    Number.isInteger(days) && days >= 1 && days <= MAX_RG_STANDING_WINDOW_DAYS;
  if (!windowDays.every(valid)) {
    throw new RangeError(
      `each window must be a whole number of days from 1 to ${MAX_RG_STANDING_WINDOW_DAYS}`,
    );
  }
}

type StandingFacts = Omit<RgStanding, 'restricted' | 'pivotCurrency' | 'windows'> & {
  money: WalletWindowTotals[];
};

async function readStandingFacts(
  tx: DrizzleTx,
  walletReader: WalletReader,
  { userId, now, windowStarts }: { userId: User['id']; now: Date; windowStarts: readonly Date[] },
): Promise<StandingFacts | null> {
  const playerCurrency = await readPlayerCurrency(tx, userId);
  if (playerCurrency === null) {
    return null;
  }
  return {
    ...(await readExclusionFacts(tx, userId, now)),
    activeFlags: await readActiveFlags(tx, userId),
    limits: await readStandingLimits(tx, userId, playerCurrency, now),
    money: await walletReader.getMoneyByWindow(userId, windowStarts, tx),
  };
}

type WindowPricing = Pick<RgStandingReaderDeps, 'rates' | 'pivotCurrency'> & {
  money: readonly WalletWindowTotals[];
};

function priced(
  { money, pivotCurrency, rates }: WindowPricing,
  metric: WalletWindowMetric,
  index: number,
) {
  const rows = money
    .filter((row) => row.metric === metric)
    .map((row) => ({ currency: row.currency, total: row.totals.at(index) ?? '0' }))
    .filter((row) => moneyCompare(row.total, '0') !== 0);
  return sumInPivot(rows, pivotCurrency, rates);
}

async function windowTotals(
  pricing: WindowPricing,
  index: number,
): Promise<RgStandingWindow['totals']> {
  const deposits = await priced(pricing, 'deposits', index);
  const bets = await priced(pricing, 'bets', index);
  const wins = await priced(pricing, 'wins', index);
  return deposits === null || bets === null || wins === null ? null : { deposits, bets, wins };
}

export const createRgStandingReader = ({
  drizzle,
  eligibility,
  rates,
  walletReader,
  pivotCurrency,
}: RgStandingReaderDeps): RgStandingReader => ({
  async getStanding(userId, { windowDays }) {
    assertWindowDays(windowDays);
    const now = new Date();
    const windowStarts = windowDays.map((days) => new Date(now.getTime() - days * DAY_MS));
    const facts = await drizzle.db.transaction(
      (tx) => readStandingFacts(tx, walletReader, { userId, now, windowStarts }),
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    if (facts === null) {
      return null;
    }
    const { money, ...standing } = facts;
    const restricted = await eligibility.isRestricted(userId);
    const windows = await foldAsync(windowDays.entries(), {
      seed: [] as RgStandingWindow[],
      step: async (done, [index, days]) => [
        ...done,
        { days, totals: await windowTotals({ money, pivotCurrency, rates }, index) },
      ],
    });
    return { restricted, ...standing, pivotCurrency, windows };
  },
});
