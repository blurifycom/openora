import { sql, and, eq } from 'drizzle-orm';
import type { GameCategoryMembershipTrigger } from '@openora/core/contracts';
import { createLogger, type DrizzleTx } from '@openora/core/server';
import type { CatalogActor } from '../../../shared/game-catalog.js';
import { type GameCategoryMembershipJob, SYSTEM_ACTOR_ID } from '../../contract/index.js';
import { type GameCategory, gameCategory } from '../../schema/index.js';
import { enqueueGameCategoryRank } from './sweep-game-category-ranks.js';
import type { GameCategoryMembershipDeps } from '../shared/deps.js';
import { GameCategoryNotFoundError } from '../shared/shared.errors.js';
import {
  type EvaluationSnapshot,
  type Applied,
  findCategoryMemberIds,
  diffMembership,
  lockAndDiffMembership,
  applyMembershipDiff,
} from './apply-membership-diff.js';
import {
  GameCategoryRuleUnavailableError,
  GameCategoryMembershipContendedError,
  GameCategoryNotRuleManagedError,
  GameCategoryRuleInvalidError,
} from './category.errors.js';
import {
  isUnresolvableRuleError,
  type GameCategoryRuleAuthorizer,
  resolveRuleGameIds,
} from './resolve-rule-game-ids.js';

const logger = createLogger('gaming');

const MAX_EVALUATE_ATTEMPTS = 3;

const MEMBERSHIP_LAST_ERROR_MAX = 500;

export function failureReason(err: unknown) {
  const reason =
    isUnresolvableRuleError(err) ||
    err instanceof GameCategoryRuleUnavailableError ||
    err instanceof GameCategoryMembershipContendedError
      ? err.message
      : 'The rule could not be evaluated';
  return reason.slice(0, MEMBERSHIP_LAST_ERROR_MAX);
}

type EvaluateArgs = {
  categoryId: GameCategory['id'];
  trigger: GameCategoryMembershipTrigger;
  actor?: CatalogActor;
  authorizeRule?: GameCategoryRuleAuthorizer;
};

export async function evaluateCategoryMembership(
  deps: GameCategoryMembershipDeps,
  args: EvaluateArgs,
) {
  const { categoryId, authorizeRule } = args;
  for (const attempt of Array.from({ length: MAX_EVALUATE_ATTEMPTS }, (_, index) => index)) {
    const snapshot = await claimMembershipEvaluation(deps, categoryId);
    if (authorizeRule && snapshot.membershipRule) {
      await authorizeRule(snapshot.membershipRule);
    }
    const outcome = await evaluateMembershipOnce(deps, args, snapshot);
    if (outcome === 'stale') {
      if (attempt === MAX_EVALUATE_ATTEMPTS - 1) {
        const contended = new GameCategoryMembershipContendedError(categoryId);
        await recordFailedMembershipAttempt(
          deps,
          categoryId,
          { snapshot, err: contended },
          {
            args,
            announceWhenStale: true,
          },
        );
      }
      continue;
    }
    if (outcome.diff.toAdd.length > 0 || outcome.diff.toRemove.length > 0) {
      enqueueGameCategoryRank(deps.jobQueue, categoryId);
    }
    return {
      matchedCount: outcome.matchedCount,
      addedCount: outcome.diff.toAdd.length,
      removedCount: outcome.diff.toRemove.length,
      evaluatedAt: outcome.evaluatedAt.toISOString(),
    };
  }
  throw new GameCategoryMembershipContendedError(categoryId);
}

export async function evaluateMembershipJob(
  deps: GameCategoryMembershipDeps,
  { categoryId, trigger }: GameCategoryMembershipJob,
): Promise<void> {
  try {
    await evaluateCategoryMembership(deps, { categoryId, trigger });
  } catch (err) {
    if (
      err instanceof GameCategoryNotFoundError ||
      err instanceof GameCategoryNotRuleManagedError
    ) {
      logger.info({ categoryId }, 'gaming.category.membership: not rule-managed, skipping');
      return;
    }
    if (isUnresolvableRuleError(err)) {
      logger.warn({ err, categoryId }, 'gaming.category.membership: rule does not resolve');
      return;
    }
    throw err;
  }
}

async function evaluateMembershipOnce(
  deps: GameCategoryMembershipDeps,
  args: EvaluateArgs,
  snapshot: EvaluationSnapshot,
): Promise<Applied | 'stale'> {
  const { categoryId } = args;
  const matchedIds = await resolveRuleOrRecordFailure(deps, args, snapshot);
  if (matchedIds === 'stale') {
    return 'stale';
  }
  const currentIds = await findCategoryMemberIds(deps.drizzle.db, categoryId);
  const toAdd = diffMembership(currentIds, matchedIds).toAdd;

  return deps.drizzle.db.transaction(async (tx) => {
    const locked = await lockAndDiffMembership(tx, { categoryId, snapshot, matchedIds, toAdd });
    if (locked.status === 'gone') {
      throw new GameCategoryNotFoundError(categoryId);
    }
    if (locked.status === 'stale') {
      return 'stale';
    }
    const applied = await applyMembershipDiff(tx, categoryId, locked.diff, locked.matchedCount);
    await publishMembershipEvaluation(deps, tx, args, applied);
    return applied;
  });
}

