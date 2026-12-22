import { LIVE_STATUSES } from '../shared/is-live-grant-in.js';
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
import { isLiveTransferGrant, grantHasOpenRound, remainingWagering } from './preview-conversion.js';

const CONVERSION_PROVIDER = 'promo:grant-conversion';

type ConvertGrantTarget = {
  grantId: PromoGrant['id'];
  sources: readonly TransferGrantSource[];
};
type ConvertingActor = { id: Uuid; meta?: ClientMeta | undefined };
type ConvertedCash = { grant: PromoGrant; cash: string };
type RecordedConversion = ConvertedCash & {
  requiredInCurrency: string;
  entry: Awaited<ReturnType<typeof addRemainingTurnover>>;
};

export function convertGrant(
  deps: GrantConversionDeps,
  wallet: WalletPorts,
  { grantId, sources }: ConvertGrantTarget,
  actor: ConvertingActor,
): Promise<Outcome> {
  return deps.drizzle.db.transaction(async (tx) => {
    const grant = await lockConvertibleGrant(tx, wallet, grantId, sources);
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
      await creditConvertedCash(deps, tx, wallet, { grant, cash });
    }
    const requiredInCurrency = paysCash ? remainingWagering(grant) : MONEY_ZERO;
    const entry = await addRemainingTurnover(tx, wallet, grant, requiredInCurrency);
    await recordConversion(deps, tx, actor, { grant, cash, requiredInCurrency, entry });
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

async function lockConvertibleGrant(
  tx: DrizzleTx,
  wallet: Pick<WalletPorts, 'movableFunds'>,
  grantId: PromoGrant['id'],
  sources: readonly TransferGrantSource[],
): Promise<PromoGrant | null> {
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
  return grant ?? null;
}

async function creditConvertedCash(
  deps: GrantConversionDeps,
  tx: DrizzleTx,
  wallet: Pick<WalletCommands, 'credit'>,
  { grant, cash }: ConvertedCash,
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

function addRemainingTurnover(
  tx: DrizzleTx,
  wallet: Pick<WalletPorts, 'addTurnoverRequirement'>,
  grant: PromoGrant,
  requiredInCurrency: string,
) {
  if (moneyCompare(requiredInCurrency, MONEY_ZERO) <= 0) {
    return null;
  }
  return wallet.addTurnoverRequirement(tx, {
    userId: grant.userId,
    currency: grant.currency,
    requiredInCurrency,
    source: 'grant_conversion',
    sourceRef: grant.id,
  });
}

async function recordConversion(
  deps: GrantConversionDeps,
  tx: DrizzleTx,
  actor: ConvertingActor,
  { grant, cash, requiredInCurrency, entry }: RecordedConversion,
): Promise<void> {
  await deps.audit.recordInTransaction(tx, {
    actorType: 'admin',
    actorId: actor.id,
    action: 'promo.bonus.converted_to_cash',
    resourceType: 'promo_grant',
    resourceId: grant.id,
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
}
