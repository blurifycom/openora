import { sql } from 'drizzle-orm';
import type { Wallet } from '../../schema/index.js';

export const LEDGER_FINDING_LABEL = 'ledger';

export function ledgerPairKey(walletId: Wallet['id'], currency: string): string {
  return `wallet:${walletId}:${currency}`;
}

export function ledgerBreachKey(
  walletId: Wallet['id'],
  currency: string,
  baselineId: LedgerPairCheck['baselineId'],
  drift: string,
): string {
  return `${ledgerPairKey(walletId, currency)}:${baselineId ?? 'none'}:${drift}`;
}

export function ledgerUncheckedKey(
  walletId: Wallet['id'],
  currency: string,
  baselineId: LedgerPairCheck['baselineId'],
): string {
  return `${ledgerPairKey(walletId, currency)}:${baselineId ?? 'none'}`;
}

export function backfillMismatchKey(
  walletId: Wallet['id'],
  currency: string,
  drift: string,
): string {
  return `${ledgerPairKey(walletId, currency)}:backfill:${drift}`;
}

export function ledgerUncheckedDetail(
  pair: Pick<LedgerPairCheck, 'walletId' | 'currency' | 'balance' | 'unpricedRows'>,
): string {
  return `wallet ${pair.walletId} holds ${pair.unpricedRows} ${pair.currency} ledger rows nothing prices and no baseline covers them; run the baseline backfill (balance at filing: ${pair.balance})`;
}

const BALANCE_AT_FILING = /\(balance at filing: (-?\d+(?:\.\d+)?)\)$/;

export function parseBalanceAtFiling(detail: string | null): string | null {
  return (detail === null ? null : BALANCE_AT_FILING.exec(detail)?.[1]) ?? null;
}

const PAIR_KEY = /^wallet:([0-9a-f-]{36}):([^:]+)(?::|$)/;

const BREACH_KEY = /^wallet:[0-9a-f-]{36}:[^:]+:([0-9a-f-]{36}|none):(-?\d+(?:\.\d+)?)$/;

export function parseLedgerPairKey(
  externalId: string | null,
): { walletId: string; currency: string } | null {
  const match = externalId === null ? null : PAIR_KEY.exec(externalId);
  return match?.[1] && match[2] ? { walletId: match[1], currency: match[2] } : null;
}

export function parseLedgerBreachKey(
  externalId: string | null,
): { baselineId: LedgerPairCheck['baselineId']; drift: string } | null {
  const match = externalId === null ? null : BREACH_KEY.exec(externalId);
  if (!match?.[1] || !match[2]) {
    return null;
  }
  return { baselineId: match[1] === 'none' ? null : match[1], drift: match[2] };
}

const UNCHECKED_KEY =
  /^wallet:[0-9a-f-]{36}:[^:]+:(?:([0-9a-f-]{36}|none)|backfill:(-?\d+(?:\.\d+)?))$/;

export function parseLedgerUncheckedKey(
  externalId: string | null,
): { baselineId: LedgerPairCheck['baselineId'] } | { backfillDrift: string } | null {
  const match = externalId === null ? null : UNCHECKED_KEY.exec(externalId);
  if (match?.[1]) {
    return { baselineId: match[1] === 'none' ? null : match[1] };
  }
  return match?.[2] ? { backfillDrift: match[2] } : null;
}

export const breachKeyPrefix = sql`'wallet:' || c.wallet_id || ':' || c.currency || ':'
  || coalesce(c.baseline_id::text, 'none') || ':'`;

export type LedgerPairCheck = {
  id: string;
  walletId: string;
  currency: string;
  balance: string;
  expected: string;
  unpricedRows: number;
  baselineId: string | null;
  advancedTo: string | null;
};