async function claimMembershipEvaluation(
  deps: GameCategoryMembershipDeps,
  categoryId: GameCategory['id'],
) {
  const [snapshot] = await deps.drizzle.db
    .update(gameCategory)
    .set({
      membershipSeq: sql`${gameCategory.membershipSeq} + 1`,
      updatedAt: sql`${gameCategory.updatedAt}`,
    })
    .where(and(eq(gameCategory.id, categoryId), eq(gameCategory.membershipMode, 'rule')))
    .returning({
      membershipRule: gameCategory.membershipRule,
      membershipSeq: gameCategory.membershipSeq,
    });
  if (snapshot) {
    return snapshot;
  }
  const [existing] = await deps.drizzle.db
    .select({ id: gameCategory.id })
    .from(gameCategory)
    .where(eq(gameCategory.id, categoryId))
    .limit(1);
  if (!existing) {
    throw new GameCategoryNotFoundError(categoryId);
  }
  throw new GameCategoryNotRuleManagedError(categoryId);
}

async function resolveRuleOrRecordFailure(
  deps: GameCategoryMembershipDeps,
  args: EvaluateArgs,
  snapshot: EvaluationSnapshot,
) {
  try {
    const rule = snapshot.membershipRule;
    if (!rule) {
      throw new GameCategoryRuleInvalidError('The stored rule no longer matches its contract');
    }
    return await resolveRuleGameIds(deps.rules, rule);
  } catch (err) {
    if (
      !(await recordFailedMembershipAttempt(deps, args.categoryId, { snapshot, err }, { args }))
    ) {
      return 'stale';
    }
    throw err;
  }
}

async function publishMembershipEvaluation(
  deps: GameCategoryMembershipDeps,
  tx: DrizzleTx,
  { categoryId, trigger, actor }: EvaluateArgs,
  { diff, matchedCount, relabeledCount }: Applied,
) {
  const changed = diff.toAdd.length > 0 || diff.toRemove.length > 0;
  if (!changed && relabeledCount === 0 && trigger !== 'admin') {
    return;
  }
  await deps.events.emitInTransaction(tx, 'gaming.category.membership_evaluated', {
    categoryId,
    actorId: actor?.actorId ?? SYSTEM_ACTOR_ID,
    trigger,
    matchedCount,
    relabeledCount,
    addedGameIds: diff.toAdd,
    removedGameIds: diff.toRemove,
    ip: actor?.ip ?? null,
    userAgent: actor?.userAgent ?? null,
  });
}

function membershipFailurePayload({ categoryId, actor }: EvaluateArgs, err: unknown) {
  return {
    categoryId,
    actorId: actor?.actorId ?? SYSTEM_ACTOR_ID,
    reason: failureReason(err),
    ip: actor?.ip ?? null,
    userAgent: actor?.userAgent ?? null,
  };
}

async function recordFailedMembershipAttempt(
  deps: GameCategoryMembershipDeps,
  categoryId: GameCategory['id'],
  { snapshot, err }: { snapshot: EvaluationSnapshot; err: unknown },
  announce: { args: EvaluateArgs; announceWhenStale?: boolean },
) {
  try {
    return await deps.drizzle.db.transaction(async (tx) => {
      const recorded = await tx
        .update(gameCategory)
        .set({
          membershipAttemptedAt: sql`now()`,
          membershipLastError: failureReason(err),
          updatedAt: sql`${gameCategory.updatedAt}`,
        })
        .where(
          and(
            eq(gameCategory.id, categoryId),
            eq(gameCategory.membershipMode, 'rule'),
            eq(gameCategory.membershipSeq, snapshot.membershipSeq),
          ),
        )
        .returning({ id: gameCategory.id });
      if (
        announce.args.trigger === 'admin' &&
        (recorded.length > 0 || announce.announceWhenStale)
      ) {
        await deps.events.emitInTransaction(
          tx,
          'gaming.category.membership_evaluation.failed',
          membershipFailurePayload(announce.args, err),
        );
      }
      return recorded.length > 0;
    });
  } catch (recordErr) {
    logger.error(
      { err: recordErr, categoryId },
      'gaming.category.membership: could not record a failed attempt',
    );
    if (announce.args.trigger === 'admin') {
      deps.events.emit(
        'gaming.category.membership_evaluation.failed',
        membershipFailurePayload(announce.args, err),
      );
    }
    return true;
  }
}
