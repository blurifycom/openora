import { eq, asc, desc, count } from 'drizzle-orm';
import {
  DrizzleService,
  findOneOrThrow,
  pageToOffset,
  makeNotFoundError,
} from '@openora/core/server';
import type {
  Uuid,
  ChatBlockReader,
  Account,
  AccountReader,
  RealtimeTransport,
  AuditWritePort,
  ChatRoomAccess,
} from '@openora/core/contracts';
import {
  GLOBAL_CHAT_ROOM_ID,
  PLAYER_SEARCH_EXCLUDE_MAX,
  PLAYER_SEARCH_MAX_LIMIT,
  chatChannel,
} from '@openora/core/contracts';
import { chatRoom } from '@openora/core/engagement/schema/chat';
import type { SortOrder } from '@openora/core/contracts/kit';
import type {
  ChatCommandDescriptor,
  ChatCommandType,
  CommandConfig,
  AdminCommandSortBy,
} from '../contract/index.js';
import { ChatCommandTypeSchema } from '../contract/index.js';
import { chatCommandConfig } from '../schema/index.js';
const CommandDisabledError = makeNotFoundError('ChatCommand');

function toDescriptor(row: typeof chatCommandConfig.$inferSelect): ChatCommandDescriptor {
  return {
    key: ChatCommandTypeSchema.parse(row.key),
    enabled: row.enabled,
    label: row.label,
    description: row.description ?? null,
    config: row.config ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

const ADMIN_COMMAND_SORT_COLUMNS = {
  key: chatCommandConfig.key,
  updatedAt: chatCommandConfig.updatedAt,
} as const satisfies Record<AdminCommandSortBy, unknown>;

const isStaffRole = (role: string | undefined) => role === 'admin' || role === 'super-admin';

const isMentionablePlayer = (account: Account) =>
  account.role === 'player' &&
  account.player !== null &&
  account.isActive &&
  !account.excluded &&
  !account.player.closed;

function matchingStaffIds(accounts: ReadonlyMap<string, Account>, query: string) {
  const queryLower = query.toLowerCase();
  return [...accounts.values()]
    .filter(
      (account) =>
        isStaffRole(account.role) &&
        [account.name, account.username].some((value) => value.toLowerCase().includes(queryLower)),
    )
    .map((account) => account.userId);
}

type ChatCommandsServiceDeps = {
  drizzle: DrizzleService;
  accounts: AccountReader;
  blockReader: ChatBlockReader;
  transport: RealtimeTransport;
  audit: AuditWritePort;
  roomAccess: ChatRoomAccess;
};

async function listCommands(
  deps: ChatCommandsServiceDeps,
  includeDisabled = false,
): Promise<ChatCommandDescriptor[]> {
  const rows = await deps.drizzle.db
    .select()
    .from(chatCommandConfig)
    .where(includeDisabled ? undefined : eq(chatCommandConfig.enabled, true));
  return rows.map(toDescriptor);
}

async function adminListCommands(
  deps: ChatCommandsServiceDeps,
  {
    page,
    limit,
    sortBy,
    sortOrder,
  }: {
    page: number;
    limit: number;
    sortBy: AdminCommandSortBy;
    sortOrder: SortOrder;
  },
) {
  const dir = sortOrder === 'asc' ? asc : desc;
  const col = ADMIN_COMMAND_SORT_COLUMNS[sortBy];
  const [rows, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select()
      .from(chatCommandConfig)
      .orderBy(dir(col))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(chatCommandConfig),
  ]);
  return { items: rows.map(toDescriptor), total: Number(n), page, limit };
}

async function adminUpdateCommand(
  deps: ChatCommandsServiceDeps,
  input: { key: ChatCommandType; enabled: boolean; config?: CommandConfig },
  actorId: Uuid,
): Promise<ChatCommandDescriptor> {
  const rows = await deps.drizzle.db
    .insert(chatCommandConfig)
    .values({
      key: input.key,
      enabled: input.enabled,
      label: input.key.charAt(0).toUpperCase() + input.key.slice(1),
      config: input.config ?? null,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: chatCommandConfig.key,
      set: {
        enabled: input.enabled,
        ...(input.config !== undefined ? { config: input.config } : {}),
        updatedAt: new Date(),
      },
    })
    .returning();
  const row = findOneOrThrow(rows, new CommandDisabledError(input.key));
  await deps.audit.record({
    actorId,
    actorType: 'admin',
    action: 'chat.command.updated',
    resourceType: 'chat_command',
    resourceId: input.key,
    before: null,
    after: { enabled: input.enabled, config: input.config ?? null },
  });
  return toDescriptor(row);
}

async function presenceChannel(deps: ChatCommandsServiceDeps, roomId: Uuid | null, viewerId: Uuid) {
  const [room] = await deps.drizzle.db
    .select({ id: chatRoom.id, slug: chatRoom.slug })
    .from(chatRoom)
    .where(roomId === null ? eq(chatRoom.slug, GLOBAL_CHAT_ROOM_ID) : eq(chatRoom.id, roomId))
    .limit(1);
  const accessRoomId = room?.id ?? roomId;
  if (accessRoomId !== null) {
    await deps.roomAccess.verifyRoomAccess(accessRoomId, viewerId);
  }
  return chatChannel(roomId === null || room?.slug === GLOBAL_CHAT_ROOM_ID ? null : roomId);
}

async function searchMentions(
  deps: ChatCommandsServiceDeps,
  {
    q,
    limit,
    roomId,
    viewerId,
  }: {
    q: string;
    limit: number;
    roomId: Uuid | null;
    viewerId: Uuid;
  },
) {
  const query = q.trim();
  const onlineUserIds = await deps.transport.getOnlineUserIds(
    await presenceChannel(deps, roomId, viewerId),
  );
  if (query.length === 0 && onlineUserIds.length === 0) {
    return [];
  }

  const onlineIds = new Set(onlineUserIds);
  const [excludedIds, includesStaff] = await Promise.all([
    deps.blockReader.getExcludedUserIds(viewerId),
    canSeeStaff(deps, viewerId),
  ]);
  const excluded = new Set(excludedIds);
  excluded.add(viewerId);
  const matchedIds =
    query.length === 0 ? [] : await matchingPlayerIds(deps, { query, viewerId, excluded });
  const baseIds = query.length === 0 ? onlineUserIds : matchedIds;
  const searchesStaff = includesStaff && query.length > 0;
  const onlineAccounts = searchesStaff
    ? await deps.accounts.getAccounts(onlineUserIds)
    : new Map<string, Account>();
  const loaded = new Map(onlineAccounts);
  const ids = searchesStaff
    ? [...new Set([...baseIds, ...matchingStaffIds(onlineAccounts, query)])]
    : baseIds;
  const candidateIds = ids.filter(
    (id) => !excluded.has(id) && (query.length > 0 || onlineIds.has(id)),
  );
  if (candidateIds.length === 0) {
    return [];
  }
  const missing = candidateIds.filter((id) => !loaded.has(id));
  for (const [id, account] of await deps.accounts.getAccounts(missing)) {
    loaded.set(id, account);
  }
  const visibleIn = (accounts: ReadonlyMap<string, Account>, userIds: readonly string[]) =>
    userIds.flatMap((userId) => {
      const account = accounts.get(userId);
      if (!account) {
        return [];
      }
      if (isMentionablePlayer(account)) {
        return [{ userId, username: account.username }];
      }
      if (!includesStaff || !onlineIds.has(userId) || !isStaffRole(account.role)) {
        return [];
      }
      return [{ userId, username: account.name || account.username }];
    });
  const shortlist = visibleIn(loaded, candidateIds)
    .slice(0, limit)
    .map((mention) => mention.userId);
  if (shortlist.length === 0) {
    return [];
  }
  return visibleIn(await deps.accounts.getAccounts(shortlist, { fresh: true }), shortlist);
}

async function matchingPlayerIds(
  deps: ChatCommandsServiceDeps,
  {
    query,
    viewerId,
    excluded,
  }: {
    query: string;
    viewerId: Uuid;
    excluded: ReadonlySet<string>;
  },
) {
  const matches = await deps.accounts.searchPlayers({
    query,
    excludeUserId: viewerId,
    excludeUserIds: [...excluded].slice(0, PLAYER_SEARCH_EXCLUDE_MAX),
    playableOnly: true,
    limit: PLAYER_SEARCH_MAX_LIMIT,
  });
  return matches.map((match) => match.userId).filter((id) => !excluded.has(id));
}

async function canSeeStaff(deps: ChatCommandsServiceDeps, viewerId: Uuid) {
  const viewer = (await deps.accounts.getAccounts([viewerId], { fresh: true })).get(viewerId);
  return isStaffRole(viewer?.role);
}

export function createChatCommandsService(deps: ChatCommandsServiceDeps) {
  return {
    listCommands: (includeDisabled?: boolean) => listCommands(deps, includeDisabled),
    adminListCommands: (input: {
      page: number;
      limit: number;
      sortBy: AdminCommandSortBy;
      sortOrder: SortOrder;
    }) => adminListCommands(deps, input),
    adminUpdateCommand: (
      input: { key: ChatCommandType; enabled: boolean; config?: CommandConfig },
      actorId: Uuid,
    ) => adminUpdateCommand(deps, input, actorId),
    searchMentions: (input: { q: string; limit: number; roomId: Uuid | null; viewerId: Uuid }) =>
      searchMentions(deps, input),
  };
}

export type ChatCommandsService = ReturnType<typeof createChatCommandsService>;
