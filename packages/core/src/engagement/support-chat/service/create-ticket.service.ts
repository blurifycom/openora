import { eq } from 'drizzle-orm';
import {
  type SupportTicketRequest,
  type ClientMeta,
  SupportTicketCreatedSchema,
} from '@openora/core/contracts';
import { type User, user } from '@openora/core/pam/schema/identity';
import { player, type Player } from '@openora/core/pam/schema/profile';
import { loggableError } from '@openora/core/server';
import { type SupportChatDeps, supportChatLogger } from './open-session.service.js';
import { reasonOf } from './provider-reason.service.js';
import {
  SupportChatNotConfiguredError,
  SupportChatPlayerNotFoundError,
  SupportTicketEmailNotVerifiedError,
  SupportChatUnavailableError,
} from './support-chat.errors.js';

async function requestTicket(
  createTicket: NonNullable<SupportChatDeps['provider']['createTicket']>,
  playerId: Player['id'],
  ticket: Parameters<NonNullable<SupportChatDeps['provider']['createTicket']>>[0],
): Promise<unknown> {
  try {
    return await createTicket(ticket);
  } catch (err) {
    supportChatLogger.warn({ playerId, reason: reasonOf(err) }, 'support ticket not created');
    throw new SupportChatUnavailableError();
  }
}

export async function createSupportTicket(
  deps: SupportChatDeps,
  userId: User['id'],
  { subject, message }: Pick<SupportTicketRequest, 'subject' | 'message'>,
  clientMeta: ClientMeta,
): Promise<void> {
  const createTicket = deps.provider.createTicket?.bind(deps.provider);
  if (!createTicket) {
    throw new SupportChatNotConfiguredError();
  }
  const [account] = await deps.drizzle.db
    .select({
      playerId: player.id,
      username: user.username,
      email: user.email,
      language: user.language,
      emailVerified: user.emailVerified,
    })
    .from(player)
    .innerJoin(user, eq(user.id, player.userId))
    .where(eq(player.userId, userId))
    .limit(1);
  if (!account) {
    throw new SupportChatPlayerNotFoundError(userId);
  }
  const { playerId } = account;
  if (!account.emailVerified) {
    throw new SupportTicketEmailNotVerifiedError();
  }
  const answer = await requestTicket(createTicket, playerId, {
    requester: { name: account.username, email: account.email },
    language: account.language,
    subject,
    message,
  });
  const ticketId = readTicketId(playerId, answer);
  await deps.audit
    .record({
      actorType: 'player',
      actorId: userId,
      action: 'support_chat.ticket.created',
      resourceType: 'player',
      resourceId: playerId,
      after: { ticketId },
      ...clientMeta,
    })
    .catch((err: unknown) =>
      supportChatLogger.error(
        { err: loggableError(err), playerId },
        'support ticket created but not audited',
      ),
    );
}

function readTicketId(playerId: Player['id'], answer: unknown): string | null {
  const ticketId = ticketIdFromAnswer(answer);
  if (ticketId !== null) {
    return ticketId;
  }
  supportChatLogger.warn(
    { playerId, reason: 'malformed ticket answer' },
    'support ticket id not recorded',
  );
  return null;
}

export function ticketIdFromAnswer(answer: unknown): string | null {
  try {
    const parsed = SupportTicketCreatedSchema.safeParse(answer);
    return parsed.success ? parsed.data.ticketId : null;
  } catch {
    return null;
  }
}
