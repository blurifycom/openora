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
import { GLOBAL_CHAT_ROOM_ID, PLAYER_SEARCH_MAX_LIMIT, chatChannel } from '@openora/core/contracts';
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

const isPlayerAccount = (account: Account) => account.role === 'player' && account.player !== null;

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
    const excluded = new Set(await this.blockReader.getExcludedUserIds(viewerId));
    excluded.add(viewerId);
    const canSeeStaff = await this.canSeeStaff(viewerId);
    let ids =
      query.length === 0
        ? onlineUserIds
        : await this.matchingPlayerIds(query, limit, viewerId, excluded);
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
      ids = [...new Set([...ids, ...matchingStaffIds])];
    }
    const candidateIds = ids.filter(
      (id) => !excluded.has(id) && (query.length > 0 || onlineIds.has(id)),
    );
    if (candidateIds.length === 0) {
      return [];
    }
    const accounts = await this.accounts.getAccounts(candidateIds);
    const visible = candidateIds.flatMap((userId) => {
      const account = accounts.get(userId);
      if (!account) {
        return [];
      }
      if (isPlayerAccount(account)) {
        return [{ userId, username: account.username }];
      }
      if (!canSeeStaff || !onlineIds.has(userId)) {
        return [];
      }
      return [{ userId, username: account.name || account.username }];
    });
    return visible.slice(0, limit);
  }

  private async matchingPlayerIds(
    query: string,
    limit: number,
    viewerId: Uuid,
    excluded: ReadonlySet<string>,
  ) {
    const matches = await this.accounts.searchPlayers({
      query,
      excludeUserId: viewerId,
      limit: Math.min(limit + excluded.size, PLAYER_SEARCH_MAX_LIMIT),
    });
    return matches.map((match) => match.userId).filter((id) => !excluded.has(id));
  }

  private async canSeeStaff(viewerId: Uuid) {
    const viewer = (await this.accounts.getAccounts([viewerId])).get(viewerId);
    return isStaffRole(viewer?.role);
  }
}
