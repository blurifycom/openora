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
    .sort(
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

export type DepositComparisonDeps = {
  deps: DepositCompareDeps;
};

export async function compareDeposits(
  deps: DepositComparisonDeps,
  { tag, windowA, windowB, order, limit }: DepositCompareInput,
): Promise<DepositCompare> {
  const [segment] = await deps.deps.segments.describe([tag]);
  if ((segment?.playerCount ?? 0) > DEPOSIT_COMPARE_MAX_SEGMENT) {
    throw new SegmentTooLargeError();
  }
  const rates = deps.deps.rates && withQuoteCache(deps.deps.rates);
  const priced: PricedPlayer[] = [];
  let playersInSegment = 0;
  let unpricedPlayers = 0;
  for await (const playerIds of segmentPages(deps, tag)) {
    playersInSegment += playerIds.length;
    const page = await pricePage(deps, playerIds, { windowA, windowB }, rates);
    priced.push(...page.priced);
    unpricedPlayers += page.unpriced;
  }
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
    pivotCurrency: deps.deps.pivotCurrency,
    totals,
    ...rankDepositChanges(priced, order, limit),
    unpricedPlayers,
  };
}

async function* segmentPages(
  deps: DepositComparisonDeps,
  tag: TagKey,
): AsyncGenerator<Player['id'][]> {
  let after: Player['id'] | undefined;
  let read = 0;
  do {
    const page = await deps.deps.segments.page({
      tags: [tag],
      limit: MAX_PLAYER_SEGMENT_PAGE,
      ...(after === undefined ? {} : { after }),
    });
    read += page.playerIds.length;
    if (read > DEPOSIT_COMPARE_MAX_SEGMENT) {
      throw new SegmentTooLargeError();
    }
    yield page.playerIds;
    after = page.next ?? undefined;
  } while (after !== undefined);
}

async function pricePage(
  deps: DepositComparisonDeps,
  playerIds: readonly Player['id'][],
  windows: { windowA: DepositWindow; windowB: DepositWindow },
  rates: ExchangeRateReader | undefined,
) {
  const userIdByPlayer = await userIdsOfPlayers(deps.deps.identity, playerIds);
  const rowsByUser = groupByUser(await depositsOf(deps, [...userIdByPlayer.values()], windows));
  const priced: PricedPlayer[] = [];
  let unpriced = 0;
  for (const [playerId, userId] of userIdByPlayer) {
    const rows = rowsByUser.get(userId);
    if (!rows) {
      continue;
    }
    const [depositsA, depositsB] = await Promise.all([
      priceInPivot(
        deps,
        rows.map((row) => ({ currency: row.currency, total: row.depositsA })),
        rates,
      ),
      priceInPivot(
        deps,
        rows.map((row) => ({ currency: row.currency, total: row.depositsB })),
        rates,
      ),
    ]);
    if (depositsA === null || depositsB === null) {
      unpriced += 1;
      continue;
    }
    priced.push({ playerId, depositsA, depositsB, change: moneySubtract(depositsB, depositsA) });
  }
  return { priced, unpriced };
}

function priceInPivot(
  deps: DepositComparisonDeps,
  rows: readonly { currency: string; total: string }[],
  rates: ExchangeRateReader | undefined,
) {
  return pricedInPivot(rows, deps.deps.pivotCurrency, rates);
}

async function depositsOf(
  deps: DepositComparisonDeps,
  userIds: readonly User['id'][],
  { windowA, windowB }: { windowA: DepositWindow; windowB: DepositWindow },
): Promise<DepositRow[]> {
  if (userIds.length === 0) {
    return [];
  }
  const sumIn = (window: DepositWindow) =>
    sql<string>`coalesce(sum(${walletTransaction.amount}) filter (where ${inWindow(window)}), 0)`;
  return deps.deps.drizzle.db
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
