import { type KycTier, type KycStatus, KycTierSchema } from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import { desc, sql, count, inArray, eq, and, asc } from '@openora/core/server/orm';
import {
  type KycQueueInput,
  type KycQueue,
  KYC_QUEUE_STATUSES,
  KycQueueStatusSchema,
  KycDocumentTypeSchema,
} from '../../contract/index.js';
import { kycVerification } from '../../schema/index.js';
import { isStandingKycVerification } from '../kyc-submission/is-standing-kyc-verification.js';
import type { ComplianceQueueDeps } from './deps.js';
import { hoursBetween } from './hours-between.js';
import { unappliedKycDecisions } from './unapplied-kyc-decisions.js';

function latestKycVerifications(deps: ComplianceQueueDeps) {
  return deps.drizzle.db
    .selectDistinctOn([kycVerification.userId, kycVerification.tier], {
      id: kycVerification.id,
      userId: kycVerification.userId,
      tier: kycVerification.tier,
      status: kycVerification.status,
      triggeredBy: kycVerification.triggeredBy,
      documentTypes: kycVerification.documentTypes,
      submittedAt: kycVerification.submittedAt,
    })
    .from(kycVerification)
    .where(isStandingKycVerification)
    .orderBy(kycVerification.userId, kycVerification.tier, desc(kycVerification.createdAt))
    .as('latest');
}

export async function kycQueue(
  deps: ComplianceQueueDeps,
  { tier, status, limit }: KycQueueInput,
  now: Date = new Date(),
): Promise<KycQueue> {
  const db = deps.drizzle.db;
  const latest = latestKycVerifications(deps);
  const waitHours = sql<
    number | null
  >`avg(extract(epoch from (${now.toISOString()}::timestamptz - ${latest.submittedAt})) / 3600)`.mapWith(
    (value: string | null) => (value === null ? null : Number(value)),
  );
  const [counts, oldest, unapplied] = await Promise.all([
    db
      .select({ tier: latest.tier, status: latest.status, count: count(), waitHours })
      .from(latest)
      .where(inArray(latest.status, [...KYC_QUEUE_STATUSES]))
      .groupBy(latest.tier, latest.status),
    db
      .select({
        verificationId: latest.id,
        playerId: player.id,
        tier: latest.tier,
        status: latest.status,
        triggeredBy: latest.triggeredBy,
        documentTypes: latest.documentTypes,
        submittedAt: latest.submittedAt,
      })
      .from(latest)
      .leftJoin(player, eq(player.userId, latest.userId))
      .where(
        and(
          status ? eq(latest.status, status) : inArray(latest.status, [...KYC_QUEUE_STATUSES]),
          tier ? eq(latest.tier, tier) : undefined,
        ),
      )
      .orderBy(asc(latest.submittedAt), asc(latest.id))
      .limit(limit),
    unappliedKycDecisions(deps, { tier, limit }, now),
  ]);
  const countOf = (rowTier: KycTier, rowStatus: KycStatus) =>
    counts.find((row) => row.tier === rowTier && row.status === rowStatus)?.count ?? 0;
  const pending = counts.filter((row) => row.status === 'pending');
  const pendingCount = pending.reduce((sum, row) => sum + row.count, 0);
  const pendingWait = pending.reduce((sum, row) => sum + (row.waitHours ?? 0) * row.count, 0);
  return {
    pendingCount,
    resubmissionRequestedCount: counts
      .filter((row) => row.status === 'resubmission_requested')
      .reduce((sum, row) => sum + row.count, 0),
    byTier: KycTierSchema.options
      .map((rowTier) => ({
        tier: rowTier,
        pending: countOf(rowTier, 'pending'),
        resubmissionRequested: countOf(rowTier, 'resubmission_requested'),
      }))
      .filter((row) => row.pending + row.resubmissionRequested > 0),
    avgPendingWaitHours:
      pendingCount === 0 ? null : Math.round((pendingWait / pendingCount) * 10) / 10,
    oldest: oldest.map((row) => ({
      verificationId: row.verificationId,
      playerId: row.playerId,
      tier: row.tier,
      status: KycQueueStatusSchema.parse(row.status),
      triggeredBy: row.triggeredBy,
      documentTypes: row.documentTypes.filter(
        (type) => KycDocumentTypeSchema.safeParse(type).success,
      ),
      submittedAt: row.submittedAt.toISOString(),
      waitHours: hoursBetween(row.submittedAt, now),
    })),
    ...unapplied,
  };
}
