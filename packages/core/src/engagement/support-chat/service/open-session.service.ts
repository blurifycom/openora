import { eq } from 'drizzle-orm';
import {
  type AuditWritePort,
  type IdentityReader,
  type WalletReader,
  type PlayerRankReader,
  type RgExclusionReader,
  type PlayerAccountManagerReader,
  type SupportChatProvider,
  type ClientMeta,
  type SupportChatCustomerToken,
  SupportChatCustomerTokenSchema,
} from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import type { Player } from '@openora/core/pam/schema/profile';
import { createLogger, type DrizzleService, type EventBus } from '@openora/core/server';
import { type SupportChatCustomer, supportChatCustomer } from '../schema/index.js';
import { type ProviderFailureReason, reasonOf } from './provider-reason.service.js';
import {
  SupportChatPlayerNotFoundError,
  SupportChatLinkMissingError,
  SupportChatUnavailableError,
} from './support-chat.errors.js';

export const supportChatLogger = createLogger('support-chat');

export type SupportChatDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  events: EventBus;
  identityReader: IdentityReader;
  walletReader: WalletReader;
  rankReader: PlayerRankReader;
  rgExclusionReader: RgExclusionReader;
  accountManagerReader?: PlayerAccountManagerReader;
  provider: SupportChatProvider;
  scheduleSync: (userId: User['id']) => Promise<void>;
};

export async function openSupportSession(
  deps: SupportChatDeps,
  userId: User['id'],
  clientMeta: ClientMeta,
): Promise<SupportChatCustomerToken> {
  const playerId = await deps.identityReader.getPlayerIdByUserId(userId);
  if (!playerId) {
    throw new SupportChatPlayerNotFoundError(userId);
  }
  const customerId = await findCustomerId(deps, playerId);
  if (!customerId) {
    return linkNewCustomer(deps, userId, playerId, clientMeta);
  }
  const token = await issueCustomerToken(deps, playerId, customerId);
  await deps
    .scheduleSync(userId)
    .catch((err: unknown) =>
      supportChatLogger.error({ err, userId }, 'support-chat sync not enqueued on session open'),
    );
  return token;
}

async function findCustomerId(
  deps: SupportChatDeps,
  playerId: Player['id'],
): Promise<SupportChatCustomer['providerCustomerId'] | null> {
  const [row] = await deps.drizzle.db
    .select({ providerCustomerId: supportChatCustomer.providerCustomerId })
    .from(supportChatCustomer)
    .where(eq(supportChatCustomer.playerId, playerId))
    .limit(1);
  return row?.providerCustomerId ?? null;
}

async function linkNewCustomer(
  deps: SupportChatDeps,
  userId: User['id'],
  playerId: Player['id'],
  clientMeta: ClientMeta,
): Promise<SupportChatCustomerToken> {
  const created = await issueCustomerToken(deps, playerId);
  const inserted = await deps.drizzle.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(supportChatCustomer)
      .values({ playerId, providerCustomerId: created.customerId })
      .onConflictDoNothing({ target: supportChatCustomer.playerId })
      .returning({ playerId: supportChatCustomer.playerId });
    if (row) {
      await deps.audit.recordInTransaction(tx, {
        actorType: 'player',
        actorId: userId,
        action: 'support_chat.customer.linked',
        resourceType: 'support_chat_customer',
        resourceId: playerId,
        after: { providerCustomerId: created.customerId },
        ...clientMeta,
      });
      await deps.events.emitInTransaction(tx, 'support_chat.customer.linked', {
        userId,
        playerId,
      });
    }
    return row !== undefined;
  });
  if (inserted) {
    return created;
  }
  const linked = await findCustomerId(deps, playerId);
  if (!linked) {
    supportChatLogger.error({ playerId }, 'support-chat link missing after a conflicting insert');
    throw new SupportChatLinkMissingError();
  }
  return linked === created.customerId ? created : issueCustomerToken(deps, playerId, linked);
}

function parseToken(answer: unknown) {
  try {
    return SupportChatCustomerTokenSchema.safeParse(answer);
  } catch {
    return { success: false as const };
  }
}

async function issueCustomerToken(
  deps: SupportChatDeps,
  playerId: Player['id'],
  customerId?: SupportChatCustomer['providerCustomerId'],
): Promise<SupportChatCustomerToken> {
  const refuse = (
    reason:
      | ProviderFailureReason
      | 'malformed token answer'
      | 'token answered for another customer',
  ) => {
    supportChatLogger.warn({ playerId, reason }, 'support-chat customer token not issued');
    return new SupportChatUnavailableError();
  };
  const requestToken = async (): Promise<unknown> => {
    try {
      return await deps.provider.issueCustomerToken(customerId ? { customerId } : {});
    } catch (err) {
      throw refuse(reasonOf(err));
    }
  };
  const parsed = parseToken(await requestToken());
  if (!parsed.success) {
    throw refuse('malformed token answer');
  }
  if (customerId && parsed.data.customerId !== customerId) {
    throw refuse('token answered for another customer');
  }
  return parsed.data;
}
