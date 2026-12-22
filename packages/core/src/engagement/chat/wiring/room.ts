import type { ChatContextRooms } from '@openora/core/contracts';
import {
  addContextRoomMember,
  removeContextRoomMember,
} from '../service/room/add-context-room-member.js';
import {
  closeContextRoom,
  ensureContextRoom,
  findContextRoom,
  postContextRoomEvent,
} from '../service/room/ensure-context-room.js';
import type { ContextRoomDeps } from '../service/room/write-context-room.js';

export function createChatContextRooms(deps: ContextRoomDeps): ChatContextRooms {
  return {
    ensureRoom: (input) => ensureContextRoom(deps, input),
    findRoom: (ref, tx) => findContextRoom(deps, ref, tx),
    addMember: (input) => addContextRoomMember(deps, input),
    removeMember: (input) => removeContextRoomMember(deps, input),
    close: (input) => closeContextRoom(deps, input),
    postSystemEvent: (input) => postContextRoomEvent(deps, input),
  };
}
