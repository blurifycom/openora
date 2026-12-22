import { eq, and, desc, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { type User, resolveExchangeRatePivot } from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import { mapConcurrent, sumInPivot, reportError, findOneOrThrow } from '@openora/core/server';
import { kycVerification } from '../../schema/index.js';
import { applyStandingStatus } from '../kyc-decision/apply-standing-status.js';
import { emitKycUpdated } from '../kyc-decision/emit-kyc-updated.js';
import { withKycSubmitLock } from '../kyc-submission/with-kyc-submit-lock.js';
import { refuseLiveKycSubmission } from '../kyc-submission/has-live-kyc-submission.js';
import { type KycDeps, kycLogger } from '../kyc/deps.js';
import { kycProvider } from '../kyc/kyc-provider.js';
import { KycVerificationNotFoundError } from '../kyc/kyc.errors.js';
import { isReverifyCandidate, lockPlayerRow } from '../shared/underage-holds.js';

async function unpricedCurrencies(
  deps: KycDeps,
  rows: readonly { currency: string; total: string }[],
  pivotCurrency: string,
): Promise<string[]> {
  const others = rows.filter((row) => row.currency.toUpperCase() !== pivotCurrency.toUpperCase());
  const checked = await mapConcurrent(others, 5, async (row) => ({
    currency: row.currency,
    priced: deps.exchangeRateReader
      ? (await deps.exchangeRateReader.convert(row.total, row.currency, pivotCurrency)) !== null
      : false,
  }));
  return checked.filter((row) => !row.priced).map((row) => row.currency);
}

export async function reverifyOnDeposit(deps: KycDeps, userId: User['id']) {
  const [standing] = await deps.drizzle.db
    .select({ kycStatus: player.kycStatus })
    .from(player)
    .where(eq(player.userId, userId));
  if (!(await isReverifyCandidate(deps.drizzle.db, userId, standing))) {
    return;
  }

  const depositsByCurrency = await deps.walletReader.getDepositsByCurrency(userId);
  const pivotCurrency = resolveExchangeRatePivot(deps.platformConfig?.exchangeRate);
  const totalDeposits = await sumInPivot(
    depositsByCurrency,
    pivotCurrency,
    deps.exchangeRateReader,
  );
  if (totalDeposits === null) {
    const unpriced = await unpricedCurrencies(deps, depositsByCurrency, pivotCurrency);
    const err = new Error(
      `handleDeposit: no rate for ${unpriced.join(', ')} into ${pivotCurrency}`,
    );
    kycLogger.error(
      { err, userId, unpriced, pivotCurrency },
      'handleDeposit: could not price a deposit currency, skipping re-KYC evaluation',
    );
    reportError(err, { userId, extra: { unpriced, pivotCurrency } });
    return;
  }

  await withKycSubmitLock(deps.drizzle.db, userId, 'basic', async (trx) => {
    await refuseLiveKycSubmission(trx, userId, 'basic');
    const current = await lockPlayerRow(trx, userId);
    if (!current || !(await isReverifyCandidate(trx, userId, current))) {
      return;
    }

    const [lastFire] = await trx
      .select({ triggerDeposits: kycVerification.triggerDeposits })
      .from(kycVerification)
      .where(
        and(
          eq(kycVerification.userId, userId),
          eq(kycVerification.tier, 'basic'),
          eq(kycVerification.triggeredBy, 'reverify_threshold'),
        ),
      )
      .orderBy(desc(kycVerification.createdAt))
      .limit(1);

    const snapshot = {
      totalDeposits,
      currency: pivotCurrency,
      lastTriggeredDeposits: lastFire?.triggerDeposits ?? '0',
    };
    const thresholds = deps.platformConfig?.kyc?.reverifyThresholds;
    if (!deps.reKycTrigger.requiresReverify(snapshot, thresholds)) {
      return;
    }

    const reason = `Cumulative deposits ${totalDeposits} ${snapshot.currency} crossed the re-KYC threshold`;
    const inserted = await trx
      .insert(kycVerification)
      .values({
        userId,
        provider: kycProvider(deps),
        referenceId: `reverify-${randomUUID()}`,
        tier: 'basic',
        status: 'resubmission_requested',
        documentTypes: [],
        triggeredBy: 'reverify_threshold',
        triggerDeposits: totalDeposits,
        decisionReason: reason,
        createdAt: sql`clock_timestamp()`,
      })
      .returning();
    const row = findOneOrThrow(inserted, new KycVerificationNotFoundError(userId));
    const playerTransition = await applyStandingStatus(deps, trx, row, {
      actorId: null,
      source: 'reverify',
      reason,
    });
    await emitKycUpdated(deps, trx, {
      userId,
      tier: 'basic',
      status: 'resubmission_requested',
      previousStatus: current.kycStatus,
      playerTransition,
      actorId: null,
      reason,
      source: 'reverify',
    });
    await deps.events.emitInTransaction(trx, 'compliance.kyc.reverify_required', {
      userId,
      playerId: current.id,
      reason,
      tier: 'basic',
    });
  });
}
