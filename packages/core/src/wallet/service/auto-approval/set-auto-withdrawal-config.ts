import { eq } from 'drizzle-orm';
import type { User, TagKey, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import type { WalletAutoWithdrawalConfig } from '../../contract/index.js';
import { walletAutoWithdrawalConfig } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { AutoWithdrawalConfigNotFoundError } from './auto-approval.errors.js';
import { toAutoWithdrawalConfigDto } from './get-auto-withdrawal-config.js';

export async function setAutoWithdrawalConfig(
  deps: WalletDeps,
  adminId: User['id'],
  {
    fiatThreshold,
    cryptoThreshold,
    excludeRiskFlags,
    velocityCount,
    velocityWindowHours,
  }: {
    fiatThreshold: string;
    cryptoThreshold: string;
    excludeRiskFlags: TagKey[];
    velocityCount: number | null;
    velocityWindowHours: number;
  },
  meta?: ClientMeta,
): Promise<WalletAutoWithdrawalConfig> {
  return deps.drizzle.db.transaction(async (txn) => {
    const [before] = await txn
      .select()
      .from(walletAutoWithdrawalConfig)
      .where(eq(walletAutoWithdrawalConfig.singletonKey, 'global'));
    const rows = await txn
      .insert(walletAutoWithdrawalConfig)
      .values({
        singletonKey: 'global',
        fiatThreshold,
        cryptoThreshold,
        excludeRiskFlags,
        velocityCount,
        velocityWindowHours,
        updatedBy: adminId,
      })
      .onConflictDoUpdate({
        target: walletAutoWithdrawalConfig.singletonKey,
        set: {
          fiatThreshold,
          cryptoThreshold,
          excludeRiskFlags,
          velocityCount,
          velocityWindowHours,
          updatedBy: adminId,
        },
      })
      .returning();
    const config = toAutoWithdrawalConfigDto(
      findOneOrThrow(rows, new AutoWithdrawalConfigNotFoundError('global')),
    );
    await deps.audit.recordInTransaction(txn, {
      actorId: adminId,
      actorType: 'admin',
      action: 'wallet.auto_withdrawal_config.set',
      resourceType: 'auto_withdrawal_config',
      resourceId: config.id,
      before: before
        ? {
            fiatThreshold: before.fiatThreshold,
            cryptoThreshold: before.cryptoThreshold,
            excludeRiskFlags: before.excludeRiskFlags,
            velocityCount: before.velocityCount,
            velocityWindowHours: before.velocityWindowHours,
          }
        : null,
      after: {
        fiatThreshold: config.fiatThreshold,
        cryptoThreshold: config.cryptoThreshold,
        excludeRiskFlags: config.excludeRiskFlags,
        velocityCount: config.velocityCount,
        velocityWindowHours: config.velocityWindowHours,
      },
      ...meta,
    });
    return config;
  });
}
