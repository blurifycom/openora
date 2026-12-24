import type { KycTier } from '@openora/core/contracts';
import { and, asc, count, eq, gt, isNull, notExists, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { KycQueue } from '../../contract/index.js';
import { KYC_UNAPPLIED_VISIBLE_DAYS } from '../../contract/shared.js';
import { kycUnappliedDecision, kycVerification } from '../../schema/index.js';
import type { ComplianceQueueDeps } from './deps.js';
import { hoursBetween } from './hours-between.js';

const owned = alias(kycVerification, 'owned');
const later = alias(kycVerification, 'later');

function laterDecisionOfPlayer({ drizzle }: ComplianceQueueDeps) {
  return drizzle.db
    .select({ id: later.id })
    .from(owned)
    .innerJoin(later, and(eq(later.userId, owned.userId), eq(later.tier, owned.tier)))
    .where(
      and(
        eq(owned.referenceId, kycUnappliedDecision.referenceId),
        or(
          isNull(kycUnappliedDecision.tier),
          sql`${owned.tier}::text = ${kycUnappliedDecision.tier}`,
        ),
        or(
          gt(later.createdAt, kycUnappliedDecision.receivedAt),
          and(
            eq(later.id, owned.id),
            sql`${later.decisionReceivedAt} >= ${kycUnappliedDecision.receivedAt}`,
          ),
        ),
      ),
    );
}

export async function unappliedKycDecisions(
  deps: ComplianceQueueDeps,
  { tier, limit }: { tier: KycTier | undefined; limit: number },
  now: Date,
): Promise<Pick<KycQueue, 'unappliedDecisionCount' | 'unappliedDecisions'>> {
  const open = and(
    sql`${kycUnappliedDecision.receivedAt} > ${now.toISOString()}::timestamptz - make_interval(days => ${KYC_UNAPPLIED_VISIBLE_DAYS})`,
    tier ? or(eq(kycUnappliedDecision.tier, tier), isNull(kycUnappliedDecision.tier)) : undefined,
    notExists(laterDecisionOfPlayer(deps)),
  );
  const [[total], rows] = await Promise.all([
    deps.drizzle.db.select({ count: count() }).from(kycUnappliedDecision).where(open),
    deps.drizzle.db
      .select()
      .from(kycUnappliedDecision)
      .where(open)
      .orderBy(asc(kycUnappliedDecision.receivedAt), asc(kycUnappliedDecision.id))
      .limit(limit),
  ]);
  return {
    unappliedDecisionCount: total?.count ?? 0,
    unappliedDecisions: rows.map(({ referenceId, status, reason, receivedAt, ...row }) => ({
      referenceId,
      tier: row.tier,
      status,
      reason,
      receivedAt: receivedAt.toISOString(),
      waitHours: hoursBetween(receivedAt, now),
    })),
  };
}
