import { sql } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';

const CONFIG_SPACE = 'sportsbook:config';

const PLAYER_SPACE = 'sportsbook:player';

const BET_SPACE = 'sportsbook:bet';

async function lockConfig(tx: DrizzleTx, mode: 'shared' | 'exclusive'): Promise<void> {
  await (mode === 'shared'
    ? tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext(${CONFIG_SPACE}), 0)`)
    : tx.execute(sql`select pg_advisory_xact_lock(hashtext(${CONFIG_SPACE}), 0)`));
}

async function lockPlayer(tx: DrizzleTx, userId: Uuid): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${PLAYER_SPACE}), hashtext(${userId}))`,
  );
}

async function lockBet(
  tx: DrizzleTx,
  provider: SportsbookBetRow['provider'],
  providerBetId: SportsbookBetRow['providerBetId'],
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${BET_SPACE}), hashtext(${`${provider}:${providerBetId}`}))`,
  );
}

export const sportsbookLocks = { lockConfig, lockPlayer, lockBet };
