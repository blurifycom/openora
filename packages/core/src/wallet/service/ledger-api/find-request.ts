import { and, eq } from 'drizzle-orm';
import type {
  LedgerV1BetArgs,
  LedgerV1ReverseArgs,
  LedgerV1KeyedOperation,
  LedgerV1Move,
  LedgerV1Refused,
  Uuid,
} from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { ledgerApiRequest, walletTransaction } from '../../schema/index.js';
import { providerRefCondition } from '../shared/provider-ref-condition.js';

export type LedgerKey = Pick<LedgerV1BetArgs, 'providerName' | 'providerRefId'>;

export type ReverseKey = Pick<
  LedgerV1ReverseArgs,
  'providerName' | 'userId' | 'gameId' | 'targetRefId'
>;

export const lockKey = (providerName: string, ref: string) => `ledger-api:${providerName}:${ref}`;

export async function isReversed(
  tx: DrizzleTx,
  providerName: LedgerKey['providerName'],
  targetRefId: LedgerKey['providerRefId'],
): Promise<boolean> {
  const [reversal] = await tx
    .select({ providerRefId: ledgerApiRequest.providerRefId })
    .from(ledgerApiRequest)
    .where(
      and(
        eq(ledgerApiRequest.providerName, providerName),
        eq(ledgerApiRequest.targetRefId, targetRefId),
      ),
    )
    .limit(1);
  return reversal !== undefined;
}

export async function holdsProviderRef(
  tx: DrizzleTx,
  providerName: LedgerKey['providerName'],
  providerRefId: LedgerKey['providerRefId'],
): Promise<boolean> {
  const [row] = await tx
    .select({ id: walletTransaction.id })
    .from(walletTransaction)
    .where(providerRefCondition(providerName, providerRefId))
    .limit(1);
  return row !== undefined;
}

export async function findRequest(
  tx: DrizzleTx,
  key: LedgerKey,
): Promise<{ fingerprint: string; response: unknown } | undefined> {
  const [row] = await tx
    .select({ fingerprint: ledgerApiRequest.fingerprint, response: ledgerApiRequest.response })
    .from(ledgerApiRequest)
    .where(
      and(
        eq(ledgerApiRequest.providerName, key.providerName),
        eq(ledgerApiRequest.providerRefId, key.providerRefId),
      ),
    );
  return row;
}

export async function storeRequest(
  tx: DrizzleTx,
  key: LedgerKey,
  row: {
    operation: LedgerV1KeyedOperation;
    fingerprint: string;
    targetRefId: string | null;
    response: LedgerV1Move | LedgerV1Refused;
    userId?: Uuid;
    amount?: string;
  },
): Promise<void> {
  await tx
    .insert(ledgerApiRequest)
    .values({ providerName: key.providerName, providerRefId: key.providerRefId, ...row });
}
