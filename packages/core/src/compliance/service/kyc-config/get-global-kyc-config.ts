import { eq } from 'drizzle-orm';
import {
  globalKycConfig,
  GLOBAL_KYC_ENABLED_DEFAULT,
  GLOBAL_KYC_CUMULATIVE_DEPOSIT_THRESHOLD_DEFAULT,
} from '../../schema/index.js';
import type { GeoDeps } from '../shared/geo-deps.js';

export function toGlobalKycConfigView(row: typeof globalKycConfig.$inferSelect) {
  return {
    enabled: row.enabled,
    withdrawalThreshold: row.withdrawalThreshold,
    cumulativeDepositThreshold: row.cumulativeDepositThreshold,
    updatedAt: row.updatedAt?.toISOString() ?? null,
    updatedBy: row.updatedBy,
  };
}

export async function getGlobalKycConfig(deps: GeoDeps) {
  const [row] = await deps.drizzle.db
    .select()
    .from(globalKycConfig)
    .where(eq(globalKycConfig.singletonKey, 'global'));
  return row
    ? toGlobalKycConfigView(row)
    : {
        enabled: GLOBAL_KYC_ENABLED_DEFAULT,
        withdrawalThreshold: null,
        cumulativeDepositThreshold: GLOBAL_KYC_CUMULATIVE_DEPOSIT_THRESHOLD_DEFAULT,
        updatedAt: null,
        updatedBy: null,
      };
}
