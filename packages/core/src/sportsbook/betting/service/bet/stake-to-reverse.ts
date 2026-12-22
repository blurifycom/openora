import { and, eq, inArray } from 'drizzle-orm';
import { type DrizzleTx, moneySubtract } from '@openora/core/server';
import type { SportsbookTransactionKind } from '../../contract/index.js';
import { type SportsbookBetRow, sportsbookBetTransaction } from '../../schema/index.js';

export async function stakeToReverse(
  tx: DrizzleTx,
  bet: Pick<SportsbookBetRow, 'id' | 'version'>,
): Promise<{ id: string | undefined; uncollected: string }> {
  const t = sportsbookBetTransaction;
  const rows = await tx
    .select({
      kind: t.kind,
      result: t.result,
      version: t.betVersion,
      amount: t.amount,
      ids: t.walletTransactionIds,
    })
    .from(t)
    .where(and(eq(t.betId, bet.id), inArray(t.kind, ['reserve', 'settle', 'reopen'])));
  const at = (kind: SportsbookTransactionKind, version: number) =>
    rows.find((r) => r.kind === kind && r.version === version);
  let stake = { id: rows.find((r) => r.kind === 'reserve')?.ids[0], uncollected: '0' };
  for (let version = 1; version <= bet.version; version++) {
    const voided = at('settle', version - 1);
    const reopen = at('reopen', version);
    if (voided?.result === 'void' && reopen) {
      stake = { id: reopen.ids[0], uncollected: moneySubtract(voided.amount, reopen.amount) };
    }
  }
  return stake;
}
