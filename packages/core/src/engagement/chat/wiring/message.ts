import type { ChatSystemWriter } from '@openora/core/contracts';
import { postSystemMessage, updateSystemMessage } from '../service/message/post-system-message.js';
import type { ChatDeps } from '../service/shared/deps.js';

export function createChatSystemWriter(deps: ChatDeps): ChatSystemWriter {
  return {
    postSystemMessage: (args) => postSystemMessage(deps, args),
    updateSystemMessage: (args) => updateSystemMessage(deps, args),
  };
}
