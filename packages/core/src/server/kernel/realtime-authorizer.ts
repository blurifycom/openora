import type {
  RealtimeClientAuthorizer,
  RealtimeClientAuthorizerInput,
  RealtimeConnectionGrant,
} from '@openora/core/contracts';

type SseClientAuthorizerOptions = {
  streamPath?: string;
};

type SseClientAuthorizerDeps = Required<SseClientAuthorizerOptions>;

function issueGrant(
  deps: SseClientAuthorizerDeps,
  input: RealtimeClientAuthorizerInput,
): RealtimeConnectionGrant {
  return { provider: 'sse', streamPath: deps.streamPath, channels: input.channels };
}

export function createSseClientAuthorizer({
  streamPath = '/chat/stream',
}: SseClientAuthorizerOptions = {}) {
  const deps: SseClientAuthorizerDeps = { streamPath };
  return {
    issueGrant: (input: RealtimeClientAuthorizerInput) => issueGrant(deps, input),
  } satisfies RealtimeClientAuthorizer;
}

export type SseClientAuthorizer = ReturnType<typeof createSseClientAuthorizer>;
