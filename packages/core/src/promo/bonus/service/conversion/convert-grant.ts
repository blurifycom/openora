import { eq, and } from 'drizzle-orm';
import type {
  Uuid,
  ClientMeta,
  TurnoverEntryStatus,
  WalletCommands,
} from '@openora/core/contracts';
import { moneyCompare, MONEY_ZERO, type DrizzleTx } from '@openora/core/server';
import type { TransferGrantSource } from '../../contract/index.js';
import { type PromoGrant, promoGrant } from '../../schema/index.js';
import { completeGrant } from '../shared/complete-grant.js';
import type { GrantConversionDeps } from '../shared/deps.js';
import { TransferGrantCreditRefusedError } from './conversion.errors.js';
import type { WalletPorts, Outcome } from './conversion.types.js';
import {
  isLiveTransferGrant,
  grantHasOpenRound,
  LIVE_STATUSES,
  remainingWagering,
} from './preview-conversion.js';

const CONVERSION_PROVIDER = 'promo:grant-conversion';

export function convertGrant(
  deps: GrantConversionDeps,
  wallet: WalletPorts,
  grantId: PromoGrant['id'],
  sources: readonly TransferGrantSource[],
  actor: { id: Uuid; meta?: ClientMeta | undefined },
): Promise<Outcome> {
  return deps.drizzle.db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ userId: promoGrant.userId, currency: promoGrant.currency })
      .from(promoGrant)
      .where(eq(promoGrant.id, grantId));
    if (!owner) {
      return null;
    }
    await wallet.movableFunds(tx, owner);
    const [grant] = await tx
      .select()
      .from(promoGrant)
      .where(and(eq(promoGrant.id, grantId), isLiveTransferGrant(sources)))
      .for('update');
    if (!grant) {
      return null;
    }
    if (await grantHasOpenRound(tx, grantId)) {
      return 'open_round';
    }
    const completion = await completeGrant(tx, grant, { from: LIVE_STATUSES });
    if (!completion) {
      return null;
    }
    const cash = completion.convertedAmount;
    const paysCash = moneyCompare(cash, MONEY_ZERO) > 0;
    if (paysCash) {
      await creditConvertedCash(deps, tx, wallet, grant, cash);
    }
    const requiredInCurrency = paysCash ? remainingWagering(grant) : MONEY_ZERO;
    const entry =
      moneyCompare(requiredInCurrency, MONEY_ZERO) > 0
        ? await wallet.addTurnoverRequirement(tx, {
            userId: grant.userId,
            currency: grant.currency,
            requiredInCurrency,
            source: 'grant_conversion',
            sourceRef: grantId,
          })
        : null;
    await deps.audit.recordInTransaction(tx, {
      actorType: 'admin',
      actorId: actor.id,
      action: 'promo.bonus.converted_to_cash',
      resourceType: 'promo_grant',
      resourceId: grantId,
      before: {
        status: grant.status,
        source: grant.source,
        bonusBalance: grant.bonusBalance,
        linkedCash: grant.linkedCash,
        unlinkedCash: grant.unlinkedCash,
        wageringRequired: grant.wageringRequired,
        wageringProgress: grant.wageringProgress,
      },
      after: {
        userId: grant.userId,
        status: 'completed',
        currency: grant.currency,
        cash,
        requiredInCurrency,
        ...(entry === null ? {} : { turnoverEntryId: entry.entryId }),
      },
      ...actor.meta,
    });
    const entryStatus: TurnoverEntryStatus | null = entry?.status ?? null;
    return {
      grantId,
      userId: grant.userId,
      currency: grant.currency,
      cash,
      requiredInCurrency,
      entryStatus,
    };
  });
}

async function creditConvertedCash(
  deps: GrantConversionDeps,
  tx: DrizzleTx,
  wallet: Pick<WalletCommands, 'credit'>,
  grant: PromoGrant,
  cash: string,
): Promise<void> {
  const credited = await wallet.credit(tx, {
    userId: grant.userId,
    amount: cash,
    currency: grant.currency,
    type: 'bonus',
    allowNewCurrency: true,
    providerRef: { providerName: CONVERSION_PROVIDER, providerRefId: grant.id },
  });
  if (!credited.ok) {
    throw new TransferGrantCreditRefusedError(credited.reason);
  }
  if (!credited.moved) {
    return;
  }
  const playerId = await deps.identity.getPlayerIdByUserId(grant.userId, tx);
  await deps.events.emitInTransaction(tx, 'wallet.balance.changed', {
    userId: grant.userId,
    playerId,
    amount: cash,
    currency: grant.currency,
    transactionId: credited.transactionId,
    type: 'bonus',
    direction: 'credit',
  });
}
