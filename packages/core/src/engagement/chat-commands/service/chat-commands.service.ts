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

export class ChatCommandsService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly accounts: AccountReader,
    private readonly blockReader: ChatBlockReader,
    private readonly transport: RealtimeTransport,
    private readonly audit: AuditWritePort,
    private readonly roomAccess: ChatRoomAccess,
  ) {}

  async listCommands(includeDisabled = false): Promise<ChatCommandDescriptor[]> {
    const rows = await this.drizzle.db
      .select()
      .from(chatCommandConfig)
      .where(includeDisabled ? undefined : eq(chatCommandConfig.enabled, true));
    return rows.map(toDescriptor);
  }

  async adminListCommands({
    page,
    limit,
    sortBy,
    sortOrder,
  }: {
    page: number;
    limit: number;
    sortBy: AdminCommandSortBy;
    sortOrder: SortOrder;
  }) {
    const dir = sortOrder === 'asc' ? asc : desc;
    const col = ADMIN_COMMAND_SORT_COLUMNS[sortBy];
    const [rows, [{ n }]] = await Promise.all([
      this.drizzle.db
        .select()
        .from(chatCommandConfig)
        .orderBy(dir(col))
        .limit(limit)
        .offset(pageToOffset(page, limit)),
      this.drizzle.db.select({ n: count() }).from(chatCommandConfig),
    ]);
    return { items: rows.map(toDescriptor), total: Number(n), page, limit };
  }

  async adminUpdateCommand(
    input: { key: ChatCommandType; enabled: boolean; config?: CommandConfig },
    actorId: Uuid,
  ): Promise<ChatCommandDescriptor> {
    const rows = await this.drizzle.db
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
    await this.audit.record({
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

  private async presenceChannel(roomId: Uuid | null, viewerId: Uuid) {
    const [room] = await this.drizzle.db
      .select({ id: chatRoom.id, slug: chatRoom.slug })
      .from(chatRoom)
      .where(roomId === null ? eq(chatRoom.slug, GLOBAL_CHAT_ROOM_ID) : eq(chatRoom.id, roomId))
      .limit(1);
    const accessRoomId = room?.id ?? roomId;
    if (accessRoomId !== null) {
      await this.roomAccess.verifyRoomAccess(accessRoomId, viewerId);
    }
    return chatChannel(roomId === null || room?.slug === GLOBAL_CHAT_ROOM_ID ? null : roomId);
  }

  async searchMentions({
    q,
    limit,
    roomId,
    viewerId,
  }: {
    q: string;
    limit: number;
    roomId: Uuid | null;
    viewerId: Uuid;
  }) {
    const query = q.trim();
    const onlineUserIds = await this.transport.getOnlineUserIds(
      await this.presenceChannel(roomId, viewerId),
    );
    if (query.length === 0 && onlineUserIds.length === 0) {
      return [];
    }

    const onlineIds = new Set(onlineUserIds);
    const [excludedIds, canSeeStaff] = await Promise.all([
      this.blockReader.getExcludedUserIds(viewerId),
      this.canSeeStaff(viewerId),
    ]);
    const excluded = new Set(excludedIds);
    excluded.add(viewerId);
    const matchedIds =
      query.length === 0 ? [] : await this.matchingPlayerIds({ query, viewerId, excluded });
    const loaded = new Map<string, Account>();
    let ids = query.length === 0 ? onlineUserIds : matchedIds;
    if (canSeeStaff && query.length > 0) {
      const onlineAccounts = await this.accounts.getAccounts(onlineUserIds);
      const queryLower = query.toLowerCase();
      const matchingStaffIds = [...onlineAccounts.values()]
        .filter(
          (account) =>
            isStaffRole(account.role) &&
            [account.name, account.username].some((value) =>
              value.toLowerCase().includes(queryLower),
            ),
        )
        .map((account) => account.userId);
      for (const [id, account] of onlineAccounts) {
        loaded.set(id, account);
      }
      ids = [...new Set([...ids, ...matchingStaffIds])];
    }
    const candidateIds = ids.filter(
      (id) => !excluded.has(id) && (query.length > 0 || onlineIds.has(id)),
    );
    if (candidateIds.length === 0) {
      return [];
    }
    const missing = candidateIds.filter((id) => !loaded.has(id));
    for (const [id, account] of await this.accounts.getAccounts(missing)) {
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
        if (!canSeeStaff || !onlineIds.has(userId) || !isStaffRole(account.role)) {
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
    return visibleIn(await this.accounts.getAccounts(shortlist, { fresh: true }), shortlist);
  }

  private async matchingPlayerIds({
    query,
    viewerId,
    excluded,
  }: {
    query: string;
    viewerId: Uuid;
    excluded: ReadonlySet<string>;
  }) {
    const matches = await this.accounts.searchPlayers({
      query,
      excludeUserId: viewerId,
      excludeUserIds: [...excluded].slice(0, PLAYER_SEARCH_EXCLUDE_MAX),
      playableOnly: true,
      limit: PLAYER_SEARCH_MAX_LIMIT,
    });
    return matches.map((match) => match.userId).filter((id) => !excluded.has(id));
  }

  private async canSeeStaff(viewerId: Uuid) {
    const viewer = (await this.accounts.getAccounts([viewerId], { fresh: true })).get(viewerId);
    return isStaffRole(viewer?.role);
  }
}
