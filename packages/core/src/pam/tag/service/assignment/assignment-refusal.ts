import { eq } from 'drizzle-orm';
import { mapDbError } from '@openora/core/common/errors';
import type { PlayerStatus, Player, TagKey } from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import { type DrizzleDb, DrizzleTx, findOneOrThrow } from '@openora/core/server';
import { SYSTEM_ACTOR_ID } from '../../contract/index.js';
import { tag } from '../../schema/index.js';
import type { TagDeps } from '../shared/deps.js';
import { findActiveAssignmentByKey } from '../shared/find-active-assignment.js';
import { recordTagChange } from '../shared/record-tag-change.js';
import { type AssignPlayerTagArgs, assignPlayerTagInTx } from './assign-player-tag.js';
import { PlayerNotFoundError, PlayerNotEligibleForTagError } from './assignment.errors.js';

const VIP_ELIGIBLE_STATUSES: ReadonlySet<PlayerStatus> = new Set(['active', 'dormant']);

export type TagAssignmentRefusal =
  | 'player_not_found'
  | 'tag_not_found'
  | 'tag_already_active'
  | 'player_not_eligible';

type AssignablePlayer = Pick<typeof player.$inferSelect, 'id' | 'userId' | 'status'>;

function findAssignablePlayer(db: DrizzleDb | DrizzleTx, playerId: Player['id']) {
  return db
    .select({ id: player.id, userId: player.userId, status: player.status })
    .from(player)
    .where(eq(player.id, playerId));
}

async function hasActiveTag(db: DrizzleDb | DrizzleTx, playerId: Player['id'], tagKey: TagKey) {
  const [active] = await findActiveAssignmentByKey(db, playerId, tagKey);
  return active !== undefined;
}

async function isEligibleForTag(
  deps: TagDeps,
  db: DrizzleDb | DrizzleTx,
  target: AssignablePlayer,
  tagKey: TagKey,
) {
  if (tagKey !== 'vip') {
    return true;
  }
  if (!VIP_ELIGIBLE_STATUSES.has(target.status)) {
    return false;
  }
  if (await hasActiveTag(db, target.id, 'self_excluded')) {
    return false;
  }
  return !(await deps.playEligibility.isRestricted(target.userId));
}

export async function assignmentRefusal(
  deps: TagDeps,
  playerId: Player['id'],
  tagKey: TagKey,
): Promise<TagAssignmentRefusal | null> {
  const db = deps.drizzle.db;
  const [target] = await findAssignablePlayer(db, playerId).limit(1);
  if (!target) {
    return 'player_not_found';
  }
  const [catalogTag] = await db
    .select({ id: tag.id })
    .from(tag)
    .where(eq(tag.key, tagKey))
    .limit(1);
  if (!catalogTag) {
    return 'tag_not_found';
  }
  if (await hasActiveTag(db, playerId, tagKey)) {
    return 'tag_already_active';
  }
  if (!(await isEligibleForTag(deps, db, target, tagKey))) {
    return 'player_not_eligible';
  }
  return null;
}

export async function assignPlayerTagForProposal(deps: TagDeps, args: AssignPlayerTagArgs) {
  try {
    const outcome = await deps.drizzle.db.transaction(async (trx) => {
      const target = findOneOrThrow(
        await findAssignablePlayer(trx, args.playerId).for('share'),
        new PlayerNotFoundError(args.playerId),
      );
      if (await hasActiveTag(trx, target.id, args.tagKey)) {
        return { status: 'already_active' as const };
      }
      if (!(await isEligibleForTag(deps, trx, target, args.tagKey))) {
        throw new PlayerNotEligibleForTagError();
      }
      const assigned = await assignPlayerTagInTx(trx, args);
      if (assigned.status === 'already_active') {
        return assigned;
      }
      const event = await recordTagChange(deps, trx, 'tag.player.assigned', {
        playerId: args.playerId,
        tagKey: args.tagKey,
        reason: args.assignReason,
        actorId: args.assignActorUserId ?? SYSTEM_ACTOR_ID,
      });
      return { ...assigned, event };
    });
    if (outcome.status === 'created') {
      void deps.event.emit('tag.player.assigned', outcome.event);
      return { status: outcome.status, row: outcome.row };
    }
    return outcome;
  } catch (e) {
    mapDbError(e);
  }
}
