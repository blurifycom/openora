import { chatAccountLockKey, chatRoomLockKey } from './chat-ban.service.js';
import { and, asc, count, eq, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import {
  DrizzleService,
  withAdvisoryXactLock,
  serializeRow,
  createLogger,
} from '@openora/core/server';
import type { DrizzleTx, EventBus } from '@openora/core/server';
import {
  DAY_MS,
  chatChannel,
  type AuditWritePort,
  type ClientMeta,
  playerIdsOf,
  type Account,
  type AccountReader,
  type IdentityReader,
  type RealtimeTransport,
  type Uuid,
} from '@openora/core/contracts';
import {
  chatRoom,
  chatRoomBan,
  chatRoomConfiguration,
  chatRoomInvite,
  chatRoomMember,
  chatRoomRemove,
} from '../schema/index.js';
import type {
  ChatMemberJoinedSignal,
  ChatMemberRoleChangedSignal,
  ChatRoomAssignableRole,
  ChatRoomRole,
  ChatRoomScheduledForDeletionSignal,
} from '../contract/index.js';
import {
  CHAT_MEMBER_JOINED_SIGNAL,
  CHAT_MEMBER_ROLE_CHANGED_SIGNAL,
  CHAT_ROOM_SCHEDULED_FOR_DELETION_SIGNAL,
  OWNERLESS_ROOM_RETENTION_DAYS,
  isChatStaffRole,
} from '../contract/constants.js';
import {
  ChatRoomBannedError,
  ChatRoomInviteOnlyError,
  ChatRoomJoinCodeNotFoundError,
  ChatRoomLastModeratorError,
  ChatRoomLockedError,
  ChatRoomNotFoundError,
  ChatRoomNotMemberError,
  ChatRoomNotModeratorError,
  ChatRoomOwnerCannotLeaveError,
  ChatRoomSelfModerationError,
} from './errors/chat-moderation.errors.js';
import { revokeChannelBestEffort, revokeRoomChannelBestEffort } from './channel-revoke.service.js';
import {
  emitExpiredInvites,
  expireInvitesSentBy,
  expirePendingInvites,
} from './chat-room-invite-expiry.service.js';
import { findRoomMember } from './chat-room-moderation.service.js';

const MODERATOR_ROLES = ['moderator', 'owner'] as const;

const logger = createLogger('chat');

type OwnershipHandover =
  | { kind: 'transferred'; roomName: string; newOwnerId: Uuid }
  | {
      kind: 'scheduled';
      roomName: string;
      scheduledDeletionAt: Date;
      memberIds: Uuid[];
    };

export function toRoom(record: typeof chatRoom.$inferSelect) {
  const { deletedAt: _deletedAt, kind: _kind, contextRef: _contextRef, ...room } = record;
  return serializeRow(
    { ...room, isBanned: false, bannedUntil: null },
    { dateFields: ['createdAt', 'bannedUntil', 'scheduledDeletionAt'] },
  );
}

export class ChatRoomMembershipService {
  private readonly identityReader: Pick<IdentityReader, 'getPlayerIdByUserIdSafe'>;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly events: EventBus,
    private readonly audit: AuditWritePort,
    private readonly transport: RealtimeTransport,
    private readonly accounts: AccountReader,
  ) {
    this.identityReader = playerIdsOf(accounts, logger);
  }

  private async join({
    roomId,
    userId,
    meta,
    predicate,
    inTransaction,
  }: {
    roomId: Uuid;
    userId: Uuid;
    meta: ClientMeta & { adminId?: Uuid };
    predicate: ReturnType<typeof and>;
    inTransaction?: (t: DrizzleTx) => Promise<void>;
  }) {
    const { room, inserted } = await this.drizzle.db.transaction((t) =>
      withAdvisoryXactLock(t, chatRoomLockKey(roomId), async () => {
        const [room] = await t.select().from(chatRoom).where(predicate).limit(1);
        if (!room) {
          throw new ChatRoomNotFoundError(roomId);
        }
        if (!meta.adminId) {
          const [config] = await t
            .select({
              lockRoom: chatRoomConfiguration.lockRoom,
              onlyInvitedCanJoin: chatRoomConfiguration.onlyInvitedCanJoin,
            })
            .from(chatRoomConfiguration)
            .where(eq(chatRoomConfiguration.roomId, roomId))
            .limit(1);
          const inviteOnly =
            !room.isPublic && config?.onlyInvitedCanJoin === true && !inTransaction;
          const [member] =
            config?.lockRoom || inviteOnly
              ? await t
                  .select({ id: chatRoomMember.id })
                  .from(chatRoomMember)
                  .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)))
                  .limit(1)
              : [];
          if (config?.lockRoom && !member) {
            throw new ChatRoomLockedError(roomId);
          }
          if (inviteOnly && !member) {
            throw new ChatRoomInviteOnlyError(roomId);
          }
        }
        const [ban] = await t
          .select({ id: chatRoomBan.id })
          .from(chatRoomBan)
          .where(
            and(
              eq(chatRoomBan.roomId, roomId),
              eq(chatRoomBan.userId, userId),
              isNull(chatRoomBan.liftedAt),
              or(isNull(chatRoomBan.expiresAt), gt(chatRoomBan.expiresAt, new Date())),
            ),
          )
          .limit(1);
        if (ban) {
          throw new ChatRoomBannedError(roomId);
        }
        await inTransaction?.(t);
        const inserted = await t
          .insert(chatRoomMember)
          .values({ roomId, userId })
          .onConflictDoNothing()
          .returning();
        return { room, inserted };
      }),
    );
    if (inserted.length > 0) {
      const accounts = await this.accounts
        .getAccounts([userId])
        .catch((err: unknown): Map<string, Account> | null => {
          logger.warn({ err, roomId, userId }, 'chat room joiner account read failed');
          return null;
        });
      const joiner = accounts?.get(userId);
      this.events.emit('chat.room.member.joined', {
        roomId,
        userId,
        playerId: joiner?.player?.playerId ?? null,
        ...(meta.adminId ? { adminId: meta.adminId } : {}),
        ip: meta.ip ?? null,
        userAgent: meta.userAgent ?? null,
      });
      const staff = isChatStaffRole(joiner?.role);
      if (!room.isPublic && accounts && !staff) {
        await this.signalMemberJoined(roomId, userId);
      }
    }
    return toRoom(room);
  }

  joinRoom({ userId, joinCode, ip, userAgent }: { userId: Uuid; joinCode: string } & ClientMeta) {
    return this.drizzle.db
      .select({ id: chatRoom.id })
      .from(chatRoom)
      .where(and(eq(chatRoom.joinCode, joinCode), isNull(chatRoom.deletedAt)))
      .limit(1)
      .then(([candidate]) => {
        if (!candidate) {
          throw new ChatRoomJoinCodeNotFoundError(joinCode);
        }
        return this.join({
          roomId: candidate.id,
          userId,
          meta: { ip, userAgent },
          predicate: and(
            eq(chatRoom.id, candidate.id),
            eq(chatRoom.joinCode, joinCode),
            isNull(chatRoom.deletedAt),
          ),
        });
      });
  }

  joinByInvite({
    roomId,
    userId,
    ip,
    userAgent,
    inTransaction,
  }: {
    roomId: Uuid;
    userId: Uuid;
    inTransaction: (t: DrizzleTx) => Promise<void>;
  } & ClientMeta) {
    return this.join({
      roomId,
      userId,
      meta: { ip, userAgent },
      predicate: and(
        eq(chatRoom.id, roomId),
        eq(chatRoom.isPublic, false),
        isNull(chatRoom.deletedAt),
        isNull(chatRoom.scheduledDeletionAt),
      ),
      inTransaction,
    });
  }

  async findMemberRoom(roomId: Uuid, userId: Uuid) {
    const [row] = await this.drizzle.db
      .select({ room: chatRoom })
      .from(chatRoom)
      .innerJoin(
        chatRoomMember,
        and(eq(chatRoomMember.roomId, chatRoom.id), eq(chatRoomMember.userId, userId)),
      )
      .where(and(eq(chatRoom.id, roomId), isNull(chatRoom.deletedAt)))
      .limit(1);
    return row ? toRoom(row.room) : null;
  }

  joinPublicRoom({ roomId, userId, ip, userAgent }: { roomId: Uuid; userId: Uuid } & ClientMeta) {
    return this.join({
      roomId,
      userId,
      meta: { ip, userAgent },
      predicate: and(
        eq(chatRoom.id, roomId),
        eq(chatRoom.isPublic, true),
        isNull(chatRoom.deletedAt),
      ),
    });
  }

  adminJoinRoom({ roomId, userId, ip, userAgent }: { roomId: Uuid; userId: Uuid } & ClientMeta) {
    return this.join({
      roomId,
      userId,
      meta: { ip, userAgent, adminId: userId },
      predicate: and(eq(chatRoom.id, roomId), isNull(chatRoom.deletedAt)),
    });
  }

  async leaveRoom({ userId, roomId, ip, userAgent }: { userId: Uuid; roomId: Uuid } & ClientMeta) {
    const { removed, isPublic, expired } = await this.drizzle.db.transaction((t) =>
      withAdvisoryXactLock(t, chatRoomLockKey(roomId), async () => {
        const [room] = await t
          .select({ id: chatRoom.id, isPublic: chatRoom.isPublic })
          .from(chatRoom)
          .where(
            and(eq(chatRoom.id, roomId), eq(chatRoom.kind, 'standard'), isNull(chatRoom.deletedAt)),
          )
          .limit(1);
        if (!room) {
          throw new ChatRoomNotFoundError(roomId);
        }
        const member = await findRoomMember(t, roomId, userId);
        if (!room.isPublic && !member) {
          throw new ChatRoomNotMemberError(roomId);
        }
        if (member?.role === 'owner') {
          throw new ChatRoomOwnerCannotLeaveError();
        }
        if (member?.role === 'moderator') {
          const [{ modCount }] = await t
            .select({ modCount: count() })
            .from(chatRoomMember)
            .where(
              and(eq(chatRoomMember.roomId, roomId), inArray(chatRoomMember.role, MODERATOR_ROLES)),
            );
          if (Number(modCount) <= 1) {
            throw new ChatRoomLastModeratorError();
          }
        }
        const deleted = await t
          .delete(chatRoomMember)
          .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)))
          .returning();
        const expired = await expireInvitesSentBy(t, roomId, userId);
        return { removed: deleted, isPublic: room.isPublic, expired };
      }),
    );
    const playerId = await this.identityReader.getPlayerIdByUserIdSafe(userId);
    emitExpiredInvites(this.events, expired, {
      actorId: userId,
      actorPlayerId: playerId,
      ip,
      userAgent,
    });
    if (removed.length > 0) {
      this.events.emit('chat.room.member.left', {
        roomId,
        userId,
        playerId,
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
      if (!isPublic) {
        await revokeChannelBestEffort(this.transport, userId, roomId);
      }
    }
    return { success: true } as const;
  }

  async removeMember({
    moderatorId,
    roomId,
    userId,
    reason = '',
    ip,
    userAgent,
  }: { moderatorId: Uuid; roomId: Uuid; userId: Uuid; reason?: string } & ClientMeta) {
    if (moderatorId === userId) {
      throw new ChatRoomSelfModerationError();
    }
    const { removed, expired } = await this.drizzle.db.transaction((t) =>
      withAdvisoryXactLock(t, chatRoomLockKey(roomId), async () => {
        const moderator = await findRoomMember(t, roomId, moderatorId);
        if (!moderator) {
          throw new ChatRoomNotMemberError(roomId);
        }
        if (moderator.role !== 'moderator' && moderator.role !== 'owner') {
          throw new ChatRoomNotModeratorError(roomId);
        }
        const target = await findRoomMember(t, roomId, userId);
        if (moderator.role !== 'owner' && target && target.role !== 'member') {
          throw new ChatRoomNotModeratorError(roomId);
        }
        const removed = await t
          .delete(chatRoomMember)
          .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)))
          .returning({ id: chatRoomMember.id });
        if (removed.length === 0) {
          return { removed: false, expired: [] };
        }
        const expired = await expireInvitesSentBy(t, roomId, userId);
        const [removal] = await t
          .insert(chatRoomRemove)
          .values({ roomId, userId, removedBy: moderatorId, reason })
          .returning({ id: chatRoomRemove.id });
        await this.audit.recordInTransaction(t, {
          actorId: moderatorId,
          actorType: 'player',
          action: 'chat.room.member.removed',
          resourceType: 'chat_room_remove',
          resourceId: removal.id,
          after: { roomId, userId, reason },
          ip: ip ?? null,
          userAgent: userAgent ?? null,
        });
        return { removed: true, expired };
      }),
    );
    emitExpiredInvites(this.events, expired, {
      actorId: moderatorId,
      actorPlayerId:
        expired.length > 0 ? await this.identityReader.getPlayerIdByUserIdSafe(moderatorId) : null,
      ip,
      userAgent,
    });
    if (removed) {
      this.events.emit('chat.room.member.removed', {
        roomId,
        userId,
        removedBy: moderatorId,
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
      await revokeRoomChannelBestEffort(this.drizzle.db, this.transport, userId, roomId);
    }
    return { success: true } as const;
  }

  async setMemberRole({
    actorId,
    roomId,
    userId,
    role,
    ip,
    userAgent,
  }: {
    actorId: Uuid;
    roomId: Uuid;
    userId: Uuid;
    role: ChatRoomAssignableRole;
  } & ClientMeta) {
    const { changed, expired } = await this.drizzle.db.transaction((t) =>
      withAdvisoryXactLock(t, chatRoomLockKey(roomId), async () => {
        const [room] = await t
          .select({ id: chatRoom.id })
          .from(chatRoom)
          .where(
            and(eq(chatRoom.id, roomId), eq(chatRoom.isPublic, false), isNull(chatRoom.deletedAt)),
          )
          .limit(1);
        if (!room) {
          throw new ChatRoomNotFoundError(roomId);
        }
        const actor = await findRoomMember(t, roomId, actorId);
        if (!actor) {
          throw new ChatRoomNotMemberError(roomId);
        }
        if (actor.role !== 'owner') {
          throw new ChatRoomNotModeratorError(roomId);
        }
        const target = await findRoomMember(t, roomId, userId);
        if (!target) {
          throw new ChatRoomNotMemberError(roomId);
        }
        if (actorId === userId) {
          throw new ChatRoomSelfModerationError();
        }
        if (target.role === 'owner') {
          throw new ChatRoomNotModeratorError(roomId);
        }
        if (target.role === role) {
          return { changed: null, expired: [] };
        }
        const updated = await t
          .update(chatRoomMember)
          .set({ role, roleAssignedAt: role === 'member' ? null : new Date() })
          .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)))
          .returning({ id: chatRoomMember.id });
        if (updated.length !== 1) {
          return { changed: null, expired: [] };
        }
        const expired = role === 'member' ? await expireInvitesSentBy(t, roomId, userId) : [];
        return { changed: target.role, expired };
      }),
    );
    const playerId = changed ? await this.identityReader.getPlayerIdByUserIdSafe(actorId) : null;
    emitExpiredInvites(this.events, expired, { actorId, actorPlayerId: playerId, ip, userAgent });
    if (changed) {
      this.events.emit('chat.room.member.role-changed', {
        roomId,
        userId,
        changedBy: actorId,
        role,
        previousRole: changed,
        playerId,
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
      await this.signalRoleChange(roomId, userId, role);
    }
    return { success: true } as const;
  }

  private async signalMemberJoined(roomId: Uuid, userId: Uuid) {
    const payload: ChatMemberJoinedSignal = { roomId, userId };
    try {
      await this.transport?.signal?.(chatChannel(roomId), CHAT_MEMBER_JOINED_SIGNAL, payload);
    } catch (err: unknown) {
      logger.error({ err, roomId, userId }, 'chat member-joined signal failed');
    }
  }

  private async signalRoleChange(roomId: Uuid, userId: Uuid, role: ChatRoomRole) {
    const payload: ChatMemberRoleChangedSignal = { roomId, userId, role };
    try {
      await this.transport?.signal?.(chatChannel(roomId), CHAT_MEMBER_ROLE_CHANGED_SIGNAL, payload);
    } catch (err: unknown) {
      logger.error({ err, roomId, userId }, 'chat role-change signal failed');
    }
  }

  private async isAccountClosed(userId: Uuid) {
    const account = (await this.accounts.getAccounts([userId], { fresh: true })).get(userId);
    const player = account?.player;
    return !account || !account.isActive || (player?.accountClosed ?? player?.closed) === true;
  }

  private async settleAccountState(userId: Uuid, wroteClosed: boolean) {
    if ((await this.isAccountClosed(userId)) === wroteClosed) {
      return { success: true } as const;
    }
    return wroteClosed
      ? this.handleAccountReopened({ userId })
      : this.handleAccountClosed({ userId, closedAt: new Date() });
  }

  async handleAccountClosed({
    userId,
    closedAt,
  }: {
    userId: Uuid;
    closedAt: Date;
  }): Promise<{ success: true }> {
    if (!(await this.isAccountClosed(userId))) {
      return { success: true } as const;
    }
    const closed = await this.drizzle.db.transaction((t) =>
      withAdvisoryXactLock(t, chatAccountLockKey(userId), async () => {
        const rooms = await t
          .select({ id: chatRoom.id })
          .from(chatRoomMember)
          .innerJoin(chatRoom, eq(chatRoom.id, chatRoomMember.roomId))
          .where(
            and(
              eq(chatRoomMember.userId, userId),
              eq(chatRoom.isPublic, false),
              isNull(chatRoom.deletedAt),
            ),
          )
          .orderBy(asc(chatRoom.id));
        const received = await expirePendingInvites(t, eq(chatRoomInvite.inviteeId, userId));
        const results = [];
        for (const { id: roomId } of rooms) {
          results.push({
            roomId,
            result: await this.closeAccountInRoom(t, roomId, userId, closedAt),
          });
        }
        return { received, results };
      }),
    );
    const playerId =
      closed.results.length > 0 || closed.received.length > 0
        ? await this.identityReader.getPlayerIdByUserIdSafe(userId)
        : null;
    emitExpiredInvites(this.events, closed.received, { actorId: userId, actorPlayerId: playerId });
    for (const { roomId, result } of closed.results) {
      if (result) {
        emitExpiredInvites(this.events, result.expired, {
          actorId: userId,
          actorPlayerId: playerId,
        });
        await this.announceAccountClosed(roomId, userId, result.handover);
      }
    }
    return this.settleAccountState(userId, true);
  }

  private closeAccountInRoom(t: DrizzleTx, roomId: Uuid, userId: Uuid, closedAt: Date) {
    return withAdvisoryXactLock(t, chatRoomLockKey(roomId), async () => {
      const [stamped] = await t
        .update(chatRoomMember)
        .set({ accountClosedAt: closedAt })
        .where(
          and(
            eq(chatRoomMember.roomId, roomId),
            eq(chatRoomMember.userId, userId),
            isNull(chatRoomMember.accountClosedAt),
          ),
        )
        .returning({ role: chatRoomMember.role });
      if (!stamped) {
        const rederived = await this.rederiveHandover(t, roomId, userId, closedAt);
        return rederived && { ...rederived, expired: [] };
      }
      const expired = await expireInvitesSentBy(t, roomId, userId);
      if (stamped.role !== 'owner') {
        return { handover: null, expired };
      }
      const [room] = await t
        .select({ name: chatRoom.name })
        .from(chatRoom)
        .where(
          and(eq(chatRoom.id, roomId), eq(chatRoom.isPublic, false), isNull(chatRoom.deletedAt)),
        )
        .limit(1);
      if (!room) {
        return { handover: null, expired };
      }
      const candidates = await t
        .select({ userId: chatRoomMember.userId })
        .from(chatRoomMember)
        .where(
          and(
            eq(chatRoomMember.roomId, roomId),
            eq(chatRoomMember.role, 'moderator'),
            isNull(chatRoomMember.accountClosedAt),
          ),
        )
        .orderBy(
          sql`${chatRoomMember.roleAssignedAt} asc nulls last`,
          asc(chatRoomMember.joinedAt),
        );
      const demoteClosedOwner = () =>
        t
          .update(chatRoomMember)
          .set({ role: 'member', roleAssignedAt: null })
          .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)));

      let newOwnerId: Uuid | null = null;
      for (const candidate of candidates) {
        const promoted = await t
          .update(chatRoomMember)
          .set({ role: 'owner', roleAssignedAt: closedAt })
          .where(
            and(
              eq(chatRoomMember.roomId, roomId),
              eq(chatRoomMember.userId, candidate.userId),
              isNull(chatRoomMember.accountClosedAt),
            ),
          )
          .returning({ id: chatRoomMember.id });
        if (promoted.length === 1) {
          newOwnerId = candidate.userId;
          break;
        }
      }

      if (newOwnerId) {
        await t.update(chatRoom).set({ creatorId: newOwnerId }).where(eq(chatRoom.id, roomId));
        await demoteClosedOwner();
        return {
          handover: {
            kind: 'transferred',
            roomName: room.name,
            newOwnerId,
          },
          expired,
        } as const;
      }

      const [scheduled] = await t
        .update(chatRoom)
        .set({
          creatorId: null,
          scheduledDeletionAt: new Date(
            closedAt.getTime() + OWNERLESS_ROOM_RETENTION_DAYS * DAY_MS,
          ),
        })
        .where(and(eq(chatRoom.id, roomId), isNull(chatRoom.scheduledDeletionAt)))
        .returning({ scheduledDeletionAt: chatRoom.scheduledDeletionAt });
      await demoteClosedOwner();
      if (!scheduled?.scheduledDeletionAt) {
        return { handover: null, expired };
      }
      expired.push(...(await expirePendingInvites(t, eq(chatRoomInvite.roomId, roomId))));
      const recipients = await t
        .select({ userId: chatRoomMember.userId })
        .from(chatRoomMember)
        .where(and(eq(chatRoomMember.roomId, roomId), isNull(chatRoomMember.accountClosedAt)));
      return {
        handover: {
          kind: 'scheduled',
          roomName: room.name,
          scheduledDeletionAt: scheduled.scheduledDeletionAt,
          memberIds: recipients.map((m) => m.userId),
        },
        expired,
      } as const;
    });
  }

  private async rederiveHandover(t: DrizzleTx, roomId: Uuid, userId: Uuid, closedAt: Date) {
    const [member] = await t
      .select({ accountClosedAt: chatRoomMember.accountClosedAt })
      .from(chatRoomMember)
      .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)))
      .limit(1);
    if (member?.accountClosedAt?.getTime() !== closedAt.getTime()) {
      return null;
    }
    const [room] = await t
      .select({
        name: chatRoom.name,
        creatorId: chatRoom.creatorId,
        scheduledDeletionAt: chatRoom.scheduledDeletionAt,
      })
      .from(chatRoom)
      .where(and(eq(chatRoom.id, roomId), eq(chatRoom.isPublic, false), isNull(chatRoom.deletedAt)))
      .limit(1);
    if (!room) {
      return null;
    }
    if (room.creatorId) {
      const [successor] = await t
        .select({ userId: chatRoomMember.userId })
        .from(chatRoomMember)
        .where(
          and(
            eq(chatRoomMember.roomId, roomId),
            eq(chatRoomMember.userId, room.creatorId),
            eq(chatRoomMember.role, 'owner'),
            eq(chatRoomMember.roleAssignedAt, closedAt),
            isNull(chatRoomMember.accountClosedAt),
          ),
        )
        .limit(1);
      if (!successor) {
        return null;
      }
      return {
        handover: { kind: 'transferred', roomName: room.name, newOwnerId: successor.userId },
      } as const;
    }
    if (
      room.scheduledDeletionAt?.getTime() !==
      closedAt.getTime() + OWNERLESS_ROOM_RETENTION_DAYS * DAY_MS
    ) {
      return null;
    }
    const recipients = await t
      .select({ userId: chatRoomMember.userId })
      .from(chatRoomMember)
      .where(and(eq(chatRoomMember.roomId, roomId), isNull(chatRoomMember.accountClosedAt)));
    return {
      handover: {
        kind: 'scheduled',
        roomName: room.name,
        scheduledDeletionAt: room.scheduledDeletionAt,
        memberIds: recipients.map((m) => m.userId),
      },
    } as const;
  }

  async handleAccountReopened({ userId }: { userId: Uuid }): Promise<{ success: true }> {
    if (await this.isAccountClosed(userId)) {
      return { success: true } as const;
    }
    const restored = await this.drizzle.db.transaction((t) =>
      withAdvisoryXactLock(t, chatAccountLockKey(userId), async () => {
        const rooms = await t
          .select({ id: chatRoom.id })
          .from(chatRoomMember)
          .innerJoin(chatRoom, eq(chatRoom.id, chatRoomMember.roomId))
          .where(
            and(
              eq(chatRoomMember.userId, userId),
              isNotNull(chatRoomMember.accountClosedAt),
              eq(chatRoom.isPublic, false),
              isNull(chatRoom.deletedAt),
            ),
          )
          .orderBy(asc(chatRoom.id));
        const results = [];
        for (const { id: roomId } of rooms) {
          results.push({ roomId, restored: await this.reopenAccountInRoom(t, roomId, userId) });
        }
        return results;
      }),
    );
    for (const { roomId, restored: room } of restored) {
      if (room) {
        await this.announceDeletionCancelled(roomId, userId, room);
      }
    }
    return this.settleAccountState(userId, false);
  }

  private reopenAccountInRoom(t: DrizzleTx, roomId: Uuid, userId: Uuid) {
    return withAdvisoryXactLock(t, chatRoomLockKey(roomId), async () => {
      const [member] = await t
        .select({ accountClosedAt: chatRoomMember.accountClosedAt })
        .from(chatRoomMember)
        .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)))
        .limit(1);
      const cleared = await t
        .update(chatRoomMember)
        .set({ accountClosedAt: null })
        .where(
          and(
            eq(chatRoomMember.roomId, roomId),
            eq(chatRoomMember.userId, userId),
            isNotNull(chatRoomMember.accountClosedAt),
          ),
        )
        .returning({ id: chatRoomMember.id });
      const closedAt = member?.accountClosedAt;
      if (cleared.length !== 1 || !closedAt) {
        return null;
      }
      const [room] = await t
        .select({
          name: chatRoom.name,
          creatorId: chatRoom.creatorId,
          scheduledDeletionAt: chatRoom.scheduledDeletionAt,
        })
        .from(chatRoom)
        .where(eq(chatRoom.id, roomId))
        .limit(1);
      if (!room || room.creatorId || !room.scheduledDeletionAt) {
        return null;
      }
      if (
        room.scheduledDeletionAt.getTime() !==
        closedAt.getTime() + OWNERLESS_ROOM_RETENTION_DAYS * DAY_MS
      ) {
        return null;
      }
      const [uncancelled] = await t
        .update(chatRoom)
        .set({ creatorId: userId, scheduledDeletionAt: null })
        .where(and(eq(chatRoom.id, roomId), isNotNull(chatRoom.scheduledDeletionAt)))
        .returning({ id: chatRoom.id });
      if (!uncancelled) {
        return null;
      }
      await t
        .update(chatRoomMember)
        .set({ role: 'owner', roleAssignedAt: new Date() })
        .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)));
      const recipients = await t
        .select({ userId: chatRoomMember.userId })
        .from(chatRoomMember)
        .where(and(eq(chatRoomMember.roomId, roomId), isNull(chatRoomMember.accountClosedAt)));
      return { roomName: room.name, memberIds: recipients.map((m) => m.userId) };
    });
  }

  private async announceDeletionCancelled(
    roomId: Uuid,
    userId: Uuid,
    restored: { roomName: string; memberIds: Uuid[] },
  ) {
    this.events.emit('chat.room.deletion.cancelled', {
      roomId,
      roomName: restored.roomName,
      ownerId: userId,
      memberIds: restored.memberIds,
    });
    await this.signalRoleChange(roomId, userId, 'owner');
    const payload: ChatRoomScheduledForDeletionSignal = { roomId, scheduledDeletionAt: null };
    try {
      await this.transport?.signal?.(
        chatChannel(roomId),
        CHAT_ROOM_SCHEDULED_FOR_DELETION_SIGNAL,
        payload,
      );
    } catch (err: unknown) {
      logger.error({ err, roomId }, 'chat room deletion-cancelled signal failed');
    }
  }

  private async announceAccountClosed(
    roomId: Uuid,
    userId: Uuid,
    handover: OwnershipHandover | null,
  ) {
    await revokeRoomChannelBestEffort(this.drizzle.db, this.transport, userId, roomId);
    if (!handover) {
      return;
    }
    if (handover.kind === 'transferred') {
      this.events.emit('chat.room.ownership.transferred', {
        roomId,
        roomName: handover.roomName,
        previousOwnerId: userId,
        newOwnerId: handover.newOwnerId,
        reason: 'account-closed',
      });
      await this.signalRoleChange(roomId, handover.newOwnerId, 'owner');
      await this.signalRoleChange(roomId, userId, 'member');
      return;
    }
    this.events.emit('chat.room.scheduled_for_deletion', {
      roomId,
      roomName: handover.roomName,
      previousOwnerId: userId,
      memberIds: handover.memberIds,
      scheduledDeletionAt: handover.scheduledDeletionAt.toISOString(),
    });
    await this.signalRoleChange(roomId, userId, 'member');
    const payload: ChatRoomScheduledForDeletionSignal = {
      roomId,
      scheduledDeletionAt: handover.scheduledDeletionAt.toISOString(),
    };
    try {
      await this.transport?.signal?.(
        chatChannel(roomId),
        CHAT_ROOM_SCHEDULED_FOR_DELETION_SIGNAL,
        payload,
      );
    } catch (err: unknown) {
      logger.error({ err, roomId }, 'chat room scheduled-for-deletion signal failed');
    }
  }
}
