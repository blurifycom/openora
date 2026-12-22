import { type RealtimeTransport, chatChannel } from '@openora/core/contracts';
import { chatLogger } from '../shared/chat-logger.js';

export function publishChatEvent<T>(
  transport: RealtimeTransport,
  roomId: string | null,
  event: T,
): void {
  void Promise.resolve()
    .then(() => transport.publish(chatChannel(roomId), event))
    .catch((err: unknown) => {
      chatLogger.error({ err, roomId }, 'chat realtime publish failed');
    });
}
