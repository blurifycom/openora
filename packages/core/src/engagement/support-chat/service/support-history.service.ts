import { eq } from 'drizzle-orm';
import {
  MINUTE_MS,
  createCell,
  type CacheAdapter,
  type SupportHistoryReader,
  type AuditReader,
  type SupportHistoryItem,
} from '@openora/core/contracts';
import { type User, user } from '@openora/core/pam/schema/identity';
import { player } from '@openora/core/pam/schema/profile';
import { createLogger, type DrizzleService, cached, type DrizzleTx } from '@openora/core/server';
import { supportChatCustomer } from '../schema/index.js';
import { buildEmailWindows, toEmailChange, boundFirstWindow } from './email-windows.service.js';
import { type Section, readSection } from './history-section.service.js';
import { SupportChatPlayerNotFoundError } from './support-chat.errors.js';

const logger = createLogger('support-chat');

const HISTORY_CACHE_TTL_MS = MINUTE_MS;

export type SupportHistoryDeps = {
  drizzle: DrizzleService;
  cache: CacheAdapter;
  reader: SupportHistoryReader;
  audit: AuditReader;
};

export async function getSupportHistory(
  deps: SupportHistoryDeps,
  userId: User['id'],
  includeResolved: boolean,
) {
  const id = userId.toLowerCase();
  const lagging = createCell(false);
  return cached(
    deps.cache,
    `support-chat-history:v3:${id}:${includeResolved}`,
    HISTORY_CACHE_TTL_MS,
    async () => {
      const { lagging: lags, ...history } = await loadSupportHistory(deps, id, includeResolved);
      lagging.set(lags);
      return history;
    },
    () => !lagging.get(),
  );
}

async function loadSupportHistory(
  deps: SupportHistoryDeps,
  userId: User['id'],
  includeResolved: boolean,
) {
  const { customerId, windows, complete, broken, queued } = await deps.drizzle.db.transaction(
    (tx) => readEmailTrail(deps, tx, userId),
    {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    },
  );
  if (broken) {
    logger.warn({ userId }, 'support history email trail inconsistent');
  }
  const [tickets, chats] = await Promise.all([
    windows.length === 0
      ? {
          state: broken ? ('email_gap' as const) : ('no_email' as const),
          items: [],
          complete: !broken,
          reason: null,
        }
      : readHistorySection(userId, 'ticket', () =>
          deps.reader.listTickets({ windows, includeResolved }),
        ).then((section) => ({ ...section, complete: section.state === 'ok' && complete })),
    customerId === null
      ? { state: 'not_linked' as const, items: [], reason: null }
      : readHistorySection(userId, 'chat', () => deps.reader.listChats({ customerId })),
  ]);
  return {
    tickets,
    chats,
    fetchedAt: new Date().toISOString(),
    lagging: queued && (!complete || broken),
  };
}

async function readEmailTrail(deps: SupportHistoryDeps, tx: DrizzleTx, userId: User['id']) {
  const [row] = await tx
    .select({
      email: user.email,
      registeredEmail: user.registeredEmail,
      registeredAt: user.createdAt,
      playerId: player.id,
      customerId: supportChatCustomer.providerCustomerId,
    })
    .from(user)
    .innerJoin(player, eq(player.userId, user.id))
    .leftJoin(supportChatCustomer, eq(supportChatCustomer.playerId, player.id))
    .where(eq(user.id, userId))
    .limit(1);
  if (!row) {
    throw new SupportChatPlayerNotFoundError(userId);
  }
  const subject = { playerId: row.playerId, userId };
  const changes = await deps.audit.emailChanges(subject, tx);
  const built = buildEmailWindows({
    currentEmail: row.email,
    registeredEmail: row.registeredEmail,
    registeredAt: row.registeredAt,
    changes: changes.map(toEmailChange),
  });
  const first = built.complete ? built.windows[0] : undefined;
  const others = first
    ? await deps.audit.othersEmailChanges({ ...subject, email: first.email }, tx)
    : [];
  const bounded = boundFirstWindow(built, row.registeredAt, others.map(toEmailChange));
  const queued = [...changes, ...others].some((change) => change.queued);
  return { customerId: row.customerId, queued, ...bounded };
}

function readHistorySection(
  userId: User['id'],
  kind: SupportHistoryItem['kind'],
  read: () => Promise<unknown>,
): Promise<Section> {
  return readSection(kind, read, (cause) =>
    logger.warn({ userId, section: kind, reason: cause }, 'support history section unavailable'),
  );
}
