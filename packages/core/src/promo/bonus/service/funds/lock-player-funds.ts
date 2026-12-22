import { asc, and, inArray } from 'drizzle-orm';
import type {
  PromoConfig,
  LockedFundsArgs,
  LockedFunds,
  ReadLockedFundsArgs,
} from '@openora/core/contracts';
import type { DrizzleTx, DrizzleDb } from '@openora/core/server';
import { promoGrant } from '../../schema/index.js';
import { lockedFundsOf } from '../shared/fund-bucket.js';
import { isLiveGrantIn, isLiveGrantOf } from '../shared/is-live-grant-in.js';
import type { GrantLifecycleDeps } from '../shared/deps.js';

const LOCK_COLUMNS = {
  currency: promoGrant.currency,
  source: promoGrant.source,
  terms: promoGrant.terms,
  unlinked: promoGrant.unlinkedCash,
  linked: promoGrant.linkedCash,
};

export type FundLockDeps = {
  lifecycle: GrantLifecycleDeps;
  settings: PromoConfig['bonus'];
};

export async function lockPlayerFunds(
  tx: DrizzleTx,
  { userId, currency, realBalance }: LockedFundsArgs,
): Promise<LockedFunds> {
  const live = await tx
    .select(LOCK_COLUMNS)
    .from(promoGrant)
    .where(isLiveGrantIn(userId, currency))
    .orderBy(asc(promoGrant.id))
    .for('share');
  return lockedFundsOf(realBalance, live);
}

export async function readLockedFunds(
  db: DrizzleDb | DrizzleTx,
  { userId, balances }: ReadLockedFundsArgs,
): Promise<LockedFunds[]> {
  if (balances.length === 0) {
    return [];
  }
  const live = await db
    .select(LOCK_COLUMNS)
    .from(promoGrant)
    .where(
      and(
        isLiveGrantOf(userId),
        inArray(
          promoGrant.currency,
          balances.map((balance) => balance.currency),
        ),
      ),
    );
  return balances.map(({ currency, realBalance }) =>
    lockedFundsOf(
      realBalance,
      live.filter((grant) => grant.currency === currency),
    ),
  );
}
