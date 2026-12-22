import { eq } from 'drizzle-orm';
import {
  type SupportCustomerContext,
  type PlayerStatus,
  normalizeKycStatus,
} from '@openora/core/contracts';
import { type User, user } from '@openora/core/pam/schema/identity';
import { player } from '@openora/core/pam/schema/profile';
import type { DrizzleService } from '@openora/core/server';
import { supportChatCustomer, type SupportChatCustomer } from '../schema/index.js';
import type { SupportChatDeps } from './open-session.service.js';
import { reasonOf } from './provider-reason.service.js';
import { SupportChatSyncFailedError } from './support-chat.errors.js';

type SupportCustomerReading = Omit<SupportCustomerContext, 'accountStatus' | 'syncedAt'> & {
  playerStatus: PlayerStatus;
};

export function accountStatusOf({
  playerStatus,
  isSelfExcluded,
}: SupportCustomerReading): PlayerStatus {
  if (playerStatus === 'suspended' || playerStatus === 'closed') {
    return playerStatus;
  }
  return isSelfExcluded ? 'self_excluded' : playerStatus;
}

function toSupportCustomerContext(
  reading: SupportCustomerReading,
  now: Date,
): SupportCustomerContext {
  return {
    playerId: reading.playerId,
    userId: reading.userId,
    username: reading.username,
    email: reading.email,
    accountStatus: accountStatusOf(reading),
    isSelfExcluded: reading.isSelfExcluded,
    isCoolingOff: reading.isCoolingOff,
    kycStatus: normalizeKycStatus(reading.kycStatus),
    rankName: reading.rankName,
    accountManagerName: reading.accountManagerName,
    activeCurrency: reading.activeCurrency,
    syncedAt: now.toISOString(),
  };
}

const MAX_EXTRA_SYNC_ROUNDS = 2;

class SupportContextNotSettledError extends Error {
  constructor() {
    super(`support context still changing after ${MAX_EXTRA_SYNC_ROUNDS} extra sync rounds`);
    this.name = 'SupportContextNotSettledError';
  }
}

const withoutSyncedAt = (context: SupportCustomerContext) =>
  JSON.stringify({ ...context, syncedAt: null });

async function syncUntilSettled(
  first: SupportCustomerContext,
  read: () => Promise<SupportCustomerContext | null>,
  write: (context: SupportCustomerContext) => Promise<void>,
): Promise<void> {
  let context = first;
  for (let round = 0; ; round++) {
    await write(context);
    const current = await read();
    if (!current || withoutSyncedAt(current) === withoutSyncedAt(context)) {
      return;
    }
    if (round === MAX_EXTRA_SYNC_ROUNDS) {
      throw new SupportContextNotSettledError();
    }
    context = current;
  }
}

export async function hasLinkedCustomer(
  drizzle: DrizzleService,
  userId: User['id'],
): Promise<boolean> {
  const [row] = await drizzle.db
    .select({ playerId: supportChatCustomer.playerId })
    .from(supportChatCustomer)
    .innerJoin(player, eq(player.id, supportChatCustomer.playerId))
    .where(eq(player.userId, userId))
    .limit(1);
  return row !== undefined;
}

export async function syncSupportCustomer(
  deps: SupportChatDeps,
  userId: User['id'],
): Promise<void> {
  const linked = await readLinkedContext(deps, userId);
  if (!linked) {
    return;
  }
  await syncUntilSettled(
    linked.context,
    async () => (await readLinkedContext(deps, userId))?.context ?? null,
    async (context) => {
      try {
        await deps.provider.syncCustomer(linked.customerId, context);
      } catch (err) {
        throw new SupportChatSyncFailedError(reasonOf(err));
      }
    },
  );
}

async function readLinkedContext(
  deps: SupportChatDeps,
  userId: User['id'],
): Promise<{
  customerId: SupportChatCustomer['providerCustomerId'];
  context: SupportCustomerContext;
} | null> {
  const [row] = await deps.drizzle.db
    .select({
      customerId: supportChatCustomer.providerCustomerId,
      playerId: player.id,
      userId: player.userId,
      username: user.username,
      email: user.email,
      playerStatus: player.status,
      kycStatus: player.kycStatus,
    })
    .from(supportChatCustomer)
    .innerJoin(player, eq(player.id, supportChatCustomer.playerId))
    .innerJoin(user, eq(user.id, player.userId))
    .where(eq(player.userId, userId))
    .limit(1);
  if (!row) {
    return null;
  }
  const { customerId, ...reading } = row;
  const [exclusions, { activeCurrency }, accountManager, rankName] = await Promise.all([
    deps.rgExclusionReader.getExclusionState(userId),
    deps.walletReader.getBalances(userId),
    deps.accountManagerReader?.getByPlayerUserId(userId) ?? null,
    deps.rankReader.getRankName(userId),
  ]);
  return {
    customerId,
    context: toSupportCustomerContext(
      {
        ...reading,
        ...exclusions,
        rankName,
        activeCurrency,
        accountManagerName: accountManager?.name ?? null,
      },
      new Date(),
    ),
  };
}
