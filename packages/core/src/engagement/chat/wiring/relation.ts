import type { ChatBlockWriter } from '@openora/core/contracts';
import { blockUser } from '../service/relation/block-user.js';
import {
  getBlockedUserIds,
  getBlockerIds,
  getExcludedUserIds,
  isBlocked,
} from '../service/relation/excluded-sender-ids-for.js';
import { ignoreUser } from '../service/relation/ignore-user.js';
import type { ChatDeps } from '../service/shared/deps.js';

export function createChatBlockWriter(deps: ChatDeps): ChatBlockWriter {
  return {
    blockUser: (blockerId, blockedId) => blockUser(deps, blockerId, blockedId),
    ignoreUser: (ignorerId, ignoredId) => ignoreUser(deps, ignorerId, ignoredId),
    getExcludedUserIds: (viewerId) => getExcludedUserIds(deps, viewerId),
    getBlockedUserIds: (viewerId) => getBlockedUserIds(deps, viewerId),
    getBlockerIds: (userId) => getBlockerIds(deps, userId),
    isBlocked,
  };
}
