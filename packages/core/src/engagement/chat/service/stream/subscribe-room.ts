import { randomUUID } from 'node:crypto';
import { chatChannel, createCell, type RealtimeSignal } from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import type { ChatRoom, ChatMessage, ChatRoomStreamEvent } from '../../contract/index.js';
import { excludedSenderIdsFor } from '../relation/excluded-sender-ids-for.js';
import type { ChatDeps } from '../shared/deps.js';

function subscribeMessages(
  deps: ChatDeps,
  roomId: ChatRoom['id'] | null,
  listener: (message: ChatMessage) => void,
  viewerId?: User['id'],
) {
  const connectionId = randomUUID();
  const channel = chatChannel(roomId);
  const presenceMemberId = viewerId ?? `anonymous:${connectionId}`;
  const presence = deps.transport.presence;
  presence?.join(channel, presenceMemberId, connectionId);
  const active = createCell(true);
  const blocked = createCell<ReadonlySet<User['id']> | null>(viewerId ? null : new Set());
  const pending = createCell<readonly ChatMessage[]>([]);
  const deliver = (message: ChatMessage) => {
    const blockedIds = blocked.get();
    if (blockedIds && !blockedIds.has(message.userId)) {
      listener(message);
    }
  };
  if (viewerId) {
    excludedSenderIdsFor(deps, viewerId)
      .catch(() => new Set<User['id']>())
      .then((ids) => {
        if (!active.get()) {
          return;
        }
        blocked.set(ids);
        for (const message of pending.get()) {
          deliver(message);
        }
        pending.set([]);
      });
  }
  const unsubscribe = deps.transport.subscribe<ChatMessage>(
    channel,
    (message) => {
      if (!active.get()) {
        return;
      }
      if (blocked.get() === null) {
        pending.update((waiting) => [...waiting, message]);
      } else {
        deliver(message);
      }
    },
    viewerId,
  );
  return () => {
    active.set(false);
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
