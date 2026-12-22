import { inArray, and, eq, sql } from 'drizzle-orm';
import { chatRoomInvite } from '../../schema/index.js';
import {
  type ExpiredInvite,
  expirePendingInvites,
  emitExpiredInvites,
} from './expire-pending-invites.js';
import { liveInvite } from './live-invite.js';
import type { RoomInviteDeps } from './room-invite-deps.js';

const INVITE_EXPIRY_BATCH_SIZE = 500;

export async function expireLapsedInvites(deps: RoomInviteDeps) {
  const db = deps.drizzle.db;
  let expired = 0;
  let batch: ExpiredInvite[];
  do {
    batch = await expirePendingInvites(
      db,
      inArray(
        chatRoomInvite.id,
        db
          .select({ id: chatRoomInvite.id })
          .from(chatRoomInvite)
          .where(
            and(eq(chatRoomInvite.status, 'pending'), sql`not (${liveInvite(db, new Date())})`),
          )
          .limit(INVITE_EXPIRY_BATCH_SIZE),
      ),
    );
    emitExpiredInvites(deps.events, batch);
    expired += batch.length;
  } while (batch.length === INVITE_EXPIRY_BATCH_SIZE);
  return expired;
}
