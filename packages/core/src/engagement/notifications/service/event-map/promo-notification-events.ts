import {
  compactData,
  mapEvent,
  notificationInput,
  type NotificationMapEntry,
} from './map-event.js';

export const promoNotificationEvents: NotificationMapEntry[] = [
  mapEvent(
    'promo.bonus.granted',
    (p) =>
      notificationInput({
        userId: p.userId,
        type: 'promo.bonus.granted',
        params: {
          grantedAmount: p.grantedAmount,
          wageringRequired: p.wageringRequired,
          currency: p.currency,
          rankBonusKind: p.rankBonusKind,
          source: p.source,
        },
        data: { grantId: p.grantId },
      }),
    {
      email: (p) =>
        p.source === 'gift' || p.source === 'rain' || p.source === 'donation'
          ? null
          : {
              key: 'bonusCredited',
              data: {
                grantedAmount: p.grantedAmount,
                wageringRequired: p.wageringRequired,
                currency: p.currency,
              },
            },
    },
  ),

  mapEvent(
    'promo.bonus.completed',
    (p) =>
      notificationInput({
        userId: p.userId,
        type: 'promo.bonus.completed',
        params: { amount: p.convertedAmount, currency: p.currency },
        data: { grantId: p.grantId },
      }),
    {
      email: (p) => ({
        key: 'bonusUnlocked',
        data: { convertedAmount: p.convertedAmount, currency: p.currency },
      }),
    },
  ),

  mapEvent('promo.bonus.forfeited', (p) =>
    notificationInput({
      userId: p.userId,
      type: 'promo.bonus.forfeited',
      params: { amount: p.forfeitedAmount, currency: p.currency, reason: p.reason },
      data: { grantId: p.grantId },
    }),
  ),

  mapEvent('promo.bonus.expired', (p) =>
    notificationInput({
      userId: p.userId,
      type: 'promo.bonus.expired',
      params: { amount: p.forfeitedAmount, currency: p.currency },
      data: { grantId: p.grantId },
    }),
  ),

  mapEvent(
    'promo.race.won',
    (p) =>
      notificationInput({
        userId: p.userId,
        type: 'promo.race.won',
        params: {
          position: String(p.position),
          raceName: p.raceName,
          amount: p.amount,
          currency: p.currency,
        },
        data: { raceId: p.raceId },
      }),
    {
      email: (p) => ({
        key: 'raceWon',
        data: {
          raceName: p.raceName,
          position: p.position,
          amount: p.amount,
          currency: p.currency,
        },
      }),
    },
  ),

  mapEvent(
    'promo.rank-challenge.won',
    (p) =>
      notificationInput({
        userId: p.userId,
        type: 'promo.rank-challenge.won',
        params: {
          tierName: p.tierName,
          cashAmount: p.cashAmount,
          physicalItem: p.physicalItem,
          currency: p.currency,
        },
        data: { tierId: p.tierId },
      }),
    {
      email: (p) => ({
        key: 'rankChallengeWon' as const,
        data: {
          tierName: p.tierName,
          cashAmount: p.cashAmount,
          physicalItem: p.physicalItem,
          currency: p.currency,
        },
      }),
    },
  ),

  mapEvent('promo.rank.changed', (p) =>
    notificationInput({
      userId: p.userId,
      type: 'promo.rank.changed',
      params: {
        tierName: p.tierName,
        currency: p.currency,
        rakebackPercent: p.rakebackPercent,
        levelUpBonus: p.levelUpBonus,
        dailyBonus: p.dailyBonus,
        weeklyBonus: p.weeklyBonus,
        monthlyBonus: p.monthlyBonus,
        dailyBonusPercent: p.dailyBonusPercent,
        weeklyBonusPercent: p.weeklyBonusPercent,
        monthlyBonusPercent: p.monthlyBonusPercent,
        dailyNetLossPercent: p.dailyNetLossPercent,
        weeklyNetLossPercent: p.weeklyNetLossPercent,
        monthlyNetLossPercent: p.monthlyNetLossPercent,
        periodicBasis: p.periodicBasis,
      },
      data: { tierId: p.tierId },
    }),
  ),

  mapEvent('promo.streak.milestone.reached', (p) =>
    notificationInput({
      userId: p.userId,
      type: 'promo.streak.milestone.reached',
      params: { day: String(p.day), amount: p.amount ?? null, currency: p.currency ?? null },
      data: compactData({ day: String(p.day), amount: p.amount, currency: p.currency }),
    }),
  ),

  mapEvent('promo.rakeback.claimable', (p) =>
    notificationInput({
      userId: p.userId,
      type: 'rakeback.claimable',
      params: { amount: p.amount, currency: p.currency },
    }),
  ),

  mapEvent('promo.rank.reward.claimable', (p) =>
    notificationInput({
      userId: p.userId,
      type: 'rank.reward.claimable',
      params: { kind: p.kind, amount: p.amount, currency: p.currency },
      data: { rewardId: p.rewardId },
    }),
  ),
];
