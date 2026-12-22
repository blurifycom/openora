import { randomUUID } from 'node:crypto';
import { createEventStreamGenerator, type OssContext } from '@openora/core/server';
import { ACCESS_REVOKED_SIGNAL, GLOBAL_CHAT_ROOM_ID, chatChannel } from '@openora/core/contracts';
import { subscribeSignals, subscribeRoom } from '../service/stream/subscribe-room.js';
import { listRooms } from '../service/room/list-rooms.js';
import { type ChatOs, type ChatRouterDeps, resolveViewerId, authorizeChannel } from './shared.js';
import { type ChatMessage, type ChatRoom, type ChatRoomStreamEvent } from '../contract/index.js';

function isAccessRevoked(event: ChatRoomStreamEvent) {
  return event.type === 'signal' && event.signal.name === ACCESS_REVOKED_SIGNAL;
}

async function* messagesOf(
  events: AsyncGenerator<ChatRoomStreamEvent>,
): AsyncGenerator<ChatMessage> {
  for await (const event of events) {
    if (event.type === 'message') {
      yield event.message;
    }
  }
}

async function openRoomStream(
  chatService: ChatRouterDeps['chatService'],
  input: { roomId?: ChatRoom['id'] | null },
  context: OssContext,
  signal: AbortSignal | undefined,
) {
  const roomId = await authorizeChannel(chatService, input, context);
  return createEventStreamGenerator<ChatRoomStreamEvent>(
    (push) => subscribeRoom(chatService, roomId, push, resolveViewerId(context)),
    {
      signal,
      endAfter: isAccessRevoked,
      ready: async () => {
        await authorizeChannel(chatService, input, context);
      },
    },
  );
}

export function streamRouter(os: ChatOs, { chatService, authorizer }: ChatRouterDeps) {
  return {
    getConnection: os.getConnection.handler(async ({ input, context }) => {
      context.resHeaders?.set('cache-control', 'no-store');
      const viewerId = resolveViewerId(context);
      if (!viewerId) {
        const anonymousId = `anonymous:${randomUUID()}`;
        return authorizer.issueGrant({
          userId: anonymousId,
          clientId: anonymousId,
          channels: [chatChannel(null)],
        });
      }
      const rooms = await listRooms(chatService, viewerId);
      const globalRoom = rooms.find((room) => room.slug === GLOBAL_CHAT_ROOM_ID);
      const channels = [
        ...(globalRoom && !globalRoom.isBanned ? [chatChannel(null)] : []),
        ...rooms
          .filter((room) => room.slug !== GLOBAL_CHAT_ROOM_ID && !room.isBanned)
          .map((room) => chatChannel(room.id)),
      ];
      return authorizer.issueGrant({
        userId: viewerId,
        clientId: input.clientId ? `${viewerId}:${input.clientId}` : viewerId,
        channels,
      });
    }),

    streamRoom: os.streamRoom.handler(({ input, signal, context }) =>
      openRoomStream(chatService, input, context, signal),
    ),

    streamMessages: os.streamMessages.handler(async ({ input, signal, context }) =>
      messagesOf(await openRoomStream(chatService, input, context, signal)),
    ),

    streamSignals: os.streamSignals.handler(async ({ input, signal, context }) => {
      const roomId = await authorizeChannel(chatService, input, context);
      return createEventStreamGenerator(
        (push) => subscribeSignals(chatService, roomId, push, resolveViewerId(context)),
        {
          signal,
          endAfter: (event) => event.name === ACCESS_REVOKED_SIGNAL,
          ready: async () => {
            await authorizeChannel(chatService, input, context);
          },
        },
      );
    }),
  };
}
