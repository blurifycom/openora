import { randomUUID } from 'node:crypto';
import { chatChannel, type RealtimeSignal } from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import type { ChatRoom, ChatMessage, ChatRoomStreamEvent } from '../../contract/index.js';
import { excludedSenderIdsFor } from '../relation/excluded-sender-ids-for.js';
import type { ChatDeps } from '../shared/deps.js';

export function subscribeMessages(
  deps: ChatDeps,
  roomId: ChatRoom['id'] | null,
  listener: (message: ChatMessage) => void,
  viewerId?: User['id'],
  connectionId: string = randomUUID(),
) {
  const channel = chatChannel(roomId);
  const presenceMemberId = viewerId ?? `anonymous:${connectionId}`;
  const presence = deps.transport.presence;
  presence?.join(channel, presenceMemberId, connectionId);
  let active = true;
  let blocked: ReadonlySet<User['id']> | null = viewerId ? null : new Set();
  const pending: ChatMessage[] = [];
  const deliver = (message: ChatMessage) => {
    if (blocked && !blocked.has(message.userId)) {
      listener(message);
    }
  };
  if (viewerId) {
    excludedSenderIdsFor(deps, viewerId)
      .catch(() => new Set<User['id']>())
      .then((ids) => {
        if (!active) {
          return;
        }
        blocked = ids;
        for (const message of pending) {
          deliver(message);
        }
        pending.length = 0;
      });
  }
  const unsubscribe = deps.transport.subscribe<ChatMessage>(
    channel,
    (message) => {
      if (!active) {
        return;
      }
      if (blocked === null) {
        pending.push(message);
      } else {
        deliver(message);
      }
    },
    viewerId,
  );
  return () => {
    active = false;
    unsubscribe();
    presence?.leave(channel, presenceMemberId, connectionId);
  };
}

export function subscribeSignals(
  deps: ChatDeps,
  roomId: ChatRoom['id'] | null,
  listener: (signal: RealtimeSignal) => void,
  viewerId?: User['id'],
) {
  return deps.transport.subscribeSignal?.(chatChannel(roomId), listener, viewerId) ?? (() => {});
}

export function subscribeRoom(
  deps: ChatDeps,
  roomId: ChatRoom['id'] | null,
  listener: (event: ChatRoomStreamEvent) => void,
  viewerId?: User['id'],
) {
  const unsubscribeMessages = subscribeMessages(
    deps,
    roomId,
    (message) => listener({ type: 'message', message }),
    viewerId,
  );
  const unsubscribeSignals = subscribeSignals(
    deps,
    roomId,
    (signal) => listener({ type: 'signal', signal }),
    viewerId,
  );
  return () => {
    unsubscribeSignals();
    unsubscribeMessages();
  };
}
