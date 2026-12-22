import {
  CHAT_BLOCK_READER_ROUTES,
  ChatBlockReaderWire,
  type ChatBlockReader,
  type Uuid,
} from '@openora/core/contracts';
import { upstreamDownAs503, type InternalClient } from '@openora/core/server';

type RemoteChatBlockReaderDeps = {
  client: InternalClient;
};

function getExcludedUserIds(deps: RemoteChatBlockReaderDeps, viewerId: Uuid): Promise<string[]> {
  return read(deps, 'excluded', viewerId);
}

function getBlockedUserIds(deps: RemoteChatBlockReaderDeps, viewerId: Uuid): Promise<string[]> {
  return read(deps, 'blocked', viewerId);
}

function getBlockerIds(deps: RemoteChatBlockReaderDeps, userId: Uuid): Promise<string[]> {
  return read(deps, 'blockers', userId);
}

async function read(
  deps: RemoteChatBlockReaderDeps,
  route: keyof typeof CHAT_BLOCK_READER_ROUTES,
  userId: Uuid,
) {
  try {
    const reply = ChatBlockReaderWire[route].output.parse(
      await deps.client.request('POST', CHAT_BLOCK_READER_ROUTES[route], { userId }),
    );
    return reply.userIds;
  } catch (err) {
    throw upstreamDownAs503(err);
  }
}

export function createRemoteChatBlockReader(deps: RemoteChatBlockReaderDeps) {
  return {
    getExcludedUserIds: (viewerId: Uuid) => getExcludedUserIds(deps, viewerId),
    getBlockedUserIds: (viewerId: Uuid) => getBlockedUserIds(deps, viewerId),
    getBlockerIds: (userId: Uuid) => getBlockerIds(deps, userId),
  } satisfies ChatBlockReader;
}

export type RemoteChatBlockReader = ReturnType<typeof createRemoteChatBlockReader>;
