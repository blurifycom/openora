import { and, eq } from 'drizzle-orm';
import type { WalletProviderRef } from '@openora/core/contracts';
import { walletTransaction } from '../../schema/index.js';

export function providerRefCondition(
  providerName: string,
  providerRefId: WalletProviderRef['providerRefId'],
) {
  return and(
    eq(walletTransaction.providerName, providerName),
    eq(walletTransaction.providerRefId, providerRefId),
  );
}
