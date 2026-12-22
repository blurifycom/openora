import { sql, eq, and, or } from 'drizzle-orm';
import {
  type User,
  type PlayerSegmentReader,
  type IdentityReader,
  type ExchangeRateReader,
  DAY_MS,
  type TagKey,
  type Player,
  MAX_PLAYER_SEGMENT_PAGE,
  userIdsOfPlayers,
} from '@openora/core/contracts';
import {
  makeConflictError,
  DrizzleService,
  moneyCompare,
  moneyDivide,
  moneyScaleBy,
  moneyAdd,
  moneySubtract,
  foldAsync,
  mapConcurrent,
  walkPages,
} from '@openora/core/server';
import {
  DEPOSIT_COMPARE_MAX_SEGMENT,
  type PlayerDepositChange,
  type DepositCompareOrder,
  type DepositWindow,
  type DepositCompareInput,
  type DepositCompare,
} from '../../contract/index.js';
import { walletTransaction, wallet } from '../../schema/index.js';
import { depositedAt } from '../shared/deposited-at.js';
import { withQuoteCache, pricedInPivot } from '../shared/priced-in-pivot.js';

export const SegmentTooLargeError = makeConflictError(
  'SegmentTooLargeError',
  `a deposit comparison reads at most ${DEPOSIT_COMPARE_MAX_SEGMENT} players`,
);

type PricedPlayer = Omit<PlayerDepositChange, 'changePct'>;

type DepositRow = { userId: User['id']; currency: string; depositsA: string; depositsB: string };

export type DepositCompareDeps = {
  drizzle: DrizzleService;
  segments: PlayerSegmentReader;
  identity: IdentityReader;
  rates: ExchangeRateReader | undefined;
  pivotCurrency: string;
};

export function changePercent({ depositsA, change }: PricedPlayer): number | null {
  if (moneyCompare(depositsA, '0') === 0) {
    return null;
  }
  const percent = Number(moneyDivide(moneyScaleBy(change, '100'), depositsA));
  return (Math.sign(percent) * Math.round(Math.abs(percent) * 10)) / 10;
}

export function rankDepositChanges(
  players: readonly PricedPlayer[],
  order: DepositCompareOrder,
  limit: number,
) {
  const direction = order === 'largest_drop' ? -1 : 1;
  const moved = players
    .filter((player) => moneyCompare(player.change, '0') === direction)
    .toSorted(
      (left, right) =>
        direction * moneyCompare(right.change, left.change) ||
        left.playerId.localeCompare(right.playerId),
    );
  return {
    players: moved
      .slice(0, limit)
      .map((player) => ({ ...player, changePct: changePercent(player) })),
    truncated: moved.length > limit,
  };
}

export function groupByUser(rows: readonly DepositRow[]): Map<User['id'], DepositRow[]> {
  const byUser = new Map<User['id'], DepositRow[]>();
  for (const row of rows) {
    byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row]);
  }
  return byUser;
}

const startOf = (isoDay: string) => new Date(isoDay);

const endOf = (isoDay: string) => new Date(Date.parse(isoDay) + DAY_MS);

function inWindow({ from, to }: DepositWindow) {
  return sql`${depositedAt()} >= ${startOf(from)}::timestamptz and ${depositedAt()} < ${endOf(to)}::timestamptz`;
}

export async function compareDeposits(
  deps: DepositCompareDeps,
  { tag, windowA, windowB, order, limit }: DepositCompareInput,
): Promise<DepositCompare> {
  const [segment] = await deps.segments.describe([tag]);
  if ((segment?.playerCount ?? 0) > DEPOSIT_COMPARE_MAX_SEGMENT) {
    throw new SegmentTooLargeError();
  }
  const rates = deps.rates && withQuoteCache(deps.rates);
  const nobody: PricedPlayer[] = [];
  const { playersInSegment, priced, unpricedPlayers } = await foldAsync(segmentPages(deps, tag), {
    seed: { playersInSegment: 0, priced: nobody, unpricedPlayers: 0 },
    step: async (read, { playerIds }) => {
      const playersInSegment = read.playersInSegment + playerIds.length;
      if (playersInSegment > DEPOSIT_COMPARE_MAX_SEGMENT) {
        throw new SegmentTooLargeError();
      }
      const page = await pricePage(deps, playerIds, { windowA, windowB }, rates);
      return {
        playersInSegment,
        priced: [...read.priced, ...page.priced],
        unpricedPlayers: read.unpricedPlayers + page.unpriced,
      };
    },
  });
  const totals = priced.reduce(
    (sum, player) => ({
      windowA: moneyAdd(sum.windowA, player.depositsA),
      windowB: moneyAdd(sum.windowB, player.depositsB),
    }),
    { windowA: '0', windowB: '0' },
  );
  return {
    tag,
    playersInSegment,
    pivotCurrency: deps.pivotCurrency,
    totals,
    ...rankDepositChanges(priced, order, limit),
    unpricedPlayers,
  };
}

function segmentPages(deps: DepositCompareDeps, tag: TagKey) {
  return walkPages({
    read: (after: Player['id'] | null) =>
      deps.segments.page({
        tags: [tag],
        limit: MAX_PLAYER_SEGMENT_PAGE,
        ...(after === null ? {} : { after }),
      }),
    next: (page) => page.next,
  });
}

async function pricePage(
  deps: DepositCompareDeps,
  playerIds: readonly Player['id'][],
  windows: { windowA: DepositWindow; windowB: DepositWindow },
  rates: ExchangeRateReader | undefined,
) {
  const userIdByPlayer = await userIdsOfPlayers(deps.identity, playerIds);
  const rowsByUser = groupByUser(await depositsOf(deps, [...userIdByPlayer.values()], windows));
  const depositors = [...userIdByPlayer].flatMap(([playerId, userId]) => {
    const rows = rowsByUser.get(userId);
    return rows ? [{ playerId, rows }] : [];
  });
  const players = await mapConcurrent(depositors, 1, async ({ playerId, rows }) => {
    const [depositsA, depositsB] = await Promise.all([
      pricedInPivot(
        rows.map((row) => ({ currency: row.currency, total: row.depositsA })),
        deps.pivotCurrency,
        rates,
      ),
      pricedInPivot(
        rows.map((row) => ({ currency: row.currency, total: row.depositsB })),
        deps.pivotCurrency,
        rates,
      ),
    ]);
    return depositsA === null || depositsB === null
      ? null
      : { playerId, depositsA, depositsB, change: moneySubtract(depositsB, depositsA) };
  });
  const priced = players.filter((player) => player !== null);
  return { priced, unpriced: players.length - priced.length };
}

async function depositsOf(
  deps: DepositCompareDeps,
  userIds: readonly User['id'][],
  { windowA, windowB }: { windowA: DepositWindow; windowB: DepositWindow },
): Promise<DepositRow[]> {
  if (userIds.length === 0) {
    return [];
  }
  const sumIn = (window: DepositWindow) =>
    sql<string>`coalesce(sum(${walletTransaction.amount}) filter (where ${inWindow(window)}), 0)`;
  return deps.drizzle.db
    .select({
      userId: wallet.userId,
      currency: walletTransaction.currency,
      depositsA: sumIn(windowA),
      depositsB: sumIn(windowB),
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(
      and(
        sql`${wallet.userId} = ANY(${sql.param([...userIds])}::uuid[])`,
        eq(walletTransaction.type, 'deposit'),
        eq(walletTransaction.status, 'completed'),
        or(inWindow(windowA), inWindow(windowB)),
      ),
    )
    .groupBy(wallet.userId, walletTransaction.currency);
}
