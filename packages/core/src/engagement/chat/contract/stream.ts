import { oc, eventIterator } from '@orpc/contract';
import * as z from 'zod';
import { UuidSchema } from '@openora/core/contracts';
import { ChatMessageSchema } from './shared.js';
import { CONNECTION_CLIENT_ID_MAX_LENGTH } from './constants.js';

export const ChatSignalSchema = z.object({ name: z.string(), payload: z.unknown() });

export type ChatSignal = z.infer<typeof ChatSignalSchema>;

export const ChatRoomStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message'), message: ChatMessageSchema }),
  z.object({ type: z.literal('signal'), signal: ChatSignalSchema }),
]);

export type ChatRoomStreamEvent = z.infer<typeof ChatRoomStreamEventSchema>;

const ChatStreamInputSchema = z.object({ roomId: UuidSchema.nullable().optional() });

export const ChatConnectionGrantSchema = z
  .object({
    provider: z.string(),
    channels: z.array(z.string()),
  })
  .loose();

export const streamContract = {
  getConnection: oc
    .route({ method: 'GET', path: '/chat/connection' })
    .input(z.object({ clientId: z.string().max(CONNECTION_CLIENT_ID_MAX_LENGTH).optional() }))
    .output(ChatConnectionGrantSchema),

  streamRoom: oc
    .route({ method: 'GET', path: '/chat/room-stream' })
    .input(ChatStreamInputSchema)
    .output(eventIterator(ChatRoomStreamEventSchema)),

  streamMessages: oc
    .route({ method: 'GET', path: '/chat/stream', deprecated: true })
    .input(ChatStreamInputSchema)
    .output(eventIterator(ChatMessageSchema)),

  streamSignals: oc
    .route({ method: 'GET', path: '/chat/signals', deprecated: true })
    .input(ChatStreamInputSchema)
    .output(eventIterator(ChatSignalSchema)),
};
