import type {
  RealtimeClientAuthorizer,
  RealtimeClientAuthorizerInput,
  RealtimeConnectionGrant,
} from '@openora/core/contracts';

type SseClientAuthorizerOptions = {
  streamPath?: string;
};

export function createSseClientAuthorizer({
  streamPath = '/chat/stream',
}: SseClientAuthorizerOptions = {}) {
  return {
    issueGrant: ({ channels }: RealtimeClientAuthorizerInput): RealtimeConnectionGrant => ({
      provider: 'sse',
      streamPath,
      channels,
    }),
  } satisfies RealtimeClientAuthorizer;
}

export type SseClientAuthorizer = ReturnType<typeof createSseClientAuthorizer>;
