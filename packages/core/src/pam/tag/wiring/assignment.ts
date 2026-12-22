import type { PlayerTags } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { getActiveTagKeys } from '../service/assignment/list-player-tags.js';
import type { TagDeps } from '../service/shared/deps.js';

export function playerTagsPort(deps: TagDeps): PlayerTags {
  return {
    getActiveTagKeys: (userIds, tx) => getActiveTagKeys(deps, userIds, tx as DrizzleTx | undefined),
  };
}
