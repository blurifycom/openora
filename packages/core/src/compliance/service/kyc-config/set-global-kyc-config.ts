import { eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { moneyEquals, findOneOrThrow } from '@openora/core/server';
import type { SetGlobalKycConfigInput } from '../../contract/index.js';
import { globalKycConfig } from '../../schema/index.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { hasExpectedVersion } from '../shared/has-expected-version.js';
import { toGlobalKycConfigView } from './get-global-kyc-config.js';
import {
  GlobalKycConfigNotFoundError,
  GlobalKycConfigVersionConflictError,
} from './kyc-config.errors.js';

function moneyEqualsOrBothNull(a: string | null, b: string | null) {
  return a === null || b === null ? a === b : moneyEquals(a, b);
}

export async function setGlobalKycConfig(
  deps: GeoDeps,
  input: SetGlobalKycConfigInput,
  actorId: User['id'],
  meta?: ClientMeta,
) {
  return deps.drizzle.db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(globalKycConfig)
      .values({ singletonKey: 'global' })
      .onConflictDoNothing()
      .returning();
    const before =
      inserted ??
      findOneOrThrow(
        await tx
          .select()
          .from(globalKycConfig)
          .where(eq(globalKycConfig.singletonKey, 'global'))
          .for('update'),
        new GlobalKycConfigNotFoundError('global'),
      );

    if (!hasExpectedVersion(before.updatedAt, input.expectedUpdatedAt)) {
      throw new GlobalKycConfigVersionConflictError();
    }
    const next = {
      enabled: input.enabled,
      withdrawalThreshold:
        input.withdrawalThreshold === undefined
          ? before.withdrawalThreshold
          : input.withdrawalThreshold,
      cumulativeDepositThreshold:
        input.cumulativeDepositThreshold ?? before.cumulativeDepositThreshold,
    };
    if (
      before.enabled === next.enabled &&
      moneyEqualsOrBothNull(before.withdrawalThreshold, next.withdrawalThreshold) &&
      moneyEquals(before.cumulativeDepositThreshold, next.cumulativeDepositThreshold)
    ) {
      return toGlobalKycConfigView(before);
    }

    const row = findOneOrThrow(
      await tx
        .update(globalKycConfig)
        .set({ ...next, updatedAt: new Date(), updatedBy: actorId })
        .where(eq(globalKycConfig.id, before.id))
        .returning(),
      new GlobalKycConfigNotFoundError('global'),
    );

    await deps.audit.recordInTransaction(tx, {
      actorId,
      actorType: 'admin',
      action: 'compliance.global_kyc.set',
      resourceType: 'global-kyc-config',
      resourceId: 'global',
      before: {
        enabled: before.enabled,
        withdrawalThreshold: before.withdrawalThreshold,
        cumulativeDepositThreshold: before.cumulativeDepositThreshold,
      },
      after: {
        enabled: row.enabled,
        withdrawalThreshold: row.withdrawalThreshold,
        cumulativeDepositThreshold: row.cumulativeDepositThreshold,
      },
      ...meta,
    });

    return toGlobalKycConfigView(row);
  });
}
