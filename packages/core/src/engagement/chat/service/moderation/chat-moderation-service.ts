import type {
  ChatModeration,
  RealtimeTransport,
  AuditWritePort,
  Uuid,
  ClientMeta,
} from '@openora/core/contracts';
import { DrizzleService, type EventBus } from '@openora/core/server';
import type { ChatMessage } from '../../contract/index.js';
import { type BanDeps, banPlayer, unbanPlayer, listPlayerBans } from './ban-player.js';
import { type CooldownDeps, setCooldown, liftCooldown, listCooldowns } from './set-cooldown.js';
import {
  type MuteDeps,
  assertSenderNotRestricted,
  mutePlayer,
  unmutePlayer,
  listPlayerMutes,
} from './mute-player.js';
import {
  type MessageModerationDeps,
  deleteMessageAsModerator,
} from '../message/delete-own-message.js';

export class ChatModerationService implements ChatModeration {
  private readonly messages: MessageModerationDeps;
  private readonly mutes: MuteDeps;
  private readonly bans: BanDeps;
  private readonly cooldowns: CooldownDeps;

  constructor(
    drizzle: DrizzleService,
    transport: RealtimeTransport,
    audit: AuditWritePort,
    events: EventBus,
  ) {
    this.messages = { drizzle, transport, audit };
    this.mutes = { drizzle, audit };
    this.bans = { drizzle, audit, events, transport };
    this.cooldowns = { drizzle, audit };
  }

  assertCanSend(userId: Uuid, roomId: Uuid | null, isPublic = true) {
    return assertSenderNotRestricted(this.mutes, userId, roomId, isPublic);
  }

  deleteMessage(
    id: ChatMessage['id'],
    actorId: Uuid,
    meta?: ClientMeta,
    actorType: 'admin' | 'player' = 'admin',
  ) {
    return deleteMessageAsModerator(this.messages, id, actorId, meta, actorType);
  }

  mute(input: Parameters<ChatModeration['mute']>[0]) {
    return mutePlayer(this.mutes, { ...input, durationSeconds: input.durationSeconds ?? null });
  }

  unmute(input: Parameters<ChatModeration['unmute']>[0]) {
    return unmutePlayer(this.mutes, input);
  }

  listMutes(userIds?: readonly Uuid[]) {
    return listPlayerMutes(this.mutes, userIds);
  }

  setCooldown(input: Parameters<ChatModeration['setCooldown']>[0]) {
    return setCooldown(this.cooldowns, input);
  }

  liftCooldown(input: Parameters<ChatModeration['liftCooldown']>[0]) {
    return liftCooldown(this.cooldowns, input);
  }

  listCooldowns(userIds?: readonly Uuid[], tx?: unknown) {
    return listCooldowns(this.cooldowns, userIds, tx);
  }

  ban(input: Parameters<ChatModeration['ban']>[0]) {
    return banPlayer(this.bans, { ...input, durationSeconds: input.durationSeconds ?? null });
  }

  unban(input: Parameters<ChatModeration['unban']>[0]) {
    return unbanPlayer(this.bans, input);
  }

  listBans(userIds?: readonly Uuid[]) {
    return listPlayerBans(this.bans, userIds);
  }
}
