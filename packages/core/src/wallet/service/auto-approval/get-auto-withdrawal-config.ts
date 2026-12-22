import { eq } from 'drizzle-orm';
import type { WalletAutoWithdrawalConfig } from '../../contract/index.js';
import {
  type WalletAutoWithdrawalConfig as WalletAutoWithdrawalConfigRow,
  walletAutoWithdrawalConfig,
} from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { AutoWithdrawalConfigNotFoundError } from './auto-approval.errors.js';

export function toAutoWithdrawalConfigDto(
  row: WalletAutoWithdrawalConfigRow,
): WalletAutoWithdrawalConfig {
  return {
    id: row.id,
    fiatThreshold: row.fiatThreshold,
    cryptoThreshold: row.cryptoThreshold,
    excludeRiskFlags: row.excludeRiskFlags,
    velocityCount: row.velocityCount,
    velocityWindowHours: row.velocityWindowHours,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function getAutoWithdrawalConfig(
  deps: WalletDeps,
): Promise<WalletAutoWithdrawalConfig> {
  const config = await getAutoWithdrawalConfigOrNull(deps);
  if (!config) {
    throw new AutoWithdrawalConfigNotFoundError('global');
  }
  return config;
}

export async function getAutoWithdrawalConfigOrNull(
  deps: WalletDeps,
): Promise<WalletAutoWithdrawalConfig | null> {
  const [row] = await deps.drizzle.db
    .select()
    .from(walletAutoWithdrawalConfig)
    .where(eq(walletAutoWithdrawalConfig.singletonKey, 'global'));
  return row ? toAutoWithdrawalConfigDto(row) : null;
}
