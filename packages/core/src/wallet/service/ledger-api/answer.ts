import type * as z from 'zod';
import {
  type LedgerV1Refused,
  type LedgerV1KeyedOperation,
  type LedgerV1Move,
  type Uuid,
  type LedgerV1MoveOutcome,
  LedgerV1RefusedSchema,
  LedgerV1MoveSchema,
} from '@openora/core/contracts';
import { type DrizzleTx, withAdvisoryXactLocks } from '@openora/core/server';
import { ledgerApiLogger, type LedgerApiContext } from './deps.js';
import { type LedgerKey, lockKey, findRequest, storeRequest } from './find-request.js';
import { LedgerApiRefusal, WalletLevelReplay } from './ledger-api.errors.js';
import { refusalOf, STORES_REFUSAL } from './refusal-of.js';

export function parseArgs<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (parsed.success) {
    return parsed.data;
  }
  if (parsed.error.issues.every((issue) => issue.path[0] === 'amount')) {
    throw new LedgerApiRefusal('invalid_amount');
  }
  throw parsed.error;
}

export async function answer<T>(run: () => Promise<T>): Promise<T | LedgerV1Refused> {
  try {
    return await run();
  } catch (err) {
    const refusal = refusalOf(err);
    if (!refusal) {
      throw err;
    }
    if (!(err instanceof LedgerApiRefusal) && refusal.reason === 'fingerprint_mismatch') {
      ledgerApiLogger.warn({ err }, 'ledger api: a key was reused by a different request');
    }
    if (!(err instanceof LedgerApiRefusal) && refusal.reason === 'round_mismatch') {
      ledgerApiLogger.warn({ err }, 'ledger api: a move was refused on a round it does not match');
    }
    return refusal.toAnswer();
  }
}

function storableRefusal(err: unknown): LedgerApiRefusal {
  const refusal = refusalOf(err);
  if (!refusal || refusal.reason === 'fingerprint_mismatch') {
    throw err;
  }
  return refusal;
}

async function refuseKeyed(
  tx: DrizzleTx,
  {
    key,
    operation,
    print,
    refusal,
  }: {
    key: LedgerKey;
    operation: LedgerV1KeyedOperation;
    print: string;
    refusal: LedgerApiRefusal;
  },
): Promise<LedgerV1Refused> {
  const refused = refusal.toAnswer();
  if (!STORES_REFUSAL[refusal.reason]) {
    return refused;
  }
  await storeRequest(tx, key, {
    operation,
    fingerprint: print,
    targetRefId: refusal.tombstoneRef ?? null,
    response: refused,
  });
  return refused;
}

export function keyed(
  deps: LedgerApiContext,
  {
    key,
    operation,
    print,
    lockRefs,
  }: {
    key: LedgerKey;
    operation: LedgerV1KeyedOperation;
    print: string;
    lockRefs: readonly string[];
  },
  move: (tx: DrizzleTx) => Promise<{
    move: LedgerV1Move;
    targetRefId?: string;
    userId: Uuid;
    amount: string;
  }>,
): Promise<LedgerV1MoveOutcome> {
  const keys = [key.providerRefId, ...lockRefs].map((ref) => lockKey(key.providerName, ref));
  return deps.deps.drizzle.db
    .transaction((tx) =>
      withAdvisoryXactLocks(tx, keys, async (): Promise<LedgerV1MoveOutcome> => {
        const stored = await findRequest(tx, key);
        if (stored) {
          if (stored.fingerprint !== print) {
            ledgerApiLogger.warn(
              { ...key, operation },
              'ledger api: a key was reused by a different request',
            );
            throw new LedgerApiRefusal('fingerprint_mismatch');
          }
          const refused = LedgerV1RefusedSchema.safeParse(stored.response);
          return refused.success
            ? refused.data
            : { status: 'replayed', ...LedgerV1MoveSchema.parse(stored.response) };
        }
        const applied = await tx.transaction((savepoint) => move(savepoint)).catch(storableRefusal);
        if (applied instanceof LedgerApiRefusal) {
          return refuseKeyed(tx, { key, operation, print, refusal: applied });
        }
        await storeRequest(tx, key, {
          operation,
          fingerprint: print,
          targetRefId: applied.targetRefId ?? null,
          response: applied.move,
          userId: applied.userId,
          amount: applied.amount,
        });
        return { status: 'applied', ...applied.move };
      }),
    )
    .catch((err: unknown): LedgerV1MoveOutcome => {
      if (err instanceof WalletLevelReplay) {
        return { status: 'replayed', ...err.move };
      }
      throw err;
    });
}
