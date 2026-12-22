import { createHash } from 'node:crypto';
import {
  type User,
  type SportsbookBetLeg,
  type SportsbookPromotion,
  MONEY_SCALE,
} from '@openora/core/contracts';
import { moneyFloorToScale } from '@openora/core/server';
import type { SportsbookTransactionKind } from '../../contract/index.js';

type FingerprintParts = {
  kind: SportsbookTransactionKind;
  provider: string;
  providerBetId: string;
  userId: User['id'] | null;
  amount?: string;
  potentialPayout?: string;
  currency?: string;
  result?: string;
  cancelReason?: string;
  version?: number;
  legs?: SportsbookBetLeg[];
  promotion?: SportsbookPromotion;
  promotionAmount?: string;
  promotionPotential?: string;
};

export function legIdentity(leg: SportsbookBetLeg): string {
  return JSON.stringify([
    leg.eventId,
    leg.eventName ?? null,
    leg.market ?? null,
    leg.selection ?? null,
    new Date(leg.startsAt).getTime(),
  ]);
}

const canonicalMoney = (amount: string | undefined) =>
  amount === undefined ? '' : moneyFloorToScale(amount, MONEY_SCALE);

export function requestFingerprint(parts: FingerprintParts): string {
  const { promotion, promotionAmount, promotionPotential } = parts;
  const canonical = JSON.stringify([
    parts.kind,
    parts.provider,
    parts.providerBetId,
    parts.userId ?? '',
    canonicalMoney(parts.amount),
    canonicalMoney(parts.potentialPayout),
    parts.currency ?? '',
    parts.result ?? '',
    parts.cancelReason ?? '',
    parts.version ?? '',
    parts.legs?.map((leg) => [legIdentity(leg), leg.odds ?? null]) ?? '',
    ...(promotion
      ? [
          [
            'promotion',
            promotion.type,
            promotion.id ?? '',
            canonicalMoney(promotion.potentialAmount),
            promotion.stake,
            promotion.stake === 'promotion' ? promotion.voidReturnsStake : promotion.refundsLoss,
          ],
        ]
      : []),
    ...(promotionAmount === undefined
      ? []
      : [['promotionAmount', canonicalMoney(promotionAmount)]]),
    ...(promotionPotential === undefined
      ? []
      : [['promotionPotential', canonicalMoney(promotionPotential)]]),
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}
