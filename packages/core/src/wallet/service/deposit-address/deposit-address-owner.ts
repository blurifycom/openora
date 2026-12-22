import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { unionAll } from 'drizzle-orm/pg-core';
import type { User } from '@openora/core/contracts';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { walletDepositAddress } from '../../schema/index.js';
import { AmbiguousDepositAddressError } from '../deposit/deposit.errors.js';
import type { DepositAddressTarget } from '../deposit/deposit.types.js';
import type { WalletDeps } from '../shared/deps.js';

const depositAddressMatch = ({ address, network, tag }: DepositAddressTarget) =>
  and(
    eq(walletDepositAddress.address, address),
    tag === undefined ? isNull(walletDepositAddress.tag) : eq(walletDepositAddress.tag, tag),
    network === undefined
      ? undefined
      : or(eq(walletDepositAddress.network, network), isNull(walletDepositAddress.network)),
  );

export async function depositAddressOwner(
  deps: WalletDeps,
  target: DepositAddressTarget,
): Promise<User['id'] | undefined> {
  return (await findDepositAddressByAddress(deps, target))?.userId;
}

export async function findAttributableDepositAddress(
  deps: WalletDeps,
  target: DepositAddressTarget,
) {
  try {
    return await findDepositAddressByAddress(deps, target);
  } catch (err) {
    if (err instanceof AmbiguousDepositAddressError) {
      return undefined;
    }
    throw err;
  }
}

export function depositAddressRows(
  deps: WalletDeps,
  target: DepositAddressTarget,
  db: DrizzleDb | DrizzleTx = deps.drizzle.db,
) {
  return db.select().from(walletDepositAddress).where(depositAddressMatch(target));
}

export async function depositAddressOwners(
  deps: WalletDeps,
  targets: readonly Omit<DepositAddressTarget, 'currency'>[],
): Promise<(User['id'] | null)[]> {
  const keyOf = ({ address, tag, network }: Omit<DepositAddressTarget, 'currency'>) =>
    JSON.stringify([address, tag ?? null, network ?? null]);
  const unique = [...new Map(targets.map((target) => [keyOf(target), target])).values()];
  const [first, second, ...rest] = unique.map((target, index) =>
    deps.drizzle.db
      .select({
        index: sql<number>`${index}::int`.as('index'),
        userId: walletDepositAddress.userId,
      })
      .from(walletDepositAddress)
      .where(depositAddressMatch(target)),
  );
  const rows = !first ? [] : !second ? await first : await unionAll(first, second, ...rest);
  const users = unique.map(() => new Set<User['id']>());
  for (const { index, userId } of rows) {
    users[index]?.add(userId);
  }
  const ownerByKey = new Map(
    unique.map((target, index) => {
      const [owner, ...others] = users[index] ?? [];
      return [keyOf(target), owner !== undefined && others.length === 0 ? owner : null];
    }),
  );
  return targets.map((target) => ownerByKey.get(keyOf(target)) ?? null);
}

export async function findDepositAddressByAddress(deps: WalletDeps, target: DepositAddressTarget) {
  const { address, network, currency } = target;
  const rows = await depositAddressRows(deps, target);

  const owners = new Set(rows.map((row) => row.userId));
  if (owners.size > 1) {
    throw new AmbiguousDepositAddressError(address, network);
  }
  return (
    rows.find((row) => row.network === network) ??
    rows.find((row) => row.currency.toUpperCase() === currency?.toUpperCase()) ??
    rows[0]
  );
}
