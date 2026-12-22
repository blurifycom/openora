import { sql, and, eq, ne } from 'drizzle-orm';
import type { WagerTrackingWalletCredit } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { type SportsbookBetRow, sportsbookBetTransaction } from '../../schema/index.js';
import type { LedgerDeps, SettleArgs } from './bet.types.js';
import { walletRef } from './wallet-ref.js';

export async function trackSettledStake(
  deps: LedgerDeps,
  tx: DrizzleTx,
  bet: SportsbookBetRow,
  args: SettleArgs,
): Promise<WagerTrackingWalletCredit[]> {
  if (!deps.wagerTracking?.recordSettledWager) {
    return [];
  }
  const [first] = await tx
    .select({
      at: sql`coalesce(min(${sportsbookBetTransaction.createdAt}), now())`.mapWith(
        sportsbookBetTransaction.createdAt,
      ),
    })
    .from(sportsbookBetTransaction)
    .where(
      and(
        eq(sportsbookBetTransaction.betId, bet.id),
        eq(sportsbookBetTransaction.kind, 'settle'),
        ne(sportsbookBetTransaction.result, 'void'),
      ),
    );
  const ref = walletRef(args);
  const credits = await deps.wagerTracking.recordSettledWager(tx, {
    userId: bet.userId,
    currency: bet.currency,
    realAmount: bet.cashStake,
    context: { provider: args.provider, product: 'sportsbook' },
    round: { providerName: ref.providerName, externalRoundId: ref.externalRoundId },
    qualifiedAt: first?.at ?? new Date(),
  });
  return credits ?? [];
}
