import { sql } from 'drizzle-orm';
import { type KycUnappliedDecision, kycUnappliedDecision } from '../../schema/index.js';
import { type KycDeps, kycLogger } from '../kyc/deps.js';
import { KycReferenceUnknownError } from '../kyc/kyc.errors.js';

export async function recordUnappliedKycDecision(
  { drizzle, audit }: Pick<KycDeps, 'drizzle' | 'audit'>,
  decision: Pick<KycUnappliedDecision, 'referenceId' | 'tier' | 'status' | 'receivedAt'>,
  error: Error,
): Promise<void> {
  const { referenceId, tier, status, receivedAt } = decision;
  const reason =
    error instanceof KycReferenceUnknownError ? 'unknown_reference' : 'processing_failed';
  kycLogger.error(
    { err: error, referenceId, tier, status, reason },
    'KYC decision not applied after every retry',
  );
  await drizzle.db.transaction(async (trx) => {
    const latest = { status, reason, receivedAt } as const;
    const [recorded] = await trx
      .insert(kycUnappliedDecision)
      .values({ referenceId, tier, ...latest })
      .onConflictDoUpdate({
        target: [kycUnappliedDecision.referenceId, kycUnappliedDecision.tier],
        set: latest,
        setWhere: sql`${kycUnappliedDecision.receivedAt} < excluded.received_at`,
      })
      .returning({ id: kycUnappliedDecision.id });
    if (!recorded) {
      return;
    }
    await audit.recordInTransaction(trx, {
      actorType: 'system',
      action: 'compliance.kyc.decision_not_applied',
      resourceType: 'kyc_reference',
      resourceId: referenceId,
      after: { kycStatus: status, tier, source: 'webhook', reason },
      result: 'failure',
    });
  });
}
