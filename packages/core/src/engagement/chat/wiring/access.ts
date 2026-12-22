import { type Uuid } from '@openora/core/contracts';
import { chatDepsFrom } from './message.js';
import {
  ChatRoomNotMemberError,
  ChatPlayerBannedError,
  ChatRoomNotFoundError,
} from '../service/shared/shared.errors.js';
import {
  mapErrors,
  type CoreTokenCatalog,
  type DrizzleTx,
  type TypedContainer,
} from '@openora/core/server';
import { verifyRoomAccess } from '../service/access/verify-room-access.js';

export function createChatRoomAccess(c: TypedContainer<CoreTokenCatalog>) {
  return {
    verifyRoomAccess: async (roomId: Uuid, viewerId: Uuid, tx?: unknown) => {
      await mapErrors(
        {
          NOT_FOUND: ChatRoomNotFoundError,
          FORBIDDEN: [ChatRoomNotMemberError, ChatPlayerBannedError],
        },
        () => verifyRoomAccess(chatDepsFrom(c), roomId, viewerId, tx as DrizzleTx | undefined),
      );
    },
  };
}
