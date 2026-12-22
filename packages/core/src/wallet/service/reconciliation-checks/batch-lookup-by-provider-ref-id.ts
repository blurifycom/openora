import { and, eq, inArray } from 'drizzle-orm';
import type { WalletDepositStatusEventStatus } from '@openora/core/contracts';
import { chunk } from '@openora/core/server';
import {
  walletDepositStatusEvent,
  type WalletTransaction,
  walletTransaction,
} from '../../schema/index.js';
import type { ReconciliationDeps } from '../reconciliation/deps.js';

const PROVIDER_REF_LOOKUP_CHUNK_SIZE = 1000;

export async function batchDepositStatusesSeen(
  deps: ReconciliationDeps,
  providerName: string,
  externalIds: string[],
): Promise<Map<string, Set<WalletDepositStatusEventStatus>>> {
  const seen = new Map<string, Set<WalletDepositStatusEventStatus>>();
  for (const batch of chunk(externalIds, PROVIDER_REF_LOOKUP_CHUNK_SIZE)) {
    const rows = await deps.drizzle.db
      .select({
        externalId: walletDepositStatusEvent.externalId,
        status: walletDepositStatusEvent.status,
      })
      .from(walletDepositStatusEvent)
      .where(
        and(
          eq(walletDepositStatusEvent.providerName, providerName),
          inArray(walletDepositStatusEvent.externalId, batch),
        ),
      );
    for (const { externalId, status } of rows) {
      seen.set(externalId, (seen.get(externalId) ?? new Set()).add(status));
    }
  }
  return seen;
}

export async function batchLookupByProviderRefId(
  deps: ReconciliationDeps,
  providerName: string,
  externalIds: string[],
): Promise<Map<string, WalletTransaction>> {
  const byExternalId = new Map<string, WalletTransaction>();
  for (const batch of chunk(externalIds, PROVIDER_REF_LOOKUP_CHUNK_SIZE)) {
    const rows = await deps.drizzle.db
      .select()
      .from(walletTransaction)
      .where(
        and(
          eq(walletTransaction.providerName, providerName),
          inArray(walletTransaction.providerRefId, batch),
        ),
      );
    for (const row of rows) {
      if (row.providerRefId) {
        byExternalId.set(row.providerRefId, row);
      }
    }
  }
  return byExternalId;
}
